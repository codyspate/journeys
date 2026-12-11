import { useState } from 'react'
import { type SimRoute, simRouteFor, type SimRouteResult, simRouteSummary } from '../core/simRoute'
import type { Leg } from '../shared/journey'
import { Card } from './ui'

declare global {
  interface Window {
    /** Set by the tablet app in the sim: hands a route to the aircraft's avionics. Missing everywhere else. */
    journeysSendRoute?: (route: SimRoute) => Promise<SimRouteResult>
  }
}

/**
 * SPIKE. Hands this leg to the aircraft's GPS or flight computer. Only on the sim's tablet, which is the one place
 * that can reach the avionics.
 */
export function SendToAvionics({ leg, cruiseFt }: { leg: Leg; cruiseFt: number | null }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const send = window.journeysSendRoute
  if (!send) return null
  const go = () => {
    const route = simRouteFor(leg, cruiseFt)
    setBusy(true)
    setMessage(null)
    setFailed(false)
    send(route)
      .then(
        (result) => setMessage(`${simRouteSummary(route, result)} If your GPS doesn't show it, this aircraft's avionics may not take routes from the tablet.`),
        (problem) => {
          setFailed(true)
          setMessage(`The route wasn't sent. ${problem instanceof Error ? problem.message : String(problem)}`)
        }
      )
      .then(() => setBusy(false))
  }
  return (
    <Card title="Avionics">
      <button type="button" className="f-go h-wide" disabled={busy} onClick={go}>
        {busy ? 'Sending' : 'Send to avionics'}
      </button>
      {message && (
        <p className={failed ? 'f-error' : 'f-note'} role={failed ? 'alert' : 'status'}>
          {message}
        </p>
      )}
    </Card>
  )
}
