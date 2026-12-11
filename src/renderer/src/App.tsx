import { useEffect, useState } from 'react'
import type { SimStatus } from '../../shared/types'
import { Carry } from './carry/Carry'
import { HomeCarry } from './carry/HomeCarry'
import { DescentBanner } from './DescentBanner'
import { Hangar } from './Hangar'
import { Home } from './Home'
import { type JourneyRequest, Journeys } from './Journeys'
import { Logbook } from './Logbook'
import { RestoreBanner } from './RestoreBanner'
import { Settings } from './Settings'
import { UntrackedBanner } from './UntrackedBanner'
import { UpdateBanner } from './Updates'

type View = 'home' | 'carry' | 'journeys' | 'logbook' | 'hangar' | 'settings'
const FLYING_CHECK_MS = 5000
const VIEWS: { id: View; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'journeys', label: 'Journeys' },
  { id: 'logbook', label: 'Logbook' },
  { id: 'hangar', label: 'Hangar' },
  { id: 'settings', label: 'Settings' }
]

/** The Passengers & cargo tab is only there with the setting on, next to Home. */
const CARRY_VIEWS: { id: View; label: string }[] = [VIEWS[0], { id: 'carry', label: 'Passengers & cargo' }, ...VIEWS.slice(1)]

export function App({ onNewLook }: { onNewLook?: () => void }) {
  const [view, setView] = useState<View>('home')
  // What Home asked the Journeys tab to do: open a Journey, or start planning one.
  const [journeyRequest, setJourneyRequest] = useState<JourneyRequest | null>(null)
  const [status, setStatus] = useState<SimStatus>({ connected: false, simName: null })
  // Whether a flight is under way, so any tab can jump back to the flight view.
  const [flying, setFlying] = useState(false)
  const [carrying, setCarrying] = useState(false)

  useEffect(() => {
    void window.journeys.getStatus().then(setStatus)
    void window.journeys.getSettings().then((settings) => setCarrying(settings.carry === true))
    // Just restored from a backup: open where the restore notice is.
    void window.journeys.restoredFrom?.().then((setAside) => setAside && setView('settings'))
    return window.journeys.onStatus(setStatus)
  }, [])

  useEffect(() => {
    if (!status.connected) return setFlying(false)
    const check = () =>
      void window.journeys.liveSim?.().then((live) => setFlying(live.connected && (live.onGround === false || live.flightId !== null)))
    check()
    const timer = setInterval(check, FLYING_CHECK_MS)
    return () => clearInterval(timer)
  }, [status.connected])

  return (
    <div className="app">
      <header>
        <div className="brand">
          <h1>Journeys</h1>
          <nav aria-label="Sections">
            {(carrying ? CARRY_VIEWS : VIEWS).map(({ id, label }) => (
              <button key={id} className={view === id ? 'tab active' : 'tab'} onClick={() => setView(id)}>
                {label}
              </button>
            ))}
          </nav>
        </div>
        <div className="header-right">
          {onNewLook && (
            <button className="link" onClick={onNewLook}>
              Try the new look
            </button>
          )}
          {flying && view !== 'home' && (
            <button className="flight-pill" onClick={() => setView('home')}>
              In flight · show flight view
            </button>
          )}
          <div className={status.connected ? 'status on' : 'status'} role="status" title={status.connected ? `Connected to ${status.simName}` : 'Waiting for Microsoft Flight Simulator'}>
            <span className="dot" />
            <span className="status-text">
              {status.connected ? `Connected to ${status.simName}${flying ? ' · in flight' : ''}` : 'Waiting for Microsoft Flight Simulator'}
            </span>
          </div>
        </div>
      </header>

      <RestoreBanner />
      <DescentBanner />
      <UntrackedBanner />
      <UpdateBanner />
      {view === 'home' && (
        <Home
          top={carrying ? <HomeCarry onOpen={() => setView('carry')} /> : null}
          onJourney={(request) => {
            setJourneyRequest(request)
            setView('journeys')
          }}
          onOpenHangar={() => setView('hangar')}
          onOpenLogbook={() => setView('logbook')}
        />
      )}
      {view === 'journeys' && <Journeys request={journeyRequest} onHandled={() => setJourneyRequest(null)} />}
      {view === 'logbook' && <Logbook />}
      {view === 'hangar' && <Hangar />}
      {view === 'carry' && carrying && <Carry />}
      {view === 'settings' && <Settings onCarryChange={setCarrying} />}
    </div>
  )
}
