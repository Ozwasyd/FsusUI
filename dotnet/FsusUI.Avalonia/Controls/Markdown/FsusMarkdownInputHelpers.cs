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
    var len = value.Length;
    ref var start = ref MemoryMarshal.GetReference(value);
    var i = 0;
    var limit = len - 3;
    for (; i < limit; i += 4)
    {
      hash = unchecked((hash ^ Unsafe.Add(ref start, i)) * FnvPrime);
      hash = unchecked((hash ^ Unsafe.Add(ref start, i + 1)) * FnvPrime);
      hash = unchecked((hash ^ Unsafe.Add(ref start, i + 2)) * FnvPrime);
      hash = unchecked((hash ^ Unsafe.Add(ref start, i + 3)) * FnvPrime);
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

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static bool IsGuaranteedBoundary(string value, int offset)
  {
    if (offset <= 0 || offset >= value.Length)
    {
      return true;
    }
    var prev = value[offset - 1];
    var curr = value[offset];
    return prev < 0x80 && curr < 0x80 && !(prev == '\r' && curr == '\n');
  }

  /// <summary>
  /// Finds the UAX #29 grapheme cluster containing <paramref name="offset"/>
  /// in O(1) for ASCII and O(local non-ASCII run) with zero heap allocations.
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

    // Fast path: single ASCII char not part of CRLF and not followed by non-ASCII combining marks.
    var c = source[offset];
    if (c < 0x80)
    {
      var prevSafe = offset == 0 || (source[offset - 1] < 0x80 && !(source[offset - 1] == '\r' && c == '\n'));
      var nextSafe = offset + 1 >= len || (source[offset + 1] < 0x80 && !(c == '\r' && source[offset + 1] == '\n'));
      if (prevSafe && nextSafe)
      {
        return (offset, offset + 1);
      }
      if (c == '\r' && offset + 1 < len && source[offset + 1] == '\n' &&
        (offset == 0 || source[offset - 1] < 0x80) &&
        (offset + 2 >= len || source[offset + 2] < 0x80))
      {
        return (offset, offset + 2);
      }
      if (c == '\n' && offset > 0 && source[offset - 1] == '\r' &&
        (offset - 1 == 0 || source[offset - 2] < 0x80) &&
        (offset + 1 >= len || source[offset + 1] < 0x80))
      {
        return (offset - 1, offset + 1);
      }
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
