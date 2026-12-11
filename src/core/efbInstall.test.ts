import { describe, expect, it } from 'vitest'
import { efbOutOfDate, packagesPathFrom, userCfgCandidates } from './efbInstall'

describe('userCfgCandidates', () => {
  it('looks in the Store version first, then Steam', () => {
    expect(userCfgCandidates('C:\\Users\\me\\AppData\\Local', 'C:\\Users\\me\\AppData\\Roaming')).toEqual([
      'C:\\Users\\me\\AppData\\Local\\Packages\\Microsoft.Limitless_8wekyb3d8bbwe\\LocalCache\\UserCfg.opt',
      'C:\\Users\\me\\AppData\\Roaming\\Microsoft Flight Simulator 2024\\UserCfg.opt'
    ])
  })

  it('leaves out a folder that Windows did not name', () => {
    expect(userCfgCandidates(undefined, undefined)).toEqual([])
  })
})

describe('packagesPathFrom', () => {
  it('reads the packages folder from its line', () => {
    const text = '{Video\n\tVSync 1\n}\nInstalledPackagesPath "D:\\MSFS 2024\\Packages"\n'
    expect(packagesPathFrom(text)).toBe('D:\\MSFS 2024\\Packages')
  })

  it('drops a slash left on the end', () => {
    expect(packagesPathFrom('InstalledPackagesPath "D:\\Sim\\Packages\\"')).toBe('D:\\Sim\\Packages')
  })

  it('finds nothing when the line is missing or empty', () => {
    expect(packagesPathFrom('{Video\n}\n')).toBeNull()
    expect(packagesPathFrom('InstalledPackagesPath ""')).toBeNull()
  })
})

describe('efbOutOfDate', () => {
  const carried = '{"content":[{"path":"manifest.json","size":120}]}'

  it('needs copying when the sim has none', () => {
    expect(efbOutOfDate(null, carried)).toBe(true)
  })

  it('is current when the lists match, however they are spaced', () => {
    expect(efbOutOfDate('{ "content": [ { "path": "manifest.json", "size": 120 } ] }\r\n', carried)).toBe(false)
  })

  it('needs copying when a file changed', () => {
    expect(efbOutOfDate('{"content":[{"path":"manifest.json","size":118}]}', carried)).toBe(true)
  })
})
