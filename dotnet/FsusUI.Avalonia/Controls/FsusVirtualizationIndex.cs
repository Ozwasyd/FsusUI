using System.Numerics;
using System.Runtime.CompilerServices;

namespace FsusUI.Avalonia.Controls;

internal sealed class FsusVariableSizeIndex
{
  private double[] tree = [0d];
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
    var required = count + 1;
    if (tree.Length < required)
    {
      tree = new double[required];
    }
    else
    {
      Array.Clear(tree, 0, required);
    }

    foreach (var (index, size) in measurements)
    {
      if (index >= 0 && index < count)
      {
        Add(index, Math.Max(1d, size) - estimatedSize);
      }
    }
  }

  public void Update(int index, double previousSize, double nextSize)
  {
    if (index < 0 || index >= count)
    {
      return;
    }

    Add(index, Math.Max(1d, nextSize) - Math.Max(1d, previousSize));
  }

  public double PrefixSize(int exclusiveIndex)
  {
    var bounded = Math.Clamp(exclusiveIndex, 0, count);
    var deviation = 0d;
    var steps = 0;
    var localTree = tree;
    for (var cursor = bounded; cursor > 0; cursor -= cursor & -cursor)
    {
      deviation += localTree[cursor];
      steps++;
    }

    LastLookupSteps = steps;
    return bounded * estimatedSize + deviation;
  }

  public int FindIndex(double offset)
  {
    if (count == 0)
    {
      LastLookupSteps = 0;
      return 0;
    }

    var target = Math.Max(0d, offset);
    var index = 0;
    var deviation = 0d;
    var bit = 1 << BitOperations.Log2((uint)count);
    var steps = 0;
    var localTree = tree;
    var est = estimatedSize;
    var localCount = count;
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
      steps++;
    }

    LastLookupSteps = steps;
    return Math.Clamp(index, 0, localCount - 1);
  }

  public double TotalSize => count * estimatedSize + totalDeviation;

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private void Add(int index, double delta)
  {
    totalDeviation += delta;
    var localTree = tree;
    var localCount = count;
    for (var cursor = index + 1; cursor <= localCount; cursor += cursor & -cursor)
    {
      localTree[cursor] += delta;
    }
  }
}
