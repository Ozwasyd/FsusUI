import { defineComponent, h, reactive, render, type Component, type VNode } from 'vue'
import { isClient, type FsusTone } from '@fsusui/core'
import {
  FsusIconCircleCheckFilled,
  FsusIconCircleCloseFilled,
  FsusIconClose,
  FsusIconInfoFilled,
  FsusIconWarningFilled,
} from '@fsusui/icons'

export type FsusNotificationPosition = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left'

export interface FsusNotificationOptions {
  title: string
  message?: string | VNode
  tone?: FsusTone
  position?: FsusNotificationPosition
  duration?: number
  closable?: boolean
  onClose?: () => void
}

export interface FsusNotificationHandle {
  close: () => void
}

interface NotificationRecord {
  id: number
  title: string
  message?: string | VNode
  tone: FsusTone
  position: FsusNotificationPosition
  closable: boolean
  onClose?: () => void
  timer?: ReturnType<typeof setTimeout>
}

let itemsRef: NotificationRecord[] | null = null
const getItems = (): NotificationRecord[] => {
  if (!itemsRef) {
    itemsRef = reactive<NotificationRecord[]>([])
  }
  return itemsRef
}
let seed = 0
let hostEl: HTMLElement | null = null
const positions: FsusNotificationPosition[] = [
  'top-right',
  'top-left',
  'bottom-right',
  'bottom-left',
]

const toneIcon: Record<FsusTone, Component> = {
  neutral: FsusIconInfoFilled,
  info: FsusIconInfoFilled,
  success: FsusIconCircleCheckFilled,
  warning: FsusIconWarningFilled,
  danger: FsusIconCircleCloseFilled,
}

const remove = (id: number) => {
  if (!itemsRef) return
  const idx = itemsRef.findIndex((n) => n.id === id)
  if (idx === -1) return
  const [removed] = itemsRef.splice(idx, 1)
  if (removed?.timer) clearTimeout(removed.timer)
  removed?.onClose?.()
}

const NotificationHost = defineComponent({
  name: 'FsusNotificationHost',
  setup() {
    const items = getItems()
    return () => {
      const buckets: Record<FsusNotificationPosition, NotificationRecord[]> = {
        'top-right': [],
        'top-left': [],
        'bottom-right': [],
        'bottom-left': [],
      }
      for (let i = 0; i < items.length; i += 1) {
        const n = items[i]!
        buckets[n.position].push(n)
      }
      return h(
        'div',
        { class: 'fsus-notification-root' },
        positions.map((pos) => {
          const group = buckets[pos]
          if (group.length === 0) return null
          return h(
            'div',
            { key: pos, class: 'fsus-notification-stack', 'data-position': pos },
            group.map((n) =>
              h('article', { key: n.id, class: 'fsus-notification', role: 'alert', 'data-tone': n.tone }, [
                h(toneIcon[n.tone], { class: 'fsus-notification__icon' }),
                h('div', { class: 'fsus-notification__body' }, [
                  h('div', { class: 'fsus-notification__title' }, n.title),
                  n.message ? h('div', { class: 'fsus-notification__message' }, [n.message]) : null,
                ]),
                n.closable
                  ? h(
                      'button',
                      {
                        type: 'button',
                        class: 'fsus-notification__close',
                        'aria-label': 'Close notification',
                        onClick: () => remove(n.id),
                      },
                      [h(FsusIconClose, { size: 14 })],
                    )
                  : null,
              ]),
            ),
          )
        }),
      )
    }
  },
})

const ensureHost = () => {
  if (!isClient) return
  if (!hostEl || !document.body.contains(hostEl)) {
    hostEl = document.createElement('div')
    hostEl.dataset.fsusNotificationHost = ''
    document.body.appendChild(hostEl)
    render(h(NotificationHost), hostEl)
  }
}

const show = (options: FsusNotificationOptions): FsusNotificationHandle => {
  const id = ++seed
  const duration = options.duration ?? 4500
  const rec: NotificationRecord = {
    id,
    title: options.title,
    message: options.message,
    tone: options.tone ?? 'neutral',
    position: options.position ?? 'top-right',
    closable: options.closable ?? true,
    onClose: options.onClose,
  }
  if (duration > 0) {
    rec.timer = setTimeout(() => remove(id), duration)
  }
  getItems().push(rec)
  ensureHost()
  return { close: () => remove(id) }
}

const createTone =
  (tone: FsusTone) =>
  (options: Omit<FsusNotificationOptions, 'tone'>): FsusNotificationHandle =>
    show({ ...options, tone })

export const FsusNotification = /*#__PURE__*/ Object.assign(show, {
  info: /*#__PURE__*/ createTone('info'),
  success: /*#__PURE__*/ createTone('success'),
  warning: /*#__PURE__*/ createTone('warning'),
  danger: /*#__PURE__*/ createTone('danger'),
  closeAll: () => {
    if (!itemsRef || itemsRef.length === 0) return
    const snapshot = itemsRef.slice()
    itemsRef.length = 0
    for (let i = 0; i < snapshot.length; i += 1) {
      const n = snapshot[i]!
      if (n.timer) clearTimeout(n.timer)
      n.onClose?.()
    }
  },
})
