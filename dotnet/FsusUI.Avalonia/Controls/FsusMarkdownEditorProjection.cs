using System.Runtime.CompilerServices;
using System.Text;

namespace FsusUI.Avalonia.Controls;

/// <summary>
/// Describes how a canonical Markdown projection span is presented by a native editor surface.
/// The values are parser-neutral and do not expose Avalonia layout objects.
/// </summary>
public enum FsusMarkdownProjectionSpanKind
{
  Text,
  HiddenMarker,
  Atomic,
  SourceFallback,
}

public sealed record FsusMarkdownProjectionSpan(
  string NodeId,
  FsusMarkdownSourceRange SourceRange,
  FsusMarkdownProjectionSpanKind Kind,
  string DisplayText,
  string? SemanticKind = null,
  string? FallbackReason = null);

/// <summary>
/// Immutable output from the canonical Markdown projection owner.
/// Source offsets are UTF-16 offsets in <see cref="Source"/>.
/// </summary>
public sealed record FsusMarkdownProjectionSnapshot(
  FsusMarkdownDocumentIdentity DocumentIdentity,
  int Revision,
  string Source,
  IReadOnlyList<FsusMarkdownProjectionSpan> Spans,
  long FeatureRevision = 0);

public sealed record FsusMarkdownProjectionCommitResult(
  bool Accepted,
  int Revision,
  IReadOnlyList<string> RetainedNodeIds,
  IReadOnlyList<string> RebuiltNodeIds,
  IReadOnlyList<string> RemovedNodeIds,
  string? Reason = null);

public sealed class FsusMarkdownProjectionRequestedEventArgs(
  FsusMarkdownDocumentIdentity documentIdentity,
  int revision,
  string source,
  long featureRevision,
  FsusMarkdownSourceCoordinateMap coordinates) : EventArgs
{
  public FsusMarkdownDocumentIdentity DocumentIdentity { get; } = documentIdentity;

  public int Revision { get; } = revision;

  public string Source { get; } = source;

  public long FeatureRevision { get; } = featureRevision;

  public FsusMarkdownSourceCoordinateMap Coordinates { get; } = coordinates;
}

/// <summary>
/// Raw/normalized source coordinates shared by Source and Live presentation.
/// Normalization removes one leading BOM and maps CRLF/CR to LF without parsing Markdown.
/// </summary>
public sealed class FsusMarkdownSourceCoordinateMap
{
  // Compact sorted raw offsets of collapsed units (leading BOM at 0, and each '\r' of '\r\n').
  // Null denotes an identity mapping (no leading BOM and no CRLF).
  private readonly int[]? collapsedRawOffsets;

  private FsusMarkdownSourceCoordinateMap(
    string rawSource,
    string normalizedSource,
    int[]? collapsedRawOffsets)
  {
    RawSource = rawSource;
    NormalizedSource = normalizedSource;
    this.collapsedRawOffsets = collapsedRawOffsets;
  }

  public string RawSource { get; }

  public string NormalizedSource { get; }

  public static FsusMarkdownSourceCoordinateMap Create(string rawSource)
  {
    ArgumentNullException.ThrowIfNull(rawSource);

    var len = rawSource.Length;
    var hasBom = len > 0 && rawSource[0] == '\uFEFF';
    var firstCr = rawSource.IndexOf('\r');

    // Fast path: no leading BOM and no '\r' -> raw and normalized coordinates are identical.
    if (!hasBom && firstCr < 0)
    {
      return new(rawSource, rawSource, null);
    }

    // Fast path: BOM only, no '\r'.
    if (firstCr < 0)
    {
      return new(rawSource, rawSource.Substring(1), [0]);
    }

    // Single SIMD-accelerated pass over '\r' occurrences: record collapsed offsets (BOM + CRLF)
    // and standalone CR offsets so NormalizedSource is built in one bulk Span.CopyTo pass.
    var collapsed = new List<int>(hasBom ? 16 : 15);
    if (hasBom)
    {
      collapsed.Add(0);
    }

    var crPositions = new List<int>(16);
    var span = rawSource.AsSpan();
    var pos = firstCr;
    if (hasBom && pos == 0)
    {
      pos = span.Length > 1 ? span[1..].IndexOf('\r') : -1;
      if (pos >= 0) pos += 1;
    }
    while (pos >= 0)
    {
      crPositions.Add(pos);
      if (pos + 1 < len && span[pos + 1] == '\n')
      {
        collapsed.Add(pos);
        var nextStart = pos + 2;
        if (nextStart >= len) break;
        var rel = span[nextStart..].IndexOf('\r');
        pos = rel < 0 ? -1 : nextStart + rel;
      }
      else
      {
        var nextStart = pos + 1;
        if (nextStart >= len) break;
        var rel = span[nextStart..].IndexOf('\r');
        pos = rel < 0 ? -1 : nextStart + rel;
      }
    }

    var normLen = len - collapsed.Count;
    var normalized = string.Create(normLen, (rawSource, hasBom, crPositions), static (dest, state) =>
    {
      var (src, bom, crs) = state;
      var srcSpan = src.AsSpan();
      var srcPos = bom ? 1 : 0;
      var dstPos = 0;
      for (var i = 0; i < crs.Count; i += 1)
      {
        var cr = crs[i];
        var chunkLen = cr - srcPos;
        if (chunkLen > 0)
        {
          srcSpan.Slice(srcPos, chunkLen).CopyTo(dest.Slice(dstPos, chunkLen));
          dstPos += chunkLen;
        }
        dest[dstPos++] = '\n';
        srcPos = cr + 1 < srcSpan.Length && srcSpan[cr + 1] == '\n' ? cr + 2 : cr + 1;
      }
      var tailLen = srcSpan.Length - srcPos;
      if (tailLen > 0)
      {
        srcSpan.Slice(srcPos, tailLen).CopyTo(dest.Slice(dstPos, tailLen));
      }
    });

    return new(
      rawSource,
      normalized,
      collapsed.Count == 0 ? null : collapsed.ToArray());
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  public int RawToNormalized(int rawOffset)
  {
    if ((uint)rawOffset > (uint)RawSource.Length)
    {
      throw new ArgumentOutOfRangeException(nameof(rawOffset));
    }
    var arr = collapsedRawOffsets;
    if (arr is null)
    {
      return rawOffset;
    }
    // Count of collapsed raw offsets strictly less than rawOffset.
    var lo = 0;
    var hi = arr.Length;
    while (lo < hi)
    {
      var mid = lo + ((hi - lo) >> 1);
      if (arr[mid] < rawOffset)
      {
        lo = mid + 1;
      }
      else
      {
        hi = mid;
      }
    }
    return rawOffset - lo;
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  public int NormalizedToRaw(int normalizedOffset, int association)
  {
    if ((uint)normalizedOffset > (uint)NormalizedSource.Length)
    {
      throw new ArgumentOutOfRangeException(nameof(normalizedOffset));
    }
    if (association is not (-1 or 1))
    {
      throw new ArgumentOutOfRangeException(nameof(association));
    }
    var arr = collapsedRawOffsets;
    if (arr is null)
    {
      return normalizedOffset;
    }
    // collapsedNorm[k] = arr[k] - k is monotonically non-decreasing.
    // association < 0: count of k with (arr[k] - k) < normalizedOffset.
    // association > 0: count of k with (arr[k] - k) <= normalizedOffset.
    var lo = 0;
    var hi = arr.Length;
    if (association < 0)
    {
      while (lo < hi)
      {
        var mid = lo + ((hi - lo) >> 1);
        if (arr[mid] - mid < normalizedOffset)
        {
          lo = mid + 1;
        }
        else
        {
          hi = mid;
        }
      }
    }
    else
    {
      while (lo < hi)
      {
        var mid = lo + ((hi - lo) >> 1);
        if (arr[mid] - mid <= normalizedOffset)
        {
          lo = mid + 1;
        }
        else
        {
          hi = mid;
        }
      }
    }
    return normalizedOffset + lo;
  }
}

/// <summary>
/// Bidirectional source/presentation map for hidden markers, visible text, and atomic spans.
/// </summary>
public sealed class FsusMarkdownProjectionMap
{
  private readonly Entry[] entries;
  private readonly int sourceLength;
  private readonly bool hasHiddenEntries;

  internal FsusMarkdownProjectionMap(string source, IReadOnlyList<FsusMarkdownProjectionSpan> spans)
  {
    sourceLength = source.Length;
    var spanCount = spans.Count;
    if (spanCount == 0)
    {
      entries = sourceLength > 0
        ? [new Entry(0, sourceLength, 0, sourceLength, false, false)]
        : Array.Empty<Entry>();
      VisualLength = sourceLength;
      return;
    }

    var entryCount = 0;
    var countCursor = 0;
    for (var i = 0; i < spanCount; i += 1)
    {
      var range = spans[i].SourceRange;
      if (range.Start > countCursor)
      {
        entryCount += 1;
      }
      entryCount += 1;
      countCursor = range.End;
    }
    if (countCursor < sourceLength)
    {
      entryCount += 1;
    }

    var built = new Entry[entryCount];
    var writeIdx = 0;
    var sourceCursor = 0;
    var visualCursor = 0;
    var anyHidden = false;
    for (var i = 0; i < spanCount; i += 1)
    {
      var span = spans[i];
      var spanStart = span.SourceRange.Start;
      var spanEnd = span.SourceRange.End;
      if (spanStart > sourceCursor)
      {
        var gapLen = spanStart - sourceCursor;
        built[writeIdx++] = new(sourceCursor, spanStart, visualCursor, visualCursor + gapLen, false, false);
        visualCursor += gapLen;
      }
      var isHidden = span.Kind == FsusMarkdownProjectionSpanKind.HiddenMarker;
      if (isHidden)
      {
        anyHidden = true;
      }
      var visualLength = isHidden ? 0 : span.DisplayText.Length;
      built[writeIdx++] = new(
        spanStart,
        spanEnd,
        visualCursor,
        visualCursor + visualLength,
        isHidden,
        span.Kind == FsusMarkdownProjectionSpanKind.Atomic);
      sourceCursor = spanEnd;
      visualCursor += visualLength;
    }
    if (sourceCursor < sourceLength)
    {
      built[writeIdx++] = new(sourceCursor, sourceLength, visualCursor, visualCursor + (sourceLength - sourceCursor), false, false);
    }
    entries = built;
    hasHiddenEntries = anyHidden;
    VisualLength = entries.Length == 0 ? 0 : entries[^1].VisualEnd;
  }

  public int VisualLength { get; }

  public int SourceToVisual(int sourceOffset, int association)
  {
    if ((uint)sourceOffset > (uint)sourceLength)
    {
      throw new ArgumentOutOfRangeException(nameof(sourceOffset));
    }
    if (association is not (-1 or 1))
    {
      throw new ArgumentOutOfRangeException(nameof(association));
    }
    var arr = entries;
    var len = arr.Length;
    if (len == 0)
    {
      return VisualLength;
    }

    // Binary search for the first entry with SourceEnd >= sourceOffset.
    var low = 0;
    var high = len;
    while (low < high)
    {
      var mid = low + ((high - low) >> 1);
      if (arr[mid].SourceEnd < sourceOffset)
      {
        low = mid + 1;
      }
      else
      {
        high = mid;
      }
    }
    if (low >= len)
    {
      return VisualLength;
    }

    ref readonly var entry = ref arr[low];
    if (sourceOffset < entry.SourceStart)
    {
      return entry.VisualStart;
    }
    if (entry.Hidden)
    {
      return entry.VisualStart;
    }
    if (entry.Atomic)
    {
      return association < 0 ? entry.VisualStart : entry.VisualEnd;
    }
    var entrySourceLength = entry.SourceEnd - entry.SourceStart;
    var entryVisualLength = entry.VisualEnd - entry.VisualStart;
    if (entrySourceLength == 0 || entryVisualLength == 0)
    {
      return entry.VisualStart;
    }
    var relative = Math.Clamp(sourceOffset - entry.SourceStart, 0, entrySourceLength);
    return entry.VisualStart + (int)Math.Round(
      (double)relative * entryVisualLength / entrySourceLength,
      association < 0 ? MidpointRounding.ToNegativeInfinity : MidpointRounding.ToPositiveInfinity);
  }

  public int VisualToSource(int visualOffset, int association)
  {
    if ((uint)visualOffset > (uint)VisualLength)
    {
      throw new ArgumentOutOfRangeException(nameof(visualOffset));
    }
    if (association is not (-1 or 1))
    {
      throw new ArgumentOutOfRangeException(nameof(association));
    }
    var arr = entries;
    var len = arr.Length;
    if (len == 0)
    {
      return 0;
    }

    // Binary search for the first entry with VisualEnd >= visualOffset.
    var low = 0;
    var high = len;
    while (low < high)
    {
      var mid = low + ((high - low) >> 1);
      if (arr[mid].VisualEnd < visualOffset)
      {
        low = mid + 1;
      }
      else
      {
        high = mid;
      }
    }

    if (hasHiddenEntries && low < len)
    {
      // Hidden entries at visualOffset have VisualStart == visualOffset && VisualEnd == visualOffset
      // and sit contiguously right at or after `low` (adjacent to entries ending at visualOffset).
      var foundHidden = false;
      var minStart = int.MaxValue;
      var maxEnd = int.MinValue;
      for (var i = low; i < len && arr[i].VisualStart <= visualOffset; i += 1)
      {
        ref readonly var candidate = ref arr[i];
        if (candidate.Hidden && candidate.VisualStart == visualOffset && candidate.VisualEnd == visualOffset)
        {
          foundHidden = true;
          if (candidate.SourceStart < minStart) minStart = candidate.SourceStart;
          if (candidate.SourceEnd > maxEnd) maxEnd = candidate.SourceEnd;
        }
      }
      if (foundHidden)
      {
        return association < 0 ? minStart : maxEnd;
      }
    }

    if (low >= len)
    {
      return arr[^1].SourceEnd;
    }

    ref readonly var entry = ref arr[low];
    if (visualOffset < entry.VisualStart)
    {
      return entry.SourceStart;
    }
    if (entry.Hidden)
    {
      return association < 0 ? entry.SourceStart : entry.SourceEnd;
    }
    if (entry.Atomic)
    {
      var midpoint = entry.VisualStart + (entry.VisualEnd - entry.VisualStart) / 2d;
      return visualOffset < midpoint || (visualOffset == midpoint && association < 0)
        ? entry.SourceStart
        : entry.SourceEnd;
    }
    var entryVisualLength = entry.VisualEnd - entry.VisualStart;
    var entrySourceLength = entry.SourceEnd - entry.SourceStart;
    if (entryVisualLength == 0 || entrySourceLength == 0)
    {
      return entry.SourceStart;
    }
    var relative = Math.Clamp(visualOffset - entry.VisualStart, 0, entryVisualLength);
    return entry.SourceStart + (int)Math.Round(
      (double)relative * entrySourceLength / entryVisualLength,
      association < 0 ? MidpointRounding.ToNegativeInfinity : MidpointRounding.ToPositiveInfinity);
  }

  private readonly struct Entry(
    int sourceStart,
    int sourceEnd,
    int visualStart,
    int visualEnd,
    bool hidden,
    bool atomic)
  {
    public int SourceStart { get; } = sourceStart;
    public int SourceEnd { get; } = sourceEnd;
    public int VisualStart { get; } = visualStart;
    public int VisualEnd { get; } = visualEnd;
    public bool Hidden { get; } = hidden;
    public bool Atomic { get; } = atomic;
  }
}
