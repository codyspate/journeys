import { DEFAULT_SETTINGS, type MapStyleId, type Settings } from '../../shared/airframe'

/** How every map in the app looks: one of OpenFreeMap's styles, with or without shaded terrain. */
export interface MapLook {
  style: MapStyleId
  terrain: boolean
}

export const MAP_STYLES: { id: MapStyleId; label: string; url: string }[] = [
  { id: 'dark', label: 'Dark', url: 'https://tiles.openfreemap.org/styles/dark' },
  { id: 'light', label: 'Light', url: 'https://tiles.openfreemap.org/styles/positron' },
  { id: 'colorful', label: 'Colorful', url: 'https://tiles.openfreemap.org/styles/liberty' }
]

let current: MapLook = { style: DEFAULT_SETTINGS.mapStyle, terrain: DEFAULT_SETTINGS.terrainShading }
const listeners = new Set<() => void>()
const lookOf = (settings: Partial<Settings>): MapLook => ({
  style: MAP_STYLES.some((s) => s.id === settings.mapStyle) ? settings.mapStyle! : DEFAULT_SETTINGS.mapStyle,
  terrain: settings.terrainShading ?? DEFAULT_SETTINGS.terrainShading
})
const publish = (look: MapLook) => {
  if (look.style === current.style && look.terrain === current.terrain) return
  current = look
  listeners.forEach((listener) => listener())
}

/** Saves a new look app-wide and redraws every map. */
export async function setMapLook(changes: Partial<MapLook>): Promise<Settings> {
  const next = { ...current, ...changes }
  const settings = await window.journeys.updateSettings({ mapStyle: next.style, terrainShading: next.terrain })
  publish(lookOf(settings))
  return settings
}
