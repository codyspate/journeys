import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from 'react'
import type { AirframeRecord, LiveSim, Settings } from '../shared/airframe'
import type { LegBrief } from '../shared/brief'
import type { CabinReading } from '../shared/carry'
import type { AircraftLoad, Journey, Leg } from '../shared/journey'
import type { WeatherNear } from '../shared/weather'
import { screensBehind } from '../core/version'
import { routeProgress } from '../renderer/src/flightProgress'
import { currentJourney, progressOf } from '../renderer/src/homeState'
import type { BasemapView, Bounds, DirectTo, LegExtras, MapAirspace } from '../shared/tabletMap'
import type { VatsimMapView } from '../shared/vatsim'
import { planOf } from '../core/legPlan'
import type { MapAirport, MapSource } from './map'
import { CarryHomeCard, CarryJourneyAccount, CarryScreen } from './carry'
import { FlightPlanScreen } from './flightplan'
import { AirportInfoScreen } from './airportinfo'
import { FlightsScreen } from './flights'
import { DirectToScreen, NearestScreen } from './nearest'
import { ScratchpadScreen } from './scratchpad'
import { HangarScreen } from './hangar'
import { ReachCard, ReadyCard, useReach } from './home'
import { LogbookScreen } from './logbook'
import { MapScreen } from './mappage'
import { Notices, SettingsScreen } from './settings'
import { PlanningPage } from './planning'
import { LogbookPage, MorePage, RulesPage, type TabletFlight } from './screens'
import { clock, Empty, Icon, type PageKey, Scroll } from './ui'
import './tablet.css'

const OFFLINE = {
  connected: false,
  lat: null,
  lon: null,
  onGround: null,
  flightId: null,
  nearAirport: null,
  altFt: null,
  gsKts: null,
  headingTrue: null,
  paused: false,
  aircraftKey: null,
  aircraftName: null
} as LiveSim

/** Something fetched now and again, keeping the last answer while the next is on its way. */
/** `again` asks afresh when it changes, keeping what is shown until the answer arrives. */
function usePolled<T>(load: (() => Promise<T>) | null, everyMs: number, key: string, again = 0): { value: T | null; failed: boolean } {
  const [state, setState] = useState<{
    key: string
    value: T | null
    failed: boolean
  }>({ key, value: null, failed: false })
  const latest = useRef(load)
  latest.current = load
  const on = load !== null
  useEffect(() => {
    if (!on) return
    let current = true
    const run = () =>
      latest.current?.().then(
        (value) => current && setState({ key, value, failed: false }),
        () =>
          current &&
          setState((before) => ({
            key,
            value: before.key === key ? before.value : null,
            failed: true
          }))
      )
    void run()
    const timer = setInterval(run, everyMs)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [key, everyMs, on, again])
  return state.key === key ? state : { value: null, failed: false }
}

/** The version these screens were built at. In the sim that is the version it loaded as it started. */
const SCREENS_VERSION = typeof __JOURNEYS_VERSION__ === 'string' ? __JOURNEYS_VERSION__ : ''
const REMOTE = (window as unknown as { journeysRemote?: boolean }).journeysRemote === true

/**
 * How much of the top and bottom of the app's own area the tablet covers with its clock and its dock. Found by
 * asking what is on top at points down the screen, since the tablet doesn't say.
 */
function useCovered(holder: RefObject<HTMLDivElement | null>) {
  const [covered, setCovered] = useState({ top: 0, bottom: 0 })
  useEffect(() => {
    const measure = () => {
      const element = holder.current
      // Opened from another device there is no tablet around the page, and phone browsers answer for points under
      // their own toolbars in ways that read as covered.
      if ((window as unknown as { journeysRemote?: boolean }).journeysRemote === true) return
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
      const next = {
        top: Math.max(clockStrip, edge(box.top + 2, 4)),
        bottom: edge(box.bottom - 2, -4)
      }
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
  { key: 'journey', label: 'Flights' },
  { key: 'logbook', label: 'Logbook' },
  { key: 'more', label: 'More' }
]

/**
 * The More tab in the desktop window: a menu of the pages that have no tab of their own. In portrait the menu, then
 * the picked page with a way back; in a wide window the menu stays down the left.
 */
function DeskMore({
  wide,
  parts,
  picked,
  setPicked
}: {
  wide: boolean
  parts: { key: string; label: string; body: ReactNode }[]
  picked: string | null
  setPicked: (key: string | null) => void
}) {
  const part = parts.find((candidate) => candidate.key === picked) ?? (wide ? parts[0] : null)
  const menu = (
    <nav className={wide ? 'mm-menu side' : 'mm-menu'} aria-label="More">
      {parts.map((item) => (
        <button key={item.key} type="button" className={item.key === part?.key ? 'on' : undefined} onClick={() => setPicked(item.key)}>
          {item.label}
        </button>
      ))}
    </nav>
  )
  if (wide) {
    return (
      <div className="mm wide">
        {menu}
        <div className="mm-body">{part?.body}</div>
      </div>
    )
  }
  if (!part) return <div className="mm">{menu}</div>
  return (
    <div className="mm">
      <div className="mm-back">
        <button type="button" onClick={() => setPicked(null)}>
          More
        </button>
        <strong>{part.label}</strong>
      </div>
      <div className="mm-body">{part.body}</div>
    </div>
  )
}

/** Asks the desktop app for what the screens show: over localhost from the tablet, directly in the window. */
export type EfbCall = (method: string, args: unknown[]) => Promise<unknown>

/**
 * The whole app. On the tablet it fills the sim's screen; in the desktop window it is `wide`, with the map, side view
 * and flight details side by side.
 */
export function EfbApp({
  call,
  wide = false,
  desk = false,
  demo = false
}: {
  call: EfbCall
  /** At least about 1100px across: panes sit side by side. Otherwise everything is one column, portrait. */
  wide?: boolean
  /**
   * In the desktop window, where Journeys can be planned and everything changed. The sim's tablet changes only a
   * flight's route, cruise altitude and plan, the scratchpad and two settings.
   */
  desk?: boolean
  demo?: boolean
}) {
  const source = useMemo<MapSource>(
    () => ({
      airportsIn: (bounds: Bounds, most: number) => call('tabletAirportsIn', [bounds, most]) as Promise<MapAirport[]>,
      basemapIn: (bounds, zoom) => call('tabletBasemapIn', [bounds, zoom]) as Promise<BasemapView | null>,
      airspaceIn: (bounds, zoom) => call('tabletAirspaceIn', [bounds, zoom]) as Promise<MapAirspace[]>,
      tile: (kind, zoom, x, y) => call('tabletTile', [kind, zoom, x, y]) as Promise<string | null>,
      vatsimIn: (bounds, zoom) => call('tabletVatsimIn', [bounds, zoom]) as Promise<VatsimMapView>
    }),
    [call]
  )
  const holder = useRef<HTMLDivElement>(null)
  const covered = useCovered(holder)
  const [page, setPage] = useState<PageKey>('map')
  const [viewedId, setViewedId] = useState<string | null>(null)
  const [weatherAsk, setWeatherAsk] = useState(0)
  const [settingsAsk, setSettingsAsk] = useState(0)
  // Which page of the More tab is open in the desktop window.
  const [morePart, setMorePart] = useState<string | null>(null)

  const live = usePolled<LiveSim>(() => window.journeys.liveSim(), 2000, 'live')
  // The desktop app can update while these screens stay as the sim loaded them.
  const appVersion = usePolled<string>(() => call('tabletVersion', []) as Promise<string>, 60_000, 'version')
  const [versionSeen, setVersionSeen] = useState<string | null>(null)
  const behind = screensBehind(SCREENS_VERSION, appVersion.value)
  const [journeysAsk, setJourneysAsk] = useState(0)
  const [briefAsk, setBriefAsk] = useState(0)
  // In the desktop window: the Journey builder is open in place of the Flights page.
  const [managing, setManaging] = useState(false)
  // A place the player is flying straight to, apart from the route, and the airport the Airports page is asked to show.
  const [direct, setDirect] = useState<DirectTo | null>(null)
  const [airportIdent, setAirportIdent] = useState<string | null>(null)
  // Direct To or Nearest, opened from the top bar over whichever page is showing.
  const [tool, setTool] = useState<'direct' | 'nearest' | null>(null)
  const journeys = usePolled<Journey[]>(() => window.journeys.listJourneys(), 10_000, 'journeys', journeysAsk)
  const settings = usePolled<Settings>(() => window.journeys.getSettings(), 30_000, `settings-${settingsAsk}`)
  const sim = live.value ?? OFFLINE
  const flying = sim.connected && (sim.onGround === false || sim.flightId !== null)
  const here = usePolled<WeatherNear | null>(sim.connected ? () => window.journeys.weatherHere() : null, 120_000, `here-${sim.connected}-${weatherAsk}`)
  const cabin = usePolled<CabinReading | null>(flying ? () => window.journeys.cabinReading() : null, 20_000, 'cabin')
  const flights = usePolled<TabletFlight[]>(page === 'logbook' && !desk ? () => call('tabletFlights', []) as Promise<TabletFlight[]> : null, 60_000, 'flights')
  const airframes = usePolled<AirframeRecord[]>(page === 'more' && !desk ? () => window.journeys.listAirframes() : null, 60_000, 'airframes')

  const journey = journeys.value ? currentJourney(journeys.value) : null
  const nextLeg: Leg | null = journey ? (progressOf(journey).next ?? null) : null
  const viewed: Leg | null = (journey && viewedId ? journey.legs.find((leg) => leg.id === viewedId) : null) ?? nextLeg
  const other = Boolean(viewed && nextLeg && viewed.id !== nextLeg.id)
  const briefOf = (leg: Leg | null) => (journey && leg ? () => window.journeys.legBrief(journey.id, leg.id) : null)
  const nextBrief = usePolled<LegBrief>(briefOf(nextLeg), 60_000, `brief-${journey?.id}-${nextLeg?.id}`, briefAsk)
  const viewedBrief = usePolled<LegBrief>(other ? briefOf(viewed) : null, 300_000, `brief-${journey?.id}-${viewed?.id}`, briefAsk)
  const brief = other ? viewedBrief.value : nextBrief.value
  const extras = usePolled<LegExtras | null>(
    journey && nextLeg ? () => call('tabletLegExtras', [journey.id, nextLeg.id]) as Promise<LegExtras | null> : null,
    600_000,
    `extras-${journey?.id}-${nextLeg?.id}`
  )

  const reach = useReach(desk)
  const carrying = desk && settings.value?.carry === true
  const change = (changes: Partial<Settings>) => void window.journeys.updateSettings(changes).then(() => setSettingsAsk((n) => n + 1))
  const state = live.failed ? 'Desktop app not answering' : flying ? 'In flight' : sim.connected ? 'On the ground' : 'Waiting for the sim'
  const aircraftName = demo ? 'Demo values' : sim.connected ? (sim.aircraftName ?? '') : ''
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
    ['Version', behind ? `${SCREENS_VERSION}, desktop app at ${appVersion.value}` : SCREENS_VERSION || 'Not known'],
    ['Desktop app', live.failed ? 'Not answering' : live.value ? 'Answering' : 'Not asked yet'],
    ['Sim', sim.connected ? 'Connected' : 'Not connected'],
    ['Page', location.origin],
    [
      'Screen',
      `${holder.current?.clientWidth ?? 0} x ${holder.current?.clientHeight ?? 0}, covered ${covered.top} top, ${covered.bottom} bottom, window ${window.innerWidth} x ${window.innerHeight}`
    ],
    ['Font', holder.current ? getComputedStyle(holder.current).fontFamily : ''],
    ['Characters', 'dot [·] degree [°] arrow [→] dash [—]'],
    ['Browser', navigator.userAgent]
  ]

  const openAirport = (ident: string) => {
    setTool(null)
    setAirportIdent(ident)
    setPage('airports')
  }
  const toMap = () => {
    setTool(null)
    setViewedId(null)
    setPage('map')
  }
  const scratchpad = {
    key: 'scratchpad',
    label: 'Scratchpad',
    body: <ScratchpadScreen wide={wide} call={call} legLabel={nextLeg ? `${nextLeg.from.ident} to ${nextLeg.to.ident}` : null} />
  }
  return (
    <div className={wide ? 'tablet wide' : 'tablet'} ref={holder} style={{ paddingTop: covered.top, paddingBottom: covered.bottom }}>
      <header className="t-bar">
        <span className="t-bar-side">
          <svg className="t-mark" viewBox="0 0 96 96" role="img" aria-label="Journeys EFB">
            <path d="M18 66C34 30 58 70 78 30" />
            <circle cx="18" cy="66" r="8" className="t-mark-from" />
            <circle cx="78" cy="30" r="8" className="t-mark-to" />
          </svg>
          <span className={`t-status${live.failed ? ' bad' : flying ? ' good' : ''}`}>{state}</span>
          <span className="t-sim-only">For flight simulation only</span>
        </span>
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
            <h1>Journeys EFB</h1>
          )}
          <span>{under}</span>
        </div>
        <span className="t-bar-side right">
          <span className="t-tools">
            <button
              type="button"
              className={tool === 'direct' || (direct && !tool) ? 't-tool on' : 't-tool'}
              aria-label="Direct To"
              onClick={() => setTool(tool === 'direct' ? null : 'direct')}
            >
              <svg viewBox="0 0 30 16" aria-hidden="true">
                <path d="M2 8h16M13 3.5l5 4.5-5 4.5" />
                <circle cx="24.5" cy="8" r="3.5" />
              </svg>
            </button>
            <button type="button" className={tool === 'nearest' ? 't-tool on' : 't-tool'} onClick={() => setTool(tool === 'nearest' ? null : 'nearest')}>
              Nearest
            </button>
          </span>
          <span className="t-bar-craft">{aircraftName}</span>
        </span>
      </header>
      {behind && versionSeen !== appVersion.value && (
        <div className="t-behind" role="status">
          <span>
            Journeys EFB on your computer updated to version {appVersion.value}.{' '}
            {REMOTE ? 'Reload this page to get the new screens.' : `This tablet still shows version ${SCREENS_VERSION} and picks up the new one when you restart the sim.`}
          </span>
          {REMOTE && (
            <button type="button" onClick={() => location.reload()}>
              Reload
            </button>
          )}
          <button type="button" onClick={() => setVersionSeen(appVersion.value)}>
            Dismiss
          </button>
        </div>
      )}
      {desk && <Notices />}
      <div className="t-body">
        {tool === 'nearest' ? (
          <NearestScreen call={call} live={sim} leg={nextLeg} onDirect={setDirect} onAirportInfo={openAirport} onClose={toMap} />
        ) : tool === 'direct' ? (
          <DirectToScreen call={call} live={sim} leg={nextLeg} direct={direct} onDirect={setDirect} onClose={toMap} />
        ) : page === 'map' ? (
          <MapScreen
            direct={direct}
            onDirect={setDirect}
            onAirportInfo={openAirport}
            onCruise={
              journey && nextLeg
                ? (cruiseFt) =>
                    call('tabletSetCruise', [journey.id, nextLeg.from.ident, nextLeg.to.ident, cruiseFt]).then(() => {
                      setJourneysAsk((n) => n + 1)
                      setBriefAsk((n) => n + 1)
                    })
                : undefined
            }
            onOpenPlan={() => {
              setViewedId(null)
              setPage('plan')
            }}
            leg={nextLeg}
            live={sim}
            brief={nextBrief.value}
            descent={settings.value?.descent ?? null}
            onPause={(on) =>
              settings.value &&
              change({
                descent: { ...settings.value.descent, pauseBeforeTod: on }
              })
            }
            here={here.value}
            onRefreshWeather={() => setWeatherAsk((n) => n + 1)}
            cabin={cabin.value}
            source={source}
            weather={settings.value?.weather !== false}
            vatsim={settings.value?.vatsim === true}
            extras={extras.value}
            wide={wide}
            above={
              desk && (nextLeg || carrying) ? (
                <>
                  {nextLeg && <ReadyCard leg={nextLeg} live={sim} />}
                  {carrying && (
                    <CarryHomeCard
                      onOpen={() => {
                        setMorePart('carry')
                        setPage('more')
                      }}
                    />
                  )}
                  {reach && journey && reach.journeyId === journey.id && flying && (
                    <ReachCard reach={reach} onAccept={(ident) => void window.journeys.editRoute(journey.id, { kind: 'add', ident }).then(() => setJourneysAsk((n) => n + 1))} />
                  )}
                </>
              ) : null
            }
          />
        ) : page === 'plan' ? (
          journey && viewed ? (
            <FlightPlanScreen
              wide={wide}
              journey={journey}
              leg={viewed}
              live={sim}
              brief={brief}
              isNext={!other}
              onRouted={() => {
                setJourneysAsk((n) => n + 1)
                setBriefAsk((n) => n + 1)
              }}
              onCruise={(cruiseFt) =>
                call('tabletSetCruise', [journey.id, viewed.from.ident, viewed.to.ident, cruiseFt]).then(() => {
                  setJourneysAsk((n) => n + 1)
                  setBriefAsk((n) => n + 1)
                })
              }
              onPlan={(changes) =>
                call('tabletSetPlan', [journey.id, viewed.from.ident, viewed.to.ident, changes]).then(() => {
                  setJourneysAsk((n) => n + 1)
                  setBriefAsk((n) => n + 1)
                })
              }
              onEdit={(edit) =>
                call('tabletEditRoute', [journey.id, edit]).then(() => {
                  setJourneysAsk((n) => n + 1)
                  setBriefAsk((n) => n + 1)
                })
              }
              call={call}
              onReadAircraft={() => call('tabletAircraftLoad', []) as Promise<AircraftLoad | null>}
            />
          ) : (
            waiting
          )
        ) : page === 'airports' ? (
          <AirportInfoScreen
            wide={wide}
            call={call}
            vatsim={settings.value?.vatsim === true}
            leg={viewed}
            brief={brief}
            live={sim}
            ident={airportIdent}
            onIdent={setAirportIdent}
            onDirect={(to) => {
              setDirect(to)
              setPage('map')
            }}
            alternate={journey && viewed ? (planOf(journey, viewed)?.alternate ?? null) : null}
          />
        ) : page === 'journey' && desk && (managing || !journey) ? (
          <PlanningPage
            wide={wide}
            live={sim}
            source={source}
            weather={settings.value?.weather !== false}
            account={carrying ? (opened) => <CarryJourneyAccount journey={opened} /> : undefined}
            onChanged={() => setJourneysAsk((n) => n + 1)}
            onBrief={(_journeyId, legId) => {
              setViewedId(legId)
              setPage('plan')
            }}
          />
        ) : page === 'journey' ? (
          journey ? (
            <FlightsScreen
              wide={wide}
              journey={journey}
              live={sim}
              brief={nextBrief.value}
              onOpenPlan={(legId) => {
                setViewedId(legId === nextLeg?.id ? null : legId)
                setPage('plan')
              }}
              onStart={() => {
                setViewedId(null)
                setPage('map')
              }}
              onManage={desk ? () => setManaging(true) : undefined}
            />
          ) : (
            waiting
          )
        ) : page === 'logbook' ? (
          desk ? (
            <LogbookScreen wide={wide} source={source} live={sim} weather={settings.value?.weather !== false} />
          ) : (
            <LogbookPage flights={flights.value} />
          )
        ) : desk ? (
          <DeskMore
            wide={wide}
            picked={morePart}
            setPicked={setMorePart}
            parts={[
              scratchpad,
              ...(carrying
                ? [{ key: 'carry', label: 'Passengers and cargo', body: <CarryScreen wide={wide} source={source} live={sim} weather={settings.value?.weather !== false} /> }]
                : []),
              { key: 'hangar', label: 'Hangar', body: <HangarScreen wide={wide} source={source} live={sim} weather={settings.value?.weather !== false} /> },
              { key: 'rules', label: 'Flight rules', body: <RulesPage brief={nextBrief.value} /> },
              { key: 'settings', label: 'Settings', body: <SettingsScreen wide={wide} onCarryChange={() => setSettingsAsk((n) => n + 1)} /> }
            ]}
          />
        ) : (
          <DeskMore
            wide={wide}
            picked={morePart}
            setPicked={setMorePart}
            parts={[
              scratchpad,
              {
                key: 'more',
                label: 'Aircraft, rules and settings',
                body: <MorePage airframes={airframes.value} loadedKey={sim.aircraftKey} brief={nextBrief.value} settings={settings.value} onChange={change} facts={facts} />
              }
            ]}
          />
        )}
      </div>
      <nav className="t-tabs" aria-label="Journeys">
        {PAGES.map((item) => (
          <button
            key={item.key}
            type="button"
            className={item.key === page && !tool ? 'on' : undefined}
            aria-current={item.key === page && !tool ? 'page' : undefined}
            onClick={() => {
              if (item.key === 'map') setViewedId(null)
              // Pressing Flights again leaves the Journey builder.
              if (item.key === 'journey') setManaging(false)
              setTool(null)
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
