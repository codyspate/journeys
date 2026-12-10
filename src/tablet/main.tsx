import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { LiveSim } from '../shared/airframe'
import type { Journey } from '../shared/journey'
import type { JourneysApi } from '../shared/types'
import { FlightPanel } from '../renderer/src/FlightPanel'
import { homeMode } from '../renderer/src/flightProgress'
import { currentJourney, progressOf } from '../renderer/src/homeState'
import { PreflightPanel } from '../renderer/src/PreflightPanel'
import { AltimeterHere } from '../renderer/src/Weather'
import '../renderer/src/styles.css'
import './tablet.css'

/**
 * SPIKE. The desktop app's own screens, running outside Electron: in the sim's tablet, or in a browser. The screens
 * call `window.journeys` as they always do; here those calls go to the running desktop app over localhost.
 */
const DESKTOP = 'http://127.0.0.1:19741'
const CALLS = ['liveSim', 'listJourneys', 'legBrief', 'weatherHere', 'airportWeather', 'getSettings'] as const

async function call(method: string, args: unknown[]): Promise<unknown> {
  const response = await fetch(`${DESKTOP}/call`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method, args }) })
  const answer = (await response.json()) as { result?: unknown; error?: string }
  if (!response.ok) throw new Error(answer.error ?? `The desktop app answered ${response.status}.`)
  return answer.result
}

const api: Record<string, unknown> = {}
for (const method of CALLS) api[method] = (...args: unknown[]) => call(method, args)
;(window as unknown as { journeys: Partial<JourneysApi> }).journeys = api as Partial<JourneysApi>

const OFFLINE = { connected: false, lat: null, lon: null, onGround: null, flightId: null } as unknown as LiveSim

function Tablet() {
  const [live, setLive] = useState<LiveSim>(OFFLINE)
  const [journeys, setJourneys] = useState<Journey[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    const load = () =>
      Promise.all([window.journeys.liveSim(), window.journeys.listJourneys()]).then(
        ([nextLive, nextJourneys]) => {
          if (!current) return
          setLive(nextLive)
          setJourneys(nextJourneys)
          setProblem(null)
        },
        (error) => current && setProblem(error instanceof Error ? error.message : String(error))
      )
    void load()
    const timer = setInterval(load, 2000)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [])

  const journey = journeys ? currentJourney(journeys) : null
  const leg = journey ? (progressOf(journey).next ?? null) : null
  const mode = homeMode(live, leg)

  return (
    <main className="tablet">
      <p className="eyebrow">Journeys · {live.connected ? 'connected to the sim' : 'the desktop app is waiting for the sim'}</p>
      {problem && (
        <p className="error" role="alert">
          Journeys on your desktop isn't answering. Start it, then this fills in. ({problem})
        </p>
      )}
      <AltimeterHere connected={live.connected} />
      {mode === 'flying' ? (
        <FlightPanel journey={journey} leg={leg} live={live} reach={null} descent={null} onDescentChange={() => {}} onAcceptReach={() => {}} />
      ) : journey && leg ? (
        <PreflightPanel journey={journey} leg={leg} aircraftName={live.aircraftName ?? null} descent={null} onDescentChange={() => {}} onOpenJourney={() => {}} />
      ) : (
        journeys && <p className="muted">No Journey is under way. Plan one in Journeys on your desktop.</p>
      )}
    </main>
  )
}

/** Puts the tablet screen into an element. The in-sim app calls this once its own page is on screen. */
export function mountJourneys(element: HTMLElement): () => void {
  const root = createRoot(element)
  root.render(<Tablet />)
  return () => root.unmount()
}

;(window as unknown as { mountJourneys: typeof mountJourneys }).mountJourneys = mountJourneys
// In a plain browser page, start right away.
const standIn = document.getElementById('journeys-tablet')
if (standIn) mountJourneys(standIn)
