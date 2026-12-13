/**
 * Whether the screens on show were built at an older version than the desktop app now runs. The sim loads its
 * tablet's screens as it starts, so after the app updates they stay as they were until the sim is restarted. Pure.
 */
/**
 * Whether one version comes after another: 0.8.1 after 0.8.0, 0.10.0 after 0.9.9. A leading "v" is ignored, and so is
 * anything after the three numbers. False when either isn't a version. Pure.
 */
export function versionAfter(candidate: string | null | undefined, current: string | null | undefined): boolean {
  const parts = (version: string | null | undefined) => {
    const found = typeof version === 'string' ? /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim()) : null
    return found ? [Number(found[1]), Number(found[2]), Number(found[3])] : null
  }
  const [theirs, mine] = [parts(candidate), parts(current)]
  if (!theirs || !mine) return false
  for (let i = 0; i < 3; i++) if (theirs[i] !== mine[i]) return theirs[i] > mine[i]
  return false
}

export function screensBehind(screens: string | null | undefined, desktop: string | null | undefined): boolean {
  const [mine, theirs] = [screens, desktop].map((version) => (typeof version === 'string' ? version.trim() : ''))
  return mine !== '' && theirs !== '' && mine !== theirs
}
