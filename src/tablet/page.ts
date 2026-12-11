import type { LiveSim } from '../shared/airframe'
import type { MapSource } from './map'

/** What every page of the new look that can change things is given. These pages are only in the desktop window. */
export interface PageProps {
  /** The window is at least about 1100px wide, so two panes can sit side by side. Otherwise one column, portrait. */
  wide: boolean
  /** Where the map gets its airports, basemap, airspace and pictures. Pass it straight to MoveMap. */
  source: MapSource
  live: LiveSim
  /** Real-world weather is on, so MoveMap may show radar. */
  weather: boolean
}
