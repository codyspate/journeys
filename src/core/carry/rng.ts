// A small seeded random generator. The same parts always give the same sequence, so a job board, an AI flight or
// anything else random can be worked out again later and come out the same.

export interface Rng {
  /** A number from 0 up to, but not including, 1. */
  next(): number
  /** A whole number from min to max, both included. */
  int(min: number, max: number): number
  /** A number from min up to max. */
  between(min: number, max: number): number
  chance(probability: number): boolean
  pick<T>(items: readonly T[]): T
  /** Picks by weight. Items with no weight are never picked. Undefined when nothing has any weight. */
  weighted<T>(items: readonly T[], weight: (item: T) => number): T | undefined
}

/** Turns text into a 32-bit number, spreading similar text far apart. */
function hash(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  // A final scramble, since short inputs that differ by one character otherwise start out close together.
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

export function rng(...parts: (string | number)[]): Rng {
  let state = hash(parts.join('\u001f'))
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const self: Rng = {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    between: (min, max) => min + next() * (max - min),
    chance: (probability) => next() < probability,
    pick: (items) => items[Math.floor(next() * items.length)],
    weighted: (items, weight) => {
      const weights = items.map((item) => Math.max(0, weight(item)))
      const total = weights.reduce((sum, w) => sum + w, 0)
      if (!(total > 0)) return undefined
      let roll = next() * total
      for (let i = 0; i < items.length; i++) {
        roll -= weights[i]
        if (roll < 0) return items[i]
      }
      return items[items.length - 1]
    }
  }
  return self
}
