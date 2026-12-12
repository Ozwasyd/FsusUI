using FsusUI.Avalonia.Controls;

namespace FsusUI.Avalonia.Tests.Controls;

public class FsusMarkdownEditorTransactionTests
{
  [Theory]
  [InlineData(0)]
  [InlineData(1)]
  [InlineData(2)]
  [InlineData(8)]
  public void PositionMapOwnsSnapshotsOfMutableInputCollections(int count)
  {
    var changes = Enumerable.Range(0, count)
      .Select(i => new FsusMarkdownEditorChange(i * 3, i * 3 + 1, "ab"))
      .ToArray();
    var list = changes.ToList();
    var fromArray = FsusMarkdownEditorPositionMap.Create(changes);
    var fromList = FsusMarkdownEditorPositionMap.Create(list);

    Array.Fill(changes, new FsusMarkdownEditorChange(0, 0, "zzz"));
    list.Clear();
    Assert.Equal(4 * count, fromArray.Map(3 * count, 1));
    Assert.Equal(4 * count, fromList.Map(3 * count, 1));
    for (var i = 0; i < count; i += 1)
    {
      Assert.Equal(4 * i + 2, fromArray.Map(3 * i, 1));
      Assert.Equal(4 * i + 2, fromList.Map(3 * i, 1));
    }
  }

  [Fact]
  public void UndoAndRedoUseTheSingleEditSnapshotAfterTheCallerReplacesTheEntry()
  {
    FsusMarkdownEditorChange[] changes = [new(1, 1, "xx")];
    var store = new FsusMarkdownEditorTransactionStore(new("doc", 1), "ab");
    var applied = store.Dispatch(new(changes));

    changes[0] = new(0, 2, "invalid");
    Assert.Equal("axxb", applied.Value);
    Assert.Equal(3, applied.PositionMap!.Map(1, 1));
    Assert.Equal("ab", store.Undo().Value);
    Assert.Equal("axxb", store.Redo().Value);
  }

  [Theory]
  [InlineData("skip")]
  [InlineData("separate")]
  public void UnchangedBatchKeepsItsMapWithoutAllocatingADocumentBuffer(string history)
  {
    var source = new string('x', 512 * 1024);
    var store = new FsusMarkdownEditorTransactionStore(new("doc", 1), source);
    var edits = new FsusMarkdownEditorTransaction(
      [new(2, 3, "x"), new(12000, 12000, ""), new(source.Length - 2, source.Length, "xx")],
      History: history);
    Assert.True(store.Dispatch(edits).Accepted);
    var start = GC.GetAllocatedBytesForCurrentThread();
    var result = store.Dispatch(edits);
    var allocated = GC.GetAllocatedBytesForCurrentThread() - start;

    Assert.True(result.Accepted);
    Assert.Same(source, result.Value);
    Assert.Equal(0, store.Revision);
    Assert.False(store.History.CanUndo);
    Assert.Equal(3, result.PositionMap!.Map(2, 1));
    Assert.True(allocated < source.Length, $"Unchanged edits allocated {allocated} bytes.");
  }

  [Fact]
  public void SkippedBatchKeepsThePositionMapWithoutCopyingDeletedText()
  {
    var source = new string('a', 512 * 1024);
    var store = new FsusMarkdownEditorTransactionStore(new("doc", 1), source);
    var changes = new List<FsusMarkdownEditorChange> { new(0, 0, "x"), new(2, source.Length - 2, "!") };
    var transaction = new FsusMarkdownEditorTransaction(changes, History: "skip");
    var start = GC.GetAllocatedBytesForCurrentThread();
    var result = store.Dispatch(transaction);
    var allocated = GC.GetAllocatedBytesForCurrentThread() - start;
    changes.Clear();

    Assert.True(result.Accepted);
    Assert.Equal("xaa!aa", result.Value);
    Assert.Equal(result.Value.Length, result.PositionMap!.Map(source.Length, 1));
    Assert.False(store.History.CanUndo);
    Assert.Equal(0, store.History.RetainedUnits);
    Assert.True(allocated < source.Length, $"Skipped edits allocated {allocated} bytes.");
  }

  [Fact]
  public void BatchDeletionToEmptyPreservesInverseOrderingAcrossRestoredHistory()
  {
    const string source = "A😀BC";
    var store = new FsusMarkdownEditorTransactionStore(new("doc", 1), source);
    var result = store.Dispatch(new([new(0, 1, ""), new(1, 3, ""), new(3, 5, "")]));
    Assert.True(result.Accepted);
    Assert.Empty(result.Value);

    var snapshot = store.CaptureHistory();
    var inverse = Assert.Single(Assert.Single(snapshot.Undo).Steps).Inverse;
    Assert.Equal(["A", "😀", "BC"], inverse.Select(edit => edit.Insert));
    Assert.All(inverse, edit => Assert.Equal((0, 0), (edit.From, edit.To)));
    var restored = new FsusMarkdownEditorTransactionStore(store.Identity, result.Value);
    Assert.True(restored.TryRestoreHistory(snapshot));
    Assert.Equal(source, restored.Undo().Value);
    Assert.Empty(restored.Redo().Value);
  }

  [Fact]
  public void MixedBatchOwnsUnchangedPrefixAndLaterInsertions()
  {
    const string source = "A😀BC";
    FsusMarkdownEditorChange[] edits =
    [
      new(0, 1, "A"),
      new(1, 3, "😀"),
      new(3, 3, "x"),
      new(3, 4, "yz"),
      new(4, 5, ""),
    ];
    var store = new FsusMarkdownEditorTransactionStore(new("doc", 1), source);
    var result = store.Dispatch(new(edits));
    Array.Fill(edits, new(0, 1, "replaced"));

    Assert.True(result.Accepted);
    Assert.Equal("A😀xyz", result.Value);
    // The unchanged emoji ends at the insertion point and owns that shared boundary.
    Assert.Equal(3, result.PositionMap!.Map(3, 1));
    Assert.Equal(6, result.PositionMap.Map(4, 1));
    var restored = new FsusMarkdownEditorTransactionStore(store.Identity, result.Value);
    Assert.True(restored.TryRestoreHistory(store.CaptureHistory()));
    Assert.Equal(source, restored.Undo().Value);
    Assert.Equal("A😀xyz", restored.Redo().Value);
  }

  [Fact]
  public void OffsettingChangesRemainARevisionEvenWhenTheFinalTextMatches()
  {
    var store = new FsusMarkdownEditorTransactionStore(new("doc", 1), "ab");
    var result = store.Dispatch(new([new(0, 0, "a"), new(0, 1, "")]));
    Assert.True(result.Accepted);
    Assert.Equal("ab", result.Value);
    Assert.Equal(1, store.Revision);
    Assert.True(store.History.CanUndo);
    Assert.Equal("ab", store.Undo().Value);
    Assert.True(store.History.CanRedo);
  }

  [Fact]
  public void RejectedLastChangeDoesNotMutateTheDocumentOrHistory()
  {
    var store = new FsusMarkdownEditorTransactionStore(new("doc", 1), "abcd😀");
    Assert.True(store.Dispatch(new([new(0, 0, "x")])).Accepted);
    var before = store.History;
    var result = store.Dispatch(new([new(0, 2, "y"), new(6, 7, "z")]));
    Assert.False(result.Accepted);
    Assert.Equal("invalid-change", result.Reason);
    Assert.Equal("xabcd😀", store.Value);
    Assert.Equal(1, store.Revision);
    Assert.Equal(before, store.History);
    Assert.Equal("abcd😀", store.Undo().Value);
  }

  [Fact]
  public void SharedHistoryAppliesChangesAndUndo()
  {
    var history = new FsusMarkdownEditorHistory();
    var next = history.Apply("abc", [new FsusMarkdownEditorChange(1, 2, "X")]);
    Assert.Equal("aXc", next);
    Assert.Equal(1, history.UndoDepth);
    Assert.True(history.TryUndo(next, out var previous));
    Assert.Equal("abc", previous);
  }

  [Fact]
  public void DispatcherIsolatesDocumentsAndRejectsStaleRevision()
  {
    var first = new FsusMarkdownEditorTransactionStore(new FsusMarkdownDocumentIdentity("doc-a", 1), "abc");
    var second = new FsusMarkdownEditorTransactionStore(new FsusMarkdownDocumentIdentity("doc-b", 1), "abc");
    var accepted = first.Dispatch(
      new FsusMarkdownEditorTransaction(
        [new FsusMarkdownEditorChange(1, 2, "X")],
        Selection: new FsusMarkdownEditorSelection(2, 2),
        DocumentIdentity: first.Identity));
    Assert.True(accepted.Accepted);
    Assert.Equal("aXc", accepted.Value);
    Assert.Equal(0, accepted.BeforeRevision);
    Assert.Equal(1, accepted.Revision);
    Assert.Equal(2, accepted.PositionMap?.Map(2, 1));
    Assert.Equal("abc", second.Value);
    Assert.Equal(0, second.UndoDepth);

    var stale = first.Dispatch(
      new FsusMarkdownEditorTransaction(
        [new FsusMarkdownEditorChange(0, 1, "Z")],
        ExpectedRevision: 0,
        DocumentIdentity: first.Identity));
    Assert.False(stale.Accepted);
    Assert.Equal("stale-revision", stale.Reason);

    var undone = first.Undo();
    Assert.True(undone.Accepted);
    Assert.Equal("abc", undone.Value);
    Assert.True(first.Redo().Accepted);

    var editor = new FsusMarkdownEditor
    {
      Document = "hi",
      DocumentIdentity = new FsusMarkdownDocumentIdentity("live", 2),
    };
    var dispatched = editor.Dispatch(
      new FsusMarkdownEditorTransaction([new FsusMarkdownEditorChange(2, 2, "!")]));
    Assert.True(dispatched.Accepted);
    Assert.Equal("hi!", editor.Document);
    Assert.Equal("hi", editor.UndoDocument().Value);
  }

  [Fact]
  public void EditorRoutesTransactionsUndoRedoSelectionAndExternalResetThroughPublicEvents()
  {
    var identity = new FsusMarkdownDocumentIdentity("events", 1);
    var editor = new FsusMarkdownEditor
    {
      Document = "abc",
      DocumentIdentity = identity,
    };
    var store = editor.TransactionStore;
    var transactions = new List<FsusMarkdownEditorTransactionEventArgs>();
    var selections = new List<FsusMarkdownEditorSelectionChangedEventArgs>();
    var histories = new List<FsusMarkdownEditorHistoryChangedEventArgs>();
    editor.Transaction += (_, args) => transactions.Add(args);
    editor.SelectionChange += (_, args) => selections.Add(args);
    editor.HistoryChange += (_, args) => histories.Add(args);

    var dispatched = editor.DispatchTransaction(
      new FsusMarkdownEditorTransaction(
        [new FsusMarkdownEditorChange(3, 3, "!")],
        Selection: new FsusMarkdownEditorSelection(4, 4),
        DocumentIdentity: identity));
    Assert.True(dispatched.Accepted);
    Assert.Equal("abc!", editor.Document);
    Assert.Single(transactions);
    Assert.Single(selections);
    Assert.Single(histories);

    editor.Mode = FsusMarkdownEditorMode.Live;
    Assert.Same(store, editor.TransactionStore);
    Assert.True(editor.TransactionStore.History.CanUndo);

    Assert.True(editor.Undo().Accepted);
    Assert.True(editor.Redo().Accepted);
    Assert.Equal(3, transactions.Count);
    Assert.Equal("redo", transactions[^1].Transaction.Metadata?["action"]);

    editor.Document = "server";
    Assert.Equal("external", transactions[^1].Transaction.Origin);
    Assert.Equal("reset", transactions[^1].Transaction.ExternalUpdate);
    Assert.False(editor.TransactionStore.History.CanUndo);
    Assert.False(editor.Undo().Accepted);
    Assert.Equal("no-history", transactions[^1].Result.Reason);
  }

  [Fact]
  public void MutationFixturesKillTransactionAndForbiddenProjectionSubstitutes()
  {
    var report = FsusMarkdownEditorTransactionStore.EvaluateMutations();
    Assert.All(report, mutation =>
    {
      Assert.False(mutation.Accepted);
      Assert.False(mutation.Equivalent);
    });
    Assert.Equal(
      [
        "native-undo-dual-authority",
        "bare-offset",
        "cross-document",
        "second-parser",
        "webview",
        "per-block-textbox",
        "full-rebuild",
      ],
      report.Select(mutation => mutation.Kind).ToArray());
  }

  [Fact]
  public void FailedAndStaleTransactionsPreserveRawUnicodeAndIdentity()
  {
    const string source = "\uFEFF# 标题\r\n😀 مرحبا";
    var identity = new FsusMarkdownDocumentIdentity("projection", 3);
    var editor = new FsusMarkdownEditor
    {
      Document = source,
      DocumentIdentity = identity,
    };

    var malformed = editor.Dispatch(
      new FsusMarkdownEditorTransaction([new FsusMarkdownEditorChange(-1, 1, "x")]));
    var accepted = editor.Dispatch(
      new FsusMarkdownEditorTransaction(
        [new FsusMarkdownEditorChange(source.Length, source.Length, "!")],
        Selection: new FsusMarkdownEditorSelection(source.Length + 1, source.Length + 1)));
    var stale = editor.Dispatch(
      new FsusMarkdownEditorTransaction(
        [new FsusMarkdownEditorChange(0, 0, "x")],
        ExpectedRevision: 0));

    Assert.False(malformed.Accepted);
    Assert.Equal("invalid-change", malformed.Reason);
    Assert.True(accepted.Accepted);
    Assert.False(stale.Accepted);
    Assert.Equal("stale-revision", stale.Reason);
    Assert.Equal(source + "!", editor.Document);
    Assert.Same(identity, editor.DocumentIdentity);
    Assert.Equal(identity, editor.TransactionStore.Identity);
    Assert.Equal(
      new FsusMarkdownEditorSelection(source.Length + 1, source.Length + 1),
      editor.TransactionStore.Selection);
  }
}
