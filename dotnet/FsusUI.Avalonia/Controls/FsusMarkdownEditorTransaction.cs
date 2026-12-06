using System.Globalization;

namespace FsusUI.Avalonia.Controls;

public sealed record FsusMarkdownEditorSelection(int Start, int End, string Direction = "none");

public sealed record FsusMarkdownEditorChange(int From, int To, string Insert);

public sealed record FsusMarkdownEditorTransaction(
  IReadOnlyList<FsusMarkdownEditorChange> Changes,
  string History = "separate",
  string Origin = "programmatic",
  int? ExpectedRevision = null,
  FsusMarkdownEditorSelection? Selection = null,
  FsusMarkdownDocumentIdentity? DocumentIdentity = null,
  string? ExternalUpdate = null,
  IReadOnlyDictionary<string, object?>? Metadata = null);

public sealed record FsusMarkdownEditorDispatchContext(
  string MergeDirection = "none",
  long? TimestampMilliseconds = null);

public sealed record FsusMarkdownEditorHistoryState(
  bool CanUndo,
  bool CanRedo,
  int UndoDepth,
  int RedoDepth,
  int RetainedUnits);

public sealed record FsusMarkdownEditorDispatchResult(
  bool Accepted,
  string Value,
  int BeforeRevision,
  int Revision,
  FsusMarkdownDocumentIdentity DocumentIdentity,
  FsusMarkdownEditorSelection Selection,
  FsusMarkdownEditorHistoryState History,
  FsusMarkdownEditorPositionMap? PositionMap = null,
  string? Reason = null)
{
  public bool CanUndo => History.CanUndo;

  public bool CanRedo => History.CanRedo;
}

public sealed class FsusMarkdownEditorTransactionEventArgs(
  FsusMarkdownEditorTransaction transaction,
  FsusMarkdownEditorDispatchResult result) : EventArgs
{
  public FsusMarkdownEditorTransaction Transaction { get; } = transaction;

  public FsusMarkdownEditorDispatchResult Result { get; } = result;
}

public sealed class FsusMarkdownEditorSelectionChangedEventArgs(
  int revision,
  FsusMarkdownEditorSelection selection) : EventArgs
{
  public int Revision { get; } = revision;

  public FsusMarkdownEditorSelection Selection { get; } = selection;
}

public sealed class FsusMarkdownEditorHistoryChangedEventArgs(
  FsusMarkdownEditorHistoryState history) : EventArgs
{
  public FsusMarkdownEditorHistoryState History { get; } = history;
}

public sealed record FsusMarkdownEditorShellMutation(string Kind, bool Equivalent, bool Accepted);

/// <summary>
/// One reversible step inside a history entry. Merged input entries carry
/// multiple steps that must be inverted in reverse order during undo.
/// </summary>
public sealed record FsusMarkdownEditorHistoryStepSnapshot(
  IReadOnlyList<FsusMarkdownEditorChange> Changes,
  IReadOnlyList<FsusMarkdownEditorChange> Inverse);

/// <summary>
/// Serializable per-document history entry. Forward and inverse changes are
/// retained exactly like the Web editor's history entries so a host may persist
/// and restore undo state across editor instances.
/// </summary>
public sealed record FsusMarkdownEditorHistoryEntrySnapshot(
  string BeforeValue,
  FsusMarkdownEditorSelection BeforeSelection,
  FsusMarkdownEditorSelection AfterSelection,
  string History,
  string MergeDirection,
  string Origin,
  int RetainedUnits,
  IReadOnlyList<FsusMarkdownEditorHistoryStepSnapshot> Steps,
  long TimestampMilliseconds);

/// <summary>
/// Immutable history snapshot of one document identity. Captured by
/// <see cref="FsusMarkdownEditorTransactionStore.CaptureHistory"/> and restored
/// with <see cref="FsusMarkdownEditorTransactionStore.TryRestoreHistory"/>.
/// </summary>
public sealed record FsusMarkdownEditorHistorySnapshot(
  FsusMarkdownDocumentIdentity Identity,
  string Value,
  int Revision,
  FsusMarkdownEditorSelection Selection,
  IReadOnlyList<FsusMarkdownEditorHistoryEntrySnapshot> Undo,
  IReadOnlyList<FsusMarkdownEditorHistoryEntrySnapshot> Redo);

public sealed class FsusMarkdownEditorHistory
{
  private readonly FsusMarkdownEditorTransactionStore store;

  public FsusMarkdownEditorHistory()
    : this(new FsusMarkdownEditorTransactionStore(new FsusMarkdownDocumentIdentity("anon", 0)))
  {
  }

  internal FsusMarkdownEditorHistory(FsusMarkdownEditorTransactionStore store)
  {
    this.store = store;
  }

  public int UndoDepth => store.History.UndoDepth;

  public int RedoDepth => store.History.RedoDepth;

  public string Apply(string current, IReadOnlyList<FsusMarkdownEditorChange> changes)
  {
    if (store.Value != current)
    {
      store.Reset(current);
    }
    var result = store.Dispatch(
      new FsusMarkdownEditorTransaction(changes, History: "separate", Origin: "programmatic"));
    return result.Value;
  }

  public bool TryUndo(string current, out string previous)
  {
    if (store.Value != current)
    {
      previous = current;
      return false;
    }
    var result = store.Undo();
    previous = result.Value;
    return result.Accepted && result.Value != current;
  }
}

public sealed class FsusMarkdownEditorTransactionStore
{
  private const int HistoryEntryLimit = 100;
  private const int HistoryRetainedUnitLimit = 1_000_000;
  private const long InputMergeWindowMilliseconds = 1_000;

  private readonly List<HistoryEntry> undo = [];
  private readonly List<HistoryEntry> redo = [];
  private int totalRetainedUnits;
  private bool mergeBlocked;

  public FsusMarkdownEditorTransactionStore(
    FsusMarkdownDocumentIdentity identity,
    string value = "",
    FsusMarkdownEditorSelection? selection = null)
  {
    ArgumentNullException.ThrowIfNull(identity);
    ArgumentNullException.ThrowIfNull(value);
    Identity = identity;
    Value = value;
    Selection = Normalize(value, selection ?? new FsusMarkdownEditorSelection(value.Length, value.Length))
      ?? new FsusMarkdownEditorSelection(value.Length, value.Length);
  }

  public FsusMarkdownDocumentIdentity Identity { get; private set; }

  public string Value { get; private set; }

  public int Revision { get; private set; }

  public FsusMarkdownEditorSelection Selection { get; private set; }

  public FsusMarkdownEditorHistoryState History =>
    new(undo.Count > 0, redo.Count > 0, undo.Count, redo.Count, totalRetainedUnits);

  public int UndoDepth => undo.Count;

  public int RedoDepth => redo.Count;

  public void BreakMergeGroup()
  {
    mergeBlocked = true;
  }

  public bool SetSelection(FsusMarkdownEditorSelection selection, bool breakMerge = true)
  {
    var normalized = Normalize(Value, selection);
    if (normalized is null)
    {
      return false;
    }
    var changed = normalized != Selection;
    Selection = normalized;
    if (changed && breakMerge)
    {
      BreakMergeGroup();
    }
    return changed;
  }

  public void SwitchDocument(
    FsusMarkdownDocumentIdentity identity,
    string value,
    FsusMarkdownEditorSelection? selection = null)
  {
    ArgumentNullException.ThrowIfNull(identity);
    ArgumentNullException.ThrowIfNull(value);
    Identity = identity;
    Value = value;
    Selection = Normalize(value, selection ?? new FsusMarkdownEditorSelection(value.Length, value.Length))
      ?? new FsusMarkdownEditorSelection(value.Length, value.Length);
    Revision = 0;
    undo.Clear();
    redo.Clear();
    totalRetainedUnits = 0;
    BreakMergeGroup();
  }

  /// <summary>
  /// Captures the current undo/redo history together with the value, revision,
  /// and selection it applies to. The snapshot is only restorable onto a store
  /// holding the same identity and value.
  /// </summary>
  public FsusMarkdownEditorHistorySnapshot CaptureHistory()
  {
    return new(
      Identity,
      Value,
      Revision,
      Selection,
      undo.Select(ToSnapshot).ToArray(),
      redo.Select(ToSnapshot).ToArray());

    static FsusMarkdownEditorHistoryEntrySnapshot ToSnapshot(HistoryEntry entry) =>
      new(
        entry.BeforeValue,
        entry.BeforeSelection,
        entry.AfterSelection,
        entry.History,
        entry.MergeDirection,
        entry.Origin,
        entry.RetainedUnits,
        entry.Steps
          .Select(step => new FsusMarkdownEditorHistoryStepSnapshot(step.Changes, step.Inverse))
          .ToArray(),
        entry.TimestampMilliseconds);
  }

  /// <summary>
  /// Restores a snapshot captured from a store holding the same identity and
  /// value. Returns false and leaves the store untouched when the identity or
  /// the value drifted, or when the snapshot is malformed; a stale chain must
  /// never be applied to a different external value.
  /// </summary>
  public bool TryRestoreHistory(FsusMarkdownEditorHistorySnapshot snapshot)
  {
    ArgumentNullException.ThrowIfNull(snapshot);
    if (!Identity.Equals(snapshot.Identity) ||
      !string.Equals(Value, snapshot.Value, StringComparison.Ordinal) ||
      snapshot.Undo is null ||
      snapshot.Redo is null)
    {
      return false;
    }

    var restoredUndo = new List<HistoryEntry>(snapshot.Undo.Count);
    foreach (var entry in snapshot.Undo)
    {
      if (FromSnapshot(entry) is not HistoryEntry history)
      {
        return false;
      }
      restoredUndo.Add(history);
    }
    var restoredRedo = new List<HistoryEntry>(snapshot.Redo.Count);
    foreach (var entry in snapshot.Redo)
    {
      if (FromSnapshot(entry) is not HistoryEntry history)
      {
        return false;
      }
      restoredRedo.Add(history);
    }

    undo.Clear();
    undo.AddRange(restoredUndo);
    redo.Clear();
    redo.AddRange(restoredRedo);
    totalRetainedUnits = 0;
    for (var i = 0; i < undo.Count; i += 1) totalRetainedUnits += undo[i].RetainedUnits;
    for (var i = 0; i < redo.Count; i += 1) totalRetainedUnits += redo[i].RetainedUnits;
    Revision = Math.Max(Revision, Math.Max(0, snapshot.Revision));
    if (snapshot.Selection is not null)
    {
      Selection = Normalize(Value, snapshot.Selection) ?? Selection;
    }
    BreakMergeGroup();
    return true;

    static HistoryEntry? FromSnapshot(FsusMarkdownEditorHistoryEntrySnapshot entry)
    {
      if (entry is null ||
        entry.BeforeValue is null ||
        entry.Steps is null ||
        entry.Steps.Count == 0 ||
        !IsValidSnapshotSteps(entry.Steps) ||
        entry.History is not ("merge" or "separate") ||
        !IsValidDirection(entry.MergeDirection) ||
        !IsValidOrigin(entry.Origin))
      {
        return null;
      }
      var steps = new List<HistoryStep>(entry.Steps.Count);
      for (var i = 0; i < entry.Steps.Count; i += 1)
      {
        var step = entry.Steps[i];
        steps.Add(new HistoryStep(step.Changes, step.Inverse));
      }
      return new(
        entry.BeforeValue,
        entry.BeforeSelection,
        entry.AfterSelection,
        entry.History,
        entry.MergeDirection,
        entry.Origin,
        entry.RetainedUnits,
        steps,
        entry.TimestampMilliseconds);
    }

    static bool IsValidSnapshotSteps(IReadOnlyList<FsusMarkdownEditorHistoryStepSnapshot> steps)
    {
      for (var i = 0; i < steps.Count; i += 1)
      {
        var step = steps[i];
        if (step is null ||
          step.Changes is null ||
          step.Inverse is null ||
          step.Changes.Count == 0 ||
          step.Changes.Count != step.Inverse.Count)
        {
          return false;
        }
      }
      return true;
    }
  }

  public void Reset(string value)
  {
    _ = ApplyExternalValue(value, "reset");
  }

  public FsusMarkdownEditorDispatchResult ApplyExternalValue(
    string value,
    string policy = "reset",
    int? expectedRevision = null)
  {
    ArgumentNullException.ThrowIfNull(value);
    var changes = value == Value
      ? Array.Empty<FsusMarkdownEditorChange>()
      : [new FsusMarkdownEditorChange(0, Value.Length, value)];
    return Dispatch(
      new FsusMarkdownEditorTransaction(
        changes,
        History: "skip",
        Origin: "external",
        ExpectedRevision: expectedRevision,
        DocumentIdentity: Identity,
        ExternalUpdate: policy));
  }

  public FsusMarkdownEditorDispatchResult Dispatch(
    FsusMarkdownEditorTransaction transaction,
    FsusMarkdownEditorDispatchContext? context = null)
  {
    ArgumentNullException.ThrowIfNull(transaction);
    var beforeRevision = Revision;
    if (transaction.DocumentIdentity is not null && transaction.DocumentIdentity != Identity)
    {
      return Reject("document-mismatch", beforeRevision);
    }
    if (transaction.ExpectedRevision is int expected && expected != Revision)
    {
      return Reject("stale-revision", beforeRevision);
    }
    if (!IsValidHistory(transaction.History) ||
      !IsValidOrigin(transaction.Origin))
    {
      return Reject("invalid-change", beforeRevision);
    }
    if (transaction.Origin == "external" && transaction.History != "skip")
    {
      return Reject("invalid-external-update", beforeRevision);
    }
    if (transaction.ExternalUpdate is not null &&
      (transaction.Origin != "external" || transaction.ExternalUpdate is not ("reset" or "rebase")))
    {
      return Reject("invalid-external-update", beforeRevision);
    }

    var applied = ApplyChanges(Value, transaction.Changes);
    if (applied is null)
    {
      return Reject("invalid-change", beforeRevision);
    }
    var positionMap = FsusMarkdownEditorPositionMap.Create(transaction.Changes);
    var externalUpdate = transaction.Origin == "external"
      ? transaction.ExternalUpdate ?? "reset"
      : null;
    var nextSelection = ResolveSelection(transaction.Selection, applied.Value, positionMap, externalUpdate);
    if (nextSelection is null)
    {
      return Reject("invalid-selection", beforeRevision);
    }

    var beforeValue = Value;
    var beforeSelection = Selection;
    var valueChanged = applied.Value != Value;
    var selectionChanged = nextSelection != Selection;
    if (!valueChanged && !selectionChanged && transaction.Origin != "external")
    {
      return Accept(beforeRevision, positionMap);
    }

    Value = applied.Value;
    Selection = nextSelection;
    if (valueChanged)
    {
      Revision += 1;
    }

    if (transaction.Origin == "external")
    {
      undo.Clear();
      redo.Clear();
      totalRetainedUnits = 0;
      BreakMergeGroup();
    }
    else if (valueChanged && transaction.History != "skip")
    {
      RecordHistory(
        transaction,
        applied.Inverse,
        beforeSelection,
        nextSelection,
        context ?? DefaultDispatchContext,
        beforeValue);
    }
    else if (valueChanged)
    {
      ClearRedo();
      BreakMergeGroup();
    }

    return Accept(beforeRevision, positionMap);
  }

  public FsusMarkdownEditorDispatchResult Undo()
  {
    var beforeRevision = Revision;
    if (undo.Count == 0)
    {
      return Reject("no-history", beforeRevision);
    }
    var entry = undo[^1];
    undo.RemoveAt(undo.Count - 1);
    var nextValue = Value;
    var stages = new List<IReadOnlyList<FsusMarkdownEditorChange>>(entry.Steps.Count);
    for (var i = entry.Steps.Count - 1; i >= 0; i -= 1)
    {
      var step = entry.Steps[i];
      var applied = ApplyChanges(nextValue, step.Inverse);
      if (applied is null)
      {
        undo.Add(entry);
        return Reject("invalid-change", beforeRevision);
      }
      stages.Add(step.Inverse);
      nextValue = applied.Value;
    }

    Value = nextValue;
    Selection = entry.BeforeSelection;
    Revision += 1;
    redo.Add(entry);
    BreakMergeGroup();
    return Accept(beforeRevision, FsusMarkdownEditorPositionMap.Compose(stages));
  }

  public FsusMarkdownEditorDispatchResult Redo()
  {
    var beforeRevision = Revision;
    if (redo.Count == 0)
    {
      return Reject("no-history", beforeRevision);
    }
    var entry = redo[^1];
    redo.RemoveAt(redo.Count - 1);
    var nextValue = Value;
    var stages = new List<IReadOnlyList<FsusMarkdownEditorChange>>();
    foreach (var step in entry.Steps)
    {
      var applied = ApplyChanges(nextValue, step.Changes);
      if (applied is null)
      {
        redo.Add(entry);
        return Reject("invalid-change", beforeRevision);
      }
      stages.Add(step.Changes);
      nextValue = applied.Value;
    }

    Value = nextValue;
    Selection = entry.AfterSelection;
    Revision += 1;
    undo.Add(entry);
    BreakMergeGroup();
    return Accept(beforeRevision, FsusMarkdownEditorPositionMap.Compose(stages));
  }

  public static IReadOnlyList<FsusMarkdownEditorShellMutation> EvaluateMutations(
    FsusMarkdownEditorTransactionStore? first = null,
    FsusMarkdownEditorTransactionStore? second = null)
  {
    var identity = new FsusMarkdownDocumentIdentity("doc-a", 1);

    var nativeDualStore = new FsusMarkdownEditorTransactionStore(identity, "ab");
    _ = nativeDualStore.Dispatch(
      new FsusMarkdownEditorTransaction(
        [new FsusMarkdownEditorChange(2, 2, "!")],
        DocumentIdentity: identity));
    _ = nativeDualStore.ApplyExternalValue("server", "reset");
    var nativeDual = nativeDualStore.Undo().Accepted;

    var bareOffsetStore = new FsusMarkdownEditorTransactionStore(identity, "ab");
    var bareOffset = bareOffsetStore.Dispatch(
      new FsusMarkdownEditorTransaction(
        [new FsusMarkdownEditorChange(-1, 4, "x")],
        ExpectedRevision: 0,
        DocumentIdentity: identity)).Accepted;

    var crossDocumentStore = second ??
      new FsusMarkdownEditorTransactionStore(new FsusMarkdownDocumentIdentity("doc-b", 1), "ab");
    var crossed = crossDocumentStore.Dispatch(
      new FsusMarkdownEditorTransaction(
        [new FsusMarkdownEditorChange(2, 2, "!")],
        ExpectedRevision: 0,
        DocumentIdentity: first?.Identity ?? identity)).Accepted;

    return
    [
      new("native-undo-dual-authority", nativeDual, nativeDual),
      new("bare-offset", bareOffset, bareOffset),
      new("cross-document", crossed, crossed),
      .. FsusMarkdownProjectionArchitecture.EvaluateMutations(),
    ];
  }

  private static readonly FsusMarkdownEditorDispatchContext DefaultDispatchContext = new();

  internal static AppliedChanges? ApplyChanges(
    string value,
    IReadOnlyList<FsusMarkdownEditorChange> changes)
  {
    ArgumentNullException.ThrowIfNull(value);
    ArgumentNullException.ThrowIfNull(changes);
    var count = changes.Count;
    if (count == 0)
    {
      return new(value, Array.Empty<FsusMarkdownEditorChange>());
    }
    if (count == 1)
    {
      var change = changes[0];
      if (change is null ||
        change.Insert is null ||
        change.From < 0 ||
        change.To < change.From ||
        change.From > value.Length ||
        change.To > value.Length ||
        SplitsSurrogate(value, change.From) ||
        SplitsSurrogate(value, change.To))
      {
        return null;
      }
      var removedLen = change.To - change.From;
      var deleted = removedLen == 0 ? string.Empty : value.Substring(change.From, removedLen);
      var newLen = value.Length - removedLen + change.Insert.Length;
      string nextValue;
      if (removedLen == 0 && change.Insert.Length == 0)
      {
        nextValue = value;
      }
      else if (change.From == 0 && change.To == value.Length)
      {
        nextValue = change.Insert;
      }
      else
      {
        nextValue = string.Create(newLen, (value, change.From, change.To, change.Insert), static (dest, state) =>
        {
          var (src, from, to, insert) = state;
          src.AsSpan(0, from).CopyTo(dest);
          insert.AsSpan().CopyTo(dest[from..]);
          src.AsSpan(to).CopyTo(dest[(from + insert.Length)..]);
        });
      }
      return new(
        nextValue,
        [new FsusMarkdownEditorChange(change.From, change.From + change.Insert.Length, deleted)]);
    }

    var cursor = 0;
    var output = new System.Text.StringBuilder(value.Length);
    var inverse = new List<FsusMarkdownEditorChange>(count);
    var delta = 0;
    for (var i = 0; i < count; i += 1)
    {
      var change = changes[i];
      if (change is null ||
        change.Insert is null ||
        change.From < cursor ||
        change.To < change.From ||
        change.From > value.Length ||
        change.To > value.Length ||
        SplitsSurrogate(value, change.From) ||
        SplitsSurrogate(value, change.To))
      {
        return null;
      }
      output.Append(value, cursor, change.From - cursor);
      output.Append(change.Insert);
      var deleted = change.To == change.From ? string.Empty : value.Substring(change.From, change.To - change.From);
      var inverseFrom = change.From + delta;
      inverse.Add(new FsusMarkdownEditorChange(
        inverseFrom,
        inverseFrom + change.Insert.Length,
        deleted));
      delta += change.Insert.Length - (change.To - change.From);
      cursor = change.To;
    }
    output.Append(value, cursor, value.Length - cursor);
    return new(output.ToString(), inverse);
  }

  private FsusMarkdownEditorSelection? ResolveSelection(
    FsusMarkdownEditorSelection? explicitSelection,
    string nextValue,
    FsusMarkdownEditorPositionMap positionMap,
    string? externalUpdate)
  {
    if (explicitSelection is not null)
    {
      return Normalize(nextValue, explicitSelection);
    }
    if (externalUpdate == "reset")
    {
      return new(nextValue.Length, nextValue.Length);
    }
    if (externalUpdate == "rebase")
    {
      var mapped = positionMap.MapRange(new FsusMarkdownSourceRange(Selection.Start, Selection.End));
      return mapped.Range is null
        ? new(nextValue.Length, nextValue.Length, Selection.Direction)
        : Normalize(nextValue, new(mapped.Range.Start, mapped.Range.End, Selection.Direction));
    }
    return Normalize(nextValue, Selection);
  }

  private void RecordHistory(
    FsusMarkdownEditorTransaction transaction,
    IReadOnlyList<FsusMarkdownEditorChange> inverse,
    FsusMarkdownEditorSelection beforeSelection,
    FsusMarkdownEditorSelection afterSelection,
    FsusMarkdownEditorDispatchContext context,
    string beforeValue)
  {
    var timestamp = context.TimestampMilliseconds ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    var mergeDirection = IsValidDirection(context.MergeDirection)
      ? context.MergeDirection
      : "none";
    var copiedChanges = CopyChanges(transaction.Changes);
    var copiedInverse = CopyChanges(inverse);
    var step = new HistoryStep(copiedChanges, copiedInverse);
    var retainedUnits = RetainedUnits(step);
    var previous = undo.Count > 0 ? undo[^1] : null;
    var canMerge =
      transaction.History == "merge" &&
      !mergeBlocked &&
      previous?.History == "merge" &&
      previous.Origin == "input" &&
      transaction.Origin == "input" &&
      timestamp - previous.TimestampMilliseconds <= InputMergeWindowMilliseconds &&
      IsMergeAdjacent(previous, transaction.Changes, beforeSelection, afterSelection, mergeDirection);

    if (canMerge && previous is not null)
    {
      previous.Steps.Add(step);
      previous.AfterSelection = afterSelection;
      previous.RetainedUnits += retainedUnits;
      previous.TimestampMilliseconds = timestamp;
      totalRetainedUnits += retainedUnits;
    }
    else
    {
      undo.Add(new(
        beforeValue,
        beforeSelection,
        afterSelection,
        transaction.History == "merge" ? "merge" : "separate",
        mergeDirection,
        transaction.Origin,
        retainedUnits,
        [step],
        timestamp));
      totalRetainedUnits += retainedUnits;
    }

    ClearRedo();
    mergeBlocked = false;
    EvictHistory();
  }

  private void ClearRedo()
  {
    if (redo.Count == 0)
    {
      return;
    }
    for (var i = 0; i < redo.Count; i += 1)
    {
      totalRetainedUnits -= redo[i].RetainedUnits;
    }
    redo.Clear();
  }

  private static FsusMarkdownEditorChange[] CopyChanges(IReadOnlyList<FsusMarkdownEditorChange> changes)
  {
    if (changes is FsusMarkdownEditorChange[] existing)
    {
      var clone = new FsusMarkdownEditorChange[existing.Length];
      Array.Copy(existing, clone, existing.Length);
      return clone;
    }
    var result = new FsusMarkdownEditorChange[changes.Count];
    for (var i = 0; i < changes.Count; i += 1)
    {
      result[i] = changes[i];
    }
    return result;
  }

  private static bool IsMergeAdjacent(
    HistoryEntry previous,
    IReadOnlyList<FsusMarkdownEditorChange> changes,
    FsusMarkdownEditorSelection beforeSelection,
    FsusMarkdownEditorSelection afterSelection,
    string direction)
  {
    if (direction == "none" ||
      previous.MergeDirection != direction ||
      changes.Count != 1 ||
      previous.AfterSelection.Start != previous.AfterSelection.End ||
      beforeSelection.Start != beforeSelection.End ||
      afterSelection.Start != afterSelection.End ||
      previous.AfterSelection != beforeSelection)
    {
      return false;
    }

    var change = changes[0];
    return direction == "backward"
      ? change.Insert.Length == 0 && change.To == beforeSelection.Start
      : change.From == beforeSelection.Start;
  }

  private void EvictHistory()
  {
    while (undo.Count > 0 && (undo.Count > HistoryEntryLimit || totalRetainedUnits > HistoryRetainedUnitLimit))
    {
      totalRetainedUnits -= undo[0].RetainedUnits;
      undo.RemoveAt(0);
    }
  }

  private FsusMarkdownEditorDispatchResult Accept(
    int beforeRevision,
    FsusMarkdownEditorPositionMap positionMap) =>
    new(true, Value, beforeRevision, Revision, Identity, Selection, History, positionMap);

  private FsusMarkdownEditorDispatchResult Reject(string reason, int beforeRevision) =>
    new(false, Value, beforeRevision, Revision, Identity, Selection, History, Reason: reason);

  private static FsusMarkdownEditorSelection? Normalize(
    string value,
    FsusMarkdownEditorSelection selection)
  {
    if (selection.Start < 0 ||
      selection.End < selection.Start ||
      !IsValidDirection(selection.Direction))
    {
      return null;
    }
    if (selection.Start == selection.End)
    {
      var caret = SnapOffset(value, selection.Start, "nearest");
      return new(caret, caret, selection.Direction);
    }
    return new(
      SnapOffset(value, selection.Start, "start"),
      SnapOffset(value, selection.End, "end"),
      selection.Direction);
  }

  private static int SnapOffset(string value, int offset, string affinity) =>
    FsusMarkdownInputHelpers.SnapGraphemeOffset(value, offset, affinity);

  private static bool SplitsSurrogate(string value, int offset) =>
    offset > 0 &&
    offset < value.Length &&
    char.IsHighSurrogate(value[offset - 1]) &&
    char.IsLowSurrogate(value[offset]);

  private static int RetainedUnits(HistoryStep step)
  {
    var total = 0;
    for (var i = 0; i < step.Changes.Count; i += 1) total += step.Changes[i].Insert.Length;
    for (var i = 0; i < step.Inverse.Count; i += 1) total += step.Inverse[i].Insert.Length;
    return total;
  }

  private static bool IsValidHistory(string value) =>
    value is "merge" or "separate" or "skip";

  private static bool IsValidDirection(string value) =>
    value is "backward" or "forward" or "none";

  private static bool IsValidOrigin(string value) =>
    value is "input" or "command" or "paste" or "drop" or "programmatic" or "external";

  internal sealed record AppliedChanges(
    string Value,
    IReadOnlyList<FsusMarkdownEditorChange> Inverse);

  private sealed record HistoryStep(
    IReadOnlyList<FsusMarkdownEditorChange> Changes,
    IReadOnlyList<FsusMarkdownEditorChange> Inverse);

  private sealed class HistoryEntry(
    string beforeValue,
    FsusMarkdownEditorSelection beforeSelection,
    FsusMarkdownEditorSelection afterSelection,
    string history,
    string mergeDirection,
    string origin,
    int retainedUnits,
    List<HistoryStep> steps,
    long timestampMilliseconds)
  {
    public string BeforeValue { get; } = beforeValue;
    public FsusMarkdownEditorSelection BeforeSelection { get; } = beforeSelection;
    public FsusMarkdownEditorSelection AfterSelection { get; set; } = afterSelection;
    public string History { get; } = history;
    public string MergeDirection { get; } = mergeDirection;
    public string Origin { get; } = origin;
    public int RetainedUnits { get; set; } = retainedUnits;
    public List<HistoryStep> Steps { get; } = steps;
    public long TimestampMilliseconds { get; set; } = timestampMilliseconds;
  }
}
