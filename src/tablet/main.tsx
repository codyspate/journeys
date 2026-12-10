import { Component, type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AirframeRecord, LiveSim, Settings } from '../shared/airframe'
import type { LegBrief } from '../shared/brief'
import type { CabinReading } from '../shared/carry'
import type { Journey, Leg } from '../shared/journey'
import type { JourneysApi } from '../shared/types'
import type { WeatherNear } from '../shared/weather'
import { currentJourney, progressOf } from '../renderer/src/homeState'
import { FlightPage, HangarPage, JourneyPage, LegPage, LogbookPage, RulesPage, SettingsPage, type TabletFlight } from './screens'
import { Empty, Icon, type PageKey, Scroll } from './ui'
import './tablet.css'

/**
 * SPIKE. Journeys as a tablet app: in the sim's tablet, or in a browser. Its pages are its own, built for a small
 * touch screen and the sim's older browser; the data, types and flight arithmetic are the desktop app's. Calls to
 * `window.journeys` go to the running desktop app over localhost.
 */
const DESKTOP = 'http://127.0.0.1:19741'
const CALLS = ['liveSim', 'listJourneys', 'legBrief', 'weatherHere', 'airportWeather', 'getSettings', 'updateSettings', 'listAirframes', 'cabinReading'] as const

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

// For screenshots in a browser, with `?demo` on the address: an aircraft part way along the next leg, with people
// aboard. Never on in the sim, whose page has no address to add it to.
const DEMO = location.search.indexOf('demo') >= 0
if (DEMO) {
  const real = api as unknown as JourneysApi
  const leg = async () => {
    const journey = currentJourney((await call('listJourneys', [])) as Journey[])
    return journey ? (progressOf(journey).next ?? null) : null
  }
  api.liveSim = async (): Promise<LiveSim> => {
    const next = await leg()
    const to = next?.vorRoute?.[0] ?? next?.to
    const part = 0.55
    return {
      connected: true,
      aircraftKey: 'demo',
      aircraftName: 'Comanche 250',
      lat: next && to ? next.from.lat + (to.lat - next.from.lat) * part : 35.4,
      lon: next && to ? next.from.lon + (to.lon - next.from.lon) * part : -87.1,
      onGround: false,
      nearAirport: null,
      headingTrue: 14,
      altFt: 13480,
      gsKts: 164,
      paused: false,
      flightId: 'demo'
    }
  }
  api.weatherHere = async () => {
    const next = await leg()
    return next ? real.airportWeather(next.from.ident) : null
  }
  api.cabinReading = async (): Promise<CabinReading> => ({
    parties: [
      { partyId: 'a', summary: 'Two surveyors for KSEQ', comfort: 82, worst: null },
      { partyId: 'b', summary: '410 lb of machine parts', comfort: 58, worst: 'A steep turn after takeoff' }
    ]
  })
}

const OFFLINE = { connected: false, lat: null, lon: null, onGround: null, flightId: null, nearAirport: null, altFt: null, gsKts: null, headingTrue: null, paused: false, aircraftKey: null, aircraftName: null } as LiveSim

/** Something fetched now and again, keeping the last answer while the next is on its way. */
function usePolled<T>(load: (() => Promise<T>) | null, everyMs: number, key: string): { value: T | null; failed: boolean } {
  const [state, setState] = useState<{ key: string; value: T | null; failed: boolean }>({ key, value: null, failed: false })
  const latest = useRef(load)
  latest.current = load
  const on = load !== null
  useEffect(() => {
    if (!on) return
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
  }, [key, everyMs, on])
  return state.key === key ? state : { value: null, failed: false }
}

/**
 * How much of the top and bottom of the app's own area the tablet covers with its clock and its dock. Found by
 * asking what is on top at points down the screen, since the tablet doesn't say.
 */
function useCovered(holder: RefObject<HTMLDivElement | null>) {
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

const PAGES: { key: PageKey; label: string }[] = [
  { key: 'flight', label: 'In flight' },
  { key: 'leg', label: 'Next leg' },
  { key: 'journey', label: 'Journey' },
  { key: 'logbook', label: 'Logbook' },
  { key: 'hangar', label: 'Hangar' },
  { key: 'rules', label: 'Flight rules' },
  { key: 'settings', label: 'Settings' }
]

function Tablet() {
  const holder = useRef<HTMLDivElement>(null)
  const covered = useCovered(holder)
  const [page, setPage] = useState<PageKey>('flight')
  const [menuOpen, setMenuOpen] = useState(true)
  const [viewedId, setViewedId] = useState<string | null>(null)
  const [weatherAsk, setWeatherAsk] = useState(0)
  const [settingsAsk, setSettingsAsk] = useState(0)

  const live = usePolled<LiveSim>(() => window.journeys.liveSim(), 2000, 'live')
  const journeys = usePolled<Journey[]>(() => window.journeys.listJourneys(), 10_000, 'journeys')
  const settings = usePolled<Settings>(() => window.journeys.getSettings(), 30_000, `settings-${settingsAsk}`)
  const sim = live.value ?? OFFLINE
  const flying = sim.connected && (sim.onGround === false || sim.flightId !== null)
  const here = usePolled<WeatherNear | null>(sim.connected ? () => window.journeys.weatherHere() : null, 120_000, `here-${sim.connected}-${weatherAsk}`)
  const cabin = usePolled<CabinReading | null>(flying ? () => window.journeys.cabinReading() : null, 20_000, 'cabin')
  const flights = usePolled<TabletFlight[]>(page === 'logbook' ? () => call('tabletFlights', []) as Promise<TabletFlight[]> : null, 60_000, 'flights')
  const airframes = usePolled<AirframeRecord[]>(page === 'hangar' ? () => window.journeys.listAirframes() : null, 60_000, 'airframes')

  const journey = journeys.value ? currentJourney(journeys.value) : null
  const nextLeg: Leg | null = journey ? (progressOf(journey).next ?? null) : null
  const viewed: Leg | null = (journey && viewedId ? journey.legs.find((leg) => leg.id === viewedId && leg.status === 'planned') : null) ?? nextLeg
  const other = Boolean(viewed && nextLeg && viewed.id !== nextLeg.id)
  const briefOf = (leg: Leg | null) => (journey && leg ? () => window.journeys.legBrief(journey.id, leg.id) : null)
  const nextBrief = usePolled<LegBrief>(briefOf(nextLeg), 60_000, `brief-${journey?.id}-${nextLeg?.id}`)
  const viewedBrief = usePolled<LegBrief>(other ? briefOf(viewed) : null, 300_000, `brief-${journey?.id}-${viewed?.id}`)
  const brief = other ? viewedBrief.value : nextBrief.value

  const change = (changes: Partial<Settings>) => void window.journeys.updateSettings(changes).then(() => setSettingsAsk((n) => n + 1))
  const status = DEMO ? 'Demo values' : live.failed ? 'Desktop app not answering' : sim.connected ? (sim.aircraftName ?? 'Connected') : 'Waiting for the sim'
  const title = page === 'leg' && other && viewed ? `${viewed.from.ident} to ${viewed.to.ident}` : (PAGES.find((item) => item.key === page)?.label ?? '')
  const waiting = <Scroll>{<Empty>{journeys.value ? 'No Journey is under way.' : 'Getting your Journey.'}</Empty>}</Scroll>
  const facts: [string, string][] = [
    ['Desktop app', live.failed ? 'Not answering' : live.value ? 'Answering' : 'Not asked yet'],
    ['Sim', sim.connected ? 'Connected' : 'Not connected'],
    ['Page', location.origin],
    ['Screen', `${holder.current?.clientWidth ?? 0} x ${holder.current?.clientHeight ?? 0}, covered ${covered.top} top, ${covered.bottom} bottom`],
    ['Font', holder.current ? getComputedStyle(holder.current).fontFamily : ''],
    ['Characters', 'dot [·] degree [°] arrow [→] dash [—]'],
    ['Browser', navigator.userAgent]
  ]

  return (
    <div className={menuOpen ? 'tablet' : 'tablet menu-shut'} ref={holder} style={{ paddingTop: covered.top, paddingBottom: covered.bottom }}>
      <header className="t-bar">
        <button type="button" className="t-bar-button" aria-label={menuOpen ? 'Hide the menu' : 'Show the menu'} aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
          <Icon name="menu" />
        </button>
        <h1>{title}</h1>
        <span className={`t-status${live.failed ? ' bad' : sim.connected ? ' good' : ''}`}>{status}</span>
      </header>
      <div className="t-frame">
        <nav className="t-menu" aria-label="Journeys">
          {PAGES.map((item) => (
            <button
              key={item.key}
              type="button"
              className={item.key === page ? 'on' : undefined}
              aria-current={item.key === page ? 'page' : undefined}
              aria-label={item.label}
              onClick={() => {
                if (item.key === 'leg') setViewedId(null)
                setPage(item.key)
              }}
            >
              <Icon name={item.key} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="t-body">
          {page === 'flight' ? (
            <FlightPage
              journey={journey}
              leg={nextLeg}
              live={sim}
              brief={nextBrief.value}
              descent={settings.value?.descent ?? null}
              onPause={(on) => settings.value && change({ descent: { ...settings.value.descent, pauseBeforeTod: on } })}
              here={here.value}
              onRefreshWeather={() => setWeatherAsk((n) => n + 1)}
              cabin={cabin.value}
            />
          ) : page === 'leg' ? (
            journey && viewed ? (
              <LegPage key={viewed.id} journey={journey} leg={viewed} live={sim} brief={brief} isNext={!other} />
            ) : (
              waiting
            )
          ) : page === 'journey' ? (
            journey ? (
              <JourneyPage
                journey={journey}
                onOpen={(legId) => {
                  setViewedId(legId === nextLeg?.id ? null : legId)
                  setPage('leg')
                }}
              />
            ) : (
              waiting
            )
          ) : page === 'logbook' ? (
            <LogbookPage flights={flights.value} />
          ) : page === 'hangar' ? (
            <HangarPage airframes={airframes.value} loadedKey={sim.aircraftKey} />
          ) : page === 'rules' ? (
            <RulesPage brief={nextBrief.value} />
          ) : (
            <SettingsPage settings={settings.value} onChange={change} facts={facts} />
          )}
        </div>
      </div>
    </div>
  )
}

/** A page that fails says so on the tablet, where there is no console to look at. */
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
