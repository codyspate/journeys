import { describe, expect, it } from 'vitest'
import { screensBehind } from './version'

describe('screensBehind', () => {
  it('is false when both are at the same version', () => {
    expect(screensBehind('0.7.4', '0.7.4')).toBe(false)
  })
  it('is true when the desktop app has moved on', () => {
    expect(screensBehind('0.7.3', '0.7.4')).toBe(true)
  })
  it('is false until both versions are known', () => {
    expect(screensBehind('0.7.3', null)).toBe(false)
    expect(screensBehind('', '0.7.4')).toBe(false)
    expect(screensBehind(undefined, undefined)).toBe(false)
  })
})

describe('versionAfter', () => {
  it('compares each number in turn', async () => {
    const { versionAfter } = await import('./version')
    expect(versionAfter('0.8.1', '0.8.0')).toBe(true)
    expect(versionAfter('v0.10.0', '0.9.9')).toBe(true)
    expect(versionAfter('1.0.0', '0.99.99')).toBe(true)
    expect(versionAfter('0.8.0', '0.8.0')).toBe(false)
    expect(versionAfter('0.7.9', '0.8.0')).toBe(false)
  })
  it('is false for anything that is not a version', async () => {
    const { versionAfter } = await import('./version')
    expect(versionAfter('', '0.8.0')).toBe(false)
    expect(versionAfter('latest', '0.8.0')).toBe(false)
    expect(versionAfter(null, undefined)).toBe(false)
  })
})
