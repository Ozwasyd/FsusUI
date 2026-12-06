import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  shallowRef,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue'
import { useResizeObserver } from '@fsusui/core'
import { parseColumnPx } from './column-model'
import { collectTreeParentKeys } from './row-model'
import type { FsusSortOrder, FsusTableColumnDef, TableFlatRow } from './types'

export interface TableStateProps {
  data: Record<string, any>[]
  rowKey: string
  childrenKey: string
  defaultExpandAll: boolean
  selectedKeys: Array<string | number>
  expandedRowKeys?: Array<string | number>
}

export type TableStateEmit = (event: any, ...args: any[]) => void

export const useTableState = (
  props: TableStateProps,
  emit: TableStateEmit,
  wrapperRef: Ref<HTMLElement | null>,
) => {
  const sortKey = ref<string>('')
  const sortOrder = ref<FsusSortOrder>(null)
  const scrollTop = ref(0)
  const canScrollLeft = ref(false)
  const canScrollRight = ref(false)
  let lastScrollLeft = 0

  const columnWidths = reactive<Record<string, number>>({})
  const activeFilters = reactive<Record<string, unknown[]>>({})
  const draftFilters = reactive<Record<string, unknown[]>>({})
  const openFilterKey = ref<string | null>(null)

  const internalExpanded = shallowRef<Set<string | number>>(new Set(props.expandedRowKeys ?? []))
  const treeExpandedKeys = shallowRef<Set<string | number>>(new Set())

  if (props.defaultExpandAll) {
    treeExpandedKeys.value = collectTreeParentKeys(props.data, props.rowKey, props.childrenKey)
  }

  watch(
    () => props.expandedRowKeys,
    (keys) => {
      if (keys) internalExpanded.value = new Set(keys)
    },
  )

  const expandedSet = computed(() =>
    props.expandedRowKeys ? new Set(props.expandedRowKeys) : internalExpanded.value,
  )

  const selectedSet = computed(() => new Set(props.selectedKeys))

  const updateScrollEdges = (el: HTMLElement | null) => {
    if (!el) return
    const nextLeft = el.scrollLeft
    lastScrollLeft = nextLeft
    const nextCanLeft = nextLeft > 0
    if (canScrollLeft.value !== nextCanLeft) canScrollLeft.value = nextCanLeft
    const nextCanRight = el.scrollWidth - el.clientWidth - nextLeft > 1
    if (canScrollRight.value !== nextCanRight) canScrollRight.value = nextCanRight
  }

  onMounted(() => updateScrollEdges(wrapperRef.value))
  useResizeObserver(wrapperRef, () => updateScrollEdges(wrapperRef.value))
  watch(
    () => props.data.length,
    () => void nextTick(() => updateScrollEdges(wrapperRef.value)),
  )

  let stopActiveResize: (() => void) | null = null
  onBeforeUnmount(() => {
    stopActiveResize?.()
    stopActiveResize = null
  })

  const handleScroll = (event: Event) => {
    const el = event.target as HTMLElement
    const nextTop = el.scrollTop
    if (scrollTop.value !== nextTop) scrollTop.value = nextTop
    if (el.scrollLeft !== lastScrollLeft) {
      updateScrollEdges(el)
    }
  }

  const toggleSort = (col: FsusTableColumnDef) => {
    if (!col.sortable) return
    const key = col.prop ?? col.key
    if (sortKey.value !== key) {
      sortKey.value = key
      sortOrder.value = 'asc'
    } else if (sortOrder.value === 'asc') {
      sortOrder.value = 'desc'
    } else {
      sortKey.value = ''
      sortOrder.value = null
    }
    emit('sortChange', { prop: sortKey.value, order: sortOrder.value })
  }

  const toggleRow = (key: string | number) => {
    const next = selectedSet.value.has(key)
      ? props.selectedKeys.filter((k) => k !== key)
      : [...props.selectedKeys, key]
    emit('update:selectedKeys', next)
    emit('selectionChange', next)
  }

  const createSelectionHelpers = (
    flatRows: ComputedRef<TableFlatRow[]>,
    sortedData?: ComputedRef<Record<string, any>[]>,
    hasTreeData?: ComputedRef<boolean>,
  ) => {
    const allSelected = computed(() => {
      const sel = selectedSet.value
      if (sortedData && hasTreeData && !hasTreeData.value) {
        const rows = sortedData.value
        if (rows.length === 0 || sel.size < rows.length) return false
        const rk = props.rowKey
        for (let i = 0; i < rows.length; i += 1) {
          const row = rows[i]!
          if (!sel.has(row[rk] ?? String(i))) return false
        }
        return true
      }
      const rows = flatRows.value
      if (rows.length === 0 || sel.size < rows.length) return false
      for (let i = 0; i < rows.length; i += 1) {
        if (!sel.has(rows[i]!.key)) return false
      }
      return true
    })
    const toggleAll = () => {
      let next: (string | number)[]
      if (allSelected.value) {
        next = []
      } else if (sortedData && hasTreeData && !hasTreeData.value) {
        const rows = sortedData.value
        const rk = props.rowKey
        next = new Array(rows.length)
        for (let i = 0; i < rows.length; i += 1) {
          const row = rows[i]!
          next[i] = row[rk] ?? String(i)
        }
      } else {
        next = flatRows.value.map((r) => r.key)
      }
      emit('update:selectedKeys', next)
      emit('selectionChange', next)
    }
    return { allSelected, toggleAll }
  }

  const toggleExpandRow = (row: Record<string, any>, key: string | number) => {
    const next = new Set(expandedSet.value)
    const expanding = !next.has(key)
    if (expanding) next.add(key)
    else next.delete(key)
    internalExpanded.value = next
    const list = Array.from(next)
    emit('update:expandedRowKeys', list)
    emit('expandChange', row, expanding, list)
  }

  const toggleTreeRow = (key: string | number) => {
    const next = new Set(treeExpandedKeys.value)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    treeExpandedKeys.value = next
  }

  const startResize = (col: FsusTableColumnDef, event: PointerEvent) => {
    event.preventDefault()
    event.stopPropagation()
    stopActiveResize?.()
    const th = (event.currentTarget as HTMLElement).closest('th')
    const startX = event.clientX
    const startW =
      columnWidths[col.key] ?? th?.getBoundingClientRect().width ?? parseColumnPx(col.width, 140)
    const minW = col.minWidth ?? 60
    const onMove = (e: PointerEvent) => {
      const nextW = Math.max(minW, Math.round(startW + (e.clientX - startX)))
      if (columnWidths[col.key] === nextW) return
      columnWidths[col.key] = nextW
      emit('columnResize', nextW, startW, col)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      if (stopActiveResize === onUp) stopActiveResize = null
    }
    stopActiveResize = onUp
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const toggleFilterPopover = (col: FsusTableColumnDef, event: MouseEvent) => {
    event.stopPropagation()
    if (openFilterKey.value === col.key) {
      openFilterKey.value = null
    } else {
      draftFilters[col.key] = [...(activeFilters[col.key] ?? [])]
      openFilterKey.value = col.key
    }
  }

  const toggleDraftFilterValue = (col: FsusTableColumnDef, val: unknown) => {
    const list = draftFilters[col.key] ?? []
    if (col.filterMultiple === false) {
      draftFilters[col.key] = list.includes(val) ? [] : [val]
    } else {
      draftFilters[col.key] = list.includes(val) ? list.filter((v) => v !== val) : [...list, val]
    }
  }

  const applyFilter = (col: FsusTableColumnDef) => {
    activeFilters[col.key] = [...(draftFilters[col.key] ?? [])]
    openFilterKey.value = null
    emit('filterChange', { ...activeFilters })
  }

  const resetFilter = (col: FsusTableColumnDef) => {
    draftFilters[col.key] = []
    activeFilters[col.key] = []
    openFilterKey.value = null
    emit('filterChange', { ...activeFilters })
  }

  return {
    sortKey,
    sortOrder,
    scrollTop,
    canScrollLeft,
    canScrollRight,
    columnWidths,
    activeFilters,
    draftFilters,
    openFilterKey,
    expandedSet,
    treeExpandedKeys,
    selectedSet,
    handleScroll,
    toggleSort,
    toggleRow,
    createSelectionHelpers,
    toggleExpandRow,
    toggleTreeRow,
    startResize,
    toggleFilterPopover,
    toggleDraftFilterValue,
    applyFilter,
    resetFilter,
  }
}
