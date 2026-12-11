import { useCallback, useEffect, useState } from 'react'
import { EfbApp } from '../../tablet/app'

/** The window: the same screens the sim's tablet shows, with everything the desktop can also change. */
export function Look() {
  // Side-by-side panes need room; a narrower window gets the tablet's one-column layout.
  const [wide, setWide] = useState(() => window.innerWidth >= 1100)
  useEffect(() => {
    const measure = () => setWide(window.innerWidth >= 1100)
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])
  const call = useCallback((method: string, args: unknown[]) => window.journeys.efbCall(method, args), [])
  return (
    <div className="journeys-efb efb-window">
      <EfbApp call={call} wide={wide} desk />
    </div>
  )
}
