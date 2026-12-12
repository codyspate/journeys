/// <reference types="vite/client" />
import type { JourneysApi } from '../../shared/types'

declare global {
  interface Window {
    journeys: JourneysApi
  }
}

declare global {
  /** The version the screens were built at, set by the build. */
  const __JOURNEYS_VERSION__: string
}
