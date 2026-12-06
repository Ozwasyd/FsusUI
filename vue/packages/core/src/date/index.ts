export type FsusDateInput = Date | string | number | null | undefined

const pad2 = (n: number) => {
  const v = Math.trunc(n)
  return v >= 0 && v < 10 ? `0${v}` : String(v)
}

const ISO_WEEK_RE = /^(\d{4})-?W(\d{1,2})$/i
const YEAR_ONLY_RE = /^(\d{4})$/
const YEAR_MONTH_RE = /^(\d{4})-(\d{1,2})$/
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/
const PARSE_WEEK_RE = /(\d{4})\D+W?(\d{1,2})/i
const FORMAT_TOKEN_RE =
  /\[([^\]]+)\]|YYYY|YY|MM|M|DD|D|HH|H|mm|m|ss|s|WW/g
const PARSE_TIME_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/

const dayKey = (d: Date) =>
  d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate()

export const isValidDate = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime())

export const startOfWeek = (d: Date, weekStart: 0 | 1 = 1): Date => {
  const diff = (d.getDay() - weekStart + 7) % 7
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - diff, 0, 0, 0, 0)
}

export const endOfWeek = (d: Date, weekStart: 0 | 1 = 1): Date => {
  const start = startOfWeek(d, weekStart)
  return new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6, 23, 59, 59, 999)
}

export const getISOWeekNumber = (d: Date): number => {
  const target = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
  const dayNum = target.getUTCDay() || 7
  target.setUTCDate(target.getUTCDate() + 4 - dayNum)
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1))
  return Math.ceil(((target.getTime() - yearStart.getTime()) / 86400000 + 1) / 7)
}

export const dateFromISOWeek = (year: number, week: number): Date => {
  const jan4 = new Date(year, 0, 4)
  const jan4Day = jan4.getDay() || 7
  const week1Monday = new Date(year, 0, 4 - (jan4Day - 1))
  return new Date(
    week1Monday.getFullYear(),
    week1Monday.getMonth(),
    week1Monday.getDate() + (week - 1) * 7,
  )
}

export const getDecadeRange = (year: number): number[] => {
  const start = Math.floor(year / 10) * 10
  return Array.from({ length: 10 }, (_, idx) => start + idx)
}

export const setTime = (d: Date, hours: number, minutes: number, seconds = 0): Date =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate(), hours, minutes, seconds, 0)

export const toDate = (input: FsusDateInput): Date | null => {
  if (input === null || input === undefined || input === '') return null
  if (input instanceof Date) return isValidDate(input) ? new Date(input.getTime()) : null
  if (typeof input === 'number') {
    const d = new Date(input)
    return isValidDate(d) ? d : null
  }
  const trimmed = input.trim()
  const isoWeek = ISO_WEEK_RE.exec(trimmed)
  if (isoWeek) {
    const w = Number(isoWeek[2])
    if (w >= 1 && w <= 53) return dateFromISOWeek(Number(isoWeek[1]), w)
  }
  const yearOnly = YEAR_ONLY_RE.exec(trimmed)
  if (yearOnly) {
    return new Date(Number(yearOnly[1]), 0, 1)
  }
  const yearMonth = YEAR_MONTH_RE.exec(trimmed)
  if (yearMonth) {
    const m = Number(yearMonth[2])
    if (m >= 1 && m <= 12) return new Date(Number(yearMonth[1]), m - 1, 1)
  }
  const isoDateOnly = ISO_DATE_ONLY_RE.exec(trimmed)
  if (isoDateOnly) {
    const y = Number(isoDateOnly[1])
    const m = Number(isoDateOnly[2])
    const day = Number(isoDateOnly[3])
    const d = new Date(y, m - 1, day)
    if (d.getFullYear() === y && d.getMonth() === m - 1 && d.getDate() === day) return d
    return null
  }
  const isoDateTime = ISO_DATETIME_RE.exec(trimmed)
  if (isoDateTime) {
    const y = Number(isoDateTime[1])
    const m = Number(isoDateTime[2])
    const day = Number(isoDateTime[3])
    const hh = Number(isoDateTime[4])
    const mm = Number(isoDateTime[5])
    const ss = Number(isoDateTime[6] ?? 0)
    if (hh > 23 || mm > 59 || ss > 59) return null
    const d = new Date(y, m - 1, day, hh, mm, ss)
    if (d.getFullYear() === y && d.getMonth() === m - 1 && d.getDate() === day) return d
    return null
  }
  const parsed = new Date(trimmed)
  return isValidDate(parsed) ? parsed : null
}

export const parseDateByFormat = (input: string, format = 'YYYY-MM-DD'): Date | null => {
  const trimmed = input.trim()
  if (!trimmed) return null
  if (format.includes('WW')) {
    const m = PARSE_WEEK_RE.exec(trimmed)
    if (m) {
      const w = Number(m[2])
      if (w >= 1 && w <= 53) return dateFromISOWeek(Number(m[1]), w)
    }
  }
  // Support slash-delimited dates as well
  const normalized = trimmed.includes('/') ? trimmed.replace(/\//g, '-') : trimmed
  return toDate(normalized)
}

export const startOfDay = (d: Date): Date =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0)

export const endOfDay = (d: Date): Date =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999)

export const daysInMonth = (year: number, monthIndex: number): number =>
  new Date(year, monthIndex + 1, 0).getDate()

export const addDays = (d: Date, delta: number): Date => {
  const next = new Date(d.getTime())
  next.setDate(next.getDate() + delta)
  return next
}

export const addMonths = (d: Date, delta: number): Date => {
  const targetYear = d.getFullYear()
  const targetMonth = d.getMonth() + delta
  const maxDay = daysInMonth(targetYear, targetMonth)
  return new Date(
    targetYear,
    targetMonth,
    Math.min(d.getDate(), maxDay),
    d.getHours(),
    d.getMinutes(),
    d.getSeconds(),
    d.getMilliseconds(),
  )
}

export const addYears = (d: Date, delta: number): Date => addMonths(d, delta * 12)

export const isSameDay = (a: Date | null, b: Date | null): boolean =>
  Boolean(
    a &&
      b &&
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate(),
  )

export const isSameMonth = (a: Date | null, b: Date | null): boolean =>
  Boolean(a && b && a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth())

export const isSameYear = (a: Date | null, b: Date | null): boolean =>
  Boolean(a && b && a.getFullYear() === b.getFullYear())

export const isBeforeDay = (a: Date, b: Date): boolean =>
  dayKey(a) < dayKey(b)

export const isAfterDay = (a: Date, b: Date): boolean =>
  dayKey(a) > dayKey(b)

export const isBetweenDays = (target: Date, start: Date | null, end: Date | null): boolean => {
  if (!start || !end) return false
  const t = dayKey(target)
  const s = dayKey(start)
  const e = dayKey(end)
  return s <= e ? t >= s && t <= e : t >= e && t <= s
}

export const formatDate = (input: FsusDateInput, format = 'YYYY-MM-DD'): string => {
  const d =
    input instanceof Date ? (isValidDate(input) ? input : null) : toDate(input)
  if (!d) return ''
  if (format === 'YYYY-MM-DD') {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
  }
  if (format === 'YYYY-MM-DD HH:mm:ss') {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  }
  let cachedIsoWeek: string | undefined
  return format.replace(
    FORMAT_TOKEN_RE,
    (match, literal: string | undefined) => {
      if (literal !== undefined) return literal
      switch (match) {
        case 'YYYY':
          return String(d.getFullYear())
        case 'YY':
          return String(d.getFullYear()).slice(-2)
        case 'MM':
          return pad2(d.getMonth() + 1)
        case 'M':
          return String(d.getMonth() + 1)
        case 'DD':
          return pad2(d.getDate())
        case 'D':
          return String(d.getDate())
        case 'HH':
          return pad2(d.getHours())
        case 'H':
          return String(d.getHours())
        case 'mm':
          return pad2(d.getMinutes())
        case 'm':
          return String(d.getMinutes())
        case 'ss':
          return pad2(d.getSeconds())
        case 's':
          return String(d.getSeconds())
        case 'WW':
          return (cachedIsoWeek ??= pad2(getISOWeekNumber(d)))
        default:
          return match
      }
    },
  )
}

export const parseTime = (
  input: string | null | undefined,
): { hours: number; minutes: number; seconds: number } | null => {
  if (!input) return null
  const match = PARSE_TIME_RE.exec(input.trim())
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  const seconds = Number(match[3] ?? 0)
  if (hours > 23 || minutes > 59 || seconds > 59) return null
  return { hours, minutes, seconds }
}

export const formatTime = (hours: number, minutes: number, seconds?: number): string =>
  seconds === undefined
    ? `${pad2(hours)}:${pad2(minutes)}`
    : `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`

export interface CalendarCell {
  date: Date
  day: number
  isCurrentMonth: boolean
  isToday: boolean
  key: string
}

export const getMonthGrid = (
  year: number,
  monthIndex: number,
  weekStart: 0 | 1 = 1,
  today = new Date(),
): CalendarCell[] => {
  const first = new Date(year, monthIndex, 1)
  const firstWeekday = first.getDay()
  const leading = (firstWeekday - weekStart + 7) % 7
  const todayYear = today.getFullYear()
  const todayMonth = today.getMonth()
  const todayDate = today.getDate()
  const startDayOffset = 1 - leading
  const cells: CalendarCell[] = new Array(42)
  for (let i = 0; i < 42; i++) {
    const date = new Date(year, monthIndex, startDayOffset + i)
    const y = date.getFullYear()
    const m = date.getMonth()
    const day = date.getDate()
    cells[i] = {
      date,
      day,
      isCurrentMonth: m === monthIndex && y === year,
      isToday: y === todayYear && m === todayMonth && day === todayDate,
      key: `${y}-${pad2(m + 1)}-${pad2(day)}`,
    }
  }
  return cells
}

const WEEKDAY_NAMES_CACHE = new Map<string, readonly string[]>()
const MONTH_NAMES_CACHE = new Map<string, readonly string[]>()

export const getWeekdayNames = (locale = 'zh-CN', weekStart: 0 | 1 = 1): string[] => {
  const key = `${locale}:${weekStart}`
  let cached = WEEKDAY_NAMES_CACHE.get(key)
  if (!cached) {
    const fmt = new Intl.DateTimeFormat(locale, { weekday: 'short' })
    const names: string[] = new Array(7)
    for (let i = 0; i < 7; i++) {
      const dayOffset = (weekStart + i) % 7
      names[i] = fmt.format(new Date(2024, 0, 7 + dayOffset))
    }
    if (WEEKDAY_NAMES_CACHE.size >= 64) WEEKDAY_NAMES_CACHE.clear()
    WEEKDAY_NAMES_CACHE.set(key, names)
    cached = names
  }
  return [...cached]
}

export const getMonthNames = (locale = 'zh-CN'): string[] => {
  let cached = MONTH_NAMES_CACHE.get(locale)
  if (!cached) {
    const fmt = new Intl.DateTimeFormat(locale, { month: 'short' })
    const names: string[] = new Array(12)
    for (let m = 0; m < 12; m++) {
      names[m] = fmt.format(new Date(2024, m, 1))
    }
    if (MONTH_NAMES_CACHE.size >= 64) MONTH_NAMES_CACHE.clear()
    MONTH_NAMES_CACHE.set(locale, names)
    cached = names
  }
  return [...cached]
}
