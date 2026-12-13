import { app, net } from 'electron'
import { autoUpdater } from 'electron-updater'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { versionAfter } from '../core/version'
import type { UpdateState } from '../shared/types'

/**
 * Which copy of Journeys this is. The usual one updates itself from GitHub Releases. One built for a site that hosts
 * every download itself, such as Flightsim.to, never downloads anything: it only says when a newer version is out.
 */
export interface Edition {
  /** Where this copy came from and where its updates are, as the player knows it. Null for the usual copy. */
  store: string | null
  /** The page to get a newer version from, when it is known. */
  listing: string | null
}

const STORES: Record<string, string> = { flightsim: 'Flightsim.to' }

/** Read from the package file the app was built with: `npm run dist:flightsim` writes the edition into it. */
export function editionOf(appPath: string): Edition {
  try {
    const built = JSON.parse(readFileSync(join(appPath, 'package.json'), 'utf8')) as { journeysEdition?: unknown; flightsimListing?: unknown }
    const store = typeof built.journeysEdition === 'string' ? (STORES[built.journeysEdition] ?? null) : null
    const listing = typeof built.flightsimListing === 'string' && built.flightsimListing.startsWith('https://flightsim.to/') ? built.flightsimListing : null
    return { store, listing: store ? listing : null }
  } catch {
    return { store: null, listing: null }
  }
}

/** Where the newest version's number is read from by a copy that doesn't update itself. Nothing is downloaded. */
const LATEST_URL = 'https://api.github.com/repos/codyspate/journeys/releases/latest'

/** Updates are looked for at start and then every few hours while Journeys stays open. */
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000

/**
 * Keeps the installed app up to date from GitHub Releases. Updates download quietly; installing waits
 * for the player, and never happens while a flight is being recorded. Closing Journeys installs a
 * downloaded update too. A copy built for a site that hosts its own downloads only says a newer version is out.
 */
export class Updates {
  private state: UpdateState = { kind: 'idle', current: app.getVersion() }

  constructor(
    private readonly edition: Edition,
    private readonly flightInProgress: () => boolean,
    private readonly onChange: (state: UpdateState) => void
  ) {}

  get current(): UpdateState {
    return this.state
  }

  start(): void {
    // A development copy has nothing to update from.
    if (!app.isPackaged) {
      this.set({ kind: 'development', current: app.getVersion() })
      return
    }
    if (this.edition.store) {
      void this.look()
      setInterval(() => void this.look(), CHECK_EVERY_MS).unref()
      return
    }
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.on('checking-for-update', () => this.set({ kind: 'checking', current: app.getVersion() }))
    autoUpdater.on('update-not-available', () => this.set({ kind: 'up-to-date', current: app.getVersion() }))
    autoUpdater.on('update-available', (info) => this.set({ kind: 'downloading', current: app.getVersion(), version: info.version }))
    autoUpdater.on('update-downloaded', (info) =>
      this.set({
        kind: 'ready',
        current: app.getVersion(),
        version: info.version,
        notes: typeof info.releaseNotes === 'string' ? info.releaseNotes : null
      })
    )
    autoUpdater.on('error', (error) => {
      console.error('Update check failed:', error)
      this.set({ kind: 'error', current: app.getVersion(), message: 'Couldn’t check for updates. Journeys will try again later.' })
    })
    void this.check()
    setInterval(() => void this.check(), CHECK_EVERY_MS).unref()
  }

  async check(): Promise<UpdateState> {
    if (!app.isPackaged) return this.state
    if (this.edition.store) return this.look()
    // A downloaded update stays ready; checking again would only download it twice.
    if (this.state.kind === 'ready' || this.state.kind === 'downloading') return this.state
    try {
      await autoUpdater.checkForUpdates()
    } catch {
      // Reported through the 'error' event.
    }
    return this.state
  }

  /** Reads the newest version's number and says so if it is newer than this copy. Downloads nothing. */
  private async look(): Promise<UpdateState> {
    const current = app.getVersion()
    const store = this.edition.store ?? ''
    this.set({ kind: 'checking', current })
    try {
      const response = await net.fetch(LATEST_URL, { headers: { 'User-Agent': `Journeys/${current}`, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) })
      if (!response.ok) throw new Error(`The answer was ${response.status}.`)
      const latest = ((await response.json()) as { tag_name?: unknown }).tag_name
      const version = typeof latest === 'string' ? latest.replace(/^v/, '') : ''
      this.set(versionAfter(version, current) ? { kind: 'available', current, version, where: store, url: this.edition.listing } : { kind: 'up-to-date', current })
    } catch (error) {
      console.error('Update check failed:', error)
      this.set({ kind: 'error', current, message: 'Couldn’t check for a newer version. Journeys will try again later.' })
    }
    return this.state
  }

  install(): void {
    if (this.state.kind !== 'ready') throw new Error('There’s no update ready to install.')
    if (this.flightInProgress()) {
      throw new Error('A flight is being recorded. Land and park first, or just close Journeys afterward and the update installs then.')
    }
    // Quietly install and open the new version.
    autoUpdater.quitAndInstall(true, true)
  }

  private set(state: UpdateState): void {
    this.state = state
    this.onChange(state)
  }
}
