import type { FsusResult } from '@fsusui/core'
import {
  type MarkdownRenderRequest,
  type MarkdownSafeHtml,
} from '../markdown'
import {
  createFsusRuntimeError,
  fsusErr,
  fsusOk,
  isFsusErr,
  markdownErrorToFsusError,
  type MarkdownRuntimeChunkResult,
  type MarkdownRuntimeHtmlResult,
  type MarkdownRuntimeKind,
  type MarkdownRuntimeRenderResult,
  type MarkdownRuntimeSummaryResult,
} from './markdown-result-authority'
import {
  initMarkdownRuntimeModule,
  renderMarkdownPayloadWithRuntime,
} from './markdown-wasm-engine'

const markdownRuntimeUnavailable = () =>
  fsusErr(createFsusRuntimeError('infra', 'markdown_wasm_runtime_unavailable'))

const markdownRuntimeFailure = (error: unknown, phase: string) =>
  fsusErr(markdownErrorToFsusError(error, `markdown_wasm_${phase}_failed`))

const toMarkdownRuntimeResult = <Result>(result: Result | null) =>
  result ? fsusOk(result) : markdownRuntimeUnavailable()

export async function initMarkdownRuntime(): Promise<
  FsusResult<MarkdownRuntimeKind>
> {
  try {
    const result = await initMarkdownRuntimeModule()
    return result.module ? fsusOk(result.engine) : markdownRuntimeUnavailable()
  } catch (error) {
    return markdownRuntimeFailure(error, 'runtime_init')
  }
}

export async function renderMarkdownHtmlWithRuntime(
  request: MarkdownRenderRequest | string,
): Promise<FsusResult<MarkdownRuntimeHtmlResult>> {
  try {
    const result = await renderMarkdownPayloadWithRuntime(request, 'html-only')
    return toMarkdownRuntimeResult(result)
  } catch (error) {
    return markdownRuntimeFailure(error, 'html_render')
  }
}

export async function renderMarkdownSummaryWithRuntime(
  request: MarkdownRenderRequest | string,
): Promise<FsusResult<MarkdownRuntimeSummaryResult>> {
  try {
    const result = await renderMarkdownPayloadWithRuntime(request, 'summary')
    return toMarkdownRuntimeResult(result)
  } catch (error) {
    return markdownRuntimeFailure(error, 'summary_render')
  }
}

export async function renderMarkdownWithRuntime(
  request: MarkdownRenderRequest | string,
): Promise<FsusResult<MarkdownSafeHtml>> {
  const result = await renderMarkdownHtmlWithRuntime(request)
  return isFsusErr(result) ? fsusErr(result.error) : fsusOk(result.value.html)
}

export async function renderMarkdownResultWithRuntime(
  request: MarkdownRenderRequest | string,
): Promise<FsusResult<MarkdownRuntimeRenderResult>> {
  try {
    const result = await renderMarkdownPayloadWithRuntime(request, 'full-result')
    return toMarkdownRuntimeResult(result)
  } catch (error) {
    return markdownRuntimeFailure(error, 'full_render')
  }
}

export async function renderMarkdownChunksWithRuntime(
  request: MarkdownRenderRequest | string,
): Promise<FsusResult<MarkdownRuntimeChunkResult>> {
  try {
    const result = await renderMarkdownPayloadWithRuntime(request, 'chunks')
    return toMarkdownRuntimeResult(result)
  } catch (error) {
    return markdownRuntimeFailure(error, 'chunks_render')
  }
}
