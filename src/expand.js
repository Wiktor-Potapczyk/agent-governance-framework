// What a word becomes before a command sees it: Bash's expansions, without running anything.
//
// A word can come out in several ways, for example after `[ -d a ] && D=a || D=b`. expand() returns
// them all: a list of ways, each a list of fields. A field is one argument: { text, pattern }.
// `pattern` is null, or the field as a Bash pattern when it holds an active *, ? or [.
// Text that nobody can know in advance is one of the signs in patterns.js.
//
// The scope answers for the shell around the word:
//   lookup(name)          the possible values of a variable, or undefined when nobody set it.
//                         A value is a string, or a list of strings for an array.
//   assign(name, values)
//   output(tree)          what the commands in $( ... ) print
//   trimmed(name, cut, op)  what `${name%cut}` can be for one of the files of a find or a list
//   state.options         noglob
import { PLAIN, UNKNOWN, asName, hasSign, isMarked, isOpen, isWild, known, knownEnd, quote, toRegex } from './patterns.js'

const WAYS = 64
const LONGEST = 4096
const WORDS = 5000 // from one word with braces
const SIGNS = 2_000_000 // in all of them

export const field = text => ({ text, pattern: null })
/** The same argument with `name` in the place of `sign`, such as the {} of a find. */
export const filled = (one, sign, name) => ({
  ...one, text: one.text.replaceAll(sign, () => name), pattern: one.pattern?.replaceAll(sign, () => quote(name)) ?? null,
})

/** The orders in which a list can stand: Bash sorts the names of a pattern by the language of the system. */
export function orders(list) {
  if (!list.every((name, at) => !at || list[at - 1] <= name)) return [list]
  const other = list.toSorted((a, b) => a.localeCompare(b))
  return other.every((name, at) => name === list[at]) ? [list] : [list, other]
}

export async function expand(word, scope, { split = true } = {}) {
  let ways = [[]]
  for (const parts of split ? braces(word.parts) : [word.parts]) {
    let pieces = [[]]
    for (const part of tilde(parts, scope)) {
      const values = await valuesOf(part, scope)
      pieces = combine(pieces, values.map(value => [value]))
    }
    ways = combine(ways, pieces.map(way => fieldsOf(way, scope, split)))
  }
  return ways
}

/** The possible texts of a word that is not split, such as the value in `A=...`. */
export async function texts(word, scope) {
  if (!word) return ['']
  const ways = await expand(word, scope, { split: false })
  return ways.map(fields => fields.map(({ text }) => text).join(' '))
}

function combine(left, right) {
  if (left.length * right.length > WAYS) return [[{ ...field(UNKNOWN), quoted: true }]]
  return left.flatMap(a => right.map(b => [...a, ...b]))
}

// --- from pieces to fields ---

function fieldsOf(pieces, scope, split) {
  const separators = split && separatorsOf(scope)
  const done = []
  let now = null
  const add = (text, pattern) => {
    now ??= { text: '', pattern: '' }
    now.text += text
    now.pattern += pattern
  }
  const end = () => { if (now) done.push(now); now = null }

  for (const { text, list, quoted, live, star } of pieces) {
    const items = !list ? [text] : star && quoted ? [list.join(' ')] : list
    items.forEach((item, at) => {
      if (at) end()
      if (quoted) add(item, quote(item))
      else if (!live) add(item, item)
      else if (!separators) add(item, item.replace(/\\/g, '\\\\'))
      else item.split(separators).forEach((chunk, n) => {
        if (n) end()
        if (chunk) add(chunk, chunk.replace(/\\/g, '\\\\'))
      })
    })
  }
  end()
  const globs = !scope.state.options.noglob
  return done.map(({ text, pattern }) => ({ text, pattern: globs && isWild(pattern) ? pattern : null }))
}

/** Where Bash splits an unquoted value: at IFS, or at white space. */
function separatorsOf(scope) {
  const signs = scope.lookup('IFS')
  if (signs?.length !== 1 || hasSign(signs[0])) return /[ \t\n]+/
  if (!signs[0]) return null
  const set = signs[0].replace(/[\\\]^-]/g, '\\$&')
  return /^\s*$/.test(signs[0]) ? new RegExp(`[${set}]+`) : new RegExp(`[${set}]`)
}

/** A piece is { text } or { list }, quoted or not. `live` marks a value, which Bash splits. */
async function valuesOf(part, scope) {
  const { type, quoted } = part
  if (type === 'text') return [{ text: part.value, quoted }]
  if (type === 'command') {
    const text = await scope.output(part.body)
    return [{ text: text.replace(/\n+$/, ''), quoted, live: true }]
  }
  if (type === 'process') {
    await scope.output(part.body)
    return [{ text: '/dev/fd/63', quoted: true }]
  }
  if (type === 'math') {
    await arithmetic(part, scope)
    return [{ text: PLAIN, quoted: true }]
  }
  const values = await parameter(part, scope)
  const star = part.name === '*' || part.index?.raw === '*'
  return values.map(value => ({ [Array.isArray(value) ? 'list' : 'text']: value, quoted, live: true, star }))
}

/** Arithmetic is not worked out. A variable that it changes becomes some number. */
export async function arithmetic({ raw, parts }, scope) {
  for (const part of parts) await valuesOf(part, scope)
  const changed = /([A-Za-z_]\w*)\s*(?:\+\+|--|(?:[-+*/%&|^]|<<|>>)?=(?!=))|(?:\+\+|--)\s*([A-Za-z_]\w*)/g
  for (const [, before, after] of raw.matchAll(changed)) scope.assign(before ?? after, [PLAIN])
}

function tilde(parts, scope) {
  const [first, ...rest] = parts
  if (first?.type !== 'text' || first.quoted || first.value[0] !== '~') return parts
  const [who] = /^~[^/]*/.exec(first.value)
  const place = { '~': 'HOME', '~+': 'PWD', '~-': 'OLDPWD' }[who]
  const [folder] = (place && scope.lookup(place)) || [UNKNOWN]
  return [{ type: 'text', value: folder, quoted: true }, { ...first, value: first.value.slice(who.length) }, ...rest]
}

// --- variables ---

async function parameter(part, scope) {
  const { name, op, index } = part
  if (part.indirect && index) return [[PLAIN]] // ${!list[@]}: the numbers of the items
  let values = part.indirect ? pointed(scope.lookup(name), scope) : scope.lookup(name)
  if (index) values = values && pick(values, index.raw)
  else if (name !== '@' && name !== '*') values = values?.map(value => (Array.isArray(value) ? value[0] ?? '' : value))
  if (part.length) return (values ?? ['']).map(lengthOf)
  if (!op) return values ?? [UNKNOWN]

  const all = change => values.map(value => (Array.isArray(value) ? value.map(change) : change(value)))
  const each = change => all(value => (isMarked(value) ? UNKNOWN : change(value))) // a sign stands for a whole name
  const word = () => texts(part.arg, scope)
  const pattern = async () => {
    const [fields] = await expand(part.arg, scope, { split: false })
    return fields.map(one => one.pattern ?? quote(one.text)).join('')
  }
  switch (op) {
    case '-': case ':-': case '=': case ':=': {
      const set = (values ?? []).filter(value => value !== '' || op[0] !== ':')
      if (values && set.length === values.length) return values
      const either = [...set, ...await word()]
      if (op.endsWith('=')) scope.assign(name, either)
      return either
    }
    case '+': case ':+': return values ? word() : ['', ...await word()]
    case '?': case ':?': return values ?? [UNKNOWN]
    case '#': case '##': case '%': case '%%': {
      const cut = await pattern()
      const last = op === '##' && cut === '*/' // what follows the last slash holds no slash
      if (!values) return [last ? PLAIN : UNKNOWN]
      return all(value => (last ? lastName(value) : isMarked(value) ? scope.trimmed(value, cut, op) : trim(value, cut, op)))
    }
    case '/': case '//': case '/#': case '/%': {
      if (!values) return [UNKNOWN]
      const [from, [to]] = [await pattern(), await texts(part.with, scope)]
      return each(value => replace(value, from, to, op))
    }
    case '^': case '^^': return values ? each(value => (op[1] ? value : value.slice(0, 1)).toUpperCase() + (op[1] ? '' : value.slice(1))) : [UNKNOWN]
    case ',': case ',,': return values ? each(value => (op[1] ? value : value.slice(0, 1)).toLowerCase() + (op[1] ? '' : value.slice(1))) : [UNKNOWN]
    case ':': return values ? values.flatMap(value => cutOut(value, part, name)) : [UNKNOWN]
    default: return [UNKNOWN]
  }
}

const lengthOf = value => ((Array.isArray(value) ? value.some(isOpen) : hasSign(value)) ? PLAIN : String(value.length))

const pointed = (names, scope) =>
  names?.flatMap(name => (typeof name === 'string' && scope.lookup(name)) || [UNKNOWN])

/** Items of an array. An index that is not a plain number can mean each of them. */
function pick(values, index) {
  const lists = values.map(value => (Array.isArray(value) ? value : [value]))
  if (index === '@' || index === '*') return lists
  if (/^-?\d+$/.test(index)) return [...new Set(lists.flatMap(list => itemsAt(list, Number(index))))]
  const all = [...new Set(lists.flat())]
  return all.length && all.length <= WAYS ? all : [UNKNOWN]
}

/** The items that can stand at a place in a list. One that nobody knows can stand for many, so it can be behind the end too. */
export function itemsAt(list, at) {
  const open = list.filter(isOpen)
  if (open.length && (at < 0 ? -at > list.length : at >= list.length)) return open
  return orders(list).map(names => names.at(at) ?? '')
}

/** What follows the last slash. Of an unknown path that is some name. */
export const lastName = text => asName(text.slice(text.lastIndexOf('/') + 1))

/** ${x#pattern} and its three relatives: the shortest or longest piece off one end. */
export function trim(value, pattern, op) {
  if (value.length > LONGEST) return UNKNOWN
  const fits = toRegex(pattern, { slash: true })
  const front = op[0] === '#'
  const lengths = Array.from({ length: value.length + 1 }, (_, n) => n)
  if (op.length === 2) lengths.reverse()
  const size = lengths.find(n => fits.test(front ? value.slice(0, n) : value.slice(value.length - n)))
  if (size === undefined && !isWild(pattern)) return value
  const at = front ? size ?? 0 : value.length - (size ?? 0)
  const [piece, left] = front ? [value.slice(0, at), value.slice(at)] : [value.slice(at), value.slice(0, at)]
  // the piece can also end in the middle of text that nobody knows, but a name holds no slash
  const isSure = !hasSign(size === undefined ? value : op.length === 2 ? left : piece)
    || (!isOpen(value) && (front ? pattern.endsWith('/') : pattern[0] === '/'))
  if (isSure) return left
  const any = isOpen(value) ? UNKNOWN : PLAIN
  return front ? any + knownEnd(any + left) : known(left) + any
}

function replace(value, from, to, op) {
  if (value.length > LONGEST || from.split('*').length > 3) return UNKNOWN // that could take minutes
  if (!from) return value
  const { source } = toRegex(from, { slash: true, whole: false })
  const anchored = op === '/#' ? `^(?:${source})` : op === '/%' ? `(?:${source})$` : source
  return value.replace(new RegExp(anchored, op === '//' ? 'gu' : 'u'), () => to)
}

/** ${x:start:length}, also for lists: the possible values. */
function cutOut(value, part, name) {
  const [start, length] = [part.arg?.raw.trim(), part.with?.raw.trim()]
  const isNumber = /^-?\d+$/.test(start ?? '') && (length === undefined || /^\d+$/.test(length))
  if (!isNumber || (typeof value === 'string' && hasSign(value))) return [UNKNOWN]
  const from = Number(start) - ((name === '@' || name === '*') && Number(start) > 0 ? 1 : 0)
  const cut = one => one.slice(from).slice(0, length === undefined ? undefined : Number(length))
  if (typeof value === 'string') return [cut(value)]
  return orders(value).map(list => (cut(list).length ? cut(list) : list.filter(isOpen)))
}

// --- braces ---

/** {a,b} and {1..3}: one word becomes several. */
function braces(parts) {
  const has = parts.some(({ type, value, quoted }) => type === 'text' && !quoted && value.includes('{'))
  if (!has) return [parts]
  const signs = parts.flatMap(part =>
    (part.type === 'text' && !part.quoted ? [...part.value].map(value => ({ ...part, value })) : [part]))
  const open = signs.findIndex(part => is(part, '{'))
  try {
    return spread(signs, pairs(signs), 0, signs.length).map(joined)
  } catch (error) {
    if (!(error instanceof TooManyWords)) throw error
    return [joined([...signs.slice(0, open), { type: 'text', value: UNKNOWN, quoted: true }])]
  }
}

class TooManyWords extends Error {}

const is = (part, sign) => part.type === 'text' && !part.quoted && part.value === sign

/** Characters that stand next to each other are one text again. */
function joined(signs) {
  const out = []
  for (const part of signs) {
    const last = out.at(-1)
    if (part.type === 'text' && last?.type === 'text' && !part.quoted && !last.quoted) last.value += part.value
    else out.push({ ...part })
  }
  return out
}

/** For the place of each { that has a }: where it stands, its commas and its }. */
function pairs(signs) {
  const found = new Map()
  const open = []
  signs.forEach((part, at) => {
    if (is(part, '{')) open.push([at])
    else if (is(part, ',')) open.at(-1)?.push(at)
    else if (is(part, '}') && open.length) {
      const cuts = open.pop()
      found.set(cuts[0], [...cuts, at])
    }
  })
  return found
}

function spread(signs, found, from, to) {
  let words = [[]]
  let start = from
  for (let at = from; at < to; at++) {
    const cuts = found.get(at)
    const options = cuts && (cuts.length > 2
      ? cuts.slice(1).flatMap((cut, n) => spread(signs, found, cuts[n] + 1, cut))
      : range(signs.slice(at + 1, Math.min(cuts[1], at + 80))))
    if (!options) continue
    const before = signs.slice(start, at)
    const size = list => list.reduce((sum, { length }) => sum + length, 0)
    const all = (size(words) + words.length * before.length) * options.length + size(options) * words.length
    if (words.length * options.length > WORDS || all > SIGNS) throw new TooManyWords()
    words = words.flatMap(word => options.map(option => [...word, ...before, ...option]))
    at = cuts.at(-1)
    start = at + 1
  }
  const rest = signs.slice(start, to)
  return rest.length ? words.map(word => [...word, ...rest]) : words
}

function range(signs) {
  if (signs.some(({ type }) => type !== 'text')) return null
  const found = /^(?:(-?\d+)\.\.(-?\d+)|([A-Za-z])\.\.([A-Za-z]))(?:\.\.-?(\d+))?$/.exec(signs.map(({ value }) => value).join(''))
  if (!found) return null
  const [, low, high, first, last, by] = found
  const [from, to] = low ? [Number(low), Number(high)] : [first.charCodeAt(0), last.charCodeAt(0)]
  const step = Math.max(1, Number(by ?? 1))
  const text = value => [{ type: 'text', value, quoted: true }]
  if (Math.abs(to - from) / step > WORDS) return [text(PLAIN)]
  const width = /^-?0\d/.test(low) || /^-?0\d/.test(high) ? Math.max(low.length, high.length) : 0
  const out = []
  for (let at = from; from <= to ? at <= to : at >= to; at += from <= to ? step : -step) {
    out.push(text(low ? String(at).padStart(width, '0') : String.fromCharCode(at)))
  }
  return out
}
