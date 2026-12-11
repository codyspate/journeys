// Trims openAIP's worldwide airspace (openaip.net, CC BY-NC 4.0: free to use with credit, not for sale) to the
// areas the tablet's map draws.
// Source: https://api.core.openaip.net/api/airspaces?limit=1000&page=N
//   &fields=name,type,icaoClass,upperLimit,lowerLimit,geometry,country
// with a free openAIP API key in the x-openaip-api-key header. Save each page as it comes.
// Usage: node scripts/build-airspace.mjs <output.json> <page.json> [more pages...]
//
// Kept: controlled airspace of class A to D, control and traffic zones around airports, and areas to stay out of
// or take care in. Left out: class E to G, airways, flight information regions and sectors, gliding and sport
// areas, and anything that starts at 18,000 ft or higher.
//
// Each area is kept as [name, kind, floor ft, ceiling ft, west, south, east, north, [lon, lat, ...]], thinned to
// about 200 m. A floor of 0 is the surface. Heights given above the ground are kept as they are, so over high
// ground they read low.
import { readFileSync, writeFileSync } from 'node:fs'

const [output, ...pages] = process.argv.slice(2)
if (!output || pages.length === 0) {
  console.error('Usage: node scripts/build-airspace.mjs <output.json> <page.json> [more pages...]')
  process.exit(1)
}

const TOLERANCE_DEG = 0.002
const HIGHEST_FLOOR_FT = 18000
const CLASSES = ['A', 'B', 'C', 'D']
// openAIP's type numbers. Zones around an airport are drawn like class D when no class is given.
const AIRPORT_ZONES = new Set([4, 13, 14, 36]) // CTR, ATZ, MATZ, military CTR
const CONTROLLED = new Set([4, 7, 13, 14, 26, 36]) // those, with TMA and CTA
const SPECIAL = {
  1: 'R', // restricted
  8: 'R', // temporary reserved
  9: 'R', // temporary segregated
  3: 'P', // prohibited
  2: 'Q', // danger
  17: 'Q', // alert
  18: 'Q', // warning
  25: 'M', // military operations
  5: 'Z', // transponder mandatory
  6: 'Z', // radio mandatory
  23: 'Z', // traffic information zone
  24: 'Z' // traffic information area
}

function kindOf(item) {
  if (SPECIAL[item.type]) return SPECIAL[item.type]
  if (!CONTROLLED.has(item.type)) return null
  return CLASSES[item.icaoClass] ?? (AIRPORT_ZONES.has(item.type) ? 'D' : null)
}

/** A height limit in feet. Flight levels are hundreds of feet; a limit of 0 above the ground is the surface. */
function feet(limit) {
  const value = Number(limit?.value)
  if (!Number.isFinite(value)) return null
  return Math.round(limit.unit === 6 ? value * 100 : limit.unit === 0 ? value * 3.28084 : value)
}

/** Drops points that sit within the tolerance of the straight line between the points kept either side. */
function thin(points) {
  if (points.length < 3) return points
  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const stack = [[0, points.length - 1]]
  while (stack.length) {
    const [first, last] = stack.pop()
    const [ax, ay] = points[first]
    const [bx, by] = points[last]
    const dx = bx - ax
    const dy = by - ay
    const length = Math.hypot(dx, dy) || 1e-12
    let worst = 0
    let at = -1
    for (let i = first + 1; i < last; i++) {
      const off = Math.abs((points[i][0] - ax) * dy - (points[i][1] - ay) * dx) / length
      if (off > worst) {
        worst = off
        at = i
      }
    }
    if (worst > TOLERANCE_DEG && at > 0) {
      keep[at] = 1
      stack.push([first, at], [at, last])
    }
  }
  return points.filter((_, i) => keep[i])
}

/** A ring starts and ends at one point, so it is thinned as two halves that meet at the point furthest from there. */
function thinRing(points) {
  if (points.length < 5) return points
  let far = 0
  let most = 0
  points.forEach(([x, y], i) => {
    const away = Math.hypot(x - points[0][0], y - points[0][1])
    if (away > most) {
      most = away
      far = i
    }
  })
  return [...thin(points.slice(0, far + 1)), ...thin(points.slice(far)).slice(1)]
}

const round = (value) => Math.round(value * 1000) / 1000
const title = (name) =>
  String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/(^|[\s\-/(])([a-z])/g, (_, before, letter) => before + letter.toUpperCase())
    .replace(/, ([a-z]{2})\b/gi, (_, state) => `, ${state.toUpperCase()}`)
    .replace(/\b(ctr|tma|cta|atz|matz|tmz|rmz|tiz|tia|moa|afb|tra|tsa)\b/gi, (word) => word.toUpperCase())

const areas = []
const counts = {}
for (const page of pages) {
  for (const item of JSON.parse(readFileSync(page, 'utf8')).items ?? []) {
    const kind = kindOf(item)
    if (!kind || item.geometry?.type !== 'Polygon') continue
    const floor = item.lowerLimit?.referenceDatum === 0 && Number(item.lowerLimit?.value) === 0 ? 0 : feet(item.lowerLimit)
    const ceiling = feet(item.upperLimit)
    if (floor === null || ceiling === null || ceiling <= floor || floor >= HIGHEST_FLOOR_FT) continue
    const flat = []
    let west = 180
    let south = 90
    let east = -180
    let north = -90
    for (const [lon, lat] of thinRing(item.geometry.coordinates[0])) {
      const x = round(lon)
      const y = round(lat)
      if (flat.length >= 2 && flat[flat.length - 2] === x && flat[flat.length - 1] === y) continue
      flat.push(x, y)
      west = Math.min(west, x)
      east = Math.max(east, x)
      south = Math.min(south, y)
      north = Math.max(north, y)
    }
    // A shape that wraps the date line would be drawn across the whole map.
    if (flat.length < 8 || east - west > 180) continue
    areas.push([title(item.name), kind, Math.max(0, floor), ceiling, west, south, east, north, flat])
    counts[kind] = (counts[kind] ?? 0) + 1
  }
}

writeFileSync(output, JSON.stringify(areas))
console.log(`${areas.length} areas, ${areas.reduce((sum, area) => sum + area[8].length / 2, 0)} points`, counts)
