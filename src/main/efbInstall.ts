import { app } from 'electron'
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { COMMUNITY_FOLDER, EFB_PACKAGE, efbOutOfDate, packagesPathFrom, userCfgCandidates } from '../core/efbInstall'
import type { EfbInstallState } from '../shared/airframe'

/** The tablet app this copy of Journeys carries: beside the app once installed, in the build folder while developing. */
export function carriedPackage(): string | null {
  const places = [join(process.resourcesPath ?? '', 'efb', EFB_PACKAGE), join(app.getAppPath(), 'out', 'efb', EFB_PACKAGE)]
  return places.find((place) => existsSync(join(place, 'layout.json'))) ?? null
}

/** The sim's Community folder, from the sim's own settings file. */
function communityFolder(): string | null {
  for (const file of userCfgCandidates(process.env.LOCALAPPDATA, process.env.APPDATA)) {
    try {
      const packages = packagesPathFrom(readFileSync(file, 'utf8'))
      if (packages && existsSync(join(packages, COMMUNITY_FOLDER))) return join(packages, COMMUNITY_FOLDER)
    } catch {
      // Not this version of the sim.
    }
  }
  return null
}

const read = (file: string) => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/**
 * Puts the tablet app in the sim's Community folder, or replaces it when Journeys carries a newer one. Only ever
 * touches its own `journeys-efb` folder there. The sim reads add-ons as it starts, so a new copy shows after the
 * sim's next start.
 */
export function syncEfb(): EfbInstallState {
  const carried = carriedPackage()
  if (!carried) return { state: 'no-package', folder: null }
  const community = communityFolder()
  if (!community) return { state: 'no-sim', folder: null }
  const target = join(community, EFB_PACKAGE)
  const installed = read(join(target, 'layout.json'))
  if (!efbOutOfDate(installed, readFileSync(join(carried, 'layout.json'), 'utf8'))) return { state: 'current', folder: target }
  try {
    rmSync(target, { recursive: true, force: true })
    cpSync(carried, target, { recursive: true })
    return { state: installed === null ? 'installed' : 'updated', folder: target }
  } catch (error) {
    return { state: 'failed', folder: target, message: error instanceof Error ? error.message : String(error) }
  }
}
