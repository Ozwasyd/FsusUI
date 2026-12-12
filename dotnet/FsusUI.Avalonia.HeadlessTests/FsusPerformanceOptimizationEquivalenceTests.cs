using System.Globalization;
using FsusUI.Avalonia.Controls;
using Xunit;

namespace FsusUI.Avalonia.HeadlessTests;

/// <summary>
/// Equivalence and correctness verification tests for high-performance fast paths
/// (UAX #29 grapheme boundaries, stable table sorting &amp; tie-preserving reversal,
/// and incremental code-editor search matching).
/// </summary>
public class FsusPerformanceOptimizationEquivalenceTests
{
  private static (int Start, int End) ReferenceGraphemeBoundaryAt(string source, int offset)
  {
    if (source.Length == 0)
    {
      return (0, 0);
    }
    if (offset < 0 || offset > source.Length)
    {
      return (offset, offset);
    }
    var target = offset == source.Length ? source.Length - 1 : offset;
    var enumerator = StringInfo.GetTextElementEnumerator(source);
    while (enumerator.MoveNext())
    {
      var start = enumerator.ElementIndex;
      var end = start + enumerator.GetTextElement().Length;
      if (target >= start && target < end)
      {
        return (start, end);
      }
    }
    return (offset, offset);
  }

  private static int ReferenceSnapGraphemeOffset(string value, int offset, string affinity)
  {
    var clamped = Math.Clamp(offset, 0, value.Length);
    var boundaries = StringInfo.ParseCombiningCharacters(value);
    if (clamped == 0 || clamped == value.Length)
    {
      return clamped;
    }
    for (var i = 0; i < boundaries.Length; i += 1)
    {
      if (boundaries[i] == clamped)
      {
        return clamped;
      }
      if (boundaries[i] > clamped)
      {
        var prev = i == 0 ? 0 : boundaries[i - 1];
        var next = boundaries[i];
        return affinity switch
        {
          "start" => prev,
          "end" => next,
          _ => clamped - prev <= next - clamped ? prev : next,
        };
      }
    }
    var lastStart = boundaries.Length == 0 ? 0 : boundaries[^1];
    return affinity switch
    {
      "start" => lastStart,
      "end" => value.Length,
      _ => clamped - lastStart <= value.Length - clamped ? lastStart : value.Length,
    };
  }

  private static void AssertGraphemeEquivalence(string sample)
  {
    for (var offset = 0; offset <= sample.Length; offset += 1)
    {
      var expected = ReferenceGraphemeBoundaryAt(sample, offset);
      var actual = FsusMarkdownInputHelpers.GraphemeBoundaryAt(sample, offset);
      Assert.Equal(expected, actual);

      foreach (var affinity in new[] { "start", "end", "nearest" })
      {
        var expectedSnap = ReferenceSnapGraphemeOffset(sample, offset, affinity);
        var actualSnap = FsusMarkdownInputHelpers.SnapGraphemeOffset(sample, offset, affinity);
        Assert.Equal(expectedSnap, actualSnap);
      }
    }
  }

  [Fact]
  public void GraphemeBoundaryAndSnapMatchStringInfoAcrossAllBmpCharacters()
  {
    // Verify EVERY BMP code point marked safe by IsSafeStandaloneBmpChar against
    // StringInfo across ASCII, CJK, combining mark, Prepend, Hangul Jamo, and ZWJ contexts.
    for (var cp = 0; cp <= 0xFFFF; cp += 1)
    {
      var c = (char)cp;
      if (!FsusMarkdownInputHelpers.IsSafeStandaloneBmpChar(c))
      {
        continue;
      }

      var s = c.ToString();
      AssertGraphemeEquivalence($"a{s}b");
      AssertGraphemeEquivalence($"中{s}文");
      AssertGraphemeEquivalence($"{s}\u0301");
      AssertGraphemeEquivalence($"\u0600{s}");
      AssertGraphemeEquivalence($"\u1100{s}");
      AssertGraphemeEquivalence($"{s}\u1161");
      AssertGraphemeEquivalence($"{s}\u11A8");
      AssertGraphemeEquivalence($"\u00A9\u200D{s}");
      AssertGraphemeEquivalence($"{s}\u200D\u00A9");
    }
  }

  [Fact]
  public void GraphemeBoundaryAndSnapMatchStringInfoAcrossComplexClusters()
  {
    var samples = new[]
    {
      string.Empty,
      "a",
      "中",
      "中文测试English123",
      "a\r\nb\r\nc\rd\ne",
      "\r\n",
      "e\u0301a\u0300\u0323",
      "中\u0301文\u0302",
      "か\u3099き\u309A",
      "\uFF76\uFF9E\uFF77\uFF9F",
      "👨‍👩‍👧‍👦a👩‍💻b",
      "👍🏽👋🏿",
      "🇺🇸🇨🇳🇯🇵",
      "❤️漢\uFE00",
      "क\u094Dष",
      "\u1100\u1161\u11A8가\u11A8",
      "\u0600a\u0600中",
      "\uD800a",
      "a\uDC00",
    };

    foreach (var sample in samples)
    {
      AssertGraphemeEquivalence(sample);
    }
  }

  [Fact]
  public void GraphemeBoundaryAndSnapMatchStringInfoInLongUninterruptedRuns()
  {
    // Lookups can start inside a surrogate pair, a flag run, or a cluster
    // whose significant preceding character is many code units away.
    foreach (var unit in new[]
    {
      "👩🏿‍💻", "👨‍👩‍👧‍👦", "🇫🇷🇮", "🇮", "😃‍", "⚡️", "e\u0301", "\u0308",
      "क्‍ष", "क्", "가\u11A8", "\u1100", "\u0600", "คำ", "ກຳ",
      "\uD800", "\uDC00", "\uD83C🇫\uDDE6", "👩🏿‍💻\r\n",
    })
    {
      var run = string.Concat(Enumerable.Repeat(unit, 19));
      AssertGraphemeEquivalence(run);
      AssertGraphemeEquivalence("a\u0600🇮" + run + "🇫\u0301b");
    }

    AssertGraphemeEquivalence("👩" + new string('\u0308', 97) + "\u200D👧\uFE0F");
    AssertGraphemeEquivalence("\u0600" + new string('\u1100', 89) + "\u1161\u11A8a");
  }

  [Fact]
  public void GraphemeBoundaryAndSnapRespectFastRangeEdges()
  {
    const string edges = "\r\n\u02FF\u0300\u036F\u0370\u0482\u0483\u33FF\u3400\u9FFF\uA000";
    foreach (var prev in edges)
    {
      foreach (var curr in edges)
      {
        AssertGraphemeEquivalence($"a{prev}{curr}\u0301b");
      }
    }
  }

  [Fact]
  public void GraphemeBoundaryAndSnapStopAtInterruptionsInRegionalIndicators()
  {
    // Exercise both parities and boundaries around 128, 256 and 512 bits.
    // Both surrogate halves matter, including just outside the RI range.
    var run = string.Concat(Enumerable.Repeat("🇦🇿", 18));
    foreach (var count in new[] { 3, 4, 5, 7, 8, 9, 15, 16, 17, 31, 32, 33 })
    {
      var tail = run[..(2 * count)];
      foreach (var separator in new[]
      {
        "\uD83C\uDDE5", "\uD83C\uDE00", "\uD83B\uDDE6", "\uD83D\uDDFF",
        "\uD83C", "\uDDFF", "\u0600", "\r\n",
      })
      {
        AssertGraphemeEquivalence("x🇦🇿🇦" + separator + tail + "🇿\u0308z");
      }
    }
  }

  private static List<string> ReferenceStableSortKeys(
    IEnumerable<FsusDataTableRow> source,
    string columnKey,
    FsusSortDirection direction)
  {
    var compareInfo = CultureInfo.CurrentCulture.CompareInfo;
    var descending = direction == FsusSortDirection.Descending;
    var indexed = source.Select((r, idx) => (Row: r, Value: r.GetValue(columnKey), Index: idx)).ToList();
    indexed.Sort((a, b) =>
    {
      var cmp = ReferenceCompareValues(a.Value, b.Value, compareInfo);
      if (cmp != 0)
      {
        return descending ? -cmp : cmp;
      }
      return a.Index.CompareTo(b.Index);
    });
    return indexed.Select(x => x.Row.Key).ToList();
  }

  private static int ReferenceCompareValues(object? left, object? right, CompareInfo compareInfo)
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

  [Fact]
  public void DataTableAndTableV2SortAndDirectionTogglePreserveExactStability()
  {
    var rng = new Random(1337);
    var rows = new List<FsusDataTableRow>(1200);
    for (var i = 0; i < 1200; i += 1)
    {
      object? intVal = (i % 19) == 0 ? null : (i % 17) - 8;
      object? dblVal = (i % 23) switch
      {
        0 => null,
        1 => double.NaN,
        2 => -0.0d,
        3 => 0.0d,
        _ => (double)((i % 29) - 14) / 3.0d,
      };
      object? strVal = (i % 25) switch
      {
        0 => null,
        1 => "café",
        2 => "cafe\u0301",
        3 => "中文-重复",
        _ => $"item-{rng.Next(40):D2}-{i % 5}",
      };
      object? mixedVal = (i % 4) switch
      {
        0 => null,
        1 => i % 10,
        2 => $"m-{i % 10}",
        _ => (double)(i % 10),
      };

      rows.Add(FsusDataTableRow.From($"r{i}", new Dictionary<string, object?>
      {
        ["i"] = intVal,
        ["d"] = dblVal,
        ["s"] = strVal,
        ["m"] = mixedVal,
      }));
    }

    var dt = new FsusDataTable();
    foreach (var col in new[] { "i", "d", "s", "m" })
    {
      dt.Columns.Add(new FsusDataTableColumn(col, col) { Sortable = true });
    }
    foreach (var row in rows)
    {
      dt.Rows.Add(row);
    }

    foreach (var col in new[] { "i", "d", "s", "m" })
    {
      var expectedAsc = ReferenceStableSortKeys(rows, col, FsusSortDirection.Ascending);
      var expectedDesc = ReferenceStableSortKeys(rows, col, FsusSortDirection.Descending);

      Assert.True(dt.SortBy(col, FsusSortDirection.Ascending));
      Assert.Equal(expectedAsc, dt.ViewRows.Select(r => r.Key).ToList());

      // Toggle Ascending -> Descending (exercises ReversePreservingTies fast path)
      Assert.True(dt.SortBy(col, FsusSortDirection.Descending));
      Assert.Equal(expectedDesc, dt.ViewRows.Select(r => r.Key).ToList());

      // Toggle Descending -> Ascending (exercises repeated ReversePreservingTies with updated tie runs)
      Assert.True(dt.SortBy(col, FsusSortDirection.Ascending));
      Assert.Equal(expectedAsc, dt.ViewRows.Select(r => r.Key).ToList());

      // Same direction idempotency
      Assert.True(dt.SortBy(col, FsusSortDirection.Ascending));
      Assert.Equal(expectedAsc, dt.ViewRows.Select(r => r.Key).ToList());

      // Reset to None restores original insertion order
      Assert.True(dt.SortBy(col, FsusSortDirection.None));
      Assert.Equal(rows.Select(r => r.Key).ToList(), dt.ViewRows.Select(r => r.Key).ToList());
    }

    // Mutating Rows invalidates sort cache cleanly
    Assert.True(dt.SortBy("s", FsusSortDirection.Ascending));
    var extra = FsusDataTableRow.From("r-extra", new Dictionary<string, object?> { ["s"] = "aaa-first" });
    dt.Rows.Add(extra);
    var expectedWithExtra = ReferenceStableSortKeys([.. rows, extra], "s", FsusSortDirection.Ascending);
    Assert.True(dt.SortBy("s", FsusSortDirection.Ascending));
    Assert.Equal(expectedWithExtra, dt.ViewRows.Select(r => r.Key).ToList());

    // TableV2 direction toggle stability + parallel (>4096) path verification
    var largeRows = new List<FsusDataTableRow>(5000);
    for (var i = 0; i < 5000; i += 1)
    {
      largeRows.Add(FsusDataTableRow.From($"lr{i}", new Dictionary<string, object?>
      {
        ["s"] = (i % 50) == 0 ? null : $"cat-{rng.Next(200):D3}-{i % 7}",
      }));
    }
    var tv2 = new FsusTableV2();
    tv2.Columns.Add(new FsusDataTableColumn("s", "S") { Sortable = true });
    foreach (var row in largeRows)
    {
      tv2.Data.Add(row);
    }
    var expectedTv2Asc = ReferenceStableSortKeys(largeRows, "s", FsusSortDirection.Ascending);
    var expectedTv2Desc = ReferenceStableSortKeys(largeRows, "s", FsusSortDirection.Descending);
    Assert.True(tv2.SortColumn("s", FsusSortDirection.Ascending));
    Assert.Equal(expectedTv2Asc, tv2.Data.Select(r => r.Key).ToList());
    Assert.True(tv2.SortColumn("s", FsusSortDirection.Descending));
    Assert.Equal(expectedTv2Desc, tv2.Data.Select(r => r.Key).ToList());
    Assert.True(tv2.SortColumn("s", FsusSortDirection.Ascending));
    Assert.Equal(expectedTv2Asc, tv2.Data.Select(r => r.Key).ToList());
  }

  [Fact]
  public void CodeEditorIncrementalFindMatchesFullRescanAcrossEdits()
  {
    var editor = new FsusCodeEditor
    {
      Text = "alpha aaaaa beta\nAA gamma aa\nalpha aa",
    };

    void AssertMatchesExact(string query)
    {
      var actual = editor.Matches.ToArray();
      var reference = new FsusCodeEditor { Text = editor.Text };
      reference.Find(query);
      var expected = reference.Matches.ToArray();
      Assert.Equal(expected, actual);
    }

    editor.Find("aa");
    AssertMatchesExact("aa");

    // Insert inside overlapping match run
    editor.SelectOffsets(7, 7);
    editor.PasteText("a");
    AssertMatchesExact("aa");

    // Delete across match boundary
    editor.SelectOffsets(6, 10);
    editor.PasteText(string.Empty);
    AssertMatchesExact("aa");

    // Replace spanning newline introducing new matches
    editor.SelectOffsets(10, 18);
    editor.PasteText("aA\naaa");
    AssertMatchesExact("aa");

    // ReplaceCurrent + Undo + Redo with active findQuery
    var next = editor.FindNext("aa");
    Assert.NotNull(next);
    Assert.True(editor.ReplaceCurrent("ZZ"));
    AssertMatchesExact("aa");
    Assert.True(editor.Undo());
    AssertMatchesExact("aa");
    Assert.True(editor.Redo());
    AssertMatchesExact("aa");

    // Replace removing all remaining matches
    editor.SelectOffsets(0, editor.Text.Length);
    editor.PasteText("no hits here");
    AssertMatchesExact("aa");

    // Insert match at very end
    editor.SelectOffsets(editor.Text.Length, editor.Text.Length);
    editor.PasteText("AA");
    AssertMatchesExact("aa");
  }
}
