import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rollup } from 'rollup'
import vue from '@vitejs/plugin-vue'
import esbuild from 'esbuild'
import { buildTheme } from './build-theme.mjs'
import { MarkdownHeavyFeatureFrameUrl } from './plugins/markdown-heavy-feature-frame.mjs'

const execFileAsync = promisify(execFile)

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '../../../..')
const vueRoot = path.join(repoRoot, 'vue')
const packagesDir = path.join(vueRoot, 'packages')
const outRoot = path.join(repoRoot, 'dist/fsusui')
const distDir = path.join(outRoot, 'dist')

const workspaceMap = {
  '@ozwasyd/fsusui': path.join(packagesDir, 'fsusui/src/index.ts'),
  '@fsusui/core': path.join(packagesDir, 'core/src/index.ts'),
  '@fsusui/icons': path.join(packagesDir, 'icons/src/index.ts'),
  '@fsusui/motion': path.join(packagesDir, 'motion/src/index.ts'),
  '@fsusui/components': path.join(packagesDir, 'components/src/index.ts'),
  '@fsusui/markdown': path.join(packagesDir, 'markdown/src/index.ts'),
  '@fsusui/wasm': path.join(packagesDir, 'wasm/index.ts'),
}

const externalDeps = new Set([
  'vue',
  '@floating-ui/dom',
  'katex',
  'mermaid',
  'shiki',
  './ep_wasm.mjs',
])

const isExternal = (id) => {
  if (externalDeps.has(id)) return true
  if (id.endsWith('/ep_wasm.mjs') || id.endsWith('markdown-heavy-feature-frame-url')) return true
  for (const dep of externalDeps) {
    if (id.startsWith(`${dep}/`)) return true
  }
  return false
}

const resolveWorkspacePlugin = () => {
  const fileExistsCache = new Map()
  const isExistingFile = (cand) => {
    const cached = fileExistsCache.get(cand)
    if (cached !== undefined) return cached
    let ok = false
    try {
      ok = fs.statSync(cand).isFile()
    } catch {
      ok = false
    }
    fileExistsCache.set(cand, ok)
    return ok
  }
  const workspaceEntries = Object.entries(workspaceMap).map(([pkg, entry]) => [
    `${pkg}/`,
    path.dirname(entry),
  ])
  return {
    name: 'fsusui-workspace-resolve',
    resolveId(source, importer) {
      if (workspaceMap[source]) return workspaceMap[source]
      for (let i = 0; i < workspaceEntries.length; i += 1) {
        const [prefix, dir] = workspaceEntries[i]
        if (source.startsWith(prefix)) {
          const sub = source.slice(prefix.length)
          const base = path.join(dir, sub)
          for (const cand of [base, `${base}.ts`, `${base}.vue`, path.join(base, 'index.ts')]) {
            if (isExistingFile(cand)) return cand
          }
        }
      }
      if (importer && (source.startsWith('.') || source.startsWith('/'))) {
        const base = path.resolve(path.dirname(importer), source)
        for (const cand of [base, `${base}.ts`, `${base}.tsx`, `${base}.vue`, path.join(base, 'index.ts')]) {
          if (isExistingFile(cand)) return cand
        }
      }
      return null
    },
  }
}

const PURE_FACTORY_RE =
  /(^|[^\w$.])(defineComponent|createFsusIcon|createStaticFsusIcon|createFsusUI|buildProps|definePropType|resolveMarkdownEditorLocaleFromLanguage)\s*\(/g
// Freezing an existing object is observable even if the return value is unused.
const PURE_LITERAL_FREEZE_RE = /(^|[^\w$.])(Object\.freeze)\s*\((?=\s*[\[{])/g
const PURE_NEW_RE =
  /(^|[^\w$.])(new\s+(?:Set|Map|WeakMap|WeakSet|Int8Array|Int32Array|Uint8Array|Uint32Array|Float64Array|TextEncoder|TextDecoder|Intl\.Segmenter))\s*\(/g
const LITERAL_SPREAD_RE =
  /\.\.\.\{\s*((?:[A-Za-z_$][\w$]*\s*:\s*(?:"[^"\\]*"|'[^'\\]*'|true|false|null|undefined|-?\d+(?:\.\d+)?)\s*,?\s*)+)\}/g

const canAnnotatePure = (full, offset, prefixLen) => {
  const before = full.slice(Math.max(0, offset - 24), offset + prefixLen)
  return !(
    /\/\*#__PURE__\*\/\s*$/.test(before) ||
    /\bfunction\s+$/.test(before) ||
    /\bimport\b/.test(before) ||
    /\b(?:class|const|let|var)\s+$/.test(before)
  )
}

const pureAnnotationsPlugin = () => ({
  name: 'fsusui-pure-annotations',
  transform(code, id) {
    const cleanId = id.split('?')[0]
    if (!/\.(?:ts|tsx|mts|vue|mjs|js)$/.test(cleanId)) return null
    let next = code
    if (cleanId.endsWith('.vue') && next.includes('...{')) {
      next = next.replace(LITERAL_SPREAD_RE, (_m, inner) => inner.trim().replace(/,\s*$/, ''))
    }
    if (
      next.includes('defineComponent(') ||
      next.includes('createFsusIcon(') ||
      next.includes('createStaticFsusIcon(') ||
      next.includes('createFsusUI(') ||
      next.includes('buildProps(') ||
      next.includes('definePropType(') ||
      next.includes('resolveMarkdownEditorLocaleFromLanguage(')
    ) {
      next = next.replace(PURE_FACTORY_RE, (match, prefix, fn, offset, full) =>
        canAnnotatePure(full, offset, prefix.length) ? `${prefix}/*#__PURE__*/ ${fn}(` : match,
      )
    }
    if (next.includes('Object.freeze(')) {
      next = next.replace(
        PURE_LITERAL_FREEZE_RE,
        (match, prefix, fn, offset, full) =>
          canAnnotatePure(full, offset, prefix.length)
            ? `${prefix}/*#__PURE__*/ ${fn}(`
            : match,
      )
    }
    if (next.includes('new ')) {
      next = next.replace(PURE_NEW_RE, (match, prefix, expr, offset, full) =>
        canAnnotatePure(full, offset, prefix.length) ? `${prefix}/*#__PURE__*/ ${expr}(` : match,
      )
    }
    return next === code ? null : { code: next, map: null }
  },
})

const esbuildTsPlugin = () => ({
  name: 'fsusui-esbuild-ts',
  async transform(code, id) {
    const cleanId = id.split('?')[0]
    if (!/\.(?:ts|tsx|mts)$/.test(cleanId) && !id.includes('lang.ts')) return null
    const loader = cleanId.endsWith('.tsx') ? 'tsx' : 'ts'
    const result = await esbuild.transform(code, {
      loader,
      target: 'es2022',
      format: 'esm',
      sourcemap: false,
    })
    return { code: result.code, map: null }
  },
})

async function buildPureEsm() {
  fs.rmSync(outRoot, { recursive: true, force: true })
  fs.mkdirSync(distDir, { recursive: true })

  const fsusuiSrc = path.join(packagesDir, 'fsusui/src')
  const input = {
    index: path.join(fsusuiSrc, 'index.ts'),
    core: path.join(fsusuiSrc, 'core.ts'),
    icons: path.join(fsusuiSrc, 'icons.ts'),
    motion: path.join(fsusuiSrc, 'motion.ts'),
    theme: path.join(fsusuiSrc, 'theme.ts'),
    locale: path.join(fsusuiSrc, 'locale.ts'),
    result: path.join(fsusuiSrc, 'result.ts'),
  }

  for (const [key, entry] of Object.entries({
    markdown: path.join(fsusuiSrc, 'markdown.ts'),
    wasm: path.join(fsusuiSrc, 'wasm.ts'),
    'render-pipeline': path.join(fsusuiSrc, 'render-pipeline.ts'),
    'perception-challenge': path.join(fsusuiSrc, 'perception-challenge.ts'),
  })) {
    if (fs.existsSync(entry)) input[key] = entry
  }

  const barrelSplitPlugin = () => ({
    name: 'fsusui-barrel-split',
    generateBundle(_options, bundle) {
      for (const [entryFile, facadePrefix] of [
        ['markdown.mjs', 'markdown-pub'],
        ['wasm.mjs', 'wasm-pub'],
      ]) {
        const entry = bundle[entryFile]
        if (!entry || entry.type !== 'chunk') continue
        const exportClauseRe =
          /export\{([^}]+)\}from'\.\/chunks\/([^']+)\.mjs';/g
        const bareImportRe = /import'[^']+';/g
        const facades = []
        let m
        while ((m = exportClauseRe.exec(entry.code)) !== null) {
          facades.push({ specifiers: m[1], target: m[2] })
        }
        if (facades.length === 0) continue
        const remainder = entry.code
          .replace(exportClauseRe, '')
          .replace(bareImportRe, '')
          .trim()
        if (remainder.length !== 0) continue
        const starExports = []
        for (const { specifiers, target } of facades) {
          const facadeFile = `chunks/${facadePrefix}-${target}.mjs`
          this.emitFile({
            type: 'asset',
            fileName: facadeFile,
            source: `export{${specifiers}}from'./${target}.mjs';\n`,
          })
          starExports.push(`export*from'./${facadeFile}';`)
        }
        entry.code = `${starExports.join('')}\n`
      }
    },
  })

  // Launch declaration emit concurrently with Rollup/esbuild/CSS work; writes strictly to dist/types.
  const dtsConfig = path.join(vueRoot, 'tsconfig.dts.json')
  const typesRoot = path.join(distDir, 'types')
  const dtsPromise = fs.existsSync(dtsConfig)
    ? execFileAsync(
        path.join(repoRoot, 'node_modules/.bin/vue-tsc'),
        ['-p', dtsConfig, '--emitDeclarationOnly', '--outDir', typesRoot],
        { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024 },
      )
    : Promise.resolve(null)

  const bundle = await rollup({
    input,
    external: isExternal,
    treeshake: {
      moduleSideEffects: false,
      // Vue 3 reactive refs/proxies and DOM layout getters have property-read
      // side effects (dependency tracking / forced reflow). Do not set
      // propertyReadSideEffects: false or Rollup will strip reactive reads.
      propertyReadSideEffects: true,
    },
    plugins: [
      MarkdownHeavyFeatureFrameUrl({
        assetFileName: 'wasm/markdown-heavy-feature-frame.mjs',
      }),
      resolveWorkspacePlugin(),
      vue({ isProduction: true }),
      esbuildTsPlugin(),
      pureAnnotationsPlugin(),
      barrelSplitPlugin(),
    ],
  })

  const wasmPkgPrefix = `${path.join(packagesDir, 'wasm').replaceAll('\\', '/')}/`
  const markdownPkgPrefix = `${path.join(packagesDir, 'markdown/src').replaceAll('\\', '/')}/`
  const corePkgPrefix = `${path.join(packagesDir, 'core/src').replaceAll('\\', '/')}/`
  const manualChunks = (id) => {
    const norm = id.replaceAll('\\', '/')
    if (norm.startsWith(corePkgPrefix)) {
      const crel = norm.slice(corePkgPrefix.length)
      if (crel.startsWith('render-pipeline/')) return 'render-pipeline-core'
      return 'core-shared'
    }
    if (norm.startsWith(markdownPkgPrefix)) {
      const mrel = norm.slice(markdownPkgPrefix.length)
      if (mrel.startsWith('internal/locale-')) return 'markdown-locale'
      if (mrel.startsWith('markdown-renderer/')) return 'markdown-renderer'
      if (mrel.startsWith('markdown-editor/')) return 'markdown-editor'
      return undefined
    }
    if (!norm.startsWith(wasmPkgPrefix)) return undefined
    const rel = norm.slice(wasmPkgPrefix.length)
    if (rel === 'index.ts') return 'wasm-compute'
    if (
      rel === 'runtime/assets.ts' ||
      rel === 'runtime/emscripten.ts' ||
      rel === 'runtime/utf8.ts'
    ) {
      return 'wasm-loader'
    }
    if (rel === 'markdown-runtime-error.ts') return 'markdown-runtime-error'
    if (rel === 'markdown-feature-output-gateway.ts') {
      return 'markdown-feature-output-gateway'
    }
    if (rel === 'markdown-url.ts') return 'markdown-url'
    if (
      rel === 'markdown.ts' ||
      rel === 'markdown-feature-output-gateway-version.ts' ||
      rel === 'markdown-heavy-feature-activation.ts' ||
      rel === 'runtime/markdown-wasm-engine.ts' ||
      rel === 'runtime/markdown-result-authority.ts' ||
      rel === 'runtime/markdown-feature-activation.ts' ||
      rel === 'runtime/markdown-runtime-entry.ts'
    ) {
      return 'markdown-core-runtime'
    }
    if (rel.startsWith('markdown-heavy-feature-')) {
      return 'markdown-heavy-features'
    }
    if (
      rel === 'markdown-syntax-collect.ts' ||
      rel === 'markdown/syntax-collect.generated.ts'
    ) {
      return 'markdown-syntax-collect'
    }
    if (
      rel === 'markdown-anchor-owners.ts' ||
      rel === 'markdown/anchor-owner.portable.mjs'
    ) {
      return 'markdown-anchor-owners'
    }
    if (
      rel === 'markdown-html-import.ts' ||
      rel === 'markdown-html-convert.ts' ||
      rel === 'markdown-search-model.ts' ||
      rel === 'markdown-search-worker.ts' ||
      rel === 'markdown-replace.ts'
    ) {
      return 'markdown-editor-tools'
    }
    if (
      rel === 'markdown-syntax-identity-mutations.ts' ||
      rel === 'markdown-anchor-mutations.ts' ||
      rel === 'markdown-source-coordinate-threads.ts' ||
      rel === 'markdown-embed-acceptance.ts' ||
      rel === 'markdown-interaction-trace.ts' ||
      rel === 'markdown-projection-acceptance.ts' ||
      rel === 'markdown-projection-mutations.ts' ||
      rel === 'markdown-projection-keystroke-mutations.ts'
    ) {
      return 'markdown-test-mutations'
    }
    if (
      rel === 'markdown-editor-projection.ts' ||
      rel === 'markdown-syntax-identity.ts' ||
      rel === 'markdown-anchor-map.ts' ||
      rel === 'markdown-source-coordinate-map.ts' ||
      rel === 'markdown-directive-syntax.ts' ||
      rel === 'markdown-anchor-grammar.ts' ||
      rel === 'markdown-embed-directive.ts' ||
      rel === 'markdown-embed-provider.ts' ||
      rel === 'markdown-embed-budget.ts' ||
      rel === 'markdown-embed-presentation.ts' ||
      rel === 'markdown-caption-directive.ts' ||
      rel === 'markdown-caption-renderer.ts' ||
      rel === 'markdown-projection-invalidation.ts' ||
      rel === 'markdown-projection-worker.ts' ||
      rel === 'markdown-syntax-consumers.ts'
    ) {
      return 'markdown-projection'
    }
    return undefined
  }

  await bundle.write({
    dir: distDir,
    format: 'esm',
    entryFileNames: '[name].mjs',
    chunkFileNames: 'chunks/[name]-[hash].mjs',
    manualChunks,
    compact: true,
    minifyInternalExports: true,
  })
  await bundle.close()

  // Run single-layer compressed CSS, WASM copy, and self-contained worker builds concurrently
  const stylesDir = path.join(distDir, 'styles')
  const wasmSrcDist = path.join(packagesDir, 'wasm/dist')
  const wasmOutDir = path.join(distDir, 'wasm')
  const wasmAssetFiles = [
    'ep_wasm.wasm',
    'ep_wasm.mjs',
    'markdown_basic.wasm',
    'markdown_basic.js',
    'markdown_simd.wasm',
    'markdown_simd.js',
  ]
  const workersOutDir = path.join(distDir, 'workers')
  fs.mkdirSync(workersOutDir, { recursive: true })
  const workerEntries = [
    {
      source: path.join(
        packagesDir,
        'markdown/src/markdown-renderer/src/markdown-renderer.worker.ts',
      ),
      outFile: path.join(workersOutDir, 'markdown-renderer.worker.mjs'),
    },
    {
      source: path.join(
        packagesDir,
        'markdown/src/markdown-renderer/src/markdown-parser.worker.ts',
      ),
      outFile: path.join(workersOutDir, 'markdown-parser.worker.mjs'),
    },
  ]

  const copyWasmAssets = async () => {
    if (!fs.existsSync(wasmSrcDist)) return
    fs.mkdirSync(wasmOutDir, { recursive: true })
    await Promise.all(
      wasmAssetFiles.map(async (file) => {
        const srcFile = path.join(wasmSrcDist, file)
        if (fs.existsSync(srcFile)) {
          await fs.promises.copyFile(srcFile, path.join(wasmOutDir, file))
        }
      }),
    )
  }

  const [themeRes] = await Promise.all([
    buildTheme(stylesDir),
    copyWasmAssets(),
    ...workerEntries.map((workerEntry) =>
      fs.existsSync(workerEntry.source)
        ? esbuild.build({
            entryPoints: [workerEntry.source],
            outfile: workerEntry.outFile,
            bundle: true,
            format: 'esm',
            platform: 'browser',
            target: 'es2022',
            minify: true,
            sourcemap: false,
            treeShaking: true,
            alias: workspaceMap,
          })
        : Promise.resolve(),
    ),
  ])

  // Rewrite source-relative WASM & worker URLs in emitted ESM bundles to packaged dist/ targets
  const toRelativeUrlSpecifier = (fromFile, targetAbs) => {
    let rel = path.relative(path.dirname(fromFile), targetAbs).replace(/\\/gu, '/')
    if (!rel.startsWith('.')) rel = `./${rel}`
    return rel
  }
  const wasmUrlTargetByName = new Map(
    wasmAssetFiles.map((file) => [file, path.join(wasmOutDir, file)]),
  )
  const workerUrlTargetBySourceName = new Map([
    [
      'markdown-renderer.worker.ts',
      path.join(workersOutDir, 'markdown-renderer.worker.mjs'),
    ],
    [
      'markdown-parser.worker.ts',
      path.join(workersOutDir, 'markdown-parser.worker.mjs'),
    ],
  ])
  const rewriteRuntimeUrlsInDir = (dir) => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        // Leave copied Emscripten runtime glue files in dist/wasm/ untouched here
        if (full === wasmOutDir) continue
        rewriteRuntimeUrlsInDir(full)
        continue
      }
      if (!entry.name.endsWith('.mjs')) continue
      const orig = fs.readFileSync(full, 'utf8')
      let next = orig.replace(
        /new URL\(\s*(['"])\.\.\/dist\/(ep_wasm\.mjs|ep_wasm\.wasm|markdown_basic\.js|markdown_basic\.wasm|markdown_simd\.js|markdown_simd\.wasm)\1\s*,\s*import\.meta\.url\s*\)/gu,
        (_match, quote, fileName) => {
          const target = wasmUrlTargetByName.get(fileName)
          return `new URL(${quote}${toRelativeUrlSpecifier(full, target)}${quote}, import.meta.url)`
        },
      )
      const isWorkerFile = full.startsWith(workersOutDir + path.sep)
      next = next.replace(
        /new URL\(\s*(['"])\.\/(markdown-renderer\.worker\.ts|markdown-parser\.worker\.ts)\1\s*,\s*import\.meta\.url\s*\)/gu,
        (_match, quote, workerFileName) => {
          const target = workerUrlTargetBySourceName.get(workerFileName)
          const relSpec = toRelativeUrlSpecifier(full, target)
          // Prevent Vite's assetsInlineLimit from turning small worker modules into data: URIs
          // (Chromium rejects cross-origin data: URLs in new Worker(...)).
          const suffix = isWorkerFile ? '' : '?no-inline'
          return `new URL(${quote}${relSpec}${suffix}${quote}, import.meta.url)`
        },
      )
      if (next !== orig) {
        fs.writeFileSync(full, next, 'utf8')
      }
    }
  }
  rewriteRuntimeUrlsInDir(distDir)

  // Copy package manifest (stripping internal workspace deps -> bundled ESM)
  const manifest = JSON.parse(
    fs.readFileSync(path.join(packagesDir, 'fsusui/package.json'), 'utf8'),
  )
  const publishedDeps = {}
  for (const [dep, ver] of Object.entries(manifest.dependencies ?? {})) {
    if (!String(ver).startsWith('workspace:')) {
      publishedDeps[dep] = ver
    }
  }
  manifest.dependencies = publishedDeps
  fs.writeFileSync(
    path.join(outRoot, 'package.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  )
  for (const rootDoc of ['README.md', 'LICENSE', 'NOTICE']) {
    const srcDoc = path.join(repoRoot, rootDoc)
    if (fs.existsSync(srcDoc)) {
      fs.copyFileSync(srcDoc, path.join(outRoot, rootDoc))
    }
  }

  // Wait for concurrent vue-tsc declaration emit and rewrite internal workspace specifiers
  if (fs.existsSync(dtsConfig)) {
    const dtsResult = await dtsPromise
    if (dtsResult?.stdout) process.stdout.write(dtsResult.stdout)
    if (dtsResult?.stderr) process.stderr.write(dtsResult.stderr)

    const dtsWorkspaceTargets = {
      '@ozwasyd/fsusui': path.join(typesRoot, 'packages/fsusui/src/index'),
      '@fsusui/core': path.join(typesRoot, 'packages/core/src/index'),
      '@fsusui/icons': path.join(typesRoot, 'packages/icons/src/index'),
      '@fsusui/motion': path.join(typesRoot, 'packages/motion/src/index'),
      '@fsusui/components': path.join(typesRoot, 'packages/components/src/index'),
      '@fsusui/markdown': path.join(typesRoot, 'packages/markdown/src/index'),
      '@fsusui/wasm': path.join(typesRoot, 'packages/wasm/index'),
    }
    const dtsCompiledRules = Object.entries(dtsWorkspaceTargets).map(
      ([pkg, targetBase]) => {
        const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        return {
          targetBase,
          targetDir: path.dirname(targetBase),
          subpathRe: new RegExp(`(['"])${escaped}/([^'"]+)\\1`, 'g'),
          exactRe: new RegExp(`(['"])${escaped}\\1`, 'g'),
        }
      },
    )
    const dtsExistsCache = new Map()
    const cachedExists = (p) => {
      let ok = dtsExistsCache.get(p)
      if (ok === undefined) {
        ok = fs.existsSync(p)
        dtsExistsCache.set(p, ok)
      }
      return ok
    }
    const toRel = (fromFile, targetAbs) => {
      let rel = path.relative(path.dirname(fromFile), targetAbs).replace(/\\/g, '/')
      if (!rel.startsWith('.')) rel = `./${rel}`
      return rel
    }
    const WORKER_DTS_RE = /(['"])\.\/markdown-heavy-feature-frame\.ts\?worker&url\1/g
    const rewriteDtsDir = (dir) => {
      if (!fs.existsSync(dir)) return
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          rewriteDtsDir(full)
          continue
        }
        if (!/\.d\.[cm]?ts$/u.test(entry.name)) continue
        const orig = fs.readFileSync(full, 'utf8')
        let next = orig
        for (let i = 0; i < dtsCompiledRules.length; i += 1) {
          const rule = dtsCompiledRules[i]
          next = next.replace(rule.subpathRe, (_m, q, sub) => {
            const subBase = path.join(rule.targetDir, sub)
            const resolved = cachedExists(`${subBase}.d.ts`)
              ? subBase
              : cachedExists(path.join(subBase, 'index.d.ts'))
                ? path.join(subBase, 'index')
                : subBase
            return `${q}${toRel(full, resolved)}${q}`
          })
          next = next.replace(rule.exactRe, (_m, q) => `${q}${toRel(full, rule.targetBase)}${q}`)
        }
        next = next.replace(WORKER_DTS_RE, '$1./markdown-heavy-feature-frame$1')
        if (next !== orig) fs.writeFileSync(full, next, 'utf8')
      }
    }
    rewriteDtsDir(typesRoot)

    // Emit clean top-level barrel .d.ts entries matching package.json exports
    for (const entryName of Object.keys(input)) {
      const targetRel = `./types/packages/fsusui/src/${entryName}`
      const content =
        entryName === 'index'
          ? `export * from '${targetRel}'\nexport { default } from '${targetRel}'\n`
          : `export * from '${targetRel}'\n`
      fs.writeFileSync(path.join(distDir, `${entryName}.d.ts`), content, 'utf8')
    }

    // Emit global.d.ts for Volar / Vue template global component types
    fs.writeFileSync(
      path.join(distDir, 'global.d.ts'),
      [
        "import type * as Components from './types/packages/components/src/index'",
        "import type { FsusIcon } from './types/packages/icons/src/index'",
        "import type { FsusMarkdownEditor, FsusMarkdownRenderer } from './types/packages/markdown/src/index'",
        '',
        "declare module 'vue' {",
        '  export interface GlobalComponents {',
        '    FsusIcon: typeof FsusIcon',
        '    FsusMarkdownEditor: typeof FsusMarkdownEditor',
        '    FsusMarkdownRenderer: typeof FsusMarkdownRenderer',
        '    FsusButton: typeof Components.FsusButton',
        '    FsusButtonGroup: typeof Components.FsusButtonGroup',
        '    FsusConfigProvider: typeof Components.FsusConfigProvider',
        '    FsusInput: typeof Components.FsusInput',
        '    FsusSelect: typeof Components.FsusSelect',
        '    FsusTable: typeof Components.FsusTable',
        '    FsusDialog: typeof Components.FsusDialog',
        '    FsusDrawer: typeof Components.FsusDrawer',
        '    FsusForm: typeof Components.FsusForm',
        '    FsusFormItem: typeof Components.FsusFormItem',
        '    FsusTooltip: typeof Components.FsusTooltip',
        '    FsusPopover: typeof Components.FsusPopover',
        '    FsusTabs: typeof Components.FsusTabs',
        '    FsusTabPane: typeof Components.FsusTabPane',
        '    FsusTree: typeof Components.FsusTree',
        '    FsusEmptyState: typeof Components.FsusEmptyState',
        '    FsusPageHeader: typeof Components.FsusPageHeader',
        '  }',
        '}',
        '',
        'export {}',
        '',
      ].join('\n'),
      'utf8',
    )
  }

  // Report build footprint
  let totalBytes = 0
  let fileCount = 0
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(p)
      else {
        totalBytes += fs.statSync(p).size
        fileCount += 1
      }
    }
  }
  walk(outRoot)
  console.log(
    `[fsusui/build] Pure-ESM build complete: ${fileCount} files, ${(totalBytes / 1024).toFixed(1)} KB unpacked (CSS: ${themeRes.count} files / ${(themeRes.totalBytes / 1024).toFixed(1)} KB)`,
  )
}

await buildPureEsm()
