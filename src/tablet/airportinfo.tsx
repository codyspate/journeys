import { type ReactNode, useEffect, useRef, useState } from 'react'
import { bearingTrue, patternAltitudeFt } from '../core/airportInfo'
import { distanceNm } from '../core/recorder'
import { ceilingFt, flightCategory, tafLines } from '../core/weather'
import type { LiveSim } from '../shared/airframe'
import type { AirportInfo, InfoRunway, RouteWeather, RouteWxRow, RunwayEnd, TafNear, TafPeriod, WeatherState } from '../shared/airportInfo'
import type { Arrival, LegBrief } from '../shared/brief'
import type { Airport, Leg } from '../shared/journey'
import type { AirportFrequency } from '../shared/navdata'
import type { DirectTo } from '../shared/tabletMap'
import type { VatsimAtAirport } from '../shared/vatsim'
import type { AirportWeather, WeatherNear } from '../shared/weather'
import { skyText, windText } from '../renderer/src/Weather'
import { Card, clock, deg, Empty, num, Picker, Row, Scroll, Stat, Stats } from './ui'
import './airportinfo.css'

/**
 * The Airport Info page: a bar to choose the airport (the leg's ends, the alternate, or a search), then tabs
 * for Info, Runways, Frequencies, Weather and the weather along the route. Everything comes from calls to the desktop
 * app, which keeps its answers for a few minutes; the frequencies are read from the sim and kept while the app runs.
 */

type Tab = 'info' | 'runways' | 'freq' | 'weather' | 'route'
type Call = (method: string, args: unknown[]) => Promise<unknown>

/** What the page shows for an airport, from the desktop app or, failing that, from the leg's briefing. */
interface View {
  ident: string
  name: string
  city: string | null
  country: string | null
  codes: string[]
  size: string | null
  scheduled: boolean | null
  lat: number | null
  lon: number | null
  elevationFt: number
  patternAltitudeFt: number
  longest: { lengthFt: number; hardSurface: boolean } | null
  runways: InfoRunway[]
  favored: string | null
  windFrom: 'report' | 'sim' | null
  weather: WeatherNear | null
  taf: TafNear | null
  weatherState: WeatherState
}

const pad = (value: number) => String(value).padStart(2, '0')
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/** A time as pilots write it: the day of the month and the hour and minute, UTC. */
const zulu = (ms: number) => {
  const at = new Date(ms)
  return `${pad(at.getUTCDate())} ${pad(at.getUTCHours())}${pad(at.getUTCMinutes())}Z`
}
const zuluDay = (ms: number) => `${DAYS[new Date(ms).getUTCDay()]} ${zulu(ms)}`
const age = (ms: number, now: number) => {
  const minutes = Math.max(0, Math.round((now - ms) / 60_000))
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${pad(minutes % 60)}`
}
const shortAge = (ms: number, now: number) => {
  const minutes = Math.max(0, Math.round((now - ms) / 60_000))
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${pad(minutes % 60)}`
}
const coordinate = (value: number, positive: string, negative: string, width: number) => {
  const whole = Math.floor(Math.abs(value))
  const minutes = (Math.abs(value) - whole) * 60
  return `${value >= 0 ? positive : negative} ${String(whole).padStart(width, '0')}° ${minutes.toFixed(2).padStart(5, '0')}'`
}
const position = (lat: number, lon: number) => `${coordinate(lat, 'N', 'S', 2)}  ${coordinate(lon, 'E', 'W', 3)}`
/** Wind as a METAR writes it, for a narrow column: 28012G20. */
const shortWind = (wind: AirportWeather['wind']) => {
  if (!wind) return '--'
  if (wind.kts < 1) return 'Calm'
  return `${wind.fromTrue === null ? 'VRB' : String(Math.round(wind.fromTrue) % 360 || 360).padStart(3, '0')}${pad(Math.round(wind.kts))}${wind.gustKts ? `G${Math.round(wind.gustKts)}` : ''}`
}
const categoryOf = (weather: AirportWeather) => weather.category ?? flightCategory(weather.visibilitySm, weather.clouds)
const SIZES: Record<string, string> = { small: 'Small airport', medium: 'Medium airport', large: 'Large airport' }

function viewOf(info: AirportInfo): View {
  const { airport } = info
  const longest = (airport.runways ?? [])[0] ?? (airport.runwayFt > 0 ? { lengthFt: airport.runwayFt, hardSurface: airport.hardSurface } : null)
  return {
    ident: airport.ident,
    name: airport.name,
    city: airport.city || null,
    country: airport.country || null,
    codes: airport.codes ?? [],
    size: SIZES[airport.size] ?? null,
    scheduled: airport.scheduled,
    lat: airport.lat,
    lon: airport.lon,
    elevationFt: airport.elevationFt,
    patternAltitudeFt: info.patternAltitudeFt,
    longest: longest ? { lengthFt: longest.lengthFt, hardSurface: longest.hardSurface } : null,
    runways: info.runways,
    favored: info.favored,
    windFrom: info.windFrom,
    weather: info.weather,
    taf: info.taf,
    weatherState: info.weatherState
  }
}

/** The same page from the leg's briefing, for when the desktop app didn't answer: what the old page showed. */
function viewFromBrief(card: Arrival, at: { lat: number; lon: number } | null): View {
  const end = (ident: string, runway: Arrival['runways'][number]): RunwayEnd => ({
    ident,
    headingTrue: null,
    headwindKts: runway.windEnd === ident ? runway.headwindKts : null,
    crosswindKts: runway.windEnd === ident ? runway.crosswindKts : null,
    crossFrom: null
  })
  const longest = card.runways.reduce<Arrival['runways'][number] | null>((best, runway) => (!best || runway.lengthFt > best.lengthFt ? runway : best), null)
  return {
    ident: card.ident,
    name: card.name,
    city: null,
    country: null,
    codes: [],
    size: null,
    scheduled: null,
    lat: at?.lat ?? null,
    lon: at?.lon ?? null,
    elevationFt: card.elevationFt,
    patternAltitudeFt: card.patternAltitudeFt || patternAltitudeFt(card.elevationFt),
    longest: longest ? { lengthFt: longest.lengthFt, hardSurface: longest.hardSurface } : null,
    runways: card.runways.map((runway) => ({
      ends: [end(runway.ends[0], runway), end(runway.ends[1], runway)],
      lengthFt: runway.lengthFt,
      hardSurface: runway.hardSurface,
      windEnd: runway.windEnd
    })),
    favored: card.likely,
    windFrom: null,
    weather: card.weather,
    taf: null,
    weatherState: card.weather ? 'ok' : 'failed'
  }
}

/** VFR, MVFR, IFR or LIFR as a colored tag. */
function Category({ value }: { value: string | null }) {
  if (!value) return <span className="ai-cat none">--</span>
  return <span className={`ai-cat ${value.toLowerCase()}`}>{value}</span>
}

const WEATHER_LINES: Record<Exclude<WeatherState, 'ok'>, string> = {
  failed: "Weather couldn't be fetched. Journeys will try again shortly.",
  off: 'Real-world weather is turned off in Settings.'
}

/** One plain line when the weather didn't come, or is turned off. */
function WeatherLine({ state }: { state: WeatherState }) {
  return state === 'ok' ? null : <p className="ai-line">{WEATHER_LINES[state]}</p>
}

/** The Info tab: what and where the airport is, and how far it is from the aircraft. */
function InfoPart({ view, live, onDirect }: { view: View; live: LiveSim; onDirect?: (to: DirectTo) => void }) {
  const here = live.connected && live.lat !== null && live.lon !== null ? { lat: live.lat, lon: live.lon } : null
  const there = view.lat !== null && view.lon !== null ? { lat: view.lat, lon: view.lon } : null
  const away = here && there ? distanceNm(here.lat, here.lon, there.lat, there.lon) : null
  const gs = live.gsKts ?? 0
  return (
    <>
      <Card title="Info">
        <Stats>
          <Stat label="Elevation" value={num(view.elevationFt)} unit="ft" />
          <Stat label="Pattern ALT" value={num(view.patternAltitudeFt)} unit="ft" />
          {view.longest && <Stat label="Longest runway" value={num(view.longest.lengthFt)} unit="ft" />}
          {view.favored && <Stat label="Likely runway" value={view.favored} />}
        </Stats>
        <div className="ai-rows">
          <Row label="Name" value={view.name} strong />
          <Row label="Ident" value={view.codes.length > 0 ? `${view.ident} (also ${view.codes.join(', ')})` : view.ident} strong />
          {(view.city || view.country) && <Row label="City" value={[view.city, view.country].filter(Boolean).join(', ')} />}
          {there && <Row label="Position" value={position(there.lat, there.lon)} />}
          {view.longest && <Row label="Longest runway" value={`${num(view.longest.lengthFt)} ft, ${view.longest.hardSurface ? 'paved' : 'unpaved'}`} />}
          {view.size && <Row label="Type" value={view.scheduled ? `${view.size}, airline service` : view.size} />}
        </div>
      </Card>
      {(away !== null || (onDirect && there)) && (
        <Card title="From the aircraft">
          {away !== null && here && there && (
            <Stats>
              <Stat label="DIST" value={away < 10 ? away.toFixed(1) : num(away)} unit="nm" />
              <Stat label="BRG" value={deg(bearingTrue(here, there))} unit="true" />
              {gs > 30 && <Stat label="ETE" value={clock((away / gs) * 60)} />}
            </Stats>
          )}
          {onDirect && there && (
            <button type="button" className="ai-direct" onClick={() => onDirect({ ident: view.ident, name: view.name, lat: there.lat, lon: there.lon })}>
              <div className="ai-direct-in">
                <svg viewBox="0 0 28 16" aria-hidden="true">
                  <path d="M1 2h5a6 6 0 0 1 0 12H1zM0 8h20M16 3l6 5-6 5" />
                </svg>
                <span>Direct To {view.ident}</span>
              </div>
            </button>
          )}
        </Card>
      )}
    </>
  )
}

/** One end of a runway: its heading and what the wind does there. */
function EndRow({ end, favored }: { end: RunwayEnd; favored: boolean }) {
  const head = end.headwindKts
  return (
    <div className={favored ? 'ai-end on' : 'ai-end'}>
      <strong className="ai-end-ident">{end.ident}</strong>
      <span className="ai-end-hdg">{end.headingTrue === null ? '' : `${deg(end.headingTrue)} true`}</span>
      <span className="ai-end-wind">
        {head === null
          ? ''
          : `${Math.round(Math.abs(head))} kt ${head >= 0 ? 'head' : 'tail'}, ${Math.round(end.crosswindKts ?? 0)} kt cross${end.crossFrom ? ` from ${end.crossFrom}` : ''}`}
      </span>
      {favored && <span className="ai-tag">Likely</span>}
    </div>
  )
}

/** The Runways tab: every runway, longest first, with the wind on each end. */
function RunwaysPart({ view }: { view: View }) {
  const wind = view.weather?.weather.wind
  const source =
    view.windFrom === 'report' && view.weather
      ? `Wind ${windText(view.weather.weather).toLowerCase()}, ${view.weather.weather.ident} report`
      : view.windFrom === 'sim'
        ? 'Wind from the sim, at the aircraft'
        : wind && wind.fromTrue === null && wind.kts >= 1
          ? 'Wind variable: no end favored'
          : null
  return (
    <Card title="Runways" aside={source}>
      {view.runways.length === 0 ? (
        <Empty>No runways on record.</Empty>
      ) : (
        <div className="ai-runways">
          {view.runways.map((runway) => {
            const shown = runway.ends.some((end) => end.headwindKts !== null || end.headingTrue !== null)
            return (
              <div key={runway.ends.map((end) => end.ident).join('/')} className="ai-runway">
                <div className="ai-runway-top">
                  <strong>{runway.ends.map((end) => end.ident).join(' / ')}</strong>
                  <span>
                    {num(runway.lengthFt)} ft, {runway.hardSurface ? 'paved' : 'unpaved'}
                  </span>
                </div>
                {shown && runway.ends.map((end) => <EndRow key={end.ident} end={end} favored={view.favored !== null && end.ident === view.favored} />)}
              </div>
            )
          })}
        </div>
      )}
    </Card>
  )
}

/** The order frequencies are listed in: weather first, then as they are used from the ramp out. */
const FREQUENCY_ORDER = [/atis|awos|asos/i, /clearance/i, /ground/i, /tower/i, /ctaf|unicom|multicom/i, /approach/i, /departure/i, /center/i, /fss|flight service/i]
const frequencyRank = (use: string) => {
  const at = FREQUENCY_ORDER.findIndex((group) => group.test(use))
  return at < 0 ? FREQUENCY_ORDER.length : at
}
/** What the sim answered with, kept to the entries that are frequencies, in the order they are listed. */
const frequenciesOf = (answer: unknown): AirportFrequency[] | null => {
  if (!Array.isArray(answer)) return null
  return answer
    .filter((item): item is AirportFrequency => Boolean(item) && typeof item === 'object' && typeof item.mhz === 'number' && isFinite(item.mhz))
    .map((item, at) => ({ item: { use: typeof item.use === 'string' ? item.use : '', name: typeof item.name === 'string' ? item.name : '', mhz: item.mhz }, at }))
    .sort((a, b) => frequencyRank(a.item.use) - frequencyRank(b.item.use) || a.at - b.at)
    .map(({ item }) => item)
}
/** The frequencies read so far, by airport, for as long as the app runs. Only real answers are kept. */
const frequenciesRead = new Map<string, AirportFrequency[]>()

/** How often the list of who is online is asked for again while it is on screen. */
const VATSIM_FRESH_MS = 60_000

/** Who to call on VATSIM at this airport right now: the positions at it, then the approach and center over it. */
function VatsimPart({ ident, call }: { ident: string; call: { current: Call } }) {
  const [loaded, setLoaded] = useState<{ ident: string; value: VatsimAtAirport | null } | null>(null)
  useEffect(() => {
    let current = true
    const ask = () =>
      call.current('tabletVatsimAt', [ident]).then(
        (answer) =>
          current && setLoaded({ ident, value: answer && typeof answer === 'object' && Array.isArray((answer as VatsimAtAirport).stations) ? (answer as VatsimAtAirport) : null }),
        () => current && setLoaded({ ident, value: null })
      )
    void ask()
    const timer = setInterval(ask, VATSIM_FRESH_MS)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [ident, call])
  const now = loaded && loaded.ident === ident ? loaded : null
  const value = now ? now.value : null
  if (value && value.state === 'off') return null
  return (
    <Card title="Online on VATSIM" aside={value && value.at && value.stations.length > 0 ? `As of ${new Date(value.at).toISOString().slice(11, 16)}Z` : null}>
      {!now ? (
        <Empty>Looking up who is online for {ident}.</Empty>
      ) : !value || value.state === 'failed' ? (
        <Empty>Journeys couldn't reach VATSIM just now. It tries again every minute.</Empty>
      ) : value.stations.length === 0 ? (
        <Empty>
          No one is controlling {ident} on VATSIM right now.
          {value.state === 'partial' ? ' Journeys is still fetching the outlines of approach and center airspace, so only positions at the airport are known.' : ''}
        </Empty>
      ) : (
        <div className="ai-freqs">
          {value.stations.map((station) => (
            <div key={station.callsign} className="ai-freq">
              <strong className="ai-freq-use">{station.name}</strong>
              <span className="ai-freq-name">
                {station.callsign}
                {station.code ? `, information ${station.code}` : ''}
              </span>
              <strong className="ai-freq-mhz">{station.mhz.toFixed(3)}</strong>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}

/** The Frequencies tab: every frequency the sim lists for the airport, weather first, then from the ramp out. */
function FrequenciesPart({ ident, loaded }: { ident: string; loaded: { list: AirportFrequency[] | null; state: 'ready' | 'failed' } | null }) {
  const list = loaded ? loaded.list : null
  return (
    <Card title="Frequencies" aside={list && list.length > 0 ? 'From the sim' : null}>
      {!loaded ? (
        <Empty>Reading the frequencies for {ident}.</Empty>
      ) : loaded.state === 'failed' ? (
        <Empty>Journeys couldn't get the frequencies from the desktop app.</Empty>
      ) : !list ? (
        <Empty>Frequencies come from the sim. Start the sim to read them.</Empty>
      ) : list.length === 0 ? (
        <Empty>The sim lists no frequencies for this airport.</Empty>
      ) : (
        <div className="ai-freqs">
          {list.map((frequency, i) => (
            <div key={i} className="ai-freq">
              <strong className="ai-freq-use">{frequency.use || 'Other'}</strong>
              <span className="ai-freq-name">{frequency.name}</span>
              <strong className="ai-freq-mhz">{frequency.mhz.toFixed(3)}</strong>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}

const CHANGE_WORD: Record<string, string> = { FM: 'From', BECMG: 'Becoming', TEMPO: 'At times', PROB: 'Chance' }
const periodName = (period: TafPeriod) => {
  if (period.change === null) return 'Initial'
  const chance = period.probability ? ` ${period.probability}%` : ''
  return period.change === 'PROB' ? `Chance${chance}` : `${CHANGE_WORD[period.change]}${chance}`
}

/** One period of a forecast: when, the flight category, and the wind, visibility and sky. */
function Period({ period, now }: { period: TafPeriod; now: number }) {
  const sky = period.clouds.length > 0 ? skyText({ clouds: period.clouds } as AirportWeather) : null
  const parts = [period.wind ? windText({ wind: period.wind } as AirportWeather) : null, period.visibilitySm ? `${period.visibilitySm} sm` : null, period.weather, sky].filter(
    Boolean
  )
  return (
    <div className={period.from <= now && now < period.to ? 'ai-period on' : 'ai-period'}>
      <div className="ai-period-when">
        <strong>{periodName(period)}</strong>
        <span>
          {zulu(period.from)} to {zulu(period.to)}
        </span>
      </div>
      <div className="ai-period-what">{parts.length > 0 ? parts.join(', ') : 'No change given'}</div>
      <Category value={period.category} />
    </div>
  )
}

/** The Weather tab: the current report decoded and as issued, then the forecast as issued and by period. */
function WeatherPart({ view, now }: { view: View; now: number }) {
  const near = view.weather
  const taf = view.taf
  const ceiling = near ? ceilingFt(near.weather.clouds) : null
  const own = (ident: string, away: number) => away < 0.5 || ident === view.ident
  return (
    <>
      <WeatherLine state={view.weatherState} />
      <Card title="METAR" aside={near ? `${near.weather.ident}, ${age(near.weather.observedAt, now)} old` : null}>
        {near ? (
          <>
            <Stats>
              <Stat
                label="Altimeter"
                value={near.weather.altimeterInHg === null ? 'None' : near.weather.altimeterInHg.toFixed(2)}
                unit={near.weather.altimeterInHg === null ? undefined : 'inHg'}
              />
              <Stat
                label="Altimeter"
                value={near.weather.altimeterHpa === null ? 'None' : String(Math.round(near.weather.altimeterHpa))}
                unit={near.weather.altimeterHpa === null ? undefined : 'hPa'}
              />
              <div className="t-stat">
                <span className="t-stat-label">Conditions</span>
                <span className="ai-stat-cat">
                  <Category value={categoryOf(near.weather)} />
                </span>
              </div>
            </Stats>
            <div className="ai-rows">
              <Row label="Wind" value={windText(near.weather)} strong />
              <Row label="Visibility" value={near.weather.visibilitySm ? `${near.weather.visibilitySm} sm` : 'Not reported'} strong />
              <Row label="Ceiling" value={ceiling === null ? 'None' : `${num(ceiling)} ft`} strong />
              <Row label="Sky" value={skyText(near.weather)} />
              {near.weather.tempC !== null && (
                <Row
                  label="Temperature"
                  value={`${Math.round(near.weather.tempC)} C${near.weather.dewpointC !== null ? `, dew point ${Math.round(near.weather.dewpointC)} C` : ''}`}
                />
              )}
              <Row
                label="Station"
                value={
                  own(near.weather.ident, near.distanceNm)
                    ? `${near.weather.ident}, at the airport`
                    : `${near.weather.ident} ${near.weather.name}, ${Math.round(near.distanceNm)} nm away`
                }
              />
              <Row label="Reported" value={`${zulu(near.weather.observedAt)}, ${age(near.weather.observedAt, now)} ago`} />
            </div>
            {near.weather.raw && <p className="ai-raw">{near.weather.raw}</p>}
          </>
        ) : (
          <Empty>{view.weatherState === 'ok' ? 'No report nearby.' : 'No report to show.'}</Empty>
        )}
      </Card>
      <Card title="TAF" aside={taf ? `${taf.taf.ident}${own(taf.taf.ident, taf.distanceNm) ? '' : `, ${Math.round(taf.distanceNm)} nm away`}` : null}>
        {taf ? (
          <>
            <div className="ai-rows first">
              {!own(taf.taf.ident, taf.distanceNm) && <Row label="Station" value={`${taf.taf.ident} ${taf.taf.name}, ${Math.round(taf.distanceNm)} nm away`} />}
              {taf.taf.issuedAt !== null && <Row label="Issued" value={`${zulu(taf.taf.issuedAt)}, ${age(taf.taf.issuedAt, now)} ago`} />}
              <Row label="Valid" value={`${zuluDay(taf.taf.validFrom)} to ${zuluDay(taf.taf.validTo)}`} />
            </div>
            <p className="ai-raw">
              {tafLines(taf.taf.raw).map((line, i) => (
                <span key={i} className={i === 0 ? undefined : 'more'}>
                  {line}
                </span>
              ))}
            </p>
            {taf.taf.periods.length > 0 && (
              <div className="ai-periods">
                {taf.taf.periods.map((period, i) => (
                  <Period key={i} period={period} now={now} />
                ))}
              </div>
            )}
          </>
        ) : (
          <Empty>{view.weatherState === 'ok' ? 'No forecast for this airport or any nearby.' : 'No forecast to show.'}</Empty>
        )}
      </Card>
      <p className="ai-note">Real-world weather. It matches the sim when the sim uses live weather.</p>
    </>
  )
}

/** One line of the weather along the route. */
function RouteRow({ row, now, picked, onPick }: { row: RouteWxRow; now: number; picked: boolean; onPick: (ident: string) => void }) {
  const weather = row.weather
  const ceiling = weather ? ceilingFt(weather.clouds) : null
  const under =
    row.role === 'enroute'
      ? row.name
      : `${row.role === 'departure' ? 'Departure' : 'Destination'}${weather && weather.ident !== row.ident && row.stationNm >= 0.5 ? `, ${weather.ident} ${Math.round(row.stationNm)} nm` : ''}`
  const cells = (
    <div className="ai-wx-in">
      <span className="ai-wx-name">
        <strong>{row.ident}</strong>
        <small>{under}</small>
      </span>
      <span className="ai-wx-dis">
        <strong>{num(row.alongNm)}</strong>
        <small>{row.role === 'enroute' && row.side ? `${Math.round(row.offNm)} ${row.side === 'left' ? 'L' : 'R'}` : ''}</small>
      </span>
      <span className="ai-wx-cat">
        <Category value={weather ? categoryOf(weather) : null} />
      </span>
      <span className="ai-wx-wind">{weather ? shortWind(weather.wind) : '--'}</span>
      <span className="ai-wx-vis">{weather?.visibilitySm ?? '--'}</span>
      <span className="ai-wx-cig">{!weather ? '--' : ceiling === null ? 'None' : num(ceiling)}</span>
      <span className="ai-wx-age">{weather ? shortAge(weather.observedAt, now) : '--'}</span>
    </div>
  )
  const name = `ai-wx-row ${row.role}${picked ? ' on' : ''}`
  return row.known ? (
    <button type="button" className={name} onClick={() => onPick(row.ident)}>
      {cells}
    </button>
  ) : (
    <div className={name}>{cells}</div>
  )
}

/** The Route Wx tab: reports from the departure to the destination, in the order they are passed. */
function RoutePart({
  route,
  state,
  now,
  picked,
  onPick
}: {
  route: RouteWeather | null
  state: 'loading' | 'failed' | 'ready'
  now: number
  picked: string | null
  onPick: (ident: string) => void
}) {
  if (!route) return <Empty>{state === 'failed' ? "Weather along the route couldn't be fetched." : 'Getting the weather along the route.'}</Empty>
  const between = route.rows.length - 2
  return (
    <>
      <WeatherLine state={route.weatherState} />
      <Card title="Weather along the route" aside={`${num(route.totalNm)} nm, ${between === 1 ? '1 station' : `${Math.max(0, between)} stations`} on the way`}>
        <div className="ai-wx">
          <div className="ai-wx-row head">
            <div className="ai-wx-in">
              <span className="ai-wx-name">Station</span>
              <span className="ai-wx-dis">DIS / off</span>
              <span className="ai-wx-cat">Cat</span>
              <span className="ai-wx-wind">Wind</span>
              <span className="ai-wx-vis">Vis</span>
              <span className="ai-wx-cig">Ceiling</span>
              <span className="ai-wx-age">Age</span>
            </div>
          </div>
          {route.rows.map((row) => (
            <RouteRow key={`${row.role}-${row.ident}`} row={row} now={now} picked={row.ident === picked} onPick={onPick} />
          ))}
        </div>
      </Card>
      <p className="ai-note">
        DIST is nautical miles along the route; off is how far the station is to its left or right. Visibility in statute miles, ceiling in feet above the ground.
      </p>
    </>
  )
}

/** A quick pick in the airport bar: what the airport is to the flight, and its ident. */
function Quick({ label, ident, on, onPick }: { label: string; ident: string; on: boolean; onPick: () => void }) {
  return (
    <button type="button" className={on ? 'ai-quick on' : 'ai-quick'} aria-pressed={on} onClick={onPick}>
      <div>
        <small>{label}</small>
        <strong>{ident}</strong>
      </div>
    </button>
  )
}

/**
 * The Airport Info page. `ident` chooses the airport from outside (the map or the Nearest page); `onIdent` hears
 * when the player picks another here. Without a leg or an ident it opens on the airport nearest the aircraft.
 */
export function AirportInfoScreen(props: {
  wide: boolean
  call: Call
  leg: Leg | null
  brief: LegBrief | null
  live: LiveSim
  ident?: string | null
  onIdent?: (ident: string | null) => void
  onDirect?: (to: DirectTo) => void
  alternate?: { ident: string; name: string } | null
  /** VATSIM mode is on: the Frequencies tab lists who is controlling. */
  vatsim?: boolean
}) {
  const { wide, leg, brief, live, onIdent, onDirect, alternate, vatsim = false } = props
  const call = useRef(props.call)
  call.current = props.call

  const [own, setOwn] = useState<string | null>(props.ident ?? null)
  const [tab, setTab] = useState<Tab>('info')
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<{ query: string; airports: Airport[]; failed: boolean } | null>(null)
  const [nearby, setNearby] = useState<{ ident: string; name: string } | null>(null)
  const [loaded, setLoaded] = useState<{ ident: string; info: AirportInfo | null; state: 'ready' | 'unknown' | 'failed' } | null>(null)
  const [route, setRoute] = useState<{ key: string; value: RouteWeather | null; state: 'ready' | 'failed' } | null>(null)
  const [frequencies, setFrequencies] = useState<{ ident: string; list: AirportFrequency[] | null; state: 'ready' | 'failed' } | null>(null)

  // An airport sent from outside wins when it changes.
  useEffect(() => {
    if (props.ident) setOwn(props.ident)
  }, [props.ident])
  // A different leg starts again from its departure, unless an airport was sent from outside.
  const legId = leg?.id ?? null
  const lastLeg = useRef(legId)
  useEffect(() => {
    if (lastLeg.current === legId) return
    lastLeg.current = legId
    if (!props.ident) setOwn(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [legId])

  // With nothing else to show, the airport nearest the aircraft: asked once a position is known.
  const wantNearest = !leg && !own && !nearby
  const hasPosition = live.connected && live.lat !== null && live.lon !== null
  const spot = useRef<{ lat: number; lon: number } | null>(null)
  spot.current = hasPosition ? { lat: live.lat!, lon: live.lon! } : null
  useEffect(() => {
    if (!wantNearest || !hasPosition || !spot.current) return
    let current = true
    call.current('tabletAirportNear', [spot.current.lat, spot.current.lon]).then(
      (answer) => current && answer && setNearby(answer as { ident: string; name: string }),
      () => {}
    )
    return () => {
      current = false
    }
  }, [wantNearest, hasPosition])

  const nearest = nearby ?? live.nearAirport
  const selected = own ?? (leg ? leg.from.ident : (nearest?.ident ?? null))
  const pick = (ident: string, show?: Tab) => {
    setOwn(ident)
    setQuery('')
    if (show) setTab(show)
    onIdent?.(ident)
  }

  // The search, a moment after the typing stops.
  const asked = query.trim()
  useEffect(() => {
    if (asked.length < 2) return setFound(null)
    let current = true
    const timer = setTimeout(() => {
      call.current('tabletAirportSearch', [asked]).then(
        (airports) => current && setFound({ query: asked, airports: Array.isArray(airports) ? (airports as Airport[]) : [], failed: false }),
        () => current && setFound({ query: asked, airports: [], failed: true })
      )
    }, 250)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [asked])

  // The airport itself, looked at again every few minutes so the weather stays current.
  useEffect(() => {
    if (!selected) return
    let current = true
    const load = () =>
      call.current('tabletAirportInfo', [selected]).then(
        (info) => current && setLoaded({ ident: selected, info: (info as AirportInfo | null) ?? null, state: info ? 'ready' : 'unknown' }),
        () => current && setLoaded((before) => (before && before.ident === selected && before.info ? before : { ident: selected, info: null, state: 'failed' }))
      )
    void load()
    const timer = setInterval(load, 180_000)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [selected])

  // The airport's frequencies, read from the sim the first time they are shown and kept after that.
  const showFrequencies = selected !== null && asked.length < 2 && (wide ? tab !== 'route' || !leg : tab === 'freq')
  useEffect(() => {
    if (!showFrequencies || !selected) return
    const kept = frequenciesRead.get(selected)
    if (kept) return setFrequencies({ ident: selected, list: kept, state: 'ready' })
    let current = true
    call.current('tabletAirportFrequencies', [selected]).then(
      (answer) => {
        const list = frequenciesOf(answer)
        if (list) frequenciesRead.set(selected, list)
        if (current) setFrequencies({ ident: selected, list, state: 'ready' })
      },
      () => current && setFrequencies({ ident: selected, list: null, state: 'failed' })
    )
    return () => {
      current = false
    }
  }, [showFrequencies, selected])

  // The weather along the route, once its tab is opened.
  const via = leg ? (leg.vorRoute ?? []).map((fix) => ({ lat: fix.lat, lon: fix.lon })) : []
  const routeKey = leg ? `${leg.id}:${leg.from.ident}:${leg.to.ident}:${via.length}` : null
  const showRoute = tab === 'route' && routeKey !== null
  useEffect(() => {
    if (!showRoute || !leg || !routeKey) return
    let current = true
    const load = () =>
      call.current('tabletRouteWeather', [leg.from.ident, leg.to.ident, via]).then(
        (value) => current && setRoute({ key: routeKey, value: (value as RouteWeather | null) ?? null, state: value ? 'ready' : 'failed' }),
        () => current && setRoute((before) => (before && before.key === routeKey && before.value ? before : { key: routeKey, value: null, state: 'failed' }))
      )
    void load()
    const timer = setInterval(load, 180_000)
    return () => {
      current = false
      clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showRoute, routeKey])

  const now = Date.now()
  const mine = loaded && loaded.ident === selected ? loaded : null
  // When the desktop app didn't answer, the leg's briefing still has its two ends.
  const card = brief && selected ? (brief.departure?.ident === selected ? brief.departure : brief.arrival?.ident === selected ? brief.arrival : null) : null
  const stop = leg && selected ? (leg.from.ident === selected ? leg.from : leg.to.ident === selected ? leg.to : null) : null
  const view: View | null = mine?.info ? viewOf(mine.info) : mine && mine.state === 'failed' && card ? viewFromBrief(card, stop) : null
  // The briefing's report fills in when this page's own didn't come.
  if (view && !view.weather && card?.weather && view.weatherState !== 'off') view.weather = card.weather

  const tabs: { key: Tab; label: string }[] = wide
    ? [{ key: 'info', label: 'Airport' }, ...(leg ? [{ key: 'route' as Tab, label: 'Route Wx' }] : [])]
    : [
        { key: 'info', label: 'Info' },
        { key: 'runways', label: 'Runways' },
        { key: 'freq', label: 'Frequencies' },
        { key: 'weather', label: 'Weather' },
        ...(leg ? [{ key: 'route' as Tab, label: 'Route Wx' }] : [])
      ]
  const shownTab: Tab = tab === 'route' ? (leg ? 'route' : 'info') : wide ? 'info' : tab
  const routeNow = route && route.key === routeKey ? route : null
  const frequenciesNow = frequencies && frequencies.ident === selected ? frequencies : null

  const missing = (
    <Empty>
      {!selected
        ? 'Search for an airport by ident, name or city.'
        : !mine
          ? `Getting ${selected}.`
          : mine.state === 'unknown'
            ? `Journeys has no airport called ${selected}.`
            : `Journeys couldn't get ${selected} from the desktop app.`}
    </Empty>
  )
  let body: ReactNode
  if (asked.length >= 2) {
    body = (
      <Scroll resetKey={`find-${found?.query ?? ''}`}>
        {!found || found.query !== asked ? (
          <Empty>Searching.</Empty>
        ) : found.failed ? (
          <Empty>The search didn't answer.</Empty>
        ) : found.airports.length === 0 ? (
          <Empty>No airport matches "{asked}".</Empty>
        ) : (
          <div className="ai-found">
            {found.airports.map((airport) => (
              <button key={airport.ident} type="button" className="ai-found-row" onClick={() => pick(airport.ident, shownTab === 'route' ? 'info' : undefined)}>
                <div className="ai-found-in">
                  <strong>{airport.ident}</strong>
                  <span className="ai-found-name">
                    {airport.name}
                    <small>{[airport.city, airport.country].filter(Boolean).join(', ')}</small>
                  </span>
                  <span className="ai-found-side">{airport.runwayFt > 0 ? `${num(airport.runwayFt)} ft` : ''}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </Scroll>
    )
  } else if (shownTab === 'route') {
    body = (
      <Scroll resetKey="route">
        <RoutePart route={routeNow?.value ?? null} state={routeNow ? routeNow.state : 'loading'} now={now} picked={selected} onPick={(ident) => pick(ident, 'weather')} />
      </Scroll>
    )
  } else if (!view) {
    body = <Scroll resetKey={`none-${selected}`}>{missing}</Scroll>
  } else if (wide) {
    body = (
      <div className="ai-panes">
        <div className="ai-pane">
          <Scroll resetKey={`${view.ident}-a`}>
            <InfoPart view={view} live={live} onDirect={onDirect} />
            <RunwaysPart view={view} />
            {vatsim && <VatsimPart ident={view.ident} call={call} />}
            <FrequenciesPart ident={view.ident} loaded={frequenciesNow} />
          </Scroll>
        </div>
        <div className="ai-pane side">
          <Scroll resetKey={`${view.ident}-b`}>
            <WeatherPart view={view} now={now} />
          </Scroll>
        </div>
      </div>
    )
  } else {
    body = (
      <Scroll resetKey={`${view.ident}-${shownTab}`}>
        {shownTab === 'info' ? (
          <InfoPart view={view} live={live} onDirect={onDirect} />
        ) : shownTab === 'runways' ? (
          <RunwaysPart view={view} />
        ) : shownTab === 'freq' ? (
          <>
            {vatsim && <VatsimPart ident={view.ident} call={call} />}
            <FrequenciesPart ident={view.ident} loaded={frequenciesNow} />
          </>
        ) : (
          <WeatherPart view={view} now={now} />
        )}
      </Scroll>
    )
  }

  const headName = view?.name ?? stop?.name ?? (alternate && alternate.ident === selected ? alternate.name : nearest && nearest.ident === selected ? nearest.name : '')
  const headCategory = view?.weather ? categoryOf(view.weather.weather) : null
  return (
    <div className={wide ? 'ai wide' : 'ai'}>
      <div className="ai-bar">
        {leg && <Quick label="Departure" ident={leg.from.ident} on={selected === leg.from.ident} onPick={() => pick(leg.from.ident)} />}
        {leg && <Quick label="Destination" ident={leg.to.ident} on={selected === leg.to.ident} onPick={() => pick(leg.to.ident)} />}
        {leg && alternate && <Quick label="Alternate" ident={alternate.ident} on={selected === alternate.ident} onPick={() => pick(alternate.ident)} />}
        {!leg && nearest && <Quick label="Nearest" ident={nearest.ident} on={selected === nearest.ident} onPick={() => pick(nearest.ident)} />}
        <label className="ai-search">
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M8.5 3a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM12.6 12.6L17 17" />
          </svg>
          <input
            type="text"
            value={query}
            placeholder="Search ident, name or city"
            aria-label="Search airports"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {query && (
          <button type="button" className="ai-clear" onClick={() => setQuery('')}>
            Cancel
          </button>
        )}
      </div>
      {selected && (
        <div className="ai-head">
          <h2>{selected}</h2>
          <span className="ai-head-name">{headName}</span>
          {headCategory && <Category value={headCategory} />}
        </div>
      )}
      <Picker items={tabs} picked={shownTab} onPick={setTab}>
        {body}
      </Picker>
    </div>
  )
}
