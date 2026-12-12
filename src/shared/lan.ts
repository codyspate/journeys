/** Journeys on other devices on the same network, as Settings shows it. */
export interface LanState {
  /** Journeys is listening for other devices right now. */
  on: boolean
  /** What to type on the other device, most likely first. Empty when this computer has no network. */
  addresses: string[]
  /** The six-digit code a device gives the first time. */
  code: string
  /** Why it couldn't start, in plain words. */
  problem: string | null
}
