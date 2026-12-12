using System.Globalization;
using System.Numerics;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

namespace FsusUI.Avalonia.Controls;

internal static class FsusMarkdownInputHelpers
{
  internal const uint FnvOffsetBasis = 2166136261u;
  private const uint FnvPrime = 16777619u;

  internal static FsusMarkdownEditorTransaction TransactionOf(
    int from,
    int to,
    string insert,
    int selectionStart,
    int? selectionEnd = null,
    string direction = "none") =>
    new(
      [new FsusMarkdownEditorChange(from, to, insert)],
      History: "separate",
      Origin: "input",
      Selection: new FsusMarkdownEditorSelection(selectionStart, selectionEnd ?? selectionStart, direction));

  internal static (int Start, int End) LineBoundsAt(string source, int offset)
  {
    var start = 0;
    if (source.Length > 0)
    {
      var probe = Math.Clamp(offset - 1, 0, source.Length - 1);
      start = source.LastIndexOf('\n', probe) + 1;
    }
    var newline = source.IndexOf('\n', Math.Clamp(offset, 0, source.Length));
    var end = newline == -1 ? source.Length : newline;
    return (start, end);
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  internal static uint HashChar(uint hash, char unit) =>
    unchecked((hash ^ unit) * FnvPrime);

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  internal static uint HashSpan(uint hash, ReadOnlySpan<char> value)
  {
    var i = 0;
    for (; i <= value.Length - 4; i += 4)
    {
      hash = HashChar(hash, value[i]);
      hash = HashChar(hash, value[i + 1]);
      hash = HashChar(hash, value[i + 2]);
      hash = HashChar(hash, value[i + 3]);
    }
    for (; i < value.Length; i += 1)
    {
      hash = HashChar(hash, value[i]);
    }
    return hash;
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  internal static uint HashInt(uint hash, int value)
  {
    // Common revisions and caret offsets need no formatting buffer.
    var number = unchecked((uint)value);
    if (number >= 100)
    {
      return HashFormattedInt(hash, value);
    }
    if (number >= 10)
    {
      hash = HashChar(hash, (char)('0' + number / 10));
    }
    return HashChar(hash, (char)('0' + number % 10));
  }

  private static uint HashFormattedInt(uint hash, int value)
  {
    // Eleven invariant characters fit every signed Int32, including its sign.
    Span<char> buffer = stackalloc char[11];
    value.TryFormat(buffer, out var written, provider: CultureInfo.InvariantCulture);
    return HashSpan(hash, buffer[..written]);
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static int WriteBase36(Span<char> digits, uint hash)
  {
    // Seven base-36 digits cover every uint.
    var index = digits.Length;
    const string alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
    while (hash >= 36)
    {
      var quotient = hash / 36;
      digits[--index] = alphabet[(int)(hash - quotient * 36)];
      hash = quotient;
    }
    digits[--index] = alphabet[(int)hash];
    return index;
  }

  internal static string FormatBase36WithPrefix(ReadOnlySpan<char> prefix, uint hash)
  {
    Span<char> digits = stackalloc char[7];
    var start = WriteBase36(digits, hash);
    return string.Concat(prefix, digits[start..]);
  }

  internal static string FormatBase36(uint hash)
  {
    if (hash == 0)
    {
      return "0";
    }
    Span<char> digits = stackalloc char[7];
    var start = WriteBase36(digits, hash);
    return new string(digits[start..]);
  }

  // FNV-1a over UTF-16 code units with the same unsigned wraparound as Web Math.imul.
  internal static string HashText(string value) =>
    FormatBase36(HashSpan(FnvOffsetBasis, value));

  /// <summary>
  /// A pair of these BMP characters guarantees a UAX #29 break. Keep CRLF,
  /// combining characters, Jamo and join controls off the direct path.
  /// </summary>
  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  internal static bool IsSafeStandaloneBmpChar(char c)
  {
    if (c <= 0x02FF)
    {
      return c is not ('\r' or '\n');
    }
    // CJK Extension A, Yijing hexagrams and CJK Unified Ideographs.
    if ((uint)(c - 0x3400) <= (0x9FFF - 0x3400))
    {
      return true;
    }
    // CJK Symbols & Punctuation, Hiragana, Katakana (U+3000..U+30FF)
    // excluding combining tone marks (U+302A..U+302F) and voiced marks (U+3099..U+309A).
    if ((uint)(c - 0x3000) <= (0x30FF - 0x3000))
    {
      return (uint)(c - 0x302A) > (0x302F - 0x302A) && c != 0x3099 && c != 0x309A;
    }
    // Fullwidth ASCII/punctuation & Halfwidth Katakana (U+FF01..U+FFEF)
    // excluding halfwidth voiced marks (U+FF9E..U+FF9F, Extend).
    if ((uint)(c - 0xFF01) <= (0xFFEF - 0xFF01))
    {
      return c != 0xFF9E && c != 0xFF9F;
    }
    // Hangul Syllables (U+AC00..U+D7A3, LV/LVT only; Jamo L/V/T are excluded so LV/LVT never join another safe char).
    if ((uint)(c - 0xAC00) <= (0xD7A3 - 0xAC00))
    {
      return true;
    }
    // CJK Compatibility Ideographs (U+F900..U+FAFF).
    if ((uint)(c - 0xF900) <= (0xFAFF - 0xF900))
    {
      return true;
    }
    // Greek, Coptic, Cyrillic (U+0370..U+052F) excluding Cyrillic combining marks (U+0483..U+0489).
    if ((uint)(c - 0x0370) <= (0x052F - 0x0370))
    {
      return (uint)(c - 0x0483) > (0x0489 - 0x0483);
    }
    // Hebrew and Arabic letters, common symbols and punctuation.
    if ((uint)(c - 0x05D0) <= (0x05EA - 0x05D0) || (uint)(c - 0x0620) <= (0x064A - 0x0620) ||
        (uint)(c - 0x2100) <= (0x27FF - 0x2100))
    {
      return true;
    }
    if ((uint)(c - 0x2010) <= (0x2027 - 0x2010))
    {
      return true;
    }
    return false;
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static bool IsGuaranteedBoundary(string value, int offset)
  {
    if (offset <= 0 || offset >= value.Length)
    {
      return true;
    }
    var prev = value[offset - 1];
    if (char.IsSurrogate(prev))
    {
      return false;
    }
    var curr = value[offset];
    // Through U+0482 the previous character is standalone, a line
    // break or a combining mark. A following Latin character can start
    // a new cluster in all three cases. Keep CRLF together.
    if (prev <= 0x0482 && curr <= 0x02FF)
    {
      return prev != '\r' || curr != '\n';
    }
    // Both in the standalone CJK range above.
    if ((uint)(prev - 0x3400) <= (0x9FFF - 0x3400) &&
        (uint)(curr - 0x3400) <= (0x9FFF - 0x3400))
    {
      return true;
    }
    if (prev is '\r' or '\n')
    {
      return prev != '\r' || curr != '\n';
    }
    // Combining Diacritical Marks and variation selectors can end a cluster
    // before a standalone character, but cannot start one unconditionally.
    return curr is '\r' or '\n' || IsSafeStandaloneBmpChar(curr) &&
      (IsSafeStandaloneBmpChar(prev) || (uint)(prev - 0x0300) <= 0x6F || (uint)(prev - 0xFE00) <= 0x0F);
  }

  // Start on a scalar. A slice can lose the context before Extend or ZWJ
  // (GB9c/GB11). In that case the first apparent break can be inside a
  // cluster, but the following consonant or pictograph restarts the rule.
  // Two complete elements suffice once regional indicators are aligned.
  private static int FindGraphemeStart(string source, int offset)
  {
    // Prefer a nearby proven break for isolated emoji and short clusters.
    var start = offset;
    var floor = Math.Max(0, offset - 12);
    while (start > floor)
    {
      start -= 1;
      if (IsGuaranteedBoundary(source, start))
      {
        return start;
      }
    }

    // Include the complete target scalar, even if it is supplementary.
    // There is no need to walk the rest of a long cluster on each probe.
    var limit = Math.Min(source.Length, offset + 2);
    start = offset - 4;
    while (start > 0)
    {
      if (char.IsSurrogatePair(source, start - 1))
      {
        start -= 1;
      }
      if (IsRegionalIndicator(source, start))
      {
        // GB12/GB13 pair regional indicators from the left. Only interior
        // pairs are certain starts since Prepend can join the first pair.
        var first = start;
        // U+1F1E6..U+1F1FF is D83C followed by DDE6..DDFF in UTF-16.
        // In each pair require an exact high surrogate and an inclusive
        // low-surrogate range. Unsigned subtraction also rejects underflow.
        if (Vector.IsHardwareAccelerated)
        {
          var minimum = Vector.AsVectorUInt16(new Vector<uint>(BitConverter.IsLittleEndian ? 0xDDE6D83Cu : 0xD83CDDE6u));
          var width = Vector.AsVectorUInt16(new Vector<uint>(BitConverter.IsLittleEndian ? 0x00190000u : 0x00000019u));
          var units = MemoryMarshal.Cast<char, ushort>(source.AsSpan());
          while (first >= Vector<ushort>.Count)
          {
            var block = new Vector<ushort>(units[(first - Vector<ushort>.Count)..]);
            if (Vector.GreaterThanAny(block - minimum, width))
            {
              break;
            }
            first -= Vector<ushort>.Count;
          }
        }
        while (first >= 2 && IsRegionalIndicator(source, first - 2))
        {
          first -= 2;
        }
        start -= (start - first) % 4;
        if (start > first)
        {
          return start;
        }
      }

      var next = start + StringInfo.GetNextTextElementLength(source.AsSpan(start, limit - start));
      if (next <= offset)
      {
        next += StringInfo.GetNextTextElementLength(source.AsSpan(next, limit - next));
        if (next <= offset)
        {
          return next;
        }
      }

      // Quadruple the distance when the probe reaches the target. Use
      // long arithmetic for strings close to the maximum length.
      start = (int)Math.Max(0, start - 3L * (offset - start));
    }
    return 0;
  }

  // The probe starts at least four code units before the target.
  private static bool IsRegionalIndicator(string source, int index) =>
    source[index] == '\uD83C' && source[index + 1] is >= '\uDDE6' and <= '\uDDFF';

  /// <summary>
  /// Finds the UAX #29 grapheme cluster containing <paramref name="offset"/>
  /// in O(1) for ASCII and standalone BMP scripts (including CJK, Hiragana/Katakana,
  /// Fullwidth, Latin, Greek, Cyrillic, Hangul syllables) and O(local cluster run)
  /// with zero heap allocations for combining/emoji/complex clusters.
  /// Exact match for StringInfo.GetTextElementEnumerator / ParseCombiningCharacters.
  /// </summary>
  internal static (int Start, int End) GraphemeBoundaryAt(string source, int offset)
  {
    var len = source.Length;
    if (len == 0)
    {
      return (0, 0);
    }
    if (offset < 0 || offset > len)
    {
      return (offset, offset);
    }
    if (offset == len)
    {
      // Matches original enumerator: returns the last grapheme cluster when offset == source.Length.
      offset = len - 1;
    }

    if (source[offset] == '\r' && offset + 1 < len && source[offset + 1] == '\n')
    {
      return (offset, offset + 2);
    }
    var start = offset;
    if (IsGuaranteedBoundary(source, offset))
    {
      if (IsGuaranteedBoundary(source, offset + 1))
      {
        return (offset, offset + 1);
      }
    }
    else if (source[offset] == '\n' && source[offset - 1] == '\r')
    {
      return (offset - 1, offset + 1);
    }
    else
    {
      start = FindGraphemeStart(source, offset);
    }

    while (true)
    {
      var end = start + StringInfo.GetNextTextElementLength(source.AsSpan(start));
      if (end > offset)
      {
        return (start, end);
      }
      start = end;
    }
  }

  /// <summary>
  /// Zero-allocation UAX #29 grapheme offset snapping matching
  /// StringInfo.ParseCombiningCharacters(value).
  /// </summary>
  internal static int SnapGraphemeOffset(string value, int offset, string affinity)
  {
    var clamped = Math.Clamp(offset, 0, value.Length);
    if (IsGuaranteedBoundary(value, clamped))
    {
      return clamped;
    }
    return SnapCluster(value, clamped, affinity);
  }

  private static int SnapCluster(string value, int clamped, string affinity)
  {
    var (start, end) = GraphemeBoundaryAt(value, clamped);
    if (clamped == start || affinity == "start")
    {
      return start;
    }
    return affinity == "end" || clamped - start > end - clamped ? end : start;
  }
}
