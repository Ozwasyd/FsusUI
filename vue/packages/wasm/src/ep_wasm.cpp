/**
 * FsusUI WASM Module — C++23 / Emscripten + WASM SIMD128
 *
 * 覆盖重计算场景：
 *   1. 大型数组排序（LSD Radix Sort / 前缀缓存排序）
 *   2. 关键词过滤（SIMD128 向量化双字节过滤 + 无分支 ASCII 小写化）
 *   3. HSL/HEX/RGB 颜色空间互转（零 iostream / 栈缓冲 LUT 格式化）
 *   4. 任意精度小数舍入（InputNumber）
 *   5. 行高估算（SIMD128 f64x2 向量化）
 */

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <emscripten/bind.h>
#include <emscripten/emscripten.h>
#include <functional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif

using namespace emscripten;

namespace
{
constexpr std::array<unsigned char, 256> kAsciiLowerLut = []() {
  std::array<unsigned char, 256> lut{};
  for (std::size_t i = 0; i < 256; ++i)
  {
    lut[i] = (i >= 'A' && i <= 'Z')
      ? static_cast<unsigned char>(i + ('a' - 'A'))
      : static_cast<unsigned char>(i);
  }
  return lut;
}();

[[gnu::always_inline]] inline unsigned char toAsciiLower(unsigned char c) noexcept
{
  return kAsciiLowerLut[c];
}

// ── Reusable module-level scratch arenas (zero malloc/free on hot calls) ──
std::vector<std::uint64_t> g_radixKeysA;
std::vector<std::uint64_t> g_radixKeysB;
std::vector<std::uint32_t> g_radixIdxA;
std::vector<std::uint32_t> g_radixIdxB;

struct AsciiRadixFrame
{
  std::uint32_t start;
  std::uint32_t len;
  std::int32_t depth;
  bool inAux;
};

std::vector<AsciiRadixFrame> g_asciiStack;

[[gnu::always_inline]] inline std::uint64_t doubleToSortableKey(
  double value,
  bool ascending,
  bool& hasNaN) noexcept
{
  std::uint64_t bits = std::bit_cast<std::uint64_t>(value);
  // Check NaN: exponent all 1s and non-zero mantissa
  if ((bits & 0x7FF0000000000000ULL) == 0x7FF0000000000000ULL &&
      (bits & 0x000FFFFFFFFFFFFFULL) != 0ULL)
  {
    hasNaN = true;
    return 0;
  }
  // Canonicalize -0.0 -> +0.0 so -0.0 == +0.0 preserves exact stable_sort order
  if (bits == 0x8000000000000000ULL)
  {
    bits = 0ULL;
  }
  const std::uint64_t mask =
    static_cast<std::uint64_t>(-static_cast<std::int64_t>(bits >> 63)) |
    0x8000000000000000ULL;
  const std::uint64_t key = bits ^ mask;
  return ascending ? key : ~key;
}

[[gnu::always_inline]] inline double sortableKeyToDouble(
  std::uint64_t key,
  bool ascending) noexcept
{
  const std::uint64_t k = ascending ? key : ~key;
  const std::uint64_t mask =
    ((k >> 63) - 1ULL) | 0x8000000000000000ULL;
  return std::bit_cast<double>(k ^ mask);
}

void sortNumbersBuffer(std::span<double> data, bool ascending) noexcept
{
  const std::size_t n = data.size();
  if (n <= 1)
    return;

  if (n < 256)
  {
    if (ascending)
      std::sort(data.begin(), data.end());
    else
      std::sort(data.begin(), data.end(), std::greater<>{});
    return;
  }

  g_radixKeysA.resize(n);
  g_radixKeysB.resize(n);
  std::uint64_t* src = g_radixKeysA.data();
  std::uint64_t* dst = g_radixKeysB.data();

  std::uint32_t counts[8][256] = {};
  bool hasNaN = false;
  for (std::size_t i = 0; i < n; ++i)
  {
    const std::uint64_t key = doubleToSortableKey(data[i], ascending, hasNaN);
    src[i] = key;
    ++counts[0][key & 0xFFu];
    ++counts[1][(key >> 8) & 0xFFu];
    ++counts[2][(key >> 16) & 0xFFu];
    ++counts[3][(key >> 24) & 0xFFu];
    ++counts[4][(key >> 32) & 0xFFu];
    ++counts[5][(key >> 40) & 0xFFu];
    ++counts[6][(key >> 48) & 0xFFu];
    ++counts[7][(key >> 56) & 0xFFu];
  }

  if (hasNaN) [[unlikely]]
  {
    if (ascending)
      std::sort(data.begin(), data.end());
    else
      std::sort(data.begin(), data.end(), std::greater<>{});
    return;
  }

  for (int pass = 0; pass < 8; ++pass)
  {
    const int shift = pass * 8;
    const std::uint32_t firstBucket =
      static_cast<std::uint32_t>((src[0] >> shift) & 0xFFu);
    if (counts[pass][firstBucket] == n)
      continue;

    std::uint32_t offsets[256];
    std::uint32_t sum = 0;
    for (int b = 0; b < 256; ++b)
    {
      offsets[b] = sum;
      sum += counts[pass][b];
    }

    for (std::size_t i = 0; i < n; ++i)
    {
      const std::uint64_t key = src[i];
      const std::uint32_t bucket =
        static_cast<std::uint32_t>((key >> shift) & 0xFFu);
      dst[offsets[bucket]++] = key;
    }

    std::swap(src, dst);
  }

  for (std::size_t i = 0; i < n; ++i)
  {
    data[i] = sortableKeyToDouble(src[i], ascending);
  }
}

void sortNumberIndicesBuffer(std::span<const double> values,
                             std::span<std::uint32_t> indices,
                             bool ascending) noexcept
{
  const std::size_t n = values.size();
  if (n == 0)
    return;
  if (n == 1)
  {
    indices[0] = 0;
    return;
  }

  if (n < 256)
  {
    for (std::size_t i = 0; i < n; ++i)
      indices[i] = static_cast<std::uint32_t>(i);

    std::sort(indices.begin(), indices.end(), [&](std::uint32_t left, std::uint32_t right) {
      const double lv = values[left];
      const double rv = values[right];
      if (lv == rv)
        return left < right;
      return ascending ? lv < rv : lv > rv;
    });
    return;
  }

  g_radixKeysA.resize(n);
  g_radixKeysB.resize(n);
  g_radixIdxA.resize(n);
  g_radixIdxB.resize(n);

  std::uint64_t* srcKeys = g_radixKeysA.data();
  std::uint64_t* dstKeys = g_radixKeysB.data();
  std::uint32_t* srcIdx = g_radixIdxA.data();
  std::uint32_t* dstIdx = g_radixIdxB.data();

  std::uint32_t counts[8][256] = {};
  bool hasNaN = false;
  for (std::size_t i = 0; i < n; ++i)
  {
    const std::uint64_t key = doubleToSortableKey(values[i], ascending, hasNaN);
    srcKeys[i] = key;
    srcIdx[i] = static_cast<std::uint32_t>(i);
    ++counts[0][key & 0xFFu];
    ++counts[1][(key >> 8) & 0xFFu];
    ++counts[2][(key >> 16) & 0xFFu];
    ++counts[3][(key >> 24) & 0xFFu];
    ++counts[4][(key >> 32) & 0xFFu];
    ++counts[5][(key >> 40) & 0xFFu];
    ++counts[6][(key >> 48) & 0xFFu];
    ++counts[7][(key >> 56) & 0xFFu];
  }

  if (hasNaN) [[unlikely]]
  {
    for (std::size_t i = 0; i < n; ++i)
      indices[i] = static_cast<std::uint32_t>(i);
    std::stable_sort(indices.begin(), indices.end(), [&](auto left, auto right) {
      if (values[left] == values[right])
        return left < right;
      return ascending ? values[left] < values[right]
                       : values[left] > values[right];
    });
    return;
  }

  for (int pass = 0; pass < 8; ++pass)
  {
    const int shift = pass * 8;
    const std::uint32_t firstBucket =
      static_cast<std::uint32_t>((srcKeys[0] >> shift) & 0xFFu);
    if (counts[pass][firstBucket] == n)
      continue;

    std::uint32_t offsets[256];
    std::uint32_t sum = 0;
    for (int b = 0; b < 256; ++b)
    {
      offsets[b] = sum;
      sum += counts[pass][b];
    }

    for (std::size_t i = 0; i < n; ++i)
    {
      const std::uint64_t key = srcKeys[i];
      const std::uint32_t bucket =
        static_cast<std::uint32_t>((key >> shift) & 0xFFu);
      const std::uint32_t pos = offsets[bucket]++;
      dstKeys[pos] = key;
      dstIdx[pos] = srcIdx[i];
    }

    std::swap(srcKeys, dstKeys);
    std::swap(srcIdx, dstIdx);
  }

  std::memcpy(indices.data(), srcIdx, n * sizeof(std::uint32_t));
}

[[gnu::always_inline]] inline bool compareAsciiFromDepth(
  const unsigned char* labels,
  const std::int32_t* offsets,
  const std::int32_t* lengths,
  std::uint32_t left,
  std::uint32_t right,
  std::int32_t depth,
  bool ascending) noexcept
{
  const std::int32_t leftRem = lengths[left] - depth;
  const std::int32_t rightRem = lengths[right] - depth;
  const std::int32_t common = leftRem < rightRem ? leftRem : rightRem;
  if (common > 0)
  {
    const int cmp = std::memcmp(
      labels + offsets[left] + depth,
      labels + offsets[right] + depth,
      static_cast<std::size_t>(common));
    if (cmp != 0)
      return ascending ? (cmp < 0) : (cmp > 0);
  }
  if (leftRem != rightRem)
    return ascending ? (leftRem < rightRem) : (leftRem > rightRem);
  return false;
}

void sortAsciiIndicesBuffer(const unsigned char* labels,
                            const std::int32_t* offsets,
                            const std::int32_t* lengths,
                            std::uint32_t* indices,
                            std::size_t count,
                            bool ascending) noexcept
{
  if (count == 0)
    return;
  for (std::size_t i = 0; i < count; ++i)
    indices[i] = static_cast<std::uint32_t>(i);
  if (count == 1)
    return;

  g_radixIdxB.resize(count);
  std::uint32_t* const aux = g_radixIdxB.data();

  g_asciiStack.clear();
  g_asciiStack.push_back({0u, static_cast<std::uint32_t>(count), 0, false});

  const std::uint32_t endedBucket = ascending ? 0u : 256u;

  while (!g_asciiStack.empty())
  {
    AsciiRadixFrame frame = g_asciiStack.back();
    g_asciiStack.pop_back();

    std::uint32_t start = frame.start;
    std::uint32_t len = frame.len;
    std::int32_t depth = frame.depth;
    bool inAux = frame.inAux;

    for (;;)
    {
      std::uint32_t* const cur = inAux ? aux : indices;
      std::uint32_t* const other = inAux ? indices : aux;

      if (len <= 24u)
      {
        const std::uint32_t end = start + len;
        for (std::uint32_t i = start + 1u; i < end; ++i)
        {
          const std::uint32_t key = cur[i];
          std::uint32_t j = i;
          while (j > start &&
                 compareAsciiFromDepth(
                   labels, offsets, lengths, key, cur[j - 1u], depth, ascending))
          {
            cur[j] = cur[j - 1u];
            --j;
          }
          cur[j] = key;
        }
        if (inAux)
          std::memcpy(indices + start, aux + start, len * sizeof(std::uint32_t));
        break;
      }

      // Fast common-prefix skip: check whether all strings share the byte at depth
      const std::uint32_t end = start + len;
      const std::uint32_t firstIdx = cur[start];
      const bool firstEnded = lengths[firstIdx] <= depth;
      const unsigned char firstByte =
        firstEnded ? 0u : labels[offsets[firstIdx] + depth];

      bool allSame = true;
      if (firstEnded)
      {
        for (std::uint32_t i = start + 1u; i < end; ++i)
        {
          if (lengths[cur[i]] > depth)
          {
            allSame = false;
            break;
          }
        }
      }
      else
      {
        for (std::uint32_t i = start + 1u; i < end; ++i)
        {
          const std::uint32_t idx = cur[i];
          if (lengths[idx] <= depth || labels[offsets[idx] + depth] != firstByte)
          {
            allSame = false;
            break;
          }
        }
      }

      if (allSame)
      {
        if (firstEnded)
        {
          if (inAux)
            std::memcpy(indices + start, aux + start, len * sizeof(std::uint32_t));
          break;
        }
        ++depth;
        continue;
      }

      // Multi-bucket MSD counting & stable scatter into `other`
      std::uint32_t counts[257] = {};
      if (ascending)
      {
        for (std::uint32_t i = start; i < end; ++i)
        {
          const std::uint32_t idx = cur[i];
          const std::uint32_t b =
            lengths[idx] <= depth
              ? 0u
              : (static_cast<std::uint32_t>(labels[offsets[idx] + depth]) + 1u);
          ++counts[b];
        }
      }
      else
      {
        for (std::uint32_t i = start; i < end; ++i)
        {
          const std::uint32_t idx = cur[i];
          const std::uint32_t b =
            lengths[idx] <= depth
              ? 256u
              : (255u - static_cast<std::uint32_t>(labels[offsets[idx] + depth]));
          ++counts[b];
        }
      }

      std::uint32_t bucketStarts[257];
      std::uint32_t bucketCursors[257];
      std::uint32_t pos = start;
      for (int b = 0; b < 257; ++b)
      {
        bucketStarts[b] = pos;
        bucketCursors[b] = pos;
        pos += counts[b];
      }

      if (ascending)
      {
        for (std::uint32_t i = start; i < end; ++i)
        {
          const std::uint32_t idx = cur[i];
          const std::uint32_t b =
            lengths[idx] <= depth
              ? 0u
              : (static_cast<std::uint32_t>(labels[offsets[idx] + depth]) + 1u);
          other[bucketCursors[b]++] = idx;
        }
      }
      else
      {
        for (std::uint32_t i = start; i < end; ++i)
        {
          const std::uint32_t idx = cur[i];
          const std::uint32_t b =
            lengths[idx] <= depth
              ? 256u
              : (255u - static_cast<std::uint32_t>(labels[offsets[idx] + depth]));
          other[bucketCursors[b]++] = idx;
        }
      }

      const bool nextInAux = !inAux;

      if (counts[endedBucket] > 0u && nextInAux)
      {
        std::memcpy(
          indices + bucketStarts[endedBucket],
          aux + bucketStarts[endedBucket],
          counts[endedBucket] * sizeof(std::uint32_t));
      }

      int largestBucket = -1;
      std::uint32_t largestLen = 0u;
      for (int b = 0; b < 257; ++b)
      {
        if (static_cast<std::uint32_t>(b) == endedBucket)
          continue;
        const std::uint32_t bLen = counts[b];
        if (bLen == 1u)
        {
          if (nextInAux)
            indices[bucketStarts[b]] = aux[bucketStarts[b]];
        }
        else if (bLen > 1u)
        {
          if (bLen > largestLen)
          {
            largestLen = bLen;
            largestBucket = b;
          }
        }
      }

      if (largestBucket < 0)
        break;

      for (int b = 0; b < 257; ++b)
      {
        if (b == largestBucket || static_cast<std::uint32_t>(b) == endedBucket)
          continue;
        const std::uint32_t bLen = counts[b];
        if (bLen > 1u)
        {
          g_asciiStack.push_back(
            {bucketStarts[b], bLen, depth + 1, nextInAux});
        }
      }

      start = bucketStarts[largestBucket];
      len = largestLen;
      ++depth;
      inAux = nextInAux;
    }
  }
}

// ── SIMD128 Vectorized ASCII Substring Search ─────────────────────────────

#ifdef __wasm_simd128__
[[gnu::always_inline]] inline v128_t simdAsciiLower(v128_t v) noexcept
{
  const v128_t shifted = wasm_i8x16_sub(v, wasm_i8x16_splat('A'));
  const v128_t isUpper = wasm_u8x16_lt(shifted, wasm_i8x16_splat(26));
  return wasm_v128_or(v, wasm_v128_and(isUpper, wasm_i8x16_splat(0x20)));
}
#endif

[[gnu::always_inline]] inline bool matchMiddleCaseSensitive(
  const unsigned char* haystack,
  const unsigned char* needle,
  std::int32_t middleLen) noexcept
{
  return middleLen <= 0 ||
         std::memcmp(haystack, needle, static_cast<std::size_t>(middleLen)) == 0;
}

[[gnu::always_inline]] inline bool matchMiddleCaseInsensitive(
  const unsigned char* haystack,
  const unsigned char* lowerNeedle,
  std::int32_t middleLen) noexcept
{
  for (std::int32_t i = 0; i < middleLen; ++i)
  {
    if (kAsciiLowerLut[haystack[i]] != lowerNeedle[i])
      return false;
  }
  return true;
}

[[gnu::always_inline]] inline std::int32_t selectProbeOffset(
  const unsigned char* kw,
  std::int32_t kwLen) noexcept
{
  const unsigned char first = kw[0];
  if (kw[kwLen - 1] != first)
    return kwLen - 1;
  for (std::int32_t i = kwLen - 2; i >= 1; --i)
  {
    if (kw[i] != first)
      return i;
  }
  return kwLen - 1;
}

inline void buildKmpPrefix(
  const unsigned char* pat,
  std::int32_t len,
  std::int32_t* pi) noexcept
{
  pi[0] = 0;
  std::int32_t k = 0;
  for (std::int32_t i = 1; i < len; ++i)
  {
    while (k > 0 && pat[k] != pat[i])
      k = pi[k - 1];
    if (pat[k] == pat[i])
      ++k;
    pi[i] = k;
  }
}

inline bool containsAsciiKmpCaseSensitive(
  const unsigned char* text,
  std::int32_t textLen,
  const unsigned char* pat,
  std::int32_t patLen,
  const std::int32_t* pi) noexcept
{
  if (textLen < patLen)
    return false;
  std::int32_t q = 0;
  for (std::int32_t i = 0; i < textLen; ++i)
  {
    const unsigned char c = text[i];
    while (q > 0 && pat[q] != c)
      q = pi[q - 1];
    if (pat[q] == c)
    {
      ++q;
      if (q == patLen)
        return true;
    }
  }
  return false;
}

inline bool containsAsciiKmpCaseInsensitive(
  const unsigned char* text,
  std::int32_t textLen,
  const unsigned char* lowerPat,
  std::int32_t patLen,
  const std::int32_t* pi) noexcept
{
  if (textLen < patLen)
    return false;
  std::int32_t q = 0;
  for (std::int32_t i = 0; i < textLen; ++i)
  {
    const unsigned char c = kAsciiLowerLut[text[i]];
    while (q > 0 && lowerPat[q] != c)
      q = pi[q - 1];
    if (lowerPat[q] == c)
    {
      ++q;
      if (q == patLen)
        return true;
    }
  }
  return false;
}

[[gnu::always_inline]] inline bool containsAsciiPreparedCaseSensitive(
  const unsigned char* label,
  std::int32_t labelLen,
  const unsigned char* kw,
  std::int32_t kwLen) noexcept
{
  if (labelLen < kwLen)
    return false;
  if (kwLen == 1)
  {
    return std::memchr(label, kw[0], static_cast<std::size_t>(labelLen)) != nullptr;
  }

  const unsigned char first = kw[0];
  const std::int32_t probeOffset = selectProbeOffset(kw, kwLen);
  const unsigned char probe = kw[probeOffset];
  const std::int32_t lastPos = labelLen - kwLen;
  const std::int32_t verifyLen = (probeOffset == kwLen - 1) ? (kwLen - 2) : (kwLen - 1);
  std::int32_t pos = 0;
  std::int32_t falsePositives = 0;

  auto fallbackKmp = [&](std::int32_t from) noexcept -> bool {
    std::int32_t stackPi[256];
    std::vector<std::int32_t> heapPi;
    std::int32_t* pi = stackPi;
    if (kwLen > 256)
    {
      heapPi.resize(static_cast<std::size_t>(kwLen));
      pi = heapPi.data();
    }
    buildKmpPrefix(kw, kwLen, pi);
    return containsAsciiKmpCaseSensitive(label + from, labelLen - from, kw, kwLen, pi);
  };

#ifdef __wasm_simd128__
  const v128_t vFirst = wasm_i8x16_splat(static_cast<std::int8_t>(first));
  const v128_t vProbe = wasm_i8x16_splat(static_cast<std::int8_t>(probe));
  for (; pos + 15 <= lastPos; pos += 16)
  {
    const v128_t blockFirst = wasm_v128_load(label + pos);
    const v128_t blockProbe = wasm_v128_load(label + pos + probeOffset);
    const v128_t eq = wasm_v128_and(
      wasm_i8x16_eq(blockFirst, vFirst),
      wasm_i8x16_eq(blockProbe, vProbe));
    std::uint32_t mask = static_cast<std::uint32_t>(wasm_i8x16_bitmask(eq));
    while (mask != 0u)
    {
      const int bit = __builtin_ctz(mask);
      if (matchMiddleCaseSensitive(label + pos + bit + 1, kw + 1, verifyLen))
        return true;
      if (kwLen >= 8 && ++falsePositives > 8)
        return fallbackKmp(pos + bit + 1);
      mask &= (mask - 1u);
    }
  }
#endif

  for (; pos <= lastPos; ++pos)
  {
    if (label[pos] == first && label[pos + probeOffset] == probe)
    {
      if (matchMiddleCaseSensitive(label + pos + 1, kw + 1, verifyLen))
        return true;
      if (kwLen >= 8 && ++falsePositives > 8)
        return fallbackKmp(pos + 1);
    }
  }
  return false;
}

[[gnu::always_inline]] inline bool containsAsciiPreparedCaseInsensitive(
  const unsigned char* label,
  std::int32_t labelLen,
  const unsigned char* lowerKw,
  std::int32_t kwLen) noexcept
{
  if (labelLen < kwLen)
    return false;

  const unsigned char first = lowerKw[0];
  if (kwLen == 1)
  {
    std::int32_t pos = 0;
#ifdef __wasm_simd128__
    const v128_t vFirst = wasm_i8x16_splat(static_cast<std::int8_t>(first));
    for (; pos + 16 <= labelLen; pos += 16)
    {
      const v128_t v = simdAsciiLower(wasm_v128_load(label + pos));
      if (wasm_i8x16_bitmask(wasm_i8x16_eq(v, vFirst)) != 0)
        return true;
    }
#endif
    for (; pos < labelLen; ++pos)
    {
      if (kAsciiLowerLut[label[pos]] == first)
        return true;
    }
    return false;
  }

  const std::int32_t probeOffset = selectProbeOffset(lowerKw, kwLen);
  const unsigned char probe = lowerKw[probeOffset];
  const std::int32_t lastPos = labelLen - kwLen;
  const std::int32_t verifyLen = (probeOffset == kwLen - 1) ? (kwLen - 2) : (kwLen - 1);
  std::int32_t pos = 0;
  std::int32_t falsePositives = 0;

  auto fallbackKmp = [&](std::int32_t from) noexcept -> bool {
    std::int32_t stackPi[256];
    std::vector<std::int32_t> heapPi;
    std::int32_t* pi = stackPi;
    if (kwLen > 256)
    {
      heapPi.resize(static_cast<std::size_t>(kwLen));
      pi = heapPi.data();
    }
    buildKmpPrefix(lowerKw, kwLen, pi);
    return containsAsciiKmpCaseInsensitive(label + from, labelLen - from, lowerKw, kwLen, pi);
  };

#ifdef __wasm_simd128__
  const bool firstIsAlpha = first >= static_cast<std::uint8_t>('a') && first <= static_cast<std::uint8_t>('z');
  const bool probeIsAlpha = probe >= static_cast<std::uint8_t>('a') && probe <= static_cast<std::uint8_t>('z');
  const v128_t vFirst = wasm_i8x16_splat(static_cast<std::int8_t>(first));
  const v128_t vProbe = wasm_i8x16_splat(static_cast<std::int8_t>(probe));
  const v128_t vFirstOr = wasm_i8x16_splat(firstIsAlpha ? 0x20 : 0);
  const v128_t vProbeOr = wasm_i8x16_splat(probeIsAlpha ? 0x20 : 0);
  for (; pos + 15 <= lastPos; pos += 16)
  {
    const v128_t blockFirst = wasm_v128_or(wasm_v128_load(label + pos), vFirstOr);
    const v128_t blockProbe = wasm_v128_or(wasm_v128_load(label + pos + probeOffset), vProbeOr);
    const v128_t eq = wasm_v128_and(
      wasm_i8x16_eq(blockFirst, vFirst),
      wasm_i8x16_eq(blockProbe, vProbe));
    std::uint32_t mask = static_cast<std::uint32_t>(wasm_i8x16_bitmask(eq));
    while (mask != 0u)
    {
      const int bit = __builtin_ctz(mask);
      if (matchMiddleCaseInsensitive(label + pos + bit + 1, lowerKw + 1, verifyLen))
        return true;
      if (kwLen >= 8 && ++falsePositives > 8)
        return fallbackKmp(pos + bit + 1);
      mask &= (mask - 1u);
    }
  }
#endif

  for (; pos <= lastPos; ++pos)
  {
    if (kAsciiLowerLut[label[pos]] == first &&
        kAsciiLowerLut[label[pos + probeOffset]] == probe)
    {
      if (matchMiddleCaseInsensitive(label + pos + 1, lowerKw + 1, verifyLen))
        return true;
      if (kwLen >= 8 && ++falsePositives > 8)
        return fallbackKmp(pos + 1);
    }
  }
  return false;
}

void estimateRowHeightsBuffer(std::span<const std::int32_t> textLengths,
                              double rowWidth,
                              double charWidth,
                              double lineHeight,
                              double padding,
                              std::span<double> output) noexcept
{
  const double charsPerLine = std::max(1.0, std::floor(rowWidth / charWidth));
  const std::size_t n = textLengths.size();
  const std::int32_t* in = textLengths.data();
  double* out = output.data();
  std::size_t i = 0;

#ifdef __wasm_simd128__
  const v128_t vCpl = wasm_f64x2_splat(charsPerLine);
  const v128_t vLineHeight = wasm_f64x2_splat(lineHeight);
  const v128_t vPadding = wasm_f64x2_splat(padding);

  for (; i + 4 <= n; i += 4)
  {
    const v128_t vi = wasm_v128_load(in + i);
    const v128_t vf0 = wasm_f64x2_convert_low_i32x4(vi);
    const v128_t viHi = wasm_i32x4_shuffle(vi, vi, 2, 3, 2, 3);
    const v128_t vf1 = wasm_f64x2_convert_low_i32x4(viHi);

    const v128_t lines0 = wasm_f64x2_ceil(wasm_f64x2_div(vf0, vCpl));
    const v128_t lines1 = wasm_f64x2_ceil(wasm_f64x2_div(vf1, vCpl));

    const v128_t h0 = wasm_f64x2_add(wasm_f64x2_mul(lines0, vLineHeight), vPadding);
    const v128_t h1 = wasm_f64x2_add(wasm_f64x2_mul(lines1, vLineHeight), vPadding);

    wasm_v128_store(out + i, h0);
    wasm_v128_store(out + i + 2, h1);
  }
#endif

  for (; i < n; ++i)
  {
    const double lines = std::ceil(static_cast<double>(in[i]) / charsPerLine);
    out[i] = lines * lineHeight + padding;
  }
}

[[gnu::always_inline]] inline int hexDigitValue(unsigned char c) noexcept
{
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

// Returns 0 for format mismatch (empty output), 1 for valid, -1 for invalid hex digits
int parseHexRgb(std::string_view hex, std::uint32_t& rgbValue) noexcept
{
  if (hex.size() != 7 || hex[0] != '#')
    return 0;

  std::uint32_t value = 0;
  for (std::size_t i = 1; i < 7; ++i)
  {
    const int d = hexDigitValue(static_cast<unsigned char>(hex[i]));
    if (d < 0)
      return -1;
    value = (value << 4) | static_cast<std::uint32_t>(d);
  }
  rgbValue = value;
  return 1;
}

void appendFixed1(char*& cursor, double value) noexcept
{
  const long long tenths = static_cast<long long>(std::llround(value * 10.0));
  unsigned long long absTenths = tenths < 0 ? static_cast<unsigned long long>(-tenths)
                                            : static_cast<unsigned long long>(tenths);
  if (tenths < 0)
    *cursor++ = '-';
  unsigned long long intPart = absTenths / 10ULL;
  const unsigned long long fracPart = absTenths % 10ULL;
  char digits[20];
  int len = 0;
  do
  {
    digits[len++] = static_cast<char>('0' + (intPart % 10ULL));
    intPart /= 10ULL;
  } while (intPart > 0);
  while (len > 0)
    *cursor++ = digits[--len];
  *cursor++ = '.';
  *cursor++ = static_cast<char>('0' + fracPart);
}
} // namespace

extern "C"
{
EMSCRIPTEN_KEEPALIVE void sort_numbers_buffer(double* data,
                                              std::size_t len,
                                              int ascending)
{
  sortNumbersBuffer({data, len}, ascending != 0);
}

EMSCRIPTEN_KEEPALIVE void sort_number_indices_buffer(
  const double* values,
  std::uint32_t* indices,
  std::size_t len,
  int ascending)
{
  sortNumberIndicesBuffer({values, len}, {indices, len}, ascending != 0);
}

EMSCRIPTEN_KEEPALIVE void sort_ascii_indices_buffer(
  const unsigned char* labels,
  const std::int32_t* offsets,
  const std::int32_t* lengths,
  std::uint32_t* indices,
  std::size_t count,
  int ascending)
{
  sortAsciiIndicesBuffer(labels, offsets, lengths, indices, count, ascending != 0);
}

EMSCRIPTEN_KEEPALIVE void estimate_row_heights_buffer(
  const std::int32_t* lengths,
  std::size_t len,
  double rowWidth,
  double charWidth,
  double lineHeight,
  double padding,
  double* out)
{
  estimateRowHeightsBuffer(
    {lengths, len}, rowWidth, charWidth, lineHeight, padding, {out, len});
}

// Check if offsets are monotonically non-decreasing (SIMD128 fast verify, ~0.02ms for 100k)
bool areOffsetsNonDecreasing(const std::int32_t* offsets,
                             const std::int32_t* lengths,
                             std::int32_t count) noexcept
{
  if (count <= 1)
    return true;
  if (offsets[0] < 0 || lengths[0] < 0)
    return false;
  for (std::int32_t i = 1; i < count; ++i)
  {
    if (offsets[i] < offsets[i - 1] + lengths[i - 1] || lengths[i] < 0)
      return false;
  }
  return true;
}

[[gnu::always_inline]] inline std::int32_t findRowForBytePos(
  const std::int32_t* offsets,
  std::int32_t count,
  std::int32_t lowHint,
  std::int32_t bytePos) noexcept
{
  // Fast exponential search from lowHint (matches are scanned monotonically left-to-right)
  std::int32_t lo = lowHint;
  if (lo + 1 < count && offsets[lo + 1] <= bytePos)
  {
    std::int32_t step = 1;
    while (lo + step < count && offsets[lo + step] <= bytePos)
    {
      lo += step;
      step <<= 1;
    }
    std::int32_t hi = std::min(count, lo + step);
    while (lo + 1 < hi)
    {
      const std::int32_t mid = lo + ((hi - lo) >> 1);
      if (offsets[mid] <= bytePos)
        lo = mid;
      else
        hi = mid;
    }
  }
  return lo;
}

EMSCRIPTEN_KEEPALIVE std::int32_t filter_ascii_indices_buffer(
  const unsigned char* labels,
  const std::int32_t* offsets,
  const std::int32_t* lengths,
  std::int32_t count,
  const unsigned char* keyword,
  std::int32_t keywordLength,
  int caseSensitive,
  std::int32_t* out)
{
  if (count <= 0)
    return 0;

  if (keywordLength <= 0)
  {
    for (std::int32_t i = 0; i < count; ++i)
      out[i] = i;
    return count;
  }

  // Flat-buffer continuous SIMD128 scan when offsets are non-overlapping & ordered
  // (always true for createAsciiFilterIndex). Scans 64 bytes/iter, touching offsets[] ONLY on hits!
#ifdef __wasm_simd128__
  if (count >= 64 && areOffsetsNonDecreasing(offsets, lengths, count))
  {
    const std::int32_t totalBytes = offsets[count - 1] + lengths[count - 1];
    if (totalBytes >= keywordLength)
    {
      unsigned char stackLower[256];
      std::vector<unsigned char> heapLower;
      const unsigned char* kw = keyword;
      if (caseSensitive == 0)
      {
        unsigned char* lowerBuf = stackLower;
        if (keywordLength > 256)
        {
          heapLower.resize(static_cast<std::size_t>(keywordLength));
          lowerBuf = heapLower.data();
        }
        for (std::int32_t k = 0; k < keywordLength; ++k)
          lowerBuf[k] = toAsciiLower(keyword[k]);
        kw = lowerBuf;
      }

      const unsigned char first = kw[0];
      const std::int32_t probeOffset = keywordLength > 1 ? selectProbeOffset(kw, keywordLength) : 0;
      const unsigned char probe = kw[probeOffset];
      const std::int32_t verifyLen = (probeOffset == keywordLength - 1) ? (keywordLength - 2) : (keywordLength - 1);
      const std::int32_t limit = totalBytes - keywordLength;
      const v128_t vFirst = wasm_i8x16_splat(static_cast<std::int8_t>(first));
      const v128_t vProbe = wasm_i8x16_splat(static_cast<std::int8_t>(probe));

      std::int32_t matchedCount = 0;
      std::int32_t rowHint = 0;
      std::int32_t lastEmittedRow = -1;
      std::int32_t skipUntil = offsets[0];
      std::int32_t pos = offsets[0];
      std::int32_t falsePositives = 0;
      const std::int32_t fpBudget = keywordLength >= 8 ? std::max<std::int32_t>(64, (totalBytes / keywordLength) * 2) : 0;

      auto handleHit = [&](std::int32_t hitPos) noexcept -> std::int32_t {
        const std::int32_t row = findRowForBytePos(offsets, count, rowHint, hitPos);
        rowHint = row;
        if (row == lastEmittedRow)
          return skipUntil;
        const std::int32_t rowEnd = offsets[row] + lengths[row];
        if (hitPos >= offsets[row] && hitPos + keywordLength <= rowEnd)
        {
          out[matchedCount++] = row;
          lastEmittedRow = row;
          skipUntil = (row + 1 < count) ? offsets[row + 1] : (limit + 1);
        }
        return skipUntil;
      };

      auto finishRemainingWithKmp = [&](std::int32_t hitPos) noexcept -> std::int32_t {
        const std::int32_t curRow = findRowForBytePos(offsets, count, rowHint, hitPos);
        const std::int32_t startRow = (curRow == lastEmittedRow) ? (curRow + 1) : curRow;
        std::int32_t stackPi[256];
        std::vector<std::int32_t> heapPi;
        std::int32_t* pi = stackPi;
        if (keywordLength > 256)
        {
          heapPi.resize(static_cast<std::size_t>(keywordLength));
          pi = heapPi.data();
        }
        buildKmpPrefix(kw, keywordLength, pi);
        if (caseSensitive != 0)
        {
          for (std::int32_t r = startRow; r < count; ++r)
          {
            if (containsAsciiKmpCaseSensitive(labels + offsets[r], lengths[r], kw, keywordLength, pi))
              out[matchedCount++] = r;
          }
        }
        else
        {
          for (std::int32_t r = startRow; r < count; ++r)
          {
            if (containsAsciiKmpCaseInsensitive(labels + offsets[r], lengths[r], kw, keywordLength, pi))
              out[matchedCount++] = r;
          }
        }
        return matchedCount;
      };

      if (caseSensitive != 0)
      {
        if (keywordLength == 1)
        {
          while (pos + 63 <= limit)
          {
            const v128_t e0 = wasm_i8x16_eq(wasm_v128_load(labels + pos), vFirst);
            const v128_t e1 = wasm_i8x16_eq(wasm_v128_load(labels + pos + 16), vFirst);
            const v128_t e2 = wasm_i8x16_eq(wasm_v128_load(labels + pos + 32), vFirst);
            const v128_t e3 = wasm_i8x16_eq(wasm_v128_load(labels + pos + 48), vFirst);
            const v128_t any = wasm_v128_or(wasm_v128_or(e0, e1), wasm_v128_or(e2, e3));
            const std::int32_t nextBlockPos = pos + 64;
            if (wasm_v128_any_true(any))
            {
              const std::uint32_t masks[4] = {
                static_cast<std::uint32_t>(wasm_i8x16_bitmask(e0)),
                static_cast<std::uint32_t>(wasm_i8x16_bitmask(e1)),
                static_cast<std::uint32_t>(wasm_i8x16_bitmask(e2)),
                static_cast<std::uint32_t>(wasm_i8x16_bitmask(e3)),
              };
              for (int lane = 0; lane < 4; ++lane)
              {
                std::uint32_t m = masks[lane];
                while (m != 0u)
                {
                  const std::int32_t hit = pos + (lane << 4) + __builtin_ctz(m);
                  m &= (m - 1u);
                  if (hit < skipUntil)
                    continue;
                  if (handleHit(hit) >= nextBlockPos)
                    goto next_cs1_block;
                }
              }
            }
          next_cs1_block:
            pos = std::max(nextBlockPos, skipUntil);
          }
          for (; pos <= limit; ++pos)
          {
            if (labels[pos] == first)
            {
              const std::int32_t nextPos = handleHit(pos);
              if (nextPos > pos + 1)
                pos = nextPos - 1;
            }
          }
          return matchedCount;
        }

        while (pos + 63 <= limit)
        {
          const v128_t e0 = wasm_v128_and(
            wasm_i8x16_eq(wasm_v128_load(labels + pos), vFirst),
            wasm_i8x16_eq(wasm_v128_load(labels + pos + probeOffset), vProbe));
          const v128_t e1 = wasm_v128_and(
            wasm_i8x16_eq(wasm_v128_load(labels + pos + 16), vFirst),
            wasm_i8x16_eq(wasm_v128_load(labels + pos + 16 + probeOffset), vProbe));
          const v128_t e2 = wasm_v128_and(
            wasm_i8x16_eq(wasm_v128_load(labels + pos + 32), vFirst),
            wasm_i8x16_eq(wasm_v128_load(labels + pos + 32 + probeOffset), vProbe));
          const v128_t e3 = wasm_v128_and(
            wasm_i8x16_eq(wasm_v128_load(labels + pos + 48), vFirst),
            wasm_i8x16_eq(wasm_v128_load(labels + pos + 48 + probeOffset), vProbe));
          const v128_t any = wasm_v128_or(wasm_v128_or(e0, e1), wasm_v128_or(e2, e3));
          const std::int32_t nextBlockPos = pos + 64;
          if (wasm_v128_any_true(any))
          {
            const std::uint32_t masks[4] = {
              static_cast<std::uint32_t>(wasm_i8x16_bitmask(e0)),
              static_cast<std::uint32_t>(wasm_i8x16_bitmask(e1)),
              static_cast<std::uint32_t>(wasm_i8x16_bitmask(e2)),
              static_cast<std::uint32_t>(wasm_i8x16_bitmask(e3)),
            };
            for (int lane = 0; lane < 4; ++lane)
            {
              std::uint32_t m = masks[lane];
              while (m != 0u)
              {
                const std::int32_t hit = pos + (lane << 4) + __builtin_ctz(m);
                m &= (m - 1u);
                if (hit < skipUntil)
                  continue;
                if (matchMiddleCaseSensitive(labels + hit + 1, kw + 1, verifyLen))
                {
                  if (handleHit(hit) >= nextBlockPos)
                    goto next_cs_block;
                }
                else if (fpBudget > 0 && ++falsePositives > fpBudget)
                {
                  return finishRemainingWithKmp(hit);
                }
              }
            }
          }
        next_cs_block:
          pos = std::max(nextBlockPos, skipUntil);
        }
        for (; pos <= limit; ++pos)
        {
          if (labels[pos] == first && labels[pos + probeOffset] == probe)
          {
            if (matchMiddleCaseSensitive(labels + pos + 1, kw + 1, verifyLen))
            {
              const std::int32_t nextPos = handleHit(pos);
              if (nextPos > pos + 1)
                pos = nextPos - 1;
            }
            else if (fpBudget > 0 && ++falsePositives > fpBudget)
            {
              return finishRemainingWithKmp(pos);
            }
          }
        }
        return matchedCount;
      }

      // Case-insensitive continuous 64-byte SIMD128 scan using (b | 0x20) == c for ASCII alpha
      const bool firstIsAlpha = first >= static_cast<std::uint8_t>('a') && first <= static_cast<std::uint8_t>('z');
      const v128_t vFirstOr = wasm_i8x16_splat(firstIsAlpha ? 0x20 : 0);
      if (keywordLength == 1)
      {
        while (pos + 63 <= limit)
        {
          const v128_t e0 = wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos), vFirstOr), vFirst);
          const v128_t e1 = wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 16), vFirstOr), vFirst);
          const v128_t e2 = wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 32), vFirstOr), vFirst);
          const v128_t e3 = wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 48), vFirstOr), vFirst);
          const v128_t any = wasm_v128_or(wasm_v128_or(e0, e1), wasm_v128_or(e2, e3));
          const std::int32_t nextBlockPos = pos + 64;
          if (wasm_v128_any_true(any))
          {
            const std::uint32_t masks[4] = {
              static_cast<std::uint32_t>(wasm_i8x16_bitmask(e0)),
              static_cast<std::uint32_t>(wasm_i8x16_bitmask(e1)),
              static_cast<std::uint32_t>(wasm_i8x16_bitmask(e2)),
              static_cast<std::uint32_t>(wasm_i8x16_bitmask(e3)),
            };
            for (int lane = 0; lane < 4; ++lane)
            {
              std::uint32_t m = masks[lane];
              while (m != 0u)
              {
                const std::int32_t hit = pos + (lane << 4) + __builtin_ctz(m);
                m &= (m - 1u);
                if (hit < skipUntil)
                  continue;
                if (handleHit(hit) >= nextBlockPos)
                  goto next_ci1_block;
              }
            }
          }
        next_ci1_block:
          pos = std::max(nextBlockPos, skipUntil);
        }
        for (; pos <= limit; ++pos)
        {
          if (kAsciiLowerLut[labels[pos]] == first)
          {
            const std::int32_t nextPos = handleHit(pos);
            if (nextPos > pos + 1)
              pos = nextPos - 1;
          }
        }
        return matchedCount;
      }

      const bool probeIsAlpha = probe >= static_cast<std::uint8_t>('a') && probe <= static_cast<std::uint8_t>('z');
      const v128_t vProbeOr = wasm_i8x16_splat(probeIsAlpha ? 0x20 : 0);
      while (pos + 63 <= limit)
      {
        const v128_t e0 = wasm_v128_and(
          wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos), vFirstOr), vFirst),
          wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + probeOffset), vProbeOr), vProbe));
        const v128_t e1 = wasm_v128_and(
          wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 16), vFirstOr), vFirst),
          wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 16 + probeOffset), vProbeOr), vProbe));
        const v128_t e2 = wasm_v128_and(
          wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 32), vFirstOr), vFirst),
          wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 32 + probeOffset), vProbeOr), vProbe));
        const v128_t e3 = wasm_v128_and(
          wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 48), vFirstOr), vFirst),
          wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 48 + probeOffset), vProbeOr), vProbe));
        const v128_t any = wasm_v128_or(wasm_v128_or(e0, e1), wasm_v128_or(e2, e3));
        const std::int32_t nextBlockPos = pos + 64;
        if (wasm_v128_any_true(any))
        {
          const std::uint32_t masks[4] = {
            static_cast<std::uint32_t>(wasm_i8x16_bitmask(e0)),
            static_cast<std::uint32_t>(wasm_i8x16_bitmask(e1)),
            static_cast<std::uint32_t>(wasm_i8x16_bitmask(e2)),
            static_cast<std::uint32_t>(wasm_i8x16_bitmask(e3)),
          };
          for (int lane = 0; lane < 4; ++lane)
          {
            std::uint32_t m = masks[lane];
            while (m != 0u)
            {
              const std::int32_t hit = pos + (lane << 4) + __builtin_ctz(m);
              m &= (m - 1u);
              if (hit < skipUntil)
                continue;
              if (matchMiddleCaseInsensitive(labels + hit + 1, kw + 1, verifyLen))
              {
                if (handleHit(hit) >= nextBlockPos)
                  goto next_ci_block;
              }
              else if (fpBudget > 0 && ++falsePositives > fpBudget)
              {
                return finishRemainingWithKmp(hit);
              }
            }
          }
        }
      next_ci_block:
        pos = std::max(nextBlockPos, skipUntil);
      }
      for (; pos <= limit; ++pos)
      {
        if (kAsciiLowerLut[labels[pos]] == first &&
            kAsciiLowerLut[labels[pos + probeOffset]] == probe)
        {
          if (matchMiddleCaseInsensitive(labels + pos + 1, kw + 1, verifyLen))
          {
            const std::int32_t nextPos = handleHit(pos);
            if (nextPos > pos + 1)
              pos = nextPos - 1;
          }
          else if (fpBudget > 0 && ++falsePositives > fpBudget)
          {
            return finishRemainingWithKmp(pos);
          }
        }
      }
      return matchedCount;
    }
    return 0;
  }
#endif

  std::int32_t matchedCount = 0;
  if (caseSensitive != 0)
  {
    for (std::int32_t i = 0; i < count; ++i)
    {
      if (containsAsciiPreparedCaseSensitive(
            labels + offsets[i], lengths[i], keyword, keywordLength))
      {
        out[matchedCount++] = i;
      }
    }
    return matchedCount;
  }

  unsigned char stackLower[256];
  std::vector<unsigned char> heapLower;
  unsigned char* lowerKw = stackLower;
  if (keywordLength > 256)
  {
    heapLower.resize(static_cast<std::size_t>(keywordLength));
    lowerKw = heapLower.data();
  }
  for (std::int32_t k = 0; k < keywordLength; ++k)
    lowerKw[k] = toAsciiLower(keyword[k]);

  for (std::int32_t i = 0; i < count; ++i)
  {
    if (containsAsciiPreparedCaseInsensitive(
          labels + offsets[i], lengths[i], lowerKw, keywordLength))
    {
      out[matchedCount++] = i;
    }
  }
  return matchedCount;
}

EMSCRIPTEN_KEEPALIVE std::int32_t filter_ascii_candidate_indices_buffer(
  const unsigned char* labels,
  const std::int32_t* offsets,
  const std::int32_t* lengths,
  const std::uint32_t* candidates,
  std::int32_t candidateCount,
  const unsigned char* keyword,
  std::int32_t keywordLength,
  int caseSensitive,
  std::uint32_t* out)
{
  if (keywordLength <= 0)
  {
    if (candidateCount > 0)
      std::memcpy(out, candidates, static_cast<std::size_t>(candidateCount) * sizeof(std::uint32_t));
    return candidateCount;
  }

  std::int32_t matchedCount = 0;
  if (caseSensitive != 0)
  {
    for (std::int32_t pos = 0; pos < candidateCount; ++pos)
    {
      const std::uint32_t idx = candidates[pos];
      if (containsAsciiPreparedCaseSensitive(
            labels + offsets[idx], lengths[idx], keyword, keywordLength))
      {
        out[matchedCount++] = idx;
      }
    }
    return matchedCount;
  }

  unsigned char stackLower[256];
  std::vector<unsigned char> heapLower;
  unsigned char* lowerKw = stackLower;
  if (keywordLength > 256)
  {
    heapLower.resize(static_cast<std::size_t>(keywordLength));
    lowerKw = heapLower.data();
  }
  for (std::int32_t k = 0; k < keywordLength; ++k)
    lowerKw[k] = toAsciiLower(keyword[k]);

  for (std::int32_t pos = 0; pos < candidateCount; ++pos)
  {
    const std::uint32_t idx = candidates[pos];
    if (containsAsciiPreparedCaseInsensitive(
          labels + offsets[idx], lengths[idx], lowerKw, keywordLength))
    {
      out[matchedCount++] = idx;
    }
  }
  return matchedCount;
}
}

// ─────────────────────────────────
// § 1  大型数组排序（字符串）
// ─────────────────────────────────

void sortStrings(val arr, bool ascending)
{
  const unsigned len = arr["length"].as<unsigned>();
  std::vector<std::string> buf(len);
  for (unsigned i = 0; i < len; ++i)
    buf[i] = arr[i].as<std::string>();

  if (ascending)
    std::sort(buf.begin(), buf.end(), std::less<>{});
  else
    std::sort(buf.begin(), buf.end(), std::greater<>{});

  for (unsigned i = 0; i < len; ++i)
    arr.set(i, val(buf[i]));
}

// ─────────────────────────────────
// § 2  关键词过滤，返回命中下标数组
// ─────────────────────────────────

val filterIndices(val arr, std::string keyword, bool caseSensitive)
{
  const unsigned len = arr["length"].as<unsigned>();
  val result = val::array();
  unsigned resultLen = 0;

  if (caseSensitive)
  {
    for (unsigned i = 0; i < len; ++i)
    {
      std::string item = arr[i].as<std::string>();
      if (item.find(keyword) != std::string::npos)
        result.set(resultLen++, val(i));
    }
    return result;
  }

  for (char& ch : keyword)
    ch = static_cast<char>(toAsciiLower(static_cast<unsigned char>(ch)));

  for (unsigned i = 0; i < len; ++i)
  {
    std::string item = arr[i].as<std::string>();
    if (containsAsciiPreparedCaseInsensitive(
          reinterpret_cast<const unsigned char*>(item.data()),
          static_cast<std::int32_t>(item.size()),
          reinterpret_cast<const unsigned char*>(keyword.data()),
          static_cast<std::int32_t>(keyword.size())))
    {
      result.set(resultLen++, val(i));
    }
  }
  return result;
}

// ─────────────────────────────────
// § 3  颜色空间互转（ColorPicker）
// ─────────────────────────────────

struct RGB
{
  double r, g, b;
};
struct HSL
{
  double h, s, l;
};

static double hue2rgb(double p, double q, double t) noexcept
{
  if (t < 0)
    t += 1;
  if (t > 1)
    t -= 1;
  if (t < 1.0 / 6)
    return p + (q - p) * 6 * t;
  if (t < 1.0 / 2)
    return q;
  if (t < 2.0 / 3)
    return p + (q - p) * (2.0 / 3 - t) * 6;
  return p;
}

RGB hslToRgb(double h, double s, double l) noexcept
{
  if (s == 0)
    return {l, l, l};
  double q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  double p = 2 * l - q;
  return {hue2rgb(p, q, h + 1.0 / 3),
          hue2rgb(p, q, h),
          hue2rgb(p, q, h - 1.0 / 3)};
}

HSL rgbToHsl(double r, double g, double b) noexcept
{
  const double minV = std::min({r, g, b});
  const double maxV = std::max({r, g, b});
  double h = 0, s = 0, l = (maxV + minV) / 2;
  if (maxV != minV)
  {
    double d = maxV - minV;
    s = l > 0.5 ? d / (2 - maxV - minV) : d / (maxV + minV);
    if (maxV == r)
      h = (g - b) / d + (g < b ? 6 : 0);
    else if (maxV == g)
      h = (b - r) / d + 2;
    else
      h = (r - g) / d + 4;
    h /= 6;
  }
  return {h, s, l};
}

std::string hexToHsl(std::string hex)
{
  std::uint32_t rgbValue = 0;
  const int status = parseHexRgb(hex, rgbValue);
  if (status == 0)
    return "";
  if (status < 0)
    return "__INVALID_HEX__";

  const double r = ((rgbValue >> 16) & 0xFF) / 255.0;
  const double g = ((rgbValue >> 8) & 0xFF) / 255.0;
  const double b = (rgbValue & 0xFF) / 255.0;
  const auto [h, s, l] = rgbToHsl(r, g, b);

  char buf[64];
  char* cur = buf;
  std::memcpy(cur, "hsl(", 4);
  cur += 4;
  appendFixed1(cur, h * 360.0);
  *cur++ = ',';
  appendFixed1(cur, s * 100.0);
  *cur++ = '%';
  *cur++ = ',';
  appendFixed1(cur, l * 100.0);
  *cur++ = '%';
  *cur++ = ')';
  return std::string(buf, static_cast<std::size_t>(cur - buf));
}

std::string hslToHex(double h, double s, double l)
{
  constexpr char kHex[] = "0123456789ABCDEF";
  const auto [r, g, b] = hslToRgb(h / 360.0, s / 100.0, l / 100.0);
  const unsigned int ri = static_cast<unsigned int>(std::round(r * 255.0)) & 0xFFu;
  const unsigned int gi = static_cast<unsigned int>(std::round(g * 255.0)) & 0xFFu;
  const unsigned int bi = static_cast<unsigned int>(std::round(b * 255.0)) & 0xFFu;
  char buf[7] = {
    '#',
    kHex[ri >> 4], kHex[ri & 0xFu],
    kHex[gi >> 4], kHex[gi & 0xFu],
    kHex[bi >> 4], kHex[bi & 0xFu],
  };
  return std::string(buf, 7);
}

// ─────────────────────────────────
// § 4  任意精度小数舍入（InputNumber）
// ─────────────────────────────────

double roundToPrecision(double value, int precision) noexcept
{
  double factor = std::pow(10.0, precision);
  return std::round(value * factor) / factor;
}

double clampAndRound(double value, double min, double max, int precision) noexcept
{
  double clamped = std::clamp(value, min, max);
  return roundToPrecision(clamped, precision);
}

// ─────────────────────────────────
// § 6  版本查询
// ─────────────────────────────────
std::string version() { return "1.0.0-es2022"; }

EMSCRIPTEN_BINDINGS(ep_wasm)
{
  function("sortStrings", &sortStrings);
  function("filterIndices", &filterIndices);
  function("hexToHsl", &hexToHsl);
  function("hslToHex", &hslToHex);
  function("roundToPrecision", &roundToPrecision);
  function("clampAndRound", &clampAndRound);
  function("version", &version);
}
