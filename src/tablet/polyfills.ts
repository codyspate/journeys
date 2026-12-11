/**
 * The sim's tablet runs an older browser that lacks some newer built-in functions. Code shared with the desktop
 * window uses them freely, some of it as the script loads, so the missing ones are filled in here first. Must stay
 * the first import of the tablet's entry file.
 */
type Any = any

const add = (target: Any, name: string, value: Any) => {
  if (typeof target[name] !== 'function') Object.defineProperty(target, name, { value, writable: true, configurable: true })
}

const flatten = (list: Any[], depth: number): Any[] => list.reduce((out: Any[], item: Any) => (Array.isArray(item) && depth > 0 ? out.concat(flatten(item, depth - 1)) : out.concat([item])), [])
const index = (length: number, n: number) => {
  const at = Math.trunc(n) || 0
  return at < 0 ? at + length : at
}

add(Array.prototype, 'flat', function (this: Any[], depth = 1) {
  return flatten(this, depth)
})
add(Array.prototype, 'flatMap', function (this: Any[], fn: Any, self?: Any) {
  return flatten(this.map(fn, self), 1)
})
add(Array.prototype, 'at', function (this: Any[], n: number) {
  return this[index(this.length, n)]
})
add(Array.prototype, 'findLast', function (this: Any[], fn: Any, self?: Any) {
  for (let i = this.length - 1; i >= 0; i--) if (fn.call(self, this[i], i, this)) return this[i]
  return undefined
})
add(Array.prototype, 'findLastIndex', function (this: Any[], fn: Any, self?: Any) {
  for (let i = this.length - 1; i >= 0; i--) if (fn.call(self, this[i], i, this)) return i
  return -1
})
add(String.prototype, 'at', function (this: string, n: number) {
  const text = String(this)
  return text.charAt(index(text.length, n)) || undefined
})
add(String.prototype, 'trimStart', function (this: string) {
  return String(this).replace(/^\s+/, '')
})
add(String.prototype, 'trimEnd', function (this: string) {
  return String(this).replace(/\s+$/, '')
})
add(String.prototype, 'replaceAll', function (this: string, find: Any, replacement: Any) {
  if (find instanceof RegExp) return String(this).replace(find, replacement)
  return String(this).split(String(find)).join(typeof replacement === 'function' ? replacement(String(find)) : String(replacement))
})
add(Object, 'fromEntries', (entries: Iterable<[Any, Any]>) => {
  const out: Any = {}
  Array.from(entries).forEach(([key, value]) => {
    out[key] = value
  })
  return out
})
add(Object, 'hasOwn', (object: Any, key: Any) => Object.prototype.hasOwnProperty.call(object, key))
add(Promise.prototype, 'finally', function (this: Promise<Any>, done: () => Any) {
  return this.then(
    (value) => Promise.resolve(done()).then(() => value),
    (reason) =>
      Promise.resolve(done()).then(() => {
        throw reason
      })
  )
})
add(Promise, 'allSettled', (items: Iterable<Any>) =>
  Promise.all(
    Array.from(items).map((item) =>
      Promise.resolve(item).then(
        (value) => ({ status: 'fulfilled', value }),
        (reason) => ({ status: 'rejected', reason })
      )
    )
  )
)

export {}
