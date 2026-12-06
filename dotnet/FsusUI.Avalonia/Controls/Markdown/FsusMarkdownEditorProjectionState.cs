using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Media;
using Avalonia.Media.TextFormatting;
using Avalonia.Utilities;

namespace FsusUI.Avalonia.Controls;

internal sealed class FsusMarkdownEditorProjectionState
{
  private FsusMarkdownProjectionSnapshot? snapshot;
  private IReadOnlyList<string>? retainedNodeIds;
  private FsusMarkdownProjectionMap? map;
  private string displayText = string.Empty;
  private bool hasAtomicSpans;
  private Dictionary<string, SpanGroup>? previousGroupsScratch;
  private Dictionary<string, SpanGroup>? nextGroupsScratch;
  private List<string>? retainedListScratch;
  private List<string>? rebuiltListScratch;
  private List<string>? removedListScratch;

  public FsusMarkdownProjectionSnapshot? Snapshot => snapshot;

  public bool RequiresRefresh { get; private set; } = true;

  public bool HasAtomicSpans => hasAtomicSpans;

  public IReadOnlyList<string> RetainedNodeIds =>
    retainedNodeIds ??= MaterializeRetainedNodeIds();

  public FsusMarkdownProjectionMap? Map => map;

  public string DisplayText => displayText;

  private struct SpanGroup
  {
    public int First;
    public int Second;
    public int Count;
    public List<int>? Extra;
  }

  public FsusMarkdownProjectionCommitResult Commit(
    FsusMarkdownProjectionSnapshot candidate,
    FsusMarkdownDocumentIdentity identity,
    int revision,
    string source,
    long featureRevision)
  {
    ArgumentNullException.ThrowIfNull(candidate);
    if (candidate.DocumentIdentity != identity)
    {
      return Reject(revision, "document-mismatch");
    }
    if (candidate.Revision != revision)
    {
      return Reject(revision, "stale-revision");
    }
    if (candidate.FeatureRevision != featureRevision)
    {
      return Reject(revision, "stale-feature-revision");
    }
    if (!string.Equals(candidate.Source, source, StringComparison.Ordinal))
    {
      return Reject(revision, "source-mismatch");
    }
    var invalidReason = Validate(candidate, out var candidateHasAtomic);
    if (invalidReason is not null)
    {
      return Reject(revision, invalidReason);
    }

    var previousSpans = snapshot?.Spans;
    var nextSpans = candidate.Spans;
    var previous = PopulateGroups(ref previousGroupsScratch, previousSpans);
    var next = PopulateGroups(ref nextGroupsScratch, nextSpans);

    var retainedList = retainedListScratch ??= new List<string>(next.Count);
    var rebuiltList = rebuiltListScratch ??= new List<string>(next.Count);
    var removedList = removedListScratch ??= new List<string>();
    retainedList.Clear();
    rebuiltList.Clear();
    removedList.Clear();

    if (previousSpans is not null && previous.Count > 0)
    {
      foreach (var entry in next)
      {
        if (previous.TryGetValue(entry.Key, out var existing) &&
          SpanGroupsEqual(previousSpans, existing, nextSpans, entry.Value))
        {
          retainedList.Add(entry.Key);
        }
        else
        {
          rebuiltList.Add(entry.Key);
        }
      }
      foreach (var id in previous.Keys)
      {
        if (!next.ContainsKey(id))
        {
          removedList.Add(id);
        }
      }
    }
    else
    {
      foreach (var entry in next)
      {
        rebuiltList.Add(entry.Key);
      }
    }

    var retained = retainedList.Count == 0 ? Array.Empty<string>() : retainedList.ToArray();
    var rebuilt = rebuiltList.Count == 0 ? Array.Empty<string>() : rebuiltList.ToArray();
    var removed = removedList.Count == 0 ? Array.Empty<string>() : removedList.ToArray();
    FsusMarkdownProjectionSpan[] copiedSpans;
    if (nextSpans is FsusMarkdownProjectionSpan[] existingArr)
    {
      copiedSpans = (FsusMarkdownProjectionSpan[])existingArr.Clone();
    }
    else if (nextSpans.Count == 0)
    {
      copiedSpans = [];
    }
    else
    {
      copiedSpans = new FsusMarkdownProjectionSpan[nextSpans.Count];
      for (var i = 0; i < copiedSpans.Length; i += 1)
      {
        copiedSpans[i] = nextSpans[i];
      }
    }
    snapshot = candidate with { Spans = copiedSpans };
    hasAtomicSpans = candidateHasAtomic;
    retainedNodeIds = retained;
    RequiresRefresh = false;
    RebuildPresentation();
    return new(true, revision, retained, rebuilt, removed);
  }

  private static Dictionary<string, SpanGroup> PopulateGroups(
    ref Dictionary<string, SpanGroup>? cache,
    IReadOnlyList<FsusMarkdownProjectionSpan>? spans)
  {
    var count = spans?.Count ?? 0;
    if (cache is null)
    {
      cache = new Dictionary<string, SpanGroup>(count, StringComparer.Ordinal);
    }
    else
    {
      cache.Clear();
      if (count > 0)
      {
        cache.EnsureCapacity(count);
      }
    }
    if (spans is null || count == 0)
    {
      return cache;
    }
    for (var i = 0; i < count; i += 1)
    {
      var nodeId = spans[i].NodeId;
      ref var group = ref CollectionsMarshal.GetValueRefOrAddDefault(cache, nodeId, out var exists);
      if (!exists)
      {
        group.First = i;
        group.Count = 1;
      }
      else if (group.Count == 1)
      {
        group.Second = i;
        group.Count = 2;
      }
      else
      {
        (group.Extra ??= new List<int>(2)).Add(i);
        group.Count += 1;
      }
    }
    return cache;
  }

  private static bool SpanGroupsEqual(
    IReadOnlyList<FsusMarkdownProjectionSpan> firstSpans,
    in SpanGroup first,
    IReadOnlyList<FsusMarkdownProjectionSpan> secondSpans,
    in SpanGroup second)
  {
    if (first.Count != second.Count)
    {
      return false;
    }
    if (!firstSpans[first.First].Equals(secondSpans[second.First]))
    {
      return false;
    }
    if (first.Count == 1)
    {
      return true;
    }
    if (!firstSpans[first.Second].Equals(secondSpans[second.Second]))
    {
      return false;
    }
    if (first.Count == 2)
    {
      return true;
    }
    var firstExtra = first.Extra!;
    var secondExtra = second.Extra!;
    for (var i = 0; i < firstExtra.Count; i += 1)
    {
      if (!firstSpans[firstExtra[i]].Equals(secondSpans[secondExtra[i]]))
      {
        return false;
      }
    }
    return true;
  }

  public void Advance(
    string beforeSource,
    string source,
    int revision,
    FsusMarkdownEditorPositionMap? positionMap)
  {
    if (snapshot is null || positionMap is null)
    {
      Reset();
      return;
    }

    var hasSingleBounds =
      positionMap.TryGetSingleStageBounds(out var minFrom, out var maxTo, out var totalDelta) &&
      beforeSource.Length + totalDelta == source.Length;

    var spans = snapshot.Spans;
    var spanCount = spans.Count;
    var retainedCandidates = new List<FsusMarkdownProjectionSpan>(spanCount);
    HashSet<string>? droppedNodeIds = null;
    for (var i = 0; i < spanCount; i += 1)
    {
      var span = spans[i];
      if (hasSingleBounds)
      {
        var rStart = span.SourceRange.Start;
        var rEnd = span.SourceRange.End;
        if (rEnd < minFrom && rEnd <= beforeSource.Length && rEnd <= source.Length)
        {
          retainedCandidates.Add(span);
          continue;
        }
        if (rStart > maxTo && rEnd <= beforeSource.Length && rEnd + totalDelta <= source.Length)
        {
          retainedCandidates.Add(totalDelta == 0
            ? span
            : span with { SourceRange = new(rStart + totalDelta, rEnd + totalDelta) });
          continue;
        }
      }
      var mapped = positionMap.MapRange(span.SourceRange);
      if (mapped.Range is null || mapped.Deleted || mapped.PartiallyDeleted)
      {
        (droppedNodeIds ??= new HashSet<string>(StringComparer.Ordinal)).Add(span.NodeId);
        continue;
      }
      var oldLength = span.SourceRange.End - span.SourceRange.Start;
      var newLength = mapped.Range.End - mapped.Range.Start;
      if (oldLength != newLength ||
        span.SourceRange.End > beforeSource.Length ||
        mapped.Range.End > source.Length ||
        !beforeSource.AsSpan(span.SourceRange.Start, oldLength)
          .SequenceEqual(source.AsSpan(mapped.Range.Start, newLength)))
      {
        (droppedNodeIds ??= new HashSet<string>(StringComparer.Ordinal)).Add(span.NodeId);
        continue;
      }
      retainedCandidates.Add(span with { SourceRange = mapped.Range });
    }

    FsusMarkdownProjectionSpan[] retained;
    if (droppedNodeIds is null)
    {
      retained = retainedCandidates.ToArray();
    }
    else
    {
      var keepCount = 0;
      for (var i = 0; i < retainedCandidates.Count; i += 1)
      {
        if (!droppedNodeIds.Contains(retainedCandidates[i].NodeId))
        {
          keepCount += 1;
        }
      }
      retained = keepCount == 0 ? [] : new FsusMarkdownProjectionSpan[keepCount];
      var writeIdx = 0;
      for (var i = 0; i < retainedCandidates.Count; i += 1)
      {
        var candidateSpan = retainedCandidates[i];
        if (!droppedNodeIds.Contains(candidateSpan.NodeId))
        {
          retained[writeIdx++] = candidateSpan;
        }
      }
    }

    var anyAtomic = false;
    for (var i = 0; i < retained.Length; i += 1)
    {
      if (retained[i].Kind == FsusMarkdownProjectionSpanKind.Atomic)
      {
        anyAtomic = true;
        break;
      }
    }
    snapshot = new(
      snapshot.DocumentIdentity,
      revision,
      source,
      retained,
      snapshot.FeatureRevision);
    hasAtomicSpans = anyAtomic;
    retainedNodeIds = null;
    RequiresRefresh = true;
    RebuildPresentation();
  }

  private IReadOnlyList<string> MaterializeRetainedNodeIds()
  {
    var spans = snapshot?.Spans;
    if (spans is null || spans.Count == 0)
    {
      return [];
    }
    var seen = new HashSet<string>(spans.Count, StringComparer.Ordinal);
    var ids = new List<string>(spans.Count);
    for (var i = 0; i < spans.Count; i += 1)
    {
      var nodeId = spans[i].NodeId;
      if (seen.Add(nodeId))
      {
        ids.Add(nodeId);
      }
    }
    return ids.ToArray();
  }

  public void Reset()
  {
    snapshot = null;
    hasAtomicSpans = false;
    retainedNodeIds = [];
    map = null;
    displayText = string.Empty;
    RequiresRefresh = true;
  }

  private void RebuildPresentation()
  {
    if (snapshot is null)
    {
      map = null;
      displayText = string.Empty;
      return;
    }
    map = new(snapshot.Source, snapshot.Spans);
    if (snapshot.Spans.Count == 0)
    {
      displayText = snapshot.Source;
      return;
    }
    displayText = string.Create(
      map.VisualLength,
      (snapshot.Source, snapshot.Spans),
      static (dest, state) =>
      {
        var src = state.Source.AsSpan();
        var spans = state.Spans;
        var cursor = 0;
        var written = 0;
        for (var i = 0; i < spans.Count; i += 1)
        {
          var span = spans[i];
          if (span.SourceRange.Start > cursor)
          {
            var segLen = span.SourceRange.Start - cursor;
            src.Slice(cursor, segLen).CopyTo(dest.Slice(written, segLen));
            written += segLen;
          }
          if (span.Kind != FsusMarkdownProjectionSpanKind.HiddenMarker && span.DisplayText.Length > 0)
          {
            span.DisplayText.AsSpan().CopyTo(dest.Slice(written, span.DisplayText.Length));
            written += span.DisplayText.Length;
          }
          cursor = span.SourceRange.End;
        }
        if (cursor < src.Length)
        {
          var rem = src.Length - cursor;
          src.Slice(cursor, rem).CopyTo(dest.Slice(written, rem));
        }
      });
  }

  private static string? Validate(FsusMarkdownProjectionSnapshot candidate, out bool hasAtomic)
  {
    hasAtomic = false;
    if (candidate.Spans is null)
    {
      return "invalid-projection";
    }
    var cursor = 0;
    for (var i = 0; i < candidate.Spans.Count; i += 1)
    {
      var span = candidate.Spans[i];
      if (span is null ||
        span.SourceRange is null ||
        string.IsNullOrWhiteSpace(span.NodeId) ||
        span.SourceRange.Start < cursor ||
        span.SourceRange.End < span.SourceRange.Start ||
        span.SourceRange.End > candidate.Source.Length ||
        span.DisplayText is null)
      {
        return "invalid-projection";
      }
      if (span.Kind == FsusMarkdownProjectionSpanKind.HiddenMarker &&
        (span.DisplayText.Length != 0 ||
          span.SourceRange.Start == span.SourceRange.End))
      {
        return "invalid-hidden-marker";
      }
      if (span.Kind == FsusMarkdownProjectionSpanKind.Atomic)
      {
        if (span.DisplayText.Length == 0 ||
          span.SourceRange.Start == span.SourceRange.End)
        {
          return "invalid-atomic-presentation";
        }
        hasAtomic = true;
      }
      if (span.Kind == FsusMarkdownProjectionSpanKind.SourceFallback &&
        string.IsNullOrWhiteSpace(span.FallbackReason))
      {
        return "invalid-source-fallback";
      }
      cursor = span.SourceRange.End;
    }
    return null;
  }

  private static FsusMarkdownProjectionCommitResult Reject(int revision, string reason) =>
    new(false, revision, [], [], [], reason);
}

internal sealed class FsusMarkdownViewportDiagnostics(
  bool isVirtualized,
  int totalLogicalLines,
  int realizedLogicalLines,
  int realizedVisualLines,
  int realizedCharacterCount,
  int retainedLayoutCount,
  double estimatedExtentHeight,
  int fullIndexBuildCount,
  int incrementalIndexUpdateCount)
{
  public bool IsVirtualized { get; } = isVirtualized;
  public int TotalLogicalLines { get; } = totalLogicalLines;
  public int RealizedLogicalLines { get; } = realizedLogicalLines;
  public int RealizedVisualLines { get; } = realizedVisualLines;
  public int RealizedCharacterCount { get; } = realizedCharacterCount;
  public int RetainedLayoutCount { get; } = retainedLayoutCount;
  public double EstimatedExtentHeight { get; } = estimatedExtentHeight;
  public int FullIndexBuildCount { get; } = fullIndexBuildCount;
  public int IncrementalIndexUpdateCount { get; } = incrementalIndexUpdateCount;
}
