import { type ReactNode, useEffect, useRef } from 'react'

/** SPIKE. Small pieces every tablet screen is built from. */

/** The sim's browser prints 12345 for toLocaleString, so thousands are grouped by hand. */
export const num = (value: number) => String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
export const feet = (value: number) => `${num(value)} ft`
export const deg = (value: number) => `${String(Math.round(value) % 360 || 360).padStart(3, '0')}°`
export const clock = (minutes: number) => `${Math.floor(minutes / 60)}:${String(Math.round(minutes % 60)).padStart(2, '0')}`

export type TabKey = 'flight' | 'route' | 'airports' | 'weather' | 'journey'

const ICONS: Record<TabKey | 'info', string> = {
  flight: 'M21 15.5v-2l-7.5-4.7V4a1.5 1.5 0 0 0-3 0v4.8L3 13.5v2l7.5-2.3V18l-2 1.5V21l3.5-1 3.5 1v-1.5l-2-1.5v-4.8z',
  route: 'M6 3a3 3 0 0 1 1 5.8V14a2 2 0 0 0 2 2h6.2a3 3 0 1 1 0 2H9a4 4 0 0 1-4-4V8.8A3 3 0 0 1 6 3z',
  airports: 'M10.5 3h3v18h-3zM4 3h2v18H4zM18 3h2v18h-2z',
  weather: 'M7 18a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.5 1.5A3.8 3.8 0 0 1 17.5 18z',
  journey: 'M4 5h16v2.4H4zM4 10.8h16v2.4H4zM4 16.6h16V19H4z',
  info: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-1.2 8h2.4v7h-2.4zm0-3.5h2.4v2.3h-2.4z'
}

export function Icon({ name }: { name: TabKey | 'info' }) {
  return (
    <svg className="t-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  )
}

/**
 * A screen's scrolling body. The sim's browser has no touch scrolling, so a drag with the mouse moves it, as a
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
      {children}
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

/** One big number with its label: the unit a tablet screen is read in. */
export function Stat({ label, value, unit, wide }: { label: string; value: string; unit?: string; wide?: boolean }) {
  return (
    <div className={wide ? 't-stat wide' : 't-stat'}>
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

/**
 * A list to pick from with the picked item's detail beside it: a side bar when the tablet is wide enough, a strip
 * of buttons across the top when it is not.
 */
export function Picker<K extends string>({
  items,
  picked,
  onPick,
  children
}: {
  items: { key: K; label: string; sub?: string }[]
  picked: K
  onPick: (key: K) => void
  children: ReactNode
}) {
  return (
    <div className="t-picker">
      <nav className="t-side" aria-label="Sections">
        {items.map((item) => (
          <button key={item.key} type="button" className={item.key === picked ? 'on' : undefined} aria-pressed={item.key === picked} onClick={() => onPick(item.key)}>
            <span className="t-side-label">{item.label}</span>
            {item.sub && <span className="t-side-sub">{item.sub}</span>}
          </button>
        ))}
      </nav>
      <div className="t-detail">{children}</div>
    </div>
  )
}
