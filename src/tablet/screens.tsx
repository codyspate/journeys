import { useState } from 'react'
import type { AirframeRecord, LiveSim, Settings } from '../shared/airframe'
import type { Arrival, LegBrief, NavLogRow } from '../shared/brief'
import type { CabinReading } from '../shared/carry'
import type { DescentSettings, Journey, Leg } from '../shared/journey'
import { airMinutes, type LogbookFlight } from '../shared/logbook'
import { frequencyLabel, isVor, routeSegments } from '../shared/vorCourse'
import type { WeatherNear } from '../shared/weather'
import { descentAhead, nextCheckpoint, routeProgress } from '../renderer/src/flightProgress'
import { progressOf } from '../renderer/src/homeState'
import { currentSegment, guidance, pointLabel } from '../renderer/src/VorRouteList'
import { reportedAt, skyText, windText } from '../renderer/src/Weather'
import { Action, Card, clock, deg, Empty, feet, Meter, num, Picker, Row, Scroll, Stat, Stats, Switch } from './ui'

/** SPIKE. The tablet's pages. Each shows values to read at a glance; none explains itself in sentences. */

export interface TabletFlight {
  flight: LogbookFlight
  from: string | null
  to: string | null
}

const hm = (minutes: number) => {
  const total = Math.round(minutes)
  return total < 60 ? `${total} min` : `${Math.floor(total / 60)} h ${String(total % 60).padStart(2, '0')}`
}
const place = (row: NavLogRow) => (row.ident ? `${row.ident}${row.frequency ? ` ${row.frequency}` : ''}` : row.name)
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const day = (ms: number) => {
  const at = new Date(ms)
  return `${MONTHS[at.getMonth()]} ${at.getDate()}, ${at.getFullYear()}`
}

export function LegTitle({ leg, sub }: { leg: Leg; sub: string }) {
  return (
    <div className="t-leg">
      <p className="t-leg-sub">{sub}</p>
      <h2>
        {leg.from.ident} <span className="t-to">to</span> {leg.to.ident}
      </h2>
      <p className="t-leg-names">
        {leg.from.name} to {leg.to.name}
      </p>
    </div>
  )
}

function Runways({ card }: { card: Arrival }) {
  if (card.runways.length === 0) return <Empty>No runways on record.</Empty>
  return (
    <div className="t-list">
      {card.runways.map((runway) => {
        const likely = card.likely !== null && runway.ends.includes(card.likely)
        return (
          <div key={runway.ends.join('/')} className={likely ? 't-item on' : 't-item'}>
            <div className="t-item-main">
              <strong>{runway.ends.join(' / ')}</strong>
              <span>
                {feet(runway.lengthFt)}, {runway.hardSurface ? 'paved' : 'unpaved'}
              </span>
            </div>
            {runway.windEnd !== null && runway.headwindKts !== null && (
              <div className="t-item-side">
                <strong>{runway.windEnd}</strong>
                <span>
                  {Math.round(Math.abs(runway.headwindKts))} kt {runway.headwindKts >= 0 ? 'head' : 'tail'}, {Math.round(runway.crosswindKts ?? 0)} kt cross
                </span>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function Report({ near, ident }: { near: WeatherNear; ident?: string }) {
  const { weather } = near
  const other = near.distanceNm >= 0.5 && weather.ident !== ident
  return (
    <>
      <Stats>
        <Stat label="Altimeter" value={weather.altimeterInHg === null ? 'None' : weather.altimeterInHg.toFixed(2)} unit={weather.altimeterInHg === null ? undefined : 'inHg'} />
        <Stat label="Altimeter" value={weather.altimeterHpa === null ? 'None' : String(Math.round(weather.altimeterHpa))} unit={weather.altimeterHpa === null ? undefined : 'hPa'} />
        {weather.category && <Stat label="Conditions" value={weather.category} />}
      </Stats>
      <Row label="Wind" value={windText(weather)} />
      <Row label="Visibility" value={weather.visibilitySm ? `${weather.visibilitySm} sm` : 'Not reported'} />
      <Row label="Sky" value={skyText(weather)} />
      {weather.tempC !== null && <Row label="Temperature" value={`${Math.round(weather.tempC)} C${weather.dewpointC !== null ? `, dew point ${Math.round(weather.dewpointC)} C` : ''}`} />}
      <Row label="Reported" value={`${other ? `${weather.ident}, ${Math.round(near.distanceNm)} nm away, ` : ''}${reportedAt(weather)}`} />
    </>
  )
}

function AirportSummary({ card, role }: { card: Arrival; role: string }) {
  const weather = card.weather?.weather
  return (
    <Card title={`${role} ${card.ident}`} aside={card.name}>
      <Stats>
        {card.likely && <Stat label="Likely runway" value={card.likely} />}
        <Stat label="Pattern" value={num(card.patternAltitudeFt)} unit="ft" />
        <Stat label="Field" value={num(card.elevationFt)} unit="ft" />
        {weather && weather.altimeterInHg !== null && <Stat label="Altimeter" value={weather.altimeterInHg.toFixed(2)} unit="inHg" />}
      </Stats>
      {weather && <Row label="Wind" value={windText(weather)} />}
    </Card>
  )
}

/**
 * Only what is needed while flying: what is left, the next station and checkpoint, when to start down, who is
 * aboard, and the weather here.
 */
export function FlightPage({
  journey,
  leg,
  live,
  brief,
  descent,
  onPause,
  here,
  onRefreshWeather,
  cabin
}: {
  journey: Journey | null
  leg: Leg | null
  live: LiveSim
  brief: LegBrief | null
  descent: DescentSettings | null
  onPause: (on: boolean) => void
  here: WeatherNear | null
  onRefreshWeather: () => void
  cabin: CabinReading | null
}) {
  const flying = live.connected && (live.onGround === false || live.flightId !== null)
  const state = flying ? 'In flight' : live.connected ? 'On the ground' : 'Sim not running'
  const progress = journey && leg && flying && live.lat !== null && live.lon !== null ? routeProgress(leg, { lat: live.lat, lon: live.lon }) : null
  const gs = live.gsKts ?? 0
  const next = brief && progress ? nextCheckpoint(brief.navLog, progress.alongNm) : null
  const tod = progress && descent && live.altFt != null && brief?.arrival ? descentAhead(live.altFt, live.gsKts, progress.toGoNm, brief.arrival.elevationFt, descent) : null
  const segments = leg?.vorRoute?.length ? routeSegments(leg) : []
  const onSegment = leg && progress && segments.length ? currentSegment(leg, progress.alongNm) : null
  const stretch = onSegment !== null ? segments[onSegment] : null
  const station = stretch && isVor(stretch.to) ? stretch.to : null
  const stationInNm = stretch && progress && onSegment !== null ? segments.slice(0, onSegment + 1).reduce((sum, segment) => sum + segment.distanceNm, 0) - progress.alongNm : null

  return (
    <Scroll>
      {leg && journey ? (
        <LegTitle leg={leg} sub={state} />
      ) : (
        <div className="t-leg">
          <p className="t-leg-sub">{state}</p>
          <h2>{live.nearAirport ? `Near ${live.nearAirport.ident}` : 'No Journey leg'}</h2>
        </div>
      )}
      {live.connected && (
        <Card>
          <Stats>
            {progress && leg && <Stat label={`To ${leg.to.ident}`} value={String(Math.round(progress.toGoNm))} unit="nm" />}
            {progress && <Stat label="Time to go" value={gs > 30 ? clock((progress.toGoNm / gs) * 60) : 'None'} />}
            <Stat label="Groundspeed" value={String(Math.round(gs))} unit="kt" />
            <Stat label="Altitude" value={live.altFt == null ? 'None' : num(live.altFt)} unit="ft" />
            {brief && progress && <Stat label="Planned cruise" value={num(brief.cruise.suggestedFt)} unit="ft" />}
            {progress && progress.offRouteNm > 3 && <Stat label="Off route" value={String(Math.round(progress.offRouteNm))} unit="nm" />}
          </Stats>
        </Card>
      )}
      {station && stretch && (
        <Card title="Next station" aside={stationInNm !== null ? `${Math.round(Math.max(0, stationInNm))} nm` : undefined}>
          <Stats>
            <Stat label={station.ident} value={frequencyLabel(station)} />
            {stretch.inboundCourse !== null && <Stat label="Course in" value={deg(stretch.inboundCourse)} />}
            {stretch.outboundRadial !== null && <Stat label="Radial out" value={deg(stretch.outboundRadial)} />}
          </Stats>
        </Card>
      )}
      {next && (
        <Card title="Next checkpoint" aside={`${Math.round(next.inNm)} nm${gs > 30 ? `, ${clock((next.inNm / gs) * 60)}` : ''}`}>
          <p className="t-big">{place(next.row)}</p>
          {next.row.ident && <p className="t-sub">{next.row.name}</p>}
          <Row label="Course" value={deg(next.row.courseDeg)} strong />
          {next.row.headingDeg !== null && <Row label="Heading for the wind" value={deg(next.row.headingDeg)} strong />}
        </Card>
      )}
      {descent && leg && (
        <Card title="Top of descent" aside={tod ? `${descent.angleDeg}° to ${feet(tod.levelOffFt)}` : undefined}>
          {tod && live.altFt != null && live.altFt > tod.levelOffFt + 200 && (
            <Stats>
              <Stat label="Starts in" value={tod.toTodNm <= 0 ? 'Now' : String(Math.round(tod.toTodNm))} unit={tod.toTodNm <= 0 ? undefined : 'nm'} />
              {tod.minutes !== null && tod.toTodNm > 0 && <Stat label="Time" value={clock(tod.minutes)} />}
            </Stats>
          )}
          <Switch label={`Pause the sim ${descent.minutesBefore} min before`} on={descent.pauseBeforeTod} onChange={onPause} />
        </Card>
      )}
      {cabin && cabin.parties.length > 0 && (
        <Card title="Aboard">
          <div className="t-list">
            {cabin.parties.map((party) => (
              <div key={party.partyId} className="t-item">
                <div className="t-item-main">
                  <strong>{party.summary}</strong>
                  {party.worst && <span>{party.worst}</span>}
                </div>
                <div className="t-item-side">
                  <Meter value={party.comfort} />
                  <span>comfort {Math.round(party.comfort)}</span>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}
      <Card title="Weather here" aside={here ? `${here.weather.ident}${here.distanceNm >= 0.5 ? `, ${Math.round(here.distanceNm)} nm away` : ''}` : undefined}>
        {here ? (
          <>
            <Stats>
              <Stat label="Altimeter" value={here.weather.altimeterInHg === null ? 'None' : here.weather.altimeterInHg.toFixed(2)} unit="inHg" />
              <Stat label="Altimeter" value={here.weather.altimeterHpa === null ? 'None' : String(Math.round(here.weather.altimeterHpa))} unit="hPa" />
              {here.weather.category && <Stat label="Conditions" value={here.weather.category} />}
            </Stats>
            <Row label="Wind" value={windText(here.weather)} />
            <Row label="Sky" value={skyText(here.weather)} />
            <Row label="Reported" value={reportedAt(here.weather)} />
          </>
        ) : (
          <Empty>{live.connected ? 'No report nearby.' : 'Shows once the sim is running.'}</Empty>
        )}
        {live.connected && <Action label="Refresh" onClick={onRefreshWeather} />}
      </Card>
      {brief && progress && brief.arrival && <AirportSummary card={brief.arrival} role="Arrival" />}
    </Scroll>
  )
}

/** The ground under the leg from the side, with the planned cruise and where the aircraft is. */
function Profile({ brief, ceilingFt, aircraft }: { brief: LegBrief; ceilingFt: number | null; aircraft: { alongNm: number; altFt: number } | null }) {
  const { profile, totalNm } = brief
  if (profile.length < 2) return <Empty>No terrain data.</Empty>
  const width = 600
  const height = 140
  const top = Math.max(brief.cruise.suggestedFt, ceilingFt ?? 0, aircraft?.altFt ?? 0, ...profile.map((p) => p.groundFt)) * 1.1 || 1000
  const x = (nm: number) => (nm / (totalNm || 1)) * width
  const y = (ft: number) => height - (Math.max(0, ft) / top) * height
  const ground = [`0,${height}`, ...profile.map((p) => `${x(p.alongNm).toFixed(1)},${y(p.groundFt).toFixed(1)}`), `${width},${height}`].join(' ')
  return (
    <svg className="t-profile" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="Terrain along the leg">
      <polygon points={ground} className="t-ground" />
      <line x1={0} x2={width} y1={y(brief.cruise.suggestedFt)} y2={y(brief.cruise.suggestedFt)} className="t-cruise" />
      {aircraft && <line x1={x(aircraft.alongNm)} x2={x(aircraft.alongNm)} y1={0} y2={height} className="t-you" />}
      {aircraft && <circle cx={x(aircraft.alongNm)} cy={y(aircraft.altFt)} r={5} className="t-you-dot" />}
    </svg>
  )
}

type LegPart = 'overview' | 'route' | 'departure' | 'arrival' | 'winds'

function AirportPart({ card }: { card: Arrival | null }) {
  if (!card) return <Empty>Nothing on record for this airport.</Empty>
  return (
    <>
      <div className="t-leg">
        <h2>{card.ident}</h2>
        <p className="t-leg-names">{card.name}</p>
      </div>
      <Card>
        <Stats>
          {card.likely && <Stat label="Likely runway" value={card.likely} />}
          <Stat label="Pattern" value={num(card.patternAltitudeFt)} unit="ft" />
          <Stat label="Field" value={num(card.elevationFt)} unit="ft" />
        </Stats>
      </Card>
      <Card title="Runways">
        <Runways card={card} />
      </Card>
      <Card title="Weather">{card.weather ? <Report near={card.weather} ident={card.ident} /> : <Empty>No report nearby.</Empty>}</Card>
    </>
  )
}

/** A leg before it is flown: the numbers, the route, both airports and the winds. */
export function LegPage({ journey, leg, live, brief, isNext }: { journey: Journey; leg: Leg; live: LiveSim; brief: LegBrief | null; isNext: boolean }) {
  const [part, setPart] = useState<LegPart>('overview')
  const flying = isNext && live.connected && live.onGround === false && live.lat !== null && live.lon !== null
  const progress = flying ? routeProgress(leg, { lat: live.lat!, lon: live.lon! }) : null
  const segments = leg.vorRoute?.length ? routeSegments(leg) : []
  const number = journey.legs.findIndex((other) => other.id === leg.id) + 1
  const items: { key: LegPart; label: string }[] = [
    { key: 'overview', label: 'Overview' },
    { key: 'route', label: 'Route' },
    { key: 'departure', label: leg.from.ident },
    { key: 'arrival', label: leg.to.ident },
    { key: 'winds', label: 'Winds' }
  ]
  let body
  if (!brief) body = <Empty>Getting the leg.</Empty>
  else if (part === 'overview') {
    body = (
      <>
        <LegTitle leg={leg} sub={`${isNext ? 'Next leg' : 'Leg'} ${number} of ${journey.legs.length}`} />
        <Card>
          <Stats>
            <Stat label="Distance" value={String(Math.round(leg.distanceNm))} unit="nm" />
            <Stat label="Time" value={hm(leg.minutes)} />
            <Stat label="Fuel" value={String(Math.round(leg.fuelGal))} unit="gal" />
            <Stat label="Cruise" value={num(brief.cruise.suggestedFt)} unit="ft" />
            <Stat label="Highest ground" value={num(brief.cruise.highestGroundFt)} unit="ft" />
            <Stat label="Course" value={deg(brief.cruise.courseDeg)} unit={brief.cruise.magnetic ? 'mag' : 'true'} />
          </Stats>
        </Card>
        <Card title="Terrain">
          <Profile brief={brief} ceilingFt={journey.limits.maxAltitudeFt} aircraft={progress && live.altFt != null ? { alongNm: progress.alongNm, altFt: live.altFt } : null} />
        </Card>
        {brief.departure && <AirportSummary card={brief.departure} role="Departure" />}
        {brief.arrival && <AirportSummary card={brief.arrival} role="Arrival" />}
      </>
    )
  } else if (part === 'route') {
    const next = progress ? nextCheckpoint(brief.navLog, progress.alongNm) : null
    const nextIndex = progress ? (next?.index ?? brief.navLog.length) : null
    const onSegment = progress && segments.length ? currentSegment(leg, progress.alongNm) : null
    body = (
      <>
        {segments.length > 0 && (
          <Card title="Radio route">
            <div className="t-list">
              {segments.map((segment, i) => (
                <div key={i} className={`t-item${onSegment !== null && i < onSegment ? ' done' : ''}${i === onSegment ? ' on' : ''}`}>
                  <div className="t-item-main">
                    <strong>
                      {pointLabel(segment.from)} to {pointLabel(segment.to)}
                    </strong>
                    <span>{guidance(segment)}</span>
                  </div>
                  <div className="t-item-side">
                    <strong>{Math.round(segment.distanceNm)} nm</strong>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        )}
        <Card title="Checkpoints" aside="course / heading, distance, time">
          <div className="t-list">
            {brief.navLog.map((row, i) => (
              <div key={i} className={`t-item${nextIndex !== null && i < nextIndex ? ' done' : ''}${i === nextIndex ? ' on' : ''}`}>
                <div className="t-item-main">
                  <strong>{place(row)}</strong>
                  {row.ident && <span>{row.name}</span>}
                </div>
                <div className="t-item-side">
                  <strong>
                    {deg(row.courseDeg)}
                    {row.headingDeg !== null && row.headingDeg !== row.courseDeg ? ` / ${deg(row.headingDeg)}` : ''}
                  </strong>
                  <span>
                    {Math.round(row.legNm)} nm, {clock(row.legMinutes)}, total {clock(row.totalMinutes)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </Card>
      </>
    )
  } else if (part === 'winds') {
    const { cruise } = brief
    body = (
      <Card title="Winds at each altitude" aside={cruise.winds ? 'forecast' : undefined}>
        {cruise.winds ? (
          <div className="t-list">
            {cruise.winds.map((option) => (
              <div key={option.altitudeFt} className={option.altitudeFt === cruise.suggestedFt ? 't-item on' : 't-item'}>
                <div className="t-item-main">
                  <strong>{feet(option.altitudeFt)}</strong>
                  <span>{option.kts < 1 ? 'Calm' : `${deg(option.fromTrue)} true at ${Math.round(option.kts)} kt`}</span>
                </div>
                <div className="t-item-side">
                  <strong>{Math.round(option.gsKts)} kt</strong>
                  <span>over the ground</span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <Empty>No winds forecast.</Empty>
        )}
        {cruise.heldByCeiling && <Row label="Held under your ceiling" value={feet(journey.limits.maxAltitudeFt ?? 0)} />}
      </Card>
    )
  } else body = <AirportPart card={brief[part]} />

  return (
    <Picker items={items} picked={part} onPick={setPart}>
      <Scroll resetKey={part}>{body}</Scroll>
    </Picker>
  )
}

/** The whole Journey as a list of legs. Tapping one opens it. */
export function JourneyPage({ journey, onOpen }: { journey: Journey; onOpen: (legId: string) => void }) {
  const stage = progressOf(journey)
  return (
    <Scroll>
      <div className="t-leg">
        <p className="t-leg-sub">
          Leg {Math.min(stage.legNumber, stage.legCount)} of {stage.legCount}
        </p>
        <h2>{journey.name}</h2>
      </div>
      <Card>
        <Stats>
          <Stat label="Left to fly" value={num(stage.remainingNm)} unit="nm" />
          <Stat label="Flying time left" value={hm(stage.remainingMinutes)} />
          <Stat label="Legs left" value={String(stage.legCount - stage.legNumber + 1)} />
        </Stats>
      </Card>
      <Card title="Legs">
        <div className="t-list">
          {journey.legs.map((leg, i) => (
            <button key={leg.id} type="button" className={`t-item${leg.status === 'flown' ? ' done' : ''}${leg.id === stage.next?.id ? ' on' : ''}`} disabled={leg.status === 'flown'} onClick={() => onOpen(leg.id)}>
              <div className="t-item-main">
                <strong>
                  {i + 1}. {leg.from.ident} to {leg.to.ident}
                </strong>
                <span>{leg.to.name}</span>
              </div>
              <div className="t-item-side">
                <strong>{Math.round(leg.distanceNm)} nm</strong>
                <span>{leg.status === 'flown' ? 'Flown' : leg.id === stage.next?.id ? 'Next' : hm(leg.minutes)}</span>
              </div>
            </button>
          ))}
        </div>
      </Card>
    </Scroll>
  )
}

export function LogbookPage({ flights }: { flights: TabletFlight[] | null }) {
  if (!flights) return <Scroll>{<Empty>Getting your logbook.</Empty>}</Scroll>
  const done = flights.filter(({ flight }) => flight.status !== 'in-progress')
  const minutes = done.reduce((sum, { flight }) => sum + (airMinutes(flight) ?? 0), 0)
  return (
    <Scroll>
      <Card>
        <Stats>
          <Stat label="Latest flights" value={String(done.length)} />
          <Stat label="Time in the air" value={hm(minutes)} />
          <Stat label="Distance" value={num(done.reduce((sum, { flight }) => sum + flight.distanceNm, 0))} unit="nm" />
        </Stats>
      </Card>
      <Card title="Flights">
        {done.length === 0 ? (
          <Empty>No flights logged yet.</Empty>
        ) : (
          <div className="t-list">
            {done.map(({ flight, from, to }) => {
              const air = airMinutes(flight)
              const touchdown = flight.landings.length ? flight.landings[flight.landings.length - 1].touchdownFpm : null
              return (
                <div key={flight.id} className="t-item">
                  <div className="t-item-main">
                    <strong>
                      {from ?? 'In the air'} to {to ?? 'not landed'}
                    </strong>
                    <span>
                      {day(flight.startedAt)}
                      {flight.aircraft ? `, ${flight.aircraft.title}` : ''}
                    </span>
                  </div>
                  <div className="t-item-side">
                    <strong>{air === null ? 'No takeoff' : hm(air)}</strong>
                    <span>
                      {Math.round(flight.distanceNm)} nm{touchdown !== null ? `, landed at ${Math.round(Math.abs(touchdown))} fpm` : ''}
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Card>
    </Scroll>
  )
}

export function HangarPage({ airframes, loadedKey }: { airframes: AirframeRecord[] | null; loadedKey: string | null }) {
  if (!airframes) return <Scroll>{<Empty>Getting your hangar.</Empty>}</Scroll>
  const fuel = (record: AirframeRecord) =>
    Object.keys(record.snapshot.values).reduce((sum, id) => (id.startsWith('fuel.') && id !== 'fuel.selector1' ? sum + (Number((record.snapshot.values as Record<string, unknown>)[id]) || 0) : sum), 0)
  return (
    <Scroll>
      <Card title="Aircraft" aside={String(airframes.length)}>
        {airframes.length === 0 ? (
          <Empty>No aircraft yet.</Empty>
        ) : (
          <div className="t-list">
            {airframes.map((record) => (
              <div key={record.key} className={record.key === loadedKey ? 't-item on' : 't-item'}>
                <div className="t-item-main">
                  <strong>{record.nickname ?? record.snapshot.aircraft.title}</strong>
                  <span>{[record.snapshot.aircraft.atcId, record.snapshot.aircraft.livery].filter(Boolean).join(', ')}</span>
                </div>
                <div className="t-item-side">
                  <strong>{record.location ? record.location.ident : 'Away from an airport'}</strong>
                  <span>
                    {record.key === loadedKey ? 'Loaded now, ' : ''}
                    {Math.round(fuel(record))} gal
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </Scroll>
  )
}

const RULES: { title: string; note: string; rows: [string, string][] }[] = [
  {
    title: 'VFR cruising altitudes',
    note: 'United States, more than 3,000 ft above the ground, by magnetic course',
    rows: [
      ['000° to 179°', 'Odd thousands plus 500: 3,500, 5,500, 7,500'],
      ['180° to 359°', 'Even thousands plus 500: 4,500, 6,500, 8,500']
    ]
  },
  {
    title: 'IFR cruising altitudes',
    note: 'United States, below 18,000 ft, by magnetic course',
    rows: [
      ['000° to 179°', 'Odd thousands: 3,000, 5,000, 7,000'],
      ['180° to 359°', 'Even thousands: 4,000, 6,000, 8,000']
    ]
  }
]

export function RulesPage({ brief }: { brief: LegBrief | null }) {
  return (
    <Scroll>
      {brief && (
        <Card title="This leg">
          <Stats>
            <Stat label="Course" value={deg(brief.cruise.courseDeg)} unit={brief.cruise.magnetic ? 'mag' : 'true'} />
            <Stat label="VFR altitudes" value={brief.cruise.eastbound ? 'Odd + 500' : 'Even + 500'} />
            <Stat label="Planned cruise" value={num(brief.cruise.suggestedFt)} unit="ft" />
          </Stats>
        </Card>
      )}
      {RULES.map((rule) => (
        <Card key={rule.title} title={rule.title}>
          <p className="t-sub">{rule.note}</p>
          {rule.rows.map(([label, value]) => (
            <Row key={label} label={label} value={value} />
          ))}
        </Card>
      ))}
    </Scroll>
  )
}

export function SettingsPage({ settings, onChange, facts }: { settings: Settings | null; onChange: (changes: Partial<Settings>) => void; facts: [string, string][] }) {
  return (
    <Scroll>
      {settings ? (
        <>
          <Card title="Descent">
            <Switch
              label={`Pause the sim ${settings.descent.minutesBefore} min before top of descent`}
              on={settings.descent.pauseBeforeTod}
              onChange={(on) => onChange({ descent: { ...settings.descent, pauseBeforeTod: on } })}
            />
            <Row label="Descent angle" value={`${settings.descent.angleDeg}°`} />
            <Row label="Level off above the field" value={feet(settings.descent.arriveAboveFieldFt)} />
          </Card>
          <Card title="Weather">
            <Switch label="Real-world weather and winds" on={settings.weather !== false} onChange={(on) => onChange({ weather: on })} />
            <Row label="Airport reports" value="aviationweather.gov" />
            <Row label="Winds aloft" value="Weather data by Open-Meteo.com" />
          </Card>
        </>
      ) : (
        <Empty>Getting your settings.</Empty>
      )}
      <Card title="This tablet">
        {facts.map(([label, value]) => (
          <Row key={label} label={label} value={value} />
        ))}
      </Card>
    </Scroll>
  )
}
