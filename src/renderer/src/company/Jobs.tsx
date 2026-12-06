import { useCallback, useEffect, useState } from 'react'
import { type BoardJob, type FlightSettlement, JOB_KINDS, type Job, type JobBoard } from '../../../shared/company'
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
        <strong>Flight on {new Date(settlement.at).toLocaleString()}</strong>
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

/** The job in hand, with what to do next. Also shown on Home. */
export function ActiveJob({ entry, onGiveUp }: { entry: BoardJob; onGiveUp?: () => void }) {
  const { job } = entry
  const late = job.dueBy < Date.now()
  return (
    <div className="card job-card">
      <p className="eyebrow">{job.status === 'in-progress' ? 'Job under way' : 'Job in hand'}</p>
      <Route entry={entry} />
      <p>
        {loadText(job)}. {late ? `Was due ${untilText(job.dueBy)}.` : `Due ${untilText(job.dueBy)}.`}
      </p>
      <p className="muted">
        {job.status === 'in-progress'
          ? `Fly on to ${job.to} and park there to finish it.`
          : `Load it in the sim, take off from ${job.from}, then land and park at ${job.to}. A stop on the way is fine.`}
      </p>
      {onGiveUp && (
        <div className="card-actions">
          <button className="secondary" onClick={onGiveUp}>
            Give up this job
          </button>
        </div>
      )}
    </div>
  )
}

/** The Jobs page: the job in hand, today's offers and what recent flights came to. */
export function Jobs({ onChanged }: { onChanged: () => void }) {
  const [board, setBoard] = useState<JobBoard | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)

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
  const active = board.active
  return (
    <div className="jobs">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p className="muted">Reputation {board.reputation} out of 100. It rises with jobs finished on time, and opens up work in bigger aircraft.</p>

      {active && (
        <>
          <ActiveJob entry={active} onGiveUp={confirming ? undefined : () => setConfirming(true)} />
          {confirming && (
            <div className="card">
              <p>Give up this job? Nothing is charged, and the company loses a little reputation.</p>
              <div className="card-actions">
                <button
                  onClick={() => {
                    setConfirming(false)
                    void act(() => window.journeys.abandonJob(active.job.id))
                  }}
                >
                  Give it up
                </button>
                <button className="secondary" onClick={() => setConfirming(false)}>
                  Keep it
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {board.airports.map((airport) => (
        <section key={airport.ident} aria-label={`Jobs from ${airport.ident}`}>
          <h3>
            Jobs from {airport.ident} <span className="muted">{airport.name}</span>
          </h3>
          {airport.jobs.length === 0 && <p className="muted">Nothing more on offer here today. The board changes at midnight UTC.</p>}
          <ul className="ledger job-list">
            {airport.jobs.map((entry) => (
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
                {entry.blocked.length === 0 && (
                  <div className="card-actions">
                    <button onClick={() => void act(() => window.journeys.acceptJob(entry.job.id))}>Accept</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}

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
                  {STATUS[entry.job.status]}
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
