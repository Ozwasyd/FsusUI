export const HOURS_LIST: readonly number[] = /*#__PURE__*/ Array.from({ length: 24 }, (_, i) => i)
export const SIXTY_LIST: readonly number[] = /*#__PURE__*/ Array.from({ length: 60 }, (_, i) => i)
const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n))
export const HOUR_LABELS: readonly string[] = /*#__PURE__*/ HOURS_LIST.map(pad2)
export const SIXTY_LABELS: readonly string[] = /*#__PURE__*/ SIXTY_LIST.map(pad2)
export const DELTA_KEY_MAP: Readonly<Record<string, number>> = /*#__PURE__*/ Object.freeze({
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -7,
  ArrowDown: 7,
})
export const toDayKey = (d: Date | null): number =>
  d ? d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate() : -1
