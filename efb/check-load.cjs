// Loads the tablet bundle with a bare stand-in for the sim's browser: no Intl, no localStorage, and none of the built-in functions added since 2017.
const vm = require('vm'),
  fs = require('fs')
const el = () => new Proxy(function () {}, { get: (t, k) => (k === 'style' ? {} : k === Symbol.toPrimitive ? () => '' : el()), apply: () => el(), set: () => true })
const window = {
  location: { protocol: 'coui:', search: '', href: 'coui://html_ui/x' },
  addEventListener() {},
  removeEventListener() {},
  navigator: { userAgent: 'x' },
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  console
}
window.window = window
window.self = window
window.document = el()
window.document = new Proxy({}, { get: (t, k) => (k === 'getElementById' || k === 'querySelector' ? () => null : el()) })
window.XMLHttpRequest = function () {}
const allowed = [
  'Object',
  'Array',
  'String',
  'Number',
  'Boolean',
  'Symbol',
  'Math',
  'JSON',
  'Date',
  'RegExp',
  'Error',
  'TypeError',
  'RangeError',
  'Promise',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'Function',
  'parseInt',
  'parseFloat',
  'isNaN',
  'isFinite',
  'Infinity',
  'NaN',
  'undefined',
  'Uint8Array',
  'Float32Array',
  'Float64Array',
  'Int32Array',
  'Uint16Array',
  'Uint32Array',
  'Int8Array',
  'Int16Array',
  'Uint8ClampedArray',
  'ArrayBuffer',
  'DataView',
  'Reflect',
  'Proxy',
  'encodeURIComponent',
  'decodeURIComponent',
  'encodeURI',
  'decodeURI',
  'MessageChannel',
  'performance'
]
const ctx = vm.createContext(window)
vm.runInContext(
  `for (const k of Object.getOwnPropertyNames(this)) { if (!${JSON.stringify(allowed)}.includes(k) && !(k in {window:1,self:1,document:1,location:1,navigator:1,addEventListener:1,removeEventListener:1,setTimeout:1,clearTimeout:1,setInterval:1,clearInterval:1,console:1,XMLHttpRequest:1})) { try { delete this[k] } catch (e) {} } }`,
  ctx
)
// Newer built-in functions the sim's browser may not have.
vm.runInContext("for (const [o, names] of [[Array.prototype, ['flat','flatMap','at','findLast','findLastIndex','toSorted','toReversed','with','toSpliced']], [Object, ['fromEntries','hasOwn','groupBy']], [String.prototype, ['matchAll','replaceAll','trimStart','trimEnd','at']], [Promise, ['allSettled','any','withResolvers']], [Promise.prototype, ['finally']], [Symbol, ['asyncIterator']]]) for (const n of names) { try { delete o[n] } catch (e) {} }", ctx)
try {
  vm.runInContext(fs.readFileSync(process.argv[2], 'utf8'), ctx, { filename: 'bundle.js' })
  if (typeof ctx.mountJourneys !== 'function') throw new Error('mountJourneys was not defined')
  console.log('The tablet screens load in a bare browser.')
} catch (e) {
  console.error('The tablet screens would not load in the sim:', e.message)
  process.exit(1)
}
