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
    new([new Stage(ToArrayOrReuse(changes, cloneArray: true))]);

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
      built[i] = new Stage(ToArrayOrReuse(stages[i], cloneArray: false));
    }
    return new(built);
  }

  private static FsusMarkdownEditorChange[] ToArrayOrReuse(
    IReadOnlyList<FsusMarkdownEditorChange> changes,
    bool cloneArray)
  {
    var count = changes.Count;
    if (count == 0)
    {
      return Array.Empty<FsusMarkdownEditorChange>();
    }
    if (!cloneArray && changes is FsusMarkdownEditorChange[] arr)
    {
      return arr;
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
    private readonly int[]? prefixDeltas;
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
      var deltas = count >= 8 ? new int[count + 1] : null;
      for (var i = 0; i < count; i += 1)
      {
        var c = changes[i];
        if (c.From < prevTo || c.To < c.From)
        {
          sorted = false;
        }
        prevTo = c.To;
        if (deltas is not null)
        {
          deltas[i] = runningDelta;
        }
        runningDelta += c.Insert.Length - (c.To - c.From);
      }
      if (deltas is not null)
      {
        deltas[count] = runningDelta;
      }
      IsSortedNonOverlapping = sorted;
      prefixDeltas = sorted ? deltas : null;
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
        if (prefixDeltas is not null)
        {
          // Binary search for the first change with change.To >= offset.
          var lo = 0;
          var hi = count;
          while (lo < hi)
          {
            var mid = lo + ((hi - lo) >> 1);
            if (arr[mid].To < offset)
            {
              lo = mid + 1;
            }
            else
            {
              hi = mid;
            }
          }
          var d = prefixDeltas[lo];
          for (var i = lo; i < count; i += 1)
          {
            var change = arr[i];
            if (offset < change.From)
            {
              break;
            }
            if (change.From == change.To)
            {
              if (association < 0)
              {
                return change.From + d;
              }
              d += change.Insert.Length;
              continue;
            }
            return change.From + d + (association > 0 ? change.Insert.Length : 0);
          }
          return offset + d;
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
      if (IsSortedNonOverlapping && count >= 8)
      {
        var lo = 0;
        var hi = count;
        while (lo < hi)
        {
          var mid = lo + ((hi - lo) >> 1);
          if (arr[mid].To <= rangeStart)
          {
            lo = mid + 1;
          }
          else
          {
            hi = mid;
          }
        }
        for (var i = lo; i < count; i += 1)
        {
          var change = arr[i];
          if (change.From >= rangeEnd)
          {
            break;
          }
          var overlapStart = Math.Max(rangeStart, change.From);
          var overlapEnd = Math.Min(rangeEnd, change.To);
          if (overlapEnd > overlapStart)
          {
            deletedUnits += overlapEnd - overlapStart;
          }
        }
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
      var start = Map(rangeStart, -1);
      var end = Map(rangeEnd, 1);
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
