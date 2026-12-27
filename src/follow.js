// Follows a command line from left to right and notes what it would delete, overwrite or throw away.
// It runs nothing. Where it cannot tell which way the command goes, it follows every way.
//
// follow(tree, folder, disk) returns a list of effects. losses.js finds out what each one costs.
//
//   remove     path, levels, dots, deep             files or folders are deleted
//   overwrite  path, levels, dots, deep, like       a file gets new content, or a new one comes. `isNamed`: the command
//                                                   itself names that file
//   create     path                                 something new comes, unless it stands there already
//   away       from, to                             a file or folder moves
//   gather     places                               files of a find or a list move into one folder, each with its own name
//   unknown    program, what, above, end            a target that nobody can tell; `above` is a folder that holds it, or null,
//                                                   and `end` the end of its path, as far as it is known
//   discard, arrive, refused, hidden, clean, staging, worktree, branches, rewind, stashes, popped, push, safety: see git.js
//
// `levels` holds one pattern per level below `path`. `deep` takes in everything below. `like` is a folder:
// only names that also exist there are overwritten. After a find, `reach` tells which files it means. `loose` is an
// argument of which only the beginning is known: then the effect hits one of the files, and nobody can tell which.
// `list` is an argument out of a list of files, see lists.js: then it hits only some of those that `reach` takes.
// `isTracked`: git tracks all files of that list.
// `follows`: a link stands for the folder that it names, because the argument ends with a slash.
// Every effect also carries `moves`: what the command had moved before, as [{ from, to, by }]. `from` is a path, or a
// place with `reach` when nobody can tell which of its files moved; its path is UNKNOWN when nobody can tell anything,
// and `what` names the argument. `by` marks a place that is another one for each file of a find or a list, such as
// `old/{}`: a move with the same `by` brought another file to another place.
import { arithmetic, expand, field, itemsAt, texts, trim } from './expand.js'
import {
  FOUND, FRESH, LISTED, OWN, PLAIN, UNKNOWN, few, hasName, hasSign, isListed, isMarked, isOpen, isWild, known, knownEnd, listed, markAt, quote,
  split, toRegex, unquote,
} from './patterns.js'
import { programs } from './programs.js'
import { Unreadable, parse } from './shell.js'

const STEPS = 20_000 // commands followed before AGF gives up on a line
const NODES = 60_000 // the same for every part of a line, such as the rounds of loops inside loops
const CALLS = 30 // functions inside functions
const WAYS = 64 // ways in which the words of one command can come out

const NUMBERS = new Set(['?', '$', '!', '-', 'RANDOM', 'SECONDS', 'EPOCHSECONDS', 'LINENO', 'PPID', 'BASHPID', 'UID',
  'EUID', 'SHLVL', 'HOSTNAME', 'USER', 'LOGNAME', 'USERNAME'])
const WRITES = new Set(['>', '>|', '&>', '>&'])

export async function follow(tree, folder, disk) {
  const follower = new Follower(disk)
  await follower.shell(tree, start(await disk.spellings(folder)), { input: UNKNOWN, output: null })
  return follower.effects
}

/** What is known about the shell at one point. A state never changes; a command makes a new one. */
const start = folders => ({
  folders, // where the shell may be
  before: folders, // where `cd -` goes
  stack: [], // pushd
  vars: new Map(), // name -> possible values
  functions: new Map(), // name -> possible bodies
  args: [], // $1, $2 ...
  options: { errexit: false, noglob: false, dotglob: false, globstar: false },
  trap: null, // what runs when the shell ends
  disk: { // what the command did to the disk so far; this outlives a subshell
    moves: [], // [{ from, to }]
    made: [], // folders it made
    gone: [], // paths it deleted or moved away
    added: false, // did it run `git add`?
    forced: [], // what `git add -f` may have added although git ignores it: [{ folders, paths }]
    bases: [], // commits that `git reset` and the like went back to: [{ folder, rev }]
    rules: [], // where the .gitignore files come from by now: [{ folder, rev, switched, untracked, removed }], see git.js
    committed: false, // did it run `git commit`?
    fetched: false, // did it run `git fetch`? The remote branch, when it names one
    remotes: false, // or change where a remote is?
    stashed: null, // what `git stash` put away: { untracked, ignored, maybe }
    shifted: false, // did it take a stash off the list, so that the others have new numbers?
    switched: [], // [{ folder, name, made, from, maybe }]: `made` a new branch `from` a commit
  },
})

const unique = list => [...new Set(list)]
const both = state => ({ yes: state, no: state })

class Follower {
  effects = []
  /**
   * What the signs for the files of a find or a list stand for: one of `names`, or of the files in `places`, each
   * { start, reach }: they stand at `start` or below it. `reach(steps, deep)`: can these names lead from the start to
   * one of the files, or with `deep` to something in one of them? `tracked`: places where git tracks them all.
   * `n`: a number of its own, because a sign can be used again.
   */
  marks = new Map()
  signs = 0
  shorter = new Map() // what trimmed() has found
  steps = 0
  nodes = 0
  calls = 0
  /** Where `exit`, `return`, `break` and `continue` leave the state. */
  frame = { exits: [], returns: null, loops: [] }

  constructor(disk) {
    this.disk = disk
    this.paths = disk.paths
    this.outside = disk.host.variables
  }

  /** Follows one node. Returns { yes, no }: the state after success and after failure, null when impossible. */
  run(node, state, io) {
    if (++this.nodes > NODES) throw new Unreadable('it has too many steps')
    return this[node.type](node, state, io)
  }

  /** Follows a tree in a shell of its own. Returns the state in which it ends, or null when it cannot. */
  async shell(tree, state, io) {
    const outer = this.frame
    this.frame = { exits: [], returns: null, loops: [] }
    const end = await this.run(tree, { ...state, trap: null }, io)
    const last = this.joined(end.yes, end.no, ...this.frame.exits)
    this.frame = outer
    if (!last?.trap) return last
    return this.shell(parse(last.trap), { ...last, trap: null }, io)
  }

  // --- states ---

  joined(...states) { return states.reduce((a, b) => this.join(a, b), null) }

  /** The state when either may be true. */
  join(a, b) {
    if (!a || !b || a === b) return a ?? b
    const either = (x, y) => (x === y ? x : unique([...x, ...y]))
    return {
      ...a,
      folders: few(either(a.folders, b.folders)),
      before: few(either(a.before, b.before)),
      vars: this.joinVars(a.vars, b.vars),
      functions: joinMaps(a.functions, b.functions, either),
      options: {
        errexit: a.options.errexit && b.options.errexit,
        noglob: a.options.noglob && b.options.noglob,
        dotglob: a.options.dotglob || b.options.dotglob,
        globstar: a.options.globstar || b.options.globstar,
      },
      trap: a.trap ?? b.trap,
      disk: a.disk === b.disk ? a.disk : {
        moves: either(a.disk.moves, b.disk.moves),
        made: a.disk.made.filter(folder => b.disk.made.includes(folder)),
        gone: either(a.disk.gone, b.disk.gone),
        added: a.disk.added || b.disk.added,
        forced: either(a.disk.forced, b.disk.forced),
        bases: either(a.disk.bases, b.disk.bases),
        rules: either(a.disk.rules, b.disk.rules),
        committed: a.disk.committed || b.disk.committed,
        fetched: a.disk.fetched || b.disk.fetched,
        remotes: a.disk.remotes || b.disk.remotes,
        stashed: a.disk.stashed === b.disk.stashed ? a.disk.stashed : { ...a.disk.stashed ?? b.disk.stashed, maybe: true },
        shifted: a.disk.shifted || b.disk.shifted,
        switched: joinSwitched(a.disk.switched, b.disk.switched),
      },
    }
  }

  joinVars(a, b) {
    if (a === b) return a
    const unset = name => [this.outside[name] ?? UNKNOWN]
    const out = new Map()
    for (const name of new Set([...a.keys(), ...b.keys()])) {
      const [x, y] = [a.get(name) ?? unset(name), b.get(name) ?? unset(name)]
      out.set(name, x === y ? x : few(unique([...x, ...y])))
    }
    return out
  }

  /** A state that a command can change while its words are worked out. */
  scope(state) {
    const scope = {
      state,
      lookup: name => this.lookup(name, scope.state),
      assign: (name, values) => {
        scope.state = { ...scope.state, vars: new Map(scope.state.vars).set(name, few(values)) }
      },
      output: async tree => {
        const output = { text: '' }
        const end = await this.shell(tree, scope.state, { input: UNKNOWN, output })
        if (end) scope.state = { ...scope.state, disk: end.disk }
        return output.text
      },
      trimmed: (name, cut, op) => this.trimmed(name, cut, op),
    }
    return scope
  }

  // --- signs for the files of a find or a list ---

  /** A new sign for these files. When none is left, nobody can tell which files they are. */
  sign(files, [first, last]) {
    for (let code = first; code <= last; code++) {
      const sign = String.fromCharCode(code)
      if (this.marks.has(sign)) continue
      this.marks.set(sign, { ...files, n: ++this.signs })
      return sign
    }
    return UNKNOWN
  }

  /** After the command of a find its sign can stand for others, unless a list still counts on it. */
  free(sign) {
    const isUsed = [...this.marks.values()].some(({ places = [] }) => places.some(({ start }) => start.text.includes(sign)))
    if (!isUsed) this.marks.delete(sign)
  }

  /** What `${name%cut}` and its relatives can be. These are other files, so they get a sign too, each time the same. */
  trimmed(name, cut, op) {
    if (op === '#' && cut === './') return name // the same file
    const files = this.marks.get(name)
    if (!files) return UNKNOWN
    const key = `${files.n} ${op} ${cut}`
    if (!this.shorter.has(key)) {
      const { names = [], places = [] } = files
      const parts = places.map(place => shorten(place, cut, op))
      this.shorter.set(key, !parts.every(Boolean) ? UNKNOWN : this.sign({
        names: [...names.map(one => trim(one, cut, op)), ...parts.flatMap(part => part.names)], places: parts.flatMap(part => part.places),
      }, isListed(name) ? LISTED : FOUND))
    }
    return this.shorter.get(key)
  }

  lookup(name, state) {
    if (state.vars.has(name)) return state.vars.get(name)
    if (name === '@' || name === '*') return [state.args]
    const { args } = state
    if (name === '#') return [args.some(isOpen) ? PLAIN : String(args.length)]
    if (/^[1-9]\d*$/.test(name)) return args.length >= name || args.some(isOpen) ? [...new Set(itemsAt(args, name - 1))] : undefined
    if (name === 'PWD') return state.folders
    if (name === 'OLDPWD') return state.before
    if (NUMBERS.has(name)) return [PLAIN]
    return this.outside[name] === undefined ? undefined : [this.outside[name]]
  }

  // --- lists and conditions ---

  async list({ items }, state, io) {
    let end = { yes: state, no: null }
    for (const item of items) {
      const now = this.join(end.yes, end.no)
      if (!now) break
      end = await this.run(item, now, io)
      if (end.no && now.options.errexit && !['and', 'or', 'not'].includes(item.type)) {
        this.frame.exits.push(end.no)
        end = { yes: end.yes, no: null }
      }
    }
    return end
  }

  async and({ left, right }, state, io) {
    const first = await this.run(left, state, io)
    if (!first.yes) return first
    const second = await this.run(right, first.yes, io)
    return { yes: second.yes, no: this.join(first.no, second.no) }
  }

  async or({ left, right }, state, io) {
    const first = await this.run(left, state, io)
    if (!first.no) return first
    const second = await this.run(right, first.no, io)
    return { yes: this.join(first.yes, second.yes), no: second.no }
  }

  async not({ body }, state, io) {
    const { yes, no } = await this.run(body, state, io)
    return { yes: no, no: yes }
  }

  async pipe({ parts }, state, io) {
    let { disk } = state
    let { input } = io
    for (const [at, part] of parts.entries()) {
      const output = at === parts.length - 1 ? io.output : { text: '' }
      const end = await this.shell(part, { ...state, disk }, { input, output })
      disk = end?.disk ?? disk
      input = output?.text
    }
    return both({ ...state, disk })
  }

  async subshell(node, state, io) {
    const [now, inner] = await this.opened(node, state, io)
    const end = await this.shell(node.body, now, inner)
    return both({ ...now, disk: end?.disk ?? now.disk })
  }

  async group(node, state, io) {
    const [now, inner] = await this.opened(node, state, io)
    return this.run(node.body, now, inner)
  }

  async if(node, state, io) {
    let [now, inner] = await this.opened(node, state, io)
    const ways = []
    for (const { test, body } of node.clauses) {
      const { yes, no } = await this.run(test, now, inner)
      if (yes) ways.push(io => this.run(body, yes, io))
      now = no
      if (!now) break
    }
    if (now) ways.push(io => (node.otherwise ? this.run(node.otherwise, now, io) : { yes: now, no: null }))
    return this.ways(ways, inner)
  }

  async case(node, state, io) {
    const [now, inner] = await this.opened(node, state, io)
    const scope = this.scope(now)
    const words = await texts(node.word, scope)
    const ways = []
    let open = true
    for (const { patterns, body } of node.arms) {
      const fits = await this.fits(patterns, words, scope)
      if (fits !== 'no') ways.push(io => this.run(body, scope.state, io))
      if (fits === 'yes') { open = false; break }
    }
    if (open) ways.push(() => ({ yes: scope.state, no: null }))
    return this.ways(ways, inner)
  }

  async fits(patterns, words, scope) {
    let sure = true
    for (const word of patterns) {
      if (word.raw === '*') return 'yes'
      const [[one] = []] = await expand(word, scope, { split: false })
      const pattern = one ? one.pattern ?? quote(one.text) : ''
      if (words.length > 1 || hasSign(words[0] + pattern)) sure = false
      else if (toRegex(pattern, { slash: true }).test(words[0])) return 'yes'
    }
    return sure ? 'no' : 'maybe'
  }

  /** Follows several ways from one point. When they print different things, the output is unknown. */
  async ways(ways, io) {
    const ends = []
    const prints = new Set()
    for (const way of ways) {
      const output = io.output && { text: '' }
      ends.push(await way({ ...io, output }))
      if (output) prints.add(output.text)
    }
    if (prints.size) io.output.text += prints.size === 1 ? [...prints][0] : UNKNOWN
    return { yes: this.joined(...ends.map(({ yes }) => yes)), no: this.joined(...ends.map(({ no }) => no)) }
  }

  // --- loops and functions ---

  async for(node, state, io) {
    const [now, inner] = await this.opened(node, state, io)
    const scope = this.scope(now)
    const ways = node.words ? await this.words(node.words, scope) : [now.args.map(field)]
    const names = unique((await Promise.all(ways.map(way => this.names(way, scope.state)))).flat())
    // an unknown item can stand for many
    const items = names.flatMap(name => (isOpen(name) ? [name, name] : [name]))
    let round = 0
    return this.loops(scope.state, async state => {
      if (round === items.length) return null
      const { vars } = state
      return this.run(node.body, { ...state, vars: new Map(vars).set(node.name, [items[round++]]) }, inner)
    })
  }

  /** while, until and for ((;;)). Two rounds show what a second one adds to the first. */
  async loop(node, state, io) {
    const [now, inner] = await this.opened(node, state, io)
    let round = 0
    return this.loops(now, async state => {
      const test = await this.run(node.test, state, inner)
      const after = this.join(test.yes, test.no)
      if (after) this.frame.loops.at(-1).breaks.push(after)
      return after && round++ < 2 ? this.run(node.body, after, inner) : null
    })
  }

  /** Runs rounds until one returns null. */
  async loops(state, round) {
    const loop = { breaks: [], continues: [] }
    this.frame.loops.push(loop)
    let now = state
    while (now) {
      const end = await round(now)
      if (!end) break
      now = this.joined(end.yes, end.no, ...loop.continues.splice(0))
    }
    this.frame.loops.pop()
    const after = this.joined(now, ...loop.breaks)
    return both(after)
  }

  function({ name, body }, state) {
    return { yes: { ...state, functions: new Map(state.functions).set(name, [body]) }, no: null }
  }

  async call(bodies, args, state, io) {
    if (this.calls >= CALLS) return both(state)
    const outer = this.frame
    const returns = []
    const names = await this.names(args, state)
    this.calls++
    this.frame = { ...outer, returns, loops: [] }
    const end = await this.ways(bodies.map(body => io => this.run(body, { ...state, args: names }, io)), io)
    this.frame = outer
    this.calls--
    const back = state && (after => after && { ...after, args: state.args })
    return { yes: back(this.joined(end.yes, ...returns)), no: back(this.joined(end.no, ...returns)) }
  }

  // --- commands ---

  async check(node, state, io) {
    const [now] = await this.opened(node, state, io)
    const scope = this.scope(now)
    for (const word of node.words) {
      for (const part of word.parts) {
        if (part.type === 'math') await arithmetic(part, scope)
        else if (part.type !== 'text') await expand({ ...word, parts: [part] }, scope, { split: false })
      }
    }
    return both(scope.state)
  }

  async simple(node, state, io) {
    if (++this.steps > STEPS) throw new Unreadable('it has too many steps')
    const scope = this.scope(state)
    const ways = await this.words(node.words, scope)
    const inner = await this.redirects(node.redirects, scope, io)
    const before = scope.state
    await this.assigns(node.assigns, scope)
    const declares = /^(export|declare|typeset|local|readonly)$/.test(node.words[0]?.raw)
    if (declares || !node.words.length) {
      // `A=b` always works, but `A=$(command)` fails when the command does
      const runs = node.assigns.some(({ value, items = [] }) => [value, ...items ?? []].some(word => /\$\(|`/.test(word?.raw)))
      return { yes: scope.state, no: runs && !declares ? scope.state : null }
    }

    const run = argv => async io => {
      if (!argv.length) return both(scope.state)
      const end = await this.command(argv, scope.state, io)
      return node.assigns.length ? { yes: restored(end.yes), no: restored(end.no) } : end
    }
    // in `A=b command`, A holds only while the command runs
    const restored = state => {
      if (!state) return state
      const vars = new Map(state.vars)
      for (const { name } of node.assigns) {
        if (before.vars.has(name)) vars.set(name, before.vars.get(name))
        else vars.delete(name)
      }
      return { ...state, vars }
    }
    return ways.length === 1 ? run(ways[0])(inner) : this.ways(ways.map(run), inner)
  }

  /** Runs a command whose arguments are worked out. */
  async command(argv, state, io) {
    const [first, ...args] = argv
    const bodies = state.functions.get(first.text)
    if (bodies) return this.call(bodies, args, state, io)
    const name = first.text.split(/[\\/]/).at(-1).replace(/\.exe$/i, '')
    if (Object.hasOwn(programs, name)) {
      const call = new Call(this, state, io, name)
      return await programs[name](args, call) ?? both(call.state)
    }
    // In `$SUDO rm x` the first word may be nothing at all. Then the second one is the command.
    if (first.text === UNKNOWN && args.length) await this.command(args, state, { ...io, output: null })
    if (io.output) io.output.text += UNKNOWN
    return both(state)
  }

  /** Every way the words of a command can come out. */
  async words(words, scope) {
    let ways = [[]]
    for (const word of words) {
      const next = (await expand(word, scope)).map(way => way.map(one => ({ ...one, raw: word.raw })))
      ways = ways.length * next.length > WAYS
        ? [[...ways[0], { ...field(UNKNOWN), raw: word.raw }]]
        : ways.flatMap(a => next.map(b => [...a, ...b]))
    }
    return ways
  }

  async assigns(assigns, scope) {
    for (const { name, append, value, items } of assigns) {
      let values
      if (items) {
        const ways = await this.words(items, scope)
        values = await Promise.all(ways.map(way => this.names(way, scope.state)))
        values = values.map(list => list.map(item => item.replace(/^(?:[A-Za-z_]\w*)?\[[^\]]*\]\+?=/, '')))
      } else {
        values = await texts(value, scope)
      }
      if (append) {
        const old = scope.lookup(name) ?? [items ? [] : UNKNOWN]
        values = old.flatMap(a => values.map(b => (Array.isArray(a) || Array.isArray(b) ? [a, b].flat() : a + b)))
      }
      scope.assign(name, values)
    }
  }

  /** Follows the redirections of a compound command. Returns the state and the streams inside it. */
  async opened(node, state, io) {
    if (!node.redirects.length) return [state, io]
    const scope = this.scope(state)
    const inner = await this.redirects(node.redirects, scope, io)
    return [scope.state, inner]
  }

  async redirects(redirects, scope, io) {
    let { input, output } = io
    for (const { op, fd, target, text } of redirects) {
      if (op === '<' && (!fd || fd === '0') && target.parts.length === 1 && target.parts[0].type === 'process') {
        input = await scope.output(target.parts[0].body) // < <(command)
        continue
      }
      if (text) {
        const all = await texts(text, scope)
        if (!fd || fd === '0') input = all.length > 1 ? UNKNOWN : all[0] + (op === '<<<' ? '\n' : '')
        continue
      }
      const files = (await expand(target, scope)).flat().map(one => ({ ...one, raw: target.raw }))
      const call = new Call(this, scope.state, io, op)
      if (op[0] === '<') {
        if (op === '<>' && fd && fd !== '0') for (const file of files) call.overwrite(file)
        input = UNKNOWN
        continue
      }
      const copies = op === '>&' && /^(\d+-?|-)$/.test(files[0]?.text)
      if (WRITES.has(op) && !copies) for (const file of files) call.overwrite(file)
      if (op.endsWith('>>')) for (const file of files) call.create(file)
      if (!fd || fd === '1') output = copies && files[0].text === '1' ? output : null
    }
    return { input, output }
  }

  // --- places ---

  /**
   * Where an argument points from a folder: { path, levels, dots, follows }, with one pattern per level below `path`.
   * When nobody can tell: { unknown, above }, the argument and a folder that holds it, or null.
   */
  place({ text, pattern }, folder, { dotglob, globstar }) {
    let wild = pattern ?? quote(text)
    if (this.paths.windows) wild = wild.replace(/\\\\/g, '/')
    const full = this.paths.isAbsolute(wild) ? wild : `${quote(folder)}/${wild}`
    const isNew = full.includes(FRESH) && !isOpen(full.slice(0, full.indexOf(FRESH)))
    const nobodyKnows = () => {
      const whole = this.paths.absolute(text, folder)
      return { unknown: isOpen(folder) ? whole : null, above: this.above(whole) }
    }
    if (isOpen(full) && !isNew) return nobodyKnows()
    const follows = /\/\.?$/.test(text)
    if (isNew || !isWild(full)) return { path: this.paths.absolute(text, folder), levels: [], dots: false, follows }
    const steps = split(full)
    const first = steps.findIndex(isWild)
    const levels = steps.slice(first).filter(level => level !== '.')
    if (levels.includes('..') || (globstar && levels.includes('**'))) return { ...nobodyKnows(), above: null }
    const front = /^\/*/.exec(full)[0] + steps.slice(0, first).join('/')
    // text that nobody knows can also begin with a dot
    const dots = dotglob || levels.some(hasName)
    return { path: this.paths.absolute(unquote(front), folder), levels, dots, follows }
  }

  /** The folder above the first unknown part of a path. Null when the path can lead out of it. */
  above(path) {
    const front = known(path)
    const cut = front.lastIndexOf('/')
    return cut < 1 || /\/\.\.(\/|$)/.test(path.slice(cut)) ? null : front.slice(0, cut)
  }

  /** The arguments as a program sees them: patterns become the names that they match, sorted as Bash does it. */
  async names(fields, state) {
    const lists = await Promise.all(fields.map(async one => {
      if (!one.pattern) return [one.text]
      const lists = await Promise.all(state.folders.map(async folder => {
        const place = this.place(one, folder, state.options)
        if (!place.path) return [place.above ? `${place.above}/${UNKNOWN}` : UNKNOWN]
        const typed = this.paths.isAbsolute(one.text) ? '' : this.paths.join(folder, '')
        const found = await this.matches(place, state.disk.moves)
        return found.map(path => (path.startsWith(typed) ? path.slice(typed.length) : path)).sort()
      }))
      const found = unique(lists.flat())
      return found.length ? found : [one.text]
    }))
    return lists.flat()
  }

  /** The paths that a pattern matches by then: the command may have moved something there before. */
  async matches({ path, levels, dots }, moves) {
    const { paths } = this
    const found = await this.disk.matches({ path, levels, dots })
    for (const [at, { from, to }] of moves.entries()) {
      const isInside = paths.within(path, to)
      if (!isInside && !paths.below(to, path)) continue
      const steps = isInside ? [] : paths.steps(to, path)
      const left = levels.slice(steps.length)
      const fits = steps.length <= levels.length && steps.every((step, n) => hasSign(step) || toRegex(levels[n], { fold: paths.folds }).test(step))
      if (!fits) continue
      if (!left.length) found.push(to)
      else if (typeof from !== 'string') found.push([to, ...left.map(() => OWN)].join('/'))
      else {
        const start = isInside ? paths.tidy([from, ...paths.steps(path, to)].join('/')) : from
        const own = await this.matches({ path: start, levels: left, dots }, moves.slice(0, at))
        found.push(...own.map(one => paths.join(to, paths.steps(one, from).join('/'))))
      }
    }
    return found
  }
}

function joinMaps(a, b, either) {
  if (a === b) return a
  const out = new Map(a)
  for (const [name, value] of b) out.set(name, out.has(name) ? either(out.get(name), value) : value)
  return out
}

function joinSwitched(a, b) {
  if (a === b) return a
  const shared = a.filter(one => b.includes(one))
  const rest = [...a, ...b].filter(one => !shared.includes(one))
  return [...shared, ...rest.map(one => ({ ...one, maybe: true }))]
}

/** One run of one program: what it knows, says and does. */
class Call {
  constructor(follower, state, io, name) {
    this.follower = follower
    this.state = state
    this.io = io
    this.name = name
  }

  get disk() { return this.follower.disk }
  get paths() { return this.follower.paths }

  lookup(name) { return this.follower.lookup(name, this.state) }
  names(fields) { return this.follower.names(fields, this.state) }

  /** The same, each with the word from which it comes. */
  async named(fields) {
    const lists = await Promise.all(fields.map(async one => (await this.names([one])).map(text => ({ ...field(text), raw: one.raw }))))
    return lists.flat()
  }

  /** Prints. Only text that somebody reads is kept. */
  say(text) { if (this.io.output) this.io.output.text += text }

  /** Notes what the command did to the disk. */
  did(changes) { this.state = { ...this.state, disk: { ...this.state.disk, ...changes } } }

  set(name, values) { this.state = { ...this.state, vars: new Map(this.state.vars).set(name, values) } }

  /** Is this folder there, now or by what the command did? */
  async isFolder(path) {
    const { made, gone } = this.state.disk
    if (path.includes(FRESH) || made.some(folder => this.paths.within(folder, path))) return true
    return !gone.some(old => this.paths.within(path, old)) && this.disk.isFolder(path)
  }

  /** Does anything stand at this path by then? */
  async isThere(path) {
    const { moves, made } = this.state.disk
    return hasSign(path) || made.includes(path) || moves.some(({ to }) => this.paths.within(path, to)) || await this.disk.stat(path) !== null
  }

  // --- effects ---

  note(kind, details) { this.follower.effects.push({ kind, ...details, moves: this.state.disk.moves }) }

  unknown(one, above = null) { this.note('unknown', { program: this.name, what: one.raw ?? one.text, above, end: knownEnd(one.text) }) }

  /** An argument that stands for each file that a find reaches. */
  mark(files) { return { ...field(this.follower.sign(files, FOUND)), raw: '{}' } }

  /** Prints some of these files: see `marks` above. */
  list(files) { if (this.io.output) this.say(`${this.follower.sign(files, LISTED)}\n`) }

  /** Does something that prints any number of times. AGF passes that on only when it is a list. */
  async repeated(work) {
    const { io } = this
    const output = { text: '' }
    this.io = { ...io, output: io.output && output }
    await work()
    this.io = io
    this.say(listed(output.text) ? output.text : UNKNOWN)
  }

  /** A text that names another place for each file of a find or a list, such as `old/{}`. Null for other texts. */
  byFile(text) {
    const files = this.follower.marks.get(text[markAt(text)])
    return files ? `${files.n} ${text}` : null
  }

  /** Every place that an argument may point to. One that nobody can tell is noted. */
  places(one) {
    const marked = this.marked(one)
    if (marked) return marked
    if (!one.text) return []
    const { folders, options } = this.state
    const places = (this.paths.isAbsolute(one.text) ? folders.slice(0, 1) : folders)
      .map(folder => this.follower.place(one, folder, options))
    for (const { path, unknown, above } of places) if (!path) this.unknown(unknown ? field(unknown) : one, above)
    // nothing stood in a new folder before, except what the command moved there
    const { moves } = this.state.disk
    return places.filter(({ path }) => path && (!path.includes(FRESH) || moves.some(({ to }) => this.paths.within(to, path))))
  }

  /** The places of an argument with a sign for the files of a find or a list: `{}`, `old/{}`, `{}.bak`, `{}/x`. Or null. */
  marked({ text, pattern, raw }) {
    const wild = pattern ?? quote(text)
    const cut = markAt(wild)
    const files = this.follower.marks.get(wild[cut])
    const [front, end] = [wild.slice(0, cut), wild.slice(cut + 1)]
    if (!files || !/^$|\/$/.test(front) || isOpen(front + end) || /\/\.\.(\/|$)/.test(end)) return null
    const { names = [], places = [], tracked = [] } = files
    const at = (name, end = '', from = raw) => this.places({ text: unquote(front) + name + unquote(end), pattern: front + quote(name) + end, raw: from })
    // a start can be one of the files too, and then src.bak stands next to it
    const starts = end && end[0] !== '/' ? places.filter(({ reach }) => reach([])).map(({ start }) => start.text) : []
    return [...[...names, ...starts].flatMap(name => at(name, end)), ...places.flatMap(({ start, reach }) => {
      const own = end ? ending(reach, end, this.paths.folds) : reach
      return at(start.text, '', start.raw).map(place => ({
        ...place, reach: place.reach ? behind(place.reach, own) : own, isTracked: !end && tracked.some(path => this.paths.same(path, place.path)),
      }))
    })]
  }

  /** One of the files that an argument can stand for moves to this place. */
  comes(one, to, by = null) {
    const places = isOpen(one.text) ? this.marked(one) ?? [{ path: UNKNOWN, levels: [], what: one.raw ?? one.text }] : this.places(one)
    const from = places.map(({ reach, ...place }) => ({ ...place, ...(reach && { reach: steps => reach(steps, true) }) }))
    this.did({ moves: [...this.state.disk.moves, ...from.map(from => ({ from, to, by }))] })
  }

  remove(one, { deep = false } = {}) {
    const list = isListed(one.text) ? one.raw ?? one.text : null
    for (const { reach, isTracked, ...place } of this.places(one)) {
      if (list && reach) { this.unknown(one, place.path); continue } // too vague for something that deletes
      const isNamed = !one.pattern && !isMarked(one.text)
      this.note('remove', { ...place, deep: deep || Boolean(reach), program: this.name, list, isNamed, ...reaching(reach, deep) })
      if (deep && !reach && !list && !place.levels.length) this.did({ gone: [...this.state.disk.gone, place.path] })
    }
  }

  /** Something new, unless it stands there already. */
  create(one) {
    if (hasSign(one.text) || /^\/(dev|proc)\//.test(one.text)) return
    for (const folder of this.state.folders) {
      const { path, levels } = this.follower.place(one, folder, this.state.options)
      if (path && !levels.length) this.note('create', { path })
    }
  }

  /**
   * An argument of which only the beginning is known, such as log-$(date).txt: every file with such a name, and
   * everything in a folder with such a name. Null for other arguments.
   */
  similar({ text, raw }) {
    const start = known(text)
    const cut = start.lastIndexOf('/') + 1
    const { folders } = this.state
    if (!isOpen(text) || !/[^.]/.test(start.slice(cut)) || folders.some(isOpen) || /\/\.\.(\/|$)/.test(text.slice(start.length))) return null
    return (this.paths.isAbsolute(start) ? folders.slice(0, 1) : folders).map(folder => (
      { path: this.paths.absolute(start.slice(0, cut) || '.', folder), levels: [`${quote(start.slice(cut))}*`], dots: false, loose: raw ?? text }))
  }

  /**
   * `follow`: does the program write through a link, or put a new file in its place? `isMove`: the content was
   * elsewhere before. `isNamed`: does the command name the file, and not only a folder for it? `by`: see the top.
   */
  overwrite(one, { deep = false, like = null, follow = true, isMove = false, isNamed = !deep && !one.pattern, by = null } = {}) {
    if (/^\/(dev|proc)\//.test(one.text) || (this.paths.windows && /^nul$/i.test(one.text))) return
    const list = isListed(one.text) ? one.raw ?? one.text : null
    const { effects } = this.follower
    const changed = like && effects.some(({ kind, path }) => kind === 'overwrite' && this.paths.within(path, like))
    for (const { reach, ...place } of this.similar(one) ?? this.places(one)) {
      this.note('overwrite', {
        ...place, deep: deep || Boolean(reach ?? place.loose), like: changed ? null : like, follow, isMove, program: this.name, by, list,
        isNamed: isNamed && !place.loose && !isMarked(one.text), ...reaching(reach, deep),
      })
    }
  }

  // --- other commands ---

  /** Runs another command in this shell. */
  command(argv) { return argv.length ? this.follower.command(argv, this.state, this.io) : null }

  /** Runs another command outside this shell: only what it does to the disk stays. */
  async apart(argv, state = this.state) {
    if (!argv.length) return
    const { yes, no } = await this.follower.command(argv, state, this.io)
    this.did(this.follower.join(yes, no)?.disk)
  }

  /** Runs a command for one file after the other, outside this shell: what it moved for one, it can overwrite for the next. */
  async perFile(argv, folders = this.state.folders) {
    const { moves } = this.state.disk
    await this.apart(argv, { ...this.state, folders })
    const isAgain = this.state.disk.moves !== moves && argv.some(({ text }) => isOpen(text))
    if (isAgain) await this.apart(argv, { ...this.state, folders })
  }

  /** Runs text as commands, in this shell, or with `args` in one of its own. `zero`: what $0 is there. */
  async text(text, { args = null, zero = null, errexit = false } = {}) {
    const tree = parse(text)
    if (!args) return this.follower.run(tree, this.state, this.io)
    const options = { ...this.state.options, errexit }
    const vars = new Map(this.state.vars)
    if (zero) vars.set('0', [zero])
    else vars.delete('0')
    const end = await this.follower.shell(tree, { ...this.state, vars, args, options, functions: new Map() }, this.io)
    this.did(end?.disk)
  }

  /** Leaves the shell, a function or a loop. Nothing after it runs. */
  leave(where, count = 1) {
    const { frame } = this.follower
    const loop = frame.loops.at(-count) ?? frame.loops[0]
    const list = { break: loop?.breaks, continue: loop?.continues, return: frame.returns ?? frame.exits, exit: frame.exits }[where]
    if (!list) return both(this.state)
    list.push(this.state)
    return { yes: null, no: null }
  }
}

const reaching = (reach, deep) => (reach ? { reach: steps => reach(steps, deep), all: reach.all } : {})
/** A name that no pattern means, except one that takes every name. */
const SOME = '\n'
/** Does `reach` take what these names lead to, whether that is a file or a folder? */
const takes = (reach, steps) => reach(steps) || reach([...steps, SOME], true)

/** What a second find or list reaches, when it starts at the files of the first one. */
function behind(first, second) {
  const reach = (steps, deep) => [...steps, null].some((_, at) => (
    second(steps.slice(at), deep) && (at < steps.length ? takes(first, steps.slice(0, at)) : first(steps))))
  return Object.assign(reach, { all: first.all && second.all })
}

/** What stands next to the files that `reach` takes, as `{}.bak`, or below them, as `{}/x`. `end` is a pattern. */
function ending(reach, end, fold) {
  const [own, ...names] = end.split('/').filter((name, at) => !at || !/^\.?$/.test(name))
  const [isOwn, ...tests] = [own, ...names].map(name => toRegex(name, { fold }))
  const isNext = (steps, deep) => {
    if (!own) return tests.length ? takes(reach, steps) : reach(steps, deep)
    const name = steps.at(-1) ?? ''
    const cuts = Array.from({ length: name.length }, (_, at) => [name.slice(0, at + 1), name.slice(at + 1)])
    return cuts.some(([front, back]) => isOwn.test(back) && takes(reach, [...steps.slice(0, -1), front]))
  }
  return (steps, deep) => {
    for (let at = steps.length - tests.length; at >= 0; at--) {
      if (tests.every((test, n) => test.test(steps[at + n])) && isNext(steps.slice(0, at), deep)) return true
      if (!deep) break // with `deep`, the names can lead on from there
    }
    return false
  }
}

/** What `${name%cut}` and its relatives make of the files of one place: { names, places }, or null when nobody can tell. */
function shorten({ start, reach }, cut, op) {
  if (hasSign(start.text)) return null
  const end = unquote(cut)
  const isAny = isWild(cut)
  // `%.*` goes back to a dot of the start when the names below it hold none
  const names = reach([]) || (isAny && start.text.includes(cut[0])) ? [trim(start.text, cut, op)] : []
  if (op[0] === '#' && !isAny && end.endsWith('/')) {
    const base = start.text === '.' ? '' : start.text.replace(/\/*$/, '/')
    if (base !== end && base.startsWith(end)) return { names, places: [{ start: field(start.text.slice(end.length)), reach }] }
    if (!end.startsWith(base)) return { names, places: [{ start, reach }] } // none of these names begins with it
    const inner = end.slice(base.length).split('/').filter(step => step && step !== '.')
    const own = { start: field('.'), reach: (steps, deep) => steps.length > 0 && reach([...inner, ...steps], deep) }
    return { names, places: inner.length ? [{ start, reach }, own] : [own] }
  }
  if (op[0] !== '%' || cut.includes('/') || (isAny && !/^[\w.~-]\*$/.test(cut))) return null
  const isInGit = reach(['.git', SOME], true)
  const isLeft = isAny ? steps => isInGit || !steps.includes('.git')
    : (steps, deep) => reach(steps, deep) || steps.some((step, at) => (
      (deep || at === steps.length - 1) && takes(reach, [...steps.slice(0, at), step + end])))
  return { names, places: [{ start, reach: (steps, deep) => steps.length > 0 && isLeft(steps, deep) }] }
}
