/**
 * Journeys on other devices on the same network: the rules for who may look. Pure, so they can be tested; the
 * server that applies them is src/main/lan.ts.
 *
 * A device is let in once it gives the six-digit code shown in Settings. It is then handed a pass (a long random
 * value kept in a cookie) that every later request must carry. Making a new code throws away the old pass, so
 * every device has to give the new code.
 */

/** Where other devices find Journeys. Next to the port the sim's tablet uses on this computer. */
export const LAN_PORT = 19742

/** The name of the cookie the pass is kept in. */
export const PASS_COOKIE = 'journeys_pass'

/** A six-digit code from a source of whole numbers below a limit, such as node's crypto.randomInt. */
export function newCode(randomBelow: (limit: number) => number): string {
  return String(randomBelow(1_000_000)).padStart(6, '0')
}

/** Whether two secrets are the same, taking as long for a near miss as for a wild guess. */
export function sameSecret(given: unknown, real: string): boolean {
  if (typeof given !== 'string' || !real) return false
  let differ = given.length ^ real.length
  for (let i = 0; i < real.length; i++) differ |= (given.charCodeAt(i % (given.length || 1)) || 0) ^ real.charCodeAt(i)
  return differ === 0
}

/** One cookie's value out of a request's Cookie header. */
export function cookieValue(header: string | undefined, name: string): string | null {
  if (!header) return null
  for (const part of header.split(';')) {
    const at = part.indexOf('=')
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim()
  }
  return null
}

/** How many wrong codes one device may give before it has to wait, and for how long. */
const TRIES = 5
const WAIT_MS = 60_000
/** Wrong codes from everyone together before all new devices wait: a guard against many guessers at once. */
const TRIES_BY_ALL = 40

/** Counts wrong codes, so the code can't be found by trying them all. */
export class PairingGuard {
  private byDevice = new Map<string, { wrong: number; until: number }>()
  private all = { wrong: 0, until: 0 }

  /** How long this device still has to wait before trying a code, in ms. 0 when it may try now. */
  waitMs(device: string, now: number): number {
    const own = this.byDevice.get(device)
    return Math.max(0, (own?.until ?? 0) - now, this.all.until - now)
  }

  wrong(device: string, now: number): void {
    const own = this.byDevice.get(device) ?? { wrong: 0, until: 0 }
    own.wrong++
    if (own.wrong >= TRIES) {
      own.wrong = 0
      own.until = now + WAIT_MS
    }
    this.byDevice.set(device, own)
    if (++this.all.wrong >= TRIES_BY_ALL) {
      this.all.wrong = 0
      this.all.until = now + WAIT_MS
    }
    // Never grows without end, whoever is knocking.
    if (this.byDevice.size > 500) this.byDevice.clear()
  }

  right(device: string): void {
    this.byDevice.delete(device)
  }
}

/**
 * Whether a request that changes or reads anything comes from Journeys' own page on this address, rather than from
 * some other web page open on the same device. Browsers name the page a request comes from in Origin.
 */
export function fromOwnPage(origin: string | undefined, host: string | undefined): boolean {
  if (!host) return false
  if (!origin) return true
  return origin === `http://${host}`
}

/** The addresses to type on another device, from this computer's network cards (as node's os.networkInterfaces gives them). */
export function lanAddresses(cards: Record<string, { address: string; family: string | number; internal: boolean }[] | undefined>, port = LAN_PORT): string[] {
  const found: string[] = []
  for (const name of Object.keys(cards)) {
    for (const card of cards[name] ?? []) {
      const v4 = card.family === 'IPv4' || card.family === 4
      // 169.254 addresses are what a card gives itself when it has no network: no use to another device.
      if (v4 && !card.internal && card.address.indexOf('169.254.') !== 0) found.push(`http://${card.address}:${port}`)
    }
  }
  // Home networks first, since a computer may also have addresses for virtual machines and the like.
  const home = (url: string) => (/\/\/192\.168\./.test(url) ? 0 : /\/\/10\./.test(url) ? 1 : 2)
  return found.sort((a, b) => home(a) - home(b))
}
