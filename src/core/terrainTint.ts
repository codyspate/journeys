/**
 * Turns an elevation picture (height packed into red, green and blue, the "Terrarium" layout) into shaded, colored
 * ground for the map. Pure: works on the raw bytes of a square picture, in place.
 */

const WATER = [26, 54, 86]
/** Height in feet to a color, low green to high pale rock. */
const RAMP: [number, number, number, number][] = [
  [0, 70, 108, 76],
  [1500, 118, 142, 90],
  [3500, 172, 160, 106],
  [6000, 174, 138, 94],
  [9000, 148, 112, 90],
  [13000, 196, 190, 184]
]

/** How much ground one pixel of a 256-pixel map tile covers, in meters, at the middle of tile row `y`. */
export function tileMetersPerPixel(zoom: number, y: number): number {
  const n = Math.PI - (2 * Math.PI * (y + 0.5)) / Math.pow(2, zoom)
  const lat = Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)))
  return (156543 / Math.pow(2, zoom)) * Math.cos(lat)
}

/**
 * Colors a `size` by `size` elevation picture in place. `bytes` holds four bytes a pixel; `order` says whether they
 * run red, green, blue or blue, green, red (as Windows bitmaps do).
 */
export function tintTerrain(bytes: Uint8Array | Uint8ClampedArray, size: number, metersPerPixel: number, order: 'rgba' | 'bgra' = 'rgba'): void {
  const r = order === 'rgba' ? 0 : 2
  const b = order === 'rgba' ? 2 : 0
  const heights = new Float32Array(size * size)
  for (let i = 0; i < heights.length; i++) heights[i] = bytes[i * 4 + r] * 256 + bytes[i * 4 + 1] + bytes[i * 4 + b] / 256 - 32768
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const i = row * size + column
      const meters = heights[i]
      let color: number[] = WATER
      if (meters > 0) {
        const ft = meters * 3.28084
        let stop = 0
        while (stop < RAMP.length - 2 && ft > RAMP[stop + 1][0]) stop++
        const low = RAMP[stop]
        const high = RAMP[stop + 1]
        const part = Math.max(0, Math.min(1, (ft - low[0]) / (high[0] - low[0])))
        // Light from the north-west: ground rising to the south-east faces it.
        const east = heights[row * size + Math.min(size - 1, column + 1)] - heights[row * size + Math.max(0, column - 1)]
        const south = heights[Math.min(size - 1, row + 1) * size + column] - heights[Math.max(0, row - 1) * size + column]
        const light = 1 + Math.max(-0.3, Math.min(0.3, ((east + south) / metersPerPixel) * 1.5))
        color = [1, 2, 3].map((channel) => Math.round(Math.min(255, (low[channel] + (high[channel] - low[channel]) * part) * light)))
      }
      bytes[i * 4 + r] = color[0]
      bytes[i * 4 + 1] = color[1]
      bytes[i * 4 + b] = color[2]
      bytes[i * 4 + 3] = 255
    }
  }
}
