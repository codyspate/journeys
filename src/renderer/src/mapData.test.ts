import { describe, expect, it } from 'vitest'
import { unwrapLongitudes } from './mapData'

describe('unwrapLongitudes', () => {
  it('leaves ordinary routes alone', () => {
    expect(unwrapLongitudes([-120, -110, -100])).toEqual([-120, -110, -100])
  })

  it('stays continuous across the date line in both directions', () => {
    expect(unwrapLongitudes([170, -175])).toEqual([170, 185])
    expect(unwrapLongitudes([-175, 170])).toEqual([-175, -190])
  })
})
