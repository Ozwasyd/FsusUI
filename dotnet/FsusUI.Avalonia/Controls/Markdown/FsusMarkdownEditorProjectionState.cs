using System.Globalization;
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

  public FsusMarkdownProjectionSnapshot? Snapshot => snapshot;

  public bool RequiresRefresh { get; private set; } = true;

  public IReadOnlyList<string> RetainedNodeIds =>
    retainedNodeIds ??= MaterializeRetainedNodeIds();

  public FsusMarkdownProjectionMap? Map => map;

  public string DisplayText => displayText;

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
    var invalidReason = Validate(candidate);
    if (invalidReason is not null)
    {
      return Reject(revision, invalidReason);
    }

    var previous = GroupSpansByNode(snapshot?.Spans);
    var next = GroupSpansByNode(candidate.Spans);
    var retainedList = new List<string>(next.Count);
    var rebuiltList = new List<string>(next.Count);
    foreach (var entry in next)
    {
      if (previous.TryGetValue(entry.Key, out var existing) &&
        SpanListsEqual(existing, entry.Value))
      {
        retainedList.Add(entry.Key);
      }
      else
      {
        rebuiltList.Add(entry.Key);
      }
    }
    var removedList = new List<string>();
    foreach (var id in previous.Keys)
    {
      if (!next.ContainsKey(id))
      {
        removedList.Add(id);
      }
    }
    var retained = retainedList.ToArray();
    var rebuilt = rebuiltList.ToArray();
    var removed = removedList.ToArray();
    var copiedSpans = candidate.Spans is FsusMarkdownProjectionSpan[] existingArr
      ? (FsusMarkdownProjectionSpan[])existingArr.Clone()
      : candidate.Spans.ToArray();
    snapshot = candidate with { Spans = copiedSpans };
    retainedNodeIds = retained;
    RequiresRefresh = false;
    RebuildPresentation();
    return new(true, revision, retained, rebuilt, removed);
  }

  private static Dictionary<string, List<FsusMarkdownProjectionSpan>> GroupSpansByNode(
    IReadOnlyList<FsusMarkdownProjectionSpan>? spans)
  {
    var groups = new Dictionary<string, List<FsusMarkdownProjectionSpan>>(
      spans?.Count ?? 0,
      StringComparer.Ordinal);
    if (spans is null)
    {
      return groups;
    }
    for (var i = 0; i < spans.Count; i += 1)
    {
      var span = spans[i];
      if (!groups.TryGetValue(span.NodeId, out var list))
      {
        list = new List<FsusMarkdownProjectionSpan>(2);
        groups.Add(span.NodeId, list);
      }
      list.Add(span);
    }
    return groups;
  }

  private static bool SpanListsEqual(
    List<FsusMarkdownProjectionSpan> first,
    List<FsusMarkdownProjectionSpan> second)
  {
    if (first.Count != second.Count)
    {
      return false;
    }
    for (var i = 0; i < first.Count; i += 1)
    {
      if (!first[i].Equals(second[i]))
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

    snapshot = new(
      snapshot.DocumentIdentity,
      revision,
      source,
      retained,
      snapshot.FeatureRevision);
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
    var output = new System.Text.StringBuilder(snapshot.Source.Length);
    var cursor = 0;
    foreach (var span in snapshot.Spans)
    {
      if (span.SourceRange.Start > cursor)
      {
        output.Append(snapshot.Source, cursor, span.SourceRange.Start - cursor);
      }
      if (span.Kind != FsusMarkdownProjectionSpanKind.HiddenMarker)
      {
        output.Append(span.DisplayText);
      }
      cursor = span.SourceRange.End;
    }
    if (cursor < snapshot.Source.Length)
    {
      output.Append(snapshot.Source, cursor, snapshot.Source.Length - cursor);
    }
    displayText = output.ToString();
  }

  private static string? Validate(FsusMarkdownProjectionSnapshot candidate)
  {
    if (candidate.Spans is null)
    {
      return "invalid-projection";
    }
    var cursor = 0;
    foreach (var span in candidate.Spans)
    {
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
      if (span.Kind == FsusMarkdownProjectionSpanKind.Atomic &&
        (span.DisplayText.Length == 0 ||
          span.SourceRange.Start == span.SourceRange.End))
      {
        return "invalid-atomic-presentation";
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
