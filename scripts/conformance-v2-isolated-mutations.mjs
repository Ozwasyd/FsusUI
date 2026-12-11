#!/usr/bin/env node
import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.resolve(
  root,
  process.argv[2] ?? '.tmp/conformance-v2/isolated-mutations.json',
)
const checkoutRoot = path.join(root, '.tmp/conformance-v2/isolated-worktrees')
fs.mkdirSync(checkoutRoot, { recursive: true })
let checkout = ''
const sha256 = (value) =>
  crypto.createHash('sha256').update(value).digest('hex')
const run = (command, args, cwd = checkout) =>
  spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      CI: '1',
      DOTNET_CLI_TELEMETRY_OPTOUT: '1',
      DOTNET_NOLOGO: '1',
      MSBUILDDISABLENODEREUSE: '1',
    },
  })
const read = (file) => fs.readFileSync(path.join(checkout, file), 'utf8')
const write = (file, value) => {
  const target = path.join(checkout, file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, value)
}
const mutateText = (file, from, to) => {
  const before = read(file)
  if (!before.includes(from))
    throw new Error(`${file}: injection locator missing`)
  write(file, before.replace(from, to))
}
const mutateJson = (file, mutation) => {
  const value = JSON.parse(read(file))
  mutation(value)
  write(file, `${JSON.stringify(value, null, 2)}\n`)
}
const reset = () => {
  const result = run('git', ['reset', '--hard', 'HEAD'])
  if (result.status !== 0) throw new Error(result.stderr || result.stdout)
  run('git', [
    'clean',
    '-fd',
    '-e',
    'vue/packages/icons/src',
    '-e',
    'vue/packages/wasm/dist',
  ])
  fs.mkdirSync(path.join(checkout, '.tmp/conformance-v2'), { recursive: true })
  for (const file of [
    'web-a11y/manifest.json',
    'avalonia.json',
    'alignment.json',
  ]) {
    const source = path.join(root, '.tmp/conformance-v2', file)
    if (!fs.existsSync(source))
      throw new Error(`positive artifact missing: ${file}`)
    const target = path.join(checkout, '.tmp/conformance-v2', file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(source, target)
  }
}
const gate = (subcommand, args) => [
  process.execPath,
  ['scripts/conformance-v2-evidence.mjs', subcommand, ...args],
]
const requestedCaseIds = new Set(
  (process.env.FSUSUI_MUTATION_CASES ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean),
)

const cases = [
  {
    id: 'vue-semantic-tsx-discovery-mutated',
    file: 'scripts/avalonia-vue-public-api-baseline.mjs',
    inject: () =>
      mutateText(
        'scripts/avalonia-vue-public-api-baseline.mjs',
        '(file) => /\\.(ts|tsx|vue)$/.test(file)',
        '(file) => /\\.(ts|vue)$/.test(file)',
      ),
    command: ['pnpm', ['run', 'avalonia:baseline:check']],
    expected: 'fixture TSX widget source identity was not exact',
  },
  {
    id: 'vue-semantic-tsx-options-mutated',
    file: 'scripts/vue-semantic-baseline.mjs',
    inject: () =>
      mutateText(
        'scripts/vue-semantic-baseline.mjs',
        "          if (optionName === 'emits') {",
        "          if (optionName === 'emitsMutation') {",
      ),
    command: ['pnpm', ['run', 'avalonia:baseline:check']],
    expected: 'fixture TSX widget emit submit was not extracted',
  },
  {
    id: 'vue-semantic-component-source-mutated',
    file: 'scripts/vue-semantic-baseline.mjs',
    inject: () =>
      mutateText(
        'scripts/vue-semantic-baseline.mjs',
        "['defineComponent', 'defineOptions'].includes(node.callee.name)",
        "['defineOptions'].includes(node.callee.name)",
      ),
    command: ['pnpm', ['run', 'avalonia:baseline:check']],
    expected: 'fixture TSX widget source identity was not exact',
  },
  {
    id: 'vue-semantic-nested-spread-mutated',
    file: 'scripts/vue-semantic-baseline.mjs',
    inject: () =>
      mutateText(
        'scripts/vue-semantic-baseline.mjs',
        `        if (spreadTarget?.type === 'ObjectExpression') {
          result.push(...this.parseBuildPropsObject(spreadTarget))
        }`,
        `        if (spreadTarget?.type === 'MissingObjectExpression') {
          result.push(...this.parseBuildPropsObject(spreadTarget))
        }`,
      ),
    command: ['pnpm', ['run', 'avalonia:baseline:check']],
    expected: 'fixture TSX widget imported prop label was not extracted',
  },
  {
    id: 'vue-semantic-member-descriptor-mutated',
    file: 'scripts/vue-semantic-baseline.mjs',
    inject: () =>
      mutateText(
        'scripts/vue-semantic-baseline.mjs',
        "    if (valueNode.type === 'ObjectExpression') {",
        "    if (valueNode.type === 'MissingObjectExpression') {",
      ),
    command: ['pnpm', ['run', 'avalonia:baseline:check']],
    expected: 'Avalonia Vue public API baseline is stale',
  },
  {
    id: 'vue-semantic-imported-runtime-constant-mutated',
    file: 'scripts/vue-semantic-baseline.mjs',
    inject: () =>
      mutateText(
        'scripts/vue-semantic-baseline.mjs',
        "if (unwrapped.type === 'Identifier') {",
        "if (unwrapped.type === 'MissingIdentifier') {",
      ),
    command: ['pnpm', ['run', 'avalonia:baseline:check']],
    expected: 'fixture TSX widget imported prop count was not extracted',
  },
  {
    id: 'vue-public-alias-mutated',
    file: 'vue/packages/components/src/primitives/index.ts',
    inject: () =>
      mutateText(
        'vue/packages/components/src/primitives/index.ts',
        'export const FsusSiteHeader = defineComponent({',
        'export const FsusSiteHeaderMutation = defineComponent({',
      ),
    command: ['pnpm', ['run', 'avalonia:baseline:check']],
    expected: 'Avalonia Vue public API baseline is stale',
  },
  {
    id: 'vue-public-directive-mutated',
    file: 'vue/packages/fsusui/src/index.ts',
    inject: () =>
      mutateText(
        'vue/packages/fsusui/src/index.ts',
        "app.directive('fsus-click-outside', vClickOutside)",
        "app.directive('fsus-click-outside-mutation', vClickOutside)",
      ),
    command: ['pnpm', ['run', 'avalonia:baseline:check']],
    expected: 'Avalonia Vue public API baseline is stale',
  },
  {
    id: 'vue-public-service-mutated',
    file: 'vue/packages/components/src/index.ts',
    inject: () =>
      mutateText(
        'vue/packages/components/src/index.ts',
        'FsusLoadingService',
        'FsusLoadingServiceMutation',
      ),
    command: ['pnpm', ['run', 'avalonia:baseline:check']],
    expected: 'Avalonia Vue public API baseline is stale',
  },
  {
    id: 'contract-optional-nullability-mutated',
    file: 'scripts/contract-v2.mjs',
    inject: () =>
      mutateText(
        'scripts/contract-v2.mjs',
        '    } else if (webNullable !== avaloniaNullable) {\n',
        '    } else if (false) {\n',
      ),
    command: ['pnpm', ['run', 'contract-v2:check']],
    expected: 'contract-v2.json drifted from generated output',
  },
  ...[
    [
      'consumer-binding-deleted',
      "  'component-v2.fsus-check-tag': { releaseFamily: 'selection', galleryRoute: 'selection' },\n",
      '',
    ],
    [
      'consumer-binding-route-mutated',
      "  'component-v2.fsus-check-tag': { releaseFamily: 'selection', galleryRoute: 'selection' },",
      "  'component-v2.fsus-check-tag': { releaseFamily: 'selection', galleryRoute: 'button' },",
    ],
    [
      'consumer-binding-release-family-mutated',
      "  'component-v2.fsus-check-tag': { releaseFamily: 'selection', galleryRoute: 'selection' },",
      "  'component-v2.fsus-check-tag': { releaseFamily: 'selection-mutation', galleryRoute: 'selection' },",
    ],
  ].map(([id, from, to]) => ({
    id,
    file: 'scripts/contract-v2.mjs',
    inject: () => mutateText('scripts/contract-v2.mjs', from, to),
    command: ['pnpm', ['run', 'contract-v2:check']],
    expected:
      id === 'consumer-binding-deleted'
        ? 'consumer bindings must bind every exact contract id once'
        : id === 'consumer-binding-release-family-mutated'
          ? 'references unknown release family'
          : 'contract-v2.json drifted from generated output',
  })),
  {
    id: 'stable-readiness-second-scope-authority-mutated',
    file: 'spec/ci/avalonia-stable-readiness.json',
    inject: () =>
      mutateJson('spec/ci/avalonia-stable-readiness.json', (value) => {
        value.releaseScopeFamilies = ['selection']
      }),
    command: ['pnpm', ['run', 'check:avalonia-stable-readiness']],
    expected:
      'Avalonia stable readiness spec must not define a second release scope authority',
  },
  {
    id: 'aot-manual-stable-authority-mutated',
    file: 'scripts/test-avalonia-aot-smoke.mjs',
    inject: () =>
      mutateText(
        'scripts/test-avalonia-aot-smoke.mjs',
        'const stableScenarios = stableFamilies()',
        "const stableScenarios = JSON.parse(readFileSync(path.join(root, 'spec/ci/avalonia-stable-readiness.json'), 'utf8')).releaseScopeFamilies",
      ),
    command: ['pnpm', ['run', 'check:avalonia-aot-smoke']],
    expected:
      'the AOT runner must derive scenarios from the identity-bound alignment',
  },
  {
    id: 'aot-production-authority-bypass-mutated',
    file: 'scripts/avalonia-aot-native.mjs',
    inject: () =>
      mutateText(
        'scripts/avalonia-aot-native.mjs',
        `export const resolveStableConsumerAuthority = (authority = {}) =>
  readStableConsumerAuthority({
    registryPath: authority.registryPath ?? nativeSpec.contractRegistry,
    alignmentPath: authority.alignmentPath ?? nativeSpec.alignmentArtifact,
    expected: authority.expected,
  })`,
        `export const resolveStableConsumerAuthority = (authority = {}) => ({
  releaseScopeFamilies: readJson(authority.registryPath ?? nativeSpec.contractRegistry).consumerBindings.releaseScopeFamilies,
})`,
      ),
    command: ['node', ['--test', 'tests/avalonia-aot-native.test.mjs']],
    expected: 'is not valid JSON',
  },
  {
    id: 'nuget-ordinary-package-hard-block-mutated',
    file: 'scripts/avalonia-stable-readiness-lib.mjs',
    inject: () =>
      mutateText(
        'scripts/avalonia-stable-readiness-lib.mjs',
        '{ stablePublication = false } = {},',
        '{ stablePublication = true } = {},',
      ),
    command: ['node', ['--test', 'tests/conformance-v2-evidence.test.mjs']],
    expected: 'NuGet stable candidate blocked by derived alignment gaps',
  },
  {
    id: 'nuget-stable-publication-flag-removed-mutated',
    file: 'package.json',
    inject: () =>
      mutateJson('package.json', (value) => {
        value.scripts['dotnet:stable-package'] = value.scripts[
          'dotnet:stable-package'
        ].replace(' --stable-publication', '')
      }),
    command: [process.execPath, ['scripts/check-dotnet-matrix-policy.mjs']],
    expected: 'dotnet:stable-package must require explicit stable publication',
  },
  {
    id: 'nuget-package-alignment-producer-removed-mutated',
    file: '.github/workflows/_quality.yml',
    inject: () =>
      mutateText(
        '.github/workflows/_quality.yml',
        '          xvfb-run -a dbus-run-session -- pnpm run conformance:v2\n',
        '',
      ),
    command: [process.execPath, ['scripts/check-dotnet-matrix-policy.mjs']],
    expected:
      'dotnet-package must produce exact Contract V2 alignment before packaging',
  },
  {
    id: 'nuget-caller-alignment-producer-removed-mutated',
    file: '.github/workflows/quality.yml',
    inject: () =>
      mutateText(
        '.github/workflows/quality.yml',
        '    uses: ./.github/workflows/_quality.yml\n',
        '    uses: ./.github/workflows/missing.yml\n',
      ),
    command: [process.execPath, ['scripts/check-dotnet-matrix-policy.mjs']],
    expected:
      'quality.yml package caller must route PRs through _quality.yml and _quality-readiness.yml',
  },
  {
    id: 'nuget-stable-evidence-doc-bypass-mutated',
    file: 'docs/releases/evidence/avalonia-stable/package-audit.md',
    inject: () =>
      mutateText(
        'docs/releases/evidence/avalonia-stable/package-audit.md',
        'pnpm run dotnet:stable-package',
        'node scripts/check-avalonia-nuget-stable.mjs',
      ),
    command: [process.execPath, ['scripts/check-dotnet-matrix-policy.mjs']],
    expected: 'package-audit.md must use the zero-gap stable evidence gate',
  },
  {
    id: 'nuget-dirty-package-input-mutated',
    file: 'dotnet/Directory.Build.props',
    inject: () =>
      mutateText(
        'dotnet/Directory.Build.props',
        'Avalonia package candidate.',
        'Dirty Avalonia package candidate.',
      ),
    command: [process.execPath, ['scripts/check-avalonia-nuget-stable.mjs']],
    expected:
      'Avalonia package inputs must match the exact committed candidate',
  },
  {
    id: 'nuget-alignment-artifact-integrity-mutated',
    file: 'scripts/avalonia-stable-readiness-lib.mjs',
    inject: () =>
      mutateText(
        'scripts/avalonia-stable-readiness-lib.mjs',
        `artifactBytes.length !== binding.artifactBytes ||
    digest(artifactBytes) !== binding.artifactSha256 ||`,
        `false ||
    false ||`,
      ),
    command: ['node', ['--test', 'tests/conformance-v2-evidence.test.mjs']],
    expected: 'Missing expected exception',
  },
  {
    id: 'nuget-publish-block-mutated',
    file: 'scripts/avalonia-stable-readiness-lib.mjs',
    inject: () =>
      mutateText(
        'scripts/avalonia-stable-readiness-lib.mjs',
        'if (!release.releaseReady || alignment.consumers?.nugetStableEligible !== true) {',
        'if (false) {',
      ),
    command: ['node', ['--test', 'tests/conformance-v2-evidence.test.mjs']],
    expected: 'Missing expected exception',
  },
  {
    id: 'consumer-binding-unknown-contract-mutated',
    file: 'spec/components/contracts/v2/contract-v2.json',
    inject: () =>
      mutateJson('spec/components/contracts/v2/contract-v2.json', (value) => {
        value.consumerBindings.byContract['component-v2.fsus-unknown'] = {
          releaseFamily: 'selection',
          galleryRoute: 'selection',
        }
      }),
    command: ['pnpm', ['run', 'contract-v2:check']],
    expected: 'contract-v2.json drifted from generated output',
  },
  ...[
    [
      'gallery-aligned-contract-not-instantiated',
      'case "component-v2.fsus-check-tag":',
      'case "component-v2.fsus-check-tag-missing":',
      'Stable contract component-v2.fsus-check-tag has no exact Gallery implementation',
    ],
    [
      'gallery-aligned-contract-fallback-mutated',
      'panel.Children.Add(new FsusCheckTag',
      'panel.Children.Add(new FsusButton',
      'Assert.Single() Failure',
    ],
  ].map(([id, from, to, expected]) => ({
    id,
    file: 'dotnet/FsusUI.Avalonia.Demo/Gallery/FsusAvaloniaGalleryRegistry.cs',
    inject: () =>
      mutateText(
        'dotnet/FsusUI.Avalonia.Demo/Gallery/FsusAvaloniaGalleryRegistry.cs',
        from,
        to,
      ),
    command: [
      'dotnet',
      [
        'test',
        'dotnet/FsusUI.Avalonia.HeadlessTests/FsusUI.Avalonia.HeadlessTests.csproj',
        '--filter',
        'FullyQualifiedName~StableGalleryRegistryUsesExactGeneratedContractRouteBindings',
      ],
    ],
    expected,
  })),
  {
    id: 'avalonia-semantic-nullability-mutated',
    file: 'dotnet/FsusUI.Avalonia.ApiTool/Program.cs',
    inject: () =>
      mutateText(
        'dotnet/FsusUI.Avalonia.ApiTool/Program.cs',
        '    return type.IsValueType == false;',
        '    return type.IsValueType == true;',
      ),
    command: ['pnpm', ['run', 'avalonia:semantic:check']],
    expected: 'FsusUI.Avalonia.semantic.json drifted',
  },
  {
    id: 'avalonia-semantic-default-mutated',
    file: 'dotnet/FsusUI.Avalonia.ApiTool/SourceSemanticEvaluator.cs',
    inject: () =>
      mutateText(
        'dotnet/FsusUI.Avalonia.ApiTool/SourceSemanticEvaluator.cs',
        '          DefaultKnown = defaultValue.Known,',
        '          DefaultKnown = false,',
      ),
    command: ['pnpm', ['run', 'avalonia:semantic:check']],
    expected: 'defaultKnown',
  },
  {
    id: 'markdown-editor-document-binding-mutated',
    file: 'spec/components/contracts/v2/contract-v2.json',
    inject: () =>
      mutateText(
        'spec/components/contracts/v2/contract-v2.json',
        '"member": "Document"',
        '"member": "DocumentMissing"',
      ),
    command: ['pnpm', ['run', 'contract-v2:check']],
    expected: 'contract-v2.json drifted from generated output',
  },
  {
    id: 'markdown-editor-readonly-binding-mutated',
    file: 'spec/components/contracts/v2/contract-v2.json',
    inject: () =>
      mutateText(
        'spec/components/contracts/v2/contract-v2.json',
        '"member": "IsReadOnly"',
        '"member": "IsReadOnlyMissing"',
      ),
    command: ['pnpm', ['run', 'contract-v2:check']],
    expected: 'contract-v2.json drifted from generated output',
  },
  {
    id: 'markdown-editor-readonly-alternate-mutated',
    file: 'spec/components/contracts/v2/semantic-member-bindings.json',
    inject: () =>
      mutateText(
        'spec/components/contracts/v2/semantic-member-bindings.json',
        '"avalonia": "IsReadOnly"',
        '"avalonia": "IsReadOnlyMissing"',
      ),
    command: ['pnpm', ['run', 'contract-v2:check']],
    expected: 'missing real Avalonia member IsReadOnlyMissing',
  },
  {
    id: 'vue-semantic-scoped-payload-mutated',
    file: 'scripts/vue-semantic-baseline.mjs',
    inject: () =>
      mutateText(
        'scripts/vue-semantic-baseline.mjs',
        '        payload.push({\n          name: property.arg.content,',
        "        payload.push({\n          name: 'mutated-slot-field',",
      ),
    command: ['pnpm', ['run', 'avalonia:baseline:check']],
    expected: 'Avalonia Vue public API baseline is stale',
  },
  {
    id: 'clr-boolean-category-mutated',
    file: 'scripts/contract-v2.mjs',
    inject: () =>
      mutateText(
        'scripts/contract-v2.mjs',
        "  'System.Boolean': 'boolean',",
        "  'System.Boolean': 'unknown',",
      ),
    command: ['pnpm', ['run', 'contract-v2:check']],
    expected: 'contract-v2.json drifted from generated output',
  },
  {
    id: 'check-tag-web-change-order-mutated',
    file: 'vue/packages/components/src/tag/FsusCheckTag.vue',
    inject: () =>
      mutateText(
        'vue/packages/components/src/tag/FsusCheckTag.vue',
        '  emit(\'change\', next)\n  checked.value = next',
        '  checked.value = next',
      ),
    command: [
      'pnpm',
      [
        'exec',
        'vitest',
        'run',
        '--config',
        'vue/vitest.config.ts',
        'vue/packages/components/src/__tests__/phase2-core-and-forms.test.ts',
      ],
    ],
    expected: 'to deeply equal',
  },
  ...[
    [
      'auto-resizer-avalonia-disabled-width-mutated',
      'DisableWidth ? Viewport.Width : viewport.Width',
      'viewport.Width',
    ],
    ['auto-resizer-avalonia-callback-mutated', '    OnResize(next);\n', ''],
    [
      'auto-resizer-avalonia-arrange-mutated',
      '    Resize(finalSize);',
      '    _ = finalSize;',
    ],
  ].map(([id, from, to]) => ({
    id,
    file: 'dotnet/FsusUI.Avalonia/Controls/FsusVirtualizationControls.cs',
    inject: () =>
      mutateText(
        'dotnet/FsusUI.Avalonia/Controls/FsusVirtualizationControls.cs',
        from,
        to,
      ),
    command: [
      'dotnet',
      [
        'test',
        'dotnet/FsusUI.Avalonia.HeadlessTests/FsusUI.Avalonia.HeadlessTests.csproj',
        '--filter',
        'FullyQualifiedName~AutoResizerObservesArrangedViewportAndHonorsDisabledAxes',
      ],
    ],
    expected: 'Assert.',
  })),
  ...[
    [
      'table-v2-typed-data-mutated',
      'dataRow is not null && column is not null',
      'false && dataRow is not null && column is not null',
      'TableV2BindsTypedRowsFixedColumnsAndRealKeyboardScroll',
    ],
    [
      'table-v2-fixed-column-mutated',
      'Columns[colIndex].Fixed != FsusDataTableFixedColumn.None',
      'Columns[colIndex].Fixed == FsusDataTableFixedColumn.None',
      'TableV2BindsTypedRowsFixedColumnsAndRealKeyboardScroll',
    ],
    [
      'table-v2-keyboard-mutated',
      'e.Handled = HandleKeyAsync(e.Key).GetAwaiter().GetResult();',
      'e.Handled = false;',
      'TableV2BindsTypedRowsFixedColumnsAndRealKeyboardScroll',
    ],
    [
      'table-v2-scroll-mutated',
      'realizedColumnStartIndex = ResolveStart(scrollLeft, ColumnWidth, EffectiveColumnCount, realizedColumnCount);',
      'realizedColumnStartIndex = 0;',
      'TableV2BindsTypedRowsFixedColumnsAndRealKeyboardScroll',
    ],
    [
      'table-v2-dynamic-height-mutated',
      'rowSizeIndex.Update(rowIndex, previousHeight, nextHeight);',
      'rowSizeIndex.Update(rowIndex, previousHeight, previousHeight);',
      'TableV2MeasuresDynamicRowsAndRaisesRealScrollCallbacks',
    ],
    [
      'table-v2-scroll-callback-mutated',
      'OnScroll?.Invoke(position);',
      '_ = position;',
      'TableV2MeasuresDynamicRowsAndRaisesRealScrollCallbacks',
    ],
    [
      'table-v2-fixed-data-mutated',
      '      FrozenRowCount,\n      fixedDataList.Count,',
      '      FrozenRowCount,\n      0,',
      'TableV2UsesFixedDataGetterAndExpandedRowCallbacks',
    ],
    [
      'table-v2-data-getter-mutated',
      'DataGetter?.Invoke(context) ??',
      'null ??',
      'TableV2UsesFixedDataGetterAndExpandedRowCallbacks',
    ],
    [
      'table-v2-expanded-callback-mutated',
      '      onExpandedRowsChange(expandedRowKeys.ToSnapshotArray());\n    }\n    return true;',
      '      _ = expandedRowKeys.Count;\n    }\n    return true;',
      'TableV2UsesFixedDataGetterAndExpandedRowCallbacks',
    ],
    [
      'table-v2-viewport-max-height-mutated',
      'Math.Min(ViewportHeight, ViewportMaxHeight ?? double.PositiveInfinity)',
      'ViewportHeight',
      'TableV2MapsViewportGeometryAndCacheToRealLayout',
    ],
    [
      'table-v2-sort-direction-mutated',
      'FsusTableRowSorter.SortStable(dataList, columnKey, direction)',
      'FsusTableRowSorter.SortStable(dataList, columnKey, direction == FsusSortDirection.Ascending ? FsusSortDirection.Descending : direction)',
      'TableV2SortsTypedRowsAndReportsColumnSort',
    ],
    [
      'table-v2-sort-callback-mutated',
      'OnColumnSort?.Invoke(SortBy);',
      '_ = SortBy;',
      'TableV2SortsTypedRowsAndReportsColumnSort',
    ],
    [
      'table-v2-header-region-mutated',
      'headerCellHost.Children.Add(presenter);',
      '_ = presenter;',
      'TableV2RendersBoundedContentRegions',
    ],
    [
      'table-v2-header-index-mutated',
      'new FsusTableV2HeaderContext(headerCells, Columns, headerIndex)',
      'new FsusTableV2HeaderContext(headerCells, Columns, 0)',
      'TableV2ContentRegionsReceiveScopedPayloads',
    ],
    [
      'table-v2-header-array-mutated',
      '      if (headerHeights.Count > 0)\n      {\n        resolvedHeaderHeights',
      '      if (headerHeights.Count > int.MaxValue)\n      {\n        resolvedHeaderHeights',
      'TableV2ContentRegionsReceiveScopedPayloads',
    ],
    [
      'table-v2-row-region-bounds-mutated',
      'for (var ri = 0; ri < realizedRows.Count; ri += 1)\n      {\n        var rowIndex = realizedRows[ri];',
      'for (var ri = 0; ri < rowCount; ri += 1)\n      {\n        var rowIndex = ri;',
      'TableV2RendersBoundedContentRegions',
    ],
    [
      'table-v2-empty-region-mutated',
      'var emptyVisible = rowCount == 0 && EmptyContent is not null;',
      'var emptyVisible = false;',
      'TableV2RendersBoundedContentRegions',
    ],
  ].map(([id, from, to, test]) => ({
    id,
    file: 'dotnet/FsusUI.Avalonia/Controls/FsusVirtualizationControls.cs',
    inject: () =>
      mutateText(
        'dotnet/FsusUI.Avalonia/Controls/FsusVirtualizationControls.cs',
        from,
        to,
      ),
    command: [
      'dotnet',
      [
        'test',
        'dotnet/FsusUI.Avalonia.HeadlessTests/FsusUI.Avalonia.HeadlessTests.csproj',
        '--filter',
        `FullyQualifiedName~${test}`,
      ],
    ],
    expected: 'Assert.',
  })),
  {
    id: 'vue-prop-removed',
    file: 'vue/packages/markdown/src/markdown-editor/src/markdown-editor.ts',
    inject: () =>
      mutateText(
        'vue/packages/markdown/src/markdown-editor/src/markdown-editor.ts',
        '  documentIdentity: {\n    type: definePropType<MarkdownEditorDocumentIdentity>(Object),\n    default: undefined,\n  },\n',
        '',
      ),
    command: [process.execPath, ['scripts/conformance-v2-vue-public-gate.mjs']],
    expected: 'Vue public props drift',
  },
  {
    id: 'vue-event-modified',
    file: 'vue/packages/markdown/src/markdown-editor/src/markdown-editor.ts',
    inject: () =>
      mutateText(
        'vue/packages/markdown/src/markdown-editor/src/markdown-editor.ts',
        '  transaction: (event: MarkdownEditorTransactionEvent) =>',
        '  transactionChanged: (event: MarkdownEditorTransactionEvent) =>',
      ),
    command: [process.execPath, ['scripts/conformance-v2-vue-public-gate.mjs']],
    expected: 'Vue public emits drift',
  },
  {
    id: 'vue-method-modified',
    file: 'vue/packages/markdown/src/markdown-editor/src/markdown-editor.vue',
    inject: () =>
      mutateText(
        'vue/packages/markdown/src/markdown-editor/src/markdown-editor.vue',
        '  applyAttachmentResult,\n  dispatchTransaction,\n',
        '  applyAttachmentResult,\n  dispatchTransactionRemoved: dispatchTransaction,\n',
      ),
    command: [process.execPath, ['scripts/conformance-v2-vue-public-gate.mjs']],
    expected: 'Vue public exposed drift',
  },
  {
    id: 'check-tag-vue-role-mutated',
    file: 'vue/packages/components/src/tag/FsusCheckTag.vue',
    inject: () =>
      mutateText(
        'vue/packages/components/src/tag/FsusCheckTag.vue',
        'role="checkbox"',
        'role="button"',
      ),
    command: [
      'pnpm',
      [
        'exec',
        'vitest',
        'run',
        '--config',
        'vue/vitest.config.ts',
        'vue/packages/components/src/__tests__/phase2-core-and-forms.test.ts',
      ],
    ],
    expected: 'checkbox',
  },
  {
    id: 'check-tag-vue-keyboard-mutated',
    file: 'vue/packages/components/src/tag/FsusCheckTag.vue',
    inject: () =>
      mutateText(
        'vue/packages/components/src/tag/FsusCheckTag.vue',
        '@keydown.space.prevent="toggle"',
        '',
      ),
    command: [
      'pnpm',
      [
        'exec',
        'vitest',
        'run',
        '--config',
        'vue/vitest.config.ts',
        'vue/packages/components/src/__tests__/phase2-core-and-forms.test.ts',
      ],
    ],
    expected: 'to deeply equal',
  },
  {
    id: 'check-tag-avalonia-name-mutated',
    file: 'dotnet/FsusUI.Avalonia/Controls/FsusCheckTag.cs',
    inject: () =>
      mutateText(
        'dotnet/FsusUI.Avalonia/Controls/FsusCheckTag.cs',
        '      change.Property == ContentControl.ContentProperty)',
        '      change.Property == CheckedProperty)',
      ),
    command: [
      'dotnet',
      [
        'test',
        'dotnet/FsusUI.Avalonia.Tests/FsusUI.Avalonia.Tests.csproj',
        '--filter',
        'FullyQualifiedName~FsusCheckTagTests',
      ],
    ],
    expected: 'Assert.Equal() Failure',
  },
  {
    id: 'check-tag-avalonia-keyboard-mutated',
    file: 'dotnet/FsusUI.Avalonia/Controls/FsusCheckTag.cs',
    inject: () =>
      mutateText(
        'dotnet/FsusUI.Avalonia/Controls/FsusCheckTag.cs',
        'e.Key is not (Key.Enter or Key.Space)',
        'e.Key is not Key.Escape',
      ),
    command: [
      'dotnet',
      [
        'test',
        'dotnet/FsusUI.Avalonia.Tests/FsusUI.Avalonia.Tests.csproj',
        '--filter',
        'FullyQualifiedName~FsusCheckTagTests',
      ],
    ],
    expected: 'Assert.Equal() Failure',
  },
  {
    id: 'check-tag-avalonia-event-payload-mutated',
    file: 'dotnet/FsusUI.Avalonia/Controls/FsusCheckTag.cs',
    inject: () =>
      mutateText(
        'dotnet/FsusUI.Avalonia/Controls/FsusCheckTag.cs',
        'new FsusCheckTagValueChangedEventArgs(old, next)',
        'new FsusCheckTagValueChangedEventArgs(old, old)',
      ),
    command: [
      'dotnet',
      [
        'test',
        'dotnet/FsusUI.Avalonia.Tests/FsusUI.Avalonia.Tests.csproj',
        '--filter',
        'FullyQualifiedName~FsusCheckTagTests',
      ],
    ],
    expected: 'Assert.Equal() Failure',
  },
  ...[
    [
      'check-tag-avalonia-focus-ring-mutated',
      'dotnet/FsusUI.Avalonia.Themes/Themes/Controls/CheckTag.axaml',
      'BorderThickness" Value="2"',
      'BorderThickness" Value="0"',
    ],
    [
      'check-tag-avalonia-default-focus-adorner-mutated',
      'dotnet/FsusUI.Avalonia.Themes/Themes/Controls/CheckTag.axaml',
      '    <Setter Property="FocusAdorner" Value="{x:Null}" />\n',
      '',
    ],
    [
      'check-tag-web-motion-mutated',
      'vue/packages/theme/src/components/core.scss',
      'transition-duration: 1ms;',
      'transition-duration: 200ms;',
    ],
  ].map(([id, file, from, to]) => ({
    id,
    file,
    inject: () => mutateText(file, from, to),
    command:
      id === 'check-tag-avalonia-default-focus-adorner-mutated'
        ? ['pnpm', ['run', 'conformance:v2:avalonia']]
        : id === 'check-tag-avalonia-focus-ring-mutated'
          ? [
              'dotnet',
              [
                'test',
                'dotnet/FsusUI.Avalonia.HeadlessTests/FsusUI.Avalonia.HeadlessTests.csproj',
                '--filter',
                'FullyQualifiedName~FsusCheckTagHeadlessTests',
              ],
            ]
          : [
              'pnpm',
              [
                'exec',
                'vitest',
                'run',
                '--config',
                'vue/vitest.config.ts',
                'vue/packages/components/src/__tests__/phase2-core-and-forms.test.ts',
                '-t',
                'keeps FsusCheckTag reduced-motion transition duration bounded at 1ms',
              ],
            ],
    expected:
      id === 'check-tag-avalonia-default-focus-adorner-mutated'
        ? 'rendered focus ring pixels did not match'
        : id === 'check-tag-avalonia-focus-ring-mutated'
          ? 'Assert.Equal() Failure'
          : 'expected',
  })),
  ...[
    ['avalonia-property-removed', 'DocumentIdentityProperty'],
    [
      'avalonia-event-removed',
      'public event EventHandler<FsusMarkdownEditorTransactionEventArgs>? Transaction;',
    ],
    [
      'avalonia-method-removed',
      'public FsusMarkdownEditorDispatchResult DispatchTransaction(',
    ],
    [
      'avalonia-default-nullability-modified',
      'FsusMarkdownDocumentIdentity?> DocumentIdentityProperty',
    ],
    [
      'avalonia-unmapped-public-member',
      'public partial class FsusMarkdownEditor : TemplatedControl\n{',
    ],
  ].map(([id, locator]) => ({
    id,
    file: 'dotnet/FsusUI.Avalonia/Controls/FsusMarkdownEditor.cs',
    inject: () =>
      mutateText(
        'dotnet/FsusUI.Avalonia/Controls/FsusMarkdownEditor.cs',
        locator,
        id === 'avalonia-unmapped-public-member'
          ? `${locator}\n  public string UnmappedMutationMember { get; set; } = string.Empty;`
          : `${locator}Mutation`,
      ),
    command: ['pnpm', ['run', 'avalonia:semantic:check']],
    expected:
      id === 'avalonia-property-removed' ||
      id === 'avalonia-default-nullability-modified'
        ? 'DocumentIdentityProperty'
        : id === 'avalonia-event-removed'
          ? 'CS1585'
          : id === 'avalonia-method-removed'
            ? 'CS1003'
            : 'baseline',
  })),
  ...[
    ['runner-skips-click', 'pointer'],
    ['runner-skips-keyboard', 'keyboard'],
    ['runner-skips-input', 'focus-input'],
  ].map(([id, action]) => ({
    id,
    file: '.tmp/conformance-v2/avalonia.json',
    inject: () =>
      mutateJson('.tmp/conformance-v2/avalonia.json', (value) => {
        value.steps = value.steps.filter((step) => step.action !== action)
      }),
    command: gate('compare', [
      '--web',
      '.tmp/conformance-v2/web-a11y/manifest.json',
      '--avalonia',
      '.tmp/conformance-v2/avalonia.json',
      '--out',
      '.tmp/conformance-v2/mutated-comparison.json',
    ]),
    expected: `required-step.${action}`,
  })),
  ...[
    [
      'focus-drift',
      (value) => (value.steps[1].focusTarget = 'button'),
      'steps.operationResults',
    ],
    [
      'selection-direction-drift',
      (value) =>
        (value.steps[1].observation.actual.selection.direction = 'backward'),
      'steps.operationResults',
    ],
    [
      'revision-drift',
      (value) => (value.steps[1].observation.actual.revision += 1),
      'steps.operationResults',
    ],
    [
      'history-drift',
      (value) => (value.steps[1].observation.actual.history.undoDepth += 1),
      'steps.operationResults',
    ],
    [
      'epoch-drift',
      (value) =>
        (value.steps[1].observation.actual.documentIdentity.epoch += 1),
      'steps.operationResults',
    ],
    [
      'role-drift',
      (value) =>
        (value.browserAccessibility.nodes.find(
          (node) =>
            node.role === 'textbox' &&
            /^(?:markdown\s*源码\s*编辑区|markdown source(?:\s+editor)?|markdown editor source)$/iu.test(
              node.name ?? '',
            ),
        ).role = 'article'),
      'accessibility.nodes markdown textbox missing',
    ],
    [
      'name-value-state-drift',
      (value) =>
        (value.browserAccessibility.nodes.find(
          (node) =>
            node.role === 'textbox' &&
            /^(?:markdown\s*源码\s*编辑区|markdown source(?:\s+editor)?|markdown editor source)$/iu.test(
              node.name ?? '',
            ),
        ).name = 'Fixture name'),
      'web.accessibility.nodes markdown textbox missing',
    ],
    [
      'identity-hash-mismatch',
      (value) => (value.identity.contractHash = 'stale'),
      'identity.contractHash',
    ],
    [
      'checkpoint-mismatch',
      (value) => (value.identity.checkpoint = 'other'),
      'identity.checkpoint',
    ],
    [
      'fixture-only-a11y',
      (value) => (value.browserAccessibility.source = 'dom-attributes'),
      'fixture-only',
    ],
  ].map(([id, mutation, expected]) => ({
    id,
    file: '.tmp/conformance-v2/web-a11y/manifest.json',
    inject: () =>
      mutateJson('.tmp/conformance-v2/web-a11y/manifest.json', mutation),
    command: gate('compare', [
      '--web',
      '.tmp/conformance-v2/web-a11y/manifest.json',
      '--avalonia',
      '.tmp/conformance-v2/avalonia.json',
      '--out',
      '.tmp/conformance-v2/mutated-comparison.json',
    ]),
    expected,
  })),
  ...[
    [
      'check-tag-evidence-pointer-mutated',
      (execution) => (execution.steps[2].observation.passed = false),
      'steps[2] failed',
    ],
    [
      'check-tag-evidence-keyboard-mutated',
      (execution) => (execution.steps[6].observation.passed = false),
      'steps[6] failed',
    ],
    [
      'check-tag-evidence-event-payload-mutated',
      (execution) => (execution.events[0].payload = false),
      'web.events.payload mismatch',
    ],
    [
      'check-tag-evidence-role-mutated',
      (execution) => (execution.accessibility.node.role = 'button'),
      'web.a11y.role mismatch',
    ],
    [
      'check-tag-evidence-name-mutated',
      (execution) => (execution.accessibility.node.name = 'Wrong name'),
      'web.a11y.name mismatch',
    ],
    [
      'check-tag-evidence-checked-mutated',
      (execution) => (execution.state.checked = true),
      'web.state.checked mismatch',
    ],
    [
      'check-tag-evidence-focus-mutated',
      (execution) => (execution.state.focus = null),
      'web.state.focus mismatch',
    ],
    [
      'check-tag-evidence-motion-mutated',
      (execution) => (execution.state.motion.active = true),
      'web.motion.active mismatch',
    ],
    [
      'check-tag-evidence-visual-mutated',
      (execution) =>
        (execution.visual.observation.focusIndicatorVisible = false),
      'visual rendered focused artifact missing',
    ],
    [
      'check-tag-evidence-timing-diagnostic-mutated',
      (execution) => (execution.performance.interactionMilliseconds = -1),
      'CheckTag timing diagnostics: interactionMilliseconds must be finite and nonnegative',
    ],
    [
      'check-tag-evidence-memory-mutated',
      (execution) =>
        (execution.performance.memoryObservation.retainedPerItemStateCount = 1),
      'lifetime evidence failed',
    ],
    [
      'check-tag-evidence-retention-mutated',
      (execution) =>
        (execution.performance.memoryObservation.detachedControlCollected = false),
      'lifetime evidence failed',
    ],
    [
      'check-tag-evidence-checkpoint-mutated',
      (execution) => {
        execution.identity.checkpoint = 'wrong-checkpoint'
        for (const step of execution.steps ?? []) {
          if (step?.binding) step.binding = structuredClone(execution.identity)
        }
        if (execution.performance?.identity) {
          execution.performance.identity = structuredClone(execution.identity)
        }
        if (execution.visual?.identity) {
          execution.visual.identity = structuredClone(execution.identity)
        }
        for (const artifact of execution.accessibility?.artifacts ?? []) {
          if (artifact?.identity) {
            artifact.identity = structuredClone(execution.identity)
          }
        }
      },
      'identity.checkpoint mismatch',
    ],
    [
      'check-tag-evidence-coverage-mutated',
      (execution) =>
        (execution.coverage.executions[
          'scenario.v2.fsus-check-tag.pointer'
        ].real = false),
      'scenario.scenario.v2.fsus-check-tag.pointer metadata-only',
    ],
  ].map(([id, mutation, expected]) => ({
    id,
    file: '.tmp/conformance-v2/web-a11y/manifest.json',
    inject: () =>
      mutateJson('.tmp/conformance-v2/web-a11y/manifest.json', (value) =>
        mutation(value.contractExecutions['component-v2.fsus-check-tag']),
      ),
    command: gate('compare', [
      '--web',
      '.tmp/conformance-v2/web-a11y/manifest.json',
      '--avalonia',
      '.tmp/conformance-v2/avalonia.json',
      '--out',
      '.tmp/conformance-v2/mutated-comparison.json',
    ]),
    expected,
  })),
  ...[
    [
      'required-coverage-missing',
      { requiredMembers: ['selection'], memberScenarios: {}, executions: {} },
      'coverage.member.selection',
    ],
    [
      'metadata-only-counted',
      {
        requiredMembers: ['document'],
        memberScenarios: { document: ['generated'] },
        executions: { generated: { real: false } },
      },
      'metadata-only',
    ],
  ].map(([id, value, expected]) => ({
    id,
    file: '.tmp/conformance-v2/mutation-input.json',
    inject: () =>
      write(
        '.tmp/conformance-v2/mutation-input.json',
        `${JSON.stringify(value)}\n`,
      ),
    command: gate('coverage', [
      '--input',
      '.tmp/conformance-v2/mutation-input.json',
    ]),
    expected,
  })),
  ...[
    ['markdown-write-alias', { modes: ['source', 'write'] }, 'write forbidden'],
    [
      'same-source-document-history',
      {
        documents: [
          { source: 'same', identity: 'a' },
          { source: 'same', identity: 'b' },
        ],
        sharedHistory: true,
      },
      'history isolation',
    ],
    [
      'crlf-normalized-offset',
      { source: 'a\r\nb', offsetSpace: 'normalized' },
      'CRLF',
    ],
    ['dom-source-mapping', { sourceMappingOwner: 'DOM' }, 'used DOM'],
    [
      'synthetic-ime-as-native',
      { nativeIme: { synthetic: true } },
      'is synthetic',
    ],
  ].map(([id, value, expected]) => ({
    id,
    file: '.tmp/conformance-v2/mutation-input.json',
    inject: () =>
      write(
        '.tmp/conformance-v2/mutation-input.json',
        `${JSON.stringify(value)}\n`,
      ),
    command: gate('markdown', [
      '--input',
      '.tmp/conformance-v2/mutation-input.json',
    ]),
    expected,
  })),
  {
    id: 'partial-enters-stable',
    file: '.tmp/conformance-v2/alignment.json',
    inject: () =>
      mutateJson('.tmp/conformance-v2/alignment.json', (value) => {
        const partial = value.statuses.find(
          (entry) => entry.status === 'partial',
        )
        value.stable.push(partial.id)
      }),
    command: gate('readiness', [
      '--alignment',
      '.tmp/conformance-v2/alignment.json',
      '--contract',
      'spec/components/contracts/v2/contract-v2.json',
    ]),
    expected: 'is partial',
  },
  {
    id: 'override-governance-missing',
    file: '.tmp/conformance-v2/mutation-input.json',
    inject: () =>
      write(
        '.tmp/conformance-v2/mutation-input.json',
        `${JSON.stringify({ field: 'state.value', reason: 'platform', owner: 'conformance', testPolicy: 'exact' })}\n`,
      ),
    command: gate('override', [
      '--input',
      '.tmp/conformance-v2/mutation-input.json',
    ]),
    expected: 'reviewPolicy',
  },
]

const selectedCases = requestedCaseIds.size
  ? cases.filter((entry) => requestedCaseIds.has(entry.id))
  : cases
if (selectedCases.length !== (requestedCaseIds.size || cases.length)) {
  const selectedIds = new Set(selectedCases.map((entry) => entry.id))
  const missing = [...requestedCaseIds].filter((id) => !selectedIds.has(id))
  throw new Error(`unknown mutation cases: ${missing.join(', ')}`)
}

const requestedWorkers = Number(process.env.FSUSUI_MUTATION_WORKERS)
const defaultWorkerCount = Math.max(
  1,
  Math.min(
    3,
    Math.max(1, (os.availableParallelism?.() ?? os.cpus().length ?? 2) - 1),
  ),
)
const workerCount =
  process.env.FSUSUI_MUTATION_WORKER === '1' || selectedCases.length <= 4
    ? 1
    : Math.max(
        1,
        Math.min(
          selectedCases.length,
          Number.isInteger(requestedWorkers) && requestedWorkers > 0
            ? requestedWorkers
            : defaultWorkerCount,
        ),
      )

function seedPreparedTestArtifacts(targetCheckout) {
  const prebuiltDirs = ['vue/packages/wasm/dist']
  const allExist = prebuiltDirs.every((relativeDir) =>
    fs.existsSync(path.join(root, relativeDir)),
  )
  if (!allExist) return false
  for (const relativeDir of prebuiltDirs) {
    fs.cpSync(
      path.join(root, relativeDir),
      path.join(targetCheckout, relativeDir),
      { recursive: true },
    )
  }
  const verify = spawnSync('pnpm', ['run', 'check:test-artifacts-ready'], {
    cwd: targetCheckout,
    encoding: 'utf8',
    env: { ...process.env, CI: '1' },
  })
  return verify.status === 0
}

if (workerCount > 1) {
  const shardDir = fs.mkdtempSync(path.join(checkoutRoot, 'shards-'))
  try {
    const shards = Array.from({ length: workerCount }, () => [])
    selectedCases.forEach((entry, index) => {
      shards[index % workerCount].push(entry.id)
    })
    console.log(
      `[conformance-v2:mutations] running ${selectedCases.length} isolated mutation cases across ${workerCount} parallel clones`,
    )
    const workerReceipts = await Promise.all(
      shards.map(
        (caseIds, shardIndex) =>
          new Promise((resolve, reject) => {
            const shardOut = path.join(shardDir, `shard-${shardIndex}.json`)
            const chunks = []
            const child = spawn(
              process.execPath,
              [fileURLToPath(import.meta.url), shardOut],
              {
                cwd: root,
                env: {
                  ...process.env,
                  FSUSUI_MUTATION_WORKER: '1',
                  FSUSUI_MUTATION_CASES: caseIds.join(','),
                },
                stdio: ['ignore', 'pipe', 'pipe'],
              },
            )
            child.stdout.on('data', (chunk) => chunks.push(chunk))
            child.stderr.on('data', (chunk) => chunks.push(chunk))
            child.once('error', reject)
            child.once('close', (status) => {
              const output = Buffer.concat(chunks).toString('utf8').trim()
              if (output) {
                console.log(
                  `[conformance-v2:mutations][worker-${shardIndex + 1}] ${output}`,
                )
              }
              if (fs.existsSync(shardOut)) {
                resolve({
                  status: status ?? 1,
                  receipt: JSON.parse(fs.readFileSync(shardOut, 'utf8')),
                })
                return
              }
              reject(
                new Error(
                  `mutation worker ${shardIndex + 1} exited ${status ?? -1} without receipt:\n${output}`,
                ),
              )
            })
          }),
      ),
    )
    const resultById = new Map()
    let positiveCandidate = ''
    for (const worker of workerReceipts) {
      if (!positiveCandidate && worker.receipt.positiveCandidate) {
        positiveCandidate = worker.receipt.positiveCandidate
      }
      for (const entry of worker.receipt.results ?? []) {
        resultById.set(entry.id, entry)
      }
    }
    const results = selectedCases.map((entry) => {
      const result = resultById.get(entry.id)
      if (!result) throw new Error(`missing mutation result for ${entry.id}`)
      return result
    })
    const survivors = results.filter((entry) => !entry.killed)
    const receipt = {
      schema: 'fsusui.conformance-isolated-mutations.v2',
      checkout: { kind: 'git-shared-clone', source: root },
      selection: requestedCaseIds.size ? [...requestedCaseIds].sort() : 'all',
      positiveCandidate,
      verdict: survivors.length === 0 ? 'pass' : 'fail',
      results,
    }
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, `${JSON.stringify(receipt, null, 2)}\n`)
    if (survivors.length) {
      throw new Error(
        `mutation survivors: ${survivors.map((entry) => entry.id).join(', ')}`,
      )
    }
    console.log(`isolated mutations passed: ${results.length}/${results.length}`)
  } finally {
    fs.rmSync(shardDir, { recursive: true, force: true })
  }
} else {
  checkout = fs.mkdtempSync(path.join(checkoutRoot, 'checkout-'))
  try {
    const clone = spawnSync(
      'git',
      ['clone', '--shared', '--no-hardlinks', root, checkout],
      {
        encoding: 'utf8',
      },
    )
    if (clone.status !== 0) throw new Error(clone.stderr || clone.stdout)
    // Reuse the package store, not the source checkout's workspace links.
    // With the hoisted linker those links resolve back to the source tree,
    // bypassing the clone's generated artifacts and potentially its mutations.
    const installed = run('pnpm', ['install', '--offline', '--frozen-lockfile'])
    if (installed.status !== 0) {
      throw new Error(
        `clone dependency installation failed: ${installed.stderr || installed.stdout || installed.error}`,
      )
    }
    if (!seedPreparedTestArtifacts(checkout)) {
      const prepared = spawnSync('pnpm', ['run', 'prepare:test-artifacts'], {
        cwd: checkout,
        encoding: 'utf8',
        env: { ...process.env, CI: '1' },
      })
      if (prepared.status !== 0) {
        throw new Error(
          `clone test artifacts failed: ${prepared.stderr || prepared.stdout}`,
        )
      }
    }
    const results = []
    for (const entry of selectedCases) {
      reset()
      entry.inject()
      const diff = run('git', ['diff', '--no-ext-diff', '--', entry.file])
      const [command, args] = entry.command
      const result = run(command, args)
      const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
      const killed = result.status !== 0 && output.includes(entry.expected)
      results.push({
        id: entry.id,
        injectedChange: diff.stdout || `${entry.file} created`,
        expectedGate: `${command} ${args.join(' ')}`,
        actualError: output.trim(),
        exitCode: result.status,
        artifactDigest: sha256(`${diff.stdout}\n${output}`),
        killed,
      })
    }
    const survivors = results.filter((entry) => !entry.killed)
    const receipt = {
      schema: 'fsusui.conformance-isolated-mutations.v2',
      checkout: { kind: 'git-shared-clone', source: root },
      selection: requestedCaseIds.size ? [...requestedCaseIds].sort() : 'all',
      positiveCandidate: run('git', ['rev-parse', 'HEAD']).stdout.trim(),
      verdict: survivors.length === 0 ? 'pass' : 'fail',
      results,
    }
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, `${JSON.stringify(receipt, null, 2)}\n`)
    if (survivors.length) {
      throw new Error(
        `mutation survivors: ${survivors.map((entry) => entry.id).join(', ')}`,
      )
    }
    console.log(`isolated mutations passed: ${results.length}/${results.length}`)
  } finally {
    fs.rmSync(checkout, { recursive: true, force: true })
  }
}
