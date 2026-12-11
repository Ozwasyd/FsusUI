import { defineComponent, h, shallowRef, type FunctionalComponent, type PropType } from 'vue'
import {
  FSUS_ICON_PATHS,
  ICON_PATH_SEARCH,
  ICON_PATH_CLOSE,
  ICON_PATH_CIRCLE_CLOSE,
  ICON_PATH_CIRCLE_CLOSE_FILLED,
  ICON_PATH_CHECK,
  ICON_PATH_CIRCLE_CHECK,
  ICON_PATH_CIRCLE_CHECK_FILLED,
  ICON_PATH_LOADING,
  ICON_PATH_ARROW_RIGHT,
  ICON_PATH_ARROW_LEFT,
  ICON_PATH_ARROW_UP,
  ICON_PATH_ARROW_DOWN,
  ICON_PATH_D_ARROW_LEFT,
  ICON_PATH_D_ARROW_RIGHT,
  ICON_PATH_CARET_RIGHT,
  ICON_PATH_CARET_LEFT,
  ICON_PATH_CARET_TOP,
  ICON_PATH_CARET_BOTTOM,
  ICON_PATH_PLUS,
  ICON_PATH_MINUS,
  ICON_PATH_WARNING,
  ICON_PATH_WARNING_FILLED,
  ICON_PATH_INFO_FILLED,
  ICON_PATH_QUESTION_FILLED,
  ICON_PATH_CALENDAR,
  ICON_PATH_CLOCK,
  ICON_PATH_VIEW,
  ICON_PATH_HIDE,
  ICON_PATH_DELETE,
  ICON_PATH_EDIT,
  ICON_PATH_COPY_DOCUMENT,
  ICON_PATH_UPLOAD,
  ICON_PATH_DOWNLOAD,
  ICON_PATH_ZOOM_IN,
  ICON_PATH_ZOOM_OUT,
  ICON_PATH_FULL_SCREEN,
  ICON_PATH_SCALE_TO_ORIGINAL,
  ICON_PATH_REFRESH_LEFT,
  ICON_PATH_REFRESH_RIGHT,
  ICON_PATH_BACK,
  ICON_PATH_STAR,
  ICON_PATH_STAR_FILLED,
  ICON_PATH_MORE,
  ICON_PATH_MORE_FILLED,
  ICON_PATH_SORT_UP,
  ICON_PATH_SORT_DOWN,
  ICON_PATH_SETTING,
  ICON_PATH_MENU,
  ICON_PATH_FILTER,
  ICON_PATH_FOLDER,
  ICON_PATH_FOLDER_OPENED,
  ICON_PATH_DOCUMENT,
  ICON_PATH_FILE,
  ICON_PATH_MOON,
  ICON_PATH_SUNNY,
  ICON_PATH_MONITOR,
  ICON_PATH_PICTURE_FILLED,
  ICON_PATH_BELL,
  ICON_PATH_LOCK,
  ICON_PATH_UNLOCK,
  ICON_PATH_LINK,
  ICON_PATH_PAPERCLIP,
  type FsusIconName,
} from './icon-paths'

export { FSUS_ICON_PATHS, type FsusIconName }

const customIconRegistry = new Map<string, string>()
const customIconVersion = /*#__PURE__*/ shallowRef(0)

export const registerFsusIcon = (name: string, pathData: string): void => {
  customIconRegistry.set(name, pathData)
  customIconVersion.value += 1
}

export const registerFsusIcons = (icons: Record<string, string>): void => {
  let changed = false
  for (const [name, pathData] of Object.entries(icons)) {
    customIconRegistry.set(name, pathData)
    changed = true
  }
  if (changed) customIconVersion.value += 1
}

export const resolveFsusIconPath = (name?: string): string | undefined => {
  if (!name) return undefined
  if (customIconRegistry.size > 0 && customIconVersion.value >= 0) {
    // Subscribe reactively only when custom icons have been registered
    const custom = customIconRegistry.get(name)
    if (custom !== undefined) return custom
  }
  return (FSUS_ICON_PATHS as Record<string, string>)[name]
}

export interface FsusIconProps {
  name?: FsusIconName | (string & {})
  path?: string
  size?: number | string
  color?: string
  spin?: boolean
  label?: string
  decorative?: boolean
  variant?: 'default' | 'linear'
  viewBox?: string
}

const CANONICAL_ICON_SIZES = new Set(['10', '12', '14', '16', '18', '20', '24'])
const NUMERIC_SIZE_RE = /^\d+(?:\.\d+)?$/
const DEFAULT_SVG_ATTRS = {
  viewBox: '0 0 1024 1024',
  width: '1em',
  height: '1em',
  fill: 'currentColor',
  'aria-hidden': 'true',
  focusable: 'false',
} as const

const toCssSize = (size?: number | string): string | undefined => {
  if (size === undefined || size === '') return undefined
  return typeof size === 'number' || NUMERIC_SIZE_RE.test(size) ? `${size}px` : size
}

const toCanonicalSizeToken = (size?: number | string): string | undefined => {
  if (size === undefined || size === '') return undefined
  if (typeof size === 'number') {
    switch (size) {
      case 10:
        return '10'
      case 12:
        return '12'
      case 14:
        return '14'
      case 16:
        return '16'
      case 18:
        return '18'
      case 20:
        return '20'
      case 24:
        return '24'
      default:
        return undefined
    }
  }
  const trimmed = size.trim()
  const raw = trimmed.endsWith('px') ? trimmed.slice(0, -2) : trimmed
  return CANONICAL_ICON_SIZES.has(raw) ? raw : undefined
}

const renderIconVNode = (
  resolvedPath: string | undefined,
  size: number | string | undefined,
  color: string | undefined,
  spin: boolean,
  label: string | undefined,
  decorative: boolean | undefined,
  variant: 'default' | 'linear' | undefined,
  viewBox: string,
  slotContent?: unknown,
) => {
  const isDecorative = decorative ?? !label
  const canonicalSize = toCanonicalSizeToken(size)
  const fontSize = canonicalSize ? undefined : toCssSize(size)
  let style: Record<string, string> | undefined
  if (fontSize && color) {
    style = { fontSize, color }
  } else if (fontSize) {
    style = { fontSize }
  } else if (color) {
    style = { color }
  }

  const attrs: Record<string, unknown> = {
    class: 'fsus-icon',
    'data-size': canonicalSize,
    'data-spin': spin ? '' : undefined,
    'data-variant': variant === 'linear' ? 'linear' : undefined,
    'aria-hidden': isDecorative ? 'true' : undefined,
    'aria-label': isDecorative ? undefined : label,
    role: isDecorative ? undefined : 'img',
  }
  if (style !== undefined) attrs.style = style

  return h(
    'span',
    attrs,
    slotContent !== undefined
      ? (slotContent as any)
      : resolvedPath
        ? [
            h(
              'svg',
              viewBox === '0 0 1024 1024'
                ? DEFAULT_SVG_ATTRS
                : {
                    viewBox,
                    width: '1em',
                    height: '1em',
                    fill: 'currentColor',
                    'aria-hidden': 'true',
                    focusable: 'false',
                  },
              [h('path', { d: resolvedPath })],
            ),
          ]
        : undefined,
  )
}

export interface FsusStaticIconProps {
  size?: number | string
  color?: string
  spin?: boolean
  label?: string
  decorative?: boolean
}

const STATIC_ICON_PROPS = {
  size: { type: [Number, String] as PropType<number | string>, default: undefined },
  color: { type: String, default: undefined },
  spin: { type: Boolean, default: false },
  label: { type: String, default: undefined },
  decorative: { type: Boolean, default: undefined },
} as const

export const FsusIcon = /*#__PURE__*/ defineComponent({
  name: 'FsusIcon',
  props: {
    name: { type: String as PropType<FsusIconName | (string & {})>, default: undefined },
    path: { type: String, default: undefined },
    size: { type: [Number, String] as PropType<number | string>, default: undefined },
    color: { type: String, default: undefined },
    spin: { type: Boolean, default: false },
    label: { type: String, default: undefined },
    decorative: { type: Boolean, default: undefined },
    variant: { type: String as PropType<'default' | 'linear'>, default: undefined },
    viewBox: { type: String, default: '0 0 1024 1024' },
  },
  setup(props, { slots }) {
    return () => {
      const slotContent = slots.default ? slots.default() : undefined
      const resolvedPath =
        slotContent !== undefined ? undefined : (props.path ?? resolveFsusIconPath(props.name))
      return renderIconVNode(
        resolvedPath,
        props.size,
        props.color,
        props.spin,
        props.label,
        props.decorative,
        props.variant,
        props.viewBox,
        slotContent,
      )
    }
  },
})

const createStaticFsusIcon = (
  iconName: FsusIconName,
  displayName: string | undefined,
  staticPath: string | undefined,
): FunctionalComponent<FsusStaticIconProps> => {
  const Icon: FunctionalComponent<FsusStaticIconProps> = (props) => {
    let resolvedPath: string | undefined
    if (customIconRegistry.size > 0 && customIconVersion.value >= 0) {
      resolvedPath = customIconRegistry.get(iconName)
    }
    if (resolvedPath === undefined) {
      resolvedPath = staticPath
    }
    return renderIconVNode(
      resolvedPath,
      props.size,
      props.color,
      Boolean(props.spin),
      props.label,
      props.decorative,
      undefined,
      '0 0 1024 1024',
    )
  }
  Icon.displayName = displayName ?? `FsusIcon_${iconName}`
  Icon.props = STATIC_ICON_PROPS
  return Icon
}

export const createFsusIcon = (
  iconName: FsusIconName,
  displayName?: string,
  staticPath?: string,
) =>
  createStaticFsusIcon(
    iconName,
    displayName,
    staticPath ?? (FSUS_ICON_PATHS as Record<string, string>)[iconName],
  )

// Canonical named icons (direct single-component render with /*#__PURE__*/ tree-shaking)
export const FsusIconSearch = /*#__PURE__*/ createStaticFsusIcon('search', 'FsusIconSearch', ICON_PATH_SEARCH)
export const FsusIconClose = /*#__PURE__*/ createStaticFsusIcon('close', 'FsusIconClose', ICON_PATH_CLOSE)
export const FsusIconCircleClose = /*#__PURE__*/ createStaticFsusIcon('circle-close', 'FsusIconCircleClose', ICON_PATH_CIRCLE_CLOSE)
export const FsusIconCircleCloseFilled = /*#__PURE__*/ createStaticFsusIcon('circle-close-filled', 'FsusIconCircleCloseFilled', ICON_PATH_CIRCLE_CLOSE_FILLED)
export const FsusIconCheck = /*#__PURE__*/ createStaticFsusIcon('check', 'FsusIconCheck', ICON_PATH_CHECK)
export const FsusIconCircleCheck = /*#__PURE__*/ createStaticFsusIcon('circle-check', 'FsusIconCircleCheck', ICON_PATH_CIRCLE_CHECK)
export const FsusIconCircleCheckFilled = /*#__PURE__*/ createStaticFsusIcon('circle-check-filled', 'FsusIconCircleCheckFilled', ICON_PATH_CIRCLE_CHECK_FILLED)
export const FsusIconLoading = /*#__PURE__*/ createStaticFsusIcon('loading', 'FsusIconLoading', ICON_PATH_LOADING)
export const FsusIconArrowRight = /*#__PURE__*/ createStaticFsusIcon('arrow-right', 'FsusIconArrowRight', ICON_PATH_ARROW_RIGHT)
export const FsusIconArrowLeft = /*#__PURE__*/ createStaticFsusIcon('arrow-left', 'FsusIconArrowLeft', ICON_PATH_ARROW_LEFT)
export const FsusIconArrowUp = /*#__PURE__*/ createStaticFsusIcon('arrow-up', 'FsusIconArrowUp', ICON_PATH_ARROW_UP)
export const FsusIconArrowDown = /*#__PURE__*/ createStaticFsusIcon('arrow-down', 'FsusIconArrowDown', ICON_PATH_ARROW_DOWN)
export const FsusIconDoubleLeft = /*#__PURE__*/ createStaticFsusIcon('d-arrow-left', 'FsusIconDoubleLeft', ICON_PATH_D_ARROW_LEFT)
export const FsusIconDoubleRight = /*#__PURE__*/ createStaticFsusIcon('d-arrow-right', 'FsusIconDoubleRight', ICON_PATH_D_ARROW_RIGHT)
export const FsusIconCaretRight = /*#__PURE__*/ createStaticFsusIcon('caret-right', 'FsusIconCaretRight', ICON_PATH_CARET_RIGHT)
export const FsusIconCaretLeft = /*#__PURE__*/ createStaticFsusIcon('caret-left', 'FsusIconCaretLeft', ICON_PATH_CARET_LEFT)
export const FsusIconCaretTop = /*#__PURE__*/ createStaticFsusIcon('caret-top', 'FsusIconCaretTop', ICON_PATH_CARET_TOP)
export const FsusIconCaretBottom = /*#__PURE__*/ createStaticFsusIcon('caret-bottom', 'FsusIconCaretBottom', ICON_PATH_CARET_BOTTOM)
export const FsusIconPlus = /*#__PURE__*/ createStaticFsusIcon('plus', 'FsusIconPlus', ICON_PATH_PLUS)
export const FsusIconMinus = /*#__PURE__*/ createStaticFsusIcon('minus', 'FsusIconMinus', ICON_PATH_MINUS)
export const FsusIconWarning = /*#__PURE__*/ createStaticFsusIcon('warning', 'FsusIconWarning', ICON_PATH_WARNING)
export const FsusIconWarningFilled = /*#__PURE__*/ createStaticFsusIcon('warning-filled', 'FsusIconWarningFilled', ICON_PATH_WARNING_FILLED)
export const FsusIconInfoFilled = /*#__PURE__*/ createStaticFsusIcon('info-filled', 'FsusIconInfoFilled', ICON_PATH_INFO_FILLED)
export const FsusIconQuestionFilled = /*#__PURE__*/ createStaticFsusIcon('question-filled', 'FsusIconQuestionFilled', ICON_PATH_QUESTION_FILLED)
export const FsusIconCalendar = /*#__PURE__*/ createStaticFsusIcon('calendar', 'FsusIconCalendar', ICON_PATH_CALENDAR)
export const FsusIconClock = /*#__PURE__*/ createStaticFsusIcon('clock', 'FsusIconClock', ICON_PATH_CLOCK)
export const FsusIconView = /*#__PURE__*/ createStaticFsusIcon('view', 'FsusIconView', ICON_PATH_VIEW)
export const FsusIconHide = /*#__PURE__*/ createStaticFsusIcon('hide', 'FsusIconHide', ICON_PATH_HIDE)
export const FsusIconDelete = /*#__PURE__*/ createStaticFsusIcon('delete', 'FsusIconDelete', ICON_PATH_DELETE)
export const FsusIconEdit = /*#__PURE__*/ createStaticFsusIcon('edit', 'FsusIconEdit', ICON_PATH_EDIT)
export const FsusIconCopy = /*#__PURE__*/ createStaticFsusIcon('copy-document', 'FsusIconCopy', ICON_PATH_COPY_DOCUMENT)
export const FsusIconUpload = /*#__PURE__*/ createStaticFsusIcon('upload', 'FsusIconUpload', ICON_PATH_UPLOAD)
export const FsusIconDownload = /*#__PURE__*/ createStaticFsusIcon('download', 'FsusIconDownload', ICON_PATH_DOWNLOAD)
export const FsusIconZoomIn = /*#__PURE__*/ createStaticFsusIcon('zoom-in', 'FsusIconZoomIn', ICON_PATH_ZOOM_IN)
export const FsusIconZoomOut = /*#__PURE__*/ createStaticFsusIcon('zoom-out', 'FsusIconZoomOut', ICON_PATH_ZOOM_OUT)
export const FsusIconFullScreen = /*#__PURE__*/ createStaticFsusIcon('full-screen', 'FsusIconFullScreen', ICON_PATH_FULL_SCREEN)
export const FsusIconScaleOriginal = /*#__PURE__*/ createStaticFsusIcon('scale-to-original', 'FsusIconScaleOriginal', ICON_PATH_SCALE_TO_ORIGINAL)
export const FsusIconRefreshLeft = /*#__PURE__*/ createStaticFsusIcon('refresh-left', 'FsusIconRefreshLeft', ICON_PATH_REFRESH_LEFT)
export const FsusIconRefreshRight = /*#__PURE__*/ createStaticFsusIcon('refresh-right', 'FsusIconRefreshRight', ICON_PATH_REFRESH_RIGHT)
export const FsusIconBack = /*#__PURE__*/ createStaticFsusIcon('back', 'FsusIconBack', ICON_PATH_BACK)
export const FsusIconStar = /*#__PURE__*/ createStaticFsusIcon('star', 'FsusIconStar', ICON_PATH_STAR)
export const FsusIconStarFilled = /*#__PURE__*/ createStaticFsusIcon('star-filled', 'FsusIconStarFilled', ICON_PATH_STAR_FILLED)
export const FsusIconMore = /*#__PURE__*/ createStaticFsusIcon('more', 'FsusIconMore', ICON_PATH_MORE)
export const FsusIconMoreFilled = /*#__PURE__*/ createStaticFsusIcon('more-filled', 'FsusIconMoreFilled', ICON_PATH_MORE_FILLED)
export const FsusIconSortUp = /*#__PURE__*/ createStaticFsusIcon('sort-up', 'FsusIconSortUp', ICON_PATH_SORT_UP)
export const FsusIconSortDown = /*#__PURE__*/ createStaticFsusIcon('sort-down', 'FsusIconSortDown', ICON_PATH_SORT_DOWN)
export const FsusIconSettings = /*#__PURE__*/ createStaticFsusIcon('setting', 'FsusIconSettings', ICON_PATH_SETTING)
export const FsusIconMenu = /*#__PURE__*/ createStaticFsusIcon('menu', 'FsusIconMenu', ICON_PATH_MENU)
export const FsusIconFilter = /*#__PURE__*/ createStaticFsusIcon('filter', 'FsusIconFilter', ICON_PATH_FILTER)
export const FsusIconFolder = /*#__PURE__*/ createStaticFsusIcon('folder', 'FsusIconFolder', ICON_PATH_FOLDER)
export const FsusIconFolderOpened = /*#__PURE__*/ createStaticFsusIcon('folder-opened', 'FsusIconFolderOpened', ICON_PATH_FOLDER_OPENED)
export const FsusIconDocument = /*#__PURE__*/ createStaticFsusIcon('document', 'FsusIconDocument', ICON_PATH_DOCUMENT)
export const FsusIconFile = /*#__PURE__*/ createStaticFsusIcon('file', 'FsusIconFile', ICON_PATH_FILE)
export const FsusIconMoon = /*#__PURE__*/ createStaticFsusIcon('moon', 'FsusIconMoon', ICON_PATH_MOON)
export const FsusIconSun = /*#__PURE__*/ createStaticFsusIcon('sunny', 'FsusIconSun', ICON_PATH_SUNNY)
export const FsusIconMonitor = /*#__PURE__*/ createStaticFsusIcon('monitor', 'FsusIconMonitor', ICON_PATH_MONITOR)
export const FsusIconPicture = /*#__PURE__*/ createStaticFsusIcon('picture-filled', 'FsusIconPicture', ICON_PATH_PICTURE_FILLED)
export const FsusIconBell = /*#__PURE__*/ createStaticFsusIcon('bell', 'FsusIconBell', ICON_PATH_BELL)
export const FsusIconLock = /*#__PURE__*/ createStaticFsusIcon('lock', 'FsusIconLock', ICON_PATH_LOCK)
export const FsusIconUnlock = /*#__PURE__*/ createStaticFsusIcon('unlock', 'FsusIconUnlock', ICON_PATH_UNLOCK)
export const FsusIconLink = /*#__PURE__*/ createStaticFsusIcon('link', 'FsusIconLink', ICON_PATH_LINK)
export const FsusIconPaperclip = /*#__PURE__*/ createStaticFsusIcon('paperclip', 'FsusIconPaperclip', ICON_PATH_PAPERCLIP)
