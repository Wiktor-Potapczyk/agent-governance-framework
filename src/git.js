// git: which of its commands throw something away, and what.
//
//   discard    folder, paths or null, index, rev, newer,   uncommitted changes. `stored`: a stash takes them, and more:
//              switched, stored, recurse, deletes          { untracked, ignored }. `recurse`: submodules follow;
//                                                          `deletes`: they go as a whole
//   arrive     folder, rev, switched, moved, ruled, stops  another revision comes, over files that git ignores
//   refused    folder, hidden                              git may put the changes away and take them back, without
//                                                          what a stash cannot hold. `hidden`: when it refuses a
//                                                          merge, edits are gone that it was told not to look at
//   hidden     folder, paths or null, sparse               changes that git was told not to look at
//   clean      folder, paths, folders, ignored, nested,    untracked files. `rules`: the commits whose .gitignore files
//              rules                                       are there by then; `untracked`: those that git does not track
//                                                          are gone; `removed`: those that it tracks in these paths
//   staging    folder, rev, emptied                        the staging area gets other content, so what only it had
//                                                          is gone; `emptied`: it gets the files of the commit `rev`
//   worktree   folder, path, force
//   branches   folder, root, names or null                 branches or tags; `root` is refs/heads/ or refs/tags/
//   rewind     folder, root, name, rev, switched           a branch or tag moves to another commit
//   stashes    folder, which: a number or 'all'
//   popped     folder, which                               a stash goes, and its changes are in the files again
//   push       folder or null, remote, place, branch,      only forced pushes and deletions
//              switched, remotes
//   safety     folder or null, stashes                     what git keeps for recovery
//
// `null` for paths means the whole repository, for names every branch. `switched`: the branches to which the command
// switched before, see follow.js.
import { field } from './expand.js'
import { EVERYWHERE, inPaths } from './lists.js'
import { options } from './options.js'
import { FRESH, PLAIN, UNKNOWN, asGlob, hasSign, isOpen } from './patterns.js'
import { transfer } from './transfer.js'

const GLOBAL_VALUES = ['-c', '--git-dir', '--namespace', '--exec-path', '--super-prefix', '--config-env']
const PATHS_LONG = ['conflict', 'pathspec-from-file', 'source', 'inter-hunk-context', 'unified', 'orphan']
const FETCH_LONG = ['depth', 'deepen', 'shallow-since', 'shallow-exclude', 'jobs', 'refmap', 'upload-pack', 'server-option', 'negotiation-tip', 'filter']
const MERGE_LONG = ['strategy', 'strategy-option', 'message', 'file', 'into-name', 'cleanup', 'mainline', 'onto', 'exec']
const UPSTREAM = '@{upstream}'
const EVERYTHING = ':/' // the whole repository, as a path for git

export async function git(args, call) {
  let { folders } = call.state
  const settings = []
  let at = 0
  for (; /^-/.test(args[at]?.text); at++) {
    const [name, value] = args[at].text.split(/=([^]*)/)
    if (name === '-C' || name === '--work-tree') {
      const text = value ?? args[++at]?.text ?? ''
      folders = folders.map(folder => call.paths.absolute(text, folder))
    } else if (GLOBAL_VALUES.includes(name) && value === undefined) {
      at++
      if (name === '-c') settings.push(args[at]?.text ?? '')
    }
  }
  const name = args[at]?.text
  const known = Object.hasOwn(commands, name)
  const own = args.slice(at + 1)
  const isTold = ['rev-parse', 'ls-files', 'grep', 'diff'].includes(name) || (name === 'branch' && own.some(({ text }) => text === '--show-current'))
  if (!isTold) call.say(UNKNOWN)
  const recurse = own.some(({ text }) => text === '--recurse-submodules')
  if (known) return commands[name](own, new Git(call, folders, { settings, recurse }))
}

class Git {
  /** `settings`: what `git -c NAME=VALUE` sets. `recurse`: does the command take submodules along? */
  constructor(call, folders, { settings = [], recurse = false } = {}) {
    Object.assign(this, { call, folders, settings, recurse })
  }

  note(kind, details) {
    const anywhere = kind === 'push' || kind === 'safety' // these matter wherever the command runs
    // these destroy something so seldom that an unknown folder is no reason to stop
    const isRare = ['arrive', 'refused', 'hidden', 'staging'].includes(kind) || details?.stored
    for (const folder of this.folders) {
      if (!hasSign(folder)) this.call.note(kind, { folder, ...details })
      else if (anywhere) this.call.note(kind, { folder: null, ...details })
      else if (!isRare && !folder.includes(FRESH)) this.call.unknown(field(folder), this.call.follower.above(folder))
    }
  }

  /** The paths as git gets them. Notes one that nobody can tell, and returns null. */
  async paths(fields) {
    const unknown = fields.find(one => isOpen(one.text))
    if (unknown) {
      for (const folder of this.folders) this.call.unknown(unknown, folder)
      return null
    }
    const names = await this.call.names(fields)
    return names.filter(name => !name.includes(FRESH)).map(asGlob)
  }

  async discard(fields, { index = false, rev = null, newer = false, deletes = false } = {}) {
    const paths = fields && await this.paths(fields)
    if (fields && !paths?.length) return
    const { added, forced, fetched, switched } = this.call.state.disk
    const moved = rev && (switched.length || (fetched && !/^(HEAD|@)/.test(rev)))
    const isNewer = Boolean(newer || (index && added) || moved)
    this.note('discard', { paths, index, rev: this.now(rev), switched, newer: isNewer, recurse: this.recurse, deletes })
    this.rules(rev ?? 'HEAD')
    if (index) for (const { folders, paths } of forced) new Git(this.call, folders).ignored(paths)
  }

  /** Git writes the files of another revision, but it spares changed and untracked ones. `stops`: staged ones too. */
  arrive(rev, { stops = false } = {}) {
    const { committed, bases, switched, rules } = this.call.state.disk
    this.note('arrive', { rev: this.now(rev), switched, moved: committed || bases.length > 0, ruled: rules.length > 0, stops })
    this.rules(rev)
  }

  /** What the command fetches first is known only as far as it was fetched before. */
  now(rev) {
    const { fetched } = this.call.state.disk
    return rev === 'FETCH_HEAD' && fetched ? (fetched === true ? UPSTREAM : fetched) : rev
  }

  /** From here on, the .gitignore files are those of the commit `rev`. For the details see the top of this file. */
  rules(rev, details) {
    const { rules, switched } = this.call.state.disk
    const own = this.folders.filter(folder => !hasSign(folder)).map(folder => ({ folder, rev: this.now(rev), switched, ...details }))
    this.call.did({ rules: [...rules, ...own] })
  }

  /** Untracked files go. `ignored`: 'no', 'too' or 'only'. */
  cleans(details) {
    this.note('clean', { ...details, rules: this.call.state.disk.rules })
    this.rules(null, { untracked: true })
  }

  /** Does `git clean` delete files here without -f? People can turn that check off. */
  async cleansFreely() {
    if (this.call.state.disk.remotes || this.settings.some(text => /^clean\.requireforce=(false|no|off|0*)$/i.test(text))) return true
    const folders = this.folders.filter(folder => !hasSign(folder))
    const found = await Promise.all(folders.map(folder => this.call.disk.setting(folder, 'clean.requireForce')))
    return found.includes(false)
  }

  /** Files of the disk go into the staging area, or out of it. What it had of them before is gone. */
  restages() { this.note('staging', { rev: 'HEAD', emptied: false }) }

  /** The staging area gets the files of a commit, and the branch may go back to it without touching the disk. */
  unstages(rev = 'HEAD') {
    const { bases } = this.call.state.disk
    const own = this.folders.filter(folder => !hasSign(folder)).map(folder => {
      const from = bases.findLast(one => one.folder === folder)?.rev ?? 'HEAD' // HEAD~1 counts from there
      return { folder, rev: isOpen(rev) ? from : rev.replace(/^(?:HEAD|@)(?=$|[~^])/, () => from) }
    })
    for (const one of own) this.call.note('staging', { ...one, emptied: true })
    this.call.did({ bases: [...bases, ...own] })
  }

  /** A commit that the command made goes with its branch. What it holds are the changes of now. */
  async uncommits(names) {
    const { committed, switched } = this.call.state.disk
    if (!committed) return
    const folders = this.folders.filter(folder => !hasSign(folder))
    const now = await Promise.all(folders.map(folder => this.call.disk.git(folder, ['symbolic-ref', '-q', '--short', 'HEAD'])))
    const own = [...switched.map(({ name }) => name), ...now.map(name => name?.trim())]
    if (!names || names.some(name => own.includes(name))) return this.discard(null, { index: true })
  }

  /** `root`: refs/heads/ or refs/tags/. */
  deletes(root, fields) {
    const names = fields.some(one => hasSign(one.text)) ? null : fields.map(one => one.text)
    this.note('branches', { root, names })
    if (root === 'refs/heads/') return this.uncommits(names)
  }

  /** Files that git ignores go too. */
  ignored(paths) { this.cleans({ paths, folders: true, ignored: 'only', nested: false }) }

  /** A branch or tag moves to another commit. HEAD stands for the branch that is checked out. */
  rewind(name, rev = 'HEAD', root = 'refs/heads/') {
    this.note('rewind', { root, name, rev, switched: this.call.state.disk.switched })
    if (root === 'refs/heads/') return this.uncommits(name === 'HEAD' ? null : [name])
  }

  /** Runs `work` as if the shell stood in other folders. */
  async within(folders, work) {
    const { call } = this
    const back = call.state.folders
    call.state = { ...call.state, folders }
    await work()
    call.state = { ...call.state, folders: back }
  }

  /** The submodules that are checked out, on request with their own ones. */
  async submodules(deep) {
    const { disk, paths } = this.call
    const found = new Set()
    for (const folder of this.folders.filter(folder => !hasSign(folder))) {
      const tops = [await disk.repository(folder)]
      for (const top of tops) {
        const names = top ? await disk.links(top, ['.']) : []
        for (const path of names.map(name => paths.join(top, name))) {
          if (found.has(path) || !await disk.isRepository(path)) continue
          found.add(path)
          if (deep) tops.push(path)
        }
      }
    }
    return [...found]
  }

  /** The name of the branch that is checked out, unless the command may have switched to another one. */
  async current() {
    const { folders: [folder, ...more], call } = this
    if (more.length || hasSign(folder) || call.state.disk.switched.length) return UNKNOWN
    return (await call.disk.git(folder, ['symbolic-ref', '-q', '--short', 'HEAD']))?.trim() || UNKNOWN
  }

  /** `git fetch REMOTE +FROM:TO` moves a branch or tag of this repository, whatever it held. */
  async moves(remote, refs, isForced) {
    for (const { text } of refs) {
      const [, plus, from, to] = /^(\+?)([^:]*):([^]+)$/.exec(text) ?? []
      if (!to || !(plus || isForced)) continue
      const [, root = 'refs/heads/', name] = /^(refs\/(?:heads|tags)\/)?([^]+)$/.exec(to)
      if (name.startsWith('refs/')) continue
      // what another repository sends is not known yet
      if (name.includes('*')) for (const all of ['refs/heads/', 'refs/tags/']) await this.rewind(UNKNOWN, UNKNOWN, all)
      else await this.rewind(name, remote.text === '.' ? from : UNKNOWN, root)
    }
  }

  /** Prints files that git names, limited to these paths. `isFull`: the names count from the top of the repository. */
  async list(fields, { isTracked = false, isFull = false } = {}) {
    const { call, folders } = this
    if (!call.io.output) return
    const { added, stashed, bases, switched, rules } = call.state.disk
    const limits = inPaths(await call.names(fields), call.paths.folds)
    const from = await Promise.all(folders.map(folder => (hasSign(folder) ? null : isFull ? call.disk.repository(folder) : folder)))
    if (!limits || from.includes(null)) return call.say(UNKNOWN)
    const places = from.every((path, at) => path === folders[at]) ? limits : EVERYWHERE // the paths in the command count from there
    const isChanged = added || stashed || bases.length || switched.length || rules.length // git can track other files by then
    call.list({
      places: places.map(({ start, fits }) => ({
        start: field(start), reach: steps => (steps.length > 0 || start !== '.') && !steps.includes('.git') && fits(steps),
      })),
      tracked: isTracked && !isChanged ? from.flatMap(folder => places.map(({ start }) => call.paths.absolute(start, folder))) : [],
    })
  }

  switched(name, details = {}) {
    const { switched } = this.call.state.disk
    this.call.did({ switched: [...switched, ...this.folders.map(folder => ({ folder, name, ...details }))] })
  }
}

/** Splits arguments at `--`: what stands before it, and the paths after it. */
function halves(args) {
  const at = args.findIndex(({ text }) => text === '--')
  return at < 0 ? [args, null] : [args.slice(0, at), args.slice(at + 1)]
}

const aborts = (args, git) => {
  if (options(args).has('abort', 'skip')) return git.discard(null, { index: true })
}

/**
 * `git merge REV` and its kin. `letters`: short options that take a value. `usual`: the revision when none is
 * named. `end`: what leads from the named revision to the one that arrives. `stops`: does git stop at any staged change?
 * `stashes`: with --autostash git puts the changes away and takes them back. `merges`: also when it refuses to merge.
 */
const brings = (letters, { usual = [], end = '', stops = true, stashes = false, merges = false } = {}) => (args, git) => {
  const { has, values, rest } = options(args, { values: letters, long: MERGE_LONG })
  if (has('abort', 'skip', 'continue', 'quit')) return aborts(args, git)
  if (stashes) git.note('refused', { hidden: merges && !has('ff-only') })
  const named = [...(values.onto ? [values.onto] : []), ...rest].map(({ text }) => text)
  for (const rev of named.length ? named : usual) git.arrive(rev + end, { stops })
}

/** `origin main` -> 'origin/main': the branch that such arguments of a fetch name, or null. */
const remoteBranch = (remote, branch) => {
  const name = branch?.text.replace(/^\+|:[^]*$/g, '')
  return name ? (remote.text === '.' ? name : `${remote.text}/${name}`) : null
}

/** After these, a remote can be another place than now, and a setting another one. */
const configures = (args, git) => git.call.did({ fetched: true, remotes: true })

/** These write to a file when an option names one: `git diff --output=FILE`, `git archive -o FILE`. */
const writes = (letters = '') => (args, git) => {
  const { values } = options(args, { values: letters, long: ['output'] })
  const target = values.output ?? values.o
  if (target) return git.within(git.folders, () => git.call.overwrite(target))
}

const commands = {
  async rm(args, git) {
    const { has, rest } = options(args, { long: ['pathspec-from-file'] })
    if (has('n', 'dry-run')) return
    if (has('cached')) return git.unstages()
    git.restages()
    const isListed = has('pathspec-from-file')
    const paths = isListed || rest.some(one => isOpen(one.text)) ? null : await git.paths(rest)
    if (has('f', 'force')) await git.discard(isListed ? null : rest, { index: true, deletes: true })
    // git refuses to delete a changed file, except one that it was told not to look at
    else git.note('hidden', { paths, sparse: has('sparse') })
    git.rules(null, { removed: paths ?? [EVERYTHING] })
  },

  async clean(args, git) {
    const { flags, has, rest } = options(args, { values: 'e', long: ['exclude'] })
    if (has('n', 'dry-run') || (!has('f', 'force', 'i', 'interactive') && !await git.cleansFreely())) return
    const paths = await git.paths(rest)
    if (!paths) return
    git.cleans({
      paths,
      folders: has('d') || paths.length > 0,
      ignored: has('X') ? 'only' : has('x') ? 'too' : 'no',
      nested: flags.filter(flag => flag === 'f' || flag === 'force').length > 1,
    })
  },

  async reset(args, git) {
    const [before, after] = halves(args)
    const { has, rest } = options(before)
    const rev = rest[0]?.text ?? null
    // with paths the branch stays where it is
    if (!has('hard', 'merge', 'keep')) return git.unstages(after || rest.length > 1 ? 'HEAD' : rev ?? 'HEAD')
    if (rev) await git.rewind('HEAD', rev)
    if (rev && has('merge', 'keep')) git.arrive(rev)
    if (has('hard')) return git.discard(null, { index: true, rev })
    if (has('merge')) return git.discard(null, { index: true })
  },

  async checkout(args, git) {
    const [before, after] = halves(args)
    const { has, values, rest } = options(before, { values: 'bB', long: PATHS_LONG })
    const [first] = rest
    const rev = first?.text ?? null
    if (after?.length) return git.discard(after, { index: Boolean(first), rev })
    if (has('p', 'patch')) return git.discard(null, { index: Boolean(first) }) // a pipe can answer git's questions
    if (has('pathspec-from-file')) return git.discard(null, { index: Boolean(first), rev })
    const all = has('f', 'force')
    if (all) await git.discard(null, { index: true, rev })
    const fresh = values.b ?? values.B ?? values.orphan
    const isPath = /^\.{0,2}\/|^\.{1,2}$|\/$/.test(rev) // no branch has such a name
    const isAlone = rest.length === 1 && !isPath
    if (rev && !all && (fresh || isAlone)) git.arrive(rev)
    if (values.B) await git.rewind(values.B.text, rev ?? undefined)
    if (fresh) return git.switched(fresh.text, { made: true, from: rev })
    if (!first) return
    if (isAlone) git.switched(rev)
    if (all || rev === '-') return
    // `git checkout NAME` restores a file of that name, when there is no such branch
    if (rest.some(one => isOpen(one.text))) return git.discard(null)
    return git.discard(rest, { index: rest.length > 1, rev: rest.length > 1 ? rev : null })
  },

  restore(args, git) {
    const { has, values, rest } = options(args, { values: 'sU', long: PATHS_LONG })
    const staged = has('S', 'staged')
    if (staged && !has('W', 'worktree')) return git.unstages()
    const isWhole = has('pathspec-from-file') || (has('p', 'patch') && !rest.length)
    return git.discard(isWhole ? null : rest, { index: staged, rev: (values.s ?? values.source)?.text ?? null })
  },

  async switch(args, git) {
    const { has, values, rest } = options(args, { values: 'cC', long: [...PATHS_LONG, 'create', 'force-create'] })
    const [first] = rest
    if (has('f', 'force', 'discard-changes')) await git.discard(null, { index: true, rev: first?.text ?? null })
    else if (first) git.arrive(first.text)
    const moved = values.C ?? values['force-create']
    const fresh = moved ?? values.c ?? values.create ?? values.orphan
    if (values.orphan) git.rules(null, { removed: [EVERYTHING] }) // it starts without any file
    if (moved) await git.rewind(moved.text, first?.text)
    if (fresh ?? first) git.switched((fresh ?? first).text, { made: Boolean(fresh), from: first?.text })
  },

  merge: brings('mFsX', { usual: [UPSTREAM], stops: false, stashes: true, merges: true }),
  rebase: brings('sXxC', { usual: [UPSTREAM], stashes: true }),
  'cherry-pick': brings('msX'),
  revert: brings('msX', { end: '^' }),
  am: aborts,

  worktree(args, git) {
    const action = args[0]?.text
    if (action === 'add') {
      const { values, rest: [, rev] } = options(args.slice(1), { values: 'bB', long: ['reason'] })
      return values.B && git.rewind(values.B.text, rev?.text)
    }
    if (action !== 'remove') return
    const { has, rest } = options(args.slice(1))
    for (const one of rest) {
      if (isOpen(one.text)) git.call.unknown(one)
      else git.note('worktree', { path: one.text, force: has('f', 'force') })
    }
  },

  async branch(args, git) {
    const { has, rest } = options(args, { values: 'u', long: ['set-upstream-to', 'contains', 'no-contains', 'merged', 'no-merged', 'points-at', 'sort', 'format'] })
    const forced = has('f', 'force')
    if (has('show-current')) return git.call.say(`${await git.current()}\n`)
    if (has('r', 'remotes')) return
    if (has('D') || (has('d', 'delete') && forced)) return git.deletes('refs/heads/', rest)
    // -M and -C put a branch in the place of another one
    if (has('M', 'C') || (has('m', 'move', 'c', 'copy') && forced)) {
      if (rest.length) return git.rewind(rest.at(-1).text, rest.length > 1 ? rest[0].text : undefined)
    } else if (forced && rest.length && !has('d', 'delete')) return git.rewind(rest[0].text, rest[1]?.text)
  },

  tag(args, git) {
    const { has, rest } = options(args, { values: 'mFu', long: ['message', 'file', 'local-user', 'cleanup'] })
    if (has('d', 'delete')) git.deletes('refs/tags/', rest)
    else if (has('f', 'force') && rest.length) git.rewind(rest[0].text, rest[1]?.text, 'refs/tags/')
  },

  async 'update-ref'(args, git) {
    const { has, rest: [one, to] } = options(args, { values: 'm' })
    if (has('stdin')) for (const all of ['refs/heads/', 'refs/tags/']) await git.deletes(all, [field(UNKNOWN)])
    if (has('stdin') || one?.text === 'refs/stash') return git.note('stashes', { which: 'all' })
    const [, root, name] = /^(refs\/(?:heads|tags)\/)([^]+)/.exec(one?.text) ?? []
    if (root && has('d')) return git.deletes(root, [field(name)])
    if (root && to) return git.rewind(name, to.text, root)
  },

  commit(args, git) {
    const { has, rest } = options(args, {
      values: 'mFcCt',
      long: ['message', 'file', 'author', 'date', 'template', 'reuse-message', 'reedit-message', 'fixup', 'squash', 'cleanup', 'trailer', 'pathspec-from-file'],
    })
    if (has('dry-run')) return
    if (has('a', 'all', 'i', 'include', 'o', 'only', 'pathspec-from-file') || rest.length) git.restages()
    git.call.did({ committed: true })
  },

  /** Writes the files of the staging area, on request into a folder that is named from the top of the repository. */
  async 'checkout-index'(args, git) {
    const { has, values, rest } = options(args, { long: ['prefix', 'stage'] })
    if (!has('f', 'force')) return
    const prefix = values.prefix?.text ?? ''
    if (/^(\.\/)*$/.test(prefix)) return git.discard(has('a', 'all', 'stdin') ? null : rest)
    if (!prefix.endsWith('/')) return
    const { call } = git
    for (const folder of git.folders.filter(folder => !hasSign(folder))) {
      const top = await call.disk.repository(folder)
      if (top) call.overwrite(field(call.paths.absolute(prefix, top)), { deep: true })
    }
  },

  /** Fills the staging area from a commit, and with -u the files too. */
  'read-tree'(args, git) {
    const { has, rest } = options(args, { long: ['prefix', 'index-output', 'exclude-per-directory'] })
    const rev = rest.at(-1)?.text ?? null
    if (has('n', 'dry-run')) return
    if (has('u') && has('reset')) return git.discard(null, { index: true, rev })
    if (has('u') && rev) git.arrive(rev)
    else git.unstages()
  },

  /** `git diff | git apply -R` takes back every change. Without -R, git can take the patch back. */
  apply(args, git) {
    const { has } = options(args, { values: 'pC', long: ['exclude', 'include', 'directory', 'whitespace', 'build-fake-ancestor'] })
    if (!has('R', 'reverse') || has('check', 'stat', 'numstat', 'summary')) return
    return has('cached') ? git.unstages() : git.discard(null, { index: has('index') })
  },

  async submodule(args, git) {
    const { call } = git
    const { rest: [action, ...others] } = options(args, { strict: true })
    if (action?.text === 'foreach') {
      const { has, rest: words } = options(others, { strict: true })
      const folders = await git.submodules(has('recursive'))
      if (!words.length || !folders.length) return
      // one word is a script for the shell, several are a program with its arguments
      return git.within(folders, () => (words.length > 1 ? call.apart(words) : call.text(words[0].text, { args: [] })))
    }
    const { has, rest } = options(others, { long: ['reference', 'depth', 'jobs', 'filter'], values: 'j' })
    if (!has('f', 'force')) return
    if (action?.text === 'update') return new Git(call, await git.submodules(has('recursive'))).discard(null, { index: true })
    if (action?.text === 'deinit') {
      const going = has('all') ? (await git.submodules(false)).map(field) : rest
      return git.within(git.folders, () => { for (const one of going) call.remove(one, { deep: true }) })
    }
  },

  async stash(args, git) {
    const { call } = git
    const { stashed, shifted } = call.state.disk
    const sub = args[0]?.text ?? ''
    const { rest: names } = options(args.slice(1))
    const name = names[sub === 'branch' ? 1 : 0]?.text ?? '0'
    const number = /^(?:(?:refs\/)?stash@\{)?(\d+)\}?$/.exec(name)?.[1]
    if (sub === 'drop' || sub === 'clear') {
      let which = sub === 'clear' || !number ? 'all' : Number(number)
      if (stashed && (which === 'all' || which === 0)) {
        // stashed and dropped in one command: the changes themselves are gone
        await git.discard(null, { index: true, newer: stashed.untracked })
        if (stashed.ignored) git.ignored([EVERYTHING])
        call.did({ stashed: null })
      }
      if (stashed?.maybe || shifted) which = 'all' // the numbers have changed
      git.note('stashes', { which })
      // `git stash` makes a new stash only when something has changed, so the number can also mean the one before
      if (stashed && which > 0) git.note('stashes', { which: which - 1 })
      call.did({ shifted: true })
    } else if (sub === '' || sub[0] === '-' || sub === 'push' || sub === 'save') {
      const { has, rest } = options(/^[^-]/.test(sub) ? args.slice(1) : args, { values: 'm', long: ['message', 'pathspec-from-file'] })
      const ignored = has('a', 'all')
      const stored = { untracked: ignored || has('u', 'include-untracked'), ignored }
      call.did({ stashed: stored })
      // a stash of some files leaves alone what it cannot store
      const isWhole = !has('S', 'staged', 'p', 'patch', 'pathspec-from-file') && (sub === 'save' || !rest.length)
      if (isWhole) git.note('discard', { paths: null, index: true, rev: null, newer: false, stored })
      git.rules('HEAD', { untracked: stored.untracked })
    } else if (sub === 'pop' || sub === 'apply' || sub === 'branch') {
      // what an earlier part of the command put away are files that git tracks, so only the older stashes matter
      const at = Number(number)
      const own = number ? [at, ...(stashed && at ? [at - 1] : []), ...(shifted ? [at + 1] : [])].map(one => `stash@{${one}}`) : [name]
      for (const rev of own) {
        if (sub === 'branch') git.arrive(`${rev}^`) // like `git checkout -b`
        git.arrive(rev, { stops: true })
      }
      if (sub === 'apply') return
      const failed = call.state // then the stash stays
      if (sub === 'branch' && names.length) git.switched(names[0].text, { made: true, from: `${own[0]}^` })
      for (const rev of own) git.note('popped', { which: number ? Number(/\d+/.exec(rev)[0]) : 'all' })
      call.did({ stashed: null, shifted: true })
      return { yes: call.state, no: failed }
    }
  },

  async push(args, git) {
    const { flags, has, rest } = options(args, { values: 'o', long: ['push-option', 'repo', 'receive-pack', 'exec'] })
    if (has('n', 'dry-run')) return
    const forced = has('f', 'mirror') || flags.some(flag => flag.startsWith('force') && flag !== 'force-if-includes')
    const deletes = has('d', 'delete')
    const [target, ...refs] = rest
    if (target?.text.includes(FRESH)) return // a repository that this command made
    const remote = target && /^[\w.-]+$/.test(target.text) ? target.text : 'origin'
    const [place] = /^(\.{0,2}\/|[A-Za-z]:)/.test(target?.text ?? '') ? git.call.places(target) : [] // a repository on this disk
    const branches = []
    if (has('mirror') || (forced && has('all', 'branches'))) branches.push(UNKNOWN)
    else if (forced && !refs.length && !has('tags')) branches.push('HEAD')
    for (const { text } of refs) {
      const [, plus, from, to] = /^(\+?)([^:]*)(?::([^]*))?$/.exec(text) ?? [null, '+', UNKNOWN]
      if (!(forced || plus || deletes || from === '')) continue
      const name = (to || from).replace(/^refs\/heads\//, '')
      if (!/^refs\/tags\//.test(name)) branches.push(!name || name.includes('*') ? UNKNOWN : name)
      if (target.text !== '.') continue
      if (from && !deletes) await git.moves(target, [field(`+${from}:${to || from}`)], true) // it pushes into itself
      else await git.deletes('refs/heads/', [field(name)])
    }
    const { switched, remotes } = git.call.state.disk
    for (const branch of branches) {
      git.note('push', { remote, place: place?.path ?? null, branch: branch === '@' ? 'HEAD' : branch, switched, remotes })
    }
  },

  reflog(args, git) {
    const { has, values } = options(args.slice(1), { long: ['expire', 'expire-unreachable'] })
    if (has('n', 'dry-run')) return
    const now = [values.expire, values['expire-unreachable']].some(value => /^(now|all|0)/.test(value?.text))
    if (args[0]?.text === 'delete' || (args[0]?.text === 'expire' && (now || has('all')))) {
      git.note('safety', { stashes: true }) // git keeps the stashes in a reflog
    }
  },

  gc(args, git) {
    if (/^(now|all|0)/.test(options(args).values.prune?.text)) git.note('safety')
  },

  prune(args, git) {
    if (!options(args).has('n', 'dry-run')) git.note('safety')
  },

  async 'ls-files'(args, git) {
    const { has, rest } = options(args, { values: 'xX', long: ['exclude', 'exclude-from', 'exclude-per-directory', 'with-tree', 'format', 'abbrev'] })
    if (has('s', 'stage', 'u', 'unmerged', 't', 'v', 'f', 'eol', 'format', 'debug', 'resolve-undo', 'directory')) return git.call.say(UNKNOWN)
    const isTracked = !has('o', 'others', 'i', 'ignored', 'k', 'killed', 'with-tree', 'recurse-submodules')
    return git.list(rest, { isTracked, isFull: has('full-name') })
  },

  /** `git grep -l TEXT PATHS`. */
  async grep(args, git) {
    const [before, after] = halves(args)
    const { has, rest } = options(before, { values: 'efmABCO', long: ['max-depth', 'max-count', 'context', 'after-context', 'before-context', 'threads'] })
    if (!has('l', 'L', 'name-only', 'files-with-matches', 'files-without-match') || has('c', 'count')) return git.call.say(UNKNOWN)
    const paths = [...(has('e', 'f') ? rest : rest.slice(1)), ...after ?? []]
    return git.list(paths, { isTracked: !has('untracked', 'no-index', 'recurse-submodules'), isFull: has('full-name') })
  },

  /** With --name-only it prints files, from the top of the repository. */
  async diff(args, git) {
    await writes()(args, git)
    const [before, after] = halves(args)
    const { has, rest } = options(before, { values: 'USGOl', long: ['output', 'unified', 'diff-filter', 'stat', 'inter-hunk-context'] })
    if (!has('name-only')) return git.call.say(UNKNOWN)
    if (has('relative')) return git.list([])
    return git.list(after ?? [], { isFull: true, isTracked: !rest.length && !has('cached', 'staged', 'merge-base', 'no-index') })
  },
  log: writes(),
  show: writes(),
  archive: writes('o'),
  bundle(args, git) {
    const [action, target] = options(args).rest
    if (action?.text === 'create' && target) return git.within(git.folders, () => git.call.overwrite(target))
  },

  /** Not a part of git, but common. It writes the whole history anew and deletes the old one. */
  'filter-repo'(args, git) {
    const { has } = options(args)
    if (has('f', 'force') && !has('dry-run')) git.note('safety', { stashes: true })
  },

  async add(args, git) {
    const { call, folders } = git
    const { has, rest } = options(args, { long: ['pathspec-from-file'] })
    if (has('n', 'dry-run')) return
    git.restages()
    const { forced } = call.state.disk
    const paths = has('f', 'force') && (rest.some(one => isOpen(one.text)) ? [] : await call.names(rest))
    call.did({ added: true, forced: paths ? [...forced, { folders, paths }] : forced })
  },
  /** After this, `origin/main` can be another commit than now. */
  async fetch(args, git) {
    const { has, rest: [remote, ...refs] } = options(args, { values: 'jo', long: FETCH_LONG })
    await git.moves(remote, refs, has('f', 'force'))
    git.call.did({ fetched: remoteBranch(remote, refs[0]) ?? true })
  },
  async pull(args, git) {
    const { has, values, rest: [remote, ...refs] } = options(args, { values: 'sXjo', long: [...MERGE_LONG, ...FETCH_LONG] })
    const [branch] = refs
    await git.moves(remote, refs, has('f', 'force'))
    const rebases = has('r', 'rebase') && values.rebase?.text !== 'false'
    git.note('refused', { hidden: !rebases && !has('ff-only') })
    git.arrive(remoteBranch(remote, branch) ?? UPSTREAM) // as far as it is known now
    git.call.did({ fetched: true })
  },
  remote: configures,
  config: configures,

  async mv(args, git) {
    const { call, folders } = git
    git.restages()
    const back = call.state.folders
    call.name = 'mv'
    call.state = { ...call.state, folders }
    await transfer(options(args).has('f', 'force') ? args : [field('-n'), ...args], call)
    call.state = { ...call.state, folders: back }
  },

  async 'rev-parse'(args, git) {
    const { call, folders } = git
    const { has, rest } = options(args)
    const top = folders.length === 1 && !hasSign(folders[0]) ? await call.disk.repository(folders[0]) : null
    const inGit = has('git-dir', 'absolute-git-dir', 'git-common-dir')
    if (top && has('show-toplevel')) call.say(`${top}\n`)
    else if (top && inGit && await call.isFolder(`${top}/.git`)) call.say(`${top}/.git\n`)
    else if (has('abbrev-ref') && rest.length === 1 && /^(HEAD|@)$/.test(rest[0].text)) call.say(`${await git.current()}\n`)
    else call.say(rest.length && !has('abbrev-ref', 'symbolic-full-name') ? PLAIN : UNKNOWN)
  },
}
