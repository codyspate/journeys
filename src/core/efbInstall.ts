/**
 * Where the sim keeps add-ons, and whether the tablet app there is the one this version of Journeys carries.
 * Pure: the files are read and written in src/main.
 */

/** The folder inside the sim's packages folder that holds add-ons. */
export const COMMUNITY_FOLDER = 'Community'
/** The tablet app's own folder there. */
export const EFB_PACKAGE = 'journeys-efb'

/**
 * Where Microsoft Flight Simulator 2024 may keep its UserCfg.opt, most likely first: the Microsoft Store and Xbox
 * app version, then Steam. `localAppData` and `appData` are the two Windows folders of those names.
 */
export function userCfgCandidates(localAppData: string | undefined, appData: string | undefined): string[] {
  const found: string[] = []
  if (localAppData) found.push(`${localAppData}\\Packages\\Microsoft.Limitless_8wekyb3d8bbwe\\LocalCache\\UserCfg.opt`)
  if (appData) found.push(`${appData}\\Microsoft Flight Simulator 2024\\UserCfg.opt`)
  return found
}

/** The packages folder named in a UserCfg.opt, on its `InstalledPackagesPath "..."` line. */
export function packagesPathFrom(userCfg: string): string | null {
  const line = /^\s*InstalledPackagesPath\s+"([^"\r\n]+)"/m.exec(userCfg)
  const path = line?.[1].trim().replace(/[\\/]+$/, '')
  return path ? path : null
}

/**
 * Whether the tablet app in the sim needs copying again. Each copy of it lists its files, with their sizes, in a
 * layout file; when the sim's list differs from the one Journeys carries, or isn't there, it is out of date.
 */
export function efbOutOfDate(installedLayout: string | null, carriedLayout: string): boolean {
  const plain = (text: string) => text.replace(/\s+/g, '')
  return installedLayout === null || plain(installedLayout) !== plain(carriedLayout)
}
