import { useCallback, useEffect, useState } from 'react'
import { EfbApp } from '../../tablet/app'
import { App } from './App'

const KEPT = 'journeys.look'
const read = () => {
  try {
    return localStorage.getItem(KEPT) === 'new'
  } catch {
    return false
  }
}

/**
 * SPIKE. The window in either look: the current one, or the new one it shares with the sim's tablet. The choice is
 * kept on this computer. The current look stays the one Journeys opens in until the new one can do everything.
 */
export function Look() {
  const [fresh, setFresh] = useState(read)
  const pick = (next: boolean) => {
    try {
      localStorage.setItem(KEPT, next ? 'new' : 'current')
    } catch {
      // The choice just isn't kept.
    }
    setFresh(next)
  }
  // Side-by-side panes need room; a narrower window gets the tablet's one-column layout.
  const [wide, setWide] = useState(() => window.innerWidth >= 1100)
  useEffect(() => {
    const measure = () => setWide(window.innerWidth >= 1100)
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])
  const call = useCallback((method: string, args: unknown[]) => window.journeys.efbCall(method, args), [])
  if (!fresh) return <App onNewLook={() => pick(true)} />
  return (
    <div className="journeys-efb efb-window">
      <EfbApp call={call} wide={wide} desk onLeave={() => pick(false)} />
    </div>
  )
}
