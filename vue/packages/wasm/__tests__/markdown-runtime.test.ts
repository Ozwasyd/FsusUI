// @vitest-environment jsdom

import { execFile } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { beforeAll, describe, expect, expectTypeOf, it } from 'vitest'
import { reactive, toRaw } from 'vue'
import type {
  MarkdownRenderRequest,
  MarkdownSafeHtml,
  MarkdownSafeRenderResult,
} from '../markdown'
import {
  isMarkdownRuntimeAuthorizedResult,
  renderMarkdownFallbackWithRuntime,
} from '../markdown-runtime'
import {
  getMarkdownXssSource,
  getMarkdownXssSourceAttackFragment,
} from '../../../tests/support/markdown-xss-corpus'

const markdownSource = [
  '# Runtime Profile',
  '',
  'Paragraph with **strong** text and inline math \\(a^2+b^2\\).',
  '',
  getMarkdownXssSourceAttackFragment('mxss-raw-script-basic'),
  '',
  getMarkdownXssSourceAttackFragment('mxss-raw-img-onerror'),
  '',
  getMarkdownXssSourceAttackFragment('mxss-raw-details-ontoggle'),
  '',
  getMarkdownXssSourceAttackFragment('mxss-namespace-svg-script'),
  '',
  [
    'mxss-url-javascript-link',
    'mxss-url-vbscript-link',
    'mxss-url-protocol-relative',
    'mxss-url-data-html',
  ]
    .map(getMarkdownXssSource)
    .join(' '),
  '',
  '```mermaid',
  'flowchart LR;',
  'A --> B;',
  '```',
  '',
  '| A | B |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '```ts',
  'console.log("chunk");',
  '```',
  '',
  '- 属性验证适配器（`AttributeAdapterBase<TAttribute>` 执行层）不会被两端对齐拉开。',
  '',
  '::p',
  'Then `Err(E)` keeps the enum type close to the code sample:',
  '',
  '```rust',
  'pub enum AppError {',
  '  UserNotFound,',
  '}',
  '```',
  '',
  'The following sentence is still part of the same explicit paragraph group.',
  '::',
].join('\n')

const execFileAsync = promisify(execFile)
const testDir = dirname(fileURLToPath(import.meta.url))
const packageDir = resolve(testDir, '..')
const runtimeEntryUrl = pathToFileURL(
  resolve(packageDir, 'dist/index.mjs'),
).href

interface RuntimeProbeResult {
  authority: {
    cloned: boolean
    deeplyImmutable: boolean
    runtime: boolean
  }
  engine: string
  htmlOnly: RuntimeHtmlResult | null
  summary: RuntimeSummaryResult | null
  helper: string | null
  full: RuntimeFullResult | null
  chunks: RuntimeChunkResult | null
  modes: Record<string, RuntimeFullResult | null>
}

interface RuntimeTimings {
  totalMs: number
  readPlaceholdersMs: number
}

interface RuntimeHtmlResult {
  html: string
  normalizedSource: string
  rendererVersion: string
  sourceIdentity: string
  timings: RuntimeTimings
}

interface RuntimeSummaryResult extends RuntimeHtmlResult {
  features: string[]
  metadata: {
    placeholderCount: number
  }
}

interface RuntimeFullResult extends RuntimeSummaryResult {
  placeholders: unknown[]
}

interface RuntimeChunkResult extends RuntimeFullResult {
  chunks: Array<{
    estimatedSize: number
    html: string
    kind: string
    key: string
  }>
}

let probeResult: RuntimeProbeResult

describe('markdown runtime fast paths', () => {
  it('deep-seals authorized results and rejects copied result shapes', () => {
    const result = renderMarkdownFallbackWithRuntime(
      '# Current\n\n```mermaid\nflowchart LR\n```',
    )
    const proxy = reactive(result)
    const originalHtml = result.html

    expect(Reflect.set(result, 'html', '<svg onload=alert(1)>')).toBe(false)
    expect(Reflect.set(proxy, 'html', '<svg onload=alert(1)>')).toBe(false)
    expect(toRaw(proxy)).toBe(result)
    expect(
      result.placeholders[0]
        ? Reflect.set(result.placeholders[0], 'label', 'mutated')
        : true,
    ).toBe(false)
    expect(result.html).toBe(originalHtml)
    expect(Object.isFrozen(result)).toBe(true)
    expect(Object.isFrozen(result.features)).toBe(true)
    expect(Object.isFrozen(result.placeholders)).toBe(true)
    expect(isMarkdownRuntimeAuthorizedResult(result)).toBe(true)
    expect(isMarkdownRuntimeAuthorizedResult({ ...result })).toBe(false)
    expect(isMarkdownRuntimeAuthorizedResult(structuredClone(result))).toBe(
      false,
    )
  })

  it('does not expose the removed raw HTML request field', () => {
    const removedCapability = `allow${'Html'}` as const
    expectTypeOf<MarkdownRenderRequest>().not.toHaveProperty(removedCapability)
    expectTypeOf<string>().not.toMatchTypeOf<MarkdownSafeHtml>()
    expectTypeOf<{
      html: string
    }>().not.toMatchTypeOf<MarkdownSafeRenderResult>()
  })

  beforeAll(async () => {
    const source = JSON.stringify(markdownSource)
    const entry = JSON.stringify(runtimeEntryUrl)
    const script = `
      const wasm = await import(${entry});
      const source = ${source};
      const request = {
        source,
        allowLatex: true,
        allowMermaid: true,
      };
      const unwrap = (result) => {
        if (!result || typeof result !== 'object' || !('ok' in result)) return result;
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      };
      const engine = unwrap(await wasm.initMarkdownRuntime());
      const htmlOnly = unwrap(await wasm.renderMarkdownHtmlWithRuntime(request));
      const summary = unwrap(await wasm.renderMarkdownSummaryWithRuntime(request));
      const helper = unwrap(await wasm.renderMarkdownWithRuntime(request));
      const full = unwrap(await wasm.renderMarkdownResultWithRuntime(request));
      const chunks = unwrap(await wasm.renderMarkdownChunksWithRuntime(request));
      const authority = {
        runtime: wasm.isMarkdownRuntimeAuthorizedResult(full),
        cloned: wasm.isMarkdownRuntimeAuthorizedResult(structuredClone(full)),
        deeplyImmutable: [
          full, full.features, full.placeholders, ...full.placeholders,
          full.metadata, full.timings, chunks, chunks.chunks, ...chunks.chunks,
        ].every((value) => value == null || Object.isFrozen(value)) &&
          Reflect.set(full.metadata, 'placeholderCount', 999) === false &&
          Reflect.set(chunks.chunks[0], 'html', '<svg onload=alert(1)>') === false,
      };
      const modes = {};
      for (const mode of ['article', 'about', 'preview', 'editor']) {
        modes[mode] = unwrap(await wasm.renderMarkdownResultWithRuntime({ ...request, mode }));
      }
      process.stdout.write(JSON.stringify({ authority, engine, htmlOnly, summary, helper, full, chunks, modes }));
    `
    const { stdout } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', script],
      { cwd: packageDir, maxBuffer: 1024 * 1024 * 4 },
    )
    probeResult = JSON.parse(stdout) as RuntimeProbeResult
  })

  it('renders html-only without materializing placeholder payloads', async () => {
    const result = probeResult.htmlOnly

    expect(result).not.toBeNull()
    expect(result?.html).toContain('Runtime Profile')
    expect(result?.html).toContain(
      'class="markdown-renderer__list-item markdown-renderer__list-item--inline-code"',
    )
    expect(result?.html).toContain('data-fsus-paragraph')
    expect(result?.html).toContain(
      'class="markdown-renderer__text markdown-renderer__text--inline-code"',
    )
    expect(result?.html).toMatch(/data-mermaid-width="\d+"/)
    expect(result?.html).toMatch(/data-mermaid-height="\d+"/)
    expect(result?.html).toMatch(
      /<svg class="mermaid"[^>]* width="\d+" height="\d+" preserveAspectRatio="xMidYMid meet"/,
    )
    expect(result?.html).toContain('pub enum AppError')
    expect(result?.html).not.toContain('::p')
    expect(result?.rendererVersion).toContain('markdown-wasm-contract')
    expect(result?.sourceIdentity).toMatch(/^markdown:/)
    expect(result?.timings.totalMs).toBeGreaterThanOrEqual(0)
    expect(result?.timings.readPlaceholdersMs).toBe(0)
    expect(Object.hasOwn(result ?? {}, 'placeholders')).toBe(false)
  })

  it('renders summaries with counts but without full placeholder source arrays', async () => {
    const result = probeResult.summary

    expect(result).not.toBeNull()
    expect(result?.html).toContain('class="markdown-renderer__paragraph"')
    expect(result?.features).toContain('heading')
    expect(result?.features).toContain('mermaid')
    expect(result?.metadata.placeholderCount).toBeGreaterThan(0)
    expect(result?.timings.readPlaceholdersMs).toBe(0)
    expect(Object.hasOwn(result ?? {}, 'placeholders')).toBe(false)
  })

  it('keeps the branded helper compatible while using the html-only path', async () => {
    const html = probeResult.helper

    expect(html).toContain('Runtime Profile')
    expect(html).toContain('data-fsus-paragraph')
  })

  it('keeps every runtime payload on one immutable authority family', () => {
    expect(probeResult.authority).toEqual({
      runtime: true,
      cloned: false,
      deeplyImmutable: true,
    })
    expect(probeResult.summary?.sourceIdentity).toBe(
      probeResult.htmlOnly?.sourceIdentity,
    )
    expect(probeResult.full?.sourceIdentity).toBe(
      probeResult.htmlOnly?.sourceIdentity,
    )
    expect(probeResult.chunks?.sourceIdentity).toBe(
      probeResult.htmlOnly?.sourceIdentity,
    )
  })

  it('fails closed while generating unsafe URL attributes', () => {
    const html = probeResult.full?.html ?? ''
    expect(
      html.match(
        /<a href="#" rel="noopener noreferrer" target="_blank">blocked<\/a>/gu,
      ),
    ).toHaveLength(4)
  })

  it('keeps the full result path available with placeholder details and timings', async () => {
    const result = probeResult.full

    expect(result).not.toBeNull()
    expect(result?.html).toContain('data-fsus-paragraph')
    expect(result?.placeholders.length).toBeGreaterThan(0)
    expect(result?.metadata?.placeholderCount).toBe(result?.placeholders.length)
    expect(result?.timings.readPlaceholdersMs).toBeGreaterThanOrEqual(0)
  })

  it('returns block chunks without changing the rendered html contract', async () => {
    const result = probeResult.chunks

    expect(result).not.toBeNull()
    expect(result?.html).toBe(probeResult.full?.html)
    expect(result?.chunks.length).toBeGreaterThan(4)
    expect(result?.chunks[0]?.kind).toBe('heading')
    expect(result?.chunks.some((chunk) => chunk.kind === 'paragraph')).toBe(
      true,
    )
    expect(result?.chunks.some((chunk) => chunk.kind === 'code')).toBe(true)
    expect(result?.chunks.every((chunk) => chunk.estimatedSize > 0)).toBe(true)
    expect(result?.chunks.map((chunk) => chunk.html).join('')).toBe(
      result?.html,
    )
  })

  it('renders raw HTML as text in every public mode and payload path', () => {
    const results = [
      probeResult.htmlOnly,
      probeResult.summary,
      probeResult.full,
      probeResult.chunks,
      ...Object.values(probeResult.modes),
    ]
    for (const result of results) {
      const template = document.createElement('template')
      template.innerHTML = result?.html ?? ''
      expect(template.content.querySelector('script,img')).toBeNull()
      expect(template.content.textContent).toContain('<script>globalThis.')
      expect(template.content.textContent).toContain('</script>')
      expect(template.content.textContent).toContain('<img src=x onerror=')
      expect(result?.html).toContain(
        '&lt;details open ontoggle=alert(3)&gt;unsafe&lt;/details&gt;',
      )
      expect(result?.html).toContain(
        '&lt;svg&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;/svg&gt;',
      )
      expect(result?.html).not.toContain('<script>')
      expect(result?.html).not.toContain('<img src=x')
      expect(result?.html).not.toContain('<details open')
      expect(result?.html).not.toContain('<svg>')
    }
  })
  it('preserves full LaTeX formulas or falls back cleanly to KaTeX placeholder (#1130) and themes Mermaid SVGs with unique marker IDs (#1131)', async () => {
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
        const runtime = await import(${JSON.stringify(runtimeEntryUrl)});
        const doc = [
          '$$',
          '\\\\int_{0}^{\\\\infty} e^{-x^2}\\\\,dx = \\\\frac{\\\\sqrt{\\\\pi}}{2}',
          '$$',
          '',
          '$$',
          "x' = x + 1",
          '$$',
          '',
          'Inline \\\\(a_1, a_2, a_3\\\\) and \\\\(f(x, y)\\\\).',
          '',
          '\`\`\`mermaid',
          'flowchart LR',
          '  A[Author Draft] --> B[FsusUI Wasm Markdown]',
          '\`\`\`',
          '',
          '\`\`\`mermaid',
          'flowchart LR',
          '  A[Author Draft] --> B[FsusUI Wasm Markdown]',
          '\`\`\`',
        ].join('\\n');
        const full = await runtime.renderMarkdownResultWithRuntime({ source: doc });
        const chunks = await runtime.renderMarkdownChunksWithRuntime({ source: doc });
        console.log(JSON.stringify({
          fullHtml: full.ok ? full.value.html : '',
          chunksHtml: chunks.ok ? chunks.value.chunks.map((c) => c.html).join('') : '',
        }));
        `,
      ],
      { cwd: packageDir, encoding: 'utf8' },
    )
    const { fullHtml, chunksHtml } = JSON.parse(stdout.trim()) as {
      fullHtml: string
      chunksHtml: string
    }

    expect(chunksHtml).toBe(fullHtml)
    expect(fullHtml).toContain('data-latex-rendered="mathml"')
    expect(fullHtml).toContain('<mspace width="0.167em"></mspace>')
    expect(fullHtml).toContain('<mi>dx</mi>')
    expect(fullHtml).toContain('<mfrac>')
    expect(fullHtml).toContain('<msub><mi>a</mi><mn>3</mn></msub>')
    expect(fullHtml).toContain('data-latex-placeholder="true"')
    expect(fullHtml).toContain("x&#39; = x + 1")

    expect(fullHtml).not.toContain('id="arrow"')
    expect(fullHtml).not.toContain('url(#arrow)')
    expect(fullHtml).not.toContain('fill="#ffffff"')
    expect(fullHtml).not.toContain('stroke="#d4d4d8"')
    expect(fullHtml).not.toContain('fill="#18181b"')
    expect(fullHtml).toContain('class="mermaid-node"')
    expect(fullHtml).toContain('class="mermaid-label"')
    expect(fullHtml).toContain('class="mermaid-edge"')
    expect(fullHtml).toContain('class="mermaid-arrow"')

    const markerIds = [
      ...fullHtml.matchAll(/<marker id="(mermaid-arrow-[0-9a-f]{8}-\d+)"/g),
    ].map((match) => match[1])
    expect(markerIds).toHaveLength(2)
    expect(new Set(markerIds).size).toBe(2)
    for (const markerId of markerIds) {
      expect(fullHtml).toContain(`marker-end="url(#${markerId})"`)
    }
  })

  it('renders inline dollar and nested LaTeX across emphasis, links, tables, lists, blockquotes, and footnotes without currency false positives', async () => {
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
        const runtime = await import(${JSON.stringify(runtimeEntryUrl)});
        const doc = [
          'Inline $x^2 + y^2$, inline block $$a + b$$, bold **$a_1 + a_2$**, italic *$a * b$*, paren-italic *\\\\(a * b\\\\)*, under-italic _$x_1 + x_2$_, under-paren _\\\\(x_1 + x_2\\\\)_, strike ~~$c^2$~~.',
          '',
          'Links: [公式 $x^2$](https://example.com/a), [公式 \\\\(y^2\\\\)](https://example.com/b), [数组 $a[0]$](https://example.com/c), [**加粗 $a_1 * b_2$**](https://example.com/d), [参考 $z^2$][r].',
          '',
          '[r]: https://example.com/ref',
          '',
          '> Quote with **$\\\\alpha + \\\\beta$** and \\\\(c_1 + c_2\\\\).',
          '',
          '- List item **\$\\\\mathbb{R}\$** and **\$\\\\mathbb{Z}\$**.',
          '',
          '| Expr | Fraction | Abs |',
          '| --- | --- | --- |',
          '| \\\\(x^2\\\\) | $\\\\frac{a}{b}$ | $|x|$ |',
          '',
          'Currency: Price is $5 and $10, $5+$10, escaped \\\\$x^2\\\\$, code \`$x^2$\`, mixed $5, where $k^2$ holds.',
          '',
          'Footnote ref[^1].',
          '',
          '[^1]: Footnote with **$m^2$**.',
        ].join('\\n');
        const full = await runtime.renderMarkdownResultWithRuntime({ source: doc });
        const chunks = await runtime.renderMarkdownChunksWithRuntime({ source: doc });
        const disabled = await runtime.renderMarkdownResultWithRuntime({
          source: 'Disabled **$x^2$** and \\\\(y^2\\\\).',
          allowLatex: false,
        });
        const projection = runtime.createMarkdownEditorProjection(doc);
        console.log(JSON.stringify({
          fullHtml: full.ok ? full.value.html : '',
          fullFeatures: full.ok ? full.value.features : [],
          chunksHtml: chunks.ok ? chunks.value.chunks.map((c) => c.html).join('') : '',
          disabledHtml: disabled.ok ? disabled.value.html : '',
          latexNodes: projection.nodes
            .filter((node) => node.kind === 'latex')
            .map((node) => ({
              raw: doc.slice(node.rawRange.start, node.rawRange.end),
              parentKind: node.parentRawRange
                ? projection.nodes.find(
                    (p) =>
                      p.rawRange.start === node.parentRawRange.start &&
                      p.rawRange.end === node.parentRawRange.end,
                  )?.kind ?? null
                : null,
            })),
        }));
        `,
      ],
      { cwd: packageDir, encoding: 'utf8' },
    )
    const result = JSON.parse(stdout.trim()) as {
      fullHtml: string
      fullFeatures: string[]
      chunksHtml: string
      disabledHtml: string
      latexNodes: Array<{ raw: string; parentKind: string | null }>
    }

    expect(result.chunksHtml).toBe(result.fullHtml)
    expect(result.fullFeatures).toContain('latex')

    // Emphasis nesting with '*' and '_' inside math must keep outer emphasis intact
    expect(result.fullHtml).toContain(
      '<strong><span class="markdown-renderer__latex" data-latex-rendered="mathml">',
    )
    expect(result.fullHtml).toContain(
      '<em><span class="markdown-renderer__latex" data-latex-rendered="mathml"><math xmlns="http://www.w3.org/1998/Math/MathML"><mrow><mi>a</mi><mo>&#x2217;</mo><mi>b</mi></mrow></math></span></em>',
    )
    expect(result.fullHtml).toContain(
      '<em><span class="markdown-renderer__latex" data-latex-rendered="mathml"><math xmlns="http://www.w3.org/1998/Math/MathML"><mrow><msub><mi>x</mi><mn>1</mn></msub><mo>+</mo><msub><mi>x</mi><mn>2</mn></msub></mrow></math></span></em>',
    )
    expect(result.fullHtml).toContain(
      '<del><span class="markdown-renderer__latex" data-latex-rendered="mathml">',
    )

    // Inline and reference links recursively render nested inline LaTeX
    expect(result.fullHtml).toContain(
      '<a href="https://example.com/a" rel="noopener noreferrer" target="_blank">公式 <span class="markdown-renderer__latex"',
    )
    expect(result.fullHtml).toContain(
      '<a href="https://example.com/b" rel="noopener noreferrer" target="_blank">公式 <span class="markdown-renderer__latex"',
    )
    expect(result.fullHtml).toContain(
      '<a href="https://example.com/c" rel="noopener noreferrer" target="_blank">数组 <span class="markdown-renderer__latex"',
    )
    expect(result.fullHtml).toContain(
      '<a href="https://example.com/d" rel="noopener noreferrer" target="_blank"><strong>加粗 <span class="markdown-renderer__latex"',
    )
    expect(result.fullHtml).toContain(
      '<a href="https://example.com/ref" rel="noopener noreferrer" target="_blank">参考 <span class="markdown-renderer__latex"',
    )

    // Table cells preserve LaTeX backslashes and pipes inside math
    expect(result.fullHtml).toContain(
      '<td><span class="markdown-renderer__latex" data-latex-rendered="mathml"><math xmlns="http://www.w3.org/1998/Math/MathML"><msup><mi>x</mi><mn>2</mn></msup></math></span></td>',
    )
    expect(result.fullHtml).toContain('<mfrac><mrow><mi>a</mi></mrow><mrow><mi>b</mi></mrow></mfrac>')
    expect(result.fullHtml).toContain('<mo>|</mo><mi>x</mi><mo>|</mo>')

    // Complex inline math inside lists falls back cleanly to KaTeX placeholders
    expect(result.fullHtml).toContain('<code class="language-latex">\\mathbb{R}</code>')
    expect(result.fullHtml).toContain('<code class="language-latex">\\mathbb{Z}</code>')

    // Currency, escaped dollars, and inline code remain untouched while trailing math still renders
    expect(result.fullHtml).toContain('Price is $5 and $10, $5+$10, escaped $x^2$, code <code>$x^2$</code>, mixed $5, where <span class="markdown-renderer__latex"')

    // allowLatex: false keeps both $...$ and \(...\) literal
    expect(result.disabledHtml).not.toContain('markdown-renderer__latex')
    expect(result.disabledHtml).toContain('<strong>$x^2$</strong>')
    expect(result.disabledHtml).toContain('\\(y^2\\)')

    // Projection collects nested link, table, list, and footnote inline LaTeX nodes
    const rawLatexNodes = result.latexNodes.map((n) => n.raw)
    expect(rawLatexNodes).toContain('$x^2 + y^2$')
    expect(rawLatexNodes).toContain('$a[0]$')
    expect(rawLatexNodes).toContain('$\\mathbb{R}$')
    expect(rawLatexNodes).toContain('$\\mathbb{Z}$')
    expect(rawLatexNodes).toContain('$m^2$')
    expect(
      result.latexNodes.some((n) => n.raw === '$x^2$' && n.parentKind === 'link'),
    ).toBe(true)
  })
})

describe('Markdown language availability without optional runtime loading', () => {
  it('preserves canonical, alias, unknown, and inherited-name decisions', async () => {
    const { resolveMarkdownCodeLanguageAvailability } =
      await import('../markdown-runtime')
    for (const [input, canonical, available] of [
      [undefined, 'text', true],
      ['', 'text', true],
      [' text ', 'text', true],
      ['bash', 'bash', true],
      ['c#', 'c#', true],
      ['cs', 'c#', true],
      ['csharp', 'c#', true],
      ['javascript', 'js', true],
      ['js', 'js', true],
      ['typescript', 'ts', true],
      ['ts', 'ts', true],
      ['shell', 'bash', true],
      ['sh', 'bash', true],
      ['unknown-language', 'text', false],
      ['constructor', 'text', false],
      ['__proto__', 'text', false],
    ] as const) {
      expect(resolveMarkdownCodeLanguageAvailability(input)).toEqual({
        available,
        canonical,
        fallback: available ? 'none' : 'plain',
        info: input ?? '',
      })
    }
  })
})
