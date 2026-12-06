const nextPowerOfTwo = (value: number) => {
  if (value <= 1) return 1
  return 1 << (32 - Math.clz32((value - 1) >>> 0))
}

/**
 * Mutable prefix-size index used by variable-height virtual windows.
 * Point updates and prefix/offset lookups are O(log N); total is O(1).
 */
export class FsusVirtualSizeIndex {
  private capacity = 1
  private countValue = 0
  private tree = new Float64Array(2)

  constructor(values: readonly number[] = []) {
    this.rebuild(values)
  }

  get count() {
    return this.countValue
  }

  get total() {
    return this.tree[1] ?? 0
  }

  append(value: number) {
    const index = this.countValue
    if (index === this.capacity) {
      const oldCap = this.capacity
      const newCap = oldCap << 1
      const nextTree = new Float64Array(newCap << 1)
      nextTree.set(this.tree.subarray(oldCap, oldCap + index), newCap)
      nextTree[newCap + index] = value
      for (let i = newCap - 1; i > 0; i -= 1) {
        const left = i << 1
        nextTree[i] = nextTree[left]! + nextTree[left | 1]!
      }
      this.capacity = newCap
      this.countValue = index + 1
      this.tree = nextTree
      return
    }

    this.countValue = index + 1
    this.writeLeaf(index, value)
  }

  appendBatch(values: readonly number[]) {
    const addLen = values.length
    if (addLen === 0) return
    const oldCount = this.countValue
    const newCount = oldCount + addLen
    if (newCount > this.capacity) {
      const oldCap = this.capacity
      const newCap = nextPowerOfTwo(newCount)
      const nextTree = new Float64Array(newCap << 1)
      nextTree.set(this.tree.subarray(oldCap, oldCap + oldCount), newCap)
      for (let i = 0; i < addLen; i += 1) {
        nextTree[newCap + oldCount + i] = values[i]!
      }
      for (let i = newCap - 1; i > 0; i -= 1) {
        const left = i << 1
        nextTree[i] = nextTree[left]! + nextTree[left | 1]!
      }
      this.capacity = newCap
      this.countValue = newCount
      this.tree = nextTree
      return
    }
    const tree = this.tree
    const cap = this.capacity
    for (let i = 0; i < addLen; i += 1) {
      tree[cap + oldCount + i] = values[i]!
    }
    this.countValue = newCount
    let left = (cap + oldCount) >>> 1
    let right = (cap + newCount - 1) >>> 1
    while (left > 0) {
      for (let node = left; node <= right; node += 1) {
        const l = node << 1
        tree[node] = tree[l]! + tree[l | 1]!
      }
      left >>>= 1
      right >>>= 1
    }
  }

  findFirstEndAtLeast(target: number) {
    return this.findByEnd(target, false)
  }

  findFirstEndGreater(target: number) {
    return this.findByEnd(target, true)
  }

  get(index: number) {
    if (index < 0 || index >= this.countValue) return 0
    return this.tree[this.capacity + index]!
  }

  prefixSize(endExclusive: number) {
    const cap = this.capacity
    const clamped =
      endExclusive <= 0
        ? 0
        : endExclusive >= this.countValue
          ? this.countValue
          : endExclusive | 0
    let left = cap
    let right = cap + clamped
    let sum = 0
    const tree = this.tree

    while (left < right) {
      if ((left & 1) === 1) sum += tree[left++]!
      if ((right & 1) === 1) sum += tree[--right]!
      left >>>= 1
      right >>>= 1
    }

    return sum
  }

  rebuild(values: readonly number[]) {
    const len = values.length
    this.countValue = len
    const cap = nextPowerOfTwo(len)
    this.capacity = cap
    const tree = new Float64Array(cap << 1)
    for (let index = 0; index < len; index += 1) {
      tree[cap + index] = values[index] ?? 0
    }
    for (let index = cap - 1; index > 0; index -= 1) {
      const left = index << 1
      tree[index] = tree[left]! + tree[left | 1]!
    }
    this.tree = tree
  }

  truncate(nextCount: number) {
    const normalized = Math.min(
      this.countValue,
      Math.max(0, Math.floor(nextCount)),
    )
    if (normalized === this.countValue) return
    const cap = this.capacity
    const tree = this.tree
    const oldCount = this.countValue
    tree.fill(0, cap + normalized, cap + oldCount)
    this.countValue = normalized
    let left = (cap + normalized) >>> 1
    let right = (cap + oldCount - 1) >>> 1
    while (left > 0) {
      for (let node = left; node <= right; node += 1) {
        const l = node << 1
        tree[node] = tree[l]! + tree[l | 1]!
      }
      left >>>= 1
      right >>>= 1
    }
  }

  update(index: number, value: number) {
    if (index < 0 || index >= this.countValue) return false
    const leaf = this.capacity + index
    if (this.tree[leaf] === value) return false
    this.writeLeaf(index, value)
    return true
  }

  private findByEnd(target: number, strict: boolean) {
    const count = this.countValue
    if (count === 0) return 0
    const tree = this.tree
    const total = tree[1]!
    if (strict ? total <= target : total < target) {
      return count
    }

    const cap = this.capacity
    let node = 1
    let remaining = target
    if (strict) {
      while (node < cap) {
        const left = node << 1
        const leftTotal = tree[left]!
        if (leftTotal > remaining) {
          node = left
        } else {
          remaining -= leftTotal
          node = left | 1
        }
      }
    } else {
      while (node < cap) {
        const left = node << 1
        const leftTotal = tree[left]!
        if (leftTotal >= remaining) {
          node = left
        } else {
          remaining -= leftTotal
          node = left | 1
        }
      }
    }

    const idx = node - cap
    return idx < count ? idx : count
  }

  private writeLeaf(index: number, value: number) {
    const tree = this.tree
    let node = this.capacity + index
    tree[node] = value
    node >>>= 1
    while (node > 0) {
      const left = node << 1
      tree[node] = tree[left]! + tree[left | 1]!
      node >>>= 1
    }
  }
}
