// SPIKE. Builds the Journeys tablet app into a package folder the sim can load from its Community folder.
// Needs the MSFS 2024 SDK Samples (for the tablet's own library) and `npm run build:tablet` first.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const sdk = process.env.MSFS2024_SDK || 'C:\\MSFS 2024 SDK\\'
const sample = join(sdk, 'Samples', 'DevmodeProjects', 'EFB', 'PackageSources')
const efbApi = join(sample, 'efb_api', 'dist', 'index.js')
if (!existsSync(efbApi)) throw new Error(`The SDK's EFB sample is not at ${sample}. Install the SDK Samples first.`)
const tablet = join(root, 'out', 'tablet')
if (!existsSync(join(tablet, 'journeys-tablet.js'))) throw new Error('Run `npm run build:tablet` first.')

const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
const pkg = join(root, 'out', 'efb', 'journeys-efb')
const app = join(pkg, 'html_ui', 'efb_ui', 'efb_apps', 'JourneysApp')
rmSync(pkg, { recursive: true, force: true })
mkdirSync(join(app, 'Assets'), { recursive: true })

/** The sim's page already has the SDK loaded as the global `msfssdk`, so it is not bundled. */
const simSdk = {
  name: 'sim-sdk',
  setup(b) {
    b.onResolve({ filter: /^@microsoft\/msfs-sdk$/ }, () => ({ path: 'msfssdk', namespace: 'sim-sdk' }))
    b.onLoad({ filter: /.*/, namespace: 'sim-sdk' }, () => ({ contents: 'module.exports = msfssdk', loader: 'js' }))
  }
}
const bundle = (entry, outfile) =>
  build({ entryPoints: [entry], outfile, bundle: true, keepNames: true, format: 'iife', target: 'es2017', alias: { '@efb/efb-api': efbApi }, plugins: [simSdk], logLevel: 'warning' })

await bundle(join(here, 'src', 'JourneysApp.js'), join(app, 'JourneysApp.js'))
copyFileSync(join(here, 'src', 'app-icon.svg'), join(app, 'Assets', 'app-icon.svg'))
// Written with plain ASCII only, so the sim cannot misread the file's encoding.
const asciiOnly = (text) => text.replace(/[\u0080-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
writeFileSync(join(app, 'journeys-tablet.js'), asciiOnly(readFileSync(join(tablet, 'journeys-tablet.js'), 'utf8')))

// The tablet is one page shared by every app, so Journeys' styles must apply only inside its own element.
const SCOPE = '.journeys-efb'
// The sim's browser ignores `gap` between flexed items. The same space, as margins on the items, is written after
// each such rule. (Grids are not read at all there: the tablet's own stylesheet lays those few out another way.)
const gapsAsMargins = (css) =>
  css.walkRules((rule) => {
    if (rule.parent.type === 'atrule' && /keyframes$/.test(rule.parent.name)) return
    let gap = null
    let grid = false
    let column = false
    rule.walkDecls((decl) => {
      if (decl.prop === 'gap') gap = decl.value.split(/\s+/)
      if (decl.prop === 'display' && /grid/.test(decl.value)) grid = true
      if (decl.prop === 'flex-direction' && /column/.test(decl.value)) column = true
    })
    if (!gap || grid || /calc|var/.test(gap.join(''))) return
    const [row, col = row] = gap
    const items = rule.cloneAfter({ selectors: rule.selectors.map((selector) => `${selector} > *`) })
    items.removeAll()
    if (column) items.append({ prop: 'margin-bottom', value: row })
    else items.append({ prop: 'margin-right', value: col }, { prop: 'margin-bottom', value: row })
  })

const scoped = postcss([
  gapsAsMargins,
  (css) =>
    css.walkRules((rule) => {
      if (rule.parent.type === 'atrule' && /keyframes$/.test(rule.parent.name)) return
      rule.selectors = rule.selectors.map((selector) => {
        if (selector.startsWith(SCOPE) || selector.startsWith('.efb-view')) return selector
        if (/^(:root|html|body)$/.test(selector)) return SCOPE
        if (/^(:root|html|body)\b/.test(selector)) return selector.replace(/^(:root|html|body)/, SCOPE)
        return `${SCOPE} ${selector}`
      })
    })
]).process(readFileSync(join(tablet, 'journeys-tablet.css'), 'utf8'), { from: undefined }).css
writeFileSync(join(app, 'journeys-tablet.css'), scoped)

// What the sim reads to accept a folder as a package: a manifest and a list of every file in it.
const files = []
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path)
    else files.push(path)
  }
}
walk(pkg)
const fileTime = (ms) => Number(BigInt(Math.round(ms)) * 10000n + 116444736000000000n)
const content = files.map((path) => ({ path: relative(pkg, path).replace(/\\/g, '/'), size: statSync(path).size, date: fileTime(statSync(path).mtimeMs) }))
writeFileSync(join(pkg, 'layout.json'), JSON.stringify({ content }, null, 2))
writeFileSync(
  join(pkg, 'manifest.json'),
  JSON.stringify(
    {
      dependencies: [],
      content_type: 'MISC',
      title: 'Journeys (tablet spike)',
      manufacturer: '',
      creator: 'Journeys',
      package_version: version,
      minimum_game_version: '1.0.0',
      release_notes: { neutral: { LastUpdate: '', OlderHistory: '' } },
      total_package_size: String(content.reduce((sum, file) => sum + file.size, 0)).padStart(20, '0')
    },
    null,
    2
  )
)

// The stand-in tablet, for a normal browser.
const standIn = join(root, 'out', 'efb', 'stand-in')
mkdirSync(standIn, { recursive: true })
for (const name of readdirSync(app)) if (name !== 'Assets') copyFileSync(join(app, name), join(standIn, name))
mkdirSync(join(standIn, 'Assets'), { recursive: true })
copyFileSync(join(app, 'Assets', 'app-icon.svg'), join(standIn, 'Assets', 'app-icon.svg'))
copyFileSync(join(here, 'harness', 'index.html'), join(standIn, 'index.html'))
await bundle(join(here, 'harness', 'os.js'), join(standIn, 'os.js'))
execFileSync('tar', ['-xzf', join(sample, 'vendor', 'microsoft-msfs-sdk-2.1.1.tgz').replace(/\\/g, '/'), '--force-local', '-C', standIn.replace(/\\/g, '/'), '--strip-components=1', 'package/msfssdk-iife.js'])
console.log(`Package: ${pkg}\nStand-in: ${join(standIn, 'index.html')}`)
