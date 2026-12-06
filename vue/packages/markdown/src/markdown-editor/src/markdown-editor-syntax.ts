import {
  createMarkdownEditorProjection,
  stabilizeMarkdownEditorProjection,
  type MarkdownDocumentIdentity,
  type MarkdownStableProjection,
  type MarkdownStableSyntaxNode,
} from '@fsusui/wasm/markdown-runtime'

export const resolveMarkdownEditorProjection = (
  source: string,
  identity: MarkdownDocumentIdentity,
  projection?: MarkdownStableProjection,
) =>
  projection ??
  stabilizeMarkdownEditorProjection(
    createMarkdownEditorProjection(source),
    identity,
  )

export const findNarrowestMarkdownSyntaxNode = (
  nodes: readonly MarkdownStableSyntaxNode[],
  matches: (node: MarkdownStableSyntaxNode) => boolean,
): MarkdownStableSyntaxNode | null => {
  let best: MarkdownStableSyntaxNode | null = null
  let bestSpan = Infinity
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]!
    if (!matches(node)) continue
    const span = node.rawRange.end - node.rawRange.start
    if (
      best === null ||
      span < bestSpan ||
      (span === bestSpan && node.id.localeCompare(best.id) < 0)
    ) {
      best = node
      bestSpan = span
    }
  }
  return best
}
