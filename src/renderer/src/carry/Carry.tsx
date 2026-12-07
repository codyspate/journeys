import { useCallback, useEffect, useState } from 'react'
import {
  type Capacity,
  type CarryView,
  type ComfortLine,
  type FlightReport,
  JOB_KINDS,
  type Job,
  NATURE_MINDS,
  NATURES,
  type OfferView,
  type PartyStatus,
  type PartyView,
  type PayloadReport,
  type PayloadRow
} from '../../../shared/carry'
import { formatMoney } from '../../../shared/money'
import { TUNING } from '../../../core/carry/tuning'
import { errorText } from '../errors'
import { Books } from './Books'
import { OffersMap } from './OffersMap'

const n = (value: number) => Math.round(value).toLocaleString('en-US')

/** What a party is, in words. */
/** What the sim said the aircraft carries, and which parts still come from the kind of aircraft. */
function capacityText(capacity: Capacity): string {
  const seats = capacity.seats === null ? null : `${capacity.seats} passenger seat${capacity.seats === 1 ? '' : 's'}`
  const load = capacity.maxPayloadLb === null ? null : `${n(capacity.maxPayloadLb)} lb besides the pilot, with the fuel it had on board`
  const read = [seats, load].filter(Boolean).join(' and ')
  const missing = capacity.seats === null ? " Its payload stations don't say how many seats it has, so that comes from the kind of aircraft." : capacity.maxPayloadLb === null ? " The sim's weights for it didn't add up, so the load comes from the kind of aircraft." : ''
  return `Read from the sim: ${read}.${missing}`
}

export function loadText(job: Job): string {
  if (job.passengers > 0) return `${job.passengers} passenger${job.passengers === 1 ? '' : 's'}, about ${n(job.passengers * TUNING.jobs.passengerLb)} lb with bags`
  return `${n(job.cargoLb)} lb of cargo`
}

/** How long until a time, or how long since, in words. */
export function untilText(time: number, now = Date.now()): string {
  const minutes = Math.round(Math.abs(time - now) / 60_000)
  const amount = minutes < 90 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} days`
  return time >= now ? `in ${amount}` : `${amount} ago`
}

const STATUS: Record<PartyStatus, string> = {
  open: 'With you',
  delivered: 'Delivered',
  'let-off': 'Let off nearby',
  stranded: 'Left short of where they were going',
  'gave-up': 'Never flown'
}

const points = (value: number) => `${value > 0 ? '+' : '−'}${Math.abs(value)}`

function Route({ job, fromName, toName }: { job: Job; fromName: string; toName: string }) {
  return (
    <>
      <div className="history-line">
        <strong>
          {job.from} to {job.to}
        </strong>
        <span className="tag">{JOB_KINDS[job.kind]}</span>
        <span className="tag">{NATURES[job.nature]}</span>
        {job.urgent && <span className="tag">Urgent</span>}
        <span className="muted">{n(job.distanceNm)} nm</span>
        <span className="job-pay">{formatMoney(job.payCents)}</span>
      </div>
      <p className="muted">
        {fromName} to {toName}
      </p>
    </>
  )
}

function Comfort({ value }: { value: number }) {
  return <span className={value < TUNING.fare.fullAt ? 'comfort low' : 'comfort'}>Comfort {n(value)} out of 100</span>
}

function ComfortLines({ lines }: { lines: ComfortLine[] }) {
  if (lines.length === 0) return null
  return (
    <table className="books-table">
      <tbody>
        {lines.map((line, index) => (
          <tr key={index}>
            <td className="muted">{line.label}</td>
            <td className="amount muted">{points(line.points)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** One flight's report: what it cost and earned, how it went for each party, and how it was flown. */
export function Report({ report }: { report: FlightReport }) {
  const total = report.lines.reduce((sum, line) => sum + line.amountCents, 0)
  return (
    <li>
      <div className="history-line">
        <strong>
          {report.from && report.to ? `${report.from} to ${report.to}` : 'Flight'} on {new Date(report.at).toLocaleString()}
        </strong>
      </div>
      {report.parties.map((party) => (
        <div key={party.partyId}>
          <p>
            <strong>{party.summary}</strong>:{' '}
            {party.outcome === 'delivered'
              ? `delivered, and paid ${formatMoney(party.fareCents ?? 0)}.`
              : party.outcome === 'aboard'
                ? 'still with you.'
                : 'not carried on this flight.'}{' '}
            {party.outcome !== 'not-carried' && <Comfort value={party.comfort} />}
          </p>
          <ComfortLines lines={party.comfortLines} />
          {party.notes.map((note, index) => (
            <p key={index} className="muted">
              {note}
            </p>
          ))}
          {party.reputationDelta !== undefined && party.reputationDelta !== 0 && (
            <p className="muted">
              {party.reputationDelta > 0 ? 'You are a little better known where they came from and where they went.' : 'Your name suffered a little where they came from and where they went.'}
            </p>
          )}
        </div>
      ))}
      {report.lines.length > 0 && (
        <table className="books-table">
          <tbody>
            {report.lines.map((line, index) => (
              <tr key={index}>
                <td>{line.label}</td>
                <td className="amount">{formatMoney(line.amountCents)}</td>
              </tr>
            ))}
            <tr className="total">
              <th scope="row">{total < 0 ? 'Cost of this flight' : 'Made on this flight'}</th>
              <td className="amount">{formatMoney(total)}</td>
            </tr>
          </tbody>
        </table>
      )}
      {report.procedures && (
        <>
          <p>
            Flown by the book: {report.procedures.score} out of 100.
            {report.procedures.lines.length === 0 ? ' Nothing was missed.' : ''}
          </p>
          {report.procedures.lines.length > 0 && (
            <table className="books-table">
              <tbody>
                {report.procedures.lines.map((line, index) => (
                  <tr key={index}>
                    <td className="muted">{line.message}</td>
                    <td className="amount muted">{line.points === 0 ? 'Noted' : points(line.points)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {report.procedures.notCounted > 0 && (
            <p className="muted">
              {report.procedures.notCounted} {report.procedures.notCounted === 1 ? 'check was' : 'checks were'} left out, because this aircraft doesn't have what{' '}
              {report.procedures.notCounted === 1 ? 'it looks' : 'they look'} at or the sim didn't report it. Nothing is taken off for those.
            </p>
          )}
        </>
      )}
      {report.notes.map((note, index) => (
        <p key={index} className="muted">
          {note}
        </p>
      ))}
    </li>
  )
}

const ROW_STATUS: Record<PayloadRow['status'], string> = {
  set: 'Set',
  unchanged: 'Already right',
  mismatch: "Didn't take it",
  unavailable: 'No reading',
  // Only shown after loading: a station that belongs to the aircraft, such as oil or oxygen.
  read: 'Left as it is'
}

/** What the sim reads back after loading or checking, station by station. */
export function LoadReport({ report }: { report: PayloadReport }) {
  return (
    <div className="load-report" role="status">
      <p className={report.enough === false ? 'error' : undefined}>{report.summary}</p>
      {report.notes.map((note, index) => (
        <p key={index} className="muted">
          {note}
        </p>
      ))}
      {report.rows.length > 0 && (
        <table className="books-table">
          <thead>
            <tr className="group">
              <th>Station</th>
              {report.wrote && <th className="amount">Asked for</th>}
              <th className="amount">In the sim</th>
              {report.wrote && <th className="amount" />}
            </tr>
          </thead>
          <tbody>
            {report.rows.map((row) => (
              <tr key={row.index}>
                <td>{row.name}</td>
                {report.wrote && <td className="amount">{row.targetLb === null ? '' : `${n(row.targetLb)} lb`}</td>}
                <td className="amount">{row.actualLb === null ? 'None' : `${n(Math.round(row.actualLb))} lb`}</td>
                {report.wrote && <td className="amount muted">{ROW_STATUS[row.status]}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

/** One party taken and not yet finished with. Also shown on Home. */
/** The Journey leaving from where the party is: whether their destination is a stop on it, and how to make it one. */
interface PartyJourney {
  name: string
  onRoute: boolean
  /** The stop before theirs, when theirs isn't the next one. */
  after: string | null
  onAdd: () => void
}

export function OpenParty({
  entry,
  onLetOff,
  hot = false,
  onHover,
  journey
}: {
  entry: PartyView
  onLetOff?: () => void
  hot?: boolean
  onHover?: (id: string | null) => void
  journey?: PartyJourney
}) {
  const { party } = entry
  const { job } = party
  const [confirming, setConfirming] = useState(false)
  const late = job.dueBy < Date.now()
  const where = party.at === job.from && !party.flown ? `Waiting at ${party.at || 'the aircraft'}` : `With you at ${party.at || 'a place away from any airport'}`
  return (
    <div id={`carry-${party.id}`} className={hot ? 'card job-card hot' : 'card job-card'} onMouseEnter={() => onHover?.(party.id)} onMouseLeave={() => onHover?.(null)}>
      <p className="eyebrow">
        {where}, for {entry.aircraftName}
      </p>
      <Route job={job} fromName={entry.fromName} toName={entry.toName} />
      <p>{job.reason}</p>
      <p>
        {loadText(job)}. {late ? `Needed there ${untilText(job.dueBy)}.` : `Needed there ${untilText(job.dueBy)}.`} {party.flown && <Comfort value={party.comfort} />}
      </p>
      <p className="muted">{NATURE_MINDS[job.nature]}</p>
      {!entry.withAircraft && <p className="muted">{entry.aircraftName} isn't where they are. They wait at {party.at || 'that spot'} until it comes back for them.</p>}
      {journey && job.to !== party.at && journey.onRoute && (
        <p className="muted">
          {journey.after ? `${job.to} is a stop on ${journey.name}, after ${journey.after}.` : `${job.to} is the next stop of ${journey.name}.`}
        </p>
      )}
      {journey && job.to !== party.at && !journey.onRoute && (
        <div className="card-actions">
          <button className="secondary" onClick={journey.onAdd}>
            Add {job.to} as a stop on {journey.name}
          </button>
        </div>
      )}
      {entry.letOff && onLetOff && (
        <>
          {!confirming && (
            <div className="card-actions">
              <button className="secondary" onClick={() => setConfirming(true)}>
                {entry.letOff.label}
              </button>
            </div>
          )}
          {confirming && (
            <>
              <p>{entry.letOff.text}</p>
              <div className="card-actions">
                <button
                  onClick={() => {
                    setConfirming(false)
                    onLetOff()
                  }}
                >
                  {entry.letOff.label}
                </button>
                <button className="secondary" onClick={() => setConfirming(false)}>
                  Keep {job.passengers > 0 ? 'them' : 'it'} with you
                </button>
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}

/** One offer, as it reads in the list and in its card on the map. */
function OfferBody({ offer, view, onTake }: { offer: OfferView; view: CarryView; onTake: () => void }) {
  const { job } = offer
  return (
    <>
      <div className="offer-top">
        <strong>To {job.to}</strong>
        <span className="job-pay">{formatMoney(job.payCents)}</span>
      </div>
      <p className="muted">
        {offer.toName}
        {offer.onwardName ? `, on the way to ${offer.onwardName}` : ''}
      </p>
      <div className="chips">
        <span className="chip">{NATURES[job.nature]}</span>
        {job.urgent && <span className="chip urgent">Urgent</span>}
        <span className="chip">{n(job.distanceNm)} nm</span>
        <span className="chip">Needed {untilText(job.dueBy)}</span>
      </div>
      <p className="reason">{job.reason}</p>
      <p>{loadText(job)}.</p>
      <p className="muted">
        {NATURE_MINDS[job.nature]}
        {view.nextStop && offer.offRouteNm !== null
          ? offer.offRouteNm <= TUNING.settlement.atAirportNm
            ? ` This is the next stop of ${view.nextStop.journeyName}.`
            : ` ${job.to} is ${n(offer.offRouteNm)} nm from ${view.nextStop.ident}, the next stop of ${view.nextStop.journeyName}.`
          : ''}
      </p>
      {offer.blocked.map((reason, index) => (
        <p key={index} className="blocked">
          {reason}
        </p>
      ))}
      {offer.blocked.length === 0 && (
        <div className="card-actions">
          <button onClick={onTake}>Take {job.passengers > 0 ? 'them' : 'it'} along</button>
        </div>
      )}
    </>
  )
}

function Offer({ offer, view, hot, onHover, onTake }: { offer: OfferView; view: CarryView; hot: boolean; onHover: (id: string | null) => void; onTake: () => void }) {
  const { job } = offer
  return (
    <li
      id={`carry-${job.id}`}
      className={`offer${offer.blocked.length > 0 ? ' blocked-offer' : ''}${hot ? ' hot' : ''}`}
      onMouseEnter={() => onHover(job.id)}
      onMouseLeave={() => onHover(null)}
    >
      <OfferBody offer={offer} view={view} onTake={onTake} />
    </li>
  )
}

/** The pilot's weight: one number, used for every aircraft and flight. */
function PilotWeight({ current, onSave }: { current: number; onSave: (pilotLb: number) => void }) {
  const [value, setValue] = useState(String(current))
  const [lightest, heaviest] = TUNING.settlement.pilotLbRange
  return (
    <section aria-label="Pilot weight">
      <h3>Pilot weight</h3>
      <p className="muted">
        What you weigh as the pilot, in every aircraft. Loading an aircraft sets the pilot's seat to this, and a load is whatever is on board
        besides fuel and this weight.
      </p>
      <div className="row">
        <label className="field">
          <span>Pounds</span>
          <input type="number" min={lightest} max={heaviest} value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
      </div>
      <div className="card-actions">
        <button className="secondary" disabled={Number(value) === current} onClick={() => onSave(Number(value))}>
          Save
        </button>
      </div>
    </section>
  )
}

const FITS_ONLY = 'carry.offers.fitsOnly'
type Section = 'here' | 'record'

/** The Passengers & cargo tab: who is going where from the aircraft's airport, who is with you, and how flights went. */
export function Carry() {
  const [view, setView] = useState<CarryView | null>(null)
  const [key, setKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [section, setSection] = useState<Section>('here')
  const [fitsOnly, setFitsOnly] = useState(() => localStorage.getItem(FITS_ONLY) !== 'no')
  const [load, setLoad] = useState<PayloadReport | null>(null)
  // The offer or party the pointer is on, in the list or on the map, so each can show the other.
  const [hot, setHot] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(() => {
    window.journeys.carryView(key).then((next) => next && setView(next), (e) => setError(errorText(e)))
  }, [key])
  useEffect(() => {
    refresh()
    return window.journeys.onCarryChanged(refresh)
  }, [refresh])

  const act = async (work: () => Promise<CarryView>) => {
    setError(null)
    try {
      setView(await work())
    } catch (e) {
      setError(errorText(e))
    }
  }
  const runLoad = async (work: () => Promise<PayloadReport>) => {
    setError(null)
    setBusy(true)
    try {
      setLoad(await work())
    } catch (e) {
      setLoad(null)
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  if (!view) return error ? <p className="error" role="alert">{error}</p> : null
  const selected = view.selected
  const withIt = selected ? view.parties.filter((entry) => entry.party.airframeKey === selected.key && entry.withAircraft) : []
  const elsewhere = view.parties.filter((entry) => !withIt.includes(entry))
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
  const shown = fitsOnly ? view.offers.filter((offer) => offer.fits) : view.offers
  const hidden = view.offers.length - shown.length

  return (
    <section className="page-shell carry">
      <div className={section === 'here' ? 'split even' : 'split solo'}>
      <div className="split-main">
      <nav className="segmented" aria-label="Passengers and cargo sections">
        <button className={section === 'here' ? 'active' : ''} onClick={() => setSection('here')}>
          Who's going where
        </button>
        <button className={section === 'record' ? 'active' : ''} onClick={() => setSection('record')}>
          The record
        </button>
      </nav>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {section === 'record' && (
        <div className="carry-record">
          <Books />
          <PilotWeight key={view.pilotLb} current={view.pilotLb} onSave={(pilotLb) => void act(() => window.journeys.setPilotWeight(pilotLb, selected?.key))} />
        </div>
      )}

      {section === 'here' && (
        <div className="carry-layout">
          <div className="carry-side">
          {view.aircraft.length === 0 && <p>Your Hangar is empty. Fly an aircraft once and it appears here, with whoever is waiting where you park it.</p>}
          {selected && (
            <div className="card">
              <div className="fields">
                <label className="field">
                  <span>Aircraft</span>
                  <select
                    value={selected.key}
                    onChange={(e) => {
                      setLoad(null)
                      setKey(e.target.value)
                    }}
                  >
                    {view.aircraft.map((aircraft) => (
                      <option key={aircraft.key} value={aircraft.key}>
                        {aircraft.name}
                        {aircraft.location ? `, at ${aircraft.location}` : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Kind of aircraft</span>
                  <select value={selected.typeId ?? ''} onChange={(e) => e.target.value && void act(() => window.journeys.setCarryType(selected.key, e.target.value))}>
                    {!selected.typeId && <option value="">Choose one</option>}
                    {view.types.map((type) => (
                      <option key={type.id} value={type.id}>
                        {type.name}: {type.seats} {type.seats === 1 ? 'seat' : 'seats'}, {n(type.maxPayloadLb)} lb
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {!selected.typeId &&
                (selected.capacity?.maxPayloadLb != null ? (
                  <p className="muted">Choose the kind closest to this aircraft and Journeys will also check how far it goes and what runway it needs.</p>
                ) : (
                  <p className="muted">Choose the kind closest to this aircraft. It tells Journeys how many seats and how much load to offer for.</p>
                ))}
              <details className="aircraft-notes">
              <summary>How Journeys knows what it can carry</summary>
              {selected.typeGuessed && (
                <p className="muted">
                  Journeys took this to be a {selected.typeName} from its name. Change it if that's wrong: it decides {selected.capacity ? 'how far it goes and what runway it needs' : 'what fits'}.
                </p>
              )}
              {selected.capacity ? (
                <p className="muted">{capacityText(selected.capacity)}</p>
              ) : (
                <p className="muted">Seats and load come from the kind of aircraft for now. Journeys reads them from the sim the next time this aircraft is loaded and parked.</p>
              )}
              </details>
              <div className="summary-numbers">
                <span>
                  <strong>{formatMoney(view.balanceCents)}</strong>
                  <span className="muted">Balance</span>
                </span>
                {view.here && (
                  <span>
                    <strong>
                      {view.here.reputation}
                      <small className="muted"> / 100</small>
                    </strong>
                    <span className="muted">How well you're known at {view.here.ident}</span>
                  </span>
                )}
                {view.room && (
                  <span>
                    <strong>
                      {Math.max(0, view.room.seats)} {view.room.seats === 1 ? 'seat' : 'seats'}
                      <small className="muted"> · {n(Math.max(0, view.room.payloadLb))} lb</small>
                    </strong>
                    <span className="muted">Still free</span>
                  </span>
                )}
              </div>
            </div>
          )}

          {withIt.length > 0 && selected && (
            <section aria-label="With this aircraft">
              <h3>With {selected.name}</h3>
              {withIt.map((entry) => (
                <OpenParty
                  key={entry.party.id}
                  entry={entry}
                  hot={hot === entry.party.id}
                  onHover={setHot}
                  onLetOff={() => void act(() => window.journeys.letPartyOff(entry.party.id, selected.key))}
                  journey={journeyFor(entry)}
                />
              ))}
              <p className="muted">
                Loading sets the passenger and cargo weights in the sim for you, with the aircraft parked. Some aircraft manage their own load
                and won't take it: load those in the sim, then check the load here. Everyone with the aircraft goes on its next flight.
              </p>
              <div className="card-actions">
                <button disabled={busy} onClick={() => void runLoad(() => window.journeys.loadParties(selected.key))}>
                  Load the aircraft
                </button>
                <button className="secondary" disabled={busy} onClick={() => void runLoad(() => window.journeys.checkPartyLoad(selected.key))}>
                  Check the load
                </button>
              </div>
              {load && <LoadReport report={load} />}
            </section>
          )}

          {elsewhere.length > 0 && (
            <section aria-label="Waiting elsewhere">
              <h3>Waiting elsewhere</h3>
              {elsewhere.map((entry) => (
                <OpenParty key={entry.party.id} entry={entry} onLetOff={() => void act(() => window.journeys.letPartyOff(entry.party.id, selected?.key))} />
              ))}
            </section>
          )}

          {selected && !view.here && (
            <p className="muted">
              Journeys doesn't know where {selected.name} is parked. Fly it and park at an airport, and whoever is waiting there shows up here.
            </p>
          )}
          </div>
          <div className="carry-main">
          {view.here && (
            <section aria-label={`Going from ${view.here.ident}`}>
              <div className="offers-head">
                <h3>
                  Going from {view.here.ident} <span className="muted">{view.here.name}</span>
                </h3>
                <label className="checkbox" title="Hides what needs more seats, load, range or runway than this aircraft has.">
                  <input
                    type="checkbox"
                    checked={fitsOnly}
                    onChange={(e) => {
                      setFitsOnly(e.target.checked)
                      localStorage.setItem(FITS_ONLY, e.target.checked ? 'yes' : 'no')
                    }}
                  />
                  Only what this aircraft can carry
                </label>
              </div>
              <p className="muted page-lead">
                Who and what is here today, wanting to be somewhere else. None of it is arranged around your plans, and the list changes at midnight UTC.
              </p>
              {view.offers.length === 0 && <p className="muted">Nobody else is waiting here today.</p>}
              {view.offers.length > 0 && shown.length === 0 && <p className="muted">Nothing here today that this aircraft can carry.</p>}
              <ul className="offers">
                {shown.map((offer) => (
                  <Offer key={offer.job.id} offer={offer} view={view} hot={hot === offer.job.id} onHover={setHot} onTake={() => selected && void act(() => window.journeys.takeParty(offer.job.id, selected.key))} />
                ))}
              </ul>
              {hidden > 0 && (
                <p className="muted">
                  {hidden} more {hidden === 1 ? 'needs' : 'need'} a different aircraft.
                </p>
              )}
            </section>
          )}

          {view.reports.length > 0 && (
            <section aria-label="Recent flights">
              <h3>Recent flights</h3>
              <ul className="ledger">
                {view.reports.map((report) => (
                  <Report key={report.flightId} report={report} />
                ))}
              </ul>
            </section>
          )}

          {view.history.length > 0 && (
            <section aria-label="Carried before">
              <h3>Carried before</h3>
              <ul className="ledger">
                {view.history.map((entry) => (
                  <li key={entry.party.id}>
                    <Route job={entry.party.job} fromName={entry.fromName} toName={entry.toName} />
                    <p>
                      {STATUS[entry.party.status]}
                      {entry.party.result && entry.party.result.fareCents > 0 ? `: paid ${formatMoney(entry.party.result.fareCents)}.` : '.'}{' '}
                      {entry.party.flown && <Comfort value={entry.party.comfort} />}
                    </p>
                    <p className="muted">{entry.party.job.reason}</p>
                    {entry.party.result && entry.party.result.lines.length > 1 && (
                      <table className="books-table">
                        <tbody>
                          {entry.party.result.lines.map((line, index) => (
                            <tr key={index}>
                              <td className="muted">{line.label}</td>
                              <td className="amount muted">{formatMoney(line.amountCents)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {entry.party.result?.notes.map((note, index) => (
                      <p key={index} className="muted">
                        {note}
                      </p>
                    ))}
                  </li>
                ))}
              </ul>
            </section>
          )}
          </div>
        </div>
      )}
      </div>
      {section === 'here' && (
        <aside className="split-side">
          <OffersMap
            here={view.here}
            nextStop={view.nextStop}
            offers={shown}
            parties={withIt}
            hot={hot}
            onHover={setHot}
            card={(id) => {
              const offer = shown.find((candidate) => candidate.job.id === id)
              return offer && selected ? <OfferBody offer={offer} view={view} onTake={() => void act(() => window.journeys.takeParty(offer.job.id, selected.key))} /> : null
            }}
            onPick={(id) => {
              setHot(id)
              document.getElementById(`carry-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
            }}
          />
        </aside>
      )}
      </div>
    </section>
  )
}
