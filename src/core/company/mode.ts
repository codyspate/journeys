import type { Settings } from '../../shared/airframe'
import type { CompanyClock } from '../../shared/company'

/**
 * The settings the app acts on. In Company mode, No teleport and Save aircraft location are always on: a job only
 * counts if the aircraft flies it from where the company left it. The player's own choices stay stored untouched,
 * and apply again as soon as they go back to Journeys mode, where this returns the settings exactly as given.
 */
export function effectiveSettings(settings: Settings): Settings {
  if (settings.mode !== 'company') return settings
  return { ...settings, noTeleport: true, saveAircraftLocation: true }
}

/** Company mode was turned off: company time stops here. */
export function pauseClock(clock: CompanyClock, now: number): CompanyClock {
  return clock.pausedAt === null ? { ...clock, pausedAt: now } : clock
}

/**
 * Company mode was turned back on. The time it was off is skipped: whatever was still to be worked out before the
 * pause is still to be worked out, and nothing is owed for the gap.
 */
export function resumeClock(clock: CompanyClock, now: number): CompanyClock {
  if (clock.pausedAt === null) return clock
  const skipped = Math.max(0, now - clock.pausedAt)
  return { settledThrough: clock.settledThrough + skipped, pausedAt: null }
}
