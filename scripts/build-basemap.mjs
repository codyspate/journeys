// Trims Natural Earth (public domain, naturalearthdata.com) to the lines the tablet's map draws under its route:
// country and state borders, lakes, rivers and main roads.
// Source: https://github.com/nvkelso/natural-earth-vector/tree/master/geojson
// Usage: node scripts/build-basemap.mjs <folder of .geojson files> <output.json>
//
// The folder needs ne_50m_admin_0_boundary_lines_land, ne_50m_admin_1_states_provinces_lines, ne_10m_lakes,
// ne_10m_rivers_lake_centerlines and ne_10m_roads. Each line is thinned to about 500 m and kept as
// [rank, west, south, east, north, [lon, lat, lon, lat, ...]], where a lower rank matters more.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [folder, output] = process.argv.slice(2)
if (!folder || !output) {
  console.error('Usage: node scripts/build-basemap.mjs <folder of .geojson files> <output.json>')
  process.exit(1)
}

const TOLERANCE_DEG = 0.004
const read = (name) => JSON.parse(readFileSync(join(folder, `${name}.geojson`), 'utf8')).features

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

const round = (value) => Math.round(value * 1000) / 1000

function line(rank, points, closed = false) {
  let thinned
  if (closed && points.length > 3) {
    // A ring starts and ends at one point, so it is thinned as two halves that meet at the point furthest from there.
    let far = 0
    let most = 0
    points.forEach(([x, y], i) => {
      const away = Math.hypot(x - points[0][0], y - points[0][1])
      if (away > most) {
        most = away
        far = i
      }
    })
    thinned = [...thin(points.slice(0, far + 1)), ...thin(points.slice(far)).slice(1)]
  } else thinned = thin(points)
  if (thinned.length < (closed ? 4 : 2)) return null
  const flat = []
  let west = 180
  let south = 90
  let east = -180
  let north = -90
  for (const [lon, lat] of thinned) {
    const x = round(lon)
    const y = round(lat)
    if (flat.length >= 2 && flat[flat.length - 2] === x && flat[flat.length - 1] === y) continue
    flat.push(x, y)
    west = Math.min(west, x)
    east = Math.max(east, x)
    south = Math.min(south, y)
    north = Math.max(north, y)
  }
  return flat.length >= 4 ? [rank, west, south, east, north, flat] : null
}

/** Every line string in a feature, whatever shape it came in. Polygons give their outer rings. */
function parts(geometry) {
  if (!geometry) return []
  if (geometry.type === 'LineString') return [geometry.coordinates]
  if (geometry.type === 'MultiLineString') return geometry.coordinates
  if (geometry.type === 'Polygon') return [geometry.coordinates[0]]
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.map((polygon) => polygon[0])
  return []
}

const lines = (features, rankOf, closed = false) =>
  features.flatMap((feature) => {
    const rank = rankOf(feature.properties)
    if (rank === null) return []
    return parts(feature.geometry).flatMap((points) => {
      const made = line(rank, points, closed)
      return made ? [made] : []
    })
  })

const scale = (properties) => Math.round(Number(properties.scalerank) || 0)
const ROAD_RANK = { 'Major Highway': 0, Beltway: 0, 'Secondary Highway': 1 }

const basemap = {
  borders: [...lines(read('ne_50m_admin_0_boundary_lines_land'), () => 0), ...lines(read('ne_50m_admin_1_states_provinces_lines'), () => 1)],
  lakes: lines(read('ne_10m_lakes'), scale, true),
  rivers: lines(read('ne_10m_rivers_lake_centerlines'), scale),
  roads: lines(read('ne_10m_roads'), (properties) => ROAD_RANK[properties.type] ?? null)
}

writeFileSync(output, JSON.stringify(basemap))
for (const [name, list] of Object.entries(basemap)) console.log(`${name}: ${list.length} lines, ${list.reduce((sum, item) => sum + item[5].length / 2, 0)} points`)
