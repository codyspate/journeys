// Prints what the recorder kept about the most recent flight, for checking new telemetry against the live sim.
// Usage: node scripts/show-last-flight.mjs [folder holding logbook.db]
// Only reads. Safe to run while Journeys is open.
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const folder = process.argv[2] ?? join(process.env.APPDATA ?? '.', 'journeys')
const db = new DatabaseSync(join(folder, 'logbook.db'), { readOnly: true })
const row = db.prepare('SELECT data FROM flights ORDER BY started_at DESC LIMIT 1').get()
if (!row) {
  console.log('No flights in', folder)
  process.exit(0)
}
const flight = JSON.parse(row.data)
const samples = db.prepare('SELECT data FROM samples WHERE flight_id = ? ORDER BY t').all(flight.id).map((r) => JSON.parse(r.data))

console.log(`Flight ${flight.id}: ${flight.status}, ${flight.aircraft?.title ?? 'unknown aircraft'}, ${samples.length} samples`)
console.log('maxG (as Journeys shows it):', flight.maxG)
console.log('extras:', JSON.stringify(flight.extras ?? null, null, 2))

const OPTIONAL = [
  'lightBeacon', 'lightStrobe', 'lightNav', 'lightTaxi', 'lightLanding', 'slew', 'crashFlag', 'crashed', 'flapSpeedExceeded', 'gearSpeedExceeded',
  'fuelFlowGph', 'totalWeightLb', 'fuelWeightLb', 'visibilityM', 'inCloud', 'timeOfDay', 'gMin', 'gMax', 'iasMaxKts'
]
console.log('\nOptional values in the samples (missing means the sim did not provide it):')
for (const key of OPTIONAL) {
  const values = samples.map((s) => s[key]).filter((v) => v !== undefined)
  if (values.length === 0) console.log(`  ${key.padEnd(18)} missing from every sample`)
  else {
    const round = (n) => Math.round(n * 100) / 100
    console.log(`  ${key.padEnd(18)} in ${values.length}/${samples.length} samples, from ${round(Math.min(...values))} to ${round(Math.max(...values))}`)
  }
}
db.close()
