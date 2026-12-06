import { defineComponent, h, type PropType, type VNode } from 'vue'
import { addUnit, getByPath } from '@fsusui/core'
import {
  FsusIconCaretBottom,
  FsusIconCaretRight,
  FsusIconFilter,
  FsusIconSortDown,
  FsusIconSortUp,
} from '@fsusui/icons'

const stopEventPropagation = (e: MouseEvent) => e.stopPropagation()
import { resolveCellSpan, resolveColumnWidthPx } from './column-model'
import type {
  FsusSortOrder,
  FsusTableColumnDef,
  FsusTableSpanMethod,
  TableFixedOffsets,
  TableFlatRow,
  TableHeaderCell,
  TableVisibleSlice,
} from './types'

export const getStickyStyleForColumn = (
  col: FsusTableColumnDef,
  columnWidths: Record<string, number>,
  fixedOffsets: TableFixedOffsets,
): Record<string, string | undefined> => {
  const widthPx = resolveColumnWidthPx(col, columnWidths)
  const style: Record<string, string | undefined> = {
    width: widthPx !== undefined ? `${widthPx}px` : addUnit(col.width),
    minWidth: col.minWidth ? `${col.minWidth}px` : undefined,
    textAlign: col.align ?? 'left',
  }
  if (col.fixed === 'left') {
    style.position = 'sticky'
    style.left = `${fixedOffsets.leftMap.get(col.key) ?? 0}px`
  } else if (col.fixed === 'right') {
    style.position = 'sticky'
    style.right = `${fixedOffsets.rightMap.get(col.key) ?? 0}px`
  }
  return style
}

export const getFixedDataAttrs = (col: FsusTableColumnDef, fixedOffsets: TableFixedOffsets) => ({
  'data-fixed': col.fixed,
  'data-fixed-edge':
    col.fixed === 'left' && col.key === fixedOffsets.lastLeftKey
      ? 'left'
      : col.fixed === 'right' && col.key === fixedOffsets.firstRightKey
        ? 'right'
        : undefined,
})

export interface RenderTableHeaderContext {
  headerRows: TableHeaderCell[][]
  expandable: boolean
  selectable: boolean
  resizable: boolean
  allSelected: boolean
  sortKey: string
  sortOrder: FsusSortOrder
  activeFilters: Record<string, unknown[]>
  draftFilters: Record<string, unknown[]>
  openFilterKey: string | null
  columnWidths: Record<string, number>
  fixedOffsets: TableFixedOffsets
  t: (path: string) => string
  onToggleAll: () => void
  onToggleSort: (col: FsusTableColumnDef) => void
  onToggleFilterPopover: (col: FsusTableColumnDef, event: MouseEvent) => void
  onToggleDraftFilterValue: (col: FsusTableColumnDef, val: unknown) => void
  onResetFilter: (col: FsusTableColumnDef) => void
  onApplyFilter: (col: FsusTableColumnDef) => void
  onStartResize: (col: FsusTableColumnDef, event: PointerEvent) => void
}

export const renderTableHeader = (ctx: RenderTableHeaderContext): VNode =>
  h(
    'thead',
    { class: 'fsus-table__head' },
    ctx.headerRows.map((rowCells, depthIdx) =>
      h('tr', { key: `h-${depthIdx}` }, [
        depthIdx === 0 && ctx.expandable
          ? h('th', {
              class: 'fsus-table__th fsus-table__expand-cell',
              rowspan: ctx.headerRows.length,
              'aria-label': 'Expand',
            })
          : null,
        depthIdx === 0 && ctx.selectable
          ? h(
              'th',
              {
                class: 'fsus-table__th fsus-table__check-cell',
                rowspan: ctx.headerRows.length,
              },
              [
                h('input', {
                  type: 'checkbox',
                  checked: ctx.allSelected,
                  'aria-label': ctx.t('table.selectAll'),
                  onChange: ctx.onToggleAll,
                }),
              ],
            )
          : null,
        ...rowCells.map(({ col, colspan, rowspan, isLeaf }) => {
          const activeSort = isLeaf && ctx.sortKey === (col.prop ?? col.key)
          const hasFilter = isLeaf && Boolean(col.filters?.length)
          const filterActive = (ctx.activeFilters[col.key]?.length ?? 0) > 0
          const canResize = isLeaf && (col.resizable ?? ctx.resizable)
          return h(
            'th',
            {
              key: `${depthIdx}-${col.key}`,
              class: 'fsus-table__th',
              colspan: colspan > 1 ? colspan : undefined,
              rowspan: rowspan > 1 ? rowspan : undefined,
              style: isLeaf
                ? getStickyStyleForColumn(col, ctx.columnWidths, ctx.fixedOffsets)
                : { textAlign: col.align ?? 'center' },
              ...(isLeaf ? getFixedDataAttrs(col, ctx.fixedOffsets) : {}),
              'data-sortable': isLeaf && col.sortable ? '' : undefined,
              'data-filtered': filterActive ? '' : undefined,
              'aria-sort': activeSort
                ? ctx.sortOrder === 'asc'
                  ? 'ascending'
                  : 'descending'
                : undefined,
              onClick: () => isLeaf && ctx.onToggleSort(col),
            },
            [
              h('span', { class: 'fsus-table__th-inner' }, [
                h('span', { class: 'fsus-table__th-label' }, col.label),
                isLeaf && col.sortable
                  ? h(activeSort && ctx.sortOrder === 'desc' ? FsusIconSortDown : FsusIconSortUp, {
                      size: 12,
                      class: 'fsus-table__sort-icon',
                    })
                  : null,
                hasFilter
                  ? h(
                      'button',
                      {
                        type: 'button',
                        class: 'fsus-table__filter-trigger',
                        'aria-label': `Filter ${col.label}`,
                        'aria-expanded': ctx.openFilterKey === col.key ? 'true' : 'false',
                        'data-active': filterActive ? '' : undefined,
                        onClick: (e: MouseEvent) => ctx.onToggleFilterPopover(col, e),
                      },
                      [h(FsusIconFilter, { size: 12 })],
                    )
                  : null,
              ]),
              hasFilter && ctx.openFilterKey === col.key
                ? h(
                    'div',
                    {
                      class: 'fsus-table__filter-panel',
                      role: 'dialog',
                      'aria-label': `${col.label} filters`,
                      onClick: stopEventPropagation,
                    },
                    [
                      h(
                        'div',
                        { class: 'fsus-table__filter-list' },
                        (() => {
                          const draftSet = new Set(ctx.draftFilters[col.key] ?? [])
                          return col.filters!.map((opt) => {
                            const checked = draftSet.has(opt.value)
                            return h(
                              'label',
                              { key: String(opt.value), class: 'fsus-table__filter-item' },
                              [
                                h('input', {
                                  type: col.filterMultiple === false ? 'radio' : 'checkbox',
                                  checked,
                                  onChange: () => ctx.onToggleDraftFilterValue(col, opt.value),
                                }),
                                h('span', opt.text),
                              ],
                            )
                          })
                        })(),
                      ),
                      h('div', { class: 'fsus-table__filter-actions' }, [
                        h(
                          'button',
                          {
                            type: 'button',
                            class: 'fsus-table__filter-btn',
                            onClick: () => ctx.onResetFilter(col),
                          },
                          ctx.t('table.filterReset'),
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            class: 'fsus-table__filter-btn',
                            'data-primary': '',
                            onClick: () => ctx.onApplyFilter(col),
                          },
                          ctx.t('table.filterConfirm'),
                        ),
                      ]),
                    ],
                  )
                : null,
              canResize
                ? h('span', {
                    class: 'fsus-table__resize-handle',
                    role: 'separator',
                    'aria-orientation': 'vertical',
                    'aria-label': `Resize ${col.label}`,
                    onPointerdown: (e: PointerEvent) => ctx.onStartResize(col, e),
                    onClick: stopEventPropagation,
                  })
                : null,
            ],
          )
        }),
      ]),
    ),
  )

export interface RenderTableBodyContext {
  columns: FsusTableColumnDef[]
  rows: TableFlatRow[]
  slice: TableVisibleSlice
  totalColCount: number
  expandable: boolean
  selectable: boolean
  hasTreeData: boolean
  treeIndent: number
  selectedSet: Set<string | number>
  expandedSet: Set<string | number>
  columnWidths: Record<string, number>
  fixedOffsets: TableFixedOffsets
  spanMethod?: FsusTableSpanMethod
  emptyContent: VNode[] | string
  getCellSlot: (
    colKey: string,
  ) =>
    | ((scope: {
        row: Record<string, any>
        column: FsusTableColumnDef
        value: unknown
        index: number
      }) => VNode[])
    | undefined
  renderExpandSlot: (scope: { row: Record<string, any>; index: number }) => VNode[] | undefined
  onRowClick: (row: Record<string, any>, realIdx: number) => void
  onToggleExpandRow: (row: Record<string, any>, key: string | number) => void
  onToggleRow: (key: string | number) => void
  onToggleTreeRow: (key: string | number) => void
}

type MemoVNode = VNode & { memo?: unknown[]; cacheIndex?: number }

export interface TableBodyMemoCache {
  colSig: unknown[]
  rows: Map<string, MemoVNode>
  gen: number
}

export const createTableBodyMemoCache = (): TableBodyMemoCache => ({
  colSig: [],
  rows: new Map(),
  gen: 0,
})

const memoArraysEqual = (a: unknown[], b: unknown[]): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (!Object.is(a[i], b[i])) return false
  }
  return true
}

export const renderTableBody = (
  ctx: RenderTableBodyContext,
  memoCache?: TableBodyMemoCache,
): VNode => {
  if (ctx.rows.length === 0) {
    if (memoCache && memoCache.rows.size > 0) memoCache.rows.clear()
    return h('tbody', { class: 'fsus-table__body' }, [
      h('tr', [
        h(
          'td',
          { class: 'fsus-table__empty', colspan: Math.max(ctx.totalColCount, 1) },
          ctx.emptyContent,
        ),
      ]),
    ])
  }

  // Precompute per-column styles, fixed attrs, prop paths, and cell slots ONCE per render (O(C) instead of O(R * C))
  const cols = ctx.columns
  const colCount = cols.length
  const colMeta = new Array<{
    readonly col: FsusTableColumnDef
    readonly style: Record<string, string | undefined>
    readonly dataFixed: string | undefined
    readonly dataFixedEdge: string | undefined
    readonly propKey: string
    readonly simpleProp: boolean
    readonly cellSlot: ReturnType<RenderTableBodyContext['getCellSlot']>
  }>(colCount)
  let hasCustomCellRender = false
  for (let c = 0; c < colCount; c += 1) {
    const col = cols[c]!
    const fixedAttrs = getFixedDataAttrs(col, ctx.fixedOffsets)
    const propKey = col.prop || col.key
    const cellSlot = ctx.getCellSlot(col.key)
    if (cellSlot || col.slotRender || col.formatter) hasCustomCellRender = true
    colMeta[c] = {
      col,
      style: getStickyStyleForColumn(col, ctx.columnWidths, ctx.fixedOffsets),
      dataFixed: fixedAttrs['data-fixed'],
      dataFixedEdge: fixedAttrs['data-fixed-edge'],
      propKey,
      simpleProp: !propKey.includes('.') && !propKey.includes('['),
      cellSlot,
    }
  }

  const canMemoRows = memoCache !== undefined && !hasCustomCellRender && !ctx.spanMethod
  let rowCacheMap: Map<string, MemoVNode> | null = null
  let gen = 0
  let touchedUnique = 0
  if (canMemoRows) {
    const nextColSig: unknown[] = [
      colCount,
      ctx.expandable,
      ctx.selectable,
      ctx.hasTreeData,
      ctx.treeIndent,
      ctx.onRowClick,
      ctx.onToggleExpandRow,
      ctx.onToggleRow,
      ctx.onToggleTreeRow,
    ]
    for (let c = 0; c < colCount; c += 1) {
      const m = colMeta[c]!
      nextColSig.push(
        m.col.key,
        m.col.label,
        m.style.width,
        m.style.minWidth,
        m.style.textAlign,
        m.style.position,
        m.style.left,
        m.style.right,
        m.dataFixed,
        m.dataFixedEdge,
      )
    }
    if (!memoArraysEqual(memoCache.colSig, nextColSig)) {
      memoCache.colSig = nextColSig
      memoCache.rows.clear()
    }
    rowCacheMap = memoCache.rows
    gen = (memoCache.gen += 1)
  } else if (memoCache && memoCache.rows.size > 0) {
    memoCache.rows.clear()
  }

  const children: Array<VNode | null> = []
  if (ctx.slice.topPad > 0) {
    children.push(
      h('tr', { style: { height: `${ctx.slice.topPad}px` }, 'aria-hidden': 'true' }),
    )
  }

  for (let offset = 0; offset < ctx.rows.length; offset += 1) {
    const flatItem = ctx.rows[offset]!
    const realIdx = ctx.slice.start + offset
    const { row, key: rKey, depth, hasChildren, treeExpanded } = flatItem
    const selected = ctx.selectedSet.has(rKey)
    const isExpanded = ctx.expandable && ctx.expandedSet.has(rKey)
    const keyStr = String(rKey)

    let rowVNode: MemoVNode | null = null
    let rowMemo: unknown[] | null = null

    if (canMemoRows && rowCacheMap !== null) {
      const cached = rowCacheMap.get(keyStr)
      if (
        cached !== undefined &&
        cached.el != null &&
        (cached.el as Node).isConnected &&
        cached.memo !== undefined &&
        cached.memo.length === 8 + colCount &&
        Object.is(cached.memo[0], row) &&
        cached.memo[1] === realIdx &&
        Object.is(cached.memo[2], rKey) &&
        cached.memo[3] === selected &&
        cached.memo[4] === isExpanded &&
        cached.memo[5] === depth &&
        cached.memo[6] === hasChildren &&
        cached.memo[7] === treeExpanded
      ) {
        let cellsMatch = true
        for (let colIdx = 0; colIdx < colCount; colIdx += 1) {
          const meta = colMeta[colIdx]!
          const raw = meta.simpleProp ? row[meta.propKey] : getByPath(row, meta.propKey)
          if (!Object.is(cached.memo[8 + colIdx], raw)) {
            cellsMatch = false
            break
          }
        }
        if (cellsMatch) {
          if (cached.cacheIndex !== gen) {
            cached.cacheIndex = gen
            touchedUnique += 1
          }
          rowVNode = cached
        }
      }
      if (rowVNode === null) {
        rowMemo = new Array(8 + colCount)
        rowMemo[0] = row
        rowMemo[1] = realIdx
        rowMemo[2] = rKey
        rowMemo[3] = selected
        rowMemo[4] = isExpanded
        rowMemo[5] = depth
        rowMemo[6] = hasChildren
        rowMemo[7] = treeExpanded
      }
    }

    if (rowVNode === null) {
      const cells: Array<VNode | null> = []
      if (ctx.expandable) {
        cells.push(
          h('td', { class: 'fsus-table__td fsus-table__expand-cell' }, [
            h(
              'button',
              {
                type: 'button',
                class: 'fsus-table__expand-btn',
                'aria-expanded': isExpanded ? 'true' : 'false',
                'aria-label': isExpanded ? 'Collapse row' : 'Expand row',
                onClick: (e: MouseEvent) => {
                  e.stopPropagation()
                  ctx.onToggleExpandRow(row, rKey)
                },
              },
              [h(isExpanded ? FsusIconCaretBottom : FsusIconCaretRight, { size: 12 })],
            ),
          ]),
        )
      }
      if (ctx.selectable) {
        cells.push(
          h('td', { class: 'fsus-table__td fsus-table__check-cell' }, [
            h('input', {
              type: 'checkbox',
              checked: selected,
              onClick: stopEventPropagation,
              onChange: () => ctx.onToggleRow(rKey),
            }),
          ]),
        )
      }

      for (let colIdx = 0; colIdx < colCount; colIdx += 1) {
        const meta = colMeta[colIdx]!
        const col = meta.col
        const span = ctx.spanMethod
          ? resolveCellSpan(ctx.spanMethod, row, col, realIdx, colIdx)
          : undefined
        if (span && (span.rowspan === 0 || span.colspan === 0)) {
          cells.push(null)
          continue
        }
        const raw = meta.simpleProp ? row[meta.propKey] : getByPath(row, meta.propKey)
        if (rowMemo !== null) rowMemo[8 + colIdx] = raw
        let content: (VNode | string)[] | string | undefined
        if (meta.cellSlot) {
          content = meta.cellSlot({ row, column: col, value: raw, index: realIdx })
        } else if (col.slotRender) {
          content = col.slotRender({ row, column: col, value: raw, index: realIdx })
        } else if (col.formatter) {
          content = [col.formatter(row, realIdx)]
        } else {
          content = raw !== undefined && raw !== null ? String(raw) : ''
        }

        const cellChildren =
          colIdx === 0 && (ctx.hasTreeData || depth > 0)
            ? [
                h('span', {
                  class: 'fsus-table__tree-indent',
                  style: { paddingLeft: `${depth * ctx.treeIndent}px` },
                }),
                hasChildren
                  ? h(
                      'button',
                      {
                        type: 'button',
                        class: 'fsus-table__tree-toggle',
                        'aria-expanded': treeExpanded ? 'true' : 'false',
                        'aria-label': treeExpanded
                          ? 'Collapse child rows'
                          : 'Expand child rows',
                        onClick: (e: MouseEvent) => {
                          e.stopPropagation()
                          ctx.onToggleTreeRow(rKey)
                        },
                      },
                      [
                        h(treeExpanded ? FsusIconCaretBottom : FsusIconCaretRight, {
                          size: 12,
                        }),
                      ],
                    )
                  : h('span', { class: 'fsus-table__tree-spacer' }),
                content,
              ]
            : content

        cells.push(
          h(
            'td',
            {
              key: col.key,
              class: 'fsus-table__td',
              'data-label': col.label,
              'data-col-key': col.key,
              rowspan: span && span.rowspan > 1 ? span.rowspan : undefined,
              colspan: span && span.colspan > 1 ? span.colspan : undefined,
              style: meta.style,
              'data-fixed': meta.dataFixed,
              'data-fixed-edge': meta.dataFixedEdge,
            },
            cellChildren,
          ),
        )
      }

      rowVNode = h(
        'tr',
        {
          key: keyStr,
          class: 'fsus-table__row',
          'data-selected': selected ? '' : undefined,
          'data-expanded': isExpanded ? '' : undefined,
          onClick: () => ctx.onRowClick(row, realIdx),
        },
        cells,
      ) as MemoVNode
      if (canMemoRows && rowCacheMap !== null && rowMemo !== null) {
        const prevEntry = rowCacheMap.get(keyStr)
        if (prevEntry === undefined || prevEntry.cacheIndex !== gen) {
          touchedUnique += 1
        }
        rowVNode.memo = rowMemo
        rowVNode.cacheIndex = gen
        rowCacheMap.set(keyStr, rowVNode)
      }
    }

    children.push(rowVNode)

    if (isExpanded) {
      children.push(
        h(
          'tr',
          { key: `${keyStr}-expand`, class: 'fsus-table__expand-row' },
          [
            h(
              'td',
              { class: 'fsus-table__expand-content', colspan: ctx.totalColCount },
              ctx.renderExpandSlot({ row, index: realIdx }),
            ),
          ],
        ),
      )
    }
  }

  if (canMemoRows && rowCacheMap !== null && rowCacheMap.size > touchedUnique) {
    for (const [k, v] of rowCacheMap) {
      if (v.cacheIndex !== gen) rowCacheMap.delete(k)
    }
  }

  if (ctx.slice.bottomPad > 0) {
    children.push(
      h('tr', { style: { height: `${ctx.slice.bottomPad}px` }, 'aria-hidden': 'true' }),
    )
  }

  return h('tbody', { class: 'fsus-table__body' }, children)
}

export interface RenderTableFooterContext {
  columns: FsusTableColumnDef[]
  expandable: boolean
  selectable: boolean
  summaryValues: Array<string | number | VNode>
  columnWidths: Record<string, number>
  fixedOffsets: TableFixedOffsets
}

export const FsusTableHeadSection = defineComponent({
  name: 'FsusTableHeadSection',
  props: {
    renderHead: {
      type: Function as PropType<() => VNode>,
      required: true,
    },
  },
  setup(props) {
    return () => props.renderHead()
  },
})

export const FsusTableBodySection = defineComponent({
  name: 'FsusTableBodySection',
  props: {
    renderBody: {
      type: Function as PropType<(cache: TableBodyMemoCache) => VNode>,
      required: true,
    },
    slotGen: {
      type: Number,
      default: 0,
    },
  },
  setup(props) {
    const memoCache = createTableBodyMemoCache()
    return () => {
      void props.slotGen
      return props.renderBody(memoCache)
    }
  },
})

export const FsusTableFootSection = defineComponent({
  name: 'FsusTableFootSection',
  props: {
    renderFoot: {
      type: Function as PropType<() => VNode | null>,
      required: true,
    },
  },
  setup(props) {
    return () => props.renderFoot()
  },
})

export const renderTableFooter = (ctx: RenderTableFooterContext): VNode =>
  h('tfoot', { class: 'fsus-table__foot' }, [
    h('tr', { class: 'fsus-table__summary-row' }, [
      ctx.expandable ? h('td', { class: 'fsus-table__td fsus-table__summary-cell' }) : null,
      ctx.selectable ? h('td', { class: 'fsus-table__td fsus-table__summary-cell' }) : null,
      ...ctx.columns.map((col, idx) =>
        h(
          'td',
          {
            key: `sum-${col.key}`,
            class: 'fsus-table__td fsus-table__summary-cell',
            'data-label': col.label,
            'data-col-key': col.key,
            style: getStickyStyleForColumn(col, ctx.columnWidths, ctx.fixedOffsets),
            ...getFixedDataAttrs(col, ctx.fixedOffsets),
          },
          [ctx.summaryValues[idx] ?? ''],
        ),
      ),
    ]),
  ])
