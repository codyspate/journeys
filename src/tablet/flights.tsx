import type { ReactNode } from 'react'
import type { LiveSim } from '../shared/airframe'
import type { LegBrief } from '../shared/brief'
import type { Journey, Leg } from '../shared/journey'
import './flights.css'
import { Empty, feet, num, Scroll, Stat, Stats } from './ui'

/** SPIKE. The Flights page: the Journey under way as a list of flights, with the next one opened at the top. */

/** Hours and minutes as h:mm, the way ETE is written. */
const ete = (minutes: number) => {
  const total = Math.max(0, Math.round(minutes))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
/** A longer stretch of time, for the Journey's totals. */
const hm = (minutes: number) => {
  const total = Math.max(0, Math.round(minutes))
  return total < 60 ? `${total} min` : `${Math.floor(total / 60)} h ${String(total % 60).padStart(2, '0')}`
}
/** Minutes after midnight as a time of day. */
const timeOfDay = (minutes: number) => {
  const total = ((Math.round(minutes) % 1440) + 1440) % 1440
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}
const gallons = (value: number) => (value < 10 ? String(Math.round(value * 10) / 10) : num(value))
const sum = (legs: Leg[], pick: (leg: Leg) => number) => legs.reduce((total, leg) => total + pick(leg), 0)

/** What is worth knowing about a flight before flying it, as short tags. None of them stops the player. */
function flagsOf(leg: Leg, brief: LegBrief | null): string[] {
  const flags: string[] = []
  if (leg.beyondRange) flags.push('Beyond range with reserve')
  if (brief?.plan.belowReserve) flags.push('Lands below reserve')
  if (brief?.plan.overMaxGross) flags.push('Over max gross')
  if (leg.beyondSession) flags.push('Longer than your session')
  if (leg.aboveCeiling) flags.push('Terrain near your ceiling')
  if (leg.overWater) flags.push('Long water crossing')
  if (leg.belowMinimum) flags.push('Shorter than your shortest leg')
  if (leg.vorRoute === null) flags.push('No radio route, direct')
  if (leg.confidence === 'tentative') flags.push('Tentative stop')
  if (leg.pinned) flags.push('Your stop')
  return flags
}

const Arrow = () => (
  <svg className="fl-arrow" viewBox="0 0 24 12" aria-label="to">
    <path d="M0 5h17V1l7 5-7 5V7H0z" />
  </svg>
)

const Chevron = () => (
  <svg className="fl-chevron" viewBox="0 0 10 16" aria-hidden="true">
    <path d="M2 1l7 7-7 7" />
  </svg>
)

/** One value in a flight's summary strip. */
function Cell({ label, value, unit, small }: { label: string; value: string; unit?: string; small?: boolean }) {
  return (
    <div className="fl-cell">
      <span className="fl-cell-label">{label}</span>
      <span className={small ? 'fl-cell-value small' : 'fl-cell-value'}>
        {value}
        {unit && <small> {unit}</small>}
      </span>
    </div>
  )
}

/** A titled group of flights, as Upcoming and Previous are. */
function Section({ title, count, note, children }: { title: string; count: number; note?: string; children: ReactNode }) {
  return (
    <section className="fl-section">
      <header className="fl-section-head">
        <h3>{title}</h3>
        <span>{count}</span>
      </header>
      {note && <p className="fl-note">{note}</p>}
      {children}
    </section>
  )
}

/** The column heads over a list of flights. */
function Heads({ fuel }: { fuel: boolean }) {
  return (
    <div className="fl-heads">
      <span className="fl-col-num">No.</span>
      <span className="fl-col-route">Route</span>
      <span className="fl-col">DIS</span>
      <span className="fl-col">ETE</span>
      {fuel && <span className="fl-col">Fuel</span>}
      <span className="fl-col-go" />
    </div>
  )
}

/** One flight in a list. Tapping it opens its Flight Plan. */
function FlightRow({ leg, number, flown, onOpen }: { leg: Leg; number: number; flown: boolean; onOpen: () => void }) {
  return (
    <button type="button" className={flown ? 'fl-row flown' : 'fl-row'} onClick={onOpen}>
      <div className="fl-row-in">
        <span className="fl-col-num">{number}</span>
        <div className="fl-col-route">
          <strong>
            {leg.from.ident} <Arrow /> {leg.to.ident}
          </strong>
          <span className="fl-row-sub">{flown ? (leg.aircraft ?? 'Aircraft not recorded') : leg.to.name}</span>
          {!flown && (leg.confidence === 'tentative' || leg.pinned) && (
            <span className="fl-tags">
              {leg.confidence === 'tentative' && <span className="fl-tag">Tentative</span>}
              {leg.pinned && <span className="fl-tag accent">Your stop</span>}
            </span>
          )}
        </div>
        <span className="fl-col">
          {num(leg.distanceNm)}
          <small> nm</small>
        </span>
        <span className="fl-col">{ete(leg.minutes)}</span>
        {!flown && (
          <span className="fl-col">
            {gallons(leg.fuelGal)}
            <small> gal</small>
          </span>
        )}
        <span className="fl-col-go">
          <Chevron />
        </span>
      </div>
    </button>
  )
}

/**
 * The Journey's flights: its name and progress, the next flight with its figures and the two things to do with
 * it, the flights still to come, and the ones flown. Side by side when wide.
 */
export function FlightsScreen({
  wide,
  journey,
  live,
  brief,
  onOpenPlan,
  onStart,
  onManage
}: {
  wide: boolean
  journey: Journey
  live: LiveSim
  brief: LegBrief | null
  onOpenPlan: (legId: string) => void
  onStart: () => void
  onManage?: () => void
}) {
  const numberOf = (leg: Leg) => journey.legs.indexOf(leg) + 1
  const flown = journey.legs.filter((leg) => leg.status === 'flown')
  const planned = journey.legs.filter((leg) => leg.status === 'planned')
  const complete = journey.status === 'complete'
  const next: Leg | null = complete ? null : (planned[0] ?? null)
  const later = next ? planned.slice(1) : []
  const previous = flown.slice().reverse()
  const total = journey.legs.length
  const flownNm = sum(flown, (leg) => leg.distanceNm)
  const totalNm = sum(journey.legs, (leg) => leg.distanceNm)
  const leftNm = sum(planned, (leg) => leg.distanceNm)
  const part = totalNm > 0 ? Math.max(0, Math.min(100, (flownNm / totalNm) * 100)) : 0
  // The briefing is for the next flight; one still held from another flight is not used.
  const mine = brief && next && brief.legId === next.id ? brief : null
  const airborne = live.connected && live.onGround === false

  const head = (
    <div className="fl-head">
      <div className="fl-head-top">
        <div className="fl-head-main">
          <p className="fl-head-sub">{complete ? 'Journey complete' : `Flight ${Math.min(flown.length + 1, total)} of ${total}`}</p>
          <h2>{journey.name}</h2>
          <p className="fl-head-ends">
            {journey.origin.ident} <Arrow /> {journey.destination.ident}
          </p>
        </div>
        {onManage && (
          <button type="button" className="fl-manage" onClick={onManage}>
            Journeys
          </button>
        )}
      </div>
      {onManage && <p className="fl-note">Plan a new Journey, or change this one's stops and route settings, under Journeys.</p>}
      <div className="fl-progress">
        <div className="fl-bar">
          <div className="fl-bar-fill" style={{ width: `${part}%` }} />
        </div>
        <Stats>
          <Stat label="Flights flown" value={`${flown.length} of ${total}`} />
          <Stat label="Distance flown" value={`${num(flownNm)} of ${num(totalNm)}`} unit="nm" />
          <Stat label="Time in the air" value={hm(sum(flown, (leg) => leg.minutes))} />
          <Stat label="Left to fly" value={num(leftNm)} unit="nm" />
          <Stat label="Flying time left" value={hm(sum(planned, (leg) => leg.minutes))} />
          <Stat label="Flights left" value={String(planned.length)} />
        </Stats>
      </div>
    </div>
  )

  const flags = next ? flagsOf(next, mine) : []
  const nextCard = next ? (
    <section className="fl-next">
      <header className="fl-next-head">
        <h3>Next flight</h3>
        <span className={airborne ? 'fl-status good' : 'fl-status'}>{airborne ? 'In flight' : 'Planned'}</span>
      </header>
      <h2 className="fl-route">
        {next.from.ident} <Arrow /> {next.to.ident}
      </h2>
      <p className="fl-names">
        {next.from.name} to {next.to.name}
      </p>
      <p className="fl-names">
        Flight {numberOf(next)} of {total}
        {mine && mine.plan.departMin !== null ? `, departs ${timeOfDay(mine.plan.departMin)}` : ''}
      </p>
      <div className="fl-strip">
        <Cell label="Distance" value={num(mine ? mine.totalNm : next.distanceNm)} unit="nm" />
        <Cell label="Flight Fuel" value={gallons(mine ? mine.plan.flightFuelGal : next.fuelGal)} unit="gal" />
        <Cell label="ETE" value={ete(mine ? mine.plan.flightMinutes : next.minutes)} />
        {mine && mine.plan.arriveMin !== null && <Cell label="ETA" value={timeOfDay(mine.plan.arriveMin)} />}
        {mine && <Cell label="Altitude" value={feet(mine.cruise.plannedFt)} />}
        <Cell label="Aircraft" value={journey.performance.name} small />
      </div>
      {flags.length > 0 && (
        <div className="fl-tags">
          {flags.map((flag) => (
            <span key={flag} className="fl-tag">
              {flag}
            </span>
          ))}
        </div>
      )}
      <div className="fl-buttons">
        <div className="fl-button-cell">
          <button type="button" className="fl-button" onClick={() => onOpenPlan(next.id)}>
            Flight Plan
          </button>
        </div>
        <div className="fl-button-cell">
          <button type="button" className="fl-button go" onClick={onStart}>
            {airborne ? 'Go to Map' : 'Start Flight'}
          </button>
        </div>
      </div>
    </section>
  ) : (
    <section className="fl-next done">
      <h2 className="fl-done">{complete ? 'Journey complete' : 'No flights left to fly'}</h2>
      <p className="fl-names">
        {flown.length} {flown.length === 1 ? 'flight' : 'flights'}, {num(flownNm)} nm, {hm(sum(flown, (leg) => leg.minutes))} in the air
      </p>
    </section>
  )

  const upcoming = next ? (
    <Section title="Upcoming" count={later.length} note={later.length > 0 ? 'Planned in detail when each becomes the next flight.' : undefined}>
      {later.length === 0 ? (
        <Empty>The next flight is the last one.</Empty>
      ) : (
        <>
          <Heads fuel />
          {later.map((leg) => (
            <FlightRow key={leg.id} leg={leg} number={numberOf(leg)} flown={false} onOpen={() => onOpenPlan(leg.id)} />
          ))}
        </>
      )}
    </Section>
  ) : null

  const previousList = (
    <Section title="Previous" count={previous.length}>
      {previous.length === 0 ? (
        <Empty>No flights flown yet.</Empty>
      ) : (
        <>
          <Heads fuel={false} />
          {previous.map((leg) => (
            <FlightRow key={leg.id} leg={leg} number={numberOf(leg)} flown onOpen={() => onOpenPlan(leg.id)} />
          ))}
        </>
      )}
    </Section>
  )

  if (wide) {
    return (
      <div className="fl wide">
        <div className="fl-pane">
          <Scroll>
            {head}
            {nextCard}
          </Scroll>
        </div>
        <div className="fl-pane side">
          <Scroll>
            {upcoming}
            {previousList}
          </Scroll>
        </div>
      </div>
    )
  }
  return (
    <div className="fl">
      <Scroll>
        {head}
        {nextCard}
        {upcoming}
        {previousList}
      </Scroll>
    </div>
  )
}
