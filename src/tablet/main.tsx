import { Component, type ReactNode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { LiveSim, Settings } from '../shared/airframe'
import type { LegBrief } from '../shared/brief'
import type { Journey, Leg } from '../shared/journey'
import type { JourneysApi } from '../shared/types'
import type { WeatherNear } from '../shared/weather'
import { currentJourney, progressOf } from '../renderer/src/homeState'
import { AirportsScreen, FlightScreen, JourneyScreen, RouteScreen, WeatherScreen } from './screens'
import { Card, Empty, Icon, Row, Scroll, type TabKey } from './ui'
import './tablet.css'

/**
 * SPIKE. Journeys as a tablet app: in the sim's tablet, or in a browser. Its screens are its own, built for a small
 * touch screen and the sim's older browser; the data, types and flight arithmetic are the desktop app's. Calls to
 * `window.journeys` go to the running desktop app over localhost.
 */
const DESKTOP = 'http://127.0.0.1:19741'
const CALLS = ['liveSim', 'listJourneys', 'legBrief', 'weatherHere', 'airportWeather', 'getSettings'] as const

/** Plain XMLHttpRequest: the one request style sure to be in the sim's browser. */
function call(method: string, args: unknown[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', `${DESKTOP}/call`)
    request.setRequestHeader('content-type', 'application/json')
    request.timeout = 15_000
    request.onload = () => {
      try {
        const answer = JSON.parse(request.responseText) as { result?: unknown; error?: string }
        if (request.status === 200) resolve(answer.result)
        else reject(new Error(answer.error ?? `The desktop app answered ${request.status}.`))
      } catch {
        reject(new Error(`The desktop app answered ${request.status} with something unreadable.`))
      }
    }
    request.onerror = () => reject(new Error('no answer'))
    request.ontimeout = () => reject(new Error('took too long'))
    request.send(JSON.stringify({ method, args }))
  })
}

const api: Record<string, unknown> = {}
for (const method of CALLS) api[method] = (...args: unknown[]) => call(method, args)
;(window as unknown as { journeys: Partial<JourneysApi> }).journeys = api as Partial<JourneysApi>

const OFFLINE = { connected: false, lat: null, lon: null, onGround: null, flightId: null, nearAirport: null, altFt: null, gsKts: null, headingTrue: null, paused: false } as unknown as LiveSim

/** Something fetched now and again, keeping the last answer while the next is on its way. */
function usePolled<T>(load: (() => Promise<T>) | null, everyMs: number, key: string): { value: T | null; failed: boolean } {
  const [state, setState] = useState<{ key: string; value: T | null; failed: boolean }>({ key, value: null, failed: false })
  const latest = useRef(load)
  latest.current = load
  useEffect(() => {
    if (!latest.current) return
    let current = true
    const run = () =>
      latest.current?.().then(
        (value) => current && setState({ key, value, failed: false }),
        () => current && setState((before) => ({ key, value: before.key === key ? before.value : null, failed: true }))
      )
    void run()
    const timer = setInterval(run, everyMs)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [key, everyMs])
  return state.key === key ? state : { value: null, failed: false }
}

/**
 * How much of the top and bottom of the app's own area the tablet covers with its clock and its dock. Found by
 * asking what is on top at points down the screen, since the tablet doesn't say.
 */
function useCovered(holder: React.RefObject<HTMLDivElement | null>) {
  const [covered, setCovered] = useState({ top: 0, bottom: 0 })
  useEffect(() => {
    const measure = () => {
      const element = holder.current
      if (!element || typeof document.elementFromPoint !== 'function') return
      const box = element.getBoundingClientRect()
      if (box.height < 100) return
      const mine = (x: number, y: number) => {
        const at = document.elementFromPoint(x, y)
        return !at || element.contains(at)
      }
      const columns = [0.08, 0.3, 0.5, 0.7, 0.92].map((part) => box.left + box.width * part)
      const edge = (from: number, step: number) => {
        let depth = 0
        for (let y = from; Math.abs(y - from) < box.height / 4; y += step) {
          if (columns.every((x) => mine(x, y))) break
          depth = Math.abs(y - from) + Math.abs(step)
        }
        return depth
      }
      const next = { top: edge(box.top + 2, 4), bottom: edge(box.bottom - 2, -4) }
      setCovered((before) => (before.top === next.top && before.bottom === next.bottom ? before : next))
    }
    measure()
    const timers = [300, 1500, 5000].map((ms) => setTimeout(measure, ms))
    window.addEventListener('resize', measure)
    return () => {
      timers.forEach(clearTimeout)
      window.removeEventListener('resize', measure)
    }
  }, [holder])
  return covered
}

const TABS: { key: TabKey; label: string }[] = [
  { key: 'flight', label: 'Flight' },
  { key: 'route', label: 'Route' },
  { key: 'airports', label: 'Airports' },
  { key: 'weather', label: 'Weather' },
  { key: 'journey', label: 'Journey' }
]

function Tablet() {
  const holder = useRef<HTMLDivElement>(null)
  const covered = useCovered(holder)
  const [tab, setTab] = useState<TabKey>('flight')
  const [about, setAbout] = useState(false)
  const [viewedId, setViewedId] = useState<string | null>(null)
  const [wide, setWide] = useState(false)

  const live = usePolled<LiveSim>(() => window.journeys.liveSim(), 2000, 'live')
  const journeys = usePolled<Journey[]>(() => window.journeys.listJourneys(), 10_000, 'journeys')
  const settings = usePolled<Settings>(() => window.journeys.getSettings(), 60_000, 'settings')
  const sim = live.value ?? OFFLINE
  const here = usePolled<WeatherNear | null>(sim.connected ? () => window.journeys.weatherHere() : null, 120_000, `here-${sim.connected}`)

  const journey = journeys.value ? currentJourney(journeys.value) : null
  const nextLeg: Leg | null = journey ? (progressOf(journey).next ?? null) : null
  const viewed: Leg | null = (journey && viewedId ? journey.legs.find((leg) => leg.id === viewedId && leg.status === 'planned') : null) ?? nextLeg
  const briefOf = (leg: Leg | null) => (journey && leg ? () => window.journeys.legBrief(journey.id, leg.id) : null)
  const nextBrief = usePolled<LegBrief>(briefOf(nextLeg), 60_000, `brief-${journey?.id}-${nextLeg?.id}`)
  const viewedBrief = usePolled<LegBrief>(viewed && viewed.id !== nextLeg?.id ? briefOf(viewed) : null, 300_000, `brief-${journey?.id}-${viewed?.id}`)
  const brief = viewed && viewed.id === nextLeg?.id ? nextBrief.value : viewedBrief.value

  useEffect(() => {
    const measure = () => holder.current && setWide(holder.current.clientWidth >= 620)
    measure()
    const timer = setTimeout(measure, 500)
    window.addEventListener('resize', measure)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('resize', measure)
    }
  }, [])

  const status = live.failed ? 'Desktop app not answering' : sim.connected ? (sim.aircraftName ?? 'Connected') : 'Waiting for the sim'
  const other = viewed && nextLeg && viewed.id !== nextLeg.id
  const needsLeg = (screen: ReactNode) => (journey && viewed ? screen : <Scroll>{<Empty>{journeys.value ? 'No Journey is under way.' : 'Getting your Journey.'}</Empty>}</Scroll>)

  return (
    <div className={`tablet${wide ? ' wide' : ''}`} ref={holder} style={{ paddingTop: covered.top, paddingBottom: covered.bottom }}>
      <header className="t-bar">
        <h1>Journeys</h1>
        <span className={`t-status${live.failed ? ' bad' : sim.connected ? ' good' : ''}`}>{status}</span>
        <button type="button" className="t-bar-button" aria-label="About this connection" aria-pressed={about} onClick={() => setAbout(!about)}>
          <Icon name="info" />
        </button>
      </header>
      {other && tab !== 'flight' && tab !== 'weather' && !about && (
        <button type="button" className="t-chip" onClick={() => setViewedId(null)}>
          Showing {viewed.from.ident} to {viewed.to.ident}. Tap for the next leg.
        </button>
      )}
      <div className="t-body">
        {about ? (
          <Scroll>
            <Card title="Connection">
              <Row label="Desktop app" value={live.failed ? 'Not answering' : live.value ? 'Answering' : 'Not asked yet'} />
              <Row label="Sim" value={sim.connected ? 'Connected' : 'Not connected'} />
            </Card>
            <Card title="Spike facts">
              <Row label="Page" value={location.origin} />
              <Row label="Screen" value={`${holder.current?.clientWidth ?? 0} x ${holder.current?.clientHeight ?? 0}, covered ${covered.top} top, ${covered.bottom} bottom`} />
              <Row label="Font" value={holder.current ? getComputedStyle(holder.current).fontFamily : ''} />
              <Row label="Characters" value={'dot [·] degree [°] arrow [→] dash [—]'} />
              <p className="t-raw">{navigator.userAgent}</p>
            </Card>
          </Scroll>
        ) : tab === 'flight' ? (
          <FlightScreen journey={journey} leg={nextLeg} live={sim} brief={nextBrief.value} descent={settings.value?.descent ?? null} />
        ) : tab === 'route' ? (
          needsLeg(<RouteScreen journey={journey!} leg={viewed!} live={sim} brief={brief} isNext={!other} />)
        ) : tab === 'airports' ? (
          needsLeg(<AirportsScreen leg={viewed!} brief={brief} />)
        ) : tab === 'weather' ? (
          <WeatherScreen leg={nextLeg} brief={nextBrief.value} here={here.value} connected={sim.connected} />
        ) : (
          needsLeg(
            <JourneyScreen
              journey={journey!}
              viewedId={viewed?.id ?? ''}
              onView={(legId) => {
                setViewedId(legId === nextLeg?.id ? null : legId)
                setTab('route')
              }}
            />
          )
        )}
      </div>
      <nav className="t-tabs" aria-label="Journeys">
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            className={!about && item.key === tab ? 'on' : undefined}
            aria-pressed={!about && item.key === tab}
            onClick={() => {
              setTab(item.key)
              setAbout(false)
            }}
          >
            <Icon name={item.key} />
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}

/** A screen that fails says so on the tablet, where there is no console to look at. */
class Guard extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null }
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error) }
  }
  render() {
    return this.state.error ? <pre className="t-raw">Journeys hit a problem on the tablet: {this.state.error}</pre> : this.props.children
  }
}

/** Puts the tablet app into an element. The in-sim shell calls this once its own page is on screen. */
export function mountJourneys(element: HTMLElement): () => void {
  element.classList.add('journeys-efb')
  const root = createRoot(element)
  root.render(
    <Guard>
      <Tablet />
    </Guard>
  )
  return () => root.unmount()
}

;(window as unknown as { mountJourneys: typeof mountJourneys }).mountJourneys = mountJourneys
// In a plain browser page, start right away.
const standIn = document.getElementById('journeys-tablet')
if (standIn) mountJourneys(standIn)
