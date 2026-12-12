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
