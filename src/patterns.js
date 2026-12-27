// Bash patterns, and the signs that stand for text nobody can know in advance.

/** Any text at all. */
export const UNKNOWN = '\uE000'
/** Any text without a slash, such as a date or a number. */
export const PLAIN = '\uE001'
/** A name that did not exist before, from mktemp. */
export const FRESH = '\uE002'
/** The last name of a path that nobody can tell: also without a slash, but another one for each path. */
export const OWN = '\uE003'
/** The first and the last sign for one of the files that a find reaches, the {} of `find -exec`, or that a list names. */
export const FOUND = [0xE100, 0xE1FF]
export const LISTED = [0xE400, 0xE4FF]
const MARKS = '\\uE100-\\uE1FF\\uE400-\\uE4FF'

const MOST = 64
/** Possible values. When there are too many of them, any text is possible. */
export const few = values => (values.length > MOST ? [UNKNOWN] : values)

const [SIGN, OPEN, MARK] = [`\\uE000-\\uE003${MARKS}`, `\\uE000${MARKS}`, MARKS].map(signs => new RegExp(`[${signs}]`))
export const hasSign = text => SIGN.test(text)
/** The part of a text before the first sign, and the part after the last one. */
export const known = text => text.split(SIGN, 1)[0]
export const knownEnd = text => text.split(SIGN).slice(1).at(-1) ?? ''
/** The text for people. */
export const shown = text => text.replace(new RegExp(SIGN, 'g'), '…')
/** Does the text hold a part that can be anything, with slashes too? */
export const isOpen = text => OPEN.test(text)
/** The same text when such a part is only a name. */
export const asName = text => text.replace(new RegExp(OPEN, 'g'), OWN)
/** Does it hold a part that can be any name? The same text with a * for each of them. */
export const hasName = text => /[\uE001\uE003]/.test(text)
export const asGlob = text => text.replace(/[\uE001\uE003]/g, '*')
/** Is that part one of the files of a find or a list? Where does it stand? */
export const isMarked = text => MARK.test(text)
export const markAt = text => text.search(MARK)
export const isListed = text => /[\uE400-\uE4FF]/.test(text)
/** The names in a text that is nothing but a list of files, or null. */
export const listed = text => {
  const names = text?.split(/[\s\0]+/).filter(Boolean) ?? []
  return names.length && names.every(name => isListed(name) && !name.includes(UNKNOWN)) ? [...new Set(names)] : null
}

const CLASSES = {
  alpha: 'A-Za-z', digit: '0-9', alnum: 'A-Za-z0-9', upper: 'A-Z', lower: 'a-z', space: '\\s', blank: ' \\t',
  punct: '!-\\/:-@\\[-`{-~', xdigit: '0-9A-Fa-f', word: '\\w',
}

/** Writes text as a pattern that matches only itself. */
export const quote = text => text.replace(/[\\*?[\]()|!+@]/g, '\\$&')

/** Does a pattern contain a sign that stands for more than itself? */
export const isWild = pattern => /[*?[\uE001\uE003]|[+@!]\(/.test(pattern.replace(/\\[^]/g, ''))

/** The text of a pattern without its backslashes. */
export const unquote = pattern => pattern.replace(/\\([^])/g, '$1')

/** Splits a pattern at its slashes. */
export const split = pattern => pattern.match(/(?:\\[^]|[^\\/])+/g) ?? []

/**
 * A regular expression for a pattern.
 * `slash`: do * and ? also match a slash? `fold`: is upper case the same as lower case?
 * `whole`: must the pattern match all of the text?
 */
export function toRegex(pattern, { slash = false, fold = false, whole = true, all = false } = {}) {
  const parts = pieces(pattern, slash ? '[^]' : '[^/]')
  const body = whole ? steady(parts) : plain(parts)
  const flags = `u${fold ? 'i' : ''}${all ? 'g' : ''}`
  try {
    return new RegExp(whole ? `^(?:${body})$` : body, flags)
  } catch {
    return /^/ // a set such as [z-a]; matching too much is the safe side
  }
}

/** The parts of the expression. A part of any length is { star }, and a choice between texts is { group }. */
function pieces(pattern, any) {
  const out = []
  for (let at = 0; at < pattern.length; at++) {
    const sign = pattern[at]
    if ('?*+@!'.includes(sign) && pattern[at + 1] === '(') {
      const end = closing(pattern, at + 1)
      if (end > 0) {
        const options = choices(pattern.slice(at + 2, end)).map(option => pieces(option, any))
        // "anything but", or a longer text any number of times: this matches more than Bash does, which is the safe side
        const isLoose = sign === '!' || ('+*'.includes(sign) && options.some(option => option.length > 1 || option[0]?.star))
        if (isLoose) out.push({ star: any })
        else out.push({ group: `(?:${options.map(plain).join('|')})${sign === '@' ? '' : sign}` })
        at = end
        continue
      }
    }
    if (sign === '\\' && at + 1 < pattern.length) out.push(literal(pattern[++at]))
    else if (sign === '*' || hasName(sign)) out.push({ star: sign === '*' ? any : '[^/]' })
    else if (isOpen(sign)) out.push({ star: '[^]' })
    else if (sign === FRESH) out.push('(?!)')
    else if (sign === '?') out.push(any)
    else if (sign === '[') {
      const set = /^\[([!^]?)(\]?(?:\[:\w+:\]|\\[^]|[^\]\\])*)\]/.exec(pattern.slice(at))
      if (set) {
        const inside = set[2].replace(/\[:(\w+):\]|\\([^])|([[\]&~^|])/g,
          (_, name, escaped, special) => CLASSES[name] ?? (escaped === '-' ? '\\-' : literal(escaped ?? special ?? '')))
        out.push(`[${set[1] ? '^' : ''}${inside}]`)
        at += set[0].length - 1
      } else out.push('\\[')
    } else out.push(literal(sign))
  }
  return out
}

const plain = parts => parts.map(part => part.group ?? (part.star ? `${part.star}*` : part)).join('')

/**
 * With several stars an expression tries every way to share a text out between them, which can take minutes. The
 * shortest text for a star is always as good as any other, except for the last one. So the others get one try each.
 */
function steady(parts) {
  const stars = parts.filter(({ star }) => star)
  if (stars.length < 3 || stars.some(({ star }) => star !== stars[0].star) || parts.some(({ group }) => group)) return plain(parts)
  const texts = [''] // what stands before the first star, between two of them, and after the last one
  for (const part of parts) {
    if (part.star) texts.push('')
    else texts[texts.length - 1] += part
  }
  const middle = texts.slice(1, -1).map((text, n) => `(?=(?<s${n}>${stars[0].star}*?${text}))\\k<s${n}>`)
  return `${texts[0]}${middle.join('')}${stars[0].star}*${texts.at(-1)}`
}

const literal = sign => (/[\\^$.*+?()[\]{}|/]/.test(sign) ? `\\${sign}` : sign)

function closing(pattern, open) {
  for (let at = open, depth = 0; at < pattern.length; at++) {
    if (pattern[at] === '\\') at++
    else if (pattern[at] === '(') depth++
    else if (pattern[at] === ')' && --depth === 0) return at
  }
  return -1
}

function choices(text) {
  const out = ['']
  for (let at = 0, depth = 0; at < text.length; at++) {
    if (text[at] === '|' && !depth) { out.push(''); continue }
    if (text[at] === '(') depth++
    if (text[at] === ')') depth--
    out[out.length - 1] += text[at] === '\\' ? text[at] + (text[++at] ?? '') : text[at]
  }
  return out
}
