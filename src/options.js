// Splits the arguments of a program into flags, options with a value, and the rest.
import { field } from './expand.js'

/**
 * `values`: letters of short options that take a value. `long`: names of long options that take one.
 * `strict`: everything after the first other argument belongs to the rest, as for `sudo CMD -x`.
 * In the result, `given` has every option with a value: [{ name, value }]. `values` has the last of each name.
 */
export function options(args, { values: letters = '', long = [], strict = false } = {}) {
  const flags = []
  const given = []
  const rest = []
  const give = (name, value) => given.push({ name, value })
  for (let at = 0; at < args.length; at++) {
    const { text } = args[at]
    if (text === '--') { rest.push(...args.slice(at + 1)); break }
    if (text.startsWith('--')) {
      const [name, value] = /^--([^=]*)=?([^]*)$/.exec(text).slice(1)
      flags.push(name)
      if (text.includes('=')) give(name, field(value))
      else if (long.includes(name)) give(name, args[++at])
    } else if (/^-./.test(text)) {
      for (let n = 1; n < text.length; n++) {
        flags.push(text[n])
        if (!letters.includes(text[n])) continue
        give(text[n], n + 1 < text.length ? field(text.slice(n + 1)) : args[++at])
        break
      }
    } else if (strict) {
      rest.push(...args.slice(at))
      break
    } else rest.push(args[at])
  }
  const values = Object.fromEntries(given.map(({ name, value }) => [name, value]))
  return { flags, values, given, rest, has: (...names) => names.some(name => flags.includes(name)) }
}
