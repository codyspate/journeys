// Trims the FAA's Class Airspace data (United States, public domain) to the Class B, C and D areas the tablet's
// map draws.
// Source: https://adds-faa.opendata.arcgis.com/ ("Class Airspace"), asked for as GeoJSON with
//   where=CLASS IN ('B','C','D')
//   outFields=NAME,CLASS,UPPER_VAL,UPPER_UOM,UPPER_CODE,LOWER_VAL,LOWER_UOM,LOWER_CODE
// Usage: node scripts/build-airspace.mjs <output.json> <page.geojson> [more pages...]
//
// Each area is kept as [name, class, floor ft, ceiling ft, west, south, east, north, [lon, lat, ...]]. A floor of
// 0 is the surface. Heights are above sea level.
import { readFileSync, writeFileSync } from 'node:fs'

const [output, ...pages] = process.argv.slice(2)
if (!output || pages.length === 0) {
  console.error('Usage: node scripts/build-airspace.mjs <output.json> <page.geojson> [more pages...]')
  process.exit(1)
}

const round = (value) => Math.round(value * 1000) / 1000
const feet = (value, unit) => (unit === 'FL' ? Number(value) * 100 : Number(value))
const title = (name) =>
  String(name ?? '')
    .toLowerCase()
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase())
    .replace(/\bClass ([bcd])\b/i, (_, letter) => `Class ${letter.toUpperCase()}`)

const areas = []
for (const page of pages) {
  for (const feature of JSON.parse(readFileSync(page, 'utf8')).features ?? []) {
    const p = feature.properties
    if (!['B', 'C', 'D'].includes(p.CLASS) || feature.geometry?.type !== 'Polygon') continue
    const floor = p.LOWER_CODE === 'SFC' ? 0 : feet(p.LOWER_VAL, p.LOWER_UOM)
    const ceiling = feet(p.UPPER_VAL, p.UPPER_UOM)
    if (!Number.isFinite(floor) || !Number.isFinite(ceiling) || ceiling <= floor) continue
    const flat = []
    let west = 180
    let south = 90
    let east = -180
    let north = -90
    for (const [lon, lat] of feature.geometry.coordinates[0]) {
      const x = round(lon)
      const y = round(lat)
      if (flat.length >= 2 && flat[flat.length - 2] === x && flat[flat.length - 1] === y) continue
      flat.push(x, y)
      west = Math.min(west, x)
      east = Math.max(east, x)
      south = Math.min(south, y)
      north = Math.max(north, y)
    }
    if (flat.length >= 8) areas.push([title(p.NAME), p.CLASS, floor, ceiling, west, south, east, north, flat])
  }
}

writeFileSync(output, JSON.stringify(areas))
console.log(`${areas.length} areas, ${areas.reduce((sum, area) => sum + area[8].length / 2, 0)} points`)
