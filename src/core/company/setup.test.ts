import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../../shared/airframe'
import type { CompanySetupInput, Difficulty } from '../../shared/company'
import { formatMoney, formatRate } from '../../shared/money'
import { ACCOUNT } from './accounts'
import { balanceOf, balanceSheet, cashCents, MemoryLedger, post } from './ledger'
import { effectiveSettings, pauseClock, resumeClock } from './mode'
import { checkSetup, startCompany, startingMoney, suggestCallsign } from './setup'
import { TUNING } from './tuning'

const NOW = Date.UTC(2026, 11, 6, 18)
const HOUR = 3_600_000
const airports = (ident: string) => (ident === 'KSAN' || ident === 'SAN' ? { ident: 'KSAN' } : undefined)
const input = (changes: Partial<CompanySetupInput> = {}): CompanySetupInput => ({
  name: 'Coastline Air',
  callsign: 'coastline',
  homeBase: 'ksan',
  difficulty: 'standard',
  ...changes
})
const ids = { company: 'c1', seed: 'seed-1', loan: 'l1' }

function open(difficulty: Difficulty) {
  const started = startCompany(checkSetup(input({ difficulty }), airports), NOW, ids)
  const ledger = new MemoryLedger()
  let n = 0
  for (const entry of started.entries) post(ledger, entry, () => `e${++n}`)
  return { ...started, ledger }
}

describe('checking company setup', () => {
  it('tidies the name, callsign and home base', () => {
    expect(checkSetup(input({ name: '  Coastline   Air ', homeBase: ' san ' }), airports)).toEqual({
      name: 'Coastline Air',
      callsign: 'COASTLINE',
      homeBase: 'KSAN',
      difficulty: 'standard'
    })
  })

  it.each([
    [{ name: '  ' }, 'Give your company a name'],
    [{ name: 'x'.repeat(41) }, '40 characters'],
    [{ callsign: '' }, 'Give your company a callsign'],
    [{ callsign: 'ABCDEFGHIJKLM' }, '12 characters'],
    [{ callsign: 'CO@ST' }, 'letters, numbers and spaces'],
    [{ homeBase: '' }, 'Choose a home base'],
    [{ homeBase: 'ZZZZ' }, 'doesn\'t know an airport called “ZZZZ”'],
    [{ difficulty: 'impossible' as Difficulty }, 'Choose a difficulty']
  ])('explains what to fix for %o', (changes, message) => {
    expect(() => checkSetup(input(changes), airports)).toThrow(message)
  })

  it('suggests a callsign from the name', () => {
    expect(suggestCallsign('  Coastline Air')).toBe('COASTLINE')
    expect(suggestCallsign("O'Brien & Sons")).toBe('OBRIEN')
    expect(suggestCallsign('Transcontinental Airways')).toBe('TRANSCONTINE')
    expect(suggestCallsign('')).toBe('')
  })
})

describe('starting a company', () => {
  it('starts with the clock running from now and the tuned reputation', () => {
    const { company } = open('standard')
    expect(company).toEqual({
      id: 'c1',
      name: 'Coastline Air',
      callsign: 'COASTLINE',
      homeBase: 'KSAN',
      difficulty: 'standard',
      createdAt: NOW,
      clock: { settledThrough: NOW, pausedAt: null },
      reputation: TUNING.setup.startingReputation,
      seed: 'seed-1'
    })
  })

  it.each(['relaxed', 'standard'] as const)('opens the books with the owner’s capital on %s', (difficulty) => {
    const { ledger, loan } = open(difficulty)
    const capital = TUNING.setup.starting[difficulty].capitalCents
    expect(loan).toBeNull()
    expect(cashCents(ledger.entries())).toBe(capital)
    expect(balanceOf(ledger.entries(), ACCOUNT.ownersCapital)).toBe(capital)
    expect(balanceOf(ledger.entries(), ACCOUNT.loansPayable)).toBe(0)
  })

  it('adds a starting loan on hard', () => {
    const { ledger, loan } = open('hard')
    const { capitalCents, loan: terms } = TUNING.setup.starting.hard
    expect(loan).toEqual({ id: 'l1', ...terms, takenAt: NOW, balanceCents: terms.principalCents, monthlyPaymentCents: 1_216_59, nextPaymentAt: NOW + TUNING.clock.monthMs, paymentsMade: 0 })
    expect(cashCents(ledger.entries())).toBe(capitalCents + terms.principalCents)
    expect(balanceOf(ledger.entries(), ACCOUNT.loansPayable)).toBe(terms.principalCents)
    expect(ledger.entries().map((entry) => entry.source)).toEqual([{ kind: 'setup' }, { kind: 'loan', loanId: 'l1' }])
  })

  it.each(['relaxed', 'standard', 'hard'] as const)('opens balanced books on %s', (difficulty) => {
    const sheet = balanceSheet(open(difficulty).ledger.entries(), NOW)
    expect(sheet.totalAssetsCents).toBe(sheet.totalLiabilitiesCents + sheet.totalEquityCents)
    expect(sheet.totalAssetsCents).toBeGreaterThan(0)
  })

  it('posts nothing new when the opening entries are replayed', () => {
    const { ledger, entries } = open('hard')
    for (const entry of entries) expect(post(ledger, entry, () => 'again').posted).toBe(false)
    expect(ledger.entries()).toHaveLength(2)
  })

  it('gives harder difficulties less of the owner’s own money', () => {
    const [relaxed, standard, hard] = startingMoney()
    expect(relaxed.capitalCents).toBeGreaterThan(standard.capitalCents)
    expect(standard.capitalCents).toBeGreaterThan(hard.capitalCents)
    expect(hard.loan).not.toBeNull()
  })
})

describe('the mode switch', () => {
  it('leaves settings exactly as they are in Journeys mode', () => {
    const settings = { ...DEFAULT_SETTINGS, noTeleport: false, saveAircraftLocation: false }
    expect(effectiveSettings(settings)).toBe(settings)
  })

  it('forces No teleport and Save aircraft location on in Company mode without changing what is stored', () => {
    const settings = { ...DEFAULT_SETTINGS, mode: 'company' as const, noTeleport: false, saveAircraftLocation: false, terrainShading: true }
    expect(effectiveSettings(settings)).toEqual({ ...settings, noTeleport: true, saveAircraftLocation: true })
    expect(settings.noTeleport).toBe(false)
    expect(settings.saveAircraftLocation).toBe(false)
  })

  it('defaults to Journeys mode', () => {
    expect(DEFAULT_SETTINGS.mode).toBe('journeys')
  })

  it('skips the time Company mode was off', () => {
    const running = { settledThrough: NOW, pausedAt: null }
    const paused = pauseClock(running, NOW + 2 * HOUR)
    expect(paused).toEqual({ settledThrough: NOW, pausedAt: NOW + 2 * HOUR })
    // Off for a week: the two hours before the pause are still to be worked out, and the week is not.
    const resumedAt = NOW + 2 * HOUR + 7 * 24 * HOUR
    const resumed = resumeClock(paused, resumedAt)
    expect(resumed.pausedAt).toBeNull()
    expect(resumedAt - resumed.settledThrough).toBe(2 * HOUR)
  })

  it('ignores pausing twice and resuming a running clock', () => {
    const paused = pauseClock({ settledThrough: NOW, pausedAt: null }, NOW + HOUR)
    expect(pauseClock(paused, NOW + 5 * HOUR)).toBe(paused)
    const running = { settledThrough: NOW, pausedAt: null }
    expect(resumeClock(running, NOW + HOUR)).toBe(running)
  })
})

describe('showing money', () => {
  it('writes cents as dollars', () => {
    expect(formatMoney(0)).toBe('$0.00')
    expect(formatMoney(5)).toBe('$0.05')
    expect(formatMoney(123_456_78)).toBe('$123,456.78')
    expect(formatMoney(-20_00)).toBe('−$20.00')
  })

  it('writes basis points as a percentage', () => {
    expect(formatRate(800)).toBe('8%')
    expect(formatRate(725)).toBe('7.25%')
  })
})
