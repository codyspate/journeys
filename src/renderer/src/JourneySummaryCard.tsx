import { useEffect, useState } from 'react'
import type { Journey } from '../../shared/journey'
import type { JourneySummary } from '../../shared/summary'

export function useJourneySummary(journey: Journey | null): JourneySummary | null {
  const [summary, setSummary] = useState<JourneySummary | null>(null)
  const id = journey?.status === 'complete' ? journey.id : null
  const flownCount = journey?.legs.length ?? 0
  useEffect(() => {
    setSummary(null)
    if (!id) return
    let current = true
    void window.journeys.journeySummary(id).then((found) => current && setSummary(found))
    return () => {
      current = false
    }
  }, [id, flownCount])
  return summary
}
