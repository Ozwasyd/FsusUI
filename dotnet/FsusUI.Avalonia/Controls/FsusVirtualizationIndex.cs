using System.Numerics;
using System.Runtime.CompilerServices;

namespace FsusUI.Avalonia.Controls;

internal sealed class FsusVariableSizeIndex
{
  private double[]? tree;
  private int count;
  private double estimatedSize = 1d;
  private double totalDeviation;

  public int Count => count;
  public int LastLookupSteps { get; private set; }

  public void Ensure(int itemCount, double estimate, IReadOnlyDictionary<int, double> measurements)
  {
    itemCount = Math.Max(0, itemCount);
    estimate = Math.Max(1d, estimate);
    if (itemCount == count && Math.Abs(estimate - estimatedSize) < 0.001d)
    {
      return;
    }

    count = itemCount;
    estimatedSize = estimate;
    totalDeviation = 0d;
    // Estimated rows have zero deviation, so they need no backing tree.
    var previousTree = tree;
    tree = null;

    foreach (var (index, size) in measurements)
    {
      if (index >= 0 && index < count)
      {
        var delta = Math.Max(1d, size) - estimatedSize;
        if (delta == 0d)
        {
          continue;
        }
        if (tree is null && previousTree is not null && previousTree.Length > count)
        {
          Array.Clear(previousTree, 0, count + 1);
          tree = previousTree;
        }
        Add(index, delta);
      }
    }
  }

  public void Update(int index, double previousSize, double nextSize)
  {
    if (index < 0 || index >= count)
    {
      return;
    }

    var delta = Math.Max(1d, nextSize) - Math.Max(1d, previousSize);
    if (delta != 0d)
    {
      Add(index, delta);
    }
  }

  public double PrefixSize(int exclusiveIndex)
  {
    var bounded = Math.Clamp(exclusiveIndex, 0, count);
    LastLookupSteps = BitOperations.PopCount((uint)bounded);
    var localTree = tree;
    if (localTree is null)
    {
      return bounded * estimatedSize;
    }

    var deviation = 0d;
    for (var cursor = bounded; cursor > 0; cursor &= cursor - 1)
    {
      deviation += localTree[cursor];
    }

    return bounded * estimatedSize + deviation;
  }

  public int FindIndex(double offset)
  {
    var localCount = count;
    if (localCount == 0)
    {
      LastLookupSteps = 0;
      return 0;
    }

    var target = Math.Max(0d, offset);
    var depth = BitOperations.Log2((uint)localCount);
    LastLookupSteps = depth + 1;
    var localTree = tree;
    if (localTree is null)
    {
      return FindEstimatedIndex(target);
    }

    var index = 0;
    var deviation = 0d;
    var bit = 1 << depth;
    var est = estimatedSize;
    while (bit != 0)
    {
      var candidate = index + bit;
      if (candidate <= localCount)
      {
        var candidateDeviation = deviation + localTree[candidate];
        var candidateSize = candidate * est + candidateDeviation;
        if (candidateSize <= target)
        {
          index = candidate;
          deviation = candidateDeviation;
        }
      }

      bit >>= 1;
    }

    return Math.Min(index, localCount - 1);
  }

  private int FindEstimatedIndex(double target)
  {
    if (!(target >= estimatedSize))
    {
      return 0;
    }
    if (target >= count * estimatedSize)
    {
      return count - 1;
    }

    var index = (int)(target / estimatedSize);
    // Division can round across a row boundary. Compare with the same rounded
    // prefix products as the measured lookup to resolve the adjacent row.
    if (index * estimatedSize > target)
    {
      return index - 1;
    }
    return (index + 1) * estimatedSize <= target ? index + 1 : index;
  }

  public double TotalSize => count * estimatedSize + totalDeviation;

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private void Add(int index, double delta)
  {
    totalDeviation += delta;
    var localTree = tree ??= new double[count + 1];
    var localCount = count;
    for (var cursor = index + 1; cursor <= localCount; cursor += cursor & -cursor)
    {
      localTree[cursor] += delta;
    }
  }
}
