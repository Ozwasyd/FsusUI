/**
 * FsusUI WASM Module — C++23 / Emscripten + WASM SIMD128 (Zero-embind C ABI)
 *
 * 覆盖重计算场景：
 *   1. 大型数值数组排序（11-bit LSD Radix Sort，6 遍跳过不变位 + 直写输出缓冲）
 *   2. 大型 ASCII 索引排序（8-byte 前缀缓存 + 位掩码非空桶 MSD Radix）
 *   3. 关键词过滤（SIMD128 64B/iter 向量化双字节探测 + SIMD/SWAR 中段验证 + 预备模式提升）
 *   4. 文档原始 ASCII 搜索（SIMD128 大小写无关 + 整词边界匹配）
 *   5. 行高估算（SIMD128 f64x2 向量化）
 */

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <emscripten/emscripten.h>
#include <functional>
#include <span>
#include <vector>

#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif

// Strip musl vfprintf/WASI stdio pulled in by libc++'s default -fno-exceptions abort handler.
_LIBCPP_BEGIN_NAMESPACE_STD
[[noreturn]] _LIBCPP_OVERRIDABLE_FUNC_VIS void __libcpp_verbose_abort(char const*, ...) noexcept
{
  __builtin_trap();
}
_LIBCPP_END_NAMESPACE_STD

namespace
{
constexpr char kEpWasmVersion[] = "1.0.0-es2022";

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

constexpr std::array<unsigned char, 256> kAsciiWordLut = []() {
  std::array<unsigned char, 256> lut{};
  for (std::size_t i = 0; i < 256; ++i)
  {
    const bool isWord =
      (i >= '0' && i <= '9') ||
      (i >= 'A' && i <= 'Z') ||
      (i >= 'a' && i <= 'z') ||
      i == '_';
    lut[i] = isWord ? 1u : 0u;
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

// Static BSS histograms for 11-bit radix (6 passes: 11+11+11+11+11+9 = 64 bits)
// Keeps WASM execution stack tiny (< 8 KB peak).
std::uint32_t g_radixCounts11[6][2048];
std::uint32_t g_radixOffsets11[2048];

struct AsciiPackedFrame
{
  std::uint32_t start;
  std::uint32_t len;
  std::int32_t depth;
  std::uint8_t lane; // 0..7 within cached 8-byte key; 8 = needs repack at depth
  std::uint8_t inAux;
  std::uint8_t hasNul;
};

std::vector<AsciiPackedFrame> g_asciiStack;

[[gnu::always_inline]] inline std::uint64_t doubleToSortableKey(
  double value,
  bool ascending,
  bool& hasNaN) noexcept
{
  std::uint64_t bits = std::bit_cast<std::uint64_t>(value);
  if ((bits & 0x7FF0000000000000ULL) == 0x7FF0000000000000ULL &&
      (bits & 0x000FFFFFFFFFFFFFULL) != 0ULL) [[unlikely]]
  {
    hasNaN = true;
    return 0;
  }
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

  std::memset(g_radixCounts11, 0, sizeof(g_radixCounts11));
  bool hasNaN = false;
  const double* inPtr = data.data();
  for (std::size_t i = 0; i < n; ++i)
  {
    const std::uint64_t key = doubleToSortableKey(inPtr[i], ascending, hasNaN);
    src[i] = key;
    ++g_radixCounts11[0][key & 0x7FFu];
    ++g_radixCounts11[1][(key >> 11) & 0x7FFu];
    ++g_radixCounts11[2][(key >> 22) & 0x7FFu];
    ++g_radixCounts11[3][(key >> 33) & 0x7FFu];
    ++g_radixCounts11[4][(key >> 44) & 0x7FFu];
    ++g_radixCounts11[5][key >> 55];
  }

  if (hasNaN) [[unlikely]]
  {
    if (ascending)
      std::sort(data.begin(), data.end());
    else
      std::sort(data.begin(), data.end(), std::greater<>{});
    return;
  }

  constexpr int kShifts[6] = {0, 11, 22, 33, 44, 55};
  constexpr std::uint32_t kMasks[6] = {0x7FFu, 0x7FFu, 0x7FFu, 0x7FFu, 0x7FFu, 0x1FFu};
  constexpr int kBucketCounts[6] = {2048, 2048, 2048, 2048, 2048, 512};

  for (int pass = 0; pass < 6; ++pass)
  {
    const int shift = kShifts[pass];
    const std::uint32_t mask = kMasks[pass];
    const std::uint32_t firstBucket =
      static_cast<std::uint32_t>((src[0] >> shift) & mask);
    if (g_radixCounts11[pass][firstBucket] == n)
      continue;

    const int bucketCount = kBucketCounts[pass];
    const std::uint32_t* cnt = g_radixCounts11[pass];
    std::uint32_t sum = 0;
    for (int b = 0; b < bucketCount; ++b)
    {
      g_radixOffsets11[b] = sum;
      sum += cnt[b];
    }

    for (std::size_t i = 0; i < n; ++i)
    {
      const std::uint64_t key = src[i];
      const std::uint32_t bucket =
        static_cast<std::uint32_t>((key >> shift) & mask);
      dst[g_radixOffsets11[bucket]++] = key;
    }

    std::swap(src, dst);
  }

  double* outPtr = data.data();
  for (std::size_t i = 0; i < n; ++i)
  {
    outPtr[i] = sortableKeyToDouble(src[i], ascending);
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

  std::memset(g_radixCounts11, 0, sizeof(g_radixCounts11));
  bool hasNaN = false;
  const double* valPtr = values.data();
  for (std::size_t i = 0; i < n; ++i)
  {
    const std::uint64_t key = doubleToSortableKey(valPtr[i], ascending, hasNaN);
    srcKeys[i] = key;
    srcIdx[i] = static_cast<std::uint32_t>(i);
    ++g_radixCounts11[0][key & 0x7FFu];
    ++g_radixCounts11[1][(key >> 11) & 0x7FFu];
    ++g_radixCounts11[2][(key >> 22) & 0x7FFu];
    ++g_radixCounts11[3][(key >> 33) & 0x7FFu];
    ++g_radixCounts11[4][(key >> 44) & 0x7FFu];
    ++g_radixCounts11[5][key >> 55];
  }

  if (hasNaN) [[unlikely]]
  {
    for (std::size_t i = 0; i < n; ++i)
      indices[i] = static_cast<std::uint32_t>(i);
    std::stable_sort(indices.begin(), indices.end(), [&](auto left, auto right) {
      if (valPtr[left] == valPtr[right])
        return left < right;
      return ascending ? valPtr[left] < valPtr[right]
                       : valPtr[left] > valPtr[right];
    });
    return;
  }

  constexpr int kShifts[6] = {0, 11, 22, 33, 44, 55};
  constexpr std::uint32_t kMasks[6] = {0x7FFu, 0x7FFu, 0x7FFu, 0x7FFu, 0x7FFu, 0x1FFu};
  constexpr int kBucketCounts[6] = {2048, 2048, 2048, 2048, 2048, 512};

  int activePasses[6];
  int activeCount = 0;
  const std::uint64_t firstKey = srcKeys[0];
  for (int pass = 0; pass < 6; ++pass)
  {
    const std::uint32_t firstBucket =
      static_cast<std::uint32_t>((firstKey >> kShifts[pass]) & kMasks[pass]);
    if (g_radixCounts11[pass][firstBucket] != n)
    {
      activePasses[activeCount++] = pass;
    }
  }

  if (activeCount == 0)
  {
    std::uint32_t* outIdx = indices.data();
    for (std::size_t i = 0; i < n; ++i)
      outIdx[i] = static_cast<std::uint32_t>(i);
    return;
  }

  for (int ai = 0; ai < activeCount; ++ai)
  {
    const int pass = activePasses[ai];
    const int shift = kShifts[pass];
    const std::uint32_t mask = kMasks[pass];
    const int bucketCount = kBucketCounts[pass];
    const std::uint32_t* cnt = g_radixCounts11[pass];
    std::uint32_t sum = 0;
    for (int b = 0; b < bucketCount; ++b)
    {
      g_radixOffsets11[b] = sum;
      sum += cnt[b];
    }

    if (ai == activeCount - 1)
    {
      // Final active pass writes directly to indices[] and skips dstKeys scatter + memcpy!
      std::uint32_t* outIdx = indices.data();
      for (std::size_t i = 0; i < n; ++i)
      {
        const std::uint32_t bucket =
          static_cast<std::uint32_t>((srcKeys[i] >> shift) & mask);
        outIdx[g_radixOffsets11[bucket]++] = srcIdx[i];
      }
      return;
    }

    for (std::size_t i = 0; i < n; ++i)
    {
      const std::uint64_t key = srcKeys[i];
      const std::uint32_t bucket =
        static_cast<std::uint32_t>((key >> shift) & mask);
      const std::uint32_t pos = g_radixOffsets11[bucket]++;
      dstKeys[pos] = key;
      dstIdx[pos] = srcIdx[i];
    }

    std::swap(srcKeys, dstKeys);
    std::swap(srcIdx, dstIdx);
  }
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

// Pack up to 8 bytes starting at labels[offsets[idx] + depth] into big-endian uint64_t.
// Sets hasNul = true if any byte within the string's remaining slice is 0x00.
[[gnu::always_inline]] inline std::uint64_t pack8BytesBE(
  const unsigned char* p,
  std::int32_t rem,
  bool& hasNul) noexcept
{
  if (rem >= 8) [[likely]]
  {
    std::uint64_t raw;
    std::memcpy(&raw, p, 8);
    if (((raw - 0x0101010101010101ULL) & ~raw & 0x8080808080808080ULL) != 0ULL) [[unlikely]]
    {
      hasNul = true;
    }
    return __builtin_bswap64(raw);
  }
  if (rem <= 0)
    return 0ULL;
  std::uint64_t key = 0ULL;
  for (std::int32_t k = 0; k < rem; ++k)
  {
    const unsigned char b = p[k];
    if (b == 0u) [[unlikely]]
      hasNul = true;
    key |= static_cast<std::uint64_t>(b) << ((7 - k) * 8);
  }
  return key;
}

// Fallback exact byte-by-byte MSD when embedded NUL bytes appear (extremely rare).
void sortAsciiSliceWithNul(const unsigned char* labels,
                           const std::int32_t* offsets,
                           const std::int32_t* lengths,
                           std::uint32_t* indices,
                           std::uint32_t* aux,
                           std::uint32_t start,
                           std::uint32_t len,
                           std::int32_t depth,
                           bool inAux,
                           bool ascending) noexcept
{
  std::uint32_t* cur = inAux ? aux : indices;
  if (inAux)
    std::memcpy(indices + start, cur + start, len * sizeof(std::uint32_t));
  std::stable_sort(indices + start, indices + start + len,
                   [&](std::uint32_t a, std::uint32_t b) noexcept {
                     return compareAsciiFromDepth(labels, offsets, lengths, a, b, depth, ascending);
                   });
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

  if (count <= 24)
  {
    for (std::size_t i = 1; i < count; ++i)
    {
      const std::uint32_t key = indices[i];
      std::size_t j = i;
      while (j > 0 &&
             compareAsciiFromDepth(labels, offsets, lengths, key, indices[j - 1], 0, ascending))
      {
        indices[j] = indices[j - 1];
        --j;
      }
      indices[j] = key;
    }
    return;
  }

  g_radixIdxB.resize(count);
  g_radixKeysA.resize(count);
  g_radixKeysB.resize(count);
  std::uint32_t* const aux = g_radixIdxB.data();
  std::uint64_t* const keysA = g_radixKeysA.data();
  std::uint64_t* const keysB = g_radixKeysB.data();

  g_asciiStack.clear();
  g_asciiStack.push_back({0u, static_cast<std::uint32_t>(count), 0, 8u, 0u, 0u});

  std::uint32_t counts[256];
  std::uint32_t bucketStarts[256];
  std::uint32_t bucketCursors[256];

  while (!g_asciiStack.empty())
  {
    AsciiPackedFrame frame = g_asciiStack.back();
    g_asciiStack.pop_back();

    std::uint32_t start = frame.start;
    std::uint32_t len = frame.len;
    std::int32_t depth = frame.depth;
    std::uint8_t lane = frame.lane;
    bool inAux = frame.inAux != 0u;

    for (;;)
    {
      std::uint32_t* const curIdx = inAux ? aux : indices;
      std::uint32_t* const otherIdx = inAux ? indices : aux;
      std::uint64_t* const curKeys = inAux ? keysB : keysA;
      std::uint64_t* const otherKeys = inAux ? keysA : keysB;
      const std::uint32_t end = start + len;

      if (len <= 24u)
      {
        if (lane < 8u)
        {
          // Insertion sort using cached 8-byte keys first (zero random label reads unless 8-byte tie!)
          for (std::uint32_t i = start + 1u; i < end; ++i)
          {
            const std::uint32_t idxKey = curIdx[i];
            const std::uint64_t kVal = curKeys[i];
            std::uint32_t j = i;
            while (j > start)
            {
              const std::uint64_t prevKey = curKeys[j - 1u];
              if (kVal > prevKey)
                break;
              if (kVal == prevKey &&
                  !compareAsciiFromDepth(labels, offsets, lengths, idxKey, curIdx[j - 1u], depth + 8, ascending))
                break;
              curIdx[j] = curIdx[j - 1u];
              curKeys[j] = prevKey;
              --j;
            }
            curIdx[j] = idxKey;
            curKeys[j] = kVal;
          }
        }
        else
        {
          for (std::uint32_t i = start + 1u; i < end; ++i)
          {
            const std::uint32_t idxKey = curIdx[i];
            std::uint32_t j = i;
            while (j > start &&
                   compareAsciiFromDepth(labels, offsets, lengths, idxKey, curIdx[j - 1u], depth, ascending))
            {
              curIdx[j] = curIdx[j - 1u];
              --j;
            }
            curIdx[j] = idxKey;
          }
        }
        if (inAux)
          std::memcpy(indices + start, aux + start, len * sizeof(std::uint32_t));
        break;
      }

      // If lane == 8, pack the next 8 bytes starting at `depth` into `curKeys[start..end)`
      if (lane >= 8u)
      {
        bool hasNul = false;
        std::int32_t maxRem = 0;
        const std::uint32_t idx0 = curIdx[start];
        const std::int32_t rem0 = lengths[idx0] - depth;
        if (rem0 > maxRem) maxRem = rem0;
        std::uint64_t firstKey = pack8BytesBE(labels + offsets[idx0] + depth, rem0, hasNul);
        if (!ascending) firstKey = ~firstKey;
        curKeys[start] = firstKey;

        std::uint64_t diffMask = 0ULL;
        for (std::uint32_t i = start + 1u; i < end; ++i)
        {
          const std::uint32_t idx = curIdx[i];
          const std::int32_t rem = lengths[idx] - depth;
          if (rem > maxRem) maxRem = rem;
          std::uint64_t k = pack8BytesBE(labels + offsets[idx] + depth, rem, hasNul);
          if (!ascending) k = ~k;
          curKeys[i] = k;
          diffMask |= (k ^ firstKey);
        }

        if (hasNul) [[unlikely]]
        {
          sortAsciiSliceWithNul(labels, offsets, lengths, indices, aux, start, len, depth, inAux, ascending);
          break;
        }

        if (diffMask == 0ULL)
        {
          // All 8 bytes identical across the whole bucket!
          if (maxRem <= 8)
          {
            if (inAux)
              std::memcpy(indices + start, aux + start, len * sizeof(std::uint32_t));
            break;
          }
          depth += 8;
          continue;
        }

        // Highest differing byte lane (0 = MSB bits 56..63, 7 = LSB bits 0..7)
        lane = static_cast<std::uint8_t>(__builtin_clzll(diffMask) >> 3);
      }
      else
      {
        // Fast skip any uniform byte lanes inside the already-packed 8-byte window
        const std::uint64_t firstKey = curKeys[start];
        std::uint64_t diffMask = 0ULL;
        const std::uint64_t remMask = ~0ULL >> (lane * 8);
        for (std::uint32_t i = start + 1u; i < end; ++i)
        {
          diffMask |= ((curKeys[i] ^ firstKey) & remMask);
        }
        if (diffMask == 0ULL)
        {
          // All remaining bytes in this 8-byte window are identical!
          bool anyLonger = false;
          const std::int32_t nextDepth = depth + 8;
          for (std::uint32_t i = start; i < end; ++i)
          {
            if (lengths[curIdx[i]] > nextDepth)
            {
              anyLonger = true;
              break;
            }
          }
          if (!anyLonger)
          {
            if (inAux)
              std::memcpy(indices + start, aux + start, len * sizeof(std::uint32_t));
            break;
          }
          depth = nextDepth;
          lane = 8u;
          continue;
        }
        lane = static_cast<std::uint8_t>(__builtin_clzll(diffMask) >> 3);
      }

      // Single-byte MSD radix on cached `curKeys[start..end)` using 256-bit active mask!
      // Only touches non-empty buckets (e.g., 10 digits instead of 256*3 = 768 iterations).
      const int shift = (7 - static_cast<int>(lane)) * 8;
      std::uint64_t nonEmpty[4] = {0ULL, 0ULL, 0ULL, 0ULL};

      for (std::uint32_t i = start; i < end; ++i)
      {
        const std::uint32_t b = static_cast<std::uint32_t>((curKeys[i] >> shift) & 0xFFu);
        const std::uint64_t bit = 1ULL << (b & 63u);
        if ((nonEmpty[b >> 6] & bit) == 0ULL)
        {
          nonEmpty[b >> 6] |= bit;
          counts[b] = 1u;
        }
        else
        {
          ++counts[b];
        }
      }

      std::uint32_t pos = start;
      for (int w = 0; w < 4; ++w)
      {
        std::uint64_t m = nonEmpty[w];
        while (m != 0ULL)
        {
          const int b = (w << 6) + __builtin_ctzll(m);
          m &= (m - 1ULL);
          bucketStarts[b] = pos;
          bucketCursors[b] = pos;
          pos += counts[b];
        }
      }

      for (std::uint32_t i = start; i < end; ++i)
      {
        const std::uint64_t k = curKeys[i];
        const std::uint32_t b = static_cast<std::uint32_t>((k >> shift) & 0xFFu);
        const std::uint32_t dstPos = bucketCursors[b]++;
        otherKeys[dstPos] = k;
        otherIdx[dstPos] = curIdx[i];
      }

      const bool nextInAux = !inAux;
      const std::uint8_t nextLane = static_cast<std::uint8_t>(lane + 1u);
      const std::int32_t nextDepth = (nextLane >= 8u) ? (depth + 8) : depth;
      const std::uint8_t endedByte = ascending ? 0u : 255u;

      int largestBucket = -1;
      std::uint32_t largestLen = 0u;

      for (int w = 0; w < 4; ++w)
      {
        std::uint64_t m = nonEmpty[w];
        while (m != 0ULL)
        {
          const int b = (w << 6) + __builtin_ctzll(m);
          m &= (m - 1ULL);
          const std::uint32_t bLen = counts[b];
          if (static_cast<std::uint32_t>(b) == endedByte)
          {
            // Zero-padded ended strings in this bucket are guaranteed completely equal!
            if (nextInAux)
            {
              std::memcpy(indices + bucketStarts[b], aux + bucketStarts[b], bLen * sizeof(std::uint32_t));
            }
            continue;
          }
          if (bLen == 1u)
          {
            if (nextInAux)
              indices[bucketStarts[b]] = aux[bucketStarts[b]];
          }
          else if (bLen > largestLen)
          {
            largestLen = bLen;
            largestBucket = b;
          }
        }
      }

      if (largestBucket < 0)
        break;

      for (int w = 0; w < 4; ++w)
      {
        std::uint64_t m = nonEmpty[w];
        while (m != 0ULL)
        {
          const int b = (w << 6) + __builtin_ctzll(m);
          m &= (m - 1ULL);
          if (b == largestBucket || static_cast<std::uint32_t>(b) == endedByte)
            continue;
          const std::uint32_t bLen = counts[b];
          if (bLen > 1u)
          {
            g_asciiStack.push_back({
              bucketStarts[b],
              bLen,
              nextDepth,
              nextLane,
              static_cast<std::uint8_t>(nextInAux ? 1u : 0u),
              0u,
            });
          }
        }
      }

      start = bucketStarts[largestBucket];
      len = largestLen;
      depth = nextDepth;
      lane = nextLane;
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
  std::int32_t i = 0;
#ifdef __wasm_simd128__
  for (; i + 16 <= middleLen; i += 16)
  {
    const v128_t h = simdAsciiLower(wasm_v128_load(haystack + i));
    const v128_t n = wasm_v128_load(lowerNeedle + i);
    if (!wasm_i8x16_all_true(wasm_i8x16_eq(h, n)))
      return false;
  }
#endif
  for (; i + 4 <= middleLen; i += 4)
  {
    if (kAsciiLowerLut[haystack[i]] != lowerNeedle[i] ||
        kAsciiLowerLut[haystack[i + 1]] != lowerNeedle[i + 1] ||
        kAsciiLowerLut[haystack[i + 2]] != lowerNeedle[i + 2] ||
        kAsciiLowerLut[haystack[i + 3]] != lowerNeedle[i + 3])
      return false;
  }
  for (; i < middleLen; ++i)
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

[[gnu::noinline]] bool fallbackKmpCS(
  const unsigned char* text,
  std::int32_t textLen,
  const unsigned char* pat,
  std::int32_t patLen) noexcept
{
  if (textLen < patLen)
    return false;
  std::int32_t stackPi[256];
  std::vector<std::int32_t> heapPi;
  std::int32_t* pi = stackPi;
  if (patLen > 256)
  {
    heapPi.resize(static_cast<std::size_t>(patLen));
    pi = heapPi.data();
  }
  buildKmpPrefix(pat, patLen, pi);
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

[[gnu::noinline]] bool fallbackKmpCI(
  const unsigned char* text,
  std::int32_t textLen,
  const unsigned char* lowerPat,
  std::int32_t patLen) noexcept
{
  if (textLen < patLen)
    return false;
  std::int32_t stackPi[256];
  std::vector<std::int32_t> heapPi;
  std::int32_t* pi = stackPi;
  if (patLen > 256)
  {
    heapPi.resize(static_cast<std::size_t>(patLen));
    pi = heapPi.data();
  }
  buildKmpPrefix(lowerPat, patLen, pi);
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

struct PreparedAsciiPattern
{
  const unsigned char* kw;
  std::int32_t kwLen;
  std::int32_t probeOffset;
  std::int32_t verifyLen;
  unsigned char first;
  unsigned char probe;
#ifdef __wasm_simd128__
  v128_t vFirst;
  v128_t vProbe;
  v128_t vFirstOr;
  v128_t vProbeOr;
#endif
};

inline PreparedAsciiPattern prepareAsciiPattern(
  const unsigned char* kw,
  std::int32_t kwLen,
  bool caseSensitive) noexcept
{
  PreparedAsciiPattern p{};
  p.kw = kw;
  p.kwLen = kwLen;
  p.first = kw[0];
  p.probeOffset = kwLen > 1 ? selectProbeOffset(kw, kwLen) : 0;
  p.probe = kw[p.probeOffset];
  p.verifyLen = kwLen <= 1 ? 0 : ((p.probeOffset == kwLen - 1) ? (kwLen - 2) : (kwLen - 1));
#ifdef __wasm_simd128__
  p.vFirst = wasm_i8x16_splat(static_cast<std::int8_t>(p.first));
  p.vProbe = wasm_i8x16_splat(static_cast<std::int8_t>(p.probe));
  const bool firstIsAlpha = !caseSensitive && p.first >= static_cast<std::uint8_t>('a') && p.first <= static_cast<std::uint8_t>('z');
  const bool probeIsAlpha = !caseSensitive && p.probe >= static_cast<std::uint8_t>('a') && p.probe <= static_cast<std::uint8_t>('z');
  p.vFirstOr = wasm_i8x16_splat(firstIsAlpha ? 0x20 : 0);
  p.vProbeOr = wasm_i8x16_splat(probeIsAlpha ? 0x20 : 0);
#endif
  return p;
}

[[gnu::always_inline]] inline bool containsPreparedCS(
  const unsigned char* label,
  std::int32_t labelLen,
  const PreparedAsciiPattern& p) noexcept
{
  if (labelLen < p.kwLen)
    return false;
  if (p.kwLen == 1)
    return std::memchr(label, p.first, static_cast<std::size_t>(labelLen)) != nullptr;

  const std::int32_t lastPos = labelLen - p.kwLen;
  std::int32_t pos = 0;
  std::int32_t falsePositives = 0;

#ifdef __wasm_simd128__
  for (; pos + 15 <= lastPos; pos += 16)
  {
    const v128_t eq = wasm_v128_and(
      wasm_i8x16_eq(wasm_v128_load(label + pos), p.vFirst),
      wasm_i8x16_eq(wasm_v128_load(label + pos + p.probeOffset), p.vProbe));
    std::uint32_t mask = static_cast<std::uint32_t>(wasm_i8x16_bitmask(eq));
    while (mask != 0u)
    {
      const int bit = __builtin_ctz(mask);
      if (matchMiddleCaseSensitive(label + pos + bit + 1, p.kw + 1, p.verifyLen))
        return true;
      if (p.kwLen >= 8 && ++falsePositives > 8) [[unlikely]]
        return fallbackKmpCS(label + pos + bit + 1, labelLen - (pos + bit + 1), p.kw, p.kwLen);
      mask &= (mask - 1u);
    }
  }
#endif

  for (; pos <= lastPos; ++pos)
  {
    if (label[pos] == p.first && label[pos + p.probeOffset] == p.probe)
    {
      if (matchMiddleCaseSensitive(label + pos + 1, p.kw + 1, p.verifyLen))
        return true;
      if (p.kwLen >= 8 && ++falsePositives > 8) [[unlikely]]
        return fallbackKmpCS(label + pos + 1, labelLen - (pos + 1), p.kw, p.kwLen);
    }
  }
  return false;
}

[[gnu::always_inline]] inline bool containsPreparedCI(
  const unsigned char* label,
  std::int32_t labelLen,
  const PreparedAsciiPattern& p) noexcept
{
  if (labelLen < p.kwLen)
    return false;
  if (p.kwLen == 1)
  {
    std::int32_t pos = 0;
#ifdef __wasm_simd128__
    for (; pos + 16 <= labelLen; pos += 16)
    {
      const v128_t v = wasm_v128_or(wasm_v128_load(label + pos), p.vFirstOr);
      if (wasm_i8x16_bitmask(wasm_i8x16_eq(v, p.vFirst)) != 0)
        return true;
    }
#endif
    for (; pos < labelLen; ++pos)
    {
      if (kAsciiLowerLut[label[pos]] == p.first)
        return true;
    }
    return false;
  }

  const std::int32_t lastPos = labelLen - p.kwLen;
  std::int32_t pos = 0;
  std::int32_t falsePositives = 0;

#ifdef __wasm_simd128__
  for (; pos + 15 <= lastPos; pos += 16)
  {
    const v128_t eq = wasm_v128_and(
      wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(label + pos), p.vFirstOr), p.vFirst),
      wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(label + pos + p.probeOffset), p.vProbeOr), p.vProbe));
    std::uint32_t mask = static_cast<std::uint32_t>(wasm_i8x16_bitmask(eq));
    while (mask != 0u)
    {
      const int bit = __builtin_ctz(mask);
      if (matchMiddleCaseInsensitive(label + pos + bit + 1, p.kw + 1, p.verifyLen))
        return true;
      if (p.kwLen >= 8 && ++falsePositives > 8) [[unlikely]]
        return fallbackKmpCI(label + pos + bit + 1, labelLen - (pos + bit + 1), p.kw, p.kwLen);
      mask &= (mask - 1u);
    }
  }
#endif

  for (; pos <= lastPos; ++pos)
  {
    if (kAsciiLowerLut[label[pos]] == p.first &&
        kAsciiLowerLut[label[pos + p.probeOffset]] == p.probe)
    {
      if (matchMiddleCaseInsensitive(label + pos + 1, p.kw + 1, p.verifyLen))
        return true;
      if (p.kwLen >= 8 && ++falsePositives > 8) [[unlikely]]
        return fallbackKmpCI(label + pos + 1, labelLen - (pos + 1), p.kw, p.kwLen);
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
  std::int32_t lo = lowHint;
  if (lo + 1 < count && offsets[lo + 1] <= bytePos)
  {
    // 1-step sequential fast path (common on high-hit filters)
    if (lo + 2 >= count || bytePos < offsets[lo + 2])
      return lo + 1;
    std::int32_t step = 2;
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

std::int32_t filterAsciiIndicesImpl(
  const unsigned char* labels,
  const std::int32_t* offsets,
  const std::int32_t* lengths,
  std::int32_t count,
  const unsigned char* keyword,
  std::int32_t keywordLength,
  int caseSensitive,
  bool assumeMonotonic,
  std::int32_t* out) noexcept
{
  if (count <= 0)
    return 0;

  if (keywordLength <= 0)
  {
    for (std::int32_t i = 0; i < count; ++i)
      out[i] = i;
    return count;
  }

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

  const PreparedAsciiPattern pat = prepareAsciiPattern(kw, keywordLength, caseSensitive != 0);

#ifdef __wasm_simd128__
  if (count >= 64 && (assumeMonotonic || areOffsetsNonDecreasing(offsets, lengths, count)))
  {
    const std::int32_t totalBytes = offsets[count - 1] + lengths[count - 1];
    if (totalBytes < keywordLength)
      return 0;

    const std::int32_t limit = totalBytes - keywordLength;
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
      if (caseSensitive != 0)
      {
        for (std::int32_t r = startRow; r < count; ++r)
        {
          if (fallbackKmpCS(labels + offsets[r], lengths[r], kw, keywordLength))
            out[matchedCount++] = r;
        }
      }
      else
      {
        for (std::int32_t r = startRow; r < count; ++r)
        {
          if (fallbackKmpCI(labels + offsets[r], lengths[r], kw, keywordLength))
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
          const v128_t e0 = wasm_i8x16_eq(wasm_v128_load(labels + pos), pat.vFirst);
          const v128_t e1 = wasm_i8x16_eq(wasm_v128_load(labels + pos + 16), pat.vFirst);
          const v128_t e2 = wasm_i8x16_eq(wasm_v128_load(labels + pos + 32), pat.vFirst);
          const v128_t e3 = wasm_i8x16_eq(wasm_v128_load(labels + pos + 48), pat.vFirst);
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
          if (labels[pos] == pat.first)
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
          wasm_i8x16_eq(wasm_v128_load(labels + pos), pat.vFirst),
          wasm_i8x16_eq(wasm_v128_load(labels + pos + pat.probeOffset), pat.vProbe));
        const v128_t e1 = wasm_v128_and(
          wasm_i8x16_eq(wasm_v128_load(labels + pos + 16), pat.vFirst),
          wasm_i8x16_eq(wasm_v128_load(labels + pos + 16 + pat.probeOffset), pat.vProbe));
        const v128_t e2 = wasm_v128_and(
          wasm_i8x16_eq(wasm_v128_load(labels + pos + 32), pat.vFirst),
          wasm_i8x16_eq(wasm_v128_load(labels + pos + 32 + pat.probeOffset), pat.vProbe));
        const v128_t e3 = wasm_v128_and(
          wasm_i8x16_eq(wasm_v128_load(labels + pos + 48), pat.vFirst),
          wasm_i8x16_eq(wasm_v128_load(labels + pos + 48 + pat.probeOffset), pat.vProbe));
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
              if (matchMiddleCaseSensitive(labels + hit + 1, kw + 1, pat.verifyLen))
              {
                if (handleHit(hit) >= nextBlockPos)
                  goto next_cs_block;
              }
              else if (fpBudget > 0 && ++falsePositives > fpBudget) [[unlikely]]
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
        if (labels[pos] == pat.first && labels[pos + pat.probeOffset] == pat.probe)
        {
          if (matchMiddleCaseSensitive(labels + pos + 1, kw + 1, pat.verifyLen))
          {
            const std::int32_t nextPos = handleHit(pos);
            if (nextPos > pos + 1)
              pos = nextPos - 1;
          }
          else if (fpBudget > 0 && ++falsePositives > fpBudget) [[unlikely]]
          {
            return finishRemainingWithKmp(pos);
          }
        }
      }
      return matchedCount;
    }

    if (keywordLength == 1)
    {
      while (pos + 63 <= limit)
      {
        const v128_t e0 = wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos), pat.vFirstOr), pat.vFirst);
        const v128_t e1 = wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 16), pat.vFirstOr), pat.vFirst);
        const v128_t e2 = wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 32), pat.vFirstOr), pat.vFirst);
        const v128_t e3 = wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 48), pat.vFirstOr), pat.vFirst);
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
        if (kAsciiLowerLut[labels[pos]] == pat.first)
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
        wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos), pat.vFirstOr), pat.vFirst),
        wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + pat.probeOffset), pat.vProbeOr), pat.vProbe));
      const v128_t e1 = wasm_v128_and(
        wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 16), pat.vFirstOr), pat.vFirst),
        wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 16 + pat.probeOffset), pat.vProbeOr), pat.vProbe));
      const v128_t e2 = wasm_v128_and(
        wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 32), pat.vFirstOr), pat.vFirst),
        wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 32 + pat.probeOffset), pat.vProbeOr), pat.vProbe));
      const v128_t e3 = wasm_v128_and(
        wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 48), pat.vFirstOr), pat.vFirst),
        wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(labels + pos + 48 + pat.probeOffset), pat.vProbeOr), pat.vProbe));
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
            if (matchMiddleCaseInsensitive(labels + hit + 1, kw + 1, pat.verifyLen))
            {
              if (handleHit(hit) >= nextBlockPos)
                goto next_ci_block;
            }
            else if (fpBudget > 0 && ++falsePositives > fpBudget) [[unlikely]]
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
      if (kAsciiLowerLut[labels[pos]] == pat.first &&
          kAsciiLowerLut[labels[pos + pat.probeOffset]] == pat.probe)
      {
        if (matchMiddleCaseInsensitive(labels + pos + 1, kw + 1, pat.verifyLen))
        {
          const std::int32_t nextPos = handleHit(pos);
          if (nextPos > pos + 1)
            pos = nextPos - 1;
        }
        else if (fpBudget > 0 && ++falsePositives > fpBudget) [[unlikely]]
        {
          return finishRemainingWithKmp(pos);
        }
      }
    }
    return matchedCount;
  }
#endif

  std::int32_t matchedCount = 0;
  if (caseSensitive != 0)
  {
    for (std::int32_t i = 0; i < count; ++i)
    {
      if (containsPreparedCS(labels + offsets[i], lengths[i], pat))
        out[matchedCount++] = i;
    }
    return matchedCount;
  }

  for (std::int32_t i = 0; i < count; ++i)
  {
    if (containsPreparedCI(labels + offsets[i], lengths[i], pat))
      out[matchedCount++] = i;
  }
  return matchedCount;
}

// SIMD128 raw ASCII document search returning flat [start, end, ...] offset pairs.
// Flags: bit 0 = caseSensitive, bit 1 = wholeWord.
// Returns number of matched occurrences (up to maxMatches); sets negative -(count+1) if truncated.
std::int32_t searchRawAsciiImpl(
  const unsigned char* haystack,
  std::int32_t hayLen,
  const unsigned char* needle,
  std::int32_t needleLen,
  int flags,
  std::int32_t maxMatches,
  std::uint32_t* outStarts) noexcept
{
  if (needleLen <= 0 || hayLen < needleLen || maxMatches <= 0)
    return 0;

  const bool caseSensitive = (flags & 1) != 0;
  const bool wholeWord = (flags & 2) != 0;

  unsigned char stackLower[256];
  std::vector<unsigned char> heapLower;
  const unsigned char* kw = needle;
  if (!caseSensitive)
  {
    unsigned char* lowerBuf = stackLower;
    if (needleLen > 256)
    {
      heapLower.resize(static_cast<std::size_t>(needleLen));
      lowerBuf = heapLower.data();
    }
    for (std::int32_t k = 0; k < needleLen; ++k)
      lowerBuf[k] = toAsciiLower(needle[k]);
    kw = lowerBuf;
  }

  const PreparedAsciiPattern pat = prepareAsciiPattern(kw, needleLen, caseSensitive);
  const std::int32_t limit = hayLen - needleLen;
  std::int32_t matched = 0;
  std::int32_t pos = 0;

  auto acceptHit = [&](std::int32_t hit) noexcept -> bool {
    if (wholeWord)
    {
      if (hit > 0 && kAsciiWordLut[haystack[hit - 1]] != 0u)
        return false;
      const std::int32_t end = hit + needleLen;
      if (end < hayLen && kAsciiWordLut[haystack[end]] != 0u)
        return false;
    }
    if (matched >= maxMatches)
      return true; // signals truncation
    outStarts[matched++] = static_cast<std::uint32_t>(hit);
    return false;
  };

#ifdef __wasm_simd128__
  if (caseSensitive)
  {
    while (pos + 63 <= limit)
    {
      const v128_t e0 = needleLen == 1
        ? wasm_i8x16_eq(wasm_v128_load(haystack + pos), pat.vFirst)
        : wasm_v128_and(
            wasm_i8x16_eq(wasm_v128_load(haystack + pos), pat.vFirst),
            wasm_i8x16_eq(wasm_v128_load(haystack + pos + pat.probeOffset), pat.vProbe));
      const v128_t e1 = needleLen == 1
        ? wasm_i8x16_eq(wasm_v128_load(haystack + pos + 16), pat.vFirst)
        : wasm_v128_and(
            wasm_i8x16_eq(wasm_v128_load(haystack + pos + 16), pat.vFirst),
            wasm_i8x16_eq(wasm_v128_load(haystack + pos + 16 + pat.probeOffset), pat.vProbe));
      const v128_t e2 = needleLen == 1
        ? wasm_i8x16_eq(wasm_v128_load(haystack + pos + 32), pat.vFirst)
        : wasm_v128_and(
            wasm_i8x16_eq(wasm_v128_load(haystack + pos + 32), pat.vFirst),
            wasm_i8x16_eq(wasm_v128_load(haystack + pos + 32 + pat.probeOffset), pat.vProbe));
      const v128_t e3 = needleLen == 1
        ? wasm_i8x16_eq(wasm_v128_load(haystack + pos + 48), pat.vFirst)
        : wasm_v128_and(
            wasm_i8x16_eq(wasm_v128_load(haystack + pos + 48), pat.vFirst),
            wasm_i8x16_eq(wasm_v128_load(haystack + pos + 48 + pat.probeOffset), pat.vProbe));
      const v128_t any = wasm_v128_or(wasm_v128_or(e0, e1), wasm_v128_or(e2, e3));
      const std::int32_t nextBlock = pos + 64;
      std::int32_t minNext = pos;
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
            if (hit < minNext)
              continue;
            if (needleLen == 1 || matchMiddleCaseSensitive(haystack + hit + 1, kw + 1, pat.verifyLen))
            {
              if (acceptHit(hit))
                return -(matched + 1);
              minNext = hit + needleLen;
              if (minNext >= nextBlock)
                goto next_raw_cs;
            }
          }
        }
      }
    next_raw_cs:
      pos = std::max(nextBlock, minNext);
    }
  }
  else
  {
    while (pos + 63 <= limit)
    {
      const v128_t e0 = needleLen == 1
        ? wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(haystack + pos), pat.vFirstOr), pat.vFirst)
        : wasm_v128_and(
            wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(haystack + pos), pat.vFirstOr), pat.vFirst),
            wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(haystack + pos + pat.probeOffset), pat.vProbeOr), pat.vProbe));
      const v128_t e1 = needleLen == 1
        ? wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(haystack + pos + 16), pat.vFirstOr), pat.vFirst)
        : wasm_v128_and(
            wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(haystack + pos + 16), pat.vFirstOr), pat.vFirst),
            wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(haystack + pos + 16 + pat.probeOffset), pat.vProbeOr), pat.vProbe));
      const v128_t e2 = needleLen == 1
        ? wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(haystack + pos + 32), pat.vFirstOr), pat.vFirst)
        : wasm_v128_and(
            wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(haystack + pos + 32), pat.vFirstOr), pat.vFirst),
            wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(haystack + pos + 32 + pat.probeOffset), pat.vProbeOr), pat.vProbe));
      const v128_t e3 = needleLen == 1
        ? wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(haystack + pos + 48), pat.vFirstOr), pat.vFirst)
        : wasm_v128_and(
            wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(haystack + pos + 48), pat.vFirstOr), pat.vFirst),
            wasm_i8x16_eq(wasm_v128_or(wasm_v128_load(haystack + pos + 48 + pat.probeOffset), pat.vProbeOr), pat.vProbe));
      const v128_t any = wasm_v128_or(wasm_v128_or(e0, e1), wasm_v128_or(e2, e3));
      const std::int32_t nextBlock = pos + 64;
      std::int32_t minNext = pos;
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
            if (hit < minNext)
              continue;
            if (needleLen == 1 || matchMiddleCaseInsensitive(haystack + hit + 1, kw + 1, pat.verifyLen))
            {
              if (acceptHit(hit))
                return -(matched + 1);
              minNext = hit + needleLen;
              if (minNext >= nextBlock)
                goto next_raw_ci;
            }
          }
        }
      }
    next_raw_ci:
      pos = std::max(nextBlock, minNext);
    }
  }
#endif

  for (; pos <= limit; ++pos)
  {
    const bool hitOk = caseSensitive
      ? (haystack[pos] == pat.first &&
         (needleLen == 1 ||
          (haystack[pos + pat.probeOffset] == pat.probe &&
           matchMiddleCaseSensitive(haystack + pos + 1, kw + 1, pat.verifyLen))))
      : (kAsciiLowerLut[haystack[pos]] == pat.first &&
         (needleLen == 1 ||
          (kAsciiLowerLut[haystack[pos + pat.probeOffset]] == pat.probe &&
           matchMiddleCaseInsensitive(haystack + pos + 1, kw + 1, pat.verifyLen))));
    if (hitOk)
    {
      if (acceptHit(pos))
        return -(matched + 1);
      pos += needleLen - 1;
    }
  }
  return matched;
}
} // namespace

extern "C"
{
EMSCRIPTEN_KEEPALIVE const char* ep_wasm_version_ptr() noexcept
{
  return kEpWasmVersion;
}

EMSCRIPTEN_KEEPALIVE std::int32_t ep_wasm_version_len() noexcept
{
  return static_cast<std::int32_t>(sizeof(kEpWasmVersion) - 1);
}

EMSCRIPTEN_KEEPALIVE void sort_numbers_buffer(double* data,
                                              std::size_t len,
                                              int ascending) noexcept
{
  sortNumbersBuffer({data, len}, ascending != 0);
}

EMSCRIPTEN_KEEPALIVE void sort_number_indices_buffer(
  const double* values,
  std::uint32_t* indices,
  std::size_t len,
  int ascending) noexcept
{
  sortNumberIndicesBuffer({values, len}, {indices, len}, ascending != 0);
}

EMSCRIPTEN_KEEPALIVE void sort_ascii_indices_buffer(
  const unsigned char* labels,
  const std::int32_t* offsets,
  const std::int32_t* lengths,
  std::uint32_t* indices,
  std::size_t count,
  int ascending) noexcept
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
  double* out) noexcept
{
  estimateRowHeightsBuffer(
    {lengths, len}, rowWidth, charWidth, lineHeight, padding, {out, len});
}

EMSCRIPTEN_KEEPALIVE std::int32_t filter_ascii_indices_buffer(
  const unsigned char* labels,
  const std::int32_t* offsets,
  const std::int32_t* lengths,
  std::int32_t count,
  const unsigned char* keyword,
  std::int32_t keywordLength,
  int caseSensitive,
  std::int32_t* out) noexcept
{
  return filterAsciiIndicesImpl(
    labels, offsets, lengths, count, keyword, keywordLength, caseSensitive, false, out);
}

EMSCRIPTEN_KEEPALIVE std::int32_t filter_ascii_indices_monotonic_buffer(
  const unsigned char* labels,
  const std::int32_t* offsets,
  const std::int32_t* lengths,
  std::int32_t count,
  const unsigned char* keyword,
  std::int32_t keywordLength,
  int caseSensitive,
  std::int32_t* out) noexcept
{
  return filterAsciiIndicesImpl(
    labels, offsets, lengths, count, keyword, keywordLength, caseSensitive, true, out);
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
  std::uint32_t* out) noexcept
{
  if (candidateCount <= 0)
    return 0;
  if (keywordLength <= 0)
  {
    std::memcpy(out, candidates, static_cast<std::size_t>(candidateCount) * sizeof(std::uint32_t));
    return candidateCount;
  }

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

  const PreparedAsciiPattern pat = prepareAsciiPattern(kw, keywordLength, caseSensitive != 0);
  std::int32_t matchedCount = 0;
  if (caseSensitive != 0)
  {
    for (std::int32_t pos = 0; pos < candidateCount; ++pos)
    {
      const std::uint32_t idx = candidates[pos];
      if (containsPreparedCS(labels + offsets[idx], lengths[idx], pat))
        out[matchedCount++] = idx;
    }
    return matchedCount;
  }

  for (std::int32_t pos = 0; pos < candidateCount; ++pos)
  {
    const std::uint32_t idx = candidates[pos];
    if (containsPreparedCI(labels + offsets[idx], lengths[idx], pat))
      out[matchedCount++] = idx;
  }
  return matchedCount;
}

EMSCRIPTEN_KEEPALIVE std::int32_t search_raw_ascii_buffer(
  const unsigned char* haystack,
  std::int32_t hayLen,
  const unsigned char* needle,
  std::int32_t needleLen,
  int flags,
  std::int32_t maxMatches,
  std::uint32_t* outStarts) noexcept
{
  return searchRawAsciiImpl(haystack, hayLen, needle, needleLen, flags, maxMatches, outStarts);
}
}
