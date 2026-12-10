import { Component, type ReactNode, useEffect, useRef, useState } from 'react'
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

/** Plain XMLHttpRequest: the sim's built-in browser is old, and this is the one request style sure to be there. */
function call(method: string, args: unknown[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', `${DESKTOP}/call`)
    request.setRequestHeader('content-type', 'application/json')
    request.timeout = 15_000
    request.onload = () => {
      try {
        const answer = JSON.parse(request.responseText) as { result?: unknown; error?: string }
        if (request.status === 200) resolve(answer.result)
        else reject(new Error(answer.error ?? `The desktop app answered ${request.status}.`))
      } catch {
        reject(new Error(`The desktop app answered ${request.status} with something unreadable.`))
      }
    }
    request.onerror = () => reject(new Error('no answer from the desktop app'))
    request.ontimeout = () => reject(new Error('the desktop app took too long'))
    request.send(JSON.stringify({ method, args }))
  })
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

  // The sim's browser does not scroll by itself: the wheel, a drag and two buttons all move the screen.
  const screen = useRef<HTMLElement>(null)
  const [fonts, setFonts] = useState('')
  useEffect(() => {
    const element = screen.current
    if (!element) return
    const heading = element.querySelector('h2, h1')
    setFonts(`text font ${getComputedStyle(element).fontFamily}${heading ? ` · heading font ${getComputedStyle(heading).fontFamily}` : ''}`)
    let from: { y: number; top: number } | null = null
    const wheel = (event: WheelEvent) => {
      element.scrollTop += event.deltaY
    }
    const down = (event: MouseEvent) => {
      from = { y: event.clientY, top: element.scrollTop }
    }
    const move = (event: MouseEvent) => {
      if (from) element.scrollTop = from.top - (event.clientY - from.y)
    }
    const up = () => {
      from = null
    }
    element.addEventListener('wheel', wheel)
    element.addEventListener('mousedown', down)
    element.addEventListener('mousemove', move)
    element.addEventListener('mouseup', up)
    element.addEventListener('mouseleave', up)
    return () => {
      element.removeEventListener('wheel', wheel)
      element.removeEventListener('mousedown', down)
      element.removeEventListener('mousemove', move)
      element.removeEventListener('mouseup', up)
      element.removeEventListener('mouseleave', up)
    }
  }, [journeys === null])
  const page = (direction: number) => {
    if (screen.current) screen.current.scrollTop += direction * screen.current.clientHeight * 0.8
  }

  const journey = journeys ? currentJourney(journeys) : null
  const leg = journey ? (progressOf(journey).next ?? null) : null
  const mode = homeMode(live, leg)

  return (
    <main className="tablet" ref={screen}>
      <p className="muted tablet-facts">
        Spike facts · page {location.origin} · {navigator.userAgent} · desktop app {problem ? 'not answering' : journeys ? 'answering' : 'not asked yet'} · {fonts} ·
        characters: dot [·] degree [°] arrow [→] dash [—] · number {(12345.6).toLocaleString()}
      </p>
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
      <div className="tablet-scroll">
        <button type="button" onClick={() => page(-1)}>
          Up
        </button>
        <button type="button" onClick={() => page(1)}>
          Down
        </button>
      </div>
    </main>
  )
}

/** A screen that fails says so on the tablet, where there is no console to look at. */
class Guard extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null }
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error) }
  }
  render() {
    return this.state.error ? <pre className="error tablet-facts">Journeys hit a problem on the tablet: {this.state.error}</pre> : this.props.children
  }
}

/** Puts the tablet screen into an element. The in-sim app calls this once its own page is on screen. */
export function mountJourneys(element: HTMLElement): () => void {
  element.classList.add('journeys-efb')
  const root = createRoot(element)
  root.render(
    <Guard>
      <Tablet />
    </Guard>
  )
  return () => root.unmount()
}

;(window as unknown as { mountJourneys: typeof mountJourneys }).mountJourneys = mountJourneys
// In a plain browser page, start right away.
const standIn = document.getElementById('journeys-tablet')
if (standIn) mountJourneys(standIn)
