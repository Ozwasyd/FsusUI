using System.Globalization;
using System.Text;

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
    var undoSnapshots = new FsusMarkdownEditorHistoryEntrySnapshot[undo.Count];
    for (var i = 0; i < undo.Count; i += 1)
    {
      undoSnapshots[i] = ToSnapshot(undo[i]);
    }
    var redoSnapshots = new FsusMarkdownEditorHistoryEntrySnapshot[redo.Count];
    for (var i = 0; i < redo.Count; i += 1)
    {
      redoSnapshots[i] = ToSnapshot(redo[i]);
    }
    return new(
      Identity,
      Value,
      Revision,
      Selection,
      undoSnapshots,
      redoSnapshots);

    static FsusMarkdownEditorHistoryEntrySnapshot ToSnapshot(HistoryEntry entry)
    {
      entry.MaterializeCoalescedStep();
      var stepSnapshots = new FsusMarkdownEditorHistoryStepSnapshot[entry.Steps.Count];
      for (var i = 0; i < entry.Steps.Count; i += 1)
      {
        var step = entry.Steps[i];
        stepSnapshots[i] = new FsusMarkdownEditorHistoryStepSnapshot(step.Changes, step.Inverse);
      }
      return new(
        entry.BeforeValue,
        entry.BeforeSelection,
        entry.AfterSelection,
        entry.History,
        entry.MergeDirection,
        entry.Origin,
        entry.RetainedUnits,
        stepSnapshots,
        entry.TimestampMilliseconds);
    }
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
        null,
        isVerified: false,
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
    var copiedChanges = CopyChanges(transaction.Changes);
    var positionMap = FsusMarkdownEditorPositionMap.CreateOwned(copiedChanges);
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
    var valueChanged = applied.Changed;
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
        copiedChanges,
        applied.Inverse,
        beforeSelection,
        nextSelection,
        context ?? DefaultDispatchContext,
        beforeValue,
        applied.Value);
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
    entry.MaterializeCoalescedStep();
    var stepCount = entry.Steps.Count;
    var stages = new IReadOnlyList<FsusMarkdownEditorChange>[stepCount];
    string nextValue;
    if (entry.IsVerified && ReferenceEquals(Value, entry.AfterValue))
    {
      // O(1) trusted undo: avoids replaying every merged step through string allocations.
      nextValue = entry.BeforeValue;
      for (var i = 0; i < stepCount; i += 1)
      {
        stages[i] = entry.Steps[stepCount - 1 - i].Inverse;
      }
    }
    else
    {
      nextValue = Value;
      var stageIdx = 0;
      for (var i = stepCount - 1; i >= 0; i -= 1)
      {
        var step = entry.Steps[i];
        var applied = ApplyChanges(nextValue, step.Inverse);
        if (applied is null)
        {
          undo.Add(entry);
          return Reject("invalid-change", beforeRevision);
        }
        stages[stageIdx++] = step.Inverse;
        nextValue = applied.Value;
      }
      entry.AfterValue = Value;
      if (string.Equals(nextValue, entry.BeforeValue, StringComparison.Ordinal))
      {
        entry.IsVerified = true;
      }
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
    entry.MaterializeCoalescedStep();
    var stepCount = entry.Steps.Count;
    var stages = new IReadOnlyList<FsusMarkdownEditorChange>[stepCount];
    string nextValue;
    if (entry.IsVerified &&
      entry.AfterValue is not null &&
      ReferenceEquals(Value, entry.BeforeValue))
    {
      // O(1) trusted redo: restores the recorded post-entry string directly.
      nextValue = entry.AfterValue;
      for (var i = 0; i < stepCount; i += 1)
      {
        stages[i] = entry.Steps[i].Changes;
      }
    }
    else
    {
      nextValue = Value;
      for (var i = 0; i < stepCount; i += 1)
      {
        var step = entry.Steps[i];
        var applied = ApplyChanges(nextValue, step.Changes);
        if (applied is null)
        {
          redo.Add(entry);
          return Reject("invalid-change", beforeRevision);
        }
        stages[i] = step.Changes;
        nextValue = applied.Value;
      }
      entry.AfterValue = nextValue;
      if (string.Equals(Value, entry.BeforeValue, StringComparison.Ordinal))
      {
        entry.IsVerified = true;
      }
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
      return new(value, Array.Empty<FsusMarkdownEditorChange>(), Changed: false);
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
      var insertLen = change.Insert.Length;
      var isChanged = removedLen != insertLen ||
        (removedLen > 0 && !value.AsSpan(change.From, removedLen).SequenceEqual(change.Insert.AsSpan()));
      if (!isChanged)
      {
        return new(
          value,
          [new FsusMarkdownEditorChange(change.From, change.From + insertLen, change.Insert)],
          Changed: false);
      }
      var deleted = removedLen == 0 ? string.Empty : value.Substring(change.From, removedLen);
      var newLen = value.Length - removedLen + insertLen;
      string nextValue;
      if (change.From == 0 && change.To == value.Length)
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
        [new FsusMarkdownEditorChange(change.From, change.From + insertLen, deleted)],
        Changed: true);
    }

    var cursor = 0;
    var output = new StringBuilder(value.Length);
    var inverse = new FsusMarkdownEditorChange[count];
    var delta = 0;
    var anyChanged = false;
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
      var removedLen = change.To - change.From;
      var insertLen = change.Insert.Length;
      if (!anyChanged &&
        (removedLen != insertLen ||
          (removedLen > 0 && !value.AsSpan(change.From, removedLen).SequenceEqual(change.Insert.AsSpan()))))
      {
        anyChanged = true;
      }
      output.Append(value, cursor, change.From - cursor);
      output.Append(change.Insert);
      var deleted = removedLen == 0 ? string.Empty : value.Substring(change.From, removedLen);
      var inverseFrom = change.From + delta;
      inverse[i] = new FsusMarkdownEditorChange(
        inverseFrom,
        inverseFrom + insertLen,
        deleted);
      delta += insertLen - removedLen;
      cursor = change.To;
    }
    output.Append(value, cursor, value.Length - cursor);
    return new(anyChanged ? output.ToString() : value, inverse, anyChanged);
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
    FsusMarkdownEditorChange[] copiedChanges,
    FsusMarkdownEditorChange[] inverse,
    FsusMarkdownEditorSelection beforeSelection,
    FsusMarkdownEditorSelection afterSelection,
    FsusMarkdownEditorDispatchContext context,
    string beforeValue,
    string afterValue)
  {
    var timestamp = context.TimestampMilliseconds ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    var mergeDirection = IsValidDirection(context.MergeDirection)
      ? context.MergeDirection
      : "none";
    var retainedUnits = RetainedUnits(copiedChanges, inverse);
    var previous = undo.Count > 0 ? undo[^1] : null;
    var canMerge =
      transaction.History == "merge" &&
      !mergeBlocked &&
      previous?.History == "merge" &&
      previous.Origin == "input" &&
      transaction.Origin == "input" &&
      timestamp - previous.TimestampMilliseconds <= InputMergeWindowMilliseconds &&
      IsMergeAdjacent(previous, copiedChanges, beforeSelection, afterSelection, mergeDirection);

    if (canMerge && previous is not null)
    {
      if (!previous.TryCoalesce(copiedChanges, inverse))
      {
        previous.MaterializeCoalescedStep();
        previous.Steps.Add(new HistoryStep(copiedChanges, inverse));
      }
      previous.AfterValue = afterValue;
      previous.AfterSelection = afterSelection;
      previous.RetainedUnits += retainedUnits;
      previous.TimestampMilliseconds = timestamp;
      totalRetainedUnits += retainedUnits;
    }
    else
    {
      undo.Add(new(
        beforeValue,
        afterValue,
        isVerified: true,
        beforeSelection,
        afterSelection,
        transaction.History == "merge" ? "merge" : "separate",
        mergeDirection,
        transaction.Origin,
        retainedUnits,
        [new HistoryStep(copiedChanges, inverse)],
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
    var removeCount = 0;
    var remaining = undo.Count;
    while (remaining > 0 && (remaining > HistoryEntryLimit || totalRetainedUnits > HistoryRetainedUnitLimit))
    {
      totalRetainedUnits -= undo[removeCount].RetainedUnits;
      removeCount += 1;
      remaining -= 1;
    }
    if (removeCount > 0)
    {
      undo.RemoveRange(0, removeCount);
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
      return caret == selection.Start
        ? selection
        : new(caret, caret, selection.Direction);
    }
    var snappedStart = SnapOffset(value, selection.Start, "start");
    var snappedEnd = SnapOffset(value, selection.End, "end");
    return snappedStart == selection.Start && snappedEnd == selection.End
      ? selection
      : new(snappedStart, snappedEnd, selection.Direction);
  }

  private static int SnapOffset(string value, int offset, string affinity) =>
    FsusMarkdownInputHelpers.SnapGraphemeOffset(value, offset, affinity);

  private static bool SplitsSurrogate(string value, int offset) =>
    offset > 0 &&
    offset < value.Length &&
    char.IsHighSurrogate(value[offset - 1]) &&
    char.IsLowSurrogate(value[offset]);

  private static int RetainedUnits(
    FsusMarkdownEditorChange[] changes,
    FsusMarkdownEditorChange[] inverse)
  {
    var total = 0;
    for (var i = 0; i < changes.Length; i += 1) total += changes[i].Insert.Length;
    for (var i = 0; i < inverse.Length; i += 1) total += inverse[i].Insert.Length;
    return total;
  }

  private static bool IsValidHistory(string value) =>
    value is "merge" or "separate" or "skip";

  private static bool IsValidDirection(string value) =>
    value is "backward" or "forward" or "none";

  private static bool IsValidOrigin(string value) =>
    value is "input" or "command" or "paste" or "drop" or "programmatic" or "external";

  internal sealed class AppliedChanges(
    string Value,
    FsusMarkdownEditorChange[] Inverse,
    bool Changed)
  {
    public string Value { get; } = Value;
    public FsusMarkdownEditorChange[] Inverse { get; } = Inverse;
    public bool Changed { get; } = Changed;
  }

  private sealed class HistoryStep(
    IReadOnlyList<FsusMarkdownEditorChange> changes,
    IReadOnlyList<FsusMarkdownEditorChange> inverse)
  {
    public IReadOnlyList<FsusMarkdownEditorChange> Changes { get; } = changes;
    public IReadOnlyList<FsusMarkdownEditorChange> Inverse { get; } = inverse;
  }

  private sealed class HistoryEntry(
    string beforeValue,
    string? afterValue,
    bool isVerified,
    FsusMarkdownEditorSelection beforeSelection,
    FsusMarkdownEditorSelection afterSelection,
    string history,
    string mergeDirection,
    string origin,
    int retainedUnits,
    List<HistoryStep> steps,
    long timestampMilliseconds)
  {
    private StringBuilder? coalescedForwardInsert;
    private int coalescedForwardFrom = -1;
    private List<string>? coalescedBackwardDeleted;
    private int coalescedBackwardFrom = -1;
    private int coalescedBackwardTo = -1;

    public string BeforeValue { get; } = beforeValue;
    public string? AfterValue { get; set; } = afterValue;
    public bool IsVerified { get; set; } = isVerified;
    public FsusMarkdownEditorSelection BeforeSelection { get; } = beforeSelection;
    public FsusMarkdownEditorSelection AfterSelection { get; set; } = afterSelection;
    public string History { get; } = history;
    public string MergeDirection { get; } = mergeDirection;
    public string Origin { get; } = origin;
    public int RetainedUnits { get; set; } = retainedUnits;
    public List<HistoryStep> Steps { get; } = steps;
    public long TimestampMilliseconds { get; set; } = timestampMilliseconds;

    public bool TryCoalesce(
      FsusMarkdownEditorChange[] changes,
      FsusMarkdownEditorChange[] inverse)
    {
      if (changes.Length != 1 || inverse.Length != 1)
      {
        return false;
      }
      var change = changes[0];
      var inv = inverse[0];

      // Coalesce contiguous pure forward inserts into one HistoryStep.
      if (change.From == change.To && change.Insert.Length > 0 && inv.Insert.Length == 0)
      {
        if (coalescedForwardInsert is not null)
        {
          if (change.From == coalescedForwardFrom + coalescedForwardInsert.Length)
          {
            coalescedForwardInsert.Append(change.Insert);
            return true;
          }
          return false;
        }
        if (coalescedBackwardDeleted is null && Steps.Count > 0)
        {
          var last = Steps[^1];
          if (last.Changes.Count == 1 && last.Inverse.Count == 1)
          {
            var prev = last.Changes[0];
            var prevInv = last.Inverse[0];
            if (prev.From == prev.To &&
              prev.Insert.Length > 0 &&
              prevInv.Insert.Length == 0 &&
              change.From == prev.From + prev.Insert.Length)
            {
              Steps.RemoveAt(Steps.Count - 1);
              coalescedForwardFrom = prev.From;
              coalescedForwardInsert = new StringBuilder(prev.Insert.Length + change.Insert.Length + 16);
              coalescedForwardInsert.Append(prev.Insert);
              coalescedForwardInsert.Append(change.Insert);
              return true;
            }
          }
        }
        return false;
      }

      // Coalesce contiguous pure backward deletes into one HistoryStep.
      if (change.Insert.Length == 0 && change.To > change.From && inv.From == inv.To && inv.Insert.Length > 0)
      {
        if (coalescedBackwardDeleted is not null)
        {
          if (change.To == coalescedBackwardFrom)
          {
            coalescedBackwardFrom = change.From;
            coalescedBackwardDeleted.Add(inv.Insert);
            return true;
          }
          return false;
        }
        if (coalescedForwardInsert is null && Steps.Count > 0)
        {
          var last = Steps[^1];
          if (last.Changes.Count == 1 && last.Inverse.Count == 1)
          {
            var prev = last.Changes[0];
            var prevInv = last.Inverse[0];
            if (prev.Insert.Length == 0 &&
              prev.To > prev.From &&
              prevInv.From == prevInv.To &&
              prevInv.Insert.Length > 0 &&
              change.To == prev.From)
            {
              Steps.RemoveAt(Steps.Count - 1);
              coalescedBackwardFrom = change.From;
              coalescedBackwardTo = prev.To;
              coalescedBackwardDeleted = [prevInv.Insert, inv.Insert];
              return true;
            }
          }
        }
      }
      return false;
    }

    public void MaterializeCoalescedStep()
    {
      if (coalescedForwardInsert is not null)
      {
        var text = coalescedForwardInsert.ToString();
        var from = coalescedForwardFrom;
        Steps.Add(new HistoryStep(
          [new FsusMarkdownEditorChange(from, from, text)],
          [new FsusMarkdownEditorChange(from, from + text.Length, string.Empty)]));
        coalescedForwardInsert = null;
        coalescedForwardFrom = -1;
      }
      else if (coalescedBackwardDeleted is not null)
      {
        var totalLen = 0;
        for (var i = 0; i < coalescedBackwardDeleted.Count; i += 1)
        {
          totalLen += coalescedBackwardDeleted[i].Length;
        }
        var sb = new StringBuilder(totalLen);
        for (var i = coalescedBackwardDeleted.Count - 1; i >= 0; i -= 1)
        {
          sb.Append(coalescedBackwardDeleted[i]);
        }
        var deletedText = sb.ToString();
        var from = coalescedBackwardFrom;
        var to = coalescedBackwardTo;
        Steps.Add(new HistoryStep(
          [new FsusMarkdownEditorChange(from, to, string.Empty)],
          [new FsusMarkdownEditorChange(from, from, deletedText)]));
        coalescedBackwardDeleted = null;
        coalescedBackwardFrom = -1;
        coalescedBackwardTo = -1;
      }
    }
  }
}
