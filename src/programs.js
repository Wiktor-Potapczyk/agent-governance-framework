// What the shell's own commands and the programs that matter here do.
//
// Each function gets its arguments and a Call (see follow.js). It returns { yes, no }, the state after
// success and after failure, or nothing when both are the same. A program that is not listed changes
// nothing that AGF knows about, and prints something that nobody can tell.
import { field, filled, lastName, orders } from './expand.js'
import { find } from './find.js'
import { git } from './git.js'
import { grep, handOn, ls, rg } from './lists.js'
import { options } from './options.js'
import { FRESH, LISTED, PLAIN, UNKNOWN, few, hasSign, isMarked, isOpen, listed } from './patterns.js'
import { moved, rsync, transfer } from './transfer.js'

const yes = call => ({ yes: call.state, no: null })
const number = (args, call) => call.say(`${PLAIN}\n`)
const texts = async (args, call) => (await call.names(args)).join(' ')

// --- moving around ---

async function cd(args, call) {
  const [one = field(call.lookup('HOME')?.[0] ?? UNKNOWN)] = args.filter(({ text }) => !/^-[LPe@]+$|^--$/.test(text))
  const { state } = call
  if (one.text === '-') return { yes: { ...state, folders: state.before, before: state.folders }, no: null }
  const folders = []
  let sure = true
  for (const name of await call.names([one])) {
    for (const folder of state.folders) {
      const path = call.paths.absolute(name || '.', folder)
      const isThere = !hasSign(path) && await call.isFolder(path)
      folders.push(...(isThere ? await call.disk.spellings(path) : [path]))
      sure &&= isThere || path.includes(FRESH)
    }
  }
  return { yes: { ...state, folders: few([...new Set(folders)]), before: state.folders }, no: sure ? null : state }
}

async function pushd(args, call) {
  const { stack, folders } = call.state
  const end = await cd(args, call)
  return { yes: { ...end.yes, stack: [...stack, folders] }, no: end.no }
}

function popd(args, call) {
  const { stack } = call.state
  if (!stack.length) return { yes: null, no: call.state }
  return { yes: { ...call.state, folders: stack.at(-1), stack: stack.slice(0, -1) }, no: null }
}

// --- the shell ---

const leave = where => ([count], call) => call.leave(where, Number(count?.text) || 1)

function set(args, call) {
  const names = { e: 'errexit', f: 'noglob' }
  const changes = {}
  let at = 0
  for (; /^[-+]./.test(args[at]?.text) && args[at].text !== '--'; at++) {
    const { text } = args[at]
    for (const letter of text.slice(1)) {
      const name = letter === 'o' ? args[++at]?.text : names[letter]
      if (name in call.state.options) changes[name] = text[0] === '-'
    }
  }
  const state = { ...call.state, options: { ...call.state.options, ...changes } }
  if (args[at]?.text === '--') at++
  else if (at === args.length) return { yes: state, no: null }
  return call.names(args.slice(at)).then(names => ({ yes: { ...state, args: names }, no: null }))
}

function shopt(args, call) {
  const { has, rest } = options(args)
  const changes = rest.map(({ text }) => [text, has('s')]).filter(([name]) => name in call.state.options)
  if (has('s', 'u')) call.state = { ...call.state, options: { ...call.state.options, ...Object.fromEntries(changes) } }
}

/** Without the first ones. Of a number that nobody knows, any of them can be left. */
function shift([count], call) {
  const { args } = call.state
  const by = Number(count?.text ?? 1)
  const left = Number.isInteger(by) ? args.slice(by) : args.length ? [call.follower.sign({ names: args }, LISTED)] : []
  call.state = { ...call.state, args: left.length ? left : args.filter(isOpen) } // one of them can stand for many
}

function unset(args, call) {
  for (const { text } of args) if (/^\w+$/.test(text)) call.set(text, [''])
}

function read(args, call) {
  const { values, rest } = options(args, { values: 'adinNptu' })
  const lines = values.n || values.N || values.u ? null : listed(call.io.input)
  if (values.a) call.set(values.a.text, [lines ?? [UNKNOWN]])
  const names = rest.length || values.a ? rest : [field('REPLY')]
  for (const { text } of names) call.set(text, lines && names.length === 1 ? lines : [UNKNOWN])
}

function mapfile(args, call) {
  const { values, rest: [name = field('MAPFILE')] } = options(args, { values: 'dnOsuCc' })
  call.set(name.text, [(!values.u && listed(call.io.input)) || [UNKNOWN]])
}

function trap(args, call) {
  const [what, ...signals] = args.filter(({ text }) => text !== '--')
  if (!signals.some(({ text }) => /^(EXIT|0)$/i.test(text))) return
  call.state = { ...call.state, trap: what.text === '-' ? null : what.text }
}

// --- commands that run another command ---

const shell = ['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash']

async function runShell(args, call) {
  let at = 0
  let flags = ''
  for (; /^[-+]./.test(args[at]?.text) && args[at].text !== '--'; at++) {
    const { text } = args[at]
    if (text.startsWith('--')) { if (/^--(rcfile|init-file)$/.test(text)) at++; continue }
    flags += text
    at += text.replace(/[^oO]/g, '').length
  }
  const rest = args.slice(args[at]?.text === '--' ? at + 1 : at)
  const inline = flags.includes('c') && rest.shift()
  if (!inline && rest.length && !flags.includes('s')) return call.say(UNKNOWN) // a script file
  const text = inline ? inline.text : call.io.input
  if (!text || text === UNKNOWN) return call.say(UNKNOWN)
  const names = await call.names(rest)
  return call.text(text, { args: inline ? names.slice(1) : names, zero: inline ? names[0] : null, errexit: flags.includes('e') })
}

/** A program that runs the command in its arguments, after its own options and `skip` more. */
const runs = (settings, skip = 0) => (args, call) =>
  call.apart(options(args, { ...settings, strict: true }).rest.slice(skip))

function env(args, call) {
  const { values, rest } = options(args, { values: 'uCS', long: ['unset', 'chdir', 'split-string'], strict: true })
  const folder = (values.C ?? values.chdir)?.text ?? '.'
  const folders = call.state.folders.map(at => call.paths.absolute(folder, at))
  const vars = new Map(call.state.vars)
  while (/^\w+=/.test(rest[0]?.text)) {
    const [name, value] = rest.shift().text.split(/=([^]*)/)
    vars.set(name, [value])
  }
  return rest.length ? call.apart(rest, { ...call.state, folders, vars }) : call.say(UNKNOWN)
}

function command(args, call) {
  const { has, rest } = options(args, { strict: true })
  if (has('V')) return call.say(UNKNOWN)
  return has('v') ? programNames(rest, call) : call.command(rest)
}

/** `command -v cp`, `which cp` and `type -p cp` print where a program is. */
const programNames = async (args, call) => { for (const name of await call.names(args)) call.say(`${UNKNOWN}/${lastName(name)}\n`) }

const which = (args, call) => programNames(options(args).rest, call)

function type(args, call) {
  const { has, rest } = options(args)
  return has('p', 'P') ? programNames(rest, call) : call.say(UNKNOWN)
}

async function exec(args, call) {
  const { rest } = options(args, { values: 'a', strict: true })
  if (!rest.length) return
  await call.command(rest)
  return call.leave('exit')
}

/** `flock FILE COMMAND` and `flock FILE -c 'command'`. */
async function flock(args, call) {
  const [, first, ...rest] = options(args, { values: 'wE', long: ['timeout', 'wait', 'conflict-exit-code'], strict: true }).rest
  if (!first) return
  if (!/^(?:-c|--command)$/.test(first.text)) return call.apart([first, ...rest])
  if (rest.length) return call.text(rest[0].text, { args: [] })
}

function su(args, call) {
  const { values } = options(args, { values: 'csgGw', long: ['command', 'session-command', 'shell', 'group', 'supp-group'] })
  const text = (values.c ?? values.command ?? values['session-command'])?.text
  return text ? call.text(text, { args: [] }) : call.say(UNKNOWN)
}

async function xargs(args, call) {
  const { values, has, rest } = options(args, {
    values: 'InPLdsaE', strict: true,
    long: ['max-args', 'max-procs', 'delimiter', 'arg-file', 'max-lines', 'max-chars', 'process-slot-var'],
  })
  const { input = UNKNOWN } = call.io
  const isElsewhere = has('a', 'arg-file')
  if (!rest.length) return handOn(call, !isElsewhere)
  const place = values.I?.text ?? values.replace?.text ?? (has('i', 'replace') ? '{}' : null)
  const isKnown = !hasSign(input) && !/['"\\]/.test(input) && !isElsewhere && !has('0', 'null', 'd', 'delimiter')
  const items = (!isElsewhere && listed(input)) || (isKnown ? input.split(place ? '\n' : /\s+/).filter(Boolean) : [UNKNOWN])
  await call.repeated(async () => {
    if (!place) return call.perFile([...rest, ...items.map(text => ({ ...field(text), raw: 'standard input' }))])
    for (const text of items) await call.perFile(rest.map(one => filled(one, place, text)))
  })
}

/** The words of a command that runs for files that nobody can tell: `{}` and its relatives, or the file comes last. */
function forAny(words) {
  const own = words.map(one => ({ ...one, text: one.text.replace(/\{(?:#|%|\.|\/{1,2}\.?)?\}/g, UNKNOWN) }))
  return own.some(({ text }, at) => text !== words[at].text) ? own : [...own, { ...field(UNKNOWN), raw: 'standard input' }]
}

/** `fd -x COMMAND` runs it for each file, `fd -X COMMAND` for all of them. */
async function fd(args, call) {
  const at = args.findIndex(({ text }) => /^(?:-[A-Za-z]*[xX]|--exec(?:-batch)?)$/.test(text))
  const end = args.findIndex(({ text }, n) => n > at && text === ';')
  if (at >= 0) await call.apart(forAny(args.slice(at + 1, end < 0 ? undefined : end)))
  call.say(UNKNOWN)
}

const PARALLEL = {
  values: 'jPnNLaICdSs', strict: true,
  long: ['jobs', 'max-args', 'colsep', 'delimiter', 'arg-file', 'joblog', 'delay', 'timeout', 'results', 'retries', 'load', 'workdir', 'halt'],
}

/** GNU parallel gives its words to a shell. */
async function parallel(args, call) {
  const { rest } = options(args, PARALLEL)
  const at = rest.findIndex(({ text }) => text.startsWith(':::'))
  await call.text(forAny(at < 0 ? rest : rest.slice(0, at)).map(({ text }) => text).join(' '), { args: [] })
  call.say(UNKNOWN)
}

// --- printing ---

async function echo(args, call) {
  if (!call.io.output) return yes(call)
  const flags = args.findIndex(({ text }) => !/^-[neE]+$/.test(text))
  const given = args.slice(0, flags < 0 ? undefined : flags).map(({ text }) => text).join('')
  const text = flags < 0 ? '' : await texts(args.slice(flags), call)
  call.say(given.includes('e') && text.includes('\\') ? UNKNOWN : text + (given.includes('n') ? '' : '\n'))
  return yes(call)
}

async function printf(args, call) {
  const { values, rest: [format, ...rest] } = options(args, { values: 'v', strict: true })
  if (!format) return
  const items = await call.names(rest)
  let text = ''
  let left
  do {
    left = items.length
    text += format.text.replace(/%%|%[^a-zA-Z%]*[a-zA-Z]|\\[^]?/g, sign => {
      if (sign === '%%') return '%'
      if (sign[0] === '\\') return { '\\n': '\n', '\\t': '\t', '\\\\': '\\' }[sign] ?? UNKNOWN
      const item = items.shift() ?? ''
      return /^%[sdiu]$/.test(sign) ? item : UNKNOWN
    })
  } while (items.length && items.length < left)
  if (values.v) call.set(values.v.text, [text])
  else call.say(text)
}

function cat(args, call) {
  call.say(args.every(({ text }) => text === '-') ? call.io.input ?? UNKNOWN : UNKNOWN)
}

function pwd(args, call) {
  const { folders } = call.state
  call.say(`${folders.length === 1 ? folders[0] : UNKNOWN}\n`)
}

const eachPath = change => async (args, call) => {
  const { rest } = options(args)
  for (const name of await call.names(rest)) call.say(`${isOpen(name) ? UNKNOWN : change(name, call)}\n`)
}

const dirname = eachPath(name => {
  const cut = name.replace(/(.)\/+$/, '$1')
  const end = cut.lastIndexOf('/')
  return end < 0 ? '.' : cut.slice(0, end) || '/'
})

async function basename(args, call) {
  const { has, values, rest } = options(args, { values: 's' })
  const names = await call.names(rest)
  const suffix = values.s?.text ?? (has('a') ? '' : names.splice(1)[0] ?? '')
  for (const name of names) {
    const last = lastName(name.replace(/(.)\/+$/, '$1'))
    call.say(`${suffix && last !== suffix && last.endsWith(suffix) ? last.slice(0, -suffix.length) : last}\n`)
  }
}

const absolute = eachPath((name, { paths, state }) =>
  (state.folders.length === 1 ? paths.absolute(name, state.folders[0]) : UNKNOWN))

function mktemp(args, call) {
  const { has, values, rest } = options(args, { values: 'p', long: ['suffix'] })
  const [template] = rest
  const folder = values.p?.text ?? values.tmpdir?.text ?? (template && !has('t') ? null : call.paths.tmp ?? '/tmp')
  const name = template ? template.text.replace(/X{3,}/, FRESH) : FRESH
  call.say(`${folder ? call.paths.join(folder, name) : name}\n`)
}

function date(args, call) {
  call.say(args.some(({ text }) => /^\+.*(\/|%D|%x)/.test(text)) ? UNKNOWN : PLAIN)
}

/** The first lines of text that is known. */
function head(args, call) {
  const { flags, values, rest } = options(args, { values: 'nc', long: ['lines', 'bytes'] })
  const count = Number((values.n ?? values.lines)?.text ?? (/^\d+$/.test(flags.join('')) ? flags.join('') : 10))
  const { input = UNKNOWN } = call.io
  const isWhole = !rest.length && !values.c && !values.bytes
  if (!isWhole || !(count > 0) || isOpen(input)) return handOn(call, isWhole)
  const [first, other = first] = orders(input.split(/(?<=\n)/)).map(lines => lines.slice(0, count).join(''))
  return first === other ? call.say(first) : handOn(call) // the order depends on the language
}

function tail(args, call) {
  const { values, rest } = options(args, { values: 'nc', long: ['lines', 'bytes'] })
  handOn(call, !rest.length && !values.c && !values.bytes)
}

const CLASSES = { upper: 'A-Z', lower: 'a-z', digit: '0-9', alpha: 'A-Za-z', alnum: 'A-Za-z0-9', blank: ' \\t', space: ' \\t\\n\\r' }
const CONTROLS = { '\\n': '\n', '\\t': '\t', '\\r': '\r', '\\\\': '\\' }

/** The signs in a set for `tr`, such as `A-Z` or `[:space:]`. Null when AGF cannot read it. */
function signs(set) {
  const plain = set.replace(/\[:(\w+):\]/g, (all, name) => CLASSES[name] ?? all)
  if (/\[[:=]|\*\d*\]|\\[^ntr\\]/.test(plain)) return null
  return [...plain.matchAll(/(\\?[^])(?:-(\\?[^]))?/g)].flatMap(([, first, last = first]) => {
    const [from, to] = [first, last].map(sign => (CONTROLS[sign] ?? sign).codePointAt(0))
    return Array.from({ length: Math.max(0, to - from + 1) }, (_, n) => String.fromCodePoint(from + n))
  })
}

/** Only `tr A B` and `tr -d A`. */
function tr(args, call) {
  const { flags, rest } = options(args)
  const [from, to] = rest.map(({ text }) => signs(text))
  const deletes = flags.join() === 'd'
  const { input = UNKNOWN } = call.io
  const isKnown = deletes ? rest.length === 1 && from : !flags.length && rest.length === 2 && from && to?.length
  const isJoined = !flags.length && rest.length === 2 && rest.every(({ text }) => [' ', '\\n', '\\0', '\\000'].includes(text))
  if (!isKnown || isOpen(input)) return handOn(call, isJoined) // other signs between the names
  call.say([...input].map(sign => {
    const at = from.indexOf(sign)
    return at < 0 ? sign : deletes ? '' : to[Math.min(at, to.length - 1)]
  }).join(''))
}

function seq(args, call) {
  const numbers = options(args, { values: 'sf' }).rest.map(({ text }) => Number(text))
  const [first, step, last] = numbers.length === 1 ? [1, 1, numbers[0]]
    : numbers.length === 2 ? [numbers[0], 1, numbers[1]] : numbers
  if (args.length !== numbers.length || !(Math.abs(last - first) / Math.abs(step) < 1000)) return call.say(PLAIN)
  for (let at = first; step > 0 ? at <= last : at >= last; at += step) call.say(`${at}\n`)
}

// --- deleting and overwriting ---

function rm(args, call) {
  const { has, rest } = options(args)
  const deep = has('r', 'R', 'recursive')
  for (const one of rest) call.remove(one, { deep })
}

const overwrites = settings => (args, call) => {
  for (const one of options(args, settings).rest) call.overwrite(one)
}

function truncate(args, call) {
  const { values, rest } = options(args, { values: 'sr', long: ['size', 'reference'] })
  if (/^[+>]/.test((values.s ?? values.size)?.text)) return // it only makes files longer
  for (const one of rest) call.overwrite(one)
}

function tee(args, call) {
  const { has, rest } = options(args)
  for (const one of rest) {
    if (has('a', 'append')) call.create(one)
    else call.overwrite(one)
  }
  call.say(call.io.input ?? UNKNOWN)
}

/** sort and shuf: only -o writes to a file. */
const toOutput = settings => (args, call) => {
  const { values, has, rest } = options(args, settings)
  const target = values.o ?? values.output
  if (target) call.overwrite(target)
  handOn(call, !rest.length && !has('e', 'echo', 'i', 'input-range', 'files0-from'))
}

/** uniq and xxd: the second argument is the file to write. `keeps`: flags with which the lines stay as they are. */
const toSecond = (settings, keeps = null) => (args, call) => {
  const { flags, rest: [source, target] } = options(args, settings)
  if (target && target.text !== '-') call.overwrite(target)
  handOn(call, !source && keeps !== null && flags.every(flag => keeps.includes(flag)))
}

function openssl(args, call) {
  args.forEach(({ text }, at) => { if (/^-(?:key)?out$/.test(text) && args[at + 1]) call.overwrite(args[at + 1]) })
  call.say(UNKNOWN)
}

/** The archive that tar makes. In `tar cfz FILE` the letters stand without a dash, and their values follow in order. */
function tar(args, call) {
  const letters = 'fbCTXgHIKLNV'
  let file = null
  let makes = false
  if (/^[A-Za-z]+$/.test(args[0]?.text)) {
    const [{ text }, ...rest] = args
    makes = text.includes('c')
    file = text.includes('f') ? rest[[...text.slice(0, text.indexOf('f'))].filter(letter => letters.includes(letter)).length] : null
  } else {
    const { has, values } = options(args, { values: letters, long: ['file', 'directory', 'files-from', 'exclude-from'] })
    makes = has('c', 'create')
    file = values.f ?? values.file
  }
  if (makes && file && file.text !== '-' && !/^[^/\\:]{2,}:/.test(file.text)) call.overwrite(file)
  call.say(UNKNOWN)
}

/** gzip and its relatives put FILE.gz in the place of FILE, or the other way round. */
const compress = (suffix, { unpacks = false, keeps = false } = {}) => async (args, call) => {
  const { has, values, rest } = options(args, { values: suffix === '.zst' ? 'oDT' : 'S', long: ['suffix'] })
  call.say(UNKNOWN)
  if (has('c', 'stdout', 'to-stdout', 't', 'test', 'l', 'list')) return
  const end = (values.S ?? values.suffix)?.text ?? suffix
  const isBack = unpacks || has('d', 'decompress', 'uncompress')
  const isForced = has('f', 'force')
  if (values.o && isForced) call.overwrite(values.o)
  for (const name of values.o ? [] : await call.names(rest)) {
    const from = isBack && !name.endsWith(end) ? name + end : name
    const to = isBack ? from.slice(0, -end.length) : name + end
    if (isForced) call.overwrite(field(to), { follow: false, isMove: true })
    if (keeps || has('k', 'keep') || isOpen(name)) continue
    for (const folder of call.state.folders) await moved(call, ...[from, to].map(path => call.paths.absolute(path, folder)))
  }
}

/** Notes a file that a download overwrites. A name that only the command knows is no reason to stop it. */
const downloads = (names, call) => { for (const one of names) if (!isOpen(one.text)) call.overwrite(one) }

/** curl -o FILE URL and curl -O URL. */
function curl(args, call) {
  const { given, values, has, rest } = options(args, { values: 'AbcCdDeEFHKmoPQrtTuUwxXyYz', long: ['output', 'output-dir'] })
  const names = given.filter(({ name }) => name === 'o' || name === 'output').map(({ value }) => value).filter(Boolean)
  if (has('O', 'remote-name', 'remote-name-all')) names.push(...rest.map(({ text }) => field(lastName(text.split(/[?#]/)[0]))))
  const folder = values['output-dir']?.text
  downloads(folder ? names.map(({ text }) => field(call.paths.absolute(text, folder))) : names, call)
  call.say(UNKNOWN)
}

function wget(args, call) {
  const { values } = options(args, { values: 'OoaPUteTwQABDIXlRi', long: ['output-document'] })
  downloads([values.O ?? values['output-document']].filter(Boolean), call)
  call.say(UNKNOWN)
}

function dd(args, call) {
  for (const one of args) if (one.text.startsWith('of=')) call.overwrite(field(one.text.slice(3)))
}

/**
 * sed -i and perl -i. With a suffix after -i the old file moves to that name, and only what stood there is lost.
 * `script`: letters that take a script, `valued`: another value, `ends`: whatever follows in the same word.
 * `apart`: on macOS, the suffix is an argument of its own.
 */
const inPlace = ({ script, valued, ends = '', apart = false }) => async (args, call) => {
  let suffix = null
  let next = null // the argument after a bare -i
  let hasScript = false
  let follow = false
  const files = []
  for (let at = 0; at < args.length; at++) {
    const { text } = args[at]
    if (/^--in-place/.test(text)) suffix = text.slice('--in-place='.length)
    else if (text === '--follow-symlinks') follow = true
    else if (/^--(expression|file)/.test(text)) { hasScript = true; if (!text.includes('=')) at++ }
    else if (/^-[^-]/.test(text)) {
      for (let n = 1; n < text.length; n++) {
        if (text[n] === 'i') { suffix = text.slice(n + 1); next = args[at + 1]; break }
        if (script.includes(text[n])) hasScript = true
        if (script.includes(text[n]) || valued.includes(text[n])) { if (n + 1 === text.length) at++; break }
        if (ends.includes(text[n])) break
      }
    } else if (!/^--/.test(text)) files.push(args[at])
  }
  if (suffix === null) return call.say(UNKNOWN)
  const isApart = apart && !suffix && next === files[0] && /^\.[\w~-][\w.~-]*$/.test(next?.text)
  if (isApart) suffix = next.text
  if (isApart && !hasScript) files.shift() // other systems take it for the script and stop, or with -e for a file
  const isSure = suffix && !suffix.includes('*') && !follow && !(isApart && hasScript)
  const kept = []
  for (const one of files.slice(hasScript ? 0 : 1)) {
    const names = isSure ? await call.names([one]) : []
    if (names.length && !names.some(hasSign)) { kept.push(...names); continue }
    call.overwrite(one, { follow })
    if (suffix && (!isOpen(one.text) || isMarked(one.text))) {
      call.overwrite(field(suffix.includes('*') ? UNKNOWN : one.text + suffix), { follow: false })
    }
  }
  const pairs = kept.flatMap(name => call.state.folders.map(at => [name, name + suffix].map(path => call.paths.absolute(path, at))))
  const older = await Promise.all(pairs.map(([, to]) => call.disk.stat(to)))
  for (const [at, [from, to]] of pairs.entries()) {
    call.overwrite(field(to), { follow: false })
    if (older[at]) call.overwrite(field(from), { follow: false }) // so that the undo finds both files
  }
  for (const [from, to] of pairs) await moved(call, from, to)
}

function mkdir(args, call) {
  const { rest } = options(args, { values: 'm', long: ['mode'] })
  const before = call.state
  for (const one of rest) {
    const { text } = one
    call.create(one)
    call.did({ made: [...call.state.disk.made, ...call.state.folders.map(folder => call.paths.absolute(text, folder))] })
  }
  return { yes: call.state, no: before }
}

function touch(args, call) {
  for (const one of options(args, { values: 'drt', long: ['date', 'reference', 'time'] }).rest) call.create(one)
}

const unpacks = { unpacks: true }

export const programs = {
  cd, pushd, popd,
  exit: leave('exit'), return: leave('return'), break: leave('break'), continue: leave('continue'),
  true: (args, call) => yes(call), ':': (args, call) => yes(call), false: (args, call) => ({ yes: null, no: call.state }),
  test: () => {}, '[': () => {},
  set, shopt, shift, unset, read, mapfile, readarray: mapfile, trap,
  eval: async (args, call) => call.text(await texts(args, call)),

  ...Object.fromEntries(shell.map(name => [name, runShell])),
  command, exec, env, xargs, parallel, fd, fdfind: fd, which, type,
  builtin: (args, call) => call.command(args),
  sudo: runs({ values: 'ughpCrtTUDR' }), doas: runs({ values: 'uC' }),
  nohup: runs(), setsid: runs(), winpty: runs(), busybox: runs(),
  nice: runs({ values: 'n', long: ['adjustment'] }), ionice: runs({ values: 'cnp' }),
  timeout: runs({ values: 'sk', long: ['signal', 'kill-after'] }, 1), stdbuf: runs({ values: 'ioe' }),
  time: runs({ values: 'fo' }), flock, su,

  echo, printf, cat, pwd, dirname, basename, mktemp, date, seq,
  ls, grep, egrep: grep, fgrep: grep, rg, head, tail, tr, tac: (args, call) => handOn(call, !args.length),
  realpath: absolute, cygpath: absolute,
  readlink: (args, call) => (options(args).has('f', 'e', 'm') ? absolute(args, call) : call.say(UNKNOWN)),
  whoami: number, id: number, hostname: number, uname: number, nproc: number, uuidgen: number, expr: number,

  rm, find, git, rsync, tee, sponge: tee, dd, truncate, mkdir, touch, curl, wget, openssl, tar,
  sort: toOutput({
    values: 'koStT',
    long: ['key', 'output', 'buffer-size', 'field-separator', 'temporary-directory', 'parallel', 'batch-size', 'files0-from', 'sort'],
  }),
  shuf: toOutput({ values: 'oni', long: ['output', 'head-count', 'input-range', 'random-source'] }),
  uniq: toSecond({ values: 'fsw', long: ['skip-fields', 'skip-chars', 'check-chars'] }, 'diufsw'), xxd: toSecond({ values: 'colsgnR' }),
  gzip: compress('.gz'), gunzip: compress('.gz', unpacks), bzip2: compress('.bz2'), bunzip2: compress('.bz2', unpacks),
  xz: compress('.xz'), unxz: compress('.xz', unpacks), zstd: compress('.zst', { keeps: true }), unzstd: compress('.zst', { keeps: true, unpacks: true }),
  unlink: rm,
  shred: overwrites({ values: 'ns', long: ['iterations', 'size', 'random-source'] }),
  cp: transfer, mv: transfer, install: transfer, ln: transfer,
  sed: inPlace({ script: 'ef', valued: 'l', apart: true }), perl: inPlace({ script: 'eE', valued: 'I', ends: 'MmFxCD' }),
}
