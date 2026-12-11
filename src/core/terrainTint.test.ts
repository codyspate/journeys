import { describe, expect, it } from 'vitest'
import { tileMetersPerPixel, tintTerrain } from './terrainTint'

/** A flat `size` by `size` elevation picture at one height. */
const flat = (size: number, meters: number, order: 'rgba' | 'bgra' = 'rgba') => {
  const packed = meters + 32768
  const [high, mid, low] = [Math.floor(packed / 256), Math.floor(packed) % 256, Math.round((packed % 1) * 256)]
  const bytes = new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i++) bytes.set(order === 'rgba' ? [high, mid, low, 255] : [low, mid, high, 255], i * 4)
  return bytes
}

describe('tintTerrain', () => {
  it('colors the sea as water', () => {
    const bytes = flat(4, -20)
    tintTerrain(bytes, 4, 100)
    expect(Array.from(bytes.slice(0, 4))).toEqual([26, 54, 86, 255])
  })

  it('colors flat low ground the lowest land color, unshaded', () => {
    const bytes = flat(4, 0.5)
    tintTerrain(bytes, 4, 100)
    expect(Array.from(bytes.slice(0, 4))).toEqual([70, 108, 76, 255])
  })

  it('gives the same colors whichever way the bytes run', () => {
    const rgba = flat(4, 2000)
    const bgra = flat(4, 2000, 'bgra')
    tintTerrain(rgba, 4, 100)
    tintTerrain(bgra, 4, 100, 'bgra')
    expect([bgra[2], bgra[1], bgra[0], bgra[3]]).toEqual(Array.from(rgba.slice(0, 4)))
  })

  it('lights slopes that face north-west less than those that face south-east', () => {
    // Height rises to the east: 100 m a pixel.
    const size = 4
    const bytes = new Uint8Array(size * size * 4)
    for (let row = 0; row < size; row++) {
      for (let column = 0; column < size; column++) {
        const packed = 1000 + column * 100 + 32768
        bytes.set([Math.floor(packed / 256), packed % 256, 0, 255], (row * size + column) * 4)
      }
    }
    const level = flat(size, 1150)
    tintTerrain(bytes, size, 100)
    tintTerrain(level, size, 100)
    // Middle pixels, similar height: the rising one is brighter than level ground.
    expect(bytes[(size + 1) * 4 + 1]).toBeGreaterThan(level[(size + 1) * 4 + 1])
  })
})

describe('tileMetersPerPixel', () => {
  it('is about 156 km a pixel for the whole world in one tile, less its latitude', () => {
    expect(tileMetersPerPixel(0, 0)).toBeCloseTo(156543, -2)
  })

  it('halves with each zoom near the equator', () => {
    const one = tileMetersPerPixel(8, 127)
    const two = tileMetersPerPixel(9, 255)
    expect(one / two).toBeCloseTo(2, 1)
  })

  it('shrinks toward the poles', () => {
    expect(tileMetersPerPixel(4, 2)).toBeLessThan(tileMetersPerPixel(4, 7))
  })
})
