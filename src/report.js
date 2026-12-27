// Everything that AGF says to people.

const NAMES = 3 // in one sentence
const LONG = 20 // names after an undo
const SETS = 10
const WIDTH = 60 // characters of a command in the list
// file names and commands come from the project, and these characters could redraw the screen
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu

export const HELP = [
  '/agf          shows what AGF kept in this project',
  '/agf undo     brings back what the latest answer destroyed',
  '/agf undo 2   brings back what command 2 of the list destroyed',
  '/agf check    shows that AGF works on this machine',
].join('\n')

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
export const plain = text => text.replace(CONTROL, ' ').trim()
const nameOf = ({ ref }) => ref.replace(/^refs\/heads\//, 'branch ').replace(/^refs\/tags\//, 'tag ')

/** "a, b, c and 2 more" */
export function some(names, most = NAMES) {
  const rest = names.length - most
  return names.slice(0, most).map(plain).join(', ') + (rest > 0 ? ` and ${rest} more` : '')
}

/** The names of files, branches, tags and stashes. `shorten` makes a path as short as it can be. */
export const namesOf = ({ files, refs }, shorten) => [...files.map(shorten), ...refs.map(nameOf)]

/** "3 files, 1 branch" */
function sizeOf({ files, refs }) {
  const kinds = [['refs/heads/', 'branch', 'branches'], ['refs/tags/', 'tag'], ['stash@', 'stash', 'stashes']]
  const counts = kinds.map(([start, ...words]) => [refs.filter(({ ref }) => ref.startsWith(start)).length, ...words])
  return [[files.length, 'file'], ...counts].filter(([n]) => n).map(words => count(...words)).join(', ')
}

/** "14:02", and the day too when that was another one */
function timeOf(at, now) {
  const [then, today] = [new Date(at), new Date(now)]
  const two = number => String(number).padStart(2, '0')
  const time = `${two(then.getHours())}:${two(then.getMinutes())}`
  if (then.toDateString() === today.toDateString()) return time
  return `${then.getFullYear()}-${two(then.getMonth() + 1)}-${two(then.getDate())} ${time}`
}

function short(command) {
  const line = plain(command)
  return line.length > WIDTH ? `${line.slice(0, WIDTH - 3)}...` : line
}

/** The line under an answer. */
export function line(losses, shorten) {
  const names = namesOf(losses, shorten)
  const it = names.length === 1 ? 'it' : 'them'
  return `AGF kept ${sizeOf(losses)} that a command deleted or overwrote: ${some(names)}. /agf undo brings ${it} back.`
}

export function list({ looked, sets, others, now }) {
  const rows = sets.slice(0, SETS).map((set, at) => [
    String(at + 1).padStart(2), timeOf(set.at, now), short(set.command), sizeOf(set), set.isPartly ? 'partly back' : set.isBack ? 'is back' : '',
  ])
  const widths = (rows[0] ?? []).map((_, column) => Math.max(...rows.map(row => row[column].length)))
  const older = sets.length - rows.length
  return [
    `AGF is on. It looked at ${count(looked, 'command')} in this session.`,
    '',
    sets.length ? 'AGF kept copies before these commands of this project:' : 'It has no copies from this project.',
    ...rows.map(row => row.map((cell, column) => cell.padEnd(widths[column])).join('  ').trimEnd()),
    older > 0 && `${older} older ${older === 1 ? 'one is' : 'ones are'} not shown.`,
    others > 0 && `Other projects have copies from ${count(others, 'command')}.`,
    '',
    HELP,
  ].filter(part => part !== false).join('\n')
}

export const noSuchNumber = number => `There is no number ${number} in the list, so nothing changed. /agf shows the list.`

/** `last`: the newest copies of another session, and their number in the list; or nothing. */
export function nothingLeft(last, number, now) {
  const start = 'Nothing from this session is left to bring back.'
  if (!last) return `${start} /agf lists every copy that AGF still has.`
  return `${start} An earlier one ran "${short(last.command)}" at ${timeOf(last.at, now)}: /agf undo ${number} brings back what that destroyed.`
}

/** `results`: what became of one set after the other. `replaced`: the number of the copies of what had to leave its place. */
export function undone(from, results, replaced, shorten) {
  const all = key => results.flatMap(result => result[key])
  const part = (title, places) => {
    const names = places.map(place => (/^(?:refs\/|stash@)/.test(place) ? nameOf({ ref: place }) : shorten(place)))
    return names.length && `  ${title}: ${some(names, LONG)}`
  }
  const failed = all('failed')
  return [
    `${from}:`,
    part('back', all('back')),
    part('was there already', all('same')),
    part('next to another version, which stays', all('beside').map(({ as }) => as)),
    part('could not come back', failed),
    failed.length && 'AGF still has the copies. Something may stand in their way.',
    replaced && `What stood there before is kept too: /agf undo ${replaced} brings it back.`,
  ].filter(Boolean).join('\n')
}

export const fromAnswer = (turn, now) => `From the answer that began at ${timeOf(turn, now)}`
export const fromCommand = ({ command, at }, now) => `From "${short(command)}" at ${timeOf(at, now)}`
