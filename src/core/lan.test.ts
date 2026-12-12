import { describe, expect, it } from 'vitest'
import { fromOwnPage, homeAddress, lanAddresses, ownName } from './lan'

describe('homeAddress', () => {
  it('accepts home-network, own-computer and private-link addresses', () => {
    for (const address of ['192.168.68.20', '10.0.0.7', '172.16.4.1', '172.31.255.254', '127.0.0.1', '100.95.212.33', '::1', '::ffff:192.168.1.5', 'fe80::1c2a:3b4c', 'fd12:3456::1'])
      expect(homeAddress(address)).toBe(true)
  })
  it('refuses addresses on the open internet, and nonsense', () => {
    for (const address of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '192.169.1.1', '::ffff:203.0.113.9', '2001:db8::1', '', 'not an address', '192.168.1']) expect(homeAddress(address)).toBe(false)
    expect(homeAddress(undefined)).toBe(false)
  })
})

describe('ownName', () => {
  it("accepts this computer's own addresses and local names", () => {
    for (const host of ['192.168.68.142:19742', '127.0.0.1:19742', 'localhost:19742', 'flightpc:19742', 'flightpc.local:19742', 'flightpc.tail1234.ts.net:19742', '[::1]:19742']) expect(ownName(host)).toBe(true)
  })
  it('refuses names a web site elsewhere could point at a home address', () => {
    for (const host of ['evil.example.com:19742', '192.168.68.142.example.com', '8.8.8.8:19742', 'a b', '']) expect(ownName(host)).toBe(false)
    expect(ownName(undefined)).toBe(false)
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
