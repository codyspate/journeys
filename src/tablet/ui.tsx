import { type ReactNode, useEffect, useRef } from 'react'

/** SPIKE. Small pieces every tablet page is built from. */

/** The sim's browser prints 12345 for toLocaleString, so thousands are grouped by hand. */
export const num = (value: number) => String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
export const feet = (value: number) => `${num(value)} ft`
export const deg = (value: number) => `${String(Math.round(value) % 360 || 360).padStart(3, '0')}°`
export const clock = (minutes: number) => `${Math.floor(minutes / 60)}:${String(Math.round(minutes % 60)).padStart(2, '0')}`

export type PageKey = 'map' | 'plan' | 'airports' | 'journey' | 'logbook' | 'more'

const ICONS: Record<PageKey, string> = {
  map: 'M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2zm7 .3v11.5l4 1.3V7.6z',
  plan: 'M6 3a3 3 0 0 1 1 5.8V14a2 2 0 0 0 2 2h6.2a3 3 0 1 1 0 2H9a4 4 0 0 1-4-4V8.8A3 3 0 0 1 6 3z',
  airports: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm-1.3 4h2.6v10h-2.6z',
  journey: 'M4 5h3v3H4zm5 .5h11v2H9zM4 10.5h3v3H4zm5 .5h11v2H9zM4 16h3v3H4zm5 .5h11v2H9z',
  logbook: 'M6 3h11a2 2 0 0 1 2 2v16H7a2 2 0 0 1-2-2V4a1 1 0 0 1 1-1zm1 15a.8.8 0 0 0 0 1.6h10V18zM9 7v2h7V7z',
  more: 'M5 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm7 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm7 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4z'
}

export function Icon({ name }: { name: PageKey }) {
  return (
    <svg className="t-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICONS[name]} fillRule="evenodd" />
    </svg>
  )
}

/**
 * A page's scrolling body. The sim's browser has no touch scrolling, so a drag with the mouse moves it, as a
 * finger would; the wheel works as well. A drag is not also taken as a tap on whatever it started on.
 */
export function Scroll({ children, resetKey }: { children: ReactNode; resetKey?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0
  }, [resetKey])
  useEffect(() => {
    const element = ref.current
    if (!element) return
    let from: { y: number; top: number } | null = null
    let dragged = false
    const wheel = (event: WheelEvent) => {
      element.scrollTop += event.deltaY
      event.preventDefault()
    }
    const down = (event: MouseEvent) => {
      from = { y: event.clientY, top: element.scrollTop }
      dragged = false
    }
    const move = (event: MouseEvent) => {
      if (!from) return
      if (Math.abs(event.clientY - from.y) > 6) dragged = true
      if (dragged) element.scrollTop = from.top - (event.clientY - from.y)
    }
    const up = () => {
      from = null
    }
    const click = (event: MouseEvent) => {
      if (!dragged) return
      dragged = false
      event.stopPropagation()
      event.preventDefault()
    }
    element.addEventListener('wheel', wheel)
    element.addEventListener('mousedown', down)
    element.addEventListener('mousemove', move)
    element.addEventListener('mouseup', up)
    element.addEventListener('mouseleave', up)
    element.addEventListener('click', click, true)
    return () => {
      element.removeEventListener('wheel', wheel)
      element.removeEventListener('mousedown', down)
      element.removeEventListener('mousemove', move)
      element.removeEventListener('mouseup', up)
      element.removeEventListener('mouseleave', up)
      element.removeEventListener('click', click, true)
    }
  }, [])
  return (
    <div className="t-scroll" ref={ref}>
      <div className="t-page">{children}</div>
    </div>
  )
}

export function Card({ title, aside, children }: { title?: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="t-card">
      {title && (
        <header className="t-card-head">
          <h3>{title}</h3>
          {aside && <span className="t-card-aside">{aside}</span>}
        </header>
      )}
      {children}
    </section>
  )
}

/** One big number with its label: the unit a tablet page is read in. */
export function Stat({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="t-stat">
      <span className="t-stat-label">{label}</span>
      <span className="t-stat-value">
        {value}
        {unit && <small> {unit}</small>}
      </span>
    </div>
  )
}

export const Stats = ({ children }: { children: ReactNode }) => <div className="t-stats">{children}</div>

/** A label and its value on one line. */
export function Row({ label, value, strong }: { label: string; value: ReactNode; strong?: boolean }) {
  return (
    <div className="t-row">
      <span className="t-row-label">{label}</span>
      <span className={strong ? 't-row-value strong' : 't-row-value'}>{value}</span>
    </div>
  )
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="t-empty">{children}</p>

/** A strip of sections across the top of a page, with the picked one below it. */
export function Picker<K extends string>({
  items,
  picked,
  onPick,
  children
}: {
  items: { key: K; label: string }[]
  picked: K
  onPick: (key: K) => void
  children: ReactNode
}) {
  return (
    <div className="t-picker">
      <nav className="t-strip" aria-label="Sections">
        {items.map((item) => (
          <button key={item.key} type="button" className={item.key === picked ? 'on' : undefined} aria-pressed={item.key === picked} onClick={() => onPick(item.key)}>
            {item.label}
          </button>
        ))}
      </nav>
      <div className="t-detail">{children}</div>
    </div>
  )
}

/** An on/off setting with what it does beside it. */
export function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" className="t-switch" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span className="t-switch-label">{label}</span>
      <span className={on ? 't-switch-track on' : 't-switch-track'}>
        <span className="t-switch-knob" />
      </span>
    </button>
  )
}

/** A plain button for one thing to do on a card. */
export function Action({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="t-action" onClick={onClick}>
      {label}
    </button>
  )
}

/** How full something is, 0 to 100. */
export function Meter({ value }: { value: number }) {
  const part = Math.max(0, Math.min(100, value))
  return (
    <span className="t-meter">
      <span className={part < 40 ? 't-meter-fill low' : part < 70 ? 't-meter-fill mid' : 't-meter-fill'} style={{ width: `${part}%` }} />
    </span>
  )
}
