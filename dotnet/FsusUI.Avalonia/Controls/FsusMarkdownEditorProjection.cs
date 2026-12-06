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
  // Null arrays denote an identity mapping (no leading BOM and no CR/CRLF).
  private readonly int[]? rawToNormalized;
  private readonly int[]? normalizedToRawBefore;
  private readonly int[]? normalizedToRawAfter;

  private FsusMarkdownSourceCoordinateMap(
    string rawSource,
    string normalizedSource,
    int[]? rawToNormalized,
    int[]? normalizedToRawBefore,
    int[]? normalizedToRawAfter)
  {
    RawSource = rawSource;
    NormalizedSource = normalizedSource;
    this.rawToNormalized = rawToNormalized;
    this.normalizedToRawBefore = normalizedToRawBefore;
    this.normalizedToRawAfter = normalizedToRawAfter;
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
      return new(rawSource, rawSource, null, null, null);
    }

    var rawToNormalized = new int[len + 1];
    // Normalized length is at most rawSource.Length.
    var normalizedChars = new char[len];
    var normalizedBefore = new int[len + 1];
    var normalizedAfter = new int[len + 1];

    var raw = 0;
    var normalizedOffset = 0;
    normalizedBefore[0] = 0;
    normalizedAfter[0] = 0;

    if (hasBom)
    {
      rawToNormalized[0] = 0;
      rawToNormalized[1] = 0;
      normalizedAfter[0] = 1;
      raw = 1;
    }

    while (raw < len)
    {
      rawToNormalized[raw] = normalizedOffset;
      var ch = rawSource[raw];
      if (ch == '\r')
      {
        normalizedChars[normalizedOffset] = '\n';
        var isCrLf = raw + 1 < len && rawSource[raw + 1] == '\n';
        if (isCrLf)
        {
          rawToNormalized[raw + 1] = normalizedOffset;
          normalizedAfter[normalizedOffset] = raw + 1;
          raw += 2;
        }
        else
        {
          raw += 1;
        }
      }
      else
      {
        normalizedChars[normalizedOffset] = ch;
        raw += 1;
      }

      normalizedOffset += 1;
      rawToNormalized[raw] = normalizedOffset;
      normalizedBefore[normalizedOffset] = raw;
      normalizedAfter[normalizedOffset] = raw;
    }

    var normLen = normalizedOffset;
    var trimmedBefore = new int[normLen + 1];
    var trimmedAfter = new int[normLen + 1];
    Array.Copy(normalizedBefore, trimmedBefore, normLen + 1);
    Array.Copy(normalizedAfter, trimmedAfter, normLen + 1);

    return new(
      rawSource,
      new string(normalizedChars, 0, normLen),
      rawToNormalized,
      trimmedBefore,
      trimmedAfter);
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  public int RawToNormalized(int rawOffset)
  {
    if ((uint)rawOffset > (uint)RawSource.Length)
    {
      throw new ArgumentOutOfRangeException(nameof(rawOffset));
    }
    return rawToNormalized is null ? rawOffset : rawToNormalized[rawOffset];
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
    if (normalizedToRawBefore is null)
    {
      return normalizedOffset;
    }
    return association < 0
      ? normalizedToRawBefore[normalizedOffset]
      : normalizedToRawAfter![normalizedOffset];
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

    var built = new List<Entry>(spanCount * 2 + 1);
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
        built.Add(new(sourceCursor, spanStart, visualCursor, visualCursor + gapLen, false, false));
        visualCursor += gapLen;
      }
      var isHidden = span.Kind == FsusMarkdownProjectionSpanKind.HiddenMarker;
      if (isHidden)
      {
        anyHidden = true;
      }
      var visualLength = isHidden ? 0 : span.DisplayText.Length;
      built.Add(new(
        spanStart,
        spanEnd,
        visualCursor,
        visualCursor + visualLength,
        isHidden,
        span.Kind == FsusMarkdownProjectionSpanKind.Atomic));
      sourceCursor = spanEnd;
      visualCursor += visualLength;
    }
    if (sourceCursor < sourceLength)
    {
      built.Add(new(sourceCursor, sourceLength, visualCursor, visualCursor + (sourceLength - sourceCursor), false, false));
    }
    entries = built.ToArray();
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

  private readonly record struct Entry(
    int SourceStart,
    int SourceEnd,
    int VisualStart,
    int VisualEnd,
    bool Hidden,
    bool Atomic);
}
