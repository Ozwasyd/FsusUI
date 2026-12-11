using System.Buffers;
using System.Runtime.CompilerServices;
using static FsusUI.Avalonia.Controls.FsusMarkdownInputHelpers;

namespace FsusUI.Avalonia.Controls;

/// <summary>
/// One projection node consumed by the pair-input predicates. Mirrors the Web
/// <c>MarkdownStableProjection</c> node fields the resolver actually reads:
/// <c>kind</c> and <c>rawRange</c>. Offsets are UTF-16 code-unit offsets, the
/// same unit JavaScript strings and C# strings both use, so Web-frozen vector
/// offsets index C# strings directly.
/// </summary>
public sealed record FsusMarkdownPairInputNode(string Kind, FsusMarkdownSourceRange RawRange);

/// <summary>
/// Input for <see cref="FsusMarkdownEditorPairInput.Resolve"/>. Mirrors the Web
/// <c>resolveMarkdownPairInput</c> input object from
/// <c>vue/packages/components/markdown-editor/src/markdown-editor-pair-input.ts</c>.
/// When <see cref="Nodes"/> is null the resolver derives them from
/// <see cref="Source"/> with an internal scanner mirroring the Web predicates.
/// </summary>
public sealed record FsusMarkdownPairInputContext(
  string Source,
  FsusMarkdownEditorSelection Selection,
  string? Inserted = null,
  string? Key = null,
  bool Composing = false,
  bool Readonly = false,
  string? Mode = null,
  IReadOnlyList<FsusMarkdownPairInputNode>? Nodes = null);

/// <summary>
/// Output of <see cref="FsusMarkdownEditorPairInput.Resolve"/>. Mirrors the Web
/// <c>MarkdownPairInputPlan</c>: <c>action</c>, <c>transaction</c> (null on
/// passthrough), and the optional <c>rejected</c> reason.
/// </summary>
public sealed record FsusMarkdownPairInputPlan(
  string Action,
  FsusMarkdownEditorTransaction? Transaction,
  string? Rejected = null);

/// <summary>
/// Native port of the Web smart-pair input resolver
/// (<c>resolveMarkdownPairInput</c> in
/// <c>vue/packages/components/markdown-editor/src/markdown-editor-pair-input.ts</c>).
/// Equivalence is pinned by the frozen <c>pairInput</c> vectors in
/// <c>spec/avalonia/markdown-editor-input-vectors.json</c>.
/// </summary>
public static class FsusMarkdownEditorPairInput
{
  private static readonly SearchValues<char> FenceChars = SearchValues.Create('`', '~');
  private static readonly ConditionalWeakTable<string, DerivedPairCache> DerivedNodeCache = new();
  private static readonly FsusMarkdownPairInputPlan PassthroughPlan = new("passthrough", null);
  private static readonly FsusMarkdownPairInputPlan ComposingRejectedPlan = new("passthrough", null, "composition-active");
  private static readonly FsusMarkdownPairInputPlan ReadonlyRejectedPlan = new("passthrough", null, "readonly");
  private static readonly FsusMarkdownPairInputPlan PreviewRejectedPlan = new("passthrough", null, "preview");
  private static readonly FsusMarkdownPairInputPlan DisabledContextPlan = new("passthrough", null, "disabled-context");

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static bool TryGetClose(char open, out char close)
  {
    switch (open)
    {
      case '(': close = ')'; return true;
      case '[': close = ']'; return true;
      case '{': close = '}'; return true;
      case '"': close = '"'; return true;
      case '\'': close = '\''; return true;
      case '`': close = '`'; return true;
      case '*': close = '*'; return true;
      case '_': close = '_'; return true;
      default: close = '\0'; return false;
    }
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static bool IsCloseChar(char c) =>
    c is ')' or ']' or '}' or '"' or '\'' or '`' or '*' or '_';

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static bool IsPairChar(char c) =>
    c is '(' or ')' or '[' or ']' or '{' or '}' or '"' or '\'' or '`' or '*' or '_';

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static string PairString(char open, char close) => open switch
  {
    '(' => "()",
    '[' => "[]",
    '{' => "{}",
    '"' => "\"\"",
    '\'' => "''",
    '`' => "``",
    '*' => "**",
    '_' => "__",
    _ => string.Concat(open, close),
  };

  /// <summary>
  /// Resolves one keystroke against the smart-pair contract, in the exact
  /// rejection order of the Web resolver: composing, readonly, preview mode,
  /// disabled context, then delete-pair / insert-fence / link-destination /
  /// apostrophe / skip-close / wrap / insert-pair / passthrough.
  /// </summary>
  public static FsusMarkdownPairInputPlan Resolve(FsusMarkdownPairInputContext context)
  {
    ArgumentNullException.ThrowIfNull(context);
    ArgumentNullException.ThrowIfNull(context.Source);
    ArgumentNullException.ThrowIfNull(context.Selection);
    var source = context.Source;
    var start = context.Selection.Start;
    var end = context.Selection.End;
    var collapsed = start == end;

    if (context.Composing)
    {
      return ComposingRejectedPlan;
    }
    if (context.Readonly)
    {
      return ReadonlyRejectedPlan;
    }
    if (context.Mode == "preview")
    {
      return PreviewRejectedPlan;
    }

    var isBackspace = context.Key == "backspace";
    var inserted = context.Inserted;
    if (!isBackspace &&
      (string.IsNullOrEmpty(inserted) || inserted.Length != 1 || !IsPairChar(inserted[0])))
    {
      return PassthroughPlan;
    }

    var isDerived = context.Nodes is null;
    var nodes = isDerived ? GetOrDeriveNodes(source, start) : context.Nodes!;

    if ((isDerived ? ContextDisablesPairingSorted(nodes, start) : ContextDisablesPairing(nodes, start)) ||
      IsEscaped(source, start))
    {
      return DisabledContextPlan;
    }

    if (isBackspace && collapsed && start > 0 && start < source.Length)
    {
      if (TryGetClose(source[start - 1], out var pairedClose) && pairedClose == source[start])
      {
        return new("delete-pair", TransactionOf(start - 1, start + 1, string.Empty, start - 1));
      }
    }

    if (string.IsNullOrEmpty(inserted))
    {
      return PassthroughPlan;
    }

    var ch = inserted[0];
    if (ch == '`' && collapsed)
    {
      var (lineStart, lineEnd) = LineBoundsAt(source, start);
      if (source.AsSpan(lineStart, start - lineStart).SequenceEqual("``") &&
        source.AsSpan(lineStart, lineEnd - lineStart).Trim().SequenceEqual("``"))
      {
        return new("insert-fence", TransactionOf(start, end, "`\n\n```", start + 2));
      }
    }

    if (ch == '(' && collapsed && start > 0 && source[start - 1] == ']')
    {
      if (isDerived ? InsideLinkDestinationSorted(nodes, source, start) : InsideLinkDestination(nodes, source, start))
      {
        return DisabledContextPlan;
      }
      return new("insert-pair", TransactionOf(start, end, "()", start + 1));
    }

    if (isDerived ? InsideLinkDestinationSorted(nodes, source, start) : InsideLinkDestination(nodes, source, start))
    {
      return DisabledContextPlan;
    }

    if (ch == '\'' && collapsed && start > 0 && IsWordChar(source[start - 1]))
    {
      return PassthroughPlan;
    }

    if (IsCloseChar(ch) &&
      collapsed &&
      start < source.Length &&
      source[start] == ch)
    {
      return new("skip-close", TransactionOf(start, start, string.Empty, start + 1));
    }

    if (TryGetClose(ch, out var close))
    {
      if (!collapsed)
      {
        var selectedLen = end - start;
        var wrapped = string.Create(selectedLen + 2, (source, start, selectedLen, ch, close), static (dest, state) =>
        {
          dest[0] = state.ch;
          state.source.AsSpan(state.start, state.selectedLen).CopyTo(dest[1..]);
          dest[^1] = state.close;
        });
        return new(
          "wrap",
          TransactionOf(
            start,
            end,
            wrapped,
            start + 1,
            end + 1,
            context.Selection.Direction));
      }
      return new("insert-pair", TransactionOf(start, end, PairString(ch, close), start + 1));
    }

    return PassthroughPlan;
  }

  private static int LineEndAt(string source, int offset)
  {
    var index = source.IndexOf('\n', Math.Clamp(offset, 0, source.Length));
    return index == -1 ? source.Length : index;
  }

  /// <summary>Mirror of the Web <c>isEscaped</c>.</summary>
  private static bool IsEscaped(string source, int offset)
  {
    var slashes = 0;
    var index = offset - 1;
    while (index >= 0 && source[index] == '\\')
    {
      slashes += 1;
      index -= 1;
    }
    return (slashes & 1) == 1;
  }

  /// <summary>
  /// Mirror of the Web <c>isWordChar</c> regex <c>/[0-9A-Za-z\u00c0-\u024f]/</c>.
  /// The Web applies it to a single UTF-16 code unit; C# <see cref="char"/> is a
  /// UTF-16 code unit too, so surrogate halves fall outside every range exactly
  /// as they do in JavaScript.
  /// </summary>
  private static bool IsWordChar(char value) =>
    value is >= '0' and <= '9'
      or >= 'A' and <= 'Z'
      or >= 'a' and <= 'z'
      or >= '\u00c0' and <= '\u024f';

  /// <summary>Mirror of the Web <c>contextDisablesPairing</c>.</summary>
  private static bool ContextDisablesPairing(
    IReadOnlyList<FsusMarkdownPairInputNode> nodes,
    int offset)
  {
    for (var i = 0; i < nodes.Count; i += 1)
    {
      var node = nodes[i];
      if (node.RawRange.Start <= offset &&
        offset <= node.RawRange.End &&
        (node.Kind == "code" || node.Kind == "malformed"))
      {
        return true;
      }
    }
    return false;
  }

  /// <summary>Mirror of the Web <c>insideLinkDestination</c>.</summary>
  private static bool InsideLinkDestination(
    IReadOnlyList<FsusMarkdownPairInputNode> nodes,
    string source,
    int offset)
  {
    for (var i = 0; i < nodes.Count; i += 1)
    {
      var node = nodes[i];
      if (node.Kind != "link" && node.Kind != "image")
      {
        continue;
      }
      if (offset < node.RawRange.Start || offset > node.RawRange.End)
      {
        continue;
      }
      var sliceStart = Math.Clamp(node.RawRange.Start, 0, source.Length);
      var sliceEnd = Math.Clamp(offset, sliceStart, source.Length);
      if (source.AsSpan(sliceStart, sliceEnd - sliceStart).Contains("](", StringComparison.Ordinal))
      {
        return true;
      }
    }
    return false;
  }

  private sealed class DerivedPairCache(int scannedThrough, FsusMarkdownPairInputNode[] nodes)
  {
    public readonly int ScannedThrough = scannedThrough;
    public readonly FsusMarkdownPairInputNode[] Nodes = nodes;
  }

  private static IReadOnlyList<FsusMarkdownPairInputNode> GetOrDeriveNodes(string source, int targetOffset)
  {
    if (source.Length >= 256)
    {
      if (DerivedNodeCache.TryGetValue(source, out var cached) && targetOffset <= cached.ScannedThrough)
      {
        return cached.Nodes;
      }
      var derived = DeriveAllNodesThrough(source, targetOffset);
      DerivedNodeCache.AddOrUpdate(source, new DerivedPairCache(targetOffset, derived));
      return derived;
    }
    return DeriveAllNodesThrough(source, targetOffset);
  }

  /// <summary>
  /// O(log N) lookup over sorted, non-overlapping derived nodes.
  /// Checks the last node starting at or before <paramref name="offset"/> (and its immediate
  /// predecessor in case two adjacent nodes touch at <paramref name="offset"/>).
  /// </summary>
  private static int LastNodeStartingAtOrBefore(IReadOnlyList<FsusMarkdownPairInputNode> nodes, int offset)
  {
    var lo = 0;
    var hi = nodes.Count;
    while (lo < hi)
    {
      var mid = lo + ((hi - lo) >> 1);
      if (nodes[mid].RawRange.Start <= offset)
      {
        lo = mid + 1;
      }
      else
      {
        hi = mid;
      }
    }
    return lo - 1;
  }

  private static bool ContextDisablesPairingSorted(
    IReadOnlyList<FsusMarkdownPairInputNode> nodes,
    int offset)
  {
    if (nodes.Count == 0)
    {
      return false;
    }
    var idx = LastNodeStartingAtOrBefore(nodes, offset);
    for (var i = idx; i >= 0 && i >= idx - 1; i -= 1)
    {
      var node = nodes[i];
      if (node.RawRange.End < offset)
      {
        break;
      }
      if (node.RawRange.Start <= offset &&
        offset <= node.RawRange.End &&
        (node.Kind == "code" || node.Kind == "malformed"))
      {
        return true;
      }
    }
    return false;
  }

  private static bool InsideLinkDestinationSorted(
    IReadOnlyList<FsusMarkdownPairInputNode> nodes,
    string source,
    int offset)
  {
    if (nodes.Count == 0)
    {
      return false;
    }
    var idx = LastNodeStartingAtOrBefore(nodes, offset);
    for (var i = idx; i >= 0 && i >= idx - 1; i -= 1)
    {
      var node = nodes[i];
      if (node.RawRange.End < offset)
      {
        break;
      }
      if ((node.Kind == "link" || node.Kind == "image") &&
        offset >= node.RawRange.Start &&
        offset <= node.RawRange.End)
      {
        var sliceStart = Math.Clamp(node.RawRange.Start, 0, source.Length);
        var sliceEnd = Math.Clamp(offset, sliceStart, source.Length);
        if (source.AsSpan(sliceStart, sliceEnd - sliceStart).Contains("](", StringComparison.Ordinal))
        {
          return true;
        }
      }
    }
    return false;
  }

  /// <summary>
  /// Derives all sorted, non-overlapping fence and link/image/malformed projection nodes
  /// starting at or before <paramref name="targetOffset"/>.
  /// </summary>
  private static FsusMarkdownPairInputNode[] DeriveAllNodesThrough(string source, int targetOffset)
  {
    var fences = CollectFenceNodes(source, targetOffset);
    var firstBracket = source.IndexOf('[');
    if (firstBracket < 0 || firstBracket > targetOffset)
    {
      return fences.Count == 0 ? [] : [.. fences];
    }

    var links = new List<FsusMarkdownPairInputNode>();
    var fenceCursor = 0;
    var index = firstBracket;
    var noMoreCloseParen = false;
    while (index >= 0 && index <= targetOffset && index < source.Length)
    {
      while (fenceCursor < fences.Count && fences[fenceCursor].RawRange.End <= index)
      {
        fenceCursor += 1;
      }
      if (fenceCursor < fences.Count && index >= fences[fenceCursor].RawRange.Start)
      {
        var nextAfterFence = fences[fenceCursor].RawRange.End;
        index = nextAfterFence <= targetOffset && nextAfterFence < source.Length
          ? source.IndexOf('[', nextAfterFence)
          : -1;
        continue;
      }
      if (IsEscaped(source, index))
      {
        index = index + 1 <= targetOffset && index + 1 < source.Length
          ? source.IndexOf('[', index + 1)
          : -1;
        continue;
      }
      var start = index > 0 && source[index - 1] == '!' && !IsEscaped(source, index - 1)
        ? index - 1
        : index;
      var labelEnd = source.IndexOf(']', index + 1);
      if (labelEnd == -1)
      {
        // No ']' exists anywhere in source[(index + 1)..], so no later '[' can close either.
        break;
      }
      if (labelEnd + 1 >= source.Length || source[labelEnd + 1] != '(')
      {
        index = labelEnd + 1 <= targetOffset && labelEnd + 1 < source.Length
          ? source.IndexOf('[', labelEnd + 1)
          : -1;
        continue;
      }
      var destinationEnd = noMoreCloseParen ? -1 : source.IndexOf(')', labelEnd + 2);
      if (destinationEnd == -1)
      {
        noMoreCloseParen = true;
      }
      var lineEnd = LineEndAt(source, labelEnd + 2);
      if (destinationEnd != -1 && destinationEnd < lineEnd)
      {
        links.Add(new FsusMarkdownPairInputNode(
          start == index ? "link" : "image",
          new FsusMarkdownSourceRange(start, destinationEnd + 1)));
        index = destinationEnd + 1 <= targetOffset && destinationEnd + 1 < source.Length
          ? source.IndexOf('[', destinationEnd + 1)
          : -1;
      }
      else
      {
        links.Add(new FsusMarkdownPairInputNode(
          "malformed",
          new FsusMarkdownSourceRange(start, lineEnd)));
        index = lineEnd + 1 <= targetOffset && lineEnd + 1 < source.Length
          ? source.IndexOf('[', lineEnd + 1)
          : -1;
      }
    }

    if (links.Count == 0)
    {
      return fences.Count == 0 ? [] : [.. fences];
    }
    if (fences.Count == 0)
    {
      return [.. links];
    }

    // Merge two already-sorted, strictly non-overlapping lists in O(F + L).
    var merged = new FsusMarkdownPairInputNode[fences.Count + links.Count];
    var fi = 0;
    var li = 0;
    var mi = 0;
    while (fi < fences.Count && li < links.Count)
    {
      if (fences[fi].RawRange.Start <= links[li].RawRange.Start)
      {
        merged[mi++] = fences[fi++];
      }
      else
      {
        merged[mi++] = links[li++];
      }
    }
    while (fi < fences.Count) merged[mi++] = fences[fi++];
    while (li < links.Count) merged[mi++] = links[li++];
    return merged;
  }

  private static IReadOnlyList<FsusMarkdownPairInputNode> CollectFenceNodes(string source, int targetOffset)
  {
    if (source.Length == 0)
    {
      return Array.Empty<FsusMarkdownPairInputNode>();
    }
    // Search through the end of the line containing targetOffset so leading whitespace
    // before a fence marker on targetOffset's line is never missed.
    var searchLimit = LineEndAt(source, targetOffset);
    if (searchLimit <= 0)
    {
      return Array.Empty<FsusMarkdownPairInputNode>();
    }
    var span = source.AsSpan();
    var firstHit = span[..searchLimit].IndexOfAny(FenceChars);
    if (firstHit < 0)
    {
      return Array.Empty<FsusMarkdownPairInputNode>();
    }

    var fences = new List<FsusMarkdownPairInputNode>();
    var lineStart = 0;
    var openChar = '\0';
    var openCount = 0;
    var openStart = 0;

    while (lineStart < source.Length)
    {
      if (openCount == 0)
      {
        if (lineStart > targetOffset)
        {
          break;
        }
        var searchLen = searchLimit - lineStart;
        if (searchLen <= 0)
        {
          break;
        }
        var rel = lineStart == 0 ? firstHit : span.Slice(lineStart, searchLen).IndexOfAny(FenceChars);
        if (rel < 0)
        {
          break;
        }
        var hit = lineStart + rel;
        var prevNl = hit > lineStart ? span.Slice(lineStart, hit - lineStart).LastIndexOf('\n') : -1;
        var candidateLineStart = prevNl < 0 ? lineStart : lineStart + prevNl + 1;
        if (candidateLineStart > targetOffset)
        {
          break;
        }
        var nextNl = source.IndexOf('\n', hit);
        var candidateLineEnd = nextNl == -1 ? source.Length : nextNl;
        if (span.Slice(candidateLineStart, hit - candidateLineStart).IsWhiteSpace())
        {
          var trimmed = span.Slice(candidateLineStart, candidateLineEnd - candidateLineStart).Trim();
          if (TryReadFenceMarker(trimmed, out var markerChar, out var markerCount))
          {
            openChar = markerChar;
            openCount = markerCount;
            openStart = candidateLineStart;
          }
        }
        if (nextNl == -1)
        {
          break;
        }
        lineStart = nextNl + 1;
      }
      else
      {
        var rel = span[lineStart..].IndexOf(openChar);
        if (rel < 0)
        {
          break;
        }
        var hit = lineStart + rel;
        var prevNl = hit > lineStart ? span.Slice(lineStart, hit - lineStart).LastIndexOf('\n') : -1;
        var candidateLineStart = prevNl < 0 ? lineStart : lineStart + prevNl + 1;
        var nextNl = source.IndexOf('\n', hit);
        var candidateLineEnd = nextNl == -1 ? source.Length : nextNl;
        if (span.Slice(candidateLineStart, hit - candidateLineStart).IsWhiteSpace())
        {
          var trimmed = span.Slice(candidateLineStart, candidateLineEnd - candidateLineStart).Trim();
          if (IsFenceClose(trimmed, openChar, openCount))
          {
            fences.Add(new FsusMarkdownPairInputNode(
              "code",
              new FsusMarkdownSourceRange(openStart, nextNl == -1 ? source.Length : nextNl + 1)));
            openCount = 0;
          }
        }
        if (nextNl == -1)
        {
          break;
        }
        lineStart = nextNl + 1;
      }
    }

    if (openCount > 0)
    {
      fences.Add(new FsusMarkdownPairInputNode(
        "code",
        new FsusMarkdownSourceRange(openStart, source.Length)));
    }
    return fences;
  }

  private static bool TryReadFenceMarker(ReadOnlySpan<char> trimmedLine, out char markerChar, out int count)
  {
    if (trimmedLine.Length < 3 || trimmedLine[0] is not ('`' or '~'))
    {
      markerChar = '\0';
      count = 0;
      return false;
    }
    markerChar = trimmedLine[0];
    count = 0;
    while (count < trimmedLine.Length && trimmedLine[count] == markerChar)
    {
      count += 1;
    }
    if (count >= 3)
    {
      return true;
    }
    markerChar = '\0';
    count = 0;
    return false;
  }

  private static bool IsFenceClose(ReadOnlySpan<char> trimmedLine, char openChar, int openCount)
  {
    if (trimmedLine.Length < openCount)
    {
      return false;
    }
    for (var i = 0; i < trimmedLine.Length; i += 1)
    {
      if (trimmedLine[i] != openChar)
      {
        return false;
      }
    }
    return true;
  }
}
