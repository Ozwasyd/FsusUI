import { computed, defineComponent, h, ref, type PropType } from 'vue'
import { addUnit, useFsusLocale, useResizeObserver } from '@fsusui/core'
import {
  buildHeaderRows,
  computeFixedOffsets,
  computeLeadingUtilityWidth,
  flattenLeaves,
  parseColumnsFromVNodes,
} from './column-model'
import {
  computeSummaryValues,
  computeVisibleSlice,
  filterTableRows,
  flattenTreeRows,
  hasTreeChildren,
  isTableVirtualized,
  sortTableRows,
} from './row-model'
import {
  FsusTableBodySection,
  FsusTableFootSection,
  FsusTableHeadSection,
  renderTableBody,
  renderTableFooter,
  renderTableHeader,
  type RenderTableBodyContext,
  type RenderTableFooterContext,
  type RenderTableHeaderContext,
  type TableBodyMemoCache,
} from './render'
import { useTableState } from './use-table-state'
import type {
  FsusSortOrder,
  FsusTableColumnDef,
  FsusTableFilterOption,
  FsusTableResponsiveMode,
  FsusTableSpanMethod,
  FsusTableSpanResult,
  FsusTableSummaryMethod,
} from './types'

export type {
  FsusSortOrder,
  FsusTableColumnDef,
  FsusTableFilterOption,
  FsusTableResponsiveMode,
  FsusTableSpanMethod,
  FsusTableSpanResult,
  FsusTableSummaryMethod,
}

export const FsusAutoResizer = defineComponent({
  name: 'FsusAutoResizer',
  setup(_, { slots }) {
    const elRef = ref<HTMLElement | null>(null)
    const width = ref(0)
    const height = ref(0)
    useResizeObserver(elRef, (entry) => {
      width.value = entry.contentRect.width
      height.value = entry.contentRect.height
    })
    return () =>
      h('div', { ref: elRef, class: 'fsus-auto-resizer', style: { width: '100%', height: '100%' } }, [
        slots.default?.({ width: width.value, height: height.value }),
      ])
  },
})

export const FsusTableColumn = defineComponent({
  name: 'FsusTableColumn',
  props: {
    prop: { type: String, default: '' },
    label: { type: String, default: '' },
    width: { type: [String, Number], default: undefined },
    minWidth: { type: Number, default: undefined },
    align: { type: String as PropType<'left' | 'center' | 'right'>, default: 'left' },
    sortable: { type: Boolean, default: false },
    resizable: { type: Boolean, default: undefined },
    fixed: { type: String as PropType<'left' | 'right'>, default: undefined },
    filters: { type: Array as PropType<FsusTableFilterOption[]>, default: undefined },
    filterMultiple: { type: Boolean, default: true },
    filterMethod: {
      type: Function as PropType<(value: unknown, row: any, col: FsusTableColumnDef) => boolean>,
      default: undefined,
    },
  },
  setup() {
    return () => null
  },
})

/**
 * Unified production FsusTable — merges Table + TableV2 with:
 * - Multi-level grouped headers (`column.children`)
 * - Sticky `fixed: 'left' | 'right'` columns with edge scroll shadows
 * - Column width drag-resizing (`resizable`)
 * - Expandable detail rows (`expandable` + `#expand` slot)
 * - Hierarchical tree table (`row.children`)
 * - Cell spanning (`spanMethod`)
 * - Column filter popovers (`filters` + `filterMethod`)
 * - Footer summary row (`showSummary` + `summaryMethod`)
 * - Sorting, row selection, sticky header, and automatic row virtualization
 */
export const FsusTable = defineComponent({
  name: 'FsusTable',
  props: {
    data: { type: Array as PropType<Record<string, any>[]>, default: () => [] },
    columns: { type: Array as PropType<FsusTableColumnDef[]>, default: () => [] },
    rowKey: { type: String, default: 'id' },
    selectable: { type: Boolean, default: false },
    selectedKeys: { type: Array as PropType<Array<string | number>>, default: () => [] },
    expandable: { type: Boolean, default: false },
    expandedRowKeys: { type: Array as PropType<Array<string | number>>, default: undefined },
    childrenKey: { type: String, default: 'children' },
    treeIndent: { type: Number, default: 20 },
    defaultExpandAll: { type: Boolean, default: false },
    resizable: { type: Boolean, default: false },
    showSummary: { type: Boolean, default: false },
    sumText: { type: String, default: undefined },
    summaryMethod: { type: Function as PropType<FsusTableSummaryMethod>, default: undefined },
    spanMethod: { type: Function as PropType<FsusTableSpanMethod>, default: undefined },
    stripe: { type: Boolean, default: false },
    border: { type: Boolean, default: false },
    compact: { type: Boolean, default: false },
    height: { type: [Number, String], default: undefined },
    rowHeight: { type: Number, default: 44 },
    virtualThreshold: { type: Number, default: 100 },
    loading: { type: Boolean, default: false },
    emptyText: { type: String, default: undefined },
    responsive: {
      type: String as PropType<FsusTableResponsiveMode>,
      default: 'auto',
    },
  },
  emits: [
    'update:selectedKeys',
    'update:expandedRowKeys',
    'selectionChange',
    'expandChange',
    'sortChange',
    'filterChange',
    'columnResize',
    'rowClick',
  ],
  setup(props, { emit, slots }) {
    const { t } = useFsusLocale()
    const wrapperRef = ref<HTMLElement | null>(null)
    const state = useTableState(props, emit, wrapperRef)

    const resolvedTreeColumns = computed<FsusTableColumnDef[]>(() => {
      if (props.columns.length > 0) return props.columns
      return parseColumnsFromVNodes(slots.default?.() ?? [])
    })
    const headerRows = computed(() => buildHeaderRows(resolvedTreeColumns.value))
    const leafColumns = computed(() => flattenLeaves(resolvedTreeColumns.value))

    const leadingUtilityWidth = computed(() =>
      computeLeadingUtilityWidth(props.expandable, props.selectable),
    )
    const fixedOffsets = computed(() =>
      computeFixedOffsets(leafColumns.value, state.columnWidths, leadingUtilityWidth.value),
    )

    const filteredData = computed(() =>
      filterTableRows(props.data, leafColumns.value, state.activeFilters),
    )
    const sortedData = computed(() =>
      sortTableRows(filteredData.value, state.sortKey.value, state.sortOrder.value),
    )
    const hasTreeData = computed(() => hasTreeChildren(props.data, props.childrenKey))
    // With all roots collapsed, the visible slice maps directly to sorted root rows.
    const needsFlatRows = computed(
      () => hasTreeData.value && (props.showSummary || state.treeExpandedKeys.value.size > 0),
    )
    const flatRows = computed(() =>
      needsFlatRows.value
        ? flattenTreeRows(
            sortedData.value,
            props.rowKey,
            props.childrenKey,
            state.treeExpandedKeys.value,
            true,
          )
        : [],
    )
    const totalRowCount = computed(() => flatRows.value.length || sortedData.value.length)

    const isVirtualized = computed(() =>
      isTableVirtualized({
        height: props.height,
        expandable: props.expandable,
        hasSpanMethod: Boolean(props.spanMethod),
        rowCount: totalRowCount.value,
        virtualThreshold: props.virtualThreshold,
      }),
    )
    const viewportPx = computed(() => (typeof props.height === 'number' ? props.height : 400))
    const visibleSlice = computed<ReturnType<typeof computeVisibleSlice>>((previous) => {
      const next = computeVisibleSlice({
        virtualized: isVirtualized.value,
        rowCount: totalRowCount.value,
        scrollTop: isVirtualized.value ? state.scrollTop.value : 0,
        rowHeight: props.rowHeight,
        viewportPx: viewportPx.value,
      })
      if (
        previous &&
        previous.start === next.start &&
        previous.end === next.end &&
        previous.topPad === next.topPad &&
        previous.bottomPad === next.bottomPad
      ) {
        return previous
      }
      return next
    })

    const { allSelected, toggleAll } = state.createSelectionHelpers(
      flatRows,
      sortedData,
      needsFlatRows,
    )

    const summaryValues = computed(() => {
      if (!props.showSummary) return []
      return computeSummaryValues({
        showSummary: true,
        leafColumns: leafColumns.value,
        rows: hasTreeData.value ? flatRows.value.map((r) => r.row) : sortedData.value,
        summaryMethod: props.summaryMethod,
        sumText: props.sumText,
        defaultSumText: t('table.sumText'),
      })
    })

    const effectiveResponsiveMode = computed<FsusTableResponsiveMode>(() => {
      if (props.responsive === 'scroll' || props.responsive === 'stack') return props.responsive
      if (props.spanMethod) return 'scroll'
      return 'auto'
    })

    const visibleRows = computed(() => {
      const slice = visibleSlice.value
      if (needsFlatRows.value) {
        const allFlat = flatRows.value
        return slice.start === 0 && slice.end === allFlat.length
          ? allFlat
          : allFlat.slice(slice.start, slice.end)
      }
      const sorted = sortedData.value
      const rk = props.rowKey
      const ck = hasTreeData.value ? props.childrenKey : null
      const count = Math.max(0, slice.end - slice.start)
      const rows = new Array<ReturnType<typeof flattenTreeRows>[number]>(count)
      for (let i = 0; i < count; i += 1) {
        const idx = slice.start + i
        const row = sorted[idx]!
        const children = ck === null ? undefined : row[ck]
        rows[i] = {
          row,
          key: row[rk] ?? String(idx),
          depth: 0,
          hasChildren: Array.isArray(children) && children.length > 0,
          treeExpanded: false,
        }
      }
      return rows
    })

    const onRowClick = (row: Record<string, any>, realIdx: number) => emit('rowClick', row, realIdx)
    const getCellSlot: RenderTableBodyContext['getCellSlot'] = (colKey) => slots[`cell-${colKey}`]
    const renderExpandSlot: RenderTableBodyContext['renderExpandSlot'] = (scope) =>
      slots.expand?.(scope)

    const renderHead = () => {
      const headCtx: RenderTableHeaderContext = {
        headerRows: headerRows.value,
        expandable: props.expandable,
        selectable: props.selectable,
        resizable: props.resizable,
        allSelected: allSelected.value,
        sortKey: state.sortKey.value,
        sortOrder: state.sortOrder.value,
        activeFilters: state.activeFilters,
        draftFilters: state.draftFilters,
        openFilterKey: state.openFilterKey.value,
        columnWidths: state.columnWidths,
        fixedOffsets: fixedOffsets.value,
        t,
        onToggleAll: toggleAll,
        onToggleSort: state.toggleSort,
        onToggleFilterPopover: state.toggleFilterPopover,
        onToggleDraftFilterValue: state.toggleDraftFilterValue,
        onResetFilter: state.resetFilter,
        onApplyFilter: state.applyFilter,
        onStartResize: state.startResize,
      }
      return renderTableHeader(headCtx)
    }

    const renderBody = (memoCache: TableBodyMemoCache) => {
      const cols = leafColumns.value
      const rows = visibleRows.value
      const slice = visibleSlice.value
      const totalColCount = cols.length + (props.selectable ? 1 : 0) + (props.expandable ? 1 : 0)
      const bodyCtx: RenderTableBodyContext = {
        columns: cols,
        rows,
        slice,
        totalColCount,
        expandable: props.expandable,
        selectable: props.selectable,
        hasTreeData: hasTreeData.value,
        treeIndent: props.treeIndent,
        selectedSet: state.selectedSet.value,
        expandedSet: state.expandedSet.value,
        columnWidths: state.columnWidths,
        fixedOffsets: fixedOffsets.value,
        spanMethod: props.spanMethod,
        emptyContent:
          rows.length === 0
            ? slots.empty
              ? slots.empty()
              : (props.emptyText ?? t('table.empty'))
            : '',
        getCellSlot,
        renderExpandSlot,
        onRowClick,
        onToggleExpandRow: state.toggleExpandRow,
        onToggleRow: state.toggleRow,
        onToggleTreeRow: state.toggleTreeRow,
      }
      return renderTableBody(bodyCtx, memoCache)
    }

    const renderFoot = () => {
      if (!props.showSummary || totalRowCount.value === 0) return null
      const footCtx: RenderTableFooterContext = {
        columns: leafColumns.value,
        expandable: props.expandable,
        selectable: props.selectable,
        summaryValues: summaryValues.value,
        columnWidths: state.columnWidths,
        fixedOffsets: fixedOffsets.value,
      }
      return renderTableFooter(footCtx)
    }

    let bodySlotGen = 0

    return () => {
      const isHorizontallyScrollable =
        state.canScrollLeft.value || state.canScrollRight.value

      // Propagate parent re-renders to TableBody only when dynamic/programmatic body slots exist.
      if ((slots as { _?: number })._ !== 1) {
        let hasBodySlot = Boolean(
          slots.empty || slots.expand || (props.columns.length === 0 && slots.default),
        )
        if (!hasBodySlot) {
          for (const key in slots) {
            if (key.startsWith('cell-')) {
              hasBodySlot = true
              break
            }
          }
        }
        if (hasBodySlot) bodySlotGen += 1
      }

      return h(
        'div',
        {
          ref: wrapperRef,
          class: 'fsus-table',
          role: isHorizontallyScrollable ? 'region' : undefined,
          tabindex: isHorizontallyScrollable ? 0 : undefined,
          'data-responsive': effectiveResponsiveMode.value,
          'data-stripe': props.stripe ? '' : undefined,
          'data-border': props.border ? '' : undefined,
          'data-compact': props.compact ? '' : undefined,
          'data-scroll-left': state.canScrollLeft.value ? '' : undefined,
          'data-scroll-right': state.canScrollRight.value ? '' : undefined,
          style: props.height !== undefined ? { maxHeight: addUnit(props.height) } : undefined,
          onScrollPassive: state.handleScroll,
        },
        [
          h('table', { class: 'fsus-table__table' }, [
            h(FsusTableHeadSection, { renderHead }),
            h(FsusTableBodySection, { renderBody, slotGen: bodySlotGen }),
            h(FsusTableFootSection, { renderFoot }),
          ]),
        ],
      )
    }
  },
})
