using System.Globalization;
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
    var len = (nuint)value.Length;
    ref var start = ref MemoryMarshal.GetReference(value);
    nuint i = 0;
    if (len >= 8)
    {
      var limit = len - 7;
      for (; i < limit; i += 8)
      {
        hash = unchecked((hash ^ Unsafe.Add(ref start, i)) * FnvPrime);
        hash = unchecked((hash ^ Unsafe.Add(ref start, i + 1)) * FnvPrime);
        hash = unchecked((hash ^ Unsafe.Add(ref start, i + 2)) * FnvPrime);
        hash = unchecked((hash ^ Unsafe.Add(ref start, i + 3)) * FnvPrime);
        hash = unchecked((hash ^ Unsafe.Add(ref start, i + 4)) * FnvPrime);
        hash = unchecked((hash ^ Unsafe.Add(ref start, i + 5)) * FnvPrime);
        hash = unchecked((hash ^ Unsafe.Add(ref start, i + 6)) * FnvPrime);
        hash = unchecked((hash ^ Unsafe.Add(ref start, i + 7)) * FnvPrime);
      }
    }
    for (; i < len; i += 1)
    {
      hash = unchecked((hash ^ Unsafe.Add(ref start, i)) * FnvPrime);
    }
    return hash;
  }

  internal static uint HashInt(uint hash, int value)
  {
    Span<char> buffer = stackalloc char[16];
    if (value.TryFormat(buffer, out var written, provider: CultureInfo.InvariantCulture))
    {
      return HashSpan(hash, buffer[..written]);
    }
    return HashSpan(hash, value.ToString(CultureInfo.InvariantCulture));
  }

  internal static string FormatBase36WithPrefix(ReadOnlySpan<char> prefix, uint hash)
  {
    Span<char> buffer = stackalloc char[prefix.Length + 7];
    prefix.CopyTo(buffer);
    if (hash == 0)
    {
      buffer[prefix.Length] = '0';
      return new string(buffer[..(prefix.Length + 1)]);
    }

    Span<char> digits = stackalloc char[7];
    var index = digits.Length;
    while (hash > 0)
    {
      digits[--index] = "0123456789abcdefghijklmnopqrstuvwxyz"[(int)(hash % 36)];
      hash /= 36;
    }
    var digitLen = digits.Length - index;
    digits[index..].CopyTo(buffer[prefix.Length..]);
    return new string(buffer[..(prefix.Length + digitLen)]);
  }

  internal static string FormatBase36(uint hash)
  {
    if (hash == 0)
    {
      return "0";
    }

    // An unsigned 32-bit value needs at most seven base36 digits.
    Span<char> digits = stackalloc char[7];
    var index = digits.Length;
    while (hash > 0)
    {
      digits[--index] = "0123456789abcdefghijklmnopqrstuvwxyz"[(int)(hash % 36)];
      hash /= 36;
    }
    return new string(digits[index..]);
  }

  // FNV-1a over UTF-16 code units with the same unsigned wraparound as Web Math.imul.
  internal static string HashText(string value) =>
    FormatBase36(HashSpan(FnvOffsetBasis, value));

  /// <summary>
  /// Returns true only for BMP code points that are guaranteed UAX #29 standalone
  /// characters (never Control/CR/LF, Surrogate, Extend, SpacingMark, Prepend, ZWJ,
  /// Hangul Jamo L/V/T, Indic Conjunct Break, or Regional Indicator). Any adjacent
  /// pair of such characters is a guaranteed grapheme cluster boundary (GB999).
  /// </summary>
  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  internal static bool IsSafeStandaloneBmpChar(char c)
  {
    if (c < 0x80)
    {
      return c != '\r' && c != '\n';
    }
    // CJK Unified Ideographs (U+4E00..U+9FFF) — highest-frequency non-ASCII range.
    if ((uint)(c - 0x4E00) <= (0x9FFF - 0x4E00))
    {
      return true;
    }
    // Latin-1 Supplement (excl. U+00AD soft hyphen), Latin Extended A/B, IPA, Spacing Modifiers.
    if ((uint)(c - 0x00A0) <= (0x02FF - 0x00A0))
    {
      return c != 0x00AD;
    }
    // CJK Unified Ideographs Extension A (U+3400..U+4DBF).
    if ((uint)(c - 0x3400) <= (0x4DBF - 0x3400))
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
    // General Punctuation safe dashes, quotes, and bullets (U+2010..U+2027).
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
    var curr = value[offset];
    if (IsSafeStandaloneBmpChar(prev))
    {
      return IsSafeStandaloneBmpChar(curr) || curr == '\r' || curr == '\n';
    }
    if (prev == '\n')
    {
      return true;
    }
    if (prev == '\r')
    {
      return curr != '\n';
    }
    return false;
  }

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

    // Fast path: guaranteed single-code-unit cluster or CRLF pair (GB3/GB4/GB5/GB999).
    if (IsGuaranteedBoundary(source, offset) && IsGuaranteedBoundary(source, offset + 1))
    {
      return (offset, offset + 1);
    }
    var c = source[offset];
    if (c == '\r' && offset + 1 < len && source[offset + 1] == '\n')
    {
      return (offset, offset + 2);
    }
    if (c == '\n' && offset > 0 && source[offset - 1] == '\r')
    {
      return (offset - 1, offset + 1);
    }

    var winStart = offset;
    while (winStart > 0 && !IsGuaranteedBoundary(source, winStart))
    {
      winStart -= 1;
    }
    var winEnd = offset + 1;
    while (winEnd < len && !IsGuaranteedBoundary(source, winEnd))
    {
      winEnd += 1;
    }

    var span = source.AsSpan(winStart, winEnd - winStart);
    var pos = 0;
    while (pos < span.Length)
    {
      var step = StringInfo.GetNextTextElementLength(span[pos..]);
      if (step <= 0)
      {
        step = 1;
      }
      var clusterStart = winStart + pos;
      var clusterEnd = clusterStart + step;
      if (offset >= clusterStart && offset < clusterEnd)
      {
        return (clusterStart, clusterEnd);
      }
      pos += step;
    }
    return (offset, offset);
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
    var (start, end) = GraphemeBoundaryAt(value, clamped);
    if (clamped == start)
    {
      return start;
    }
    if (clamped == end)
    {
      return end;
    }
    return affinity switch
    {
      "start" => start,
      "end" => end,
      _ => clamped - start <= end - clamped ? start : end,
    };
  }
}
