using System.Buffers;
using System.Buffers.Binary;
using System.Globalization;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;

namespace FsusUI.Avalonia.Controls;

internal readonly struct FsusTableSortSummary(bool hasTies, int[]? tieRuns)
{
  public readonly bool HasTies = hasTies;
  public readonly int[]? TieRuns = tieRuns;
}

/// <summary>
/// High-performance stable row sorting shared by <see cref="FsusDataTable"/> and <see cref="FsusTableV2"/>.
/// Uses LSD radix sort for int/double columns, parallel single-call ICU/NLS sort-key slab sorting
/// for string columns, and parallel stable merge sort for general/mixed columns while preserving
/// exact tie stability on original index.
/// </summary>
internal static class FsusTableRowSorter
{
  private const int ParallelThreshold = 4096;
  private const int ParallelMergeThreshold = 8192;
  private const int SortKeyThreshold = 512;
  private const int MaxCachedTieRuns = 4096;

  internal static FsusTableSortSummary SortStable(
    List<FsusDataTableRow> rowList,
    string columnKey,
    FsusSortDirection direction)
  {
    var count = rowList.Count;
    if (count <= 1 || direction == FsusSortDirection.None)
    {
      return default;
    }

    var descending = direction == FsusSortDirection.Descending;
    var keys = ArrayPool<object?>.Shared.Rent(count);
    try
    {
      var allInt = true;
      var allDouble = true;
      var allString = true;

      if (count >= ParallelThreshold && Environment.ProcessorCount > 1)
      {
        var partitions = ChoosePartitionCount(count);
        var chunkSize = (count + partitions - 1) / partitions;
        var flags = new byte[partitions];
        Parallel.For(0, partitions, p =>
        {
          var start = p * chunkSize;
          var end = Math.Min(count, start + chunkSize);
          var pInt = true;
          var pDouble = true;
          var pString = true;
          for (var i = start; i < end; i += 1)
          {
            var value = rowList[i].GetValue(columnKey);
            keys[i] = value;
            if (value is null)
            {
              continue;
            }
            if (pInt && value is not int) pInt = false;
            if (pDouble && value is not double) pDouble = false;
            if (pString && value is not string) pString = false;
          }
          flags[p] = (byte)((pInt ? 1 : 0) | (pDouble ? 2 : 0) | (pString ? 4 : 0));
        });
        for (var p = 0; p < partitions; p += 1)
        {
          var f = flags[p];
          if ((f & 1) == 0) allInt = false;
          if ((f & 2) == 0) allDouble = false;
          if ((f & 4) == 0) allString = false;
        }
      }
      else
      {
        var rows = CollectionsMarshal.AsSpan(rowList);
        for (var i = 0; i < count; i += 1)
        {
          var value = rows[i].GetValue(columnKey);
          keys[i] = value;
          if (value is null)
          {
            continue;
          }
          if (allInt && value is not int) allInt = false;
          if (allDouble && value is not double) allDouble = false;
          if (allString && value is not string) allString = false;
        }
      }

      if (allInt)
      {
        return SortIntRowsStable(CollectionsMarshal.AsSpan(rowList), keys, count, descending);
      }
      if (allDouble)
      {
        return SortDoubleRowsStable(CollectionsMarshal.AsSpan(rowList), keys, count, descending);
      }
      if (allString)
      {
        return SortStringRowsStable(rowList, keys, count, descending);
      }
      SortGeneralRowsStable(rowList, keys, count, descending);
      return new FsusTableSortSummary(hasTies: true, tieRuns: null);
    }
    finally
    {
      ArrayPool<object?>.Shared.Return(keys, clearArray: true);
    }
  }

  /// <summary>
  /// Reverses an already-sorted row list to the opposite sort direction while preserving exact
  /// original-order stability within equal-key tie groups.
  /// </summary>
  internal static void ReversePreservingTies(
    List<FsusDataTableRow> rowList,
    string columnKey,
    ref FsusTableSortSummary summary)
  {
    var count = rowList.Count;
    if (count <= 1)
    {
      return;
    }

    var span = CollectionsMarshal.AsSpan(rowList);
    span.Reverse();

    if (!summary.HasTies)
    {
      return;
    }

    if (summary.TieRuns is { } cachedRuns)
    {
      for (var idx = 0; idx < cachedRuns.Length; idx += 2)
      {
        var oldStart = cachedRuns[idx];
        var len = cachedRuns[idx + 1];
        var newStart = count - (oldStart + len);
        span.Slice(newStart, len).Reverse();
        cachedRuns[idx] = newStart;
      }
      return;
    }

    var compareInfo = CultureInfo.CurrentCulture.CompareInfo;
    List<int>? discoveredRuns = null;
    var overflowed = false;
    var runStart = 0;
    var prevKey = span[0].GetValue(columnKey);
    for (var i = 1; i < count; i += 1)
    {
      var currKey = span[i].GetValue(columnKey);
      if (AreValuesEqual(prevKey, currKey, compareInfo))
      {
        continue;
      }

      var runLen = i - runStart;
      if (runLen >= 2)
      {
        span.Slice(runStart, runLen).Reverse();
        RecordTieRun(ref discoveredRuns, ref overflowed, runStart, runLen);
      }
      runStart = i;
      prevKey = currKey;
    }

    var tailLen = count - runStart;
    if (tailLen >= 2)
    {
      span.Slice(runStart, tailLen).Reverse();
      RecordTieRun(ref discoveredRuns, ref overflowed, runStart, tailLen);
    }

    if (!overflowed)
    {
      summary = discoveredRuns is null
        ? new FsusTableSortSummary(hasTies: false, tieRuns: null)
        : new FsusTableSortSummary(hasTies: true, tieRuns: discoveredRuns.ToArray());
    }
  }

  private static void RecordTieRun(ref List<int>? runs, ref bool overflowed, int start, int length)
  {
    if (overflowed)
    {
      return;
    }
    runs ??= [];
    if (runs.Count >= MaxCachedTieRuns * 2)
    {
      overflowed = true;
      runs = null;
      return;
    }
    runs.Add(start);
    runs.Add(length);
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static bool AreValuesEqual(object? left, object? right, CompareInfo compareInfo)
  {
    if (ReferenceEquals(left, right)) return true;
    if (left is null || right is null) return false;
    if (left is string ls && right is string rs)
    {
      return string.Equals(ls, rs, StringComparison.Ordinal) ||
        compareInfo.Compare(ls, rs, CompareOptions.None) == 0;
    }
    if (left is int li && right is int ri) return li == ri;
    if (left is double ld && right is double rd)
    {
      return (double.IsNaN(ld) && double.IsNaN(rd)) || ld == rd;
    }
    if (left is long ll && right is long rl) return ll == rl;
    return CompareValues(left, right, compareInfo) == 0;
  }

  private static int ChoosePartitionCount(int count)
  {
    var maxByCount = Math.Max(2, count / 2048);
    var target = Math.Min(Environment.ProcessorCount, maxByCount);
    if (target >= 16) return 16;
    if (target >= 8) return 8;
    if (target >= 4) return 4;
    return 2;
  }

  private static FsusTableSortSummary SortIntRowsStable(
    Span<FsusDataTableRow> rows,
    object?[] keys,
    int count,
    bool descending)
  {
    var nullCount = 0;
    for (var i = 0; i < count; i += 1)
    {
      if (keys[i] is null) nullCount += 1;
    }

    var nonNullCount = count - nullCount;
    if (nonNullCount <= 1)
    {
      if (nullCount > 0 && nonNullCount == 1)
      {
        var nonNullIdx = 0;
        while (keys[nonNullIdx] is null) nonNullIdx += 1;
        var row = rows[nonNullIdx];
        if (descending)
        {
          for (var i = nonNullIdx; i > 0; i -= 1) rows[i] = rows[i - 1];
          rows[0] = row;
        }
        else
        {
          for (var i = nonNullIdx; i < count - 1; i += 1) rows[i] = rows[i + 1];
          rows[count - 1] = row;
        }
      }
      return nullCount >= 2
        ? new FsusTableSortSummary(hasTies: true, tieRuns: [descending ? nonNullCount : 0, nullCount])
        : default;
    }

    var srcKeys = ArrayPool<uint>.Shared.Rent(nonNullCount);
    var srcRows = ArrayPool<FsusDataTableRow>.Shared.Rent(nonNullCount);
    uint[]? dstKeys = null;
    FsusDataTableRow[]? dstRows = null;
    FsusDataTableRow[]? nulls = null;
    try
    {
      if (nullCount > 0)
      {
        nulls = ArrayPool<FsusDataTableRow>.Shared.Rent(nullCount);
      }

      Span<int> hist = stackalloc int[4 * 256];
      var computeHist = nonNullCount >= 128;
      var ni = 0;
      var wi = 0;
      for (var i = 0; i < count; i += 1)
      {
        if (keys[i] is int v)
        {
          var k = unchecked((uint)v ^ 0x8000_0000u);
          if (descending)
          {
            k = ~k;
          }
          srcKeys[wi] = k;
          srcRows[wi] = rows[i];
          if (computeHist)
          {
            hist[(int)(k & 0xFFu)] += 1;
            hist[256 + (int)((k >> 8) & 0xFFu)] += 1;
            hist[512 + (int)((k >> 16) & 0xFFu)] += 1;
            hist[768 + (int)((k >> 24) & 0xFFu)] += 1;
          }
          wi += 1;
        }
        else
        {
          nulls![ni++] = rows[i];
        }
      }

      if (!computeHist)
      {
        for (var i = 1; i < nonNullCount; i += 1)
        {
          var k = srcKeys[i];
          var r = srcRows[i];
          var j = i - 1;
          while (j >= 0 && srcKeys[j] > k)
          {
            srcKeys[j + 1] = srcKeys[j];
            srcRows[j + 1] = srcRows[j];
            j -= 1;
          }
          srcKeys[j + 1] = k;
          srcRows[j + 1] = r;
        }
      }
      else
      {
        dstKeys = ArrayPool<uint>.Shared.Rent(nonNullCount);
        dstRows = ArrayPool<FsusDataTableRow>.Shared.Rent(nonNullCount);
        for (var pass = 0; pass < 4; pass += 1)
        {
          var counts = hist.Slice(pass * 256, 256);
          var sum = 0;
          var skip = false;
          for (var b = 0; b < 256; b += 1)
          {
            var c = counts[b];
            if (c == nonNullCount)
            {
              skip = true;
              break;
            }
            counts[b] = sum;
            sum += c;
          }
          if (skip) continue;
          var shift = pass * 8;
          for (var i = 0; i < nonNullCount; i += 1)
          {
            var k = srcKeys[i];
            var pos = counts[(int)((k >> shift) & 0xFFu)]++;
            dstKeys[pos] = k;
            dstRows[pos] = srcRows[i];
          }
          (srcKeys, dstKeys) = (dstKeys, srcKeys);
          (srcRows, dstRows) = (dstRows, srcRows);
        }
      }

      var outIdx = 0;
      List<int>? tieRuns = null;
      var overflowed = false;
      if (!descending && nulls is not null)
      {
        nulls.AsSpan(0, nullCount).CopyTo(rows[outIdx..]);
        if (nullCount >= 2) RecordTieRun(ref tieRuns, ref overflowed, outIdx, nullCount);
        outIdx += nullCount;
      }
      var numStart = outIdx;
      srcRows.AsSpan(0, nonNullCount).CopyTo(rows[outIdx..]);
      var runStart = 0;
      var prevKey = srcKeys[0];
      for (var i = 1; i < nonNullCount; i += 1)
      {
        if (srcKeys[i] == prevKey) continue;
        if (i - runStart >= 2) RecordTieRun(ref tieRuns, ref overflowed, numStart + runStart, i - runStart);
        runStart = i;
        prevKey = srcKeys[i];
      }
      if (nonNullCount - runStart >= 2)
      {
        RecordTieRun(ref tieRuns, ref overflowed, numStart + runStart, nonNullCount - runStart);
      }
      outIdx += nonNullCount;
      if (descending && nulls is not null)
      {
        nulls.AsSpan(0, nullCount).CopyTo(rows[outIdx..]);
        if (nullCount >= 2) RecordTieRun(ref tieRuns, ref overflowed, outIdx, nullCount);
      }
      return overflowed
        ? new FsusTableSortSummary(hasTies: true, tieRuns: null)
        : tieRuns is null
          ? default
          : new FsusTableSortSummary(hasTies: true, tieRuns: tieRuns.ToArray());
    }
    finally
    {
      ArrayPool<uint>.Shared.Return(srcKeys);
      ArrayPool<FsusDataTableRow>.Shared.Return(srcRows, clearArray: true);
      if (dstKeys is not null) ArrayPool<uint>.Shared.Return(dstKeys);
      if (dstRows is not null) ArrayPool<FsusDataTableRow>.Shared.Return(dstRows, clearArray: true);
      if (nulls is not null) ArrayPool<FsusDataTableRow>.Shared.Return(nulls, clearArray: true);
    }
  }

  private static FsusTableSortSummary SortDoubleRowsStable(
    Span<FsusDataTableRow> rows,
    object?[] keys,
    int count,
    bool descending)
  {
    var nullCount = 0;
    var nanCount = 0;
    for (var i = 0; i < count; i += 1)
    {
      if (keys[i] is null) nullCount += 1;
      else if (double.IsNaN((double)keys[i]!)) nanCount += 1;
    }

    var numCount = count - nullCount - nanCount;
    var srcKeys = numCount > 0 ? ArrayPool<ulong>.Shared.Rent(numCount) : null;
    var srcRows = numCount > 0 ? ArrayPool<FsusDataTableRow>.Shared.Rent(numCount) : null;
    ulong[]? dstKeys = null;
    FsusDataTableRow[]? dstRows = null;
    var nulls = nullCount > 0 ? ArrayPool<FsusDataTableRow>.Shared.Rent(nullCount) : null;
    var nans = nanCount > 0 ? ArrayPool<FsusDataTableRow>.Shared.Rent(nanCount) : null;
    try
    {
      Span<int> hist = stackalloc int[8 * 256];
      var computeHist = numCount >= 128;
      var ni = 0;
      var nani = 0;
      var wi = 0;
      for (var i = 0; i < count; i += 1)
      {
        if (keys[i] is double d)
        {
          if (double.IsNaN(d))
          {
            nans![nani++] = rows[i];
          }
          else
          {
            var normalized = d == 0d ? 0d : d;
            var bits = BitConverter.DoubleToUInt64Bits(normalized);
            var k = (bits & 0x8000_0000_0000_0000UL) != 0
              ? ~bits
              : (bits ^ 0x8000_0000_0000_0000UL);
            if (descending)
            {
              k = ~k;
            }
            srcKeys![wi] = k;
            srcRows![wi] = rows[i];
            if (computeHist)
            {
              hist[(int)(k & 0xFFUL)] += 1;
              hist[256 + (int)((k >> 8) & 0xFFUL)] += 1;
              hist[512 + (int)((k >> 16) & 0xFFUL)] += 1;
              hist[768 + (int)((k >> 24) & 0xFFUL)] += 1;
              hist[1024 + (int)((k >> 32) & 0xFFUL)] += 1;
              hist[1280 + (int)((k >> 40) & 0xFFUL)] += 1;
              hist[1536 + (int)((k >> 48) & 0xFFUL)] += 1;
              hist[1792 + (int)((k >> 56) & 0xFFUL)] += 1;
            }
            wi += 1;
          }
        }
        else
        {
          nulls![ni++] = rows[i];
        }
      }

      if (numCount > 1)
      {
        if (computeHist)
        {
          dstKeys = ArrayPool<ulong>.Shared.Rent(numCount);
          dstRows = ArrayPool<FsusDataTableRow>.Shared.Rent(numCount);
          for (var pass = 0; pass < 8; pass += 1)
          {
            var counts = hist.Slice(pass * 256, 256);
            var sum = 0;
            var skip = false;
            for (var b = 0; b < 256; b += 1)
            {
              var c = counts[b];
              if (c == numCount)
              {
                skip = true;
                break;
              }
              counts[b] = sum;
              sum += c;
            }
            if (skip) continue;
            var shift = pass * 8;
            for (var i = 0; i < numCount; i += 1)
            {
              var k = srcKeys![i];
              var pos = counts[(int)((k >> shift) & 0xFFUL)]++;
              dstKeys[pos] = k;
              dstRows[pos] = srcRows![i];
            }
            (srcKeys, dstKeys) = (dstKeys, srcKeys);
            (srcRows, dstRows) = (dstRows, srcRows);
          }
        }
        else
        {
          for (var i = 1; i < numCount; i += 1)
          {
            var k = srcKeys![i];
            var r = srcRows![i];
            var j = i - 1;
            while (j >= 0 && srcKeys[j] > k)
            {
              srcKeys[j + 1] = srcKeys[j];
              srcRows[j + 1] = srcRows[j];
              j -= 1;
            }
            srcKeys[j + 1] = k;
            srcRows[j + 1] = r;
          }
        }
      }

      var outIdx = 0;
      List<int>? tieRuns = null;
      var overflowed = false;
      var numStart = 0;
      if (!descending)
      {
        if (nulls is not null)
        {
          nulls.AsSpan(0, nullCount).CopyTo(rows[outIdx..]);
          if (nullCount >= 2) RecordTieRun(ref tieRuns, ref overflowed, outIdx, nullCount);
          outIdx += nullCount;
        }
        if (nans is not null)
        {
          nans.AsSpan(0, nanCount).CopyTo(rows[outIdx..]);
          if (nanCount >= 2) RecordTieRun(ref tieRuns, ref overflowed, outIdx, nanCount);
          outIdx += nanCount;
        }
        numStart = outIdx;
        if (numCount > 0)
        {
          srcRows.AsSpan(0, numCount).CopyTo(rows[outIdx..]);
        }
      }
      else
      {
        numStart = outIdx;
        if (numCount > 0)
        {
          srcRows.AsSpan(0, numCount).CopyTo(rows[outIdx..]);
          outIdx += numCount;
        }
        if (nans is not null)
        {
          nans.AsSpan(0, nanCount).CopyTo(rows[outIdx..]);
          if (nanCount >= 2) RecordTieRun(ref tieRuns, ref overflowed, outIdx, nanCount);
          outIdx += nanCount;
        }
        if (nulls is not null)
        {
          nulls.AsSpan(0, nullCount).CopyTo(rows[outIdx..]);
          if (nullCount >= 2) RecordTieRun(ref tieRuns, ref overflowed, outIdx, nullCount);
        }
      }
      if (numCount >= 2)
      {
        var runStart = 0;
        var prevKey = srcKeys![0];
        for (var i = 1; i < numCount; i += 1)
        {
          if (srcKeys[i] == prevKey) continue;
          if (i - runStart >= 2) RecordTieRun(ref tieRuns, ref overflowed, numStart + runStart, i - runStart);
          runStart = i;
          prevKey = srcKeys[i];
        }
        if (numCount - runStart >= 2)
        {
          RecordTieRun(ref tieRuns, ref overflowed, numStart + runStart, numCount - runStart);
        }
      }
      return overflowed
        ? new FsusTableSortSummary(hasTies: true, tieRuns: null)
        : tieRuns is null
          ? default
          : new FsusTableSortSummary(hasTies: true, tieRuns: tieRuns.ToArray());
    }
    finally
    {
      if (srcKeys is not null) ArrayPool<ulong>.Shared.Return(srcKeys);
      if (srcRows is not null) ArrayPool<FsusDataTableRow>.Shared.Return(srcRows, clearArray: true);
      if (dstKeys is not null) ArrayPool<ulong>.Shared.Return(dstKeys);
      if (dstRows is not null) ArrayPool<FsusDataTableRow>.Shared.Return(dstRows, clearArray: true);
      if (nulls is not null) ArrayPool<FsusDataTableRow>.Shared.Return(nulls, clearArray: true);
      if (nans is not null) ArrayPool<FsusDataTableRow>.Shared.Return(nans, clearArray: true);
    }
  }

  private static bool IsStringArrayAlreadySorted(
    object?[] keys,
    int count,
    CompareInfo compareInfo,
    bool descending)
  {
    // Quick check at front so unsorted/random data exits in 1-2 comparisons (~40ns).
    var probeEnd = Math.Min(count, 8);
    for (var i = 1; i < probeEnd; i += 1)
    {
      var cmp = CompareNullableStrings((string?)keys[i - 1], (string?)keys[i], compareInfo);
      if (descending ? cmp < 0 : cmp > 0)
      {
        return false;
      }
    }

    if (count < ParallelThreshold || Environment.ProcessorCount <= 1)
    {
      for (var i = probeEnd; i < count; i += 1)
      {
        var cmp = CompareNullableStrings((string?)keys[i - 1], (string?)keys[i], compareInfo);
        if (descending ? cmp < 0 : cmp > 0)
        {
          return false;
        }
      }
      return true;
    }

    var sorted = 1;
    var partitions = ChoosePartitionCount(count);
    var chunkSize = (count + partitions - 1) / partitions;
    Parallel.For(0, partitions, (p, state) =>
    {
      var start = Math.Max(1, p * chunkSize);
      var end = Math.Min(count, (p + 1) * chunkSize);
      for (var i = start; i < end; i += 1)
      {
        if (Volatile.Read(ref sorted) == 0)
        {
          state.Stop();
          return;
        }
        var cmp = CompareNullableStrings((string?)keys[i - 1], (string?)keys[i], compareInfo);
        if (descending ? cmp < 0 : cmp > 0)
        {
          Volatile.Write(ref sorted, 0);
          state.Stop();
          return;
        }
      }
    });
    return sorted != 0;
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static int CompareNullableStrings(string? a, string? b, CompareInfo compareInfo)
  {
    if (ReferenceEquals(a, b)) return 0;
    if (a is null) return -1;
    if (b is null) return 1;
    return compareInfo.Compare(a, b, CompareOptions.None);
  }

  private static FsusTableSortSummary SortStringRowsStable(
    List<FsusDataTableRow> rowList,
    object?[] keys,
    int count,
    bool descending)
  {
    var compareInfo = CultureInfo.CurrentCulture.CompareInfo;
    if (IsStringArrayAlreadySorted(keys, count, compareInfo, descending))
    {
      return new FsusTableSortSummary(hasTies: true, tieRuns: null);
    }

    if (count < SortKeyThreshold)
    {
      var pairs = ArrayPool<(string? Key, int Index, FsusDataTableRow Row)>.Shared.Rent(count);
      try
      {
        var rows = CollectionsMarshal.AsSpan(rowList);
        for (var i = 0; i < count; i += 1)
        {
          pairs[i] = ((string?)keys[i], i, rows[i]);
        }
        pairs.AsSpan(0, count).Sort(new StringPairComparer(compareInfo, descending));
        for (var i = 0; i < count; i += 1)
        {
          rows[i] = pairs[i].Row;
        }
      }
      finally
      {
        ArrayPool<(string? Key, int Index, FsusDataTableRow Row)>.Shared.Return(pairs, clearArray: true);
      }
      return new FsusTableSortSummary(hasTies: true, tieRuns: null);
    }

    // Parallel single-call ICU/NLS sort-key slab sorting: O(N) collation calls total
    // (1 call per ASCII string without GetSortKeyLength double-calling), followed by
    // cache-local SIMD byte comparison & multi-core merge across power-of-2 partitions.
    // Cap GetSortKey partitions at 4 to avoid ICU shared collator contention on high core counts.
    var partitions = count >= ParallelThreshold && Environment.ProcessorCount > 1
      ? Math.Min(4, ChoosePartitionCount(count))
      : 1;
    var ranges = BuildRanges(count, partitions);
    var entries = ArrayPool<SortKeyEntry>.Shared.Rent(count);
    var slabs = new byte[]?[partitions];
    try
    {
      var comparer = new SortKeyEntryComparer(slabs, descending);

      void BuildAndSortPartition(int partitionIndex)
      {
        var (start, length) = ranges[partitionIndex];
        var end = start + length;
        var slab = ArrayPool<byte>.Shared.Rent(Math.Max(4096, length * 32));
        var slabPos = 0;
        try
        {
          for (var i = start; i < end; i += 1)
          {
            var str = (string?)keys[i];
            if (str is null)
            {
              entries[i] = new SortKeyEntry(0, partitionIndex, 0, -1, i, rowList[i]);
              continue;
            }

            var span = str.AsSpan();
            int written;
            if (Ascii.IsValid(span))
            {
              var reserve = span.Length * 6 + 64;
              if (slabPos + reserve > slab.Length)
              {
                var nextSize = Math.Max(slab.Length * 2, slabPos + reserve + 4096);
                var grown = ArrayPool<byte>.Shared.Rent(nextSize);
                Buffer.BlockCopy(slab, 0, grown, 0, slabPos);
                ArrayPool<byte>.Shared.Return(slab);
                slab = grown;
              }
              try
              {
                written = compareInfo.GetSortKey(span, slab.AsSpan(slabPos), CompareOptions.None);
              }
              catch (ArgumentException)
              {
                var exactLen = compareInfo.GetSortKeyLength(span, CompareOptions.None);
                if (slabPos + exactLen > slab.Length)
                {
                  var nextSize = Math.Max(slab.Length * 2, slabPos + exactLen + 4096);
                  var grown = ArrayPool<byte>.Shared.Rent(nextSize);
                  Buffer.BlockCopy(slab, 0, grown, 0, slabPos);
                  ArrayPool<byte>.Shared.Return(slab);
                  slab = grown;
                }
                written = compareInfo.GetSortKey(span, slab.AsSpan(slabPos, exactLen), CompareOptions.None);
              }
            }
            else
            {
              var exactLen = compareInfo.GetSortKeyLength(span, CompareOptions.None);
              if (slabPos + exactLen > slab.Length)
              {
                var nextSize = Math.Max(slab.Length * 2, slabPos + exactLen + 4096);
                var grown = ArrayPool<byte>.Shared.Rent(nextSize);
                Buffer.BlockCopy(slab, 0, grown, 0, slabPos);
                ArrayPool<byte>.Shared.Return(slab);
                slab = grown;
              }
              written = compareInfo.GetSortKey(span, slab.AsSpan(slabPos, exactLen), CompareOptions.None);
            }

            var prefix = ReadBigEndianPrefix(slab.AsSpan(slabPos, written));
            entries[i] = new SortKeyEntry(prefix, partitionIndex, slabPos, written, i, rowList[i]);
            slabPos += written;
          }
        }
        finally
        {
          slabs[partitionIndex] = slab;
        }

        entries.AsSpan(start, length).Sort(comparer);
      }

      if (partitions == 1)
      {
        BuildAndSortPartition(0);
      }
      else
      {
        Parallel.For(0, partitions, BuildAndSortPartition);
        MergeSortedPartitions(entries, count, ranges, comparer);
      }

      var targetSpan = CollectionsMarshal.AsSpan(rowList);
      List<int>? tieRuns = null;
      var overflowed = false;
      var runStart = 0;
      targetSpan[0] = entries[0].Row;
      var prevEntry = entries[0];
      for (var i = 1; i < count; i += 1)
      {
        var currEntry = entries[i];
        targetSpan[i] = currEntry.Row;
        if (SortKeyEntriesEqual(prevEntry, currEntry, slabs))
        {
          continue;
        }
        if (i - runStart >= 2)
        {
          RecordTieRun(ref tieRuns, ref overflowed, runStart, i - runStart);
        }
        runStart = i;
        prevEntry = currEntry;
      }
      if (count - runStart >= 2)
      {
        RecordTieRun(ref tieRuns, ref overflowed, runStart, count - runStart);
      }
      return overflowed
        ? new FsusTableSortSummary(hasTies: true, tieRuns: null)
        : tieRuns is null
          ? default
          : new FsusTableSortSummary(hasTies: true, tieRuns: tieRuns.ToArray());
    }
    finally
    {
      for (var p = 0; p < slabs.Length; p += 1)
      {
        if (slabs[p] is not null)
        {
          ArrayPool<byte>.Shared.Return(slabs[p]!);
        }
      }
      ArrayPool<SortKeyEntry>.Shared.Return(entries, clearArray: true);
    }
  }

  private static void SortGeneralRowsStable(
    List<FsusDataTableRow> rowList,
    object?[] keys,
    int count,
    bool descending)
  {
    var compareInfo = CultureInfo.CurrentCulture.CompareInfo;
    var comparer = new ObjectPairComparer(compareInfo, descending);
    var pairs = ArrayPool<(object? Key, int Index, FsusDataTableRow Row)>.Shared.Rent(count);
    try
    {
      if (count < ParallelThreshold || Environment.ProcessorCount <= 1)
      {
        var rows = CollectionsMarshal.AsSpan(rowList);
        for (var i = 0; i < count; i += 1)
        {
          pairs[i] = (keys[i], i, rows[i]);
        }
        SortSliceIfNeeded(pairs, 0, count, comparer);
        for (var i = 0; i < count; i += 1)
        {
          rows[i] = pairs[i].Row;
        }
        return;
      }

      var partitions = ChoosePartitionCount(count);
      var ranges = BuildRanges(count, partitions);

      Parallel.For(0, partitions, p =>
      {
        var (start, length) = ranges[p];
        var end = start + length;
        for (var i = start; i < end; i += 1)
        {
          pairs[i] = (keys[i], i, rowList[i]);
        }
        SortSliceIfNeeded(pairs, start, length, comparer);
      });

      MergeSortedPartitions(pairs, count, ranges, comparer);

      var targetSpan = CollectionsMarshal.AsSpan(rowList);
      for (var i = 0; i < count; i += 1)
      {
        targetSpan[i] = pairs[i].Row;
      }
    }
    finally
    {
      ArrayPool<(object? Key, int Index, FsusDataTableRow Row)>.Shared.Return(pairs, clearArray: true);
    }
  }

  private static (int Start, int Length)[] BuildRanges(int count, int partitions)
  {
    var ranges = new (int Start, int Length)[partitions];
    var baseChunk = count / partitions;
    var remainder = count % partitions;
    var cursor = 0;
    for (var p = 0; p < partitions; p += 1)
    {
      var len = baseChunk + (p < remainder ? 1 : 0);
      ranges[p] = (cursor, len);
      cursor += len;
    }
    return ranges;
  }

  private static void SortSliceIfNeeded<T, TComparer>(T[] items, int start, int length, TComparer comparer)
    where TComparer : IComparer<T>
  {
    var end = start + length;
    var alreadySorted = true;
    for (var i = start + 1; i < end; i += 1)
    {
      if (comparer.Compare(items[i - 1], items[i]) > 0)
      {
        alreadySorted = false;
        break;
      }
    }
    if (!alreadySorted)
    {
      items.AsSpan(start, length).Sort(comparer);
    }
  }

  private static void MergeSortedPartitions<T, TComparer>(
    T[] items,
    int count,
    (int Start, int Length)[] initialRanges,
    TComparer comparer)
    where TComparer : IComparer<T>
  {
    var scratch = ArrayPool<T>.Shared.Rent(count);
    try
    {
      var src = items;
      var dst = scratch;
      var activeCount = initialRanges.Length;
      var currentRanges = initialRanges;
      var nextRanges = new (int Start, int Length)[(activeCount + 1) / 2];
      var cores = Math.Max(2, Environment.ProcessorCount);

      while (activeCount > 1)
      {
        var pairCount = activeCount / 2;
        var hasOddTail = (activeCount & 1) != 0;

        if (pairCount == 1)
        {
          var left = currentRanges[0];
          var right = currentRanges[1];
          ParallelMergeTwoRuns(src, dst, left.Start, left.Length, right.Start, right.Length, left.Start, comparer, cores);
          nextRanges[0] = (left.Start, left.Length + right.Length);
        }
        else if (pairCount * 2 <= cores)
        {
          var tasksPerPair = Math.Max(2, cores / pairCount);
          Parallel.For(0, pairCount, pairIdx =>
          {
            var left = currentRanges[pairIdx * 2];
            var right = currentRanges[pairIdx * 2 + 1];
            ParallelMergeTwoRuns(src, dst, left.Start, left.Length, right.Start, right.Length, left.Start, comparer, tasksPerPair);
            nextRanges[pairIdx] = (left.Start, left.Length + right.Length);
          });
        }
        else
        {
          Parallel.For(0, pairCount, pairIdx =>
          {
            var left = currentRanges[pairIdx * 2];
            var right = currentRanges[pairIdx * 2 + 1];
            MergeTwoRunsSequential(src, dst, left.Start, left.Length, right.Start, right.Length, left.Start, comparer);
            nextRanges[pairIdx] = (left.Start, left.Length + right.Length);
          });
        }

        if (hasOddTail)
        {
          var tail = currentRanges[activeCount - 1];
          Array.Copy(src, tail.Start, dst, tail.Start, tail.Length);
          nextRanges[pairCount] = tail;
          activeCount = pairCount + 1;
        }
        else
        {
          activeCount = pairCount;
        }

        (src, dst) = (dst, src);
        (currentRanges, nextRanges) = (nextRanges, currentRanges);
      }

      if (!ReferenceEquals(src, items))
      {
        Array.Copy(src, 0, items, 0, count);
      }
    }
    finally
    {
      ArrayPool<T>.Shared.Return(scratch, clearArray: RuntimeHelpers.IsReferenceOrContainsReferences<T>());
    }
  }

  private static void ParallelMergeTwoRuns<T, TComparer>(
    T[] src,
    T[] dst,
    int leftStart,
    int leftLen,
    int rightStart,
    int rightLen,
    int dstStart,
    TComparer comparer,
    int maxTasks)
    where TComparer : IComparer<T>
  {
    var total = leftLen + rightLen;
    if (leftLen == 0)
    {
      if (rightLen > 0) Array.Copy(src, rightStart, dst, dstStart, rightLen);
      return;
    }
    if (rightLen == 0)
    {
      Array.Copy(src, leftStart, dst, dstStart, leftLen);
      return;
    }
    if (comparer.Compare(src[leftStart + leftLen - 1], src[rightStart]) <= 0)
    {
      Array.Copy(src, leftStart, dst, dstStart, leftLen);
      Array.Copy(src, rightStart, dst, dstStart + leftLen, rightLen);
      return;
    }
    if (total < ParallelMergeThreshold || maxTasks <= 1)
    {
      MergeTwoRunsSequential(src, dst, leftStart, leftLen, rightStart, rightLen, dstStart, comparer);
      return;
    }

    var splitCount = Math.Clamp(maxTasks, 2, 12);
    var leftPrimary = leftLen >= rightLen;
    var leftCuts = new int[splitCount + 1];
    var rightCuts = new int[splitCount + 1];
    leftCuts[0] = 0;
    rightCuts[0] = 0;
    leftCuts[splitCount] = leftLen;
    rightCuts[splitCount] = rightLen;

    for (var s = 1; s < splitCount; s += 1)
    {
      if (leftPrimary)
      {
        var lCut = (int)((long)leftLen * s / splitCount);
        leftCuts[s] = lCut;
        rightCuts[s] = LowerBound(src, rightStart, rightLen, src[leftStart + lCut], comparer);
      }
      else
      {
        var rCut = (int)((long)rightLen * s / splitCount);
        rightCuts[s] = rCut;
        leftCuts[s] = UpperBound(src, leftStart, leftLen, src[rightStart + rCut], comparer);
      }
    }

    Parallel.For(0, splitCount, s =>
    {
      var lStart = leftStart + leftCuts[s];
      var lLen = leftCuts[s + 1] - leftCuts[s];
      var rStart = rightStart + rightCuts[s];
      var rLen = rightCuts[s + 1] - rightCuts[s];
      var outStart = dstStart + leftCuts[s] + rightCuts[s];
      MergeTwoRunsSequential(src, dst, lStart, lLen, rStart, rLen, outStart, comparer);
    });
  }

  private static int LowerBound<T, TComparer>(T[] array, int start, int length, T pivot, TComparer comparer)
    where TComparer : IComparer<T>
  {
    var lo = 0;
    var hi = length;
    while (lo < hi)
    {
      var mid = lo + ((hi - lo) >> 1);
      if (comparer.Compare(array[start + mid], pivot) < 0)
      {
        lo = mid + 1;
      }
      else
      {
        hi = mid;
      }
    }
    return lo;
  }

  private static int UpperBound<T, TComparer>(T[] array, int start, int length, T pivot, TComparer comparer)
    where TComparer : IComparer<T>
  {
    var lo = 0;
    var hi = length;
    while (lo < hi)
    {
      var mid = lo + ((hi - lo) >> 1);
      if (comparer.Compare(array[start + mid], pivot) <= 0)
      {
        lo = mid + 1;
      }
      else
      {
        hi = mid;
      }
    }
    return lo;
  }

  private static void MergeTwoRunsSequential<T, TComparer>(
    T[] src,
    T[] dst,
    int leftStart,
    int leftLen,
    int rightStart,
    int rightLen,
    int dstStart,
    TComparer comparer)
    where TComparer : IComparer<T>
  {
    if (leftLen == 0)
    {
      if (rightLen > 0) Array.Copy(src, rightStart, dst, dstStart, rightLen);
      return;
    }
    if (rightLen == 0)
    {
      Array.Copy(src, leftStart, dst, dstStart, leftLen);
      return;
    }
    if (comparer.Compare(src[leftStart + leftLen - 1], src[rightStart]) <= 0)
    {
      Array.Copy(src, leftStart, dst, dstStart, leftLen);
      Array.Copy(src, rightStart, dst, dstStart + leftLen, rightLen);
      return;
    }

    var i = leftStart;
    var leftEnd = leftStart + leftLen;
    var j = rightStart;
    var rightEnd = rightStart + rightLen;
    var k = dstStart;
    while (i < leftEnd && j < rightEnd)
    {
      if (comparer.Compare(src[i], src[j]) <= 0)
      {
        dst[k++] = src[i++];
      }
      else
      {
        dst[k++] = src[j++];
      }
    }
    if (i < leftEnd)
    {
      Array.Copy(src, i, dst, k, leftEnd - i);
    }
    else if (j < rightEnd)
    {
      Array.Copy(src, j, dst, k, rightEnd - j);
    }
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static ulong ReadBigEndianPrefix(ReadOnlySpan<byte> bytes)
  {
    if (bytes.Length >= 8)
    {
      return BinaryPrimitives.ReadUInt64BigEndian(bytes);
    }
    ulong prefix = 0;
    for (var i = 0; i < bytes.Length; i += 1)
    {
      prefix |= (ulong)bytes[i] << (56 - i * 8);
    }
    return prefix;
  }

  private readonly struct SortKeyEntry(
    ulong prefix,
    int slabIndex,
    int offset,
    int length,
    int originalIndex,
    FsusDataTableRow row)
  {
    public readonly ulong Prefix = prefix;
    public readonly int SlabIndex = slabIndex;
    public readonly int Offset = offset;
    public readonly int Length = length;
    public readonly int OriginalIndex = originalIndex;
    public readonly FsusDataTableRow Row = row;
  }

  private readonly struct SortKeyEntryComparer(byte[]?[] slabs, bool descending) : IComparer<SortKeyEntry>
  {
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public int Compare(SortKeyEntry a, SortKeyEntry b)
    {
      int cmp;
      if (a.Length < 0 || b.Length < 0)
      {
        cmp = a.Length < 0 ? (b.Length < 0 ? 0 : -1) : 1;
      }
      else if (a.Prefix != b.Prefix)
      {
        cmp = a.Prefix < b.Prefix ? -1 : 1;
      }
      else
      {
        var remA = a.Length > 8 ? slabs[a.SlabIndex].AsSpan(a.Offset + 8, a.Length - 8) : ReadOnlySpan<byte>.Empty;
        var remB = b.Length > 8 ? slabs[b.SlabIndex].AsSpan(b.Offset + 8, b.Length - 8) : ReadOnlySpan<byte>.Empty;
        cmp = remA.SequenceCompareTo(remB);
        if (cmp == 0 && a.Length != b.Length)
        {
          cmp = a.Length.CompareTo(b.Length);
        }
      }
      if (cmp != 0)
      {
        return descending ? -cmp : cmp;
      }
      return a.OriginalIndex.CompareTo(b.OriginalIndex);
    }
  }

  private readonly struct StringPairComparer(CompareInfo compareInfo, bool descending)
    : IComparer<(string? Key, int Index, FsusDataTableRow Row)>
  {
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public int Compare(
      (string? Key, int Index, FsusDataTableRow Row) a,
      (string? Key, int Index, FsusDataTableRow Row) b)
    {
      var cmp = CompareNullableStrings(a.Key, b.Key, compareInfo);
      if (cmp != 0)
      {
        return descending ? -cmp : cmp;
      }
      return a.Index.CompareTo(b.Index);
    }
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static bool SortKeyEntriesEqual(SortKeyEntry a, SortKeyEntry b, byte[]?[] slabs)
  {
    if (a.Length != b.Length) return false;
    if (a.Length < 0) return true;
    if (a.Prefix != b.Prefix) return false;
    if (a.Length <= 8) return true;
    return slabs[a.SlabIndex].AsSpan(a.Offset + 8, a.Length - 8)
      .SequenceEqual(slabs[b.SlabIndex].AsSpan(b.Offset + 8, b.Length - 8));
  }

  private readonly struct ObjectPairComparer(CompareInfo compareInfo, bool descending)
    : IComparer<(object? Key, int Index, FsusDataTableRow Row)>
  {
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public int Compare(
      (object? Key, int Index, FsusDataTableRow Row) a,
      (object? Key, int Index, FsusDataTableRow Row) b)
    {
      var cmp = CompareValues(a.Key, b.Key, compareInfo);
      if (cmp != 0)
      {
        return descending ? -cmp : cmp;
      }
      return a.Index.CompareTo(b.Index);
    }
  }

  private static int CompareValues(object? left, object? right, CompareInfo compareInfo)
  {
    if (ReferenceEquals(left, right)) return 0;
    if (left is null) return -1;
    if (right is null) return 1;
    if (left is int li && right is int ri) return li.CompareTo(ri);
    if (left is double ld && right is double rd) return ld.CompareTo(rd);
    if (left is long ll && right is long rl) return ll.CompareTo(rl);
    if (left is string ls && right is string rs) return compareInfo.Compare(ls, rs, CompareOptions.None);
    if (left is IComparable comparable && left.GetType().IsInstanceOfType(right))
    {
      return comparable.CompareTo(right);
    }
    return string.Compare(
      Convert.ToString(left, CultureInfo.InvariantCulture),
      Convert.ToString(right, CultureInfo.InvariantCulture),
      StringComparison.Ordinal);
  }
}
