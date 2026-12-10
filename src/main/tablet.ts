import { createServer, type Server } from 'node:http'

/** Where the in-sim tablet app finds the running desktop app. Fixed, since the tablet app has no way to look it up. */
export const TABLET_PORT = 19741

/** The page the sim's tablet runs its apps in. Found by logging what the tablet sent. */
export const SIM_ORIGIN = 'coui://html_ui'

/**
 * SPIKE. Lets the Journeys app on the sim's tablet ask the desktop app for what it shows. Only the calls listed in
 * `calls` are answered. It listens on this computer only, and answers only pages it was told to: the sim's own, and
 * any named in JOURNEYS_TABLET_ORIGINS for trying the tablet app in a browser. A web page open in a browser on this
 * computer is refused.
 */
export class TabletServer {
  private server: Server | null = null
  readonly origins = new Set<string>()

  constructor(
    private readonly calls: Record<string, (...args: unknown[]) => unknown>,
    private readonly allowed: string[] = [SIM_ORIGIN]
  ) {}

  start(port = TABLET_PORT): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer((request, response) => {
        const origin = request.headers.origin ?? '(none)'
        if (!this.origins.has(origin)) {
          this.origins.add(origin)
          console.log(`[tablet] first request from origin ${origin}, user agent ${request.headers['user-agent'] ?? '(none)'}`)
        }
        response.setHeader('Access-Control-Allow-Origin', request.headers.origin ?? '*')
        response.setHeader('Access-Control-Allow-Headers', 'content-type')
        response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        response.setHeader('Access-Control-Allow-Private-Network', 'true')
        const send = (status: number, body: unknown) => {
          response.writeHead(status, { 'content-type': 'application/json' })
          response.end(JSON.stringify(body))
        }
        if (!request.headers.origin || !this.allowed.includes(request.headers.origin)) return send(403, { error: 'Not for this page' })
        if (request.method === 'OPTIONS') return void response.writeHead(204).end()
        if (request.method === 'GET' && request.url === '/ping') return send(200, { journeys: true, calls: Object.keys(this.calls) })
        if (request.method !== 'POST' || request.url !== '/call') return send(404, { error: 'Not found' })
        let body = ''
        request.on('data', (chunk) => {
          body += chunk
          if (body.length > 100_000) request.destroy()
        })
        request.on('end', () => {
          void (async () => {
            try {
              const { method, args } = JSON.parse(body) as { method?: string; args?: unknown[] }
              const call = method ? this.calls[method] : undefined
              if (!call) return send(404, { error: `Unknown call ${String(method)}` })
              send(200, { result: (await call(...(Array.isArray(args) ? args : []))) ?? null })
            } catch (error) {
              send(500, { error: error instanceof Error ? error.message : String(error) })
            }
          })()
        })
      })
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        this.server = server
        resolve()
      })
    })
  }

  stop(): void {
    this.server?.close()
    this.server = null
  }
}
