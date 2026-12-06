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

    var nodes = context.Nodes ?? DeriveNodes(source, start);

    if (ContextDisablesPairing(nodes, start) || IsEscaped(source, start))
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
      if (InsideLinkDestination(nodes, source, start))
      {
        return DisabledContextPlan;
      }
      return new("insert-pair", TransactionOf(start, end, "()", start + 1));
    }

    if (InsideLinkDestination(nodes, source, start))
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

  /// <summary>
  /// Derives the projection nodes the Web resolver reads (kind + rawRange) when
  /// no native projection is supplied. Stops once scanning passes <paramref name="targetOffset"/>
  /// because no node starting after <paramref name="targetOffset"/> can cover it.
  /// </summary>
  private static IReadOnlyList<FsusMarkdownPairInputNode> DeriveNodes(string source, int targetOffset)
  {
    var fences = CollectFenceNodes(source, targetOffset);
    var firstBracket = source.IndexOf('[');
    if (firstBracket < 0 || firstBracket > targetOffset)
    {
      return fences;
    }

    var nodes = fences.Count == 0
      ? new List<FsusMarkdownPairInputNode>()
      : new List<FsusMarkdownPairInputNode>(fences);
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
        if (destinationEnd + 1 >= targetOffset)
        {
          nodes.Add(new FsusMarkdownPairInputNode(
            start == index ? "link" : "image",
            new FsusMarkdownSourceRange(start, destinationEnd + 1)));
        }
        index = destinationEnd + 1 <= targetOffset && destinationEnd + 1 < source.Length
          ? source.IndexOf('[', destinationEnd + 1)
          : -1;
      }
      else
      {
        if (lineEnd >= targetOffset)
        {
          nodes.Add(new FsusMarkdownPairInputNode(
            "malformed",
            new FsusMarkdownSourceRange(start, lineEnd)));
        }
        index = lineEnd + 1 <= targetOffset && lineEnd + 1 < source.Length
          ? source.IndexOf('[', lineEnd + 1)
          : -1;
      }
    }
    return nodes;
  }

  private static IReadOnlyList<FsusMarkdownPairInputNode> CollectFenceNodes(string source, int targetOffset)
  {
    var searchLen = Math.Min(source.Length, targetOffset + 1);
    if (searchLen <= 0 || source.AsSpan(0, searchLen).IndexOfAny(FenceChars) < 0)
    {
      return Array.Empty<FsusMarkdownPairInputNode>();
    }
    var fences = new List<FsusMarkdownPairInputNode>();
    var lineStart = 0;
    var openChar = '\0';
    var openCount = 0;
    var openStart = 0;
    while (lineStart <= source.Length)
    {
      if (openCount == 0 && lineStart > targetOffset)
      {
        break;
      }
      var newline = lineStart < source.Length ? source.IndexOf('\n', lineStart) : -1;
      var lineEnd = newline == -1 ? source.Length : newline;
      var trimmed = source.AsSpan(lineStart, lineEnd - lineStart).Trim();
      if (openCount == 0)
      {
        if (TryReadFenceMarker(trimmed, out var markerChar, out var markerCount))
        {
          openChar = markerChar;
          openCount = markerCount;
          openStart = lineStart;
        }
      }
      else if (IsFenceClose(trimmed, openChar, openCount))
      {
        fences.Add(new FsusMarkdownPairInputNode(
          "code",
          new FsusMarkdownSourceRange(openStart, newline == -1 ? source.Length : newline + 1)));
        openCount = 0;
      }
      if (newline == -1)
      {
        break;
      }
      lineStart = newline + 1;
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
