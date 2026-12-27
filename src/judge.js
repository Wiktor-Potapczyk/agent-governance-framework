// Decides about one tool call before it runs.
//
//   { answer: 'pass' }                                nothing would be lost
//   { answer: 'keep', ...losses, text }               AGF keeps these first, then the command may run
//   { answer: 'ask', rule, rules, ...losses, text }   no copy can make this undoable: a person decides
//   { answer: 'rewrite', rule, text }                 AGF cannot tell what would be lost
//
// `rules` has every reason of the question, and `rule` the strictest. The losses are `files`, `refs`, `also`,
// `times`, `trees` and `bytes`: see losses.js. `times` tells when each of `files` and `also` last changed.
import { Disk, TooMuch } from './disk.js'
import { follow } from './follow.js'
import { losses, nothingSeen } from './losses.js'
import { shown } from './patterns.js'
import { namesOf, plain, some } from './report.js'
import { Unreadable, parse } from './shell.js'

const start = String.raw`(?:^|[^\w.-])`
const end = String.raw`(?![\w-])`
const GIT = 'rm|clean|reset|checkout|restore|switch|merge|rebase|cherry-pick|revert|am|worktree|branch|tag|update-ref|stash|submodule|fetch|pull|push|reflog|gc|prune|filter-repo|mv|apply|checkout-index|read-tree|bundle'
const word = names => new RegExp(`${start}(?:${names})${end}`)

/** Programs that can destroy something, and what else has to stand in the command. */
const ALWAYS = word('rm|unlink|shred|rsync|tee|sponge|cp|mv|install|ln|truncate|dd|uniq|xxd')
const SOMETIMES = [
  ['git', `${start}(?:${GIT})${end}|\\s(?:--output|-o)`],
  ['find', '-(?:delete|exec|ok|fprint|fls)'],
  ['sed|perl', '\\s-(?:-in-place|[^\\s-]*i)'],
  ['sort|shuf', '\\s-(?:-output|[^\\s-]*o)'],
  ['curl|wget', '\\s-(?:-output|-remote-name|[^\\s-]*[oO])'],
  ['tar', '\\s-?(?:-create|[A-Za-z]*c)'],
  ['gzip|gunzip|bzip2|bunzip2|xz|unxz|zstd|unzstd', '\\s-(?:-force|[^\\s-]*f)'],
  ['openssl', '\\s-(?:key)?out'],
].map(([names, detail]) => [word(names), new RegExp(detail)])

/** Words that a harmless command may hold too. Without one of them no program that AGF knows destroys anything. */
const hasRiskyWord = text => ALWAYS.test(text) || SOMETIMES.some(([program, detail]) => program.test(text) && detail.test(text))
/** These only make something, which AGF remembers: what Claude made itself is no loss of the user. */
const MAKES = word('mkdir|touch')
/** Programs that run the rest of their words as a command. */
const RUNS = word('sudo|doas|env|command|builtin|exec|nohup|time|timeout|nice|stdbuf|setsid|flock|su|xargs|parallel|eval|source|bash|sh|zsh|dash|ksh')
/** A redirection that writes to a file, as far as the text alone can tell. */
const OVERWRITES = /(?<![>=-])>(?![>(]|&\s*(?:\d+-?|-)(?![^\s;&|)]))[|&]?[ \t]*(?!\/dev\/)\S/
/** A command that names one of these may change which files git ignores. */
const IGNORES = /\.gitignore|info\/exclude|git\/ignore|excludesfile/i

/** Can this command destroy or make anything at all? A quick look at its words, also without their quotes. */
export const isWorthALook = command => /[>$`]/.test(command)
  || [command, command.replace(/["'\\]/g, '')].some(text => hasRiskyWord(text) || MAKES.test(text))

export async function judge({ tool, command, cwd, project }, host, seen = nothingSeen()) {
  if (tool !== 'Bash' || !command || !isWorthALook(command)) return { answer: 'pass' }
  try {
    const tree = parse(command)
    if (!isRisky(tree)) return { answer: 'pass' }
    const disk = new Disk(host, project)
    const effects = await follow(tree, disk.paths.absolute(cwd, '/'), disk)
    if (effects.every(({ kind }) => kind === 'staging')) return { answer: 'pass' } // that alone destroys nothing
    const found = await losses(effects, disk.paths.absolute(project, '/'), disk, { command, ignores: IGNORES.test(command), seen })
    return answer(found, path => disk.paths.relative(path, found.project))
  } catch (error) {
    if (error instanceof TooMuch) return answer({ asks: [{ rule: 'too-big', what: null }], unknown: [], files: [], also: [], trees: [], refs: [], bytes: 0 })
    const refuse = text => ({ answer: 'rewrite', rule: 'unreadable', text: plain(text) })
    if (!(error instanceof Unreadable)) return refuse(`AGF could not check this command: ${error.message}. It can destroy files, so it did not run.`)
    // Bash itself refuses nearly everything that AGF cannot read
    if (!hasRiskyWord(command) && !OVERWRITES.test(command)) return { answer: 'pass' }
    return refuse(`AGF cannot read this command: ${error.message}. It can destroy files, so split it into smaller commands.`)
  }
}

const isPlain = ({ parts }) => parts.every(({ type }) => type === 'text')
const textOf = ({ parts }) => parts.map(({ type, value }) => (type === 'text' ? value : ' ')).join('')

/** Is there a program to look at, a text that can hold one, or a redirection that writes to a file? */
function isRisky(node) {
  if (!node || typeof node !== 'object') return false
  if (node.type === 'simple' && node.words.length) {
    const text = node.words.map(textOf).join(' ')
    const raw = node.words.map(one => one.raw).join(' ')
    // `$X a.txt` can be any program
    const isHidden = !isPlain(node.words[0]) || (RUNS.test(textOf(node.words[0])) && !node.words.every(isPlain))
    if (isHidden || text.includes('>') || [text, raw].some(one => hasRiskyWord(one) || MAKES.test(one))) return true
  }
  if (node.text && (node.text.raw.includes('>') || hasRiskyWord(node.text.raw))) return true // a here-document can be a script
  if (node.op && node.target && isWritten(node)) return true
  return Object.values(node).some(isRisky)
}

/** Does a redirection write to a file? `>&2` and `>&-` do not. */
function isWritten({ op, fd, target }) {
  if (target.raw.startsWith('/dev/') || op === '<') return false
  if (op === '<>') return Boolean(fd) && fd !== '0'
  return op !== '>&' || !/^(?:\d+-?|-)$/.test(target.raw)
}

const ASKS = {
  project: what => `This deletes ${what}, and with it the project, your home folder or the git history.`,
  copies: what => `This deletes ${what}, where AGF keeps its copies.`,
  'too-big': what => (what === null ? 'This touches more files than AGF can list.'
    : `This would destroy ${what} that git has no copy of. That is more than AGF keeps.`),
  'shared-history': () => 'This rewrites or deletes a main branch on the remote, where other people may have work.',
  'safety-net': () => 'This removes what git keeps to recover lost commits.',
  network: what => `This works on files of another computer (${what}), where AGF does not look.`,
}
const STRICTEST = ['project', 'copies', 'shared-history', 'safety-net', 'network', 'too-big']

/** `shorten` makes a path as short as it can be for people. */
function answer({ asks, unknown, files, also, trees, refs, bytes }, shorten) {
  const losses = {
    files: files.map(({ path }) => path), refs, also: also.map(({ path }) => path), times: [...files, ...also].map(({ time }) => time), trees, bytes,
  }
  const [{ program, what, isGit } = {}] = unknown
  if (asks.length) {
    asks.sort((a, b) => STRICTEST.indexOf(a.rule) - STRICTEST.indexOf(b.rule))
    const reasons = new Map(asks.map(({ rule, what }) => [rule, ASKS[rule](what)]))
    const more = unknown.length ? ` AGF also cannot tell which files \`${program}\` would destroy.` : ''
    const text = plain(`${[...reasons.values()].join(' ')} AGF cannot undo that, so a person has to decide.${more}`)
    const rules = [...reasons.keys(), ...(unknown.length ? ['unknown-target'] : [])]
    return { answer: 'ask', rule: rules[0], rules, ...losses, text }
  }
  if (unknown.length) {
    const text = isGit ? `The list of files for \`${program}\` can hold files of the \`.git\` folder, and changing those can break the repository. `
      + "Leave that folder out, for example with `git ls-files`, `grep --exclude-dir=.git` or `find -not -path '*/.git/*'`."
      : `AGF cannot tell which files \`${program}\` would destroy, because ${readable(what)} is only known when the command runs. `
      + 'Find out the paths first, then write them into the command.'
    return { answer: 'rewrite', rule: 'unknown-target', text: plain(text) }
  }
  if (!files.length && !refs.length) return { answer: 'pass' }
  const names = some(namesOf(losses, shorten))
  return { answer: 'keep', ...losses, text: `AGF keeps a copy first, because this command destroys what git cannot bring back: ${names}.` }
}

const readable = what => (what === 'standard input' ? 'its list of files' : `\`${shown(what)}\``)
