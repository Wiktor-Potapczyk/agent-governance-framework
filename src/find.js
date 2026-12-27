// find: which files its -delete and -exec reach.
//
// A test answers true, false, or null for "maybe", as for -mtime. A file that an action may reach counts.
// Without another action find prints what it finds, and that is a list: see lists.js.
import { field, filled } from './expand.js'
import { UNKNOWN, hasSign, toRegex } from './patterns.js'

const PLAIN_TESTS = new Set(['-nouser', '-nogroup', '-readable', '-writable', '-executable'])
const ALWAYS_TRUE = new Set(['-true', '-quit', '-mount', '-xdev', '-daystart', '-follow', '-noleaf', '-warn', '-nowarn',
  '-ignore_readdir_race', '-noignore_readdir_race'])

export async function find(args, call) {
  let at = 0
  let follows = false
  for (; /^-([HLP]|O\d?|D)$/.test(args[at]?.text); at++) {
    if (args[at].text === '-D') at++
    else if (args[at].text[1] !== 'O') follows = args[at].text !== '-P'
  }
  const starts = []
  while (at < args.length && !/^(-.|[(),!]$)/.test(args[at].text)) starts.push(args[at++])
  const expression = new Expression(args.slice(at))
  const names = await call.named(starts.length ? starts : [{ ...field('.'), raw: '.' }])
  await call.repeated(async () => {
    for (const action of expression.actions) {
      await act(action, names.map(({ text, raw }) => (
        { start: { ...field(follows ? `${text}/` : text), raw }, reach: expression.reach(action, text) })), call)
    }
  })
}

/** What one action does to the files that it reaches in these places. */
async function act(action, places, call) {
  if (action.prints) return call.list({ places })
  if (action.says) return call.say(UNKNOWN)
  if (action.file) return call.overwrite(action.file)
  const { paths, state } = call
  let { folders } = state
  if (action.inFolder) { // the command stands in the folder of the file, and nobody can tell which one that is
    places = folders.flatMap(folder => places.map(({ start, reach }) => (
      { start: { ...start, text: paths.join(paths.absolute(start.text, folder), '') }, reach })))
    folders = places.map(({ start }) => `${start.text}${UNKNOWN}`)
  }
  const one = call.mark({ places })
  if (action.command) await call.perFile(action.command.map(word => filled(word, '{}', one.text)), folders)
  else call.remove(one)
  call.follower.free(one.text)
}

class Expression {
  actions = []
  least = 0
  most = Infinity
  prunes = true // -delete looks at the content of a folder first, so -prune does nothing then
  narrow = false // is there a test that leaves files out?

  constructor(args) {
    this.args = args
    this.at = 0
    this.test = args.length ? this.list() : () => true
    if (!this.actions.length) this.actions.push({ prints: true, isImplied: true })
  }

  get text() { return this.args[this.at]?.text }

  take(...names) {
    if (!names.includes(this.text)) return false
    this.at++
    return true
  }

  list() {
    let left = this.either()
    while (this.take(',')) {
      const [first, second] = [left, this.either()]
      left = (file, sure) => { first(file, sure); return second(file, sure) }
    }
    return left
  }

  either() {
    let left = this.every()
    while (this.take('-o', '-or')) {
      const [first, second] = [left, this.every()]
      left = (file, sure) => {
        const a = first(file, sure)
        if (a === true) return true
        const b = second(file, sure && a === false)
        return b === true ? true : a === null || b === null ? null : false
      }
    }
    return left
  }

  every() {
    let left = this.not()
    while (this.at < this.args.length && !['-o', '-or', ',', ')'].includes(this.text)) {
      this.take('-a', '-and')
      const [first, second] = [left, this.not()]
      left = (file, sure) => {
        const a = first(file, sure)
        if (a === false) return false
        const b = second(file, sure && a === true)
        return b === false ? false : a === null || b === null ? null : true
      }
    }
    return left
  }

  not() {
    if (this.take('!', '-not')) {
      const test = this.not()
      return (file, sure) => { const a = test(file, sure); return a === null ? null : !a }
    }
    if (this.take('(')) {
      const test = this.list()
      this.take(')')
      return test
    }
    return this.one()
  }

  one() {
    if (this.at >= this.args.length) return () => true
    const { text: name } = this.args[this.at++]
    if (ALWAYS_TRUE.has(name)) return () => true
    switch (name) {
      case '-depth': case '-d': this.prunes = false; return () => true
      case '-delete': this.prunes = false; return this.action({})
      case '-exec': case '-ok': return this.action({ command: this.command() })
      case '-execdir': case '-okdir': return this.action({ command: this.command(), inFolder: true })
      case '-print': case '-print0': return this.action({ prints: true })
      case '-ls': return this.action({ says: true })
      case '-printf': return this.action(/^%p\\[n0]$/.test(this.value().text) ? { prints: true } : { says: true })
      case '-fprint': case '-fprint0': case '-fls': return this.action({ file: this.value() })
      case '-fprintf': return this.action({ file: this.value() }, this.value())
      case '-regextype': this.value(); return () => true
      case '-prune': return (file, sure) => { file.pruned ||= sure; return true }
      case '-mindepth': this.least = Number(this.value().text) || 0; return () => true
      case '-maxdepth': this.most = Number(this.value().text); return () => true
      case '-type': case '-xtype': {
        const { text } = this.value()
        return ({ kind }) => (hasSign(text) ? null : text.includes(kind))
      }
      case '-false': return () => false
    }
    this.narrow = true
    switch (name) {
      case '-empty': return ({ kind }) => (kind === 'f' ? false : null)
      case '-name': case '-iname': return this.pattern(this.value(), name === '-iname', file => file.name, false)
      case '-path': case '-wholename': case '-ipath': case '-iwholename':
        return this.pattern(this.value(), name[1] === 'i', file => file.path, true)
      default:
        if (!PLAIN_TESTS.has(name) && name[0] === '-') this.value()
        return () => null
    }
  }

  value() { return this.args[this.at++] ?? field(UNKNOWN) }

  pattern({ text, pattern }, fold, part, slash) {
    const fits = toRegex(text, { fold, slash })
    if (pattern) return () => null // the shell may have changed it before find sees it
    return file => (hasSign(part(file)) ? null : fits.test(part(file)) && (hasSign(text) ? null : true))
  }

  /** The command of an -exec, up to `;` or `{} +`. */
  command() {
    const command = []
    while (this.at < this.args.length) {
      const one = this.args[this.at++]
      if (one.text === ';' || (one.text === '+' && command.at(-1)?.text === '{}')) break
      command.push(one)
    }
    return command
  }

  action(action) {
    this.actions.push(action)
    return file => { file.reached.add(action); return action.command ? null : true }
  }

  /**
   * Does an action reach the file whose names below the start are `steps`? With `deep`, a folder
   * above the file is enough. `all` says that no test leaves anything out.
   */
  reach(action, start) {
    const root = start.replace(/(.)\/+$/, '$1')
    const reach = (steps, deep) => {
      for (let depth = 0; depth <= Math.min(steps.length, this.most); depth++) {
        const last = depth === steps.length
        const file = {
          name: depth ? steps[depth - 1] : root.slice(root.lastIndexOf('/') + 1) || '/',
          path: [root, ...steps.slice(0, depth)].join('/'),
          kind: last ? 'f' : 'd',
          reached: new Set(),
          pruned: false,
        }
        const isFound = depth >= this.least && this.test(file, true) !== false
        if ((last || deep) && (action.isImplied ? isFound : file.reached.has(action))) return true
        if (file.pruned && this.prunes) return false
      }
      return false
    }
    return Object.assign(reach, { all: !this.narrow })
  }
}
