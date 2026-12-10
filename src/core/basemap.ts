import type { BasemapView, Bounds, MapPath, MapTown } from '../shared/tabletMap'

/** One line of the basemap file: how much it matters (lower is more), the box around it, and its points. */
export type MapLine = [rank: number, west: number, south: number, east: number, north: number, points: MapPath]

/** The basemap file, as scripts/build-basemap.mjs writes it. */
export interface Basemap {
  borders: MapLine[]
  lakes: MapLine[]
  rivers: MapLine[]
  roads: MapLine[]
}

/** A town in the places file: name, lat, lon, population, country. */
export type PlaceRow = [string, number, number, number, string]

/** Every choice about what shows at which zoom, in one place. */
export const BASEMAP = {
  /** State and province lines show from this zoom. */
  statesFromZoom: 4,
  /** Main roads, then smaller highways. */
  roadsFromZoom: 6,
  smallRoadsFromZoom: 8,
  /** A lake shows when its rank is at most the zoom less this; a river likewise. */
  lakeRankBelowZoom: 1,
  riverRankBelowZoom: 2,
  /** Points closer together than this many pixels are merged. */
  thinPx: 2,
  /** A town needs this many people to show at each zoom, from zoom 3 up. Past the end, the last one. */
  townPopulationFromZoom3: [5_000_000, 2_000_000, 800_000, 300_000, 100_000, 40_000, 15_000, 5_000]
} as const

/** Degrees of longitude one pixel covers at a zoom, on a map of 256-pixel tiles. */
export const degPerPx = (zoom: number) => 360 / (256 * Math.pow(2, zoom))

const touches = (line: MapLine, box: Bounds) => line[1] <= box.east && line[3] >= box.west && line[2] <= box.north && line[4] >= box.south

/**
 * The stretches of a line that are in a box, with points closer than `gap` merged. A point just outside the box is
 * kept at each end of a stretch, so the line runs off the edge instead of stopping short of it.
 */
export function cutLine(points: MapPath, box: Bounds, gap: number): MapPath[] {
  const inBox = (i: number) => points[i] >= box.west && points[i] <= box.east && points[i + 1] >= box.south && points[i + 1] <= box.north
  const runs: MapPath[] = []
  let run: MapPath | null = null
  let wasIn = false
  for (let i = 0; i < points.length; i += 2) {
    const isIn = inBox(i)
    if (isIn) {
      if (!run) run = i >= 2 ? [points[i - 2], points[i - 1]] : []
      const n = run.length
      const far = n < 2 || Math.abs(points[i] - run[n - 2]) >= gap || Math.abs(points[i + 1] - run[n - 1]) >= gap
      // The first point in the box is always kept, so is the last (below).
      if (far || !wasIn) run.push(points[i], points[i + 1])
      else if (i + 2 >= points.length || !inBox(i + 2)) run.push(points[i], points[i + 1])
    } else if (run) {
      run.push(points[i], points[i + 1])
      if (run.length >= 4) runs.push(run)
      run = null
    }
    wasIn = isIn
  }
  if (run && run.length >= 4) runs.push(run)
  return runs
}

/** A ring with points closer than `gap` merged. Empty when what is left is no longer a shape. */
export function thinRing(points: MapPath, gap: number): MapPath {
  const ring: MapPath = []
  for (let i = 0; i < points.length; i += 2) {
    const n = ring.length
    if (n < 2 || i + 2 >= points.length || Math.abs(points[i] - ring[n - 2]) >= gap || Math.abs(points[i + 1] - ring[n - 1]) >= gap) ring.push(points[i], points[i + 1])
  }
  return ring.length >= 8 ? ring : []
}

/** The borders, water and roads to draw for a view of the map. */
export function basemapIn(map: Basemap, view: Bounds, zoom: number): Omit<BasemapView, 'towns'> {
  const gap = degPerPx(zoom) * BASEMAP.thinPx
  // Lines are cut a little outside the view, so their ends are off screen.
  const pad = degPerPx(zoom) * 40
  const box = { south: view.south - pad, west: view.west - pad, north: view.north + pad, east: view.east + pad }
  const cut = (lines: MapLine[], wanted: (rank: number) => boolean) => lines.filter((line) => wanted(line[0]) && touches(line, box)).flatMap((line) => cutLine(line[5], box, gap))
  return {
    borders: cut(map.borders, (rank) => rank === 0),
    states: zoom >= BASEMAP.statesFromZoom ? cut(map.borders, (rank) => rank === 1) : [],
    lakes: map.lakes
      .filter((line) => line[0] <= zoom - BASEMAP.lakeRankBelowZoom && touches(line, box) && (line[3] - line[1] > gap || line[4] - line[2] > gap))
      .map((line) => thinRing(line[5], gap))
      .filter((ring) => ring.length > 0),
    rivers: cut(map.rivers, (rank) => rank <= zoom - BASEMAP.riverRankBelowZoom),
    roads: zoom >= BASEMAP.roadsFromZoom ? cut(map.roads, (rank) => rank === 0) : [],
    smallRoads: zoom >= BASEMAP.smallRoadsFromZoom ? cut(map.roads, (rank) => rank === 1) : []
  }
}

/** The biggest towns in a view, for the zoom: fewer and larger the further out. */
export function townsIn(places: PlaceRow[], view: Bounds, zoom: number, most: number): MapTown[] {
  const steps = BASEMAP.townPopulationFromZoom3
  const least = steps[Math.max(0, Math.min(steps.length - 1, Math.round(zoom) - 3))]
  return places
    .filter((place) => place[3] >= least && place[1] >= view.south && place[1] <= view.north && place[2] >= view.west && place[2] <= view.east)
    .sort((a, b) => b[3] - a[3])
    .slice(0, most)
    .map(([name, lat, lon, population]) => ({ name, lat, lon, population }))
}
