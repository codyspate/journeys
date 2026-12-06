import { useEffect, useState } from 'react'
import type { AppMode } from '../../shared/airframe'
import type { SimStatus } from '../../shared/types'
import { Company } from './company/Company'
import { HomeJob } from './company/HomeJob'
import { DescentBanner } from './DescentBanner'
import { Hangar } from './Hangar'
import { Home } from './Home'
import { type JourneyRequest, Journeys } from './Journeys'
import { Logbook } from './Logbook'
import { RestoreBanner } from './RestoreBanner'
import { Settings } from './Settings'
import { UntrackedBanner } from './UntrackedBanner'
import { UpdateBanner } from './Updates'

type View = 'home' | 'company' | 'journeys' | 'logbook' | 'hangar' | 'settings'
const FLYING_CHECK_MS = 5000
const VIEWS: { id: View; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'journeys', label: 'Journeys' },
  { id: 'logbook', label: 'Logbook' },
  { id: 'hangar', label: 'Hangar' },
  { id: 'settings', label: 'Settings' }
]
/** The Company tab is only there in Company mode, next to Home. */
const COMPANY_VIEWS: { id: View; label: string }[] = [VIEWS[0], { id: 'company', label: 'Company' }, ...VIEWS.slice(1)]

export function App() {
  const [view, setView] = useState<View>('home')
  // What Home asked the Journeys tab to do: open a Journey, or start planning one.
  const [journeyRequest, setJourneyRequest] = useState<JourneyRequest | null>(null)
  const [status, setStatus] = useState<SimStatus>({ connected: false, simName: null })
  // Whether a flight is under way, so any tab can jump back to the flight view.
  const [flying, setFlying] = useState(false)
  const [mode, setMode] = useState<AppMode>('journeys')

  useEffect(() => {
    void window.journeys.getStatus().then(setStatus)
    void window.journeys.getSettings().then((settings) => setMode(settings.mode ?? 'journeys'))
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
          {mode === 'company' && <span className="mode-badge">Company mode</span>}
          <nav aria-label="Sections">
            {(mode === 'company' ? COMPANY_VIEWS : VIEWS).map(({ id, label }) => (
              <button key={id} className={view === id ? 'tab active' : 'tab'} onClick={() => setView(id)}>
                {label}
              </button>
            ))}
          </nav>
        </div>
        <div className="header-right">
          {flying && view !== 'home' && (
            <button className="flight-pill" onClick={() => setView('home')}>
              In flight · show flight view
            </button>
          )}
          <div className={status.connected ? 'status on' : 'status'} role="status">
            <span className="dot" />
            {status.connected ? `Connected to ${status.simName}${flying ? ' · in flight' : ''}` : 'Waiting for Microsoft Flight Simulator'}
          </div>
        </div>
      </header>

      <RestoreBanner />
      <DescentBanner />
      <UntrackedBanner />
      <UpdateBanner />
      {view === 'home' && mode === 'company' && <HomeJob onOpen={() => setView('company')} />}
      {view === 'home' && (
        <Home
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
      {view === 'company' && mode === 'company' && <Company />}
      {view === 'settings' && (
        <Settings
          onModeChange={(next) => {
            setMode(next)
            // Turning Company mode on goes straight to the company, which starts with setup the first time.
            if (next === 'company') setView('company')
          }}
        />
      )}
    </div>
  )
}
