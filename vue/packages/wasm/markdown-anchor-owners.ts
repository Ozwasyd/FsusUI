import { createOwnerAbi } from './markdown/anchor-owner.portable.mjs'
import { encodeUtf8Into } from './runtime/utf8'

let runtime: ReturnType<typeof createOwnerAbi> | undefined
let scratchPtr = 0
let scratchCap = 0

const ensureScratch = (
  abi: ReturnType<typeof createOwnerAbi>,
  needed: number,
): number => {
  const minBytes = Math.max(1, needed)
  if (scratchPtr > 0 && scratchCap >= minBytes) return scratchPtr
  if (scratchPtr > 0) {
    abi.fa_free(scratchPtr)
    scratchPtr = 0
    scratchCap = 0
  }
  const allocSize = Math.max(minBytes, scratchCap * 2, 4096)
  const ptr = abi.fa_alloc(allocSize)
  if (ptr <= 0) throw new Error('Unable to allocate anchor owner source')
  scratchPtr = ptr
  scratchCap = allocSize
  return ptr
}

const OWNER_KIND_TABLE: Record<number, string> = {
  1: 'paragraph',
  2: 'unbound-list',
  4: 'quote',
  5: 'table',
  8: 'code',
}

// The caller supplies normalized UTF-8 and maps the resulting ranges back to
// raw UTF-16. This private ABI carries only valid paragraph/code/table/quote owners and unbound nested list lines.
export const readMarkdownAnchorOwnerBlocks = (source: string) => {
  if (!runtime) {
    runtime = createOwnerAbi({
      env: { emscripten_notify_memory_growth: () => undefined },
      wasi_snapshot_preview1: {
        fd_close: () => 0,
        fd_seek: () => 0,
        fd_write: () => 0,
      },
    })
    runtime._initialize()
  }
  const maxBytes = source.length * 3 + 1
  const pointer = ensureScratch(runtime, maxBytes)
  const heapU8 = new Uint8Array(runtime.memory.buffer, pointer, scratchCap)
  const written = encodeUtf8Into(source, heapU8)
  const count = runtime.fa_collect(pointer, written)
  if (count < 0) throw new Error('Unable to collect anchor owners')
  if (count === 0) return []
  const records = new Uint32Array(
    runtime.memory.buffer,
    runtime.fa_data(),
    count * 3,
  )
  const out = new Array<{ kind: string; start: number; end: number }>(count)
  for (let index = 0; index < count; index += 1) {
    const offset = index * 3
    const kindCode = records[offset]!
    const kind = OWNER_KIND_TABLE[kindCode]
    if (kind === undefined) {
      throw new Error('Unexpected anchor owner kind')
    }
    out[index] = {
      kind,
      start: records[offset + 1]!,
      end: records[offset + 2]!,
    }
  }
  return out
}
