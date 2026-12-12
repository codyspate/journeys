/**
 * Whether the screens on show were built at an older version than the desktop app now runs. The sim loads its
 * tablet's screens as it starts, so after the app updates they stay as they were until the sim is restarted. Pure.
 */
export function screensBehind(screens: string | null | undefined, desktop: string | null | undefined): boolean {
  const [mine, theirs] = [screens, desktop].map((version) => (typeof version === 'string' ? version.trim() : ''))
  return mine !== '' && theirs !== '' && mine !== theirs
}
