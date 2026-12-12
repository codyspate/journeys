import { randomBytes, randomInt } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { cookieValue, fromOwnPage, LAN_PORT, lanAddresses, newCode, PairingGuard, PASS_COOKIE, sameSecret } from '../core/lan'
import type { LanState } from '../shared/lan'

/**
 * Journeys on other devices on the same network: a phone or another computer opens this computer's address in a
 * browser and gets the same screens the sim's tablet shows, to look in on a flight from another room.
 *
 * Off unless the player turns it on. Nothing is answered until a device has given the code shown in Settings; see
 * src/core/lan.ts for the rules. It is plain http, meant for a home network: nothing here goes through the internet.
 */

interface Kept {
  code: string
  pass: string
}

const PAGE_HEAD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="theme-color" content="#0b0f14"><title>Journeys EFB</title>`

const PAIR_PAGE = `${PAGE_HEAD}<style>
html,body{margin:0;height:100%;background:#0b0f14;color:#e8edf2;font:16px/1.4 system-ui,sans-serif}
form{max-width:320px;margin:0 auto;padding:18vh 20px 0;text-align:center}
h1{font-size:22px;margin:0 0 6px}p{margin:0 0 18px;color:#9aa7b4}
input{width:100%;box-sizing:border-box;padding:14px;font-size:28px;letter-spacing:.3em;text-align:center;border-radius:8px;border:1px solid #2a3440;background:#131a22;color:inherit}
button{width:100%;margin-top:12px;padding:14px;font-size:17px;border:0;border-radius:8px;background:#f0a830;color:#111}
#said{min-height:1.4em;margin-top:14px;color:#f0a830}small{display:block;margin-top:26px;color:#6f7c89}
</style></head><body><form id="pair"><h1>Journeys EFB</h1><p>Type the code shown in Journeys on your computer, under More, Settings.</p>
<input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" aria-label="Code" autofocus><button>Open</button><div id="said" role="status"></div><small>For flight simulation only.</small></form>
<script>
document.getElementById('pair').onsubmit = function (event) {
  event.preventDefault()
  var said = document.getElementById('said')
  var request = new XMLHttpRequest()
  request.open('POST', '/pair')
  request.setRequestHeader('content-type', 'application/json')
  request.onload = function () {
    if (request.status === 200) return location.reload()
    try { said.textContent = JSON.parse(request.responseText).error } catch (e) { said.textContent = "That didn't work. Try again." }
  }
  request.onerror = function () { said.textContent = "Couldn't reach Journeys on your computer." }
  request.send(JSON.stringify({ code: document.getElementById('code').value }))
}
</script></body></html>`

// Phone browsers disagree about how tall a page is once their own bars are counted, so the page takes the
// smallest of the heights the browser reports, checked again as the bars come and go. That keeps the tabs at the
// bottom on screen.
const APP_PAGE = `${PAGE_HEAD}<link rel="stylesheet" href="/journeys-tablet.css"><style>html,body{margin:0;height:100%;background:#0b0f14;overflow:hidden}#journeys-tablet{position:fixed;top:0;left:0;right:0;bottom:0;box-sizing:border-box;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);background:#05080d}</style></head><body><div id="journeys-tablet"></div><script>window.journeysRemote = true;(function(){var el=document.getElementById('journeys-tablet');function fit(){var view=window.visualViewport;var seen=[window.innerHeight,document.documentElement.clientHeight,view&&view.height].filter(function(h){return h>100});if(seen.length)el.style.maxHeight=Math.floor(Math.min.apply(null,seen))+'px'}fit();window.addEventListener('resize',fit);window.addEventListener('orientationchange',fit);if(window.visualViewport)window.visualViewport.addEventListener('resize',fit);setInterval(fit,2000)})()</script><script src="/journeys-tablet.js"></script></body></html>`

const FILES: Record<string, string> = { '/journeys-tablet.js': 'text/javascript; charset=utf-8', '/journeys-tablet.css': 'text/css; charset=utf-8' }

export class LanServer {
  private server: Server | null = null
  private kept: Kept
  private guard = new PairingGuard()
  private problem: string | null = null

  /**
   * `calls` are the same ones the sim's tablet may make. `appFolder` finds the folder holding the tablet screens'
   * script and styles, or null when this copy of Journeys was built without them.
   */
  constructor(
    private readonly calls: Record<string, (...args: unknown[]) => unknown>,
    private readonly file: string,
    private readonly appFolder: () => string | null
  ) {
    this.kept = this.read() ?? this.fresh()
  }

  private read(): Kept | null {
    try {
      if (!existsSync(this.file)) return null
      const kept = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Kept>
      return typeof kept.code === 'string' && /^\d{6}$/.test(kept.code) && typeof kept.pass === 'string' && kept.pass.length >= 32 ? { code: kept.code, pass: kept.pass } : null
    } catch {
      return null
    }
  }

  private fresh(): Kept {
    const kept = { code: newCode(randomInt), pass: randomBytes(32).toString('hex') }
    try {
      writeFileSync(this.file, JSON.stringify(kept))
    } catch (error) {
      console.error('[network] could not save the code:', error)
    }
    return kept
  }

  /** A new code. Every device that was let in has to give it. */
  newCode(): LanState {
    this.kept = this.fresh()
    this.guard = new PairingGuard()
    return this.state()
  }

  state(): LanState {
    return { on: this.server !== null, addresses: this.server ? lanAddresses(networkInterfaces()) : [], code: this.kept.code, problem: this.problem }
  }

  private allowed(request: IncomingMessage): boolean {
    return sameSecret(cookieValue(request.headers.cookie, PASS_COOKIE), this.kept.pass)
  }

  private answer(request: IncomingMessage, response: ServerResponse): void {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      response.end(JSON.stringify(body))
    }
    const page = (html: string) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' })
      response.end(html)
    }
    const path = (request.url ?? '/').split('?')[0]
    // Only Journeys' own page on this address may ask for anything: another site open on the device is refused.
    if (!fromOwnPage(request.headers.origin, request.headers.host)) return send(403, { error: 'Not for this page' })
    const body = (then: (parsed: Record<string, unknown>) => void) => {
      let text = ''
      request.on('data', (chunk) => {
        text += chunk
        if (text.length > 100_000) request.destroy()
      })
      request.on('end', () => {
        try {
          const parsed: unknown = JSON.parse(text)
          then(parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {})
        } catch {
          send(400, { error: "Journeys couldn't read that." })
        }
      })
    }

    if (request.method === 'POST' && path === '/pair') {
      const device = request.socket.remoteAddress ?? 'unknown'
      const wait = this.guard.waitMs(device, Date.now())
      if (wait > 0) return send(429, { error: `Too many wrong codes. Try again in ${Math.ceil(wait / 1000)} seconds.` })
      return body(({ code }) => {
        if (!sameSecret(typeof code === 'string' ? code.trim() : code, this.kept.code)) {
          this.guard.wrong(device, Date.now())
          return send(401, { error: "That isn't the code Journeys is showing." })
        }
        this.guard.right(device)
        // Kept for a year, sent only to this address, and never readable by a page's own scripts.
        response.setHeader('set-cookie', `${PASS_COOKIE}=${this.kept.pass}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Strict`)
        send(200, { ok: true })
      })
    }

    if (request.method === 'GET' && (path === '/' || path === '/index.html')) return page(this.allowed(request) ? APP_PAGE : PAIR_PAGE)
    if (!this.allowed(request)) return send(401, { error: 'This device needs the code again.' })

    if (request.method === 'GET' && FILES[path]) {
      const folder = this.appFolder()
      try {
        if (!folder) throw new Error('no folder')
        response.writeHead(200, { 'content-type': FILES[path], 'cache-control': 'no-cache' })
        response.end(readFileSync(join(folder, path.slice(1))))
      } catch {
        send(404, { error: "This copy of Journeys doesn't have the screens for other devices." })
      }
      return
    }
    if (request.method !== 'POST' || path !== '/call') return send(404, { error: 'Not found' })
    body(({ method, args }) => {
      const call = typeof method === 'string' && Object.prototype.hasOwnProperty.call(this.calls, method) ? this.calls[method] : undefined
      if (!call) return send(404, { error: `Unknown call ${String(method)}` })
      void (async () => {
        try {
          send(200, { result: (await call(...(Array.isArray(args) ? args : []))) ?? null })
        } catch (error) {
          send(500, { error: error instanceof Error ? error.message : String(error) })
        }
      })()
    })
  }

  // JOURNEYS_LAN_PORT lets a test copy run beside the installed app, which holds the usual port.
  start(port = Number(process.env.JOURNEYS_LAN_PORT) || LAN_PORT): Promise<LanState> {
    if (this.server) return Promise.resolve(this.state())
    return new Promise((resolve) => {
      const server = createServer((request, response) => {
        try {
          this.answer(request, response)
        } catch (error) {
          console.error('[network] a request failed:', error)
          if (!response.headersSent) response.writeHead(500)
          response.end()
        }
      })
      server.once('error', (error: NodeJS.ErrnoException) => {
        this.problem = error.code === 'EADDRINUSE' ? `Another program is already using port ${port} on this computer.` : "Journeys couldn't start listening on the network."
        console.error('[network] could not start:', error)
        resolve(this.state())
      })
      server.listen(port, '0.0.0.0', () => {
        this.server = server
        this.problem = null
        console.log(`[network] other devices can open ${lanAddresses(networkInterfaces()).join(', ') || `port ${port}`}`)
        resolve(this.state())
      })
    })
  }

  stop(): LanState {
    this.server?.close()
    this.server?.closeAllConnections()
    this.server = null
    this.problem = null
    return this.state()
  }
}
