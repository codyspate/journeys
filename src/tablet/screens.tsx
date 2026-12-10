import { useState } from 'react'
import type { LiveSim } from '../shared/airframe'
import type { Arrival, LegBrief, NavLogRow } from '../shared/brief'
import type { DescentSettings, Journey, Leg } from '../shared/journey'
import { routeSegments } from '../shared/vorCourse'
import type { WeatherNear } from '../shared/weather'
import { descentAhead, nextCheckpoint, routeProgress } from '../renderer/src/flightProgress'
import { progressOf } from '../renderer/src/homeState'
import { currentSegment, guidance, pointLabel } from '../renderer/src/VorRouteList'
import { reportedAt, skyText, windText } from '../renderer/src/Weather'
import { Card, clock, deg, Empty, feet, num, Picker, Row, Scroll, Stat, Stats } from './ui'

/** SPIKE. The tablet's screens. Each shows values to read at a glance; none explains itself in sentences. */

const hm = (minutes: number) => {
  const total = Math.round(minutes)
  return total < 60 ? `${total} min` : `${Math.floor(total / 60)} h ${String(total % 60).padStart(2, '0')}`
}
const place = (row: NavLogRow) => (row.ident ? `${row.ident}${row.frequency ? ` ${row.frequency}` : ''}` : row.name)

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
      {weather.raw && <p className="t-raw">{weather.raw}</p>}
    </>
  )
}

/** While flying: what is left, what is next, when to start down. On the ground: the leg about to be flown. */
export function FlightScreen({ journey, leg, live, brief, descent }: { journey: Journey | null; leg: Leg | null; live: LiveSim; brief: LegBrief | null; descent: DescentSettings | null }) {
  const flying = live.connected && (live.onGround === false || live.flightId !== null)
  if (!journey || !leg) {
    return (
      <Scroll>
        {live.connected ? (
          <Card title={live.nearAirport ? `Near ${live.nearAirport.ident}` : 'No Journey leg'}>
            <Stats>
              <Stat label="Altitude" value={live.altFt == null ? 'None' : num(live.altFt)} unit="ft" />
              <Stat label="Groundspeed" value={live.gsKts == null ? 'None' : String(Math.round(live.gsKts))} unit="kt" />
              <Stat label="Heading" value={live.headingTrue == null ? 'None' : deg(live.headingTrue)} unit="true" />
            </Stats>
          </Card>
        ) : (
          <Empty>No Journey is under way.</Empty>
        )}
      </Scroll>
    )
  }
  const progress = flying && live.lat !== null && live.lon !== null ? routeProgress(leg, { lat: live.lat, lon: live.lon }) : null
  const gs = live.gsKts ?? 0
  const next = brief && progress ? nextCheckpoint(brief.navLog, progress.alongNm) : null
  const after = brief && next ? brief.navLog[next.index + 1] : undefined
  const tod = progress && descent && live.altFt != null && brief?.arrival ? descentAhead(live.altFt, live.gsKts, progress.toGoNm, brief.arrival.elevationFt, descent) : null
  const stage = progressOf(journey)

  return (
    <Scroll>
      <LegTitle leg={leg} sub={`${flying ? 'In flight' : 'Next leg'}, ${stage.legNumber} of ${stage.legCount}`} />
      {progress ? (
        <>
          <Card>
            <Stats>
              <Stat label={`To ${leg.to.ident}`} value={String(Math.round(progress.toGoNm))} unit="nm" />
              <Stat label="Time to go" value={gs > 30 ? clock((progress.toGoNm / gs) * 60) : 'None'} />
              <Stat label="Groundspeed" value={String(Math.round(gs))} unit="kt" />
              <Stat label="Altitude" value={live.altFt == null ? 'None' : num(live.altFt)} unit="ft" />
              {brief && <Stat label="Planned cruise" value={num(brief.cruise.suggestedFt)} unit="ft" />}
              {progress.offRouteNm > 3 && <Stat label="Off route" value={String(Math.round(progress.offRouteNm))} unit="nm" />}
            </Stats>
          </Card>
          {next && (
            <Card title="Next checkpoint" aside={`${Math.round(next.inNm)} nm${gs > 30 ? `, ${clock((next.inNm / gs) * 60)}` : ''}`}>
              <p className="t-big">{place(next.row)}</p>
              {next.row.ident && <p className="t-sub">{next.row.name}</p>}
              <Row label="Course" value={deg(next.row.courseDeg)} strong />
              {next.row.headingDeg !== null && <Row label="Heading for the wind" value={deg(next.row.headingDeg)} strong />}
              {after && <Row label="Then" value={`${place(after)}, ${Math.round(after.legNm)} nm`} />}
            </Card>
          )}
          {tod && descent && live.altFt != null && live.altFt > tod.levelOffFt + 200 && (
            <Card title="Top of descent" aside={`${descent.angleDeg}° to ${feet(tod.levelOffFt)}`}>
              <Stats>
                <Stat label="Starts in" value={tod.toTodNm <= 0 ? 'Now' : String(Math.round(tod.toTodNm))} unit={tod.toTodNm <= 0 ? undefined : 'nm'} />
                {tod.minutes !== null && tod.toTodNm > 0 && <Stat label="Time" value={clock(tod.minutes)} />}
              </Stats>
            </Card>
          )}
        </>
      ) : (
        <Card>
          <Stats>
            <Stat label="Distance" value={String(Math.round(leg.distanceNm))} unit="nm" />
            <Stat label="Time" value={hm(leg.minutes)} />
            <Stat label="Fuel" value={String(Math.round(leg.fuelGal))} unit="gal" />
            {brief && <Stat label="Cruise" value={num(brief.cruise.suggestedFt)} unit="ft" />}
          </Stats>
        </Card>
      )}
      {brief && (progress ? brief.arrival : brief.departure) && <AirportSummary card={(progress ? brief.arrival : brief.departure)!} role={progress ? 'Arrival' : 'Departure'} />}
    </Scroll>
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

type RoutePart = 'checkpoints' | 'radio' | 'cruise'

/** The leg's route: checkpoints in order, the radio route when there is one, and the cruise with the winds. */
export function RouteScreen({ journey, leg, live, brief, isNext }: { journey: Journey; leg: Leg; live: LiveSim; brief: LegBrief | null; isNext: boolean }) {
  const [part, setPart] = useState<RoutePart>('checkpoints')
  if (!brief) return <Scroll>{<Empty>Getting the route.</Empty>}</Scroll>
  const flying = isNext && live.connected && live.onGround === false && live.lat !== null && live.lon !== null
  const progress = flying ? routeProgress(leg, { lat: live.lat!, lon: live.lon! }) : null
  const next = progress ? nextCheckpoint(brief.navLog, progress.alongNm) : null
  const nextIndex = progress ? (next?.index ?? brief.navLog.length) : null
  const segments = leg.vorRoute?.length ? routeSegments(leg) : []
  const onSegment = progress && segments.length ? currentSegment(leg, progress.alongNm) : null
  const { cruise } = brief
  const items: { key: RoutePart; label: string; sub?: string }[] = [
    { key: 'checkpoints', label: 'Checkpoints', sub: `${brief.navLog.length}` },
    ...(segments.length ? [{ key: 'radio' as const, label: 'Radio route', sub: `${segments.length} stretches` }] : []),
    { key: 'cruise', label: 'Cruise', sub: feet(cruise.suggestedFt) }
  ]
  const shown = items.some((item) => item.key === part) ? part : 'checkpoints'

  return (
    <Picker items={items} picked={shown} onPick={setPart}>
      <Scroll resetKey={shown}>
        <Card>
          <Profile brief={brief} ceilingFt={journey.limits.maxAltitudeFt} aircraft={progress && live.altFt != null ? { alongNm: progress.alongNm, altFt: live.altFt } : null} />
          <Stats>
            <Stat label="Cruise" value={num(cruise.suggestedFt)} unit="ft" />
            <Stat label="Highest ground" value={num(cruise.highestGroundFt)} unit="ft" />
            <Stat label="Distance" value={String(Math.round(brief.totalNm))} unit="nm" />
            <Stat label="Course" value={deg(cruise.courseDeg)} unit={cruise.magnetic ? 'mag' : 'true'} />
          </Stats>
        </Card>
        {shown === 'checkpoints' && (
          <Card title="Checkpoints" aside="course, heading, distance, time">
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
        )}
        {shown === 'radio' && (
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
        {shown === 'cruise' && (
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
        )}
      </Scroll>
    </Picker>
  )
}

/** Either end of the leg: runways, pattern and the field's weather. */
export function AirportsScreen({ leg, brief }: { leg: Leg; brief: LegBrief | null }) {
  const [end, setEnd] = useState<'departure' | 'arrival'>('departure')
  const card = brief ? brief[end] : null
  return (
    <Picker
      items={[
        { key: 'departure', label: leg.from.ident, sub: 'Departure' },
        { key: 'arrival', label: leg.to.ident, sub: 'Arrival' }
      ]}
      picked={end}
      onPick={setEnd}
    >
      <Scroll resetKey={end}>
        {!brief ? (
          <Empty>Getting the airport.</Empty>
        ) : !card ? (
          <Empty>Nothing on record for this airport.</Empty>
        ) : (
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
        )}
      </Scroll>
    </Picker>
  )
}

/** The altimeter where the aircraft is, and each end's report. */
export function WeatherScreen({ leg, brief, here, connected }: { leg: Leg | null; brief: LegBrief | null; here: WeatherNear | null; connected: boolean }) {
  const [spot, setSpot] = useState<'here' | 'departure' | 'arrival'>('here')
  const near = spot === 'here' ? here : (brief?.[spot]?.weather ?? null)
  const items: { key: 'here' | 'departure' | 'arrival'; label: string; sub?: string }[] = [
    { key: 'here', label: 'Here', sub: here ? here.weather.ident : undefined },
    ...(leg
      ? [
          { key: 'departure' as const, label: leg.from.ident, sub: 'Departure' },
          { key: 'arrival' as const, label: leg.to.ident, sub: 'Arrival' }
        ]
      : [])
  ]
  return (
    <Picker items={items} picked={spot} onPick={setSpot}>
      <Scroll resetKey={spot}>
        {near ? (
          <Card title={near.weather.ident} aside={near.weather.name}>
            <Report near={near} ident={spot === 'here' ? undefined : spot === 'departure' ? leg?.from.ident : leg?.to.ident} />
          </Card>
        ) : (
          <Empty>{spot === 'here' && !connected ? 'Shows once the sim is running.' : 'No report nearby.'}</Empty>
        )}
      </Scroll>
    </Picker>
  )
}

/** The whole Journey as a list of legs. Tapping one shows it on the Route and Airports tabs. */
export function JourneyScreen({ journey, viewedId, onView }: { journey: Journey; viewedId: string; onView: (legId: string) => void }) {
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
            <button
              key={leg.id}
              type="button"
              className={`t-item${leg.status === 'flown' ? ' done' : ''}${leg.id === viewedId ? ' on' : ''}`}
              disabled={leg.status === 'flown'}
              onClick={() => onView(leg.id)}
            >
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
