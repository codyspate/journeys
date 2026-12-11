import { Component, type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AirframeRecord, LiveSim, Settings } from '../shared/airframe'
import type { LegBrief } from '../shared/brief'
import type { CabinReading } from '../shared/carry'
import type { Journey, Leg } from '../shared/journey'
import type { JourneysApi } from '../shared/types'
import type { WeatherNear } from '../shared/weather'
import { routeProgress } from '../renderer/src/flightProgress'
import { currentJourney, progressOf } from '../renderer/src/homeState'
import type { BasemapView, Bounds, LegExtras, MapAirspace } from '../shared/tabletMap'
import type { MapAirport, MapSource } from './map'
import { AirportsPage, JourneyPage, LogbookPage, MapPage, MorePage, PlanPage, type TabletFlight } from './screens'
import { clock, Empty, Icon, type PageKey, Scroll } from './ui'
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
    // `?demo=0.9` puts the aircraft that share of the way from departure to arrival; plain `?demo` leaves it early on.
    const share = Number((/demo=([\d.]+)/.exec(location.search) ?? [])[1])
    const to = share ? next?.to : (next?.vorRoute?.[0] ?? next?.to)
    const part = share || 0.55
    return {
      connected: true,
      aircraftKey: 'demo',
      aircraftName: 'Comanche 250',
      lat: next && to ? next.from.lat + (to.lat - next.from.lat) * part : 35.4,
      lon: next && to ? next.from.lon + (to.lon - next.from.lon) * part : -87.1,
      onGround: false,
      nearAirport: null,
      headingTrue: 14,
      altFt: share > 0.9 ? 5200 : 13480,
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
      // In the sim the tablet's clock is drawn over the page but can't be found by asking what is at a point,
      // so the top always keeps a strip clear for it there.
      const clockStrip = location.protocol === 'coui:' ? Math.round(box.height * 0.055) : 0
      const next = { top: Math.max(clockStrip, edge(box.top + 2, 4)), bottom: edge(box.bottom - 2, -4) }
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
  { key: 'map', label: 'Map' },
  { key: 'plan', label: 'Flight plan' },
  { key: 'airports', label: 'Airports' },
  { key: 'journey', label: 'Journey' },
  { key: 'logbook', label: 'Logbook' },
  { key: 'more', label: 'More' }
]

const source: MapSource = {
  airportsIn: (bounds: Bounds, most: number) => call('tabletAirportsIn', [bounds, most]) as Promise<MapAirport[]>,
  basemapIn: (bounds, zoom) => call('tabletBasemapIn', [bounds, zoom]) as Promise<BasemapView | null>,
  airspaceIn: (bounds, zoom) => call('tabletAirspaceIn', [bounds, zoom]) as Promise<MapAirspace[]>,
  tile: (kind, zoom, x, y) => call('tabletTile', [kind, zoom, x, y]) as Promise<string | null>
}

function Tablet() {
  const holder = useRef<HTMLDivElement>(null)
  const covered = useCovered(holder)
  const [page, setPage] = useState<PageKey>('map')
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
  const airframes = usePolled<AirframeRecord[]>(page === 'more' ? () => window.journeys.listAirframes() : null, 60_000, 'airframes')

  const journey = journeys.value ? currentJourney(journeys.value) : null
  const nextLeg: Leg | null = journey ? (progressOf(journey).next ?? null) : null
  const viewed: Leg | null = (journey && viewedId ? journey.legs.find((leg) => leg.id === viewedId && leg.status === 'planned') : null) ?? nextLeg
  const other = Boolean(viewed && nextLeg && viewed.id !== nextLeg.id)
  const briefOf = (leg: Leg | null) => (journey && leg ? () => window.journeys.legBrief(journey.id, leg.id) : null)
  const nextBrief = usePolled<LegBrief>(briefOf(nextLeg), 60_000, `brief-${journey?.id}-${nextLeg?.id}`)
  const viewedBrief = usePolled<LegBrief>(other ? briefOf(viewed) : null, 300_000, `brief-${journey?.id}-${viewed?.id}`)
  const brief = other ? viewedBrief.value : nextBrief.value
  const extras = usePolled<LegExtras | null>(journey && nextLeg ? () => call('tabletLegExtras', [journey.id, nextLeg.id]) as Promise<LegExtras | null> : null, 600_000, `extras-${journey?.id}-${nextLeg?.id}`)

  const change = (changes: Partial<Settings>) => void window.journeys.updateSettings(changes).then(() => setSettingsAsk((n) => n + 1))
  const state = live.failed ? 'Desktop app not answering' : flying ? 'In flight' : sim.connected ? 'On the ground' : 'Waiting for the sim'
  const aircraftName = DEMO ? 'Demo values' : sim.connected ? (sim.aircraftName ?? '') : ''
  // The leg in the title: the one being looked at on the planning pages, the next one everywhere else.
  const titled = page === 'plan' || page === 'airports' ? viewed : nextLeg
  const toGo = titled && titled.id === nextLeg?.id && flying && sim.lat !== null && sim.lon !== null ? routeProgress(titled, { lat: sim.lat, lon: sim.lon }).toGoNm : null
  const gs = sim.gsKts ?? 0
  const under = titled
    ? toGo !== null
      ? `${Math.round(toGo)} nm to go${gs > 30 ? `, ${clock((toGo / gs) * 60)}` : ''}`
      : `${Math.round(titled.distanceNm)} nm, ${clock(titled.minutes)}`
    : journeys.value
      ? 'No Journey is under way'
      : ''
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
    <div className="tablet" ref={holder} style={{ paddingTop: covered.top, paddingBottom: covered.bottom }}>
      <header className="t-bar">
        <span className={`t-bar-side t-status${live.failed ? ' bad' : flying ? ' good' : ''}`}>{state}</span>
        <div className="t-bar-mid">
          {titled ? (
            <h1>
              {titled.from.ident}
              <svg className="t-arrow" viewBox="0 0 24 12" aria-label="to">
                <path d="M0 5h17V1l7 5-7 5V7H0z" />
              </svg>
              {titled.to.ident}
            </h1>
          ) : (
            <h1>Journeys</h1>
          )}
          <span>{under}</span>
        </div>
        <span className="t-bar-side right">{aircraftName}</span>
      </header>
      <div className="t-body">
        {page === 'map' ? (
          <MapPage
            leg={nextLeg}
            live={sim}
            brief={nextBrief.value}
            descent={settings.value?.descent ?? null}
            onPause={(on) => settings.value && change({ descent: { ...settings.value.descent, pauseBeforeTod: on } })}
            here={here.value}
            onRefreshWeather={() => setWeatherAsk((n) => n + 1)}
            cabin={cabin.value}
            source={source}
            weather={settings.value?.weather !== false}
            extras={extras.value}
          />
        ) : page === 'plan' ? (
          journey && viewed ? (
            <PlanPage journey={journey} leg={viewed} live={sim} brief={brief} isNext={!other} />
          ) : (
            waiting
          )
        ) : page === 'airports' ? (
          viewed ? (
            <AirportsPage key={viewed.id} leg={viewed} brief={brief} />
          ) : (
            waiting
          )
        ) : page === 'journey' ? (
          journey ? (
            <JourneyPage
              journey={journey}
              onOpen={(legId) => {
                setViewedId(legId === nextLeg?.id ? null : legId)
                setPage('plan')
              }}
            />
          ) : (
            waiting
          )
        ) : page === 'logbook' ? (
          <LogbookPage flights={flights.value} />
        ) : (
          <MorePage airframes={airframes.value} loadedKey={sim.aircraftKey} brief={nextBrief.value} settings={settings.value} onChange={change} facts={facts} />
        )}
      </div>
      <nav className="t-tabs" aria-label="Journeys">
        {PAGES.map((item) => (
          <button
            key={item.key}
            type="button"
            className={item.key === page ? 'on' : undefined}
            aria-current={item.key === page ? 'page' : undefined}
            onClick={() => {
              if (item.key === 'map') setViewedId(null)
              setPage(item.key)
            }}
          >
            <div className="t-tab-in">
              <Icon name={item.key} />
              <span>{item.label}</span>
            </div>
          </button>
        ))}
      </nav>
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
