using System.Runtime.CompilerServices;

namespace FsusUI.Avalonia.Controls;

public sealed record FsusMarkdownSourceRange(int Start, int End);

public sealed record FsusMarkdownMappedRange(
  FsusMarkdownSourceRange? Range,
  bool Deleted,
  bool PartiallyDeleted);

public sealed class FsusMarkdownEditorPositionMap
{
  private readonly Stage[] stages;
  private readonly bool hasAggregateBounds;
  private readonly int aggregateMinFrom;
  private readonly int aggregateMaxTo;
  private readonly int aggregateTotalDelta;

  private FsusMarkdownEditorPositionMap(Stage[] stages)
  {
    this.stages = stages;
    if (stages.Length == 0)
    {
      hasAggregateBounds = true;
      aggregateMinFrom = int.MaxValue;
      aggregateMaxTo = -1;
      aggregateTotalDelta = 0;
    }
    else if (stages.Length == 1)
    {
      var s = stages[0];
      hasAggregateBounds = s.IsSortedNonOverlapping;
      aggregateMinFrom = s.MinFrom;
      aggregateMaxTo = s.MaxTo;
      aggregateTotalDelta = s.TotalDelta;
    }
    else
    {
      var allSorted = true;
      var minFrom = int.MaxValue;
      var maxTo = -1;
      var runningDelta = 0;
      for (var i = 0; i < stages.Length; i += 1)
      {
        var s = stages[i];
        if (!s.IsSortedNonOverlapping)
        {
          allSorted = false;
          break;
        }
        if (s.MinFrom != int.MaxValue)
        {
          if (s.MinFrom < minFrom) minFrom = s.MinFrom;
          var adjustedMaxTo = s.MaxTo - runningDelta;
          if (adjustedMaxTo > maxTo) maxTo = adjustedMaxTo;
        }
        runningDelta += s.TotalDelta;
      }
      hasAggregateBounds = allSorted;
      aggregateMinFrom = minFrom;
      aggregateMaxTo = maxTo;
      aggregateTotalDelta = runningDelta;
    }
  }

  public static FsusMarkdownEditorPositionMap Create(
    IReadOnlyList<FsusMarkdownEditorChange> changes) =>
    CreateOwned(CopyChanges(changes));

  internal static FsusMarkdownEditorPositionMap CreateOwned(
    FsusMarkdownEditorChange[] ownedChanges) =>
    new([new Stage(ownedChanges)]);

  internal static FsusMarkdownEditorPositionMap Compose(
    IReadOnlyList<IReadOnlyList<FsusMarkdownEditorChange>> stages)
  {
    var count = stages.Count;
    var built = new Stage[count];
    for (var i = 0; i < count; i += 1)
    {
      var changes = stages[i];
      built[i] = new Stage(changes as FsusMarkdownEditorChange[] ?? CopyChanges(changes));
    }
    return new(built);
  }

  internal static FsusMarkdownEditorChange[] CopyChanges(IReadOnlyList<FsusMarkdownEditorChange> changes)
  {
    if (changes is FsusMarkdownEditorChange[] arr)
    {
      return arr.Length == 1 ? [arr[0]] : arr.AsSpan().ToArray();
    }
    var count = changes.Count;
    if (count == 0)
    {
      return [];
    }
    var result = new FsusMarkdownEditorChange[count];
    for (var i = 0; i < count; i += 1)
    {
      result[i] = changes[i];
    }
    return result;
  }

  internal bool TryGetSingleStageBounds(out int minFrom, out int maxTo, out int totalDelta)
  {
    if (hasAggregateBounds)
    {
      minFrom = aggregateMinFrom;
      maxTo = aggregateMaxTo;
      totalDelta = aggregateTotalDelta;
      return true;
    }
    minFrom = 0;
    maxTo = 0;
    totalDelta = 0;
    return false;
  }

  public int Map(int offset, int association)
  {
    if (offset < 0)
    {
      throw new ArgumentOutOfRangeException(nameof(offset));
    }
    if (association is not (-1 or 1))
    {
      throw new ArgumentOutOfRangeException(nameof(association));
    }
    if (hasAggregateBounds)
    {
      if (offset < aggregateMinFrom)
      {
        return offset;
      }
      if (offset > aggregateMaxTo)
      {
        return offset + aggregateTotalDelta;
      }
    }
    var mapped = offset;
    var arr = stages;
    for (var i = 0; i < arr.Length; i += 1)
    {
      mapped = arr[i].Map(mapped, association);
    }
    return mapped;
  }

  public FsusMarkdownMappedRange MapRange(FsusMarkdownSourceRange range)
  {
    ArgumentNullException.ThrowIfNull(range);
    if (range.Start < 0 || range.End < range.Start)
    {
      return new(null, true, false);
    }
    if (hasAggregateBounds)
    {
      if (range.End < aggregateMinFrom)
      {
        return new(range, false, false);
      }
      if (range.Start > aggregateMaxTo)
      {
        return new(new(range.Start + aggregateTotalDelta, range.End + aggregateTotalDelta), false, false);
      }
    }
    var arr = stages;
    if (arr.Length == 1)
    {
      return arr[0].MapRange(range);
    }
    var curStart = range.Start;
    var curEnd = range.End;
    var deleted = false;
    var partiallyDeleted = false;
    for (var i = 0; i < arr.Length; i += 1)
    {
      arr[i].MapRangeInPlace(ref curStart, ref curEnd, out var stageDeleted, out var stagePartial);
      deleted |= stageDeleted;
      partiallyDeleted |= stagePartial;
      if (stageDeleted)
      {
        return new(null, true, false);
      }
    }
    var finalRange = curStart == range.Start && curEnd == range.End
      ? range
      : new FsusMarkdownSourceRange(curStart, curEnd);
    return new(finalRange, deleted, partiallyDeleted);
  }

  private sealed class Stage
  {
    private readonly FsusMarkdownEditorChange[] changes;
    private readonly (int Delta, int Removed)[]? prefix;
    public readonly bool IsSortedNonOverlapping;
    public readonly int MinFrom;
    public readonly int MaxTo;
    public readonly int TotalDelta;

    public Stage(FsusMarkdownEditorChange[] changes)
    {
      this.changes = changes;
      var count = changes.Length;
      if (count == 0)
      {
        IsSortedNonOverlapping = true;
        MinFrom = int.MaxValue;
        MaxTo = -1;
        TotalDelta = 0;
        return;
      }
      if (count == 1)
      {
        var c = changes[0];
        IsSortedNonOverlapping = true;
        MinFrom = c.From;
        MaxTo = c.To;
        TotalDelta = c.Insert.Length - (c.To - c.From);
        return;
      }

      var sorted = true;
      var prevTo = -1;
      var runningDelta = 0;
      var removed = 0;
      // Only nonnegative, disjoint intervals have a total removed length
      // bounded by the largest source offset.
      var deltas = count >= 8 && changes[0].From >= 0
        ? new (int Delta, int Removed)[(count >> 1) + 1]
        : null;
      for (var i = 0; i < count; i += 1)
      {
        var c = changes[i];
        if (c.From < prevTo || c.To < c.From)
        {
          sorted = false;
          deltas = null;
        }
        prevTo = c.To;
        var length = c.To - c.From;
        runningDelta += c.Insert.Length - length;
        removed += length;
        // Entry zero is (0, 0). Each subsequent entry covers a complete
        // pair, so an odd final edit needs no extra storage.
        if ((i & 1) != 0 && deltas is not null)
        {
          deltas[(i + 1) >> 1] = (runningDelta, removed);
        }
      }
      IsSortedNonOverlapping = sorted;
      prefix = deltas;
      MinFrom = sorted ? changes[0].From : 0;
      MaxTo = sorted ? changes[count - 1].To : int.MaxValue;
      TotalDelta = runningDelta;
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public int Map(int offset, int association)
    {
      var arr = changes;
      var count = arr.Length;
      if (count == 0)
      {
        return offset;
      }
      if (count == 1)
      {
        var c = arr[0];
        if (offset < c.From)
        {
          return offset;
        }
        if (offset > c.To)
        {
          return offset + TotalDelta;
        }
        if (c.From == c.To)
        {
          return association < 0 ? c.From : offset + c.Insert.Length;
        }
        return c.From + (association > 0 ? c.Insert.Length : 0);
      }

      if (IsSortedNonOverlapping)
      {
        if (offset < MinFrom)
        {
          return offset;
        }
        if (offset > MaxTo)
        {
          return offset + TotalDelta;
        }
        if (prefix is not null)
        {
          return MapIndexed(offset, association, out _);
        }
      }

      var delta = 0;
      for (var i = 0; i < count; i += 1)
      {
        var change = arr[i];
        if (offset < change.From)
        {
          break;
        }
        if (offset > change.To)
        {
          delta += change.Insert.Length - (change.To - change.From);
          continue;
        }
        if (change.From == change.To)
        {
          if (association < 0)
          {
            return change.From + delta;
          }
          delta += change.Insert.Length;
          continue;
        }
        return change.From + delta + (association > 0 ? change.Insert.Length : 0);
      }
      return offset + delta;
    }

    private int MapIndexed(int offset, int association, out int removed)
    {
      var arr = changes;
      var sums = prefix!;
      var lo = 0;
      var hi = arr.Length >> 1;
      // Find the first pair ending at or after the offset, then check
      // its first edit. An unpaired tail uses the same first-edit check.
      while (lo < hi)
      {
        var mid = (lo + hi) >> 1;
        if (arr[mid * 2 + 1].To < offset)
        {
          lo = mid + 1;
        }
        else
        {
          hi = mid;
        }
      }
      (var delta, removed) = sums[lo];
      lo *= 2;
      if (lo < arr.Length && arr[lo].To < offset)
      {
        var prev = arr[lo];
        lo += 1;
        var length = prev.To - prev.From;
        delta += prev.Insert.Length - length;
        removed += length;
      }
      if (lo == arr.Length || offset < arr[lo].From)
      {
        return offset + delta;
      }
      var change = arr[lo];
      removed += offset - change.From;
      if (association < 0)
      {
        return change.From + delta;
      }
      // Right association consumes the entire run of insertions at one
      // position, including a following replacement at that same position.
      if (change.From == change.To && lo + 1 < arr.Length && arr[lo + 1].From == offset)
      {
        // At the last offset every remaining edit is an insertion here.
        if (offset == MaxTo)
        {
          return offset + TotalDelta;
        }
        hi = arr.Length;
        while (lo + 1 < hi)
        {
          var mid = lo + ((hi - lo) >> 1);
          if (arr[mid].From == offset)
          {
            lo = mid;
          }
          else
          {
            hi = mid;
          }
        }
        change = arr[lo];
        delta = sums[lo >> 1].Delta;
        if ((lo & 1) != 0)
        {
          // The preceding edit in this run is an insertion.
          delta += arr[lo - 1].Insert.Length;
        }
      }
      return change.From + delta + change.Insert.Length;
    }

    public void MapRangeInPlace(
      ref int rangeStart,
      ref int rangeEnd,
      out bool deleted,
      out bool partiallyDeleted)
    {
      var arr = changes;
      var count = arr.Length;
      if (count == 0)
      {
        deleted = false;
        partiallyDeleted = false;
        return;
      }
      if (IsSortedNonOverlapping)
      {
        if (rangeEnd < MinFrom)
        {
          deleted = false;
          partiallyDeleted = false;
          return;
        }
        if (rangeStart > MaxTo)
        {
          rangeStart += TotalDelta;
          rangeEnd += TotalDelta;
          deleted = false;
          partiallyDeleted = false;
          return;
        }
      }

      var deletedUnits = 0;
      var start = rangeStart;
      var end = rangeEnd;
      if (prefix is not null)
      {
        start = MapIndexed(rangeStart, -1, out var removedBeforeStart);
        end = MapIndexed(rangeEnd, 1, out var removedBeforeEnd);
        deletedUnits = removedBeforeEnd - removedBeforeStart;
      }
      else
      {
        for (var i = 0; i < count; i += 1)
        {
          var change = arr[i];
          var overlapStart = Math.Max(rangeStart, change.From);
          var overlapEnd = Math.Min(rangeEnd, change.To);
          if (overlapEnd > overlapStart)
          {
            deletedUnits += overlapEnd - overlapStart;
          }
        }
      }

      var length = rangeEnd - rangeStart;
      deleted = length > 0 && deletedUnits >= length;
      partiallyDeleted = length > 0 && deletedUnits > 0 && deletedUnits < length;
      if (deleted)
      {
        return;
      }
      if (prefix is null)
      {
        start = Map(rangeStart, -1);
        end = Map(rangeEnd, 1);
      }
      rangeStart = start;
      rangeEnd = Math.Max(start, end);
    }

    public FsusMarkdownMappedRange MapRange(FsusMarkdownSourceRange range)
    {
      var start = range.Start;
      var end = range.End;
      MapRangeInPlace(ref start, ref end, out var deleted, out var partiallyDeleted);
      if (deleted)
      {
        return new(null, true, false);
      }
      var mappedRange = start == range.Start && end == range.End
        ? range
        : new FsusMarkdownSourceRange(start, end);
      return new(mappedRange, false, partiallyDeleted);
    }
  }
}
