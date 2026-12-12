/**
 * Journeys on other devices on the same network: the rules for who may look. Pure, so they can be tested; the
 * server that applies them is src/main/lan.ts.
 *
 * There is no code or password: with the setting on, any device on the home network may open Journeys. What keeps
 * it to the home network is that only callers with a home-network address are answered, only under an address
 * that is this computer's own, and only for Journeys' own page.
 */

/** Where other devices find Journeys. Next to the port the sim's tablet uses on this computer. */
export const LAN_PORT = 19742

/**
 * Whether a caller's address is one a home network, this computer itself or a private link such as Tailscale
 * hands out. Anything else is the open internet, which is never answered.
 */
export function homeAddress(address: string | undefined): boolean {
  if (!address) return false
  let text = address.toLowerCase()
  if (text.indexOf('::ffff:') === 0) text = text.slice(7)
  if (text === '::1') return true
  if (text.indexOf(':') >= 0) return /^f[cd]/.test(text) || /^fe[89ab]/.test(text)
  const parts = text.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !(part >= 0 && part <= 255) || Math.floor(part) !== part)) return false
  const [a, b] = parts
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)
}

/**
 * Whether the name a browser used to reach Journeys is one that can only mean this computer on a home network: a
 * home-network address, or a plain local name. A web site elsewhere can point its own name at a home address to
 * reach in through a visitor's browser; refusing every other name stops that.
 */
export function ownName(host: string | undefined): boolean {
  if (!host) return false
  const name = host
    .toLowerCase()
    .replace(/:\d+$/, '')
    .replace(/^\[|\]$/g, '')
  if (homeAddress(name)) return true
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(name)) return false
  return name.indexOf('.') < 0 || /\.(local|lan|home|internal|home\.arpa|ts\.net)$/.test(name)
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
