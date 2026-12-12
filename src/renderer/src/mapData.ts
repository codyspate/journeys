/** Keeps longitudes continuous so a route across the date line doesn't wrap the long way round. */
export function unwrapLongitudes(longitudes: number[]): number[] {
  const result: number[] = []
  for (const longitude of longitudes) {
    const previous = result.at(-1)
    if (previous === undefined) {
      result.push(longitude)
      continue
    }
    let adjusted = longitude
    while (adjusted - previous > 180) adjusted -= 360
    while (adjusted - previous < -180) adjusted += 360
    result.push(adjusted)
  }
  return result
}
