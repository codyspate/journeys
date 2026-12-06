import { useEffect, useState } from 'react'
import type { JobBoard } from '../../../shared/company'
import { ActiveJob, Settlement } from './Jobs'

/** How long a flight's result stays on Home after it was settled. */
const RESULT_SHOWN_MS = 30 * 60_000

/** On Home in Company mode only: the job in hand, and the result of a flight that has just been settled. */
export function HomeJob({ onOpen }: { onOpen: () => void }) {
  const [board, setBoard] = useState<JobBoard | null>(null)

  useEffect(() => {
    const load = () => void window.journeys.companyJobs().then(setBoard, () => setBoard(null))
    load()
    return window.journeys.onCompanyChanged(load)
  }, [])

  if (!board) return null
  const latest = board.settlements[0]
  const fresh = latest && Date.now() - latest.at < RESULT_SHOWN_MS ? latest : null
  // Jobs hired pilots are flying are theirs to finish, so Home shows only the player's own.
  const mine = board.active.filter((entry) => entry.job.flownBy === 'player')
  if (mine.length === 0 && !fresh) return null
  return (
    <section className="home-job">
      {fresh && (
        <div className="card">
          <p className="eyebrow">Flight settled</p>
          <ul className="ledger">
            <Settlement settlement={fresh} />
          </ul>
          <div className="card-actions">
            <button className="secondary" onClick={onOpen}>
              Open the company
            </button>
          </div>
        </div>
      )}
      {mine.map((entry) => (
        <ActiveJob key={entry.job.id} entry={entry} />
      ))}
    </section>
  )
}
