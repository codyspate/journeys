import './polyfills'
import { Component, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import type { LiveSim } from '../shared/airframe'
import type { CabinReading } from '../shared/carry'
import type { Journey } from '../shared/journey'
import { EfbApp } from './app'
import type { JourneysApi } from '../shared/types'
import { currentJourney, progressOf } from '../renderer/src/homeState'

/**
 * Journeys as a tablet app: in the sim's tablet, or in a browser on another device. Its pages are its own, built for a small
 * touch screen and the sim's older browser; the data, types and flight arithmetic are the desktop app's. Calls to
 * `window.journeys` go to the running desktop app over localhost.
 */
/** On another device on the network the page itself comes from the desktop app (src/main/lan.ts), so calls go back to where it came from. */
const REMOTE = (window as unknown as { journeysRemote?: boolean }).journeysRemote === true
const DESKTOP = REMOTE ? '' : 'http://127.0.0.1:19741'
const CALLS = ['liveSim', 'listJourneys', 'legBrief', 'weatherHere', 'airportWeather', 'getSettings', 'updateSettings', 'listAirframes', 'cabinReading'] as const

/** Plain XMLHttpRequest: the one request style sure to be in the sim's browser. */
function call(method: string, args: unknown[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', `${DESKTOP}/call`)
    request.setRequestHeader('content-type', 'application/json')
    request.timeout = 15_000
    request.onload = () => {
      try {
        const answer = JSON.parse(request.responseText) as {
          result?: unknown
          error?: string
        }
        if (request.status === 200) resolve(answer.result)
        // The code was changed on the computer: back to the page that asks for it.
        else if (request.status === 401 && REMOTE) location.reload()
        else reject(new Error(answer.error ?? `The desktop app answered ${request.status}.`))
      } catch {
        reject(new Error(`The desktop app answered ${request.status} with something unreadable.`))
      }
    }
    request.onerror = () => reject(new Error('no answer'))
    request.ontimeout = () => reject(new Error('took too long'))
    request.send(JSON.stringify({ method, args }))
  })
}

const api: Record<string, unknown> = {}
for (const method of CALLS) api[method] = (...args: unknown[]) => call(method, args)
;(window as unknown as { journeys: Partial<JourneysApi> }).journeys = api as Partial<JourneysApi>

// For screenshots in a browser, with `?demo` on the address: an aircraft part way along the next leg, with people
// aboard. Never on in the sim, whose page has no address to add it to.
const DEMO = location.search.indexOf('demo') >= 0
if (DEMO) {
  const real = api as unknown as JourneysApi
  const leg = async () => {
    const journey = currentJourney((await call('listJourneys', [])) as Journey[])
    return journey ? (progressOf(journey).next ?? null) : null
  }
  api.liveSim = async (): Promise<LiveSim> => {
    const next = await leg()
    // `?demo=0.9` puts the aircraft that share of the way from departure to arrival; plain `?demo` leaves it early on.
    const share = Number((/demo=([\d.]+)/.exec(location.search) ?? [])[1])
    const to = share ? next?.to : (next?.vorRoute?.[0] ?? next?.to)
    const part = share || 0.55
    return {
      connected: true,
      aircraftKey: 'demo',
      aircraftName: 'Comanche 250',
      lat: next && to ? next.from.lat + (to.lat - next.from.lat) * part : 35.4,
      lon: next && to ? next.from.lon + (to.lon - next.from.lon) * part : -87.1,
      onGround: false,
      nearAirport: null,
      headingTrue: 14,
      trackTrue: 11,
      simLocalMin: 14 * 60 + 5,
      simZuluMin: 20 * 60 + 5,
      altFt: share > 0.9 ? 5200 : 13480,
      gsKts: 164,
      paused: false,
      flightId: 'demo'
    }
  }
  api.weatherHere = async () => {
    const next = await leg()
    return next ? real.airportWeather(next.from.ident) : null
  }
  api.cabinReading = async (): Promise<CabinReading> => ({
    parties: [
      {
        partyId: 'a',
        summary: 'Two surveyors for KSEQ',
        comfort: 82,
        worst: null
      },
      {
        partyId: 'b',
        summary: '410 lb of machine parts',
        comfort: 58,
        worst: 'A steep turn after takeoff'
      }
    ]
  })
}

/** A page that fails says so on the tablet, where there is no console to look at. */
class Guard extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null }
  static getDerivedStateFromError(error: unknown) {
    return {
      error: error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)
    }
  }
  render() {
    return this.state.error ? <pre className="t-raw">Journeys hit a problem on the tablet: {this.state.error}</pre> : this.props.children
  }
}

/** Puts the tablet app into an element. The in-sim shell calls this once its own page is on screen. */
export function mountJourneys(element: HTMLElement): () => void {
  element.classList.add('journeys-efb')
  const root = createRoot(element)
  root.render(
    <Guard>
      <EfbApp call={call} demo={DEMO} />
    </Guard>
  )
  return () => root.unmount()
}

;(window as unknown as { mountJourneys: typeof mountJourneys }).mountJourneys = mountJourneys
// In a plain browser page, start right away.
const standIn = document.getElementById('journeys-tablet')
if (standIn) mountJourneys(standIn)
