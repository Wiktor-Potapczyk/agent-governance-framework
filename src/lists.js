// Programs that print names of files, and programs that hand such a list on.
//
// `grep -rl old src | xargs sed -i ...` edits files that nobody can name before it runs. But they all stand below `src`,
// so AGF can keep those that git has no copy of. One sign stands for all files of a list: see `marks` in follow.js. To
// tell what a command deletes, that is too vague, unless the names themselves are known.
import { field } from './expand.js'
import { options } from './options.js'
import { UNKNOWN, hasSign, isMarked, isOpen, listed, toRegex } from './patterns.js'

const MOST = 100 // folders in one list
const NAMES = 1000
const PATHS = 100 // paths after a git command that AGF compares
/** For a git command that is limited to no path: see inPaths. */
export const EVERYWHERE = [{ start: '.', fits: () => true }]

/** Hands on some lines of the text that the program reads. Nobody can tell what it makes of another text. */
export function handOn(call, isWhole = true) {
  const { input } = call.io
  if (!isWhole || !input) return call.say(UNKNOWN)
  if (listed(input)) return call.say(input)
  if (hasSign(input)) return call.say(UNKNOWN)
  // the program that gets a line can take it for several names
  const names = new Set([...input.split('\n'), ...input.split(/\s+/)].filter(Boolean))
  if (names.size) some([...names], call)
}

async function isFolder(name, call) {
  const found = await Promise.all(call.state.folders.map(folder => call.isFolder(call.paths.absolute(name, folder))))
  return found.some(Boolean)
}

/** Prints some of these names. */
export function some(names, call) {
  const [signed, plain] = [names.filter(hasSign), names.filter(name => !hasSign(name))]
  if (!names.length || plain.length > NAMES || !signed.every(isMarked)) return call.say(UNKNOWN)
  const files = signed.map(name => call.follower.marks.get(name)
    ?? { places: [{ start: field(name), reach: (steps, deep) => deep || !steps.length }] })
  call.list({
    names: [...plain, ...files.flatMap(({ names = [] }) => names)], places: files.flatMap(({ places = [] }) => places),
    tracked: names.length === 1 ? files[0]?.tracked : [],
  })
}

/** Prints files out of these names: a file itself, and of a folder everything for which `fits(steps)` is true. */
async function below(names, fits, call) {
  const isTree = await Promise.all(names.map(name => hasSign(name) || isFolder(name, call)))
  const [trees, files] = [names.filter((_, at) => isTree[at]), names.filter((_, at) => !isTree[at])]
  if (trees.length > MOST || files.length > NAMES) return call.say(UNKNOWN)
  call.list({ names: files, places: trees.map(name => ({ start: field(name), reach: steps => (steps.length ? fits(steps) : hasSign(name)) })) })
}

/** The globs of these options. One that nobody can tell is UNKNOWN. */
const globsOf = (given, ...names) => given.filter(one => names.includes(one.name)).map(({ value }) => value?.text ?? UNKNOWN)

const GREP = {
  values: 'efmABCdD',
  long: ['regexp', 'file', 'include', 'exclude', 'exclude-dir', 'exclude-from', 'max-count', 'context', 'after-context',
    'before-context', 'label', 'binary-files', 'directories', 'devices'],
}

export async function grep(args, call) {
  if (!call.io.output) return
  const { flags, has, given, rest } = options(args, GREP)
  const names = await call.names(has('e', 'f', 'regexp', 'file') ? rest : rest.slice(1))
  const isDeep = has('r', 'R', 'recursive', 'dereference-recursive')
  if (!has('l', 'L', 'files-with-matches', 'files-without-match') || has('c', 'count')) {
    return handOn(call, !names.length && !isDeep && flags.every(flag => 'vEFGPiwxeyzhsm'.includes(flag)))
  }
  if (!isDeep) return some(names, call)
  const include = globsOf(given, 'include').map(glob => toRegex(glob))
  const [exclude, folders] = ['exclude', 'exclude-dir'].map(name => globsOf(given, name).filter(glob => !hasSign(glob)).map(glob => toRegex(glob)))
  // a file that no glob means is left out only when the first one is an --include
  const isStrict = given.find(({ name }) => /^(?:in|ex)clude$/.test(name))?.name === 'include'
  const isIn = name => include.some(glob => glob.test(name)) || (!isStrict && !exclude.some(glob => glob.test(name)))
  return below(names.length ? names : ['.'], steps => (
    isIn(steps.at(-1)) && !steps.slice(0, -1).some(step => folders.some(glob => glob.test(step)))), call)
}

const RG = {
  values: 'ABCEefgjmMrtTd',
  long: ['regexp', 'file', 'glob', 'iglob', 'type', 'type-not', 'type-add', 'type-clear', 'max-count', 'max-columns', 'max-depth',
    'max-filesize', 'context', 'after-context', 'before-context', 'encoding', 'engine', 'threads', 'replace', 'sort', 'sortr',
    'color', 'colors', 'ignore-file', 'path-separator', 'pre', 'pre-glob', 'context-separator', 'field-match-separator'],
}

/** rg looks into hidden files only when somebody asks for them. */
export async function rg(args, call) {
  if (!call.io.output) return
  const { has, given, rest } = options(args, RG)
  const isList = has('l', 'files-with-matches', 'files-without-match', 'files') && !has('c', 'count', 'count-matches')
  if (!isList) return call.say(UNKNOWN)
  const names = await call.names(has('files', 'e', 'f', 'regexp', 'file') ? rest : rest.slice(1))
  const globs = globsOf(given, 'g', 'glob', 'iglob')
  const sparesGit = globs.some(glob => /^!(\*\*\/)?\.git(\/\**)?$/.test(glob))
  const showsAll = has('u', 'unrestricted', 'hidden', '.') || globs.some(glob => hasSign(glob) || (glob[0] !== '!' && /(^|\/)\.[^/]*\//.test(glob)))
  return below(names.length ? names : ['.'], steps => !(sparesGit && steps.includes('.git'))
    && (showsAll || (globs.length ? steps.slice(0, -1) : steps).every(step => step[0] !== '.')), call)
}

/** Without options that add something to the names. Of a folder, `ls` prints what is in it. */
export async function ls(args, call) {
  if (!call.io.output) return
  const { flags, rest } = options(args)
  if (!flags.every(flag => '1AaBcdfhprStuUG'.includes(flag))) return call.say(UNKNOWN)
  const names = rest.length ? await call.names(rest) : ['.']
  const isAlone = flags.includes('d') // then a folder stands for itself
  const isTree = await Promise.all(names.map(name => !isAlone && (isOpen(name) || isFolder(name, call))))
  if (!isTree.some(Boolean) && (names.length === 1 || (isAlone && flags.every(flag => 'd1'.includes(flag))))) { // the order is known
    const found = await Promise.all(names.map(async name => (await call.isThere(call.paths.absolute(name, call.state.folders[0])) ? `${name}\n` : '')))
    return call.say(found.join(''))
  }
  if (isTree.some(Boolean)) call.list({ places: [{ start: field('.'), reach: (steps, deep) => (deep ? steps.length > 0 : steps.length === 1) }] })
  const others = names.filter((name, at) => isOpen(name) || !isTree[at])
  if (others.length) some(others, call)
}

/**
 * Where the files stand that git prints when a command is limited to these paths: [{ start, fits }]. `fits` takes the
 * names that lead from the start to a file. Null when nobody can tell.
 */
export function inPaths(paths, fold) {
  const own = paths.filter(path => !/^:(?:[!^]|\([^)]*exclude)/.test(path))
  if (own.some(path => isOpen(path) || /^(?:[/~]|[A-Za-z]:|:(?!\())|(?:^|\/)\.\.(?:\/|$)|^:\([^)]*top/.test(path))) return null
  const names = own.map(path => path.split('/').filter(step => step && step !== '.').join('/'))
  if (!names.length || names.length > PATHS || names.some(name => !name || name[0] === ':')) return EVERYWHERE
  return names.map(name => {
    if (!/[*?[\\]/.test(name)) return { start: name, fits: () => true }
    const test = toRegex(name, { slash: true, fold })
    return { start: '.', fits: steps => steps.some((_, at) => test.test(steps.slice(0, at + 1).join('/'))) }
  })
}
