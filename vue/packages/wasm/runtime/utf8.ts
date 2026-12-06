const UTF8_ENCODER = new TextEncoder()
const UTF8_DECODER = new TextDecoder()

export function encodeUtf8(value: string): Uint8Array {
  return UTF8_ENCODER.encode(value)
}

export function encodeUtf8Into(value: string, destination: Uint8Array): number {
  return UTF8_ENCODER.encodeInto(value, destination).written
}

export function decodeUtf8(bytes: ArrayBufferView): string {
  return UTF8_DECODER.decode(bytes)
}
