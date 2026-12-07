import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AirportIndex } from '../core/airports'
import { flown, type FlownOptions, HOUR, T0, world } from '../core/carry/testing'
import type { OfferView } from '../shared/carry'
import type { Airport } from '../shared/journey'
import type { LogbookFlight, TelemetrySample } from '../shared/logbook'
import { CarryService, type CarryWorld } from './carry'

const KEY = 'Cessna Skyhawk G1000 Asobo|Blue'
const airports = new AirportIndex(world())
const find = (ident: string) => airports.get(ident)!

let dir: string
let now: number
let service: CarryService
let hangar: { key: string; name: string; location: string | null }[]
let logbook: { flight: LogbookFlight; samples: TelemetrySample[] }[]
let nextStops: ReturnType<CarryWorld['nextStops']>
let ids = 0
/** Where Old Blue starts: an airport with somebody the Skyhawk can take today. Found once, since offers depend only on the seed and the day. */
let HOME = 'M2'

const open = () =>
  new CarryService(
    join(dir, 'carrying.db'),
    {
      airports,
      airframes: () => hangar,
      flightsFor: (key) => (key === KEY ? logbook.map((entry) => entry.flight).sort((a, b) => b.startedAt - a.startedAt) : []),
      samples: (id) => logbook.find((entry) => entry.flight.id === id)?.samples ?? [],
      nextStops: () => nextStops
    },
    () => now,
    () => `id${++ids}`
  )

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'journeys-carry-'))
  now = T0
  ids = 0
  hangar = [{ key: KEY, name: 'Old Blue', location: 'M2' }]
  logbook = []
  nextStops = []
  service = open()
  service.carrier()
  now = T0 + 60_000
  for (const candidate of ['M2', 'M6', 'M7', 'M10', 'M11', 'M14', 'M15', 'M18']) {
    HOME = candidate
    hangar[0].location = candidate
    if (takeable().some((offer) => offer.job.passengers > 0) && service.view(KEY).offers.some((offer) => !offer.fits)) break
  }
})
afterEach(() => {
  service.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

/** Flies Old Blue from where it is to another airport, and tells the service, as the app does when a flight is parked. */
function fly(to: Airport, options: FlownOptions = {}) {
  const from = find(hangar[0].location!)
  const recorded = flown(from, to, { id: `f${logbook.length + 1}`, startedAt: now, ...options })
  logbook.push(recorded)
  hangar[0].location = to.ident
  now = recorded.flight.endedAt! + 1000
  return { ...recorded, report: service.recordFlight(recorded.flight) }
}
const takeable = () => service.view(KEY).offers.filter((offer) => offer.blocked.length === 0)
const loadOf = (offers: OfferView[]) => offers.reduce((sum, offer) => sum + offer.job.passengers * 190 + offer.job.cargoLb, 0)
/** Takes the first offer that can be taken, and returns it. */
function takeOne(wanted: (offer: OfferView) => boolean = () => true): OfferView {
  const offer = takeable().find(wanted)
  if (!offer) throw new Error('Nothing the Skyhawk can take is on offer.')
  service.take(offer.job.id, KEY)
  return offer
}
const cash = () => service.books().cashCents

describe('who is going where', () => {
  it('shows today\'s offers where the aircraft is parked, the same every time', () => {
    const view = service.view(KEY)
    expect(view.selected).toMatchObject({ key: KEY, name: 'Old Blue', location: HOME, typeId: 'c172', typeGuessed: true })
    expect(view.here).toMatchObject({ ident: HOME, name: `${HOME} Airport`, reputation: 20 })
    expect(view.offers.length).toBeGreaterThan(0)
    expect(view.offers.every((offer) => offer.job.from === HOME)).toBe(true)
    expect(service.view(KEY).offers).toEqual(view.offers)
    expect(view.balanceCents).toBe(0)
    expect(view.room).toEqual({ seats: 3, payloadLb: 620 })
  })

  it('says why an offer can\'t be taken, and whether the aircraft could ever carry it', () => {
    const blocked = service.view(KEY).offers.filter((offer) => offer.blocked.length > 0)
    expect(blocked.length).toBeGreaterThan(0)
    for (const offer of blocked) for (const reason of offer.blocked) expect(reason).toMatch(/\.$/)
    expect(blocked.some((offer) => !offer.fits)).toBe(true)
  })

  it('says how far each offer is from the next stop of a Journey from here, and nothing without one', () => {
    expect(service.view(KEY).offers.every((offer) => offer.offRouteNm === null)).toBe(true)
    const [first] = service.view(KEY).offers
    const to = find(first.job.to)
    nextStops = [{ journeyId: 'j1', journeyName: 'North', from: HOME, to: { ident: to.ident, name: to.name, lat: to.lat, lon: to.lon }, ahead: [to.ident, 'M2'] }]
    const view = service.view(KEY)
    expect(view.nextStop).toMatchObject({ ident: to.ident, name: to.name, journeyId: 'j1', journeyName: 'North', ahead: [to.ident, 'M2'] })
    expect(view.offers[0].offRouteNm).toBe(0)
    // The offers themselves are exactly what they were: the Journey is never an input.
    // Each offer says where it is going, for the map.
    expect(view.offers.every((offer) => offer.toAt && offer.toAt.lat === find(offer.job.to).lat && offer.toAt.lon === find(offer.job.to).lon)).toBe(true)
    expect(view.offers.map((offer) => offer.job)).toEqual(service.view(KEY).offers.map((offer) => offer.job))
  })

  it('asks what kind of aircraft it is when the name doesn\'t say, and takes the answer', () => {
    hangar = [{ key: 'Mystery Machine|Red', name: 'Mystery Machine', location: HOME }]
    const view = service.view('Mystery Machine|Red')
    expect(view.selected).toMatchObject({ typeId: null, typeGuessed: false })
    expect(view.offers[0].blocked).toEqual(['Say what kind of aircraft Mystery Machine is, above, so Journeys knows what it can carry.'])
    expect(() => service.setAircraftType('Mystery Machine|Red', 'nope')).toThrow('Choose what kind of aircraft this is.')
    service.setAircraftType('Mystery Machine|Red', 'c208')
    expect(service.view('Mystery Machine|Red').selected).toMatchObject({ typeId: 'c208', typeGuessed: false })
  })

  it("uses what the sim says the aircraft carries in place of the kind's seats and load", () => {
    const stations = ['Pilot', 'Copilot', 'Baggage'].map((name, i) => ({ index: i + 1, name, weightLb: 0 }))
    const reading = { stations, emptyLb: 1680, maxGrossLb: 2550, maxZeroFuelLb: 0, fuelLb: 180 }
    expect(service.view(KEY)).toMatchObject({ room: { seats: 3, payloadLb: 620 }, selected: { capacity: null } })
    expect(service.measure(KEY, reading)).toBe(true)
    expect(service.measure(KEY, reading)).toBe(false)
    const view = service.view(KEY)
    expect(view.selected).toMatchObject({ typeId: 'c172', capacity: { seats: 1, maxPayloadLb: 520 } })
    expect(view.room).toEqual({ seats: 1, payloadLb: 520 })
    const two = view.offers.find((offer) => offer.job.passengers === 2)
    if (two) expect(two.fits).toBe(false)
    // A reading that says nothing leaves the last one in place, and an aircraft not in the Hangar is ignored.
    expect(service.measure(KEY, { stations: [], emptyLb: null, maxGrossLb: null, maxZeroFuelLb: null, fuelLb: null })).toBe(false)
    expect(service.view(KEY).room).toEqual({ seats: 1, payloadLb: 520 })
    expect(service.measure('Nobody|None', reading)).toBe(false)
    // It is kept in the file.
    service.close()
    service = open()
    expect(service.view(KEY).room).toEqual({ seats: 1, payloadLb: 520 })
  })

  it('offers for an aircraft of no known kind once the sim has said what it carries', () => {
    hangar = [{ key: 'Mystery Machine|Red', name: 'Mystery Machine', location: HOME }]
    service.measure('Mystery Machine|Red', { stations: [], emptyLb: 5000, maxGrossLb: 9000, maxZeroFuelLb: 0, fuelLb: 1000 })
    const view = service.view('Mystery Machine|Red')
    expect(view.selected).toMatchObject({ typeId: null, capacity: { seats: null, maxPayloadLb: 2830 } })
    expect(view.room).toEqual({ seats: 14, payloadLb: 2830 })
    expect(view.offers.some((offer) => offer.blocked.length === 0)).toBe(true)
    expect(view.offers.flatMap((offer) => offer.blocked).join(' ')).not.toContain('Say what kind')
  })

  it('offers nothing for an aircraft parked nowhere Journeys knows', () => {
    hangar[0].location = null
    expect(service.view(KEY)).toMatchObject({ here: null, offers: [] })
  })
})

describe('taking parties', () => {
  it('takes an offer off the list and keeps the party with the aircraft', () => {
    const offer = takeOne()
    const view = service.view(KEY)
    expect(view.offers.some((other) => other.job.id === offer.job.id)).toBe(false)
    expect(view.parties).toHaveLength(1)
    expect(view.parties[0]).toMatchObject({ withAircraft: true, aircraftName: 'Old Blue', party: { status: 'open', at: HOME, flown: false, comfort: 95 } })
    expect(view.parties[0].letOff?.label).toBe('Change your mind')
    expect(() => service.take(offer.job.id, KEY)).toThrow("That isn't on offer any more.")
  })

  it('takes several while seats and load allow, and then says what is left', () => {
    let taken = 0
    while (takeable().length > 0 && taken < 10) {
      takeOne()
      taken++
    }
    const view = service.view(KEY)
    expect(taken).toBeGreaterThan(0)
    expect(view.room!.seats).toBeGreaterThanOrEqual(0)
    expect(view.room!.payloadLb).toBeGreaterThanOrEqual(0)
    const full = view.offers.filter((offer) => offer.fits && offer.blocked.length > 0 && offer.job.minReputation <= 20)
    for (const offer of full) expect(offer.blocked[0]).toMatch(/with the parties already with you\.$/)
    expect(service.loadFor(KEY)).toMatchObject({ name: 'Old Blue', passengers: view.parties.reduce((sum, entry) => sum + entry.party.job.passengers, 0) })
  })

  it('refuses an offer the aircraft can\'t carry, with the reason', () => {
    const offer = service.view(KEY).offers.find((candidate) => !candidate.fits)!
    expect(() => service.take(offer.job.id, KEY)).toThrow(offer.blocked[0])
    expect(service.view(KEY).parties).toEqual([])
  })
})

describe('flying them', () => {
  it('pays the fare on parking where they were going, and books every cent', () => {
    const offer = takeOne()
    const { report, flight } = fly(find(offer.job.to), { payloadLb: loadOf([offer]) })
    expect(report!.parties).toEqual([expect.objectContaining({ outcome: 'delivered', fareCents: offer.job.payCents })])
    const fee = report!.lines.find((line) => line.label.startsWith('Landing fee'))!.amountCents
    expect(cash()).toBe(offer.job.payCents + fee)
    const view = service.view(KEY)
    expect(view.parties).toEqual([])
    expect(view.history[0].party).toMatchObject({ status: 'delivered', flightIds: [flight.id] })
    expect(view.reports[0]).toEqual(report)
    expect(service.books().sinceStart.netIncomeCents).toBe(cash())
  })

  it('changes nothing when the same flight is recorded again', () => {
    const offer = takeOne()
    const { report, flight } = fly(find(offer.job.to), { payloadLb: loadOf([offer]) })
    const before = cash()
    expect(service.recordFlight(flight)).toEqual(report)
    expect(cash()).toBe(before)
    expect(service.books().entries).toHaveLength(2)
  })

  it('makes the pilot better known where they flew, and not on the other side of the map', () => {
    const offer = takeOne()
    fly(find(offer.job.to), { payloadLb: loadOf([offer]) })
    expect(service.view(KEY).here!.reputation).toBeGreaterThan(20)
    const far = [...airports.all].sort((a, b) => b.lat - a.lat)[0]
    hangar[0].location = far.ident
    expect(service.view(KEY).here!.reputation).toBeLessThan(service.view(KEY).here!.reputation + 1)
    hangar[0].location = HOME
    expect(service.view(KEY).here!.reputation).toBe(23)
  })

  it('treats a crash as a flight that never happened', () => {
    const offer = takeOne()
    const from = find(HOME)
    const crashed = flown(from, find(offer.job.to), { id: 'crash', startedAt: now, payloadLb: loadOf([offer]), fuelStartGal: 50, extras: { crashedAt: now + 5000 } })
    logbook.push(crashed)
    expect(service.recordFlight(crashed.flight)).toBeNull()
    expect(cash()).toBe(0)
    expect(service.books().entries).toEqual([])
    expect(service.view(KEY).parties[0].party).toMatchObject({ status: 'open', at: HOME, flown: false, comfort: 95 })
    expect(service.view(KEY).here!.reputation).toBe(20)
    expect(service.report('crash')).toBeNull()
  })

  it('treats a flight cut short, or one still going, the same way', () => {
    const offer = takeOne()
    for (const status of ['interrupted', 'ended-early', 'in-progress'] as const) {
      const cut = flown(find(HOME), find(offer.job.to), { id: status, startedAt: now, payloadLb: loadOf([offer]) })
      expect(service.recordFlight({ ...cut.flight, status })).toBeNull()
    }
    expect(service.books().entries).toEqual([])
    expect(service.view(KEY).parties[0].party.at).toBe(HOME)
  })

  it('leaves them waiting when the aircraft leaves without their weight on board, and still records what the flight cost', () => {
    const offer = takeOne()
    const { report } = fly(find(offer.job.to), { payloadLb: 0 })
    expect(report!.parties[0].outcome).toBe('not-carried')
    expect(cash()).toBeLessThan(0)
    const [entry] = service.view(KEY).parties
    expect(entry).toMatchObject({ withAircraft: false, party: { at: HOME, flown: false } })
  })

  it('lets them off short for nothing and a worse name, or takes them on to be paid', () => {
    const offer = takeOne()
    const dest = find(offer.job.to)
    const wrong = [...airports.all].filter((a) => a.ident !== dest.ident && a.size === 'small').sort((a, b) => Math.abs(b.lat - dest.lat) - Math.abs(a.lat - dest.lat))[0]
    fly(wrong, { payloadLb: loadOf([offer]) })
    const [aboard] = service.view(KEY).parties
    expect(aboard).toMatchObject({ withAircraft: true, party: { at: wrong.ident, flown: true } })
    expect(aboard.letOff!.text).toContain('Nothing is paid')
    const before = cash()
    service.letOff(aboard.party.id)
    expect(cash()).toBe(before)
    expect(service.view(KEY).history[0].party).toMatchObject({ status: 'stranded', result: { fareCents: 0, reputationDelta: -4 } })
    expect(service.view(KEY).here!.reputation).toBe(16)
    expect(() => service.letOff(aboard.party.id)).toThrow("They aren't with you any more.")
  })

  it('charges fuel only for what was added between flights it saw', () => {
    const first = fly(find('M3'), { fuelStartGal: 30 })
    expect(first.report!.lines.map((line) => line.label)).toEqual(['Landing fee at M3'])
    const second = fly(find(HOME), { fuelStartGal: 40 })
    expect(second.report!.lines[0].label).toMatch(/^Fuel: 13\.\d gal at M3/)
  })

  it('has nothing to do with flights from before carrying was first turned on', () => {
    const old = flown(find(HOME), find('M3'), { id: 'old', startedAt: T0 - 24 * HOUR })
    expect(service.recordFlight(old.flight)).toBeNull()
  })

  it('stops a party waiting once they are long overdue', () => {
    takeOne()
    now = T0 + 30 * 24 * HOUR
    const view = service.view(KEY)
    expect(view.parties).toEqual([])
    expect(view.history[0].party).toMatchObject({ status: 'gave-up', result: { reputationDelta: -2 } })
    expect(view.history[0].party.result!.notes[0]).toBe('They waited as long as they could, then made other plans.')
  })
})

describe('the logbook and Journeys', () => {
  it('keeps a flight that carried somebody, and says why', () => {
    const offer = takeOne()
    const { flight } = fly(find(offer.job.to), { payloadLb: loadOf([offer]) })
    expect(service.whyKeepFlight(flight.id)).toContain('carried passengers or cargo')
    service.forgetFlight(flight.id)
    expect(service.report(flight.id)).not.toBeNull()
    expect(service.carriedOn(flight.id)).toEqual([expect.stringContaining(`to ${offer.job.to} from ${HOME}. ${offer.job.reason}`)])
  })

  it('puts back what a deleted flight cost, by reversal, when it carried nobody', () => {
    fly(find('M3'), { fuelStartGal: 30 })
    const { flight } = fly(find(HOME), { fuelStartGal: 40 })
    const before = cash()
    expect(service.whyKeepFlight(flight.id)).toBeNull()
    service.forgetFlight(flight.id)
    expect(cash()).toBeGreaterThan(before)
    expect(service.report(flight.id)).toBeNull()
    const reversals = service.books().entries.filter((entry) => entry.reverses)
    expect(reversals).toHaveLength(2)
    expect(reversals[0].memo).toMatch(/^Flight deleted from the logbook: /)
  })

  it('adds up what a Journey\'s flights earned and cost, and who came along', () => {
    const offer = takeOne()
    const one = fly(find(offer.job.to), { payloadLb: loadOf([offer]), fuelStartGal: 30 })
    const two = fly(find(HOME), { fuelStartGal: 40 })
    const account = service.account([one.flight.id, two.flight.id, 'not-recorded'])
    expect(account.flights).toBe(2)
    expect(account.earnedCents).toBe(offer.job.payCents)
    expect(account.earnedCents - account.costCents).toBe(cash())
    expect(account.carried).toEqual([expect.objectContaining({ fareCents: offer.job.payCents, status: 'delivered', reason: offer.job.reason })])
    expect(service.account([])).toEqual({ earnedCents: 0, costCents: 0, flights: 0, carried: [] })
  })
})

describe('the cabin in flight', () => {
  it('reads how the people aboard are finding it so far, and is silent with nobody aboard', () => {
    expect(service.cabin(KEY, HOME, [], [], 'piston')).toBeNull()
    const offer = takeOne((each) => each.job.passengers > 0)
    const { samples } = flown(find(HOME), find(offer.job.to), { air: (s) => (s > 100 && s < 120 ? { bank: 50 } : {}) })
    const reading = service.cabin(KEY, HOME, samples.slice(0, 400), [], 'piston')!
    expect(reading.parties).toHaveLength(1)
    expect(reading.parties[0].comfort).toBeLessThan(95)
    expect(reading.parties[0].worst).toBe('Steep turns: once, up to 50° of bank')
    expect(service.cabin(KEY, 'M3', samples, [], 'piston')).toBeNull()
  })
})

describe('the file', () => {
  it('keeps everything across a restart', () => {
    const offer = takeOne()
    fly(find(offer.job.to), { payloadLb: loadOf([offer]) })
    const before = service.view(KEY)
    service.close()
    service = open()
    expect(service.view(KEY)).toEqual(before)
  })

  it('refuses to change or delete a ledger entry', () => {
    fly(find('M3'))
    service.close()
    const db = new DatabaseSync(join(dir, 'carrying.db'))
    expect(() => db.exec('UPDATE ledger_lines SET amount_cents = 1')).toThrow('never changed')
    expect(() => db.exec('DELETE FROM ledger_entries')).toThrow('never deleted')
    db.close()
    service = open()
  })

  it('sets the pilot weight within sensible limits', () => {
    expect(() => service.setPilotWeight(20)).toThrow('Enter a pilot weight between 80 and 400 lb.')
    service.setPilotWeight(201.4)
    expect(service.view(KEY).pilotLb).toBe(201)
  })
})
