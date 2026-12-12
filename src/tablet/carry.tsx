import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { TUNING } from '../core/carry/tuning'
import {
  type Books,
  type CabinReading,
  type CarryAircraft,
  type CarryView,
  type ComfortLine,
  type FlightReport,
  type FlightsAccount,
  type IncomeStatement,
  JOB_KINDS,
  type Job,
  type JournalEntry,
  NATURE_MINDS,
  NATURES,
  type OfferView,
  type PartyStatus,
  type PartyView,
  type PayloadReport,
  type PayloadRow,
  type StatementLine
} from '../shared/carry'
import type { Journey } from '../shared/journey'
import { formatMoney } from '../shared/money'
import { errorText } from '../renderer/src/errors'
import { MoveMap } from './map'
import type { PageProps } from './page'
import { Card, Empty, Meter, num, Picker, Row, Scroll, Stat, Stats, Switch } from './ui'
import './carry.css'

/**
 * Passengers and cargo: who is going where from the aircraft's airport, who is with you,
 * how the flights went, and the money behind it. See docs/PASSENGERS_AND_CARGO.md.
 */

type Section = 'offers' | 'aboard' | 'flights' | 'books'
type Act = (work: () => Promise<CarryView>) => Promise<void>
type MapProps = Pick<PageProps, 'source' | 'live' | 'weather'>

const FITS_ONLY = 'carry.offers.fitsOnly'
/** How long a flight's report stays above the map after the flight. */
const REPORT_SHOWN_MS = 30 * 60_000
const CABIN_EVERY_MS = 10_000

const STATUS: Record<PartyStatus, string> = {
  open: 'With you',
  delivered: 'Delivered',
  'let-off': 'Let off nearby',
  stranded: 'Left short of where they were going',
  'gave-up': 'Never flown'
}

const ROW_STATUS: Record<PayloadRow['status'], string> = {
  set: 'Set',
  unchanged: 'Already right',
  mismatch: "Didn't take it",
  unavailable: 'No reading',
  // Only shown after loading: a station that belongs to the aircraft, such as oil or oxygen.
  read: 'Left as it is'
}

const points = (value: number) => `${value > 0 ? '+' : '−'}${Math.abs(value)}`
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`

/** What a party is, in a few words. */
function loadText(job: Job): string {
  if (job.passengers > 0) return `${plural(job.passengers, 'passenger')}, about ${num(job.passengers * TUNING.jobs.passengerLb)} lb with bags`
  return `${num(job.cargoLb)} lb of cargo`
}

/** How long until a time, or how long since, in words. */
function untilText(time: number, now = Date.now()): string {
  const minutes = Math.round(Math.abs(time - now) / 60_000)
  const amount = minutes < 90 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} days`
  return time >= now ? `in ${amount}` : `${amount} ago`
}

/** An amount of money, green when it came in and red when it went out. */
function Money({ cents, plain }: { cents: number; plain?: boolean }) {
  return <span className={plain ? 'cy-money' : cents < 0 ? 'cy-money out' : 'cy-money in'}>{formatMoney(cents)}</span>
}

function Tags({ job, distance }: { job: Job; distance?: boolean }) {
  return (
    <p className="cy-tags">
      <span className="cy-tag">{JOB_KINDS[job.kind]}</span>
      <span className="cy-tag">{NATURES[job.nature]}</span>
      {job.urgent && <span className="cy-tag hot">Urgent</span>}
      {distance && <span className="cy-tag">{num(job.distanceNm)} nm</span>}
    </p>
  )
}

/** Comfort out of 100, with a bar. It reads as low below what pays the whole fare. */
function Comfort({ value }: { value: number }) {
  return (
    <span className="cy-comfort">
      <span className={value < TUNING.fare.fullAt ? 'cy-low' : undefined}>{num(value)} out of 100</span>
      <Meter value={value} />
    </span>
  )
}

/** A table of labels with one amount each, and an optional total under them. */
function Amounts({ lines, total, quiet }: { lines: { label: string; value: ReactNode }[]; total?: { label: string; value: ReactNode }; quiet?: boolean }) {
  return (
    <div className={quiet ? 'cy-table quiet' : 'cy-table'}>
      {lines.map((line, index) => (
        <div key={index} className="cy-tr">
          <span className="cy-c-name">{line.label}</span>
          <span className="cy-c-num">{line.value}</span>
        </div>
      ))}
      {total && (
        <div className="cy-tr total">
          <span className="cy-c-name">{total.label}</span>
          <span className="cy-c-num">{total.value}</span>
        </div>
      )}
    </div>
  )
}

function Notes({ notes }: { notes: string[] }) {
  return (
    <>
      {notes.map((note, index) => (
        <p key={index} className="f-note">
          {note}
        </p>
      ))}
    </>
  )
}

function ErrorLine({ error }: { error: string | null }) {
  return error ? (
    <p className="f-error" role="alert">
      {error}
    </p>
  ) : null
}

function Back({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" className="cy-back" onClick={onBack}>
      Back
    </button>
  )
}

/** One line of a list to tap, with a value at its right. */
function PickRow({
  on,
  onPick,
  main,
  sub,
  side,
  sideSub,
  faded
}: {
  on: boolean
  onPick: () => void
  main: ReactNode
  sub: ReactNode
  side?: ReactNode
  sideSub?: ReactNode
  faded?: boolean
}) {
  return (
    <button type="button" className="cy-pick" aria-pressed={on} onClick={onPick}>
      <div className={`t-item${on ? ' on' : ''}${faded ? ' cy-faded' : ''}`}>
        <div className="t-item-main">
          <strong>{main}</strong>
          <span>{sub}</span>
        </div>
        <div className="t-item-side">
          {side !== undefined && <strong>{side}</strong>}
          {sideSub !== undefined && <span>{sideSub}</span>}
        </div>
      </div>
    </button>
  )
}

// ---- Offers ----

/** Which aircraft this is about, what kind it is, and what it has room for. */
function AircraftCard({ view, selected, onKey, act }: { view: CarryView; selected: CarryAircraft; onKey: (key: string) => void; act: Act }) {
  const type = view.types.find((candidate) => candidate.id === selected.typeId) ?? null
  const capacity = selected.capacity
  const seats = capacity?.seats != null ? `${capacity.seats}, read from the sim` : type ? `${type.seats}, from the kind of aircraft` : 'Not known yet'
  const load =
    capacity?.maxPayloadLb != null
      ? `${num(capacity.maxPayloadLb)} lb besides the pilot, read from the sim with the fuel it had on board`
      : type
        ? `${num(type.maxPayloadLb)} lb, from the kind of aircraft`
        : 'Not known yet'
  return (
    <Card title="Aircraft">
      <div className="f-row">
        <label className="f-field cy-field">
          <span>Aircraft</span>
          <select value={selected.key} onChange={(event) => onKey(event.target.value)}>
            {view.aircraft.map((aircraft) => (
              <option key={aircraft.key} value={aircraft.key}>
                {aircraft.name}
                {aircraft.location ? `, at ${aircraft.location}` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="f-field cy-field">
          <span>Kind of aircraft</span>
          <select value={selected.typeId ?? ''} onChange={(event) => event.target.value && void act(() => window.journeys.setCarryType(selected.key, event.target.value))}>
            {!selected.typeId && <option value="">Choose one</option>}
            {view.types.map((kind) => (
              <option key={kind.id} value={kind.id}>
                {kind.name}: {plural(kind.seats, 'seat')}, {num(kind.maxPayloadLb)} lb
              </option>
            ))}
          </select>
        </label>
      </div>
      {!selected.typeId && (
        <p className="f-note">
          {capacity?.maxPayloadLb != null
            ? 'Choose the kind closest to this aircraft and Journeys will also check how far it goes and what runway it needs.'
            : 'Choose the kind closest to this aircraft. It tells Journeys how many seats and how much load to offer for.'}
        </p>
      )}
      {selected.typeGuessed && <p className="f-note">Journeys took this to be a {selected.typeName} from its name. Change it if that's wrong.</p>}
      <Stats>
        <Stat label="Balance" value={formatMoney(view.balanceCents)} />
        {view.here && <Stat label={`Known at ${view.here.ident}`} value={String(view.here.reputation)} unit="/ 100" />}
        {view.room && <Stat label="Seats still free" value={String(Math.max(0, view.room.seats))} />}
        {view.room && <Stat label="Load still free" value={num(Math.max(0, view.room.payloadLb))} unit="lb" />}
      </Stats>
      <Row label="Seats" value={seats} />
      <Row label="Load" value={load} />
      {!capacity && <p className="f-note">Journeys reads seats and load from the sim the next time this aircraft is loaded and parked.</p>}
    </Card>
  )
}

/** One offer in full, with the button to take it. */
function OfferDetail({ offer, view, onTake }: { offer: OfferView; view: CarryView; onTake: () => void }) {
  const { job } = offer
  const next = view.nextStop
  return (
    <>
      <div className="t-leg">
        <p className="t-leg-sub">{NATURES[job.nature]}</p>
        <h2>To {job.to}</h2>
        <p className="t-leg-names">
          {offer.toName}
          {offer.onwardName ? `, on the way to ${offer.onwardName}` : ''}
        </p>
      </div>
      <Card>
        <Stats>
          <Stat label="Fare" value={formatMoney(job.payCents)} />
          <Stat label="Distance" value={num(job.distanceNm)} unit="nm" />
          <Stat label="Needed there" value={untilText(job.dueBy)} />
        </Stats>
        <Tags job={job} />
        <p className="cy-reason">{job.reason}</p>
        <Row label="Load" value={loadText(job)} />
        <Row label="What they mind" value={NATURE_MINDS[job.nature]} />
        {next && offer.offRouteNm !== null && (
          <Row
            label={next.journeyName}
            value={offer.offRouteNm <= TUNING.settlement.atAirportNm ? 'This is its next stop' : `${num(offer.offRouteNm)} nm from ${next.ident}, its next stop`}
          />
        )}
        {offer.blocked.map((reason, index) => (
          <p key={index} className="cy-blocked">
            {reason}
          </p>
        ))}
        {offer.blocked.length === 0 && (
          <button type="button" className="cy-go" onClick={onTake}>
            Take {job.passengers > 0 ? 'them' : 'it'} along
          </button>
        )}
      </Card>
    </>
  )
}

/** Today's offers where the aircraft is: a map of where they go, the list, and the picked one in full. */
function Offers({ view, wide, map, act, onKey, error }: { view: CarryView; wide: boolean; map: MapProps; act: Act; onKey: (key: string) => void; error: string | null }) {
  const [fitsOnly, setFitsOnly] = useState(() => localStorage.getItem(FITS_ONLY) !== 'no')
  const [pickedId, setPickedId] = useState<string | null>(null)
  const { selected, here } = view
  const shown = fitsOnly ? view.offers.filter((offer) => offer.fits) : view.offers
  const hidden = view.offers.length - shown.length
  // An offer that was taken, or is no longer on the list, closes by itself.
  const picked = shown.find((offer) => offer.job.id === pickedId) ?? null

  // MoveMap draws one route through its stops, so each destination is reached from here and returned from.
  const onMap = picked ? [picked] : shown
  const seen = new Set<string>()
  const stops = here
    ? onMap.flatMap((offer) => {
        if (!offer.toAt || seen.has(offer.job.to)) return []
        seen.add(offer.job.to)
        return [
          { lat: here.lat, lon: here.lon, ident: here.ident },
          { ...offer.toAt, ident: offer.job.to }
        ]
      })
    : []
  const mapStops = here && stops.length === 0 ? [{ lat: here.lat, lon: here.lon, ident: here.ident }] : stops

  const head = (
    <>
      <ErrorLine error={error} />
      {view.aircraft.length === 0 && <Empty>Your Hangar is empty. Fly an aircraft once and it appears here, with whoever is waiting where you park it.</Empty>}
      {selected && <AircraftCard view={view} selected={selected} onKey={onKey} act={act} />}
      {selected && !here && <Empty>Journeys doesn't know where {selected.name} is parked. Fly it and park at an airport, and whoever is waiting there shows up here.</Empty>}
    </>
  )
  const list = here && (
    <Card title={`Going from ${here.ident}`} aside={here.name}>
      <Switch
        label="Only what this aircraft can carry"
        on={fitsOnly}
        onChange={(on) => {
          setFitsOnly(on)
          localStorage.setItem(FITS_ONLY, on ? 'yes' : 'no')
        }}
      />
      <p className="f-note">None of it is arranged around your plans. The list changes at midnight UTC.</p>
      {view.offers.length === 0 && <Empty>Nobody else is waiting here today.</Empty>}
      {view.offers.length > 0 && shown.length === 0 && <Empty>Nothing here today that this aircraft can carry.</Empty>}
      <div className="cy-list">
        {shown.map((offer) => (
          <PickRow
            key={offer.job.id}
            on={offer.job.id === picked?.job.id}
            onPick={() => setPickedId(offer.job.id)}
            faded={offer.blocked.length > 0}
            main={`To ${offer.job.to}${offer.job.urgent ? ', urgent' : ''}`}
            sub={`${offer.toName}. ${offer.job.passengers > 0 ? plural(offer.job.passengers, 'passenger') : `${num(offer.job.cargoLb)} lb of cargo`}, ${NATURES[offer.job.nature].toLowerCase()}`}
            side={formatMoney(offer.job.payCents)}
            sideSub={`${num(offer.job.distanceNm)} nm, needed ${untilText(offer.job.dueBy)}`}
          />
        ))}
      </div>
      {hidden > 0 && (
        <p className="f-note">
          {hidden} more {hidden === 1 ? 'needs' : 'need'} a different aircraft.
        </p>
      )}
    </Card>
  )
  const detail = picked && selected && <OfferDetail offer={picked} view={view} onTake={() => void act(() => window.journeys.takeParty(picked.job.id, selected.key))} />
  const mapPane = here && (
    <div className={wide ? 'cy-map fill' : 'cy-map'} role="region" aria-label="Map of where people and cargo here want to go">
      <MoveMap leg={null} stops={mapStops} brief={null} live={map.live} source={map.source} weather={map.weather} />
    </div>
  )

  if (wide) {
    return (
      <div className="cy-split">
        <div className="cy-side">
          <Scroll>
            {head}
            {list}
          </Scroll>
        </div>
        <div className="cy-main">
          {mapPane}
          {detail && (
            <div className="cy-under">
              <Scroll resetKey={picked?.job.id}>
                <Back onBack={() => setPickedId(null)} />
                {detail}
              </Scroll>
            </div>
          )}
          {!here && <Empty>Park at an airport and whoever is waiting there shows up here.</Empty>}
        </div>
      </div>
    )
  }
  return (
    <div className="cy-column">
      {mapPane}
      <Scroll resetKey={picked?.job.id ?? 'list'}>
        {detail ? (
          <>
            <Back onBack={() => setPickedId(null)} />
            <ErrorLine error={error} />
            {detail}
          </>
        ) : (
          <>
            {head}
            {list}
          </>
        )}
      </Scroll>
    </div>
  )
}

// ---- Aboard ----

/** The Journey leaving from where the party is: whether their destination is a stop on it, and how to make it one. */
interface PartyJourney {
  name: string
  onRoute: boolean
  /** The stop before theirs, when theirs isn't the next one. */
  after: string | null
  onAdd: () => void
}

/** One party taken and not yet finished with: where they are going, how they are doing, and letting them off. */
function PartyCard({ entry, journey, onLetOff }: { entry: PartyView; journey?: PartyJourney; onLetOff?: () => void }) {
  const { party } = entry
  const { job } = party
  const [confirming, setConfirming] = useState(false)
  const where = party.at === job.from && !party.flown ? `Waiting at ${party.at || 'the aircraft'}` : `With you at ${party.at || 'a place away from any airport'}`
  return (
    <Card title={where} aside={entry.aircraftName}>
      <div className="cy-route">
        <div className="cy-route-main">
          <strong>
            {job.from} to {job.to}
          </strong>
          <span>
            {entry.fromName} to {entry.toName}
          </span>
        </div>
        <div className="cy-route-side">
          <strong>{formatMoney(job.payCents)}</strong>
          <span>{num(job.distanceNm)} nm</span>
        </div>
      </div>
      <Tags job={job} />
      <p className="cy-reason">{job.reason}</p>
      <Row label="Load" value={loadText(job)} />
      <Row label="Needed there" value={<span className={job.dueBy < Date.now() ? 'cy-low' : undefined}>{untilText(job.dueBy)}</span>} />
      {party.flown && <Row label="Comfort" value={<Comfort value={party.comfort} />} />}
      <Row label="What they mind" value={NATURE_MINDS[job.nature]} />
      {!entry.withAircraft && (
        <p className="f-note">
          {entry.aircraftName} isn't where they are. They wait at {party.at || 'that spot'} until it comes back for them.
        </p>
      )}
      {journey && job.to !== party.at && journey.onRoute && (
        <p className="f-note">{journey.after ? `${job.to} is a stop on ${journey.name}, after ${journey.after}.` : `${job.to} is the next stop of ${journey.name}.`}</p>
      )}
      {journey && job.to !== party.at && !journey.onRoute && (
        <button type="button" className="cy-btn" onClick={journey.onAdd}>
          Add {job.to} as a stop on {journey.name}
        </button>
      )}
      {entry.letOff && onLetOff && !confirming && (
        <button type="button" className="cy-btn" onClick={() => setConfirming(true)}>
          {entry.letOff.label}
        </button>
      )}
      {entry.letOff && onLetOff && confirming && (
        <div className="cy-confirm">
          <p>{entry.letOff.text}</p>
          <button
            type="button"
            className="cy-btn bad"
            onClick={() => {
              setConfirming(false)
              onLetOff()
            }}
          >
            {entry.letOff.label}
          </button>
          <button type="button" className="cy-btn" onClick={() => setConfirming(false)}>
            Keep {job.passengers > 0 ? 'them' : 'it'} with you
          </button>
        </div>
      )}
    </Card>
  )
}

/** What the sim reads back after loading or checking, station by station. */
function LoadReport({ report }: { report: PayloadReport }) {
  return (
    <div role="status">
      <p className={report.enough === false ? 'cy-summary bad' : 'cy-summary'}>{report.summary}</p>
      <Notes notes={report.notes} />
      {report.rows.length > 0 && (
        <div className="cy-table">
          <div className="cy-tr head">
            <span className="cy-c-name">Station</span>
            {report.wrote && <span className="cy-c-num">Asked for</span>}
            <span className="cy-c-num">In the sim</span>
            {report.wrote && <span className="cy-c-wide" />}
          </div>
          {report.rows.map((row) => (
            <div key={row.index} className="cy-tr">
              <span className="cy-c-name">{row.name}</span>
              {report.wrote && <span className="cy-c-num">{row.targetLb === null ? '' : `${num(row.targetLb)} lb`}</span>}
              <span className="cy-c-num">{row.actualLb === null ? 'None' : `${num(row.actualLb)} lb`}</span>
              {report.wrote && <span className={row.status === 'mismatch' ? 'cy-c-wide cy-low' : 'cy-c-wide'}>{ROW_STATUS[row.status]}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** The pilot's weight: one number, used for every aircraft and flight. */
function PilotWeight({ current, onSave }: { current: number; onSave: (pilotLb: number) => void }) {
  const [value, setValue] = useState(String(current))
  const [lightest, heaviest] = TUNING.settlement.pilotLbRange
  return (
    <Card title="Pilot weight">
      <div className="f-row">
        <label className="f-field small cy-field">
          <span>Pounds</span>
          <input type="number" min={lightest} max={heaviest} value={value} onChange={(event) => setValue(event.target.value)} />
        </label>
        <button type="button" className="cy-go cy-inline" disabled={value === '' || Number(value) === current} onClick={() => onSave(Number(value))}>
          Save
        </button>
      </div>
      <p className="f-note">What you weigh, in every aircraft. Loading sets the pilot's seat to this, and a load is whatever is on board besides fuel and this weight.</p>
    </Card>
  )
}

/** Who is with the aircraft and who waits elsewhere, loading them into the sim, and the pilot's weight. */
function Aboard({ view, act, onKey, error, onError }: { view: CarryView; act: Act; onKey: (key: string) => void; error: string | null; onError: (error: string | null) => void }) {
  const [load, setLoad] = useState<PayloadReport | null>(null)
  const [busy, setBusy] = useState(false)
  const { selected } = view
  const selectedKey = selected?.key
  useEffect(() => setLoad(null), [selectedKey])

  const withIt = selected ? view.parties.filter((entry) => entry.party.airframeKey === selected.key && entry.withAircraft) : []
  const elsewhere = view.parties.filter((entry) => !withIt.includes(entry))
  const runLoad = async (work: () => Promise<PayloadReport>) => {
    onError(null)
    setBusy(true)
    try {
      setLoad(await work())
    } catch (problem) {
      setLoad(null)
      onError(errorText(problem))
    } finally {
      setBusy(false)
    }
  }
  // Adding a stop is the player's own change to their Journey, made with the same edit as on the Journeys page.
  const journeyFor = (entry: PartyView): PartyJourney | undefined => {
    const next = view.nextStop
    if (!next || !selected) return undefined
    return {
      name: next.journeyName,
      onRoute: next.ahead.includes(entry.party.job.to),
      after: next.ahead[next.ahead.indexOf(entry.party.job.to) - 1] ?? null,
      onAdd: () =>
        void act(async () => {
          await window.journeys.editRoute(next.journeyId, { kind: 'add', ident: entry.party.job.to })
          return (await window.journeys.carryView(selected.key)) ?? view
        })
    }
  }

  return (
    <Scroll>
      <ErrorLine error={error} />
      {view.aircraft.length === 0 && <Empty>Your Hangar is empty. Fly an aircraft once and it appears here, with whoever is waiting where you park it.</Empty>}
      {selected && <AircraftCard view={view} selected={selected} onKey={onKey} act={act} />}
      {selected && view.parties.length === 0 && <Empty>Nobody is with you yet. Offers shows who is waiting where {selected.name} is parked.</Empty>}

      {selected && withIt.length > 0 && (
        <>
          <h4 className="f-head">With {selected.name}</h4>
          {withIt.map((entry) => (
            <PartyCard key={entry.party.id} entry={entry} journey={journeyFor(entry)} onLetOff={() => void act(() => window.journeys.letPartyOff(entry.party.id, selected.key))} />
          ))}
          <Card title="Load">
            <p className="f-note">
              Loading sets the passenger and cargo weights in the sim, with the aircraft parked. Some aircraft manage their own load: load those in the sim, then check the load
              here. Everyone with the aircraft goes on its next flight.
            </p>
            <button type="button" className="cy-go" disabled={busy} onClick={() => void runLoad(() => window.journeys.loadParties(selected.key))}>
              Load the aircraft
            </button>
            <button type="button" className="cy-btn" disabled={busy} onClick={() => void runLoad(() => window.journeys.checkPartyLoad(selected.key))}>
              Check the load
            </button>
            {busy && (
              <p className="cy-busy" role="status">
                Asking the sim.
              </p>
            )}
            {load && <LoadReport report={load} />}
          </Card>
        </>
      )}

      {elsewhere.length > 0 && (
        <>
          <h4 className="f-head">Waiting elsewhere</h4>
          {elsewhere.map((entry) => (
            <PartyCard key={entry.party.id} entry={entry} onLetOff={() => void act(() => window.journeys.letPartyOff(entry.party.id, selected?.key))} />
          ))}
        </>
      )}

      <PilotWeight key={view.pilotLb} current={view.pilotLb} onSave={(pilotLb) => void act(() => window.journeys.setPilotWeight(pilotLb, selected?.key))} />
    </Scroll>
  )
}

// ---- Flights ----

const reportTotal = (report: FlightReport) => report.lines.reduce((sum, line) => sum + line.amountCents, 0)
const reportRoute = (report: FlightReport) => (report.from && report.to ? `${report.from} to ${report.to}` : 'Flight')

function ComfortLines({ lines }: { lines: ComfortLine[] }) {
  if (lines.length === 0) return null
  return <Amounts quiet lines={lines.map((line) => ({ label: line.label, value: points(line.points) }))} />
}

/** One flight's report: how it went for each party, what it cost and earned, and how it was flown. */
function ReportBody({ report }: { report: FlightReport }) {
  const total = reportTotal(report)
  return (
    <>
      {report.parties.map((party) => (
        <Card key={party.partyId} title={party.summary}>
          <Row
            label="Outcome"
            strong
            value={
              party.outcome === 'delivered' ? `Delivered, paid ${formatMoney(party.fareCents ?? 0)}` : party.outcome === 'aboard' ? 'Still with you' : 'Not carried on this flight'
            }
          />
          {party.outcome !== 'not-carried' && <Row label="Comfort" value={<Comfort value={party.comfort} />} />}
          <ComfortLines lines={party.comfortLines} />
          <Notes notes={party.notes} />
          {party.reputationDelta !== undefined && party.reputationDelta !== 0 && (
            <p className="f-note">
              {party.reputationDelta > 0
                ? 'You are a little better known where they came from and where they went.'
                : 'Your name suffered a little where they came from and where they went.'}
            </p>
          )}
        </Card>
      ))}
      {report.lines.length > 0 && (
        <Card title="Money">
          <Amounts
            lines={report.lines.map((line) => ({ label: line.label, value: <Money cents={line.amountCents} plain /> }))}
            total={{ label: total < 0 ? 'Cost of this flight' : 'Made on this flight', value: <Money cents={total} /> }}
          />
        </Card>
      )}
      {report.procedures && (
        <Card title="Flown by the book">
          <Stats>
            <Stat label="Score" value={String(report.procedures.score)} unit="/ 100" />
            <Stat label="Missed" value={report.procedures.lines.length === 0 ? 'Nothing' : String(report.procedures.lines.length)} />
          </Stats>
          {report.procedures.lines.length > 0 && (
            <Amounts quiet lines={report.procedures.lines.map((line) => ({ label: line.message, value: line.points === 0 ? 'Noted' : points(line.points) }))} />
          )}
          {report.procedures.notCounted > 0 && (
            <p className="f-note">
              {report.procedures.notCounted} {report.procedures.notCounted === 1 ? 'check was' : 'checks were'} left out, because this aircraft doesn't have what{' '}
              {report.procedures.notCounted === 1 ? 'it looks' : 'they look'} at or the sim didn't report it. Nothing is taken off for those.
            </p>
          )}
        </Card>
      )}
      <Notes notes={report.notes} />
    </>
  )
}

function ReportDetail({ report }: { report: FlightReport }) {
  return (
    <>
      <div className="t-leg">
        <p className="t-leg-sub">Flight report</p>
        <h2>{reportRoute(report)}</h2>
        <p className="t-leg-names">{new Date(report.at).toLocaleString()}</p>
      </div>
      <ReportBody report={report} />
    </>
  )
}

/** A party finished with: what became of them and how the fare was worked out. */
function HistoryDetail({ entry }: { entry: PartyView }) {
  const { party } = entry
  const { job, result } = party
  return (
    <>
      <div className="t-leg">
        <p className="t-leg-sub">{STATUS[party.status]}</p>
        <h2>
          {job.from} to {job.to}
        </h2>
        <p className="t-leg-names">
          {entry.fromName} to {entry.toName}
        </p>
      </div>
      <Card>
        <Stats>
          <Stat label="Paid" value={formatMoney(result?.fareCents ?? 0)} />
          <Stat label="Fare agreed" value={formatMoney(job.payCents)} />
          <Stat label="Distance" value={num(job.distanceNm)} unit="nm" />
        </Stats>
        <Tags job={job} />
        <p className="cy-reason">{job.reason}</p>
        <Row label="Load" value={loadText(job)} />
        {party.flown && <Row label="Comfort" value={<Comfort value={party.comfort} />} />}
        {result && <Row label="Got off at" value={result.where || 'Away from any airport'} />}
        {result && result.lines.length > 1 && <Amounts quiet lines={result.lines.map((line) => ({ label: line.label, value: formatMoney(line.amountCents) }))} />}
        <Notes notes={result?.notes ?? []} />
      </Card>
    </>
  )
}

/** Recent flights and everyone carried before, each opening in full. */
function Flights({ view, wide }: { view: CarryView; wide: boolean }) {
  const [picked, setPicked] = useState<{ kind: 'report' | 'party'; id: string } | null>(null)
  const report = picked?.kind === 'report' ? (view.reports.find((candidate) => candidate.flightId === picked.id) ?? null) : null
  const past = picked?.kind === 'party' ? (view.history.find((candidate) => candidate.party.id === picked.id) ?? null) : null
  const detail = report ? <ReportDetail report={report} /> : past ? <HistoryDetail entry={past} /> : null

  const list = (
    <>
      {view.reports.length === 0 && view.history.length === 0 && <Empty>No flights with passengers or cargo yet.</Empty>}
      {view.reports.length > 0 && (
        <Card title="Recent flights">
          <div className="cy-list">
            {view.reports.map((flight) => {
              const total = reportTotal(flight)
              return (
                <PickRow
                  key={flight.flightId}
                  on={flight.flightId === report?.flightId}
                  onPick={() => setPicked({ kind: 'report', id: flight.flightId })}
                  main={reportRoute(flight)}
                  sub={new Date(flight.at).toLocaleString()}
                  side={<Money cents={total} />}
                  sideSub={flight.procedures ? `By the book ${flight.procedures.score}` : plural(flight.parties.length, 'party', 'parties')}
                />
              )
            })}
          </div>
        </Card>
      )}
      {view.history.length > 0 && (
        <Card title="Carried before">
          <div className="cy-list">
            {view.history.map((entry) => (
              <PickRow
                key={entry.party.id}
                on={entry.party.id === past?.party.id}
                onPick={() => setPicked({ kind: 'party', id: entry.party.id })}
                main={`${entry.party.job.from} to ${entry.party.job.to}`}
                sub={`${STATUS[entry.party.status]}. ${NATURES[entry.party.job.nature]}`}
                side={entry.party.result && entry.party.result.fareCents > 0 ? formatMoney(entry.party.result.fareCents) : undefined}
                sideSub={entry.party.flown ? `Comfort ${num(entry.party.comfort)}` : undefined}
              />
            ))}
          </div>
        </Card>
      )}
    </>
  )

  if (wide) {
    return (
      <div className="cy-split">
        <div className="cy-side">
          <Scroll>{list}</Scroll>
        </div>
        <div className="cy-main">
          <Scroll resetKey={picked?.id}>{detail ?? <Empty>Pick a flight or a party to see how it went.</Empty>}</Scroll>
        </div>
      </div>
    )
  }
  return (
    <Scroll resetKey={detail ? picked?.id : 'list'}>
      {detail ? (
        <>
          <Back onBack={() => setPicked(null)} />
          {detail}
        </>
      ) : (
        list
      )}
    </Scroll>
  )
}

// ---- Books ----

function StatementLines({ title, lines, empty, total, cents }: { title: string; lines: StatementLine[]; empty: string; total: string; cents: number }) {
  return (
    <>
      <h4 className="f-head">{title}</h4>
      {lines.length === 0 && <p className="f-note">{empty}</p>}
      <Amounts lines={lines.map((line) => ({ label: line.name, value: formatMoney(line.amountCents) }))} total={{ label: total, value: formatMoney(cents) }} />
    </>
  )
}

function Income({ statement }: { statement: IncomeStatement }) {
  return (
    <>
      <StatementLines title="Earned" lines={statement.revenue} empty="Nothing earned yet." total="Total earned" cents={statement.totalRevenueCents} />
      <StatementLines title="Spent" lines={statement.expenses} empty="Nothing spent yet." total="Total spent" cents={statement.totalExpensesCents} />
      <Amounts lines={[]} total={{ label: statement.netIncomeCents < 0 ? 'Loss' : 'Profit', value: <Money cents={statement.netIncomeCents} /> }} />
    </>
  )
}

function LedgerEntry({ entry, accountName }: { entry: JournalEntry; accountName: (code: string) => string }) {
  return (
    <div className="cy-entry">
      <div className="cy-route">
        <div className="cy-route-main">
          <strong>{entry.memo}</strong>
          <span>{new Date(entry.postedAt).toLocaleString()}</span>
        </div>
      </div>
      <div className="cy-table quiet">
        {entry.lines.map((line, index) => (
          <div key={index} className="cy-tr">
            <span className="cy-c-name">{accountName(line.account)}</span>
            <span className="cy-c-num">{line.amountCents > 0 ? formatMoney(line.amountCents) : ''}</span>
            <span className="cy-c-num">{line.amountCents < 0 ? formatMoney(-line.amountCents) : ''}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** The record behind the balance: what was earned and spent, and every entry behind those numbers. */
function BooksPane() {
  const [books, setBooks] = useState<Books | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [period, setPeriod] = useState<'month' | 'start'>('month')

  useEffect(() => {
    const load = () => void window.journeys.carryBooks().then(setBooks, (problem) => setError(errorText(problem)))
    load()
    return window.journeys.onCarryChanged(load)
  }, [])

  if (error) {
    return (
      <Scroll>
        <ErrorLine error={error} />
      </Scroll>
    )
  }
  if (!books) {
    return (
      <Scroll>
        <Empty>Getting the books.</Empty>
      </Scroll>
    )
  }
  const names = new Map(books.accounts.map((account) => [account.code, account.name]))
  const accountName = (code: string) => names.get(code) ?? code
  const statement = period === 'month' ? books.thisMonth : books.sinceStart

  return (
    <Scroll>
      <Card>
        <Stats>
          <Stat label="Balance" value={formatMoney(books.cashCents)} />
          <Stat label={statement.netIncomeCents < 0 ? 'Loss' : 'Profit'} value={formatMoney(statement.netIncomeCents)} />
        </Stats>
        <p className="f-note cy-after-stats">Fares in, fuel and landing fees out. Nothing here is ever needed to fly: the balance can go below zero.</p>
      </Card>
      <Card title="Earned and spent">
        <div className="cy-segs" role="group" aria-label="Period">
          <button type="button" className={period === 'month' ? 'cy-seg on' : 'cy-seg'} aria-pressed={period === 'month'} onClick={() => setPeriod('month')}>
            This month
          </button>
          <button type="button" className={period === 'start' ? 'cy-seg on' : 'cy-seg'} aria-pressed={period === 'start'} onClick={() => setPeriod('start')}>
            Since the start
          </button>
        </div>
        <Income statement={statement} />
      </Card>
      <Card title="Ledger" aside="Newest first">
        <p className="f-note">Money in on the left, money out on the right. Entries are never changed: a mistake is undone by a new entry that reverses it.</p>
        <div className="cy-table quiet">
          <div className="cy-tr head">
            <span className="cy-c-name">Account</span>
            <span className="cy-c-num">In</span>
            <span className="cy-c-num">Out</span>
          </div>
        </div>
        {books.entries.length === 0 && <Empty>No entries yet.</Empty>}
        {books.entries.map((entry) => (
          <LedgerEntry key={entry.id} entry={entry} accountName={accountName} />
        ))}
      </Card>
    </Scroll>
  )
}

// ---- The page ----

/** Passengers and cargo: today's offers where the aircraft is, who is with you, how the flights went, and the books. */
export function CarryScreen({ wide, source, live, weather }: PageProps) {
  const [view, setView] = useState<CarryView | null>(null)
  const [asked, setAsked] = useState(false)
  const [key, setKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [section, setSection] = useState<Section>('offers')

  const refresh = useCallback(() => {
    window.journeys.carryView(key).then(
      (next) => {
        setAsked(true)
        if (next) setView(next)
      },
      (problem) => {
        setAsked(true)
        setError(errorText(problem))
      }
    )
  }, [key])
  useEffect(() => {
    refresh()
    return window.journeys.onCarryChanged(refresh)
  }, [refresh])

  const act: Act = async (work) => {
    setError(null)
    try {
      setView(await work())
    } catch (problem) {
      setError(errorText(problem))
    }
  }

  if (!view) {
    return (
      <Scroll>
        <ErrorLine error={error} />
        {!error && <Empty>{asked ? 'Nothing to show yet. Turn on "Carry passengers and cargo" in Settings to see who is going where.' : 'Getting who is going where.'}</Empty>}
      </Scroll>
    )
  }
  const open = view.parties.length
  return (
    <Picker<Section>
      items={[
        { key: 'offers', label: 'Offers' },
        { key: 'aboard', label: open > 0 ? `Aboard (${open})` : 'Aboard' },
        { key: 'flights', label: 'Flights' },
        { key: 'books', label: 'Books' }
      ]}
      picked={section}
      onPick={(next) => {
        setError(null)
        setSection(next)
      }}
    >
      {section === 'offers' && <Offers view={view} wide={wide} map={{ source, live, weather }} act={act} onKey={setKey} error={error} />}
      {section === 'aboard' && <Aboard view={view} act={act} onKey={setKey} error={error} onError={setError} />}
      {section === 'flights' && <Flights view={view} wide={wide} />}
      {section === 'books' && <BooksPane />}
    </Picker>
  )
}

// ---- Above the map ----

/** Above the map in the desktop window, only with carrying on: how the cabin is doing in flight, the latest report, and who is with you. */
export function CarryHomeCard({ onOpen }: { onOpen: () => void }) {
  const [view, setView] = useState<CarryView | null>(null)
  const [cabin, setCabin] = useState<CabinReading | null>(null)

  useEffect(() => {
    const load = () => void window.journeys.carryView().then(setView, () => setView(null))
    load()
    return window.journeys.onCarryChanged(load)
  }, [])
  useEffect(() => {
    const read = () => void window.journeys.cabinReading().then(setCabin, () => setCabin(null))
    read()
    const timer = setInterval(read, CABIN_EVERY_MS)
    return () => clearInterval(timer)
  }, [])

  if (!view) return null
  const latest = view.reports[0]
  const fresh = latest && Date.now() - latest.at < REPORT_SHOWN_MS ? latest : null
  if (view.parties.length === 0 && !fresh && !cabin) return null
  const total = fresh ? reportTotal(fresh) : 0
  return (
    <Card title="Passengers and cargo" aside={cabin ? 'In the back' : fresh ? 'Flight report' : 'With you'}>
      {cabin &&
        cabin.parties.map((party) => (
          <div key={party.partyId} className="t-item">
            <div className="t-item-main">
              <strong>{party.summary}</strong>
              <span>{party.worst ?? 'Nothing bothers them'}</span>
            </div>
            <div className="t-item-side">
              <Meter value={party.comfort} />
              <span className={party.comfort < TUNING.fare.fullAt ? 'cy-low' : undefined}>Comfort {Math.round(party.comfort)}</span>
            </div>
          </div>
        ))}
      {fresh && (
        <div className="cy-home-report">
          <Stats>
            <Stat label={reportRoute(fresh)} value={formatMoney(total)} unit={total < 0 ? 'cost' : 'made'} />
            {fresh.procedures && <Stat label="Flown by the book" value={String(fresh.procedures.score)} unit="/ 100" />}
          </Stats>
          <div className="cy-after-stats">
            {fresh.parties.map((party) => (
              <div key={party.partyId} className="t-item">
                <div className="t-item-main">
                  <strong>{party.summary}</strong>
                  <span>
                    {party.outcome === 'delivered'
                      ? `Delivered, paid ${formatMoney(party.fareCents ?? 0)}`
                      : party.outcome === 'aboard'
                        ? 'Still with you'
                        : 'Not carried on this flight'}
                  </span>
                </div>
                {party.outcome !== 'not-carried' && (
                  <div className="t-item-side">
                    <Meter value={party.comfort} />
                    <span className={party.comfort < TUNING.fare.fullAt ? 'cy-low' : undefined}>Comfort {Math.round(party.comfort)}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
          <Notes notes={fresh.notes} />
        </div>
      )}
      {!cabin &&
        view.parties.map((entry) => {
          const { party } = entry
          const { job } = party
          return (
            <div key={party.id} className="t-item">
              <div className="t-item-main">
                <strong>
                  {job.from} to {job.to}
                </strong>
                <span>
                  {party.at === job.from && !party.flown ? `Waiting at ${party.at || 'the aircraft'}` : `With you at ${party.at || 'a place away from any airport'}`}, for{' '}
                  {entry.aircraftName}. {loadText(job)}
                </span>
              </div>
              <div className="t-item-side">
                <strong>{formatMoney(job.payCents)}</strong>
                <span className={job.dueBy < Date.now() ? 'cy-low' : undefined}>Needed {untilText(job.dueBy)}</span>
              </div>
            </div>
          )
        })}
      <button type="button" className="cy-btn" onClick={onOpen}>
        Open Passengers & cargo
      </button>
    </Card>
  )
}

// ---- A Journey's account ----

/** On a Journey, only with carrying on and once one of its flights was recorded that way: what it earned, what it cost, and who came along. */
export function CarryJourneyAccount({ journey }: { journey: Journey }) {
  const [account, setAccount] = useState<FlightsAccount | null>(null)
  const ids = journey.legs.flatMap((leg) => (leg.flightId ? [leg.flightId] : [])).join(',')

  useEffect(() => {
    const load = () => void window.journeys.flightsAccount(ids ? ids.split(',') : []).then(setAccount, () => setAccount(null))
    load()
    return window.journeys.onCarryChanged(load)
  }, [ids])

  if (!account || account.flights === 0) return null
  const net = account.earnedCents - account.costCents
  return (
    <Card title="Passengers and cargo" aside={`Over ${plural(account.flights, 'flight')}`}>
      <Stats>
        <Stat label={net >= 0 ? 'Has paid its way by' : 'Short of paying its way by'} value={formatMoney(Math.abs(net))} />
        <Stat label="Fares" value={formatMoney(account.earnedCents)} />
        <Stat label="Fuel and landing fees" value={formatMoney(account.costCents)} />
      </Stats>
      {account.carried.length > 0 && (
        <div className="cy-after-stats">
          {account.carried.map((party, index) => (
            <div key={index} className="t-item">
              <div className="t-item-main">
                <strong>{party.summary}</strong>
                <span>{party.reason}</span>
              </div>
              <div className="t-item-side">
                <strong>{formatMoney(party.fareCents)}</strong>
                <span>{party.status === 'delivered' ? 'Carried' : party.status === 'let-off' ? 'Let off nearby' : 'Left short'}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}
