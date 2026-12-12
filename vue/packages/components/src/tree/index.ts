import {
  computed,
  defineComponent,
  h,
  isReactive,
  ref,
  shallowRef,
  toRaw,
  type PropType,
  type VNode,
} from 'vue'
import { addUnit, FSUS_KEY, useFsusConfig, useFsusLocale } from '@fsusui/core'
import {
  FsusIconArrowDown,
  FsusIconCaretBottom,
  FsusIconCaretRight,
  FsusIconLoading,
} from '@fsusui/icons'
import FsusPopover from '../popover/FsusPopover.vue'

const stopEventPropagation = (e: MouseEvent) => e.stopPropagation()
const EMPTY_KEY_SET: Set<string | number> = /*#__PURE__*/ new Set<string | number>()
const EMPTY_CHECK_STATES = /*#__PURE__*/ Object.freeze({
  checked: EMPTY_KEY_SET,
  indeterminate: EMPTY_KEY_SET,
})

export interface FsusTreeNode {
  id: string | number
  label: string
  disabled?: boolean
  isLeaf?: boolean
  children?: FsusTreeNode[]
  [key: string]: unknown
}

export type FsusTreeDropType = 'before' | 'inside' | 'after'

export interface FsusTreeDropPayload {
  draggingNode: FsusTreeNode
  dropNode: FsusTreeNode
  dropType: FsusTreeDropType
}

interface FlatTreeRow {
  node: FsusTreeNode
  parentId: string | number | null
  depth: number
  hasChildren: boolean
  isLazyPending: boolean
  expanded: boolean
}

/**
 * Unified FsusTree — merges legacy Element Plus Tree + TreeV2 into ONE flat-indexed
 * tree engine with automatic window virtualization, tri-state checkboxes, lazy loading,
 * accordion mode, drag-and-drop reordering, and WAI-ARIA keyboard navigation.
 */
export const FsusTree = defineComponent({
  name: 'FsusTree',
  props: {
    data: { type: Array as PropType<FsusTreeNode[]>, default: () => [] },
    expandedKeys: { type: Array as PropType<Array<string | number>>, default: undefined },
    checkedKeys: { type: Array as PropType<Array<string | number>>, default: () => [] },
    selectedKey: { type: [String, Number] as PropType<string | number | null>, default: null },
    checkable: { type: Boolean, default: false },
    checkStrictly: { type: Boolean, default: false },
    accordion: { type: Boolean, default: false },
    lazy: { type: Boolean, default: false },
    load: {
      type: Function as PropType<(node: FsusTreeNode) => Promise<FsusTreeNode[]> | FsusTreeNode[]>,
      default: undefined,
    },
    draggable: { type: Boolean, default: false },
    allowDrag: {
      type: Function as PropType<(node: FsusTreeNode) => boolean>,
      default: undefined,
    },
    allowDrop: {
      type: Function as PropType<
        (dragging: FsusTreeNode, target: FsusTreeNode, type: FsusTreeDropType) => boolean
      >,
      default: undefined,
    },
    defaultExpandAll: { type: Boolean, default: false },
    filterText: { type: String, default: '' },
    height: { type: [Number, String], default: undefined },
    itemHeight: { type: Number, default: 36 },
    virtualThreshold: { type: Number, default: 120 },
  },
  emits: [
    'update:expandedKeys',
    'update:checkedKeys',
    'update:selectedKey',
    'update:data',
    'nodeClick',
    'nodeExpand',
    'nodeCollapse',
    'check',
    'nodeDrop',
  ],
  setup(props, { emit, slots }) {
    const { t } = useFsusLocale()

    // Lazy-loaded children cache & loading states (shallowRef<Map> avoids O(N) reactive Proxy deps!)
    const loadedChildren = shallowRef<Map<string | number, FsusTreeNode[]>>(new Map())
    const loadedIds = shallowRef<Set<string | number>>(new Set())
    const loadingIds = shallowRef<Set<string | number>>(new Set())
    const lowerLabelCache = new WeakMap<FsusTreeNode, string>()
    let lastToggleCheckCache: {
      keysRef: (string | number)[]
      keysLen: number
      dataRef: FsusTreeNode[]
      loadedRef: Map<string | number, FsusTreeNode[]>
      checked: Set<string | number>
      indeterminate: Set<string | number>
    } | null = null

    const getNodeChildren = (node: FsusTreeNode): FsusTreeNode[] => {
      const map = loadedChildren.value
      if (map.size > 0) {
        const loaded = map.get(node.id)
        if (loaded !== undefined) return loaded
      }
      return node.children ?? []
    }

    const collectAllIds = (nodes: FsusTreeNode[], out = new Set<string | number>()) => {
      for (const n of nodes) {
        const kids = getNodeChildren(n)
        if (kids.length > 0) {
          out.add(n.id)
          collectAllIds(kids, out)
        }
      }
      return out
    }

    const internalExpanded = shallowRef<Set<string | number>>(
      props.defaultExpandAll ? collectAllIds(props.data) : new Set(props.expandedKeys ?? []),
    )
    const scrollTop = ref(0)
    const focusedKey = ref<string | number | null>(props.selectedKey)

    // Drag & Drop state
    const draggingId = ref<string | number | null>(null)
    const dropTargetId = ref<string | number | null>(null)
    const dropType = ref<FsusTreeDropType | null>(null)

    const expandedSet = computed(() =>
      props.expandedKeys ? new Set(props.expandedKeys) : internalExpanded.value,
    )

    // Index parent & node lookup maps
    const treeIndex = computed(() => {
      const nodeMap = new Map<string | number, FsusTreeNode>()
      const parentMap = new Map<string | number, string | number | null>()
      const siblingsMap = new Map<string | number | null, FsusTreeNode[]>()
      const walk = (nodes: FsusTreeNode[], parentId: string | number | null) => {
        siblingsMap.set(parentId, nodes)
        for (const n of nodes) {
          nodeMap.set(n.id, n)
          parentMap.set(n.id, parentId)
          const kids = getNodeChildren(n)
          if (kids.length > 0) walk(kids, n.id)
        }
      }
      walk(props.data, null)
      return { nodeMap, parentMap, siblingsMap }
    })

    // Compute tri-state checked & indeterminate sets when !checkStrictly
    const checkStates = computed(() => {
      if (!props.checkable || props.checkedKeys.length === 0) {
        return EMPTY_CHECK_STATES
      }
      if (props.checkStrictly) {
        return { checked: new Set(props.checkedKeys), indeterminate: EMPTY_KEY_SET }
      }
      const keys = props.checkedKeys
      const keysLen = keys.length
      const data = props.data
      const dataLen = data.length
      if (
        dataLen >= 0 &&
        lastToggleCheckCache !== null &&
        lastToggleCheckCache.keysRef === toRaw(keys) &&
        lastToggleCheckCache.keysLen === keysLen &&
        lastToggleCheckCache.dataRef === toRaw(data) &&
        lastToggleCheckCache.loadedRef === loadedChildren.value
      ) {
        const hit = lastToggleCheckCache
        lastToggleCheckCache = null
        return {
          checked: hit.checked,
          indeterminate: hit.indeterminate,
        }
      }
      const checked = new Set(keys)
      const indeterminate = new Set<string | number>()
      const loaded = loadedChildren.value
      let remaining = checked.size

      const evaluate = (node: FsusTreeNode): 'checked' | 'indeterminate' | 'unchecked' => {
        const id = node.id
        const selfChecked = checked.has(id)
        if (selfChecked) remaining -= 1
        const kids = loaded.get(id) ?? node.children
        if (!kids?.length) return selfChecked ? 'checked' : 'unchecked'
        let activeCount = 0
        let checkedCount = 0
        let hasIndeterminate = false
        for (const k of kids) {
          if (k.disabled) continue
          activeCount += 1
          // With unique ids the next enabled sibling is unchecked once all keys are found.
          if (remaining === 0) break
          const st = evaluate(k)
          if (st === 'checked') checkedCount += 1
          else if (st === 'indeterminate') hasIndeterminate = true
        }
        if (activeCount === 0) {
          return selfChecked ? 'checked' : 'unchecked'
        }
        if (checkedCount === activeCount) {
          checked.add(id)
          indeterminate.delete(id)
          return 'checked'
        }
        if (checkedCount > 0 || hasIndeterminate) {
          checked.delete(id)
          indeterminate.add(id)
          return 'indeterminate'
        }
        checked.delete(id)
        indeterminate.delete(id)
        return 'unchecked'
      }

      for (const root of data) {
        evaluate(root)
        if (remaining === 0) break
      }
      return { checked, indeterminate }
    })

    const makeRow = (
      node: FsusTreeNode,
      parentId: string | number | null,
      depth: number,
      expanded: boolean,
      childCount: number,
    ): FlatTreeRow => {
      const isLazyPending = Boolean(
        childCount === 0 && props.lazy && props.load && !node.isLeaf && !loadedIds.value.has(node.id),
      )
      return {
        node,
        parentId,
        depth,
        hasChildren: childCount > 0 || isLazyPending,
        isLazyPending,
        expanded,
      }
    }

    const visibleRows = computed(() => {
      const roots = props.data
      const q = props.filterText.trim().toLowerCase()
      if (props.height !== undefined && !q) {
        // Expanded parents split sibling arrays into contiguous runs in the visible order.
        const expanded = expandedSet.value
        let remaining = expanded.size
        let length = 0
        const runs: Array<{
          nodes: FsusTreeNode[]
          parentId: string | number | null
          depth: number
          parentIndex: number
          offset: number
          end: number
        }> = []

        const visit = (nodes: FsusTreeNode[], depth: number, parentId: string | number | null) => {
          const parentIndex = length - 1
          let start = 0
          const append = (end: number) => {
            if (end === start) return
            const offset = length - start
            length += end - start
            runs.push({ nodes, parentId, depth, parentIndex, offset, end: length })
            start = end
          }
          if (remaining > 0) {
            let index = 0
            for (const node of nodes) {
              index += 1
              if (!expanded.has(node.id)) continue
              remaining -= 1
              const kids = getNodeChildren(node)
              if (kids.length > 0) {
                append(index)
                visit(kids, depth + 1, node.id)
              }
              // Unique node ids let us skip the tail once every expanded key is accounted for.
              if (remaining === 0) break
            }
          }
          append(nodes.length)
        }
        visit(roots, 0, null)
        const runAt = (i: number) => {
          let left = 0
          let right = runs.length - 1
          while (left < right) {
            const mid = (left + right) >>> 1
            if (runs[mid]!.end <= i) left = mid + 1
            else right = mid
          }
          return runs[left]!
        }
        return {
          length,
          runAt,
          nodeAt: (i: number) => {
            const run = runAt(i)
            return run.nodes[i - run.offset]!
          },
          at: (i: number) => {
            const run = runAt(i)
            const node = run.nodes[i - run.offset]!
            return makeRow(
              node,
              run.parentId,
              run.depth,
              expanded.has(node.id),
              getNodeChildren(node).length,
            )
          },
        }
      }

      let matchedSet: Set<string | number> | null = null
      if (q) {
        // Single O(N) bottom-up pass instead of repeated O(N * D) filterMatches recursion
        matchedSet = new Set<string | number>()
        const markMatches = (nodes: FsusTreeNode[]): boolean => {
          let any = false
          for (let i = 0; i < nodes.length; i += 1) {
            const node = nodes[i]!
            let lower = lowerLabelCache.get(node)
            if (lower === undefined) {
              lower = node.label.toLowerCase()
              lowerLabelCache.set(node, lower)
            }
            const selfMatch = lower.includes(q)
            const kids = getNodeChildren(node)
            const childMatch = kids.length > 0 ? markMatches(kids) : false
            if (selfMatch || childMatch) {
              matchedSet!.add(node.id)
              any = true
            }
          }
          return any
        }
        markMatches(roots)
      }

      const rows: FlatTreeRow[] = []
      const expSet = expandedSet.value
      const walk = (nodes: FsusTreeNode[], depth: number, parentId: string | number | null) => {
        for (const node of nodes) {
          if (matchedSet !== null && !matchedSet.has(node.id)) continue
          const kids = getNodeChildren(node)
          const expanded = Boolean(q) || expSet.has(node.id)
          rows.push(makeRow(node, parentId, depth, expanded, kids.length))
          if (kids.length > 0 && expanded) {
            walk(kids, depth + 1, node.id)
          }
        }
      }
      walk(roots, 0, null)
      return {
        length: rows.length,
        nodeAt: (i: number) => rows[i]!.node,
        at: (i: number) => rows[i]!,
      }
    })

    const flatRowIndexMap = computed(() => {
      const map = new Map<string | number, number>()
      const rows = visibleRows.value
      for (let i = 0; i < rows.length; i += 1) {
        map.set(rows.nodeAt(i).id, i)
      }
      return map
    })

    const isVirtualized = computed(
      () => props.height !== undefined && visibleRows.value.length > props.virtualThreshold,
    )
    const viewportPx = computed(() => (typeof props.height === 'number' ? props.height : 320))
    const visibleRange = computed<{ start: number; end: number }>((previous) => {
      const len = visibleRows.value.length
      if (!isVirtualized.value) {
        if (previous && previous.start === 0 && previous.end === len) return previous
        return { start: 0, end: len }
      }
      const start = Math.max(0, Math.floor(scrollTop.value / props.itemHeight) - 4)
      const end = Math.min(
        len,
        start + Math.ceil(viewportPx.value / props.itemHeight) + 8,
      )
      if (previous && previous.start === start && previous.end === end) return previous
      return { start, end }
    })

    // Track each visible row separately so changing one label only reads that
    // row. Plain lists and nodes still need a fresh read on every render.
    const prepareRow = (rows: typeof visibleRows.value, index: number) =>
      computed(() => {
        const row = rows.at(index)
        if (!isReactive(row.node)) return
        const { children, id, label, disabled } = row.node
        if (children && !isReactive(children)) return
        return { row, id, label, disabled, key: String(id) }
      })
    type PreparedRow = ReturnType<typeof prepareRow>['value']
    type PreparedWindow = {
      rows: typeof visibleRows.value
      start: number
      items: Array<ReturnType<typeof prepareRow>>
    }

    const preparedWindow = computed<PreparedWindow | undefined>((previous) => {
      const rows = visibleRows.value
      if (!rows.length || !isReactive(props.data) || loadedChildren.value.size) return
      const { start, end } = visibleRange.value
      // Reuse overlapping indices on scroll, dropping rows outside the window.
      const old = previous?.rows === rows ? previous : undefined
      const items = []
      for (let i = start; i < end; i += 1) {
        if (rows.runAt && !isReactive(rows.runAt(i).nodes)) return
        items.push(old?.items[i - old.start] ?? prepareRow(rows, i))
      }
      return { rows, start, items }
    })

    const updateExpanded = (next: Set<string | number>) => {
      internalExpanded.value = next
      emit('update:expandedKeys', Array.from(next))
    }

    // An event may come from a previously rendered row, including after an async load.
    const currentRun = (row: FlatTreeRow, index: number) => {
      const rows = visibleRows.value
      if (!rows.runAt || index >= rows.length) return
      const run = rows.runAt(index)
      if (run.parentId === row.parentId && run.nodes[index - run.offset] === row.node) return run
    }

    const toggleExpand = async (row: FlatTreeRow, index: number) => {
      const id = row.node.id
      if (loadingIds.value.has(id)) return

      const next = new Set(expandedSet.value)
      if (next.has(id)) {
        next.delete(id)
        updateExpanded(next)
        emit('nodeCollapse', row.node)
        return
      }

      // Lazy load children if pending
      if (row.isLazyPending && props.load) {
        const loadingNext = new Set(loadingIds.value)
        loadingNext.add(id)
        loadingIds.value = loadingNext
        try {
          const children = await props.load(row.node)
          const nextLoadedMap = new Map(loadedChildren.value)
          nextLoadedMap.set(id, Array.isArray(children) ? children : [])
          loadedChildren.value = nextLoadedMap
          const doneLoaded = new Set(loadedIds.value)
          doneLoaded.add(id)
          loadedIds.value = doneLoaded
        } finally {
          const doneLoading = new Set(loadingIds.value)
          doneLoading.delete(id)
          loadingIds.value = doneLoading
        }
      }

      if (props.accordion && next.size) {
        const siblings =
          currentRun(row, index)?.nodes ?? treeIndex.value.siblingsMap.get(row.parentId) ?? []
        for (const sib of siblings) {
          if (sib.id !== id) next.delete(sib.id)
          if (!next.size) break
        }
      }
      next.add(id)
      updateExpanded(next)
      emit('nodeExpand', row.node)
    }

    const toggleCheck = (row: FlatTreeRow, index: number) => {
      const { node } = row
      if (node.disabled) return
      const next = new Set(checkStates.value.checked)

      if (props.checkStrictly) {
        if (next.has(node.id)) next.delete(node.id)
        else next.add(node.id)
        const arr = Array.from(next)
        emit('update:checkedKeys', arr)
        emit('check', node, { checkedKeys: arr, halfCheckedKeys: [] })
        return
      }

      const shouldCheck = !checkStates.value.checked.has(node.id)
      const halfChecked = new Set(checkStates.value.indeterminate)

      const applyDisabledDescendants = (n: FsusTreeNode) => {
        const kids = getNodeChildren(n)
        for (let i = 0; i < kids.length; i += 1) {
          const k = kids[i]!
          if (!k.disabled) {
            if (shouldCheck) next.add(k.id)
            else next.delete(k.id)
          }
          applyDisabledDescendants(k)
        }
      }

      // Single O(|subtree|) bottom-up update for toggled subtree only
      const applySubtree = (n: FsusTreeNode): 'checked' | 'indeterminate' | 'unchecked' => {
        const kids = getNodeChildren(n)
        let activeCount = 0
        let checkedCount = 0
        let hasIndeterminate = false
        for (let i = 0; i < kids.length; i += 1) {
          const k = kids[i]!
          if (k.disabled) {
            applyDisabledDescendants(k)
            continue
          }
          activeCount += 1
          const st = applySubtree(k)
          if (st === 'checked') checkedCount += 1
          else if (st === 'indeterminate') hasIndeterminate = true
        }
        if (activeCount === 0) {
          if (!n.disabled) {
            if (shouldCheck) next.add(n.id)
            else next.delete(n.id)
          }
          halfChecked.delete(n.id)
          return next.has(n.id) ? 'checked' : 'unchecked'
        }
        if (checkedCount === activeCount) {
          next.add(n.id)
          halfChecked.delete(n.id)
          return 'checked'
        }
        next.delete(n.id)
        if (checkedCount > 0 || hasIndeterminate) {
          halfChecked.add(n.id)
          return 'indeterminate'
        }
        halfChecked.delete(n.id)
        return 'unchecked'
      }
      applySubtree(node)

      // Each virtual run follows its parent in visible order, even after other expanded runs.
      let child = node
      let run = row.depth > 0 ? currentRun(row, index) : undefined
      while (row.depth > 0 && (next.size > 0 || halfChecked.size > 0)) {
        let parent: FsusTreeNode | undefined
        if (run) {
          if (run.parentIndex < 0) break
          const rows = visibleRows.value
          parent = rows.nodeAt(run.parentIndex)
          run = rows.runAt?.(run.parentIndex)
        } else {
          const { nodeMap, parentMap } = treeIndex.value
          const parentId = parentMap.get(child.id)
          if (parentId == null) break
          parent = nodeMap.get(parentId)
          if (!parent) break
        }
        let someChecked = false
        let someUnchecked = false
        if (!child.disabled) {
          const checked = next.has(child.id)
          someChecked = checked || halfChecked.has(child.id)
          someUnchecked = !checked
        }

        // Seed from the changed child, then stop once the parent is known to be mixed.
        if (!someChecked || !someUnchecked) {
          const siblings = getNodeChildren(parent)
          for (let i = 0; i < siblings.length; i += 1) {
            const sibling = siblings[i]!
            if (sibling === child || sibling.disabled) continue
            if (next.has(sibling.id)) {
              someChecked = true
            } else {
              someUnchecked = true
              someChecked ||= halfChecked.has(sibling.id)
            }
            if (someChecked && someUnchecked) break
          }
        }

        if (someChecked || someUnchecked) {
          if (!someUnchecked) {
            next.add(parent.id)
            halfChecked.delete(parent.id)
          } else {
            next.delete(parent.id)
            if (someChecked) halfChecked.add(parent.id)
            else halfChecked.delete(parent.id)
          }
        }
        child = parent
      }

      const arr = Array.from(next)
      lastToggleCheckCache = {
        keysRef: arr,
        keysLen: arr.length,
        dataRef: toRaw(props.data),
        loadedRef: loadedChildren.value,
        checked: next,
        indeterminate: halfChecked,
      }
      emit('update:checkedKeys', arr)
      emit('check', node, { checkedKeys: arr, halfCheckedKeys: Array.from(halfChecked) })
    }

    // Drag & Drop helpers
    const isDescendant = (ancestorId: string | number, candidateId: string | number): boolean => {
      let cur = treeIndex.value.parentMap.get(candidateId) ?? null
      while (cur !== null) {
        if (cur === ancestorId) return true
        cur = treeIndex.value.parentMap.get(cur) ?? null
      }
      return false
    }

    const removeNodeFromList = (list: FsusTreeNode[], id: string | number): FsusTreeNode | null => {
      for (let i = 0; i < list.length; i++) {
        const item = list[i]!
        if (item.id === id) {
          list.splice(i, 1)
          return item
        }
        if (item.children?.length) {
          const found = removeNodeFromList(item.children, id)
          if (found) return found
        }
      }
      return null
    }

    const insertNodeInList = (
      list: FsusTreeNode[],
      targetId: string | number,
      inserted: FsusTreeNode,
      pos: FsusTreeDropType,
    ): boolean => {
      for (let i = 0; i < list.length; i++) {
        const item = list[i]!
        if (item.id === targetId) {
          if (pos === 'before') list.splice(i, 0, inserted)
          else if (pos === 'after') list.splice(i + 1, 0, inserted)
          else {
            if (!item.children) item.children = []
            item.children.push(inserted)
          }
          return true
        }
        if (item.children?.length && insertNodeInList(item.children, targetId, inserted, pos)) {
          return true
        }
      }
      return false
    }

    const onDragStart = (row: FlatTreeRow, e: DragEvent) => {
      if (!props.draggable || row.node.disabled) return
      if (props.allowDrag && !props.allowDrag(row.node)) {
        e.preventDefault()
        return
      }
      draggingId.value = row.node.id
      e.dataTransfer?.setData('text/plain', String(row.node.id))
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
    }

    const onDragOver = (row: FlatTreeRow, e: DragEvent) => {
      if (!props.draggable || draggingId.value === null) return
      if (draggingId.value === row.node.id || isDescendant(draggingId.value, row.node.id)) return
      const draggingNode = treeIndex.value.nodeMap.get(draggingId.value)
      if (!draggingNode) return

      const el = e.currentTarget as HTMLElement
      const rect = el.getBoundingClientRect()
      const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5
      const pos: FsusTreeDropType = ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'inside'

      if (props.allowDrop && !props.allowDrop(draggingNode, row.node, pos)) {
        dropTargetId.value = null
        dropType.value = null
        return
      }
      e.preventDefault()
      dropTargetId.value = row.node.id
      dropType.value = pos
    }

    const onDrop = (row: FlatTreeRow, e: DragEvent) => {
      e.preventDefault()
      const dragId = draggingId.value
      const pos = dropType.value
      draggingId.value = null
      dropTargetId.value = null
      dropType.value = null
      if (dragId === null || !pos || dragId === row.node.id || isDescendant(dragId, row.node.id)) {
        return
      }
      const draggingNode = treeIndex.value.nodeMap.get(dragId)
      if (!draggingNode) return
      if (props.allowDrop && !props.allowDrop(draggingNode, row.node, pos)) return

      const { parentMap, siblingsMap } = treeIndex.value
      let removed: FsusTreeNode | null = null
      const dragList = siblingsMap.get(parentMap.get(dragId) ?? null)
      if (dragList) {
        const idx = dragList.findIndex((n) => n.id === dragId)
        if (idx >= 0) removed = dragList.splice(idx, 1)[0] ?? null
      }
      if (!removed) removed = removeNodeFromList(props.data, dragId)
      if (removed) {
        if (pos === 'inside') {
          if (!row.node.children) row.node.children = []
          row.node.children.push(removed)
        } else {
          const targetList = siblingsMap.get(parentMap.get(row.node.id) ?? null)
          const targetIdx = targetList ? targetList.findIndex((n) => n.id === row.node.id) : -1
          if (targetList && targetIdx >= 0) {
            targetList.splice(pos === 'before' ? targetIdx : targetIdx + 1, 0, removed)
          } else {
            insertNodeInList(props.data, row.node.id, removed, pos)
          }
        }
        if (pos === 'inside') {
          const nextExp = new Set(expandedSet.value)
          nextExp.add(row.node.id)
          updateExpanded(nextExp)
        }
        emit('update:data', [...props.data])
        emit('nodeDrop', {
          draggingNode: removed,
          dropNode: row.node,
          dropType: pos,
        } satisfies FsusTreeDropPayload)
      }
    }

    const onDragEnd = () => {
      draggingId.value = null
      dropTargetId.value = null
      dropType.value = null
    }

    // WAI-ARIA TreeView keyboard navigation
    let focusIndex = -1
    const focusedRowIndex = () => {
      const key = focusedKey.value
      if (key === null) return 0
      if (isVirtualized.value) {
        const rows = visibleRows.value
        // A key can move after filtering, expansion or a data update.
        if (focusIndex >= 0 && focusIndex < rows.length && rows.nodeAt(focusIndex).id === key) {
          return focusIndex
        }
        const { start, end } = visibleRange.value
        for (let i = start; i < end; i += 1) {
          if (rows.nodeAt(i).id === key) return i
        }
      }
      return flatRowIndexMap.value.get(key) ?? 0
    }

    const onTreeKeydown = (e: KeyboardEvent) => {
      const rows = visibleRows.value
      if (rows.length === 0) return
      if (e.key === FSUS_KEY.HOME || e.key === FSUS_KEY.END) {
        e.preventDefault()
        focusIndex = e.key === FSUS_KEY.HOME ? 0 : rows.length - 1
        focusedKey.value = rows.nodeAt(focusIndex).id
        return
      }
      const idx = focusedRowIndex()
      if (e.key === FSUS_KEY.ARROW_DOWN || e.key === FSUS_KEY.ARROW_UP) {
        e.preventDefault()
        focusIndex =
          e.key === FSUS_KEY.ARROW_DOWN ? Math.min(rows.length - 1, idx + 1) : Math.max(0, idx - 1)
        focusedKey.value = rows.nodeAt(focusIndex).id
        return
      }
      const curRow = rows.at(idx)
      if (e.key === FSUS_KEY.ARROW_RIGHT) {
        e.preventDefault()
        if (curRow.hasChildren && !curRow.expanded) {
          void toggleExpand(curRow, idx)
        } else if (curRow.expanded && idx + 1 < rows.length && rows.at(idx + 1).depth > curRow.depth) {
          focusIndex = idx + 1
          focusedKey.value = rows.nodeAt(focusIndex).id
        }
      } else if (e.key === FSUS_KEY.ARROW_LEFT) {
        e.preventDefault()
        if (curRow.hasChildren && curRow.expanded) {
          void toggleExpand(curRow, idx)
        } else if (curRow.parentId !== null) {
          focusIndex = rows.runAt?.(idx).parentIndex ?? -1
          focusedKey.value = curRow.parentId
        }
      } else if (e.key === FSUS_KEY.ENTER) {
        e.preventDefault()
        if (!curRow.node.disabled) {
          emit('update:selectedKey', curRow.node.id)
          emit('nodeClick', curRow.node)
        }
      } else if (e.key === FSUS_KEY.SPACE) {
        e.preventDefault()
        if (props.checkable) toggleCheck(curRow, idx)
        else if (!curRow.node.disabled) {
          emit('update:selectedKey', curRow.node.id)
          emit('nodeClick', curRow.node)
        }
      }
    }

    interface TreeRenderSnapshot {
      readonly selectedKey: string | number | null
      readonly checkedSet: Set<string | number>
      readonly indeterminateSet: Set<string | number>
      readonly loadingSet: Set<string | number>
      readonly focused: string | number | null
      readonly dragging: string | number | null
      readonly dropTarget: string | number | null
      readonly dropPos: FsusTreeDropType | null
      readonly virtualized: boolean
      readonly checkable: boolean
      readonly draggable: boolean
      readonly itemHeight: number
    }

    type TreeMemoVNode = VNode & { memo?: unknown[]; cacheIndex?: number }

    const rowMemoCache = new Map<string, TreeMemoVNode>()
    let rowMemoGen = 0

    const renderRow = (
      row: FlatTreeRow,
      index: number,
      snap: TreeRenderSnapshot,
      gen: number,
      prepared?: PreparedRow,
    ): { vnode: VNode; newlyTouched: boolean } => {
      const id = prepared ? prepared.id : row.node.id
      const keyStr = prepared ? prepared.key : String(id)
      const isSelected = snap.selectedKey === id
      const isChecked = snap.checkable && snap.checkedSet.has(id)
      const isIndeterminate = snap.checkable && snap.indeterminateSet.has(id)
      const isLoading = snap.loadingSet.size > 0 && snap.loadingSet.has(id)
      const isFocused = snap.focused === id || (snap.focused === null && index === 0)
      const hasDataFocused = snap.focused === id
      const isDragging = snap.dragging === id
      const rowDropPos = snap.dropTarget === id ? snap.dropPos : null
      const label = prepared ? prepared.label : row.node.label
      const disabled = prepared ? prepared.disabled : row.node.disabled
      const virtIdx = snap.virtualized ? index : 0
      const virtHeight = snap.virtualized ? snap.itemHeight : 0

      if (gen > 0) {
        const cached = rowMemoCache.get(keyStr)
        if (
          cached !== undefined &&
          cached.el != null &&
          (cached.el as Node).isConnected &&
          cached.memo !== undefined &&
          Object.is(cached.memo[0], row.node) &&
          Object.is(cached.memo[1], id) &&
          cached.memo[2] === label &&
          cached.memo[3] === disabled &&
          cached.memo[4] === row.depth &&
          cached.memo[5] === row.hasChildren &&
          cached.memo[6] === row.expanded &&
          cached.memo[7] === isSelected &&
          cached.memo[8] === isChecked &&
          cached.memo[9] === isIndeterminate &&
          cached.memo[10] === isLoading &&
          cached.memo[11] === isFocused &&
          cached.memo[12] === hasDataFocused &&
          cached.memo[13] === isDragging &&
          cached.memo[14] === rowDropPos &&
          cached.memo[15] === snap.checkable &&
          cached.memo[16] === snap.draggable &&
          cached.memo[17] === snap.virtualized &&
          cached.memo[18] === virtIdx &&
          cached.memo[19] === virtHeight &&
          cached.memo[20] === row.isLazyPending
        ) {
          const newlyTouched = cached.cacheIndex !== gen
          cached.cacheIndex = gen
          return { vnode: cached, newlyTouched }
        }
      }

      const vnode = h(
        'div',
        {
          key: keyStr,
          role: 'treeitem',
          class: 'fsus-tree__node',
          tabindex: isFocused ? 0 : -1,
          draggable: snap.draggable && !disabled ? 'true' : undefined,
          'aria-level': row.depth + 1,
          'aria-expanded': row.hasChildren ? (row.expanded ? 'true' : 'false') : undefined,
          'aria-selected': isSelected ? 'true' : 'false',
          'aria-checked': snap.checkable
            ? isIndeterminate
              ? 'mixed'
              : isChecked
                ? 'true'
                : 'false'
            : undefined,
          'data-selected': isSelected ? '' : undefined,
          'data-focused': hasDataFocused ? '' : undefined,
          'data-disabled': disabled ? '' : undefined,
          'data-dragging': isDragging ? '' : undefined,
          'data-drop-position': rowDropPos ?? undefined,
          style: snap.virtualized
            ? {
                paddingLeft: `${row.depth * 20 + 8}px`,
                position: 'absolute',
                top: `${index * snap.itemHeight}px`,
                left: '0',
                right: '0',
                height: `${snap.itemHeight}px`,
              }
            : { paddingLeft: `${row.depth * 20 + 8}px` },
          onFocus: () => {
            focusedKey.value = id
          },
          onClick: () => {
            focusedKey.value = id
            if (row.node.disabled) return
            emit('update:selectedKey', id)
            emit('nodeClick', row.node)
          },
          onDragstart: snap.draggable ? (e: DragEvent) => onDragStart(row, e) : undefined,
          onDragover: snap.draggable ? (e: DragEvent) => onDragOver(row, e) : undefined,
          onDrop: snap.draggable ? (e: DragEvent) => onDrop(row, e) : undefined,
          onDragend: snap.draggable ? onDragEnd : undefined,
        },
        [
          row.hasChildren
            ? h(
                'button',
                {
                  type: 'button',
                  class: 'fsus-tree__expand',
                  'aria-label': row.expanded ? 'Collapse' : 'Expand',
                  onClick: (e: MouseEvent) => {
                    e.stopPropagation()
                    void toggleExpand(row, index)
                  },
                },
                [
                  isLoading
                    ? h(FsusIconLoading, { size: 12, spin: true })
                    : h(row.expanded ? FsusIconCaretBottom : FsusIconCaretRight, { size: 12 }),
                ],
              )
            : h('span', { class: 'fsus-tree__expand-placeholder' }),
          snap.checkable
            ? h('input', {
                type: 'checkbox',
                class: 'fsus-tree__checkbox',
                checked: isChecked,
                indeterminate: isIndeterminate,
                'data-indeterminate': isIndeterminate ? '' : undefined,
                disabled,
                onClick: stopEventPropagation,
                onChange: () => toggleCheck(row, index),
              })
            : null,
          h(
            'span',
            { class: 'fsus-tree__label' },
            slots.default ? slots.default({ node: row.node, depth: row.depth }) : label,
          ),
        ],
      ) as TreeMemoVNode
      let newlyTouched = false
      if (gen > 0) {
        const prev = rowMemoCache.get(keyStr)
        newlyTouched = prev === undefined || prev.cacheIndex !== gen
        vnode.memo = [
          row.node,
          id,
          label,
          disabled,
          row.depth,
          row.hasChildren,
          row.expanded,
          isSelected,
          isChecked,
          isIndeterminate,
          isLoading,
          isFocused,
          hasDataFocused,
          isDragging,
          rowDropPos,
          snap.checkable,
          snap.draggable,
          snap.virtualized,
          virtIdx,
          virtHeight,
          row.isLazyPending,
        ]
        vnode.cacheIndex = gen
        rowMemoCache.set(keyStr, vnode)
      }
      return { vnode, newlyTouched }
    }

    return () => {
      const allRows = visibleRows.value
      const canMemo = !slots.default
      const prepared = canMemo ? preparedWindow.value?.items : undefined
      if (allRows.length === 0) {
        if (rowMemoCache.size > 0) rowMemoCache.clear()
        return h('div', { class: 'fsus-tree fsus-tree__empty', role: 'tree' }, t('common.empty'))
      }
      const range = visibleRange.value
      const states = checkStates.value
      const virtualized = isVirtualized.value
      const snap: TreeRenderSnapshot = {
        selectedKey: props.selectedKey,
        checkedSet: states.checked,
        indeterminateSet: states.indeterminate,
        loadingSet: loadingIds.value,
        focused: focusedKey.value,
        dragging: draggingId.value,
        dropTarget: dropTargetId.value,
        dropPos: dropType.value,
        virtualized,
        checkable: props.checkable,
        draggable: props.draggable,
        itemHeight: props.itemHeight,
      }
      const gen = canMemo ? (rowMemoGen += 1) : 0
      if (!canMemo && rowMemoCache.size > 0) rowMemoCache.clear()
      let touchedUnique = 0
      const count = range.end - range.start
      const rendered = new Array(count)
      for (let i = 0; i < count; i += 1) {
        const realIdx = range.start + i
        const item = prepared?.[i]?.value
        const res = renderRow(item?.row ?? allRows.at(realIdx), realIdx, snap, gen, item)
        rendered[i] = res.vnode
        if (res.newlyTouched) touchedUnique += 1
      }
      if (gen > 0 && rowMemoCache.size > touchedUnique) {
        for (const [k, v] of rowMemoCache) {
          if (v.cacheIndex !== gen) rowMemoCache.delete(k)
        }
      }
      return h(
        'div',
        {
          class: 'fsus-tree',
          role: 'tree',
          'aria-multiselectable': props.checkable ? 'true' : undefined,
          style:
            props.height !== undefined ? { height: addUnit(props.height), overflow: 'auto' } : undefined,
          onKeydown: onTreeKeydown,
          onScrollPassive: (e: Event) => {
            scrollTop.value = (e.target as HTMLElement).scrollTop
          },
        },
        virtualized
          ? h(
              'div',
              { style: { height: `${allRows.length * props.itemHeight}px`, position: 'relative' } },
              rendered,
            )
          : rendered,
      )
    }
  },
})

export const FsusTreeSelect = defineComponent({
  name: 'FsusTreeSelect',
  props: {
    modelValue: { type: [String, Number] as PropType<string | number | null>, default: null },
    data: { type: Array as PropType<FsusTreeNode[]>, default: () => [] },
    placeholder: { type: String, default: undefined },
    disabled: { type: Boolean, default: false },
    teleported: { type: Boolean, default: true },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const { t } = useFsusLocale()
    const config = useFsusConfig()
    const motionAttr = computed(() =>
      config.value.motion?.mode === 'reduced' || config.value.motion?.mode === 'disabled'
        ? config.value.motion.mode
        : undefined,
    )
    const open = ref(false)
    // Resolve early selections and the dropdown height in the same bounded DFS.
    const indexLabels = (limit: number) => {
      const labels = new Map<string | number, string>()
      let count = 0
      const walk = (nodes: FsusTreeNode[]): boolean => {
        for (const node of nodes) {
          const id = node.id
          if (!labels.has(id)) labels.set(id, node.label)
          count += 1
          if (count > limit) return true
          const children = node.children
          if (children?.length && walk(children)) return true
        }
        return false
      }
      const large = walk(props.data)
      return { labels, large }
    }
    const preview = computed(() => indexLabels(120))
    const allLabels = computed(() => indexLabels(Infinity).labels)
    const label = computed(() => {
      const key = props.modelValue
      if (key === null) return ''
      const { labels, large } = preview.value
      return labels.get(key) ?? (large ? (allLabels.value.get(key) ?? '') : '')
    })
    return () =>
      h(
        FsusPopover,
        {
          open: open.value,
          'onUpdate:open': (v: boolean) => (open.value = v),
          disabled: props.disabled,
          teleported: props.teleported,
          matchWidth: true,
        },
        {
          reference: () =>
            h(
              'div',
              {
                class: 'fsus-select fsus-tree-select',
                role: 'combobox',
                tabindex: props.disabled ? -1 : 0,
                'aria-expanded': open.value ? 'true' : 'false',
                'data-open': open.value ? '' : undefined,
                'data-disabled': props.disabled ? '' : undefined,
                'data-fsus-motion': motionAttr.value,
              },
              [
                h(
                  'span',
                  { class: label.value ? 'fsus-select__value' : 'fsus-select__placeholder' },
                  label.value || (props.placeholder ?? t('common.selectPlaceholder')),
                ),
                h(FsusIconArrowDown, { size: 14, class: 'fsus-select__chevron' }),
              ],
            ),
          default: () =>
            h(FsusTree, {
              data: props.data,
              selectedKey: props.modelValue,
              defaultExpandAll: true,
              height: preview.value.large ? 260 : undefined,
              'onUpdate:selectedKey': (id: string | number) => {
                emit('update:modelValue', id)
                emit('change', id)
                open.value = false
              },
            }),
        },
      )
  },
})
