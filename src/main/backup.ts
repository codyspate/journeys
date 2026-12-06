import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { BackupManifest } from '../shared/types'

const DATABASE = 'logbook.db'
/** Company mode's own file. Only there once the player has turned Company mode on. */
const COMPANY_DATABASE = 'company.db'
const PHOTOS = 'photos'
const MANIFEST = 'journeys-backup.json'
const PENDING = 'restore-pending'
const BACKUP_VERSION = 1
/** A backup that holds a company. Versions of Journeys from before Company mode refuse it instead of dropping the company. */
const BACKUP_VERSION_WITH_COMPANY = 2

export type { BackupManifest }

const stamp = (date: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}${pad(date.getMinutes())}`
}

function count(db: DatabaseSync, table: string): number {
  try {
    return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n ?? 0)
  } catch {
    return 0
  }
}

/**
 * Writes a complete copy of the player's data into a new, dated folder inside `destination`.
 * The database is copied with VACUUM INTO, so it's consistent even while the app is writing to it.
 */
export function writeBackup(userData: string, destination: string, now = new Date()): { folder: string; manifest: BackupManifest } {
  const folder = join(destination, `Journeys backup ${stamp(now)}`)
  if (existsSync(folder)) throw new Error('A backup from this minute is already there. Wait a minute, or choose another folder.')
  mkdirSync(folder, { recursive: true })

  const db = new DatabaseSync(join(userData, DATABASE))
  try {
    db.exec(`VACUUM INTO '${join(folder, DATABASE).replace(/'/g, "''")}'`)
    const companies = backUpCompany(userData, folder)
    const manifest: BackupManifest = {
      app: 'Journeys',
      version: companies === null ? BACKUP_VERSION : BACKUP_VERSION_WITH_COMPANY,
      createdAt: now.toISOString(),
      flights: count(db, 'flights'),
      journeys: count(db, 'journeys'),
      aircraft: count(db, 'airframes'),
      companies: companies ?? 0
    }
    if (existsSync(join(userData, PHOTOS))) cpSync(join(userData, PHOTOS), join(folder, PHOTOS), { recursive: true })
    writeFileSync(join(folder, MANIFEST), JSON.stringify(manifest, null, 2))
    return { folder, manifest }
  } finally {
    db.close()
  }
}

/** Copies company.db into the backup, if there is one. Returns how many companies it holds, or null with no file. */
function backUpCompany(userData: string, folder: string): number | null {
  if (!existsSync(join(userData, COMPANY_DATABASE))) return null
  const db = new DatabaseSync(join(userData, COMPANY_DATABASE))
  try {
    db.exec(`VACUUM INTO '${join(folder, COMPANY_DATABASE).replace(/'/g, "''")}'`)
    return count(db, 'companies')
  } finally {
    db.close()
  }
}

const VERSION_FILE = 'version.json'
const AUTOMATIC_BACKUPS = 'backups'
const KEEP_AUTOMATIC = 5

/**
 * Run at startup. The first time a new version of Journeys starts, copies the player's data into
 * backups/ first, so an update that mishandled anything can be undone. Keeps the most recent few.
 * Returns the backup folder, or null if this isn't a new version (or there's nothing to back up yet).
 */
export function backupBeforeNewVersion(userData: string, version: string, now = new Date()): string | null {
  const marker = join(userData, VERSION_FILE)
  let previous: string | null = null
  try {
    previous = existsSync(marker) ? (JSON.parse(readFileSync(marker, 'utf8')) as { version?: string }).version ?? null : null
  } catch {
    previous = null
  }

  let folder: string | null = null
  if (previous && previous !== version && existsSync(join(userData, DATABASE))) {
    const destination = join(userData, AUTOMATIC_BACKUPS)
    mkdirSync(destination, { recursive: true })
    folder = writeBackup(userData, destination, now).folder
    const kept = readdirSync(destination)
      .filter((name) => name.startsWith('Journeys backup '))
      .sort()
      .reverse()
    for (const old of kept.slice(KEEP_AUTOMATIC)) rmSync(join(destination, old), { recursive: true, force: true })
  }
  writeFileSync(marker, JSON.stringify({ version }))
  return folder
}

/** Reads a backup folder's description, or explains why it isn't one. */
export function readBackup(folder: string): BackupManifest {
  const manifestPath = join(folder, MANIFEST)
  if (!existsSync(manifestPath) || !existsSync(join(folder, DATABASE))) {
    throw new Error("That folder isn't a Journeys backup. Choose the folder named “Journeys backup” followed by a date.")
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as BackupManifest
  if (manifest.app !== 'Journeys') throw new Error("That folder isn't a Journeys backup.")
  if (manifest.version > BACKUP_VERSION_WITH_COMPANY) throw new Error('That backup was made by a newer version of Journeys. Update Journeys first.')
  // Backups from before Company mode don't say how many companies they hold: none.
  return { ...manifest, companies: manifest.companies ?? 0 }
}

/** Copies a backup next to the live data, to be swapped in the next time the app starts. */
export function stageRestore(userData: string, folder: string): BackupManifest {
  const manifest = readBackup(folder)
  const pending = join(userData, PENDING)
  rmSync(pending, { recursive: true, force: true })
  cpSync(folder, pending, { recursive: true })
  return manifest
}

/**
 * Run at startup, before anything opens the database. Moves the current data into a dated folder,
 * never deleting it, then puts the staged backup in its place. Returns where the old data went.
 * A backup with no company in it, such as one from before Company mode, leaves the current company where it is.
 */
export function applyPendingRestore(userData: string, now = new Date()): string | null {
  const pending = join(userData, PENDING)
  if (!existsSync(join(pending, DATABASE))) return null
  const setAside = join(userData, `before restore ${stamp(now)}`)
  mkdirSync(setAside, { recursive: true })
  for (const name of [DATABASE, `${DATABASE}-wal`, `${DATABASE}-shm`, PHOTOS]) {
    if (existsSync(join(userData, name))) renameSync(join(userData, name), join(setAside, name))
  }
  renameSync(join(pending, DATABASE), join(userData, DATABASE))
  if (existsSync(join(pending, COMPANY_DATABASE))) {
    for (const name of [COMPANY_DATABASE, `${COMPANY_DATABASE}-wal`, `${COMPANY_DATABASE}-shm`]) {
      if (existsSync(join(userData, name))) renameSync(join(userData, name), join(setAside, name))
    }
    renameSync(join(pending, COMPANY_DATABASE), join(userData, COMPANY_DATABASE))
  }
  if (existsSync(join(pending, PHOTOS))) renameSync(join(pending, PHOTOS), join(userData, PHOTOS))
  rmSync(pending, { recursive: true, force: true })
  return setAside
}
