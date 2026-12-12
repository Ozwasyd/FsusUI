using System.Runtime.CompilerServices;
using System.Text.Json.Nodes;
using FsusUI.Avalonia.Controls;

namespace FsusUI.Avalonia.Tests.Controls;

/// <summary>
/// Cross-platform equivalence gate for issue #341: the native pair-input
/// resolver must reproduce every frozen <c>pairInput</c> vector in
/// <c>spec/avalonia/markdown-editor-input-vectors.json</c> exactly at the JSON
/// level, including the Web transaction shape (camelCase, "history" and
/// "origin", null transaction, omitted rejected reason).
/// </summary>
public class FsusMarkdownEditorPairInputVectorTests
{
  public static TheoryData<string> FrozenPairVectorIds()
  {
    var data = new TheoryData<string>();
    foreach (var vector in LoadVectors().OfType<JsonObject>())
    {
      data.Add((string)vector["id"]!);
    }
    return data;
  }

  [Theory]
  [MemberData(nameof(FrozenPairVectorIds))]
  public void AvaloniaProducesTheFrozenWebPairInputVector(string id)
  {
    var vector = LoadVectors().OfType<JsonObject>().Single(candidate => (string)candidate["id"]! == id);
    var selection = vector["selection"]!.AsObject();
    var plan = FsusMarkdownEditorPairInput.Resolve(new FsusMarkdownPairInputContext(
      (string)vector["source"]!,
      new FsusMarkdownEditorSelection(
        (int)selection["start"]!,
        (int)selection["end"]!,
        (string)selection["direction"]!),
      Inserted: (string?)vector["inserted"],
      Key: (string?)vector["key"],
      Composing: vector["composing"]?.GetValue<bool>() ?? false,
      Readonly: vector["readonly"]?.GetValue<bool>() ?? false,
      Mode: (string?)vector["mode"]));

    var actual = ToJson(plan);
    var expected = vector["expected"];
    Assert.True(
      JsonNode.DeepEquals(actual, expected),
      $"vector {id}: expected {expected?.ToJsonString()} but got {actual.ToJsonString()}");
  }

  [Fact]
  public void TheFrozenPairInputVectorSetIsFullyCovered()
  {
    var ids = LoadVectors().OfType<JsonObject>().Select(vector => (string)vector["id"]!).ToArray();
    Assert.Equal(20, ids.Length);
    Assert.Equal(ids.Length, ids.Distinct(StringComparer.Ordinal).Count());
  }

  [Fact]
  public void AdjacentLinksAndImagesKeepInclusiveDestinationsInBothCaretDirections()
  {
    const string block = "[a](b)![c](d)";
    var source = string.Concat(Enumerable.Repeat(block, 128));
    foreach (var index in new[] { 0, 18, 65, 127, 123, 0 })
    {
      var start = index * block.Length;
      foreach (var offset in new[] { 1, 3, 8, 10 })
      {
        var plan = PairAt(source, start + offset);
        Assert.Equal("insert-pair", plan.Action);
        Assert.Equal("()", Assert.Single(plan.Transaction!.Changes).Insert);
      }
      foreach (var offset in new[] { 4, 5, 6, 11, 12, 13 })
      {
        Assert.Equal("disabled-context", PairAt(source, start + offset).Rejected);
      }
    }
  }

  [Fact]
  public void FenceIndentationAndMalformedDestinationsKeepTheirLineBoundaries()
  {
    const string block = "  ~~~js\r\n[a](b)\n~~~~ \r\nnext\n[broken](url\n[label](ok)";
    foreach (var source in new[] { block, block + new string('x', 256) })
    {
      var next = source.IndexOf("next", StringComparison.Ordinal);
      var broken = source.IndexOf("[broken]", StringComparison.Ordinal);
      var label = source.IndexOf("[label]", StringComparison.Ordinal);
      foreach (var offset in new[] { 0, 1, next - 1, next, broken, label - 1, 10 })
      {
        Assert.Equal("disabled-context", PairAt(source, offset).Rejected);
      }
      foreach (var offset in new[] { next + 1, broken - 1, label, label + 1 })
      {
        Assert.Equal("insert-pair", PairAt(source, offset).Action);
      }
    }
  }

  [Fact]
  public void SearchingForTheFirstMarkerRespectsLineStartsAndTheCaret()
  {
    var lead = new string('x', 512);
    var source = lead + "\n  ~~~js\nbody\n~~~\nmore [label](url)";
    Assert.Equal("insert-pair", PairAt(source, 2).Action);
    Assert.Equal("insert-pair", PairAt(source, lead.Length).Action);
    Assert.Equal("disabled-context", PairAt(source, lead.Length + 1).Rejected);
    Assert.Equal("disabled-context", PairAt(source, source.Length - 2).Rejected);
    Assert.Equal("insert-pair", PairAt(source, lead.Length - 1).Action);
    Assert.Equal("insert-pair", PairAt(lead + " ~~~", lead.Length + 2).Action);
  }

  [Fact]
  public void AnImageBecomesMalformedOnlyAfterItsOpeningBracketIsScanned()
  {
    var source = new string('a', 180) + "![x](broken\n" + new string('b', 128);
    Assert.Equal("insert-pair", PairAt(source, 64).Action);
    Assert.Equal("insert-pair", PairAt(source, 128).Action);
    Assert.Equal("insert-pair", PairAt(source, 180).Action);
    Assert.Equal("disabled-context", PairAt(source, 181).Rejected);
    Assert.Equal("disabled-context", PairAt(source, 180).Rejected);
  }

  [Fact]
  public void SuppliedProjectionOverridesDerivedContextWithoutRequiringSortedNodes()
  {
    const string source = "[a](b) text";
    Assert.Equal("disabled-context", PairAt(source, 4).Rejected);
    var plan = FsusMarkdownEditorPairInput.Resolve(new(source, new(4, 4), Inserted: "(", Nodes: []));
    Assert.Equal("insert-pair", plan.Action);
    var blocked = FsusMarkdownEditorPairInput.Resolve(new(
      source, new(2, 2), Inserted: "(",
      Nodes: [new("image", new(6, 10)), new("code", new(1, 2))]));
    Assert.Equal("disabled-context", blocked.Rejected);
  }

  private static FsusMarkdownPairInputPlan PairAt(string source, int offset) =>
    FsusMarkdownEditorPairInput.Resolve(new(source, new(offset, offset), Inserted: "("));

  /// <summary>
  /// Serializes the plan in the exact frozen shape: <c>action</c>,
  /// <c>transaction</c> (always present, null on passthrough), and
  /// <c>rejected</c> omitted when null, matching how the Web producer froze
  /// the vectors.
  /// </summary>
  private static JsonObject ToJson(FsusMarkdownPairInputPlan plan)
  {
    var json = new JsonObject
    {
      ["action"] = plan.Action,
      ["transaction"] = plan.Transaction is null ? null : ToJson(plan.Transaction),
    };
    if (plan.Rejected is not null)
    {
      json["rejected"] = plan.Rejected;
    }
    return json;
  }

  private static JsonObject ToJson(FsusMarkdownEditorTransaction transaction) =>
    new()
    {
      ["changes"] = new JsonArray(
        [.. transaction.Changes.Select(change => (JsonNode?)new JsonObject
        {
          ["from"] = change.From,
          ["to"] = change.To,
          ["insert"] = change.Insert,
        })]),
      ["history"] = transaction.History,
      ["origin"] = transaction.Origin,
      ["selection"] = transaction.Selection is null
        ? null
        : new JsonObject
        {
          ["direction"] = transaction.Selection.Direction,
          ["start"] = transaction.Selection.Start,
          ["end"] = transaction.Selection.End,
        },
    };

  private static JsonArray LoadVectors()
  {
    var path = Path.Combine(
      RepositoryRoot(),
      "spec",
      "avalonia",
      "markdown-editor-input-vectors.json");
    var document = JsonNode.Parse(File.ReadAllText(path))
      ?? throw new InvalidOperationException("Input vectors did not parse.");
    return document["pairInput"]?.AsArray()
      ?? throw new InvalidOperationException("Input vectors are missing the pairInput section.");
  }

  private static string RepositoryRoot([CallerFilePath] string sourceFile = "")
  {
    foreach (var candidate in new[]
      {
        Path.GetDirectoryName(sourceFile) ?? string.Empty,
        Environment.CurrentDirectory,
        AppContext.BaseDirectory,
      }.Where(static value => !string.IsNullOrWhiteSpace(value))
        .Distinct(StringComparer.Ordinal))
    {
      var directory = new DirectoryInfo(candidate);
      while (directory is not null)
      {
        if (File.Exists(Path.Combine(directory.FullName, "dotnet", "FsusUI.Avalonia.slnx")))
        {
          return directory.FullName;
        }
        directory = directory.Parent;
      }
    }
    throw new DirectoryNotFoundException("FsusUI repository root was not found.");
  }
}
