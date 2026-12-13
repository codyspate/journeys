import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { emptyBook, pictureOf, readBoundaries, readTracons, readVatspy, stationsOnline, type VatsimBook, type VatsimPicture } from '../core/vatsim'
import type { VatsimState, VatsimStation } from '../shared/vatsim'

/** Where everything comes from. Nothing else is ever asked. */
const LIVE_URL = 'https://data.vatsim.net/v3/vatsim-data.json'
const FILES_URL = 'https://api.vatsim.net/api/map_data/'
const VATSPY_FROM = 'https://github.com/vatsimnetwork/vatspy-data-project/'
const TRACON_URL = 'https://github.com/vatsimnetwork/simaware-tracon-project/releases/latest/download/TRACONBoundaries.geojson'

/** VATSIM writes its list every 15 seconds; once a minute is plenty for a map and is gentle on its servers. */
const LIVE_MS = 60_000
/** A list this old is no longer shown as the network now. */
const STALE_MS = 5 * 60_000
/** After VATSIM says no, how long before asking again. */
const REFUSED_MS = 10 * 60_000
/** How often to look for newer files of airspace outlines. They change about once a month. */
const FILES_CHECK_MS = 24 * 3_600_000
const TRACON_MS = 7 * 24 * 3_600_000
const MOST_BYTES = 20_000_000

type Get = (url: string) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>
interface Kept {
  /** The version of the center sector files that is on disk. */
  version: string | null
  checkedAt: number
  traconAt: number
}

/**
 * Who is controlling on VATSIM, asked for only while VATSIM mode is on and only when something wants to show it.
 * The files of airspace outlines are fetched once into the app's own folder and looked at again now and then.
 */
export class VatsimService {
  private book: VatsimBook = emptyBook()
  private bookRead = false
  private filing: Promise<void> | null = null
  private online: { at: number | null; stations: VatsimStation[] } | null = null
  private drawn: VatsimPicture | null = null
  private askedAt = 0
  private gotAt = 0
  private waitUntil = 0
  private asking: Promise<void> | null = null

  constructor(
    private readonly folder: string,
    private readonly get: Get,
    private readonly now: () => number = Date.now
  ) {}

  /** The network as it is now, or as near to now as is known. */
  async picture(): Promise<{ state: VatsimState; picture: VatsimPicture | null }> {
    this.files()
    const now = this.now()
    if (now - this.askedAt >= LIVE_MS && now >= this.waitUntil && !this.asking) {
      this.askedAt = now
      this.asking = this.ask().finally(() => (this.asking = null))
    }
    // The first look waits for the answer; later ones show what is known while a new list is on its way.
    if (!this.online && this.asking) await this.asking
    if (!this.online || this.now() - this.gotAt > STALE_MS) return { state: 'failed', picture: null }
    this.drawn ??= pictureOf(this.online, this.book)
    return { state: this.book.boundaries.size > 0 ? 'ok' : 'partial', picture: this.drawn }
  }

  private async ask(): Promise<void> {
    try {
      const response = await this.get(LIVE_URL)
      if (!response.ok) {
        if (response.status === 403 || response.status === 429) this.waitUntil = this.now() + REFUSED_MS
        return
      }
      const online = stationsOnline(JSON.parse(await response.text()))
      this.online = online
      this.gotAt = this.now()
      this.drawn = null
    } catch {
      // Nothing came: what is known stays until it is too old to show.
    }
  }

  private path(name: string) {
    return join(this.folder, name)
  }

  private kept(): Kept {
    try {
      const kept = JSON.parse(readFileSync(this.path('kept.json'), 'utf8')) as Partial<Kept>
      return { version: typeof kept.version === 'string' ? kept.version : null, checkedAt: Number(kept.checkedAt) || 0, traconAt: Number(kept.traconAt) || 0 }
    } catch {
      return { version: null, checkedAt: 0, traconAt: 0 }
    }
  }

  private save(name: string, text: string) {
    mkdirSync(this.folder, { recursive: true })
    writeFileSync(this.path(`${name}.new`), text)
    renameSync(this.path(`${name}.new`), this.path(name))
  }

  /** Reads the files on disk into what is looked up, leaving out any that are missing or broken. */
  private read() {
    const book = emptyBook()
    const part = (name: string, into: (text: string) => void) => {
      try {
        if (existsSync(this.path(name))) into(readFileSync(this.path(name), 'utf8'))
      } catch (error) {
        console.error(`Could not read VATSIM's ${name}:`, error)
      }
    }
    part('VATSpy.dat', (text) => readVatspy(text, book))
    part('Boundaries.geojson', (text) => readBoundaries(JSON.parse(text), book))
    part('TRACONBoundaries.geojson', (text) => readTracons(JSON.parse(text), book))
    this.book = book
    this.bookRead = true
    this.drawn = null
  }

  private async fetched(url: string): Promise<string> {
    const response = await this.get(url)
    if (!response.ok) throw new Error(`${url} answered ${response.status}.`)
    const text = await response.text()
    if (text.length > MOST_BYTES) throw new Error(`${url} is larger than expected.`)
    return text
  }

  /** Reads the files the first time, and fetches them when there are none or it has been a while. Never waited on. */
  private files() {
    if (!this.bookRead) this.read()
    if (this.filing) return
    const kept = this.kept()
    const now = this.now()
    const missing = this.book.firs.length === 0 || this.book.boundaries.size === 0
    const wantCenters = missing || now - kept.checkedAt > FILES_CHECK_MS
    const wantTracons = this.book.tracons.length === 0 || now - kept.traconAt > TRACON_MS
    // After a failure it is an hour before the next try, so a broken connection isn't asked over and over.
    if ((!wantCenters && !wantTracons) || now - this.filedAt < 3_600_000) return
    this.filedAt = now
    this.filing = (async () => {
      let changed = false
      if (wantCenters) {
        try {
          const listed = JSON.parse(await this.fetched(FILES_URL)) as Record<string, unknown>
          const version = typeof listed.current_commit_hash === 'string' ? listed.current_commit_hash : null
          const dat = listed.vatspy_dat_url
          const shapes = listed.fir_boundaries_geojson_url
          if (version && typeof dat === 'string' && typeof shapes === 'string' && dat.startsWith(VATSPY_FROM) && shapes.startsWith(VATSPY_FROM)) {
            if (missing || version !== kept.version) {
              const [datText, shapesText] = await Promise.all([this.fetched(dat), this.fetched(shapes)])
              // Each is read once before it is kept, so a broken download never replaces a good file.
              readVatspy(datText)
              readBoundaries(JSON.parse(shapesText))
              this.save('VATSpy.dat', datText)
              this.save('Boundaries.geojson', shapesText)
              changed = true
            }
            kept.version = version
            kept.checkedAt = this.now()
          }
        } catch (error) {
          console.error("Could not fetch VATSIM's center sectors:", error)
        }
      }
      if (wantTracons) {
        try {
          const text = await this.fetched(TRACON_URL)
          if (readTracons(JSON.parse(text)).tracons.length === 0) throw new Error('The file of approach areas had none in it.')
          this.save('TRACONBoundaries.geojson', text)
          kept.traconAt = this.now()
          changed = true
        } catch (error) {
          console.error("Could not fetch VATSIM's approach areas:", error)
        }
      }
      try {
        this.save('kept.json', JSON.stringify(kept))
      } catch (error) {
        console.error('Could not note which VATSIM files are kept:', error)
      }
      if (changed) this.read()
    })().finally(() => (this.filing = null))
  }

  private filedAt = 0
}
