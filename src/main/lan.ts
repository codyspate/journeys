import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { fromOwnPage, homeAddress, LAN_PORT, lanAddresses, ownName } from '../core/lan'
import type { LanState } from '../shared/lan'

/**
 * Journeys on other devices on the same network: a phone or another computer opens this computer's address in a
 * browser and gets the same screens the sim's tablet shows, to look in on a flight from another room.
 *
 * Off unless the player turns it on. There is no code: any device on the home network may open it, and nothing
 * from outside one is answered; see src/core/lan.ts for the rules. It is plain http, meant for a home network:
 * nothing here goes through the internet.
 */

const PAGE_HEAD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#0b0f14"><title>Journeys EFB</title>`

// Phone browsers disagree about how tall a page is once their own bars are counted, so the page takes the
// smallest of the heights the browser reports, checked again as the bars come and go. That keeps the tabs at the
// bottom on screen.
const APP_PAGE = `${PAGE_HEAD}<link rel="stylesheet" href="/journeys-tablet.css"><style>html,body{margin:0;height:100%;background:#0b0f14;overflow:hidden}#journeys-tablet{position:fixed;top:0;left:0;right:0;bottom:0;background:#05080d}</style></head><body><div id="journeys-tablet"></div><script>window.journeysRemote = true;(function(){var el=document.getElementById('journeys-tablet');function fit(){var view=window.visualViewport;var seen=[window.innerHeight,document.documentElement.clientHeight,view&&view.height].filter(function(h){return h>100});if(seen.length)el.style.maxHeight=Math.floor(Math.min.apply(null,seen))+'px'}fit();window.addEventListener('resize',fit);window.addEventListener('orientationchange',fit);if(window.visualViewport)window.visualViewport.addEventListener('resize',fit);setInterval(fit,2000)})()</script><script src="/journeys-tablet.js"></script></body></html>`

const FILES: Record<string, string> = { '/journeys-tablet.js': 'text/javascript; charset=utf-8', '/journeys-tablet.css': 'text/css; charset=utf-8' }

export class LanServer {
  private server: Server | null = null
  private problem: string | null = null

  /**
   * `calls` are the same ones the sim's tablet may make. `appFolder` finds the folder holding the tablet screens'
   * script and styles, or null when this copy of Journeys was built without them.
   */
  constructor(
    private readonly calls: Record<string, (...args: unknown[]) => unknown>,
    private readonly appFolder: () => string | null
  ) {}

  state(): LanState {
    return { on: this.server !== null, addresses: this.server ? lanAddresses(networkInterfaces()) : [], problem: this.problem }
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
    // Only devices on the home network, reaching this computer by its own address, are answered at all.
    if (!homeAddress(request.socket.remoteAddress) || !ownName(request.headers.host)) return send(403, { error: 'Journeys only answers on your home network.' })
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

    if (request.method === 'GET' && (path === '/' || path === '/index.html')) return page(APP_PAGE)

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
