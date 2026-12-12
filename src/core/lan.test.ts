import { describe, expect, it } from 'vitest'
import { cookieValue, fromOwnPage, lanAddresses, newCode, PairingGuard, sameSecret } from './lan'

describe('pairing code', () => {
  it('is always six digits', () => {
    expect(newCode(() => 0)).toBe('000000')
    expect(newCode(() => 42)).toBe('000042')
    expect(newCode(() => 999_999)).toBe('999999')
  })

  it('matches only the exact secret', () => {
    expect(sameSecret('123456', '123456')).toBe(true)
    expect(sameSecret('123457', '123456')).toBe(false)
    expect(sameSecret('12345', '123456')).toBe(false)
    expect(sameSecret('1234567', '123456')).toBe(false)
    expect(sameSecret('', '123456')).toBe(false)
    expect(sameSecret(123456, '123456')).toBe(false)
    expect(sameSecret(undefined, '123456')).toBe(false)
    expect(sameSecret('', '')).toBe(false)
  })
})

describe('cookieValue', () => {
  it('finds one cookie among several', () => {
    expect(cookieValue('a=1; journeys_pass=abc; b=2', 'journeys_pass')).toBe('abc')
    expect(cookieValue('xjourneys_pass=no', 'journeys_pass')).toBeNull()
    expect(cookieValue(undefined, 'journeys_pass')).toBeNull()
  })
})

describe('PairingGuard', () => {
  it('makes a device wait after five wrong codes, and only that device', () => {
    const guard = new PairingGuard()
    for (let i = 0; i < 4; i++) guard.wrong('phone', 1000)
    expect(guard.waitMs('phone', 1000)).toBe(0)
    guard.wrong('phone', 1000)
    expect(guard.waitMs('phone', 1000)).toBe(60_000)
    expect(guard.waitMs('laptop', 1000)).toBe(0)
    expect(guard.waitMs('phone', 61_000)).toBe(0)
  })

  it('forgets wrong tries once the right code is given', () => {
    const guard = new PairingGuard()
    for (let i = 0; i < 4; i++) guard.wrong('phone', 0)
    guard.right('phone')
    guard.wrong('phone', 0)
    expect(guard.waitMs('phone', 0)).toBe(0)
  })

  it('makes everyone wait when many devices guess at once', () => {
    const guard = new PairingGuard()
    for (let i = 0; i < 40; i++) guard.wrong(`device ${i}`, 0)
    expect(guard.waitMs('someone new', 0)).toBe(60_000)
  })
})

describe('fromOwnPage', () => {
  it("accepts Journeys' own page and refuses another site's", () => {
    expect(fromOwnPage('http://192.168.1.20:19742', '192.168.1.20:19742')).toBe(true)
    expect(fromOwnPage(undefined, '192.168.1.20:19742')).toBe(true)
    expect(fromOwnPage('http://evil.example', '192.168.1.20:19742')).toBe(false)
    expect(fromOwnPage('http://192.168.1.20:19742', undefined)).toBe(false)
  })
})

describe('lanAddresses', () => {
  it('lists the addresses another device can reach, home network first', () => {
    const cards = {
      Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
      Virtual: [{ address: '172.20.0.1', family: 'IPv4', internal: false }],
      Dead: [{ address: '169.254.3.4', family: 'IPv4', internal: false }],
      WiFi: [
        { address: 'fe80::1', family: 'IPv6', internal: false },
        { address: '192.168.1.20', family: 'IPv4', internal: false }
      ]
    }
    expect(lanAddresses(cards)).toEqual(['http://192.168.1.20:19742', 'http://172.20.0.1:19742'])
    expect(lanAddresses({})).toEqual([])
  })
})
