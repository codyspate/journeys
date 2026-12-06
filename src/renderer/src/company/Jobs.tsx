import { useCallback, useEffect, useState } from 'react'
import { type BoardJob, type FlightSettlement, JOB_KINDS, type Job, type JobBoard, type PayloadReport, type PayloadRow } from '../../../shared/company'
import { formatMoney } from '../../../shared/money'
import { errorText } from '../errors'

const n = (value: number) => value.toLocaleString('en-US')

/** What a job carries, in words. */
export function loadText(job: Job): string {
  const parts: string[] = []
  if (job.passengers > 0) parts.push(`${job.passengers} passenger${job.passengers === 1 ? '' : 's'}`)
  if (job.cargoLb > 0) parts.push(`${n(job.cargoLb)} lb of cargo`)
  return parts.length > 0 ? parts.join(' and ') : 'Nothing to carry'
}

/** How long until a time, or how long since, in words. */
export function untilText(time: number, now = Date.now()): string {
  const minutes = Math.round(Math.abs(time - now) / 60_000)
  const amount = minutes < 90 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} days`
  return time >= now ? `in ${amount}` : `${amount} ago`
}

const STATUS: Record<Job['status'], string> = {
  offered: 'On offer',
  accepted: 'Accepted',
  'in-progress': 'Under way',
  completed: 'Completed',
  failed: 'Ran out of time',
  expired: 'Expired',
  abandoned: 'Given up'
}

function Route({ entry }: { entry: BoardJob }) {
  const { job } = entry
  return (
    <>
      <div className="history-line">
        <strong>
          {job.from} to {job.to}
        </strong>
        <span className="tag">{JOB_KINDS[job.kind]}</span>
        <span className="muted">{n(job.distanceNm)} nm</span>
        <span className="job-pay">{formatMoney(job.payCents)}</span>
      </div>
      <p className="muted">
        {entry.fromName} to {entry.toName}
      </p>
    </>
  )
}

/** One flight's result: every charge and payment, and what it meant for the job. */
export function Settlement({ settlement }: { settlement: FlightSettlement }) {
  const total = settlement.lines.reduce((sum, line) => sum + line.amountCents, 0)
  return (
    <li>
      <div className="history-line">
        <strong>
          {settlement.flownBy ? `${settlement.flownBy}'s flight` : 'Flight'} on {new Date(settlement.at).toLocaleString()}
        </strong>
      </div>
      {settlement.lines.length > 0 && (
        <table className="books-table">
          <tbody>
            {settlement.lines.map((line, index) => (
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
      {settlement.notes.map((note, index) => (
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
  read: ''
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

/** A job a hired pilot is flying. Nothing for the player to do but wait. */
function AwayJob({ entry }: { entry: BoardJob }) {
  const { job } = entry
  return (
    <div className="card job-card">
      <p className="eyebrow">
        {entry.pilotName ?? 'A pilot'} is flying {entry.aircraftName ?? 'it'}
      </p>
      <Route entry={entry} />
      <p>
        {job.positioning ? 'Nothing on board: bringing the aircraft home.' : `${loadText(job)}.`}
        {job.arrivesAt !== undefined ? ` Lands ${untilText(job.arrivesAt)}.` : ''}
      </p>
    </div>
  )
}

/** The job in hand, with what to do next. Also shown on Home. */
export function ActiveJob({ entry, onGiveUp }: { entry: BoardJob; onGiveUp?: () => void }) {
  const { job } = entry
  const late = job.dueBy < Date.now()
  const [report, setReport] = useState<PayloadReport | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const hasLoad = job.passengers > 0 || job.cargoLb > 0
  const run = async (work: () => Promise<PayloadReport>) => {
    setLoadError(null)
    setBusy(true)
    try {
      setReport(await work())
    } catch (e) {
      setReport(null)
      setLoadError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="card job-card">
      <p className="eyebrow">
        {job.status === 'in-progress' ? 'Job under way' : 'Job in hand'}
        {entry.aircraftName ? ` for ${entry.aircraftName}` : ''}
      </p>
      <Route entry={entry} />
      <p>
        {loadText(job)}. {late ? `Was due ${untilText(job.dueBy)}.` : `Due ${untilText(job.dueBy)}.`}
      </p>
      <p className="muted">
        {job.status === 'in-progress'
          ? `Fly on to ${job.to} and park there to finish it.`
          : `Load ${entry.aircraftName ?? 'the aircraft'}, take off from ${job.from}, then land and park at ${job.to}. A stop on the way is fine.`}
      </p>
      {hasLoad && (
        <p className="muted">
          Loading sets the passenger and cargo weights in the sim for you, with the aircraft parked. Some aircraft manage their own load and
          won't take it: load those in the sim, then check the load here.
        </p>
      )}
      <div className="card-actions">
        {hasLoad && (
          <button disabled={busy} onClick={() => void run(() => window.journeys.loadJob())}>
            Load the aircraft
          </button>
        )}
        {hasLoad && (
          <button className="secondary" disabled={busy} onClick={() => void run(() => window.journeys.checkJobLoad())}>
            Check the load
          </button>
        )}
        {onGiveUp && (
          <button className="secondary" onClick={onGiveUp}>
            Give up this job
          </button>
        )}
      </div>
      {loadError && (
        <p className="error" role="alert">
          {loadError}
        </p>
      )}
      {report && <LoadReport report={report} />}
    </div>
  )
}

const FITS_ONLY = 'company.jobs.fitsOnly'

/** The Jobs page: the jobs in hand, today's offers and what recent flights came to. */
export function Jobs({ onChanged }: { onChanged: () => void }) {
  const [board, setBoard] = useState<JobBoard | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [fitsOnly, setFitsOnly] = useState(() => localStorage.getItem(FITS_ONLY) !== 'no')

  const load = useCallback(() => {
    window.journeys.companyJobs().then((next) => next && setBoard(next), (e) => setError(errorText(e)))
  }, [])
  useEffect(() => {
    load()
    return window.journeys.onCompanyChanged(load)
  }, [load])

  const act = async (work: () => Promise<JobBoard>) => {
    setError(null)
    try {
      setBoard(await work())
      onChanged()
    } catch (e) {
      setError(errorText(e))
    }
  }

  if (!board) return error ? <p className="error" role="alert">{error}</p> : null
  // With more than one aircraft about, the button says which one takes the job.
  const fleetSize = new Set([...board.active.map((entry) => entry.job.aircraftId), ...board.airports.flatMap((airport) => airport.jobs.flatMap((entry) => entry.canFly.map((option) => option.aircraftId)))]).size
  return (
    <div className="jobs">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p className="muted">Reputation {board.reputation} out of 100. It rises with jobs finished on time, and opens up work in bigger aircraft.</p>

      {board.active
        .filter((active) => active.job.flownBy !== 'player')
        .map((active) => (
          <AwayJob key={active.job.id} entry={active} />
        ))}
      {board.active
        .filter((active) => active.job.flownBy === 'player')
        .map((active) => (
        <div key={active.job.id}>
          <ActiveJob entry={active} onGiveUp={confirming === active.job.id ? undefined : () => setConfirming(active.job.id)} />
          {confirming === active.job.id && (
            <div className="card">
              <p>Give up this job? Nothing is charged, and the company loses a little reputation.</p>
              <div className="card-actions">
                <button
                  onClick={() => {
                    setConfirming(null)
                    void act(() => window.journeys.abandonJob(active.job.id))
                  }}
                >
                  Give it up
                </button>
                <button className="secondary" onClick={() => setConfirming(null)}>
                  Keep it
                </button>
              </div>
            </div>
          )}
        </div>
      ))}

      <label className="setting">
        <input
          type="checkbox"
          checked={fitsOnly}
          onChange={(e) => {
            setFitsOnly(e.target.checked)
            localStorage.setItem(FITS_ONLY, e.target.checked ? 'yes' : 'no')
          }}
        />
        <span>
          <strong>Only jobs my aircraft can carry</strong>
          Hides work that needs more seats, load, range or runway than any aircraft in your fleet has.
        </span>
      </label>

      {board.airports.map((airport) => {
        const shown = fitsOnly ? airport.jobs.filter((entry) => entry.fits) : airport.jobs
        const hidden = airport.jobs.length - shown.length
        return (
        <section key={airport.ident} aria-label={`Jobs from ${airport.ident}`}>
          <h3>
            Jobs from {airport.ident} <span className="muted">{airport.name}</span>
          </h3>
          {airport.jobs.length === 0 && <p className="muted">Nothing more on offer here today. The board changes at midnight UTC.</p>}
          {airport.jobs.length > 0 && shown.length === 0 && <p className="muted">Nothing here today that your aircraft can carry.</p>}
          <ul className="ledger job-list">
            {shown.map((entry) => (
              <li key={entry.job.id}>
                <Route entry={entry} />
                <p>
                  {loadText(entry.job)}. Due {untilText(entry.job.dueBy)}.
                </p>
                {entry.blocked.map((reason, index) => (
                  <p key={index} className="muted blocked">
                    {reason}
                  </p>
                ))}
                {entry.canFly.length > 0 && (
                  <div className="card-actions">
                    {entry.canFly.map((option, index) => (
                      <button key={option.aircraftId} className={index > 0 ? 'secondary' : undefined} onClick={() => void act(() => window.journeys.acceptJob(entry.job.id, option.aircraftId))}>
                        {option.pilotName ? `Send ${option.pilotName} in ${option.name}` : entry.canFly.length > 1 || fleetSize > 1 ? `Accept for ${option.name}` : 'Accept'}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
          {hidden > 0 && (
            <p className="muted">
              {hidden} more {hidden === 1 ? 'job needs' : 'jobs need'} a different aircraft.
            </p>
          )}
        </section>
        )
      })}

      {board.settlements.length > 0 && (
        <section aria-label="Recent flights">
          <h3>Recent flights</h3>
          <ul className="ledger">
            {board.settlements.map((settlement) => (
              <Settlement key={settlement.flightId} settlement={settlement} />
            ))}
          </ul>
        </section>
      )}

      {board.history.length > 0 && (
        <section aria-label="Past jobs">
          <h3>Past jobs</h3>
          <ul className="ledger">
            {board.history.map((entry) => (
              <li key={entry.job.id}>
                <Route entry={entry} />
                <p>
                  {entry.job.positioning ? 'Brought home' : STATUS[entry.job.status]}
                  {entry.job.result ? `: paid ${formatMoney(entry.job.result.payoutCents)}.` : '.'}
                </p>
                {entry.job.result?.notes.map((note, index) => (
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
  )
}
