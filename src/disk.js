// Questions about the disk. Each one is asked once, and git answers the large ones:
// one git process lists a whole folder faster than a mod can look at fifty files.
import { Paths } from './paths.js'
import { toRegex } from './patterns.js'
import { listNames, readNames } from './refs.js'

/** Folders that a tool builds again, wherever they stand. */
export const REBUILT = ['node_modules', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.nox',
  '.next', '.nuxt', '.turbo', '.parcel-cache', '.gradle', '.nyc_output']

const LITERAL = ['--literal-pathspecs'] // a path is no pattern

/**
 * Settings of a repository name programs that git starts, and AGF looks before anybody has allowed a command. A
 * folder that only looks like a repository could bring such settings along, so git may not use one without a .git.
 */
export const CAREFUL = ['core.fsmonitor=false', 'core.hooksPath=/dev/null', 'log.showSignature=false', 'safe.bareRepository=explicit']
  .flatMap(setting => ['-c', setting])

/** A program printed more than AGF can read. A list that is cut off could hide a loss. */
export class TooMuch extends Error {}

/** Git works here, but it does not answer a question that AGF needs. */
export class Unsure extends Error {}

/** For questions about a folder that can also do without git: null instead of an answer that git does not give. */
export const orNull = async answer => {
  try {
    return await answer
  } catch (error) {
    if (error instanceof Unsure) return null
    throw error
  }
}

/** For lists that AGF can do without: nothing instead of one that is too long to read. */
const orNothing = async list => {
  try {
    return await list
  } catch (error) {
    if (error instanceof TooMuch) return []
    throw error
  }
}

/** What `git status` prints, and the changed files that it does not look at. */
const entriesOf = (out, hidden) => [
  ...out.split('\0').filter(Boolean).map(line => ({ index: line[0], disk: line[1], path: line.slice(3) })),
  ...hidden.map(path => ({ index: ' ', disk: 'H', path })),
]

export class Disk {
  #answers = new Map()

  /** `near`: the folder of the project. */
  constructor(host, near = null) {
    this.host = host
    this.near = near
    this.paths = new Paths(host)
  }

  #once(key, ask) {
    if (!this.#answers.has(key)) this.#answers.set(key, ask())
    return this.#answers.get(key)
  }

  stat(path) { return this.#once(`stat ${path}`, () => (this.isFar(path) ? null : this.host.stat(path))) }
  real(path) { return this.#once(`real ${path}`, () => (this.isFar(path) ? null : this.host.real(path))) }
  list(path) { return this.#once(`list ${path}`, () => (this.isFar(path) ? [] : this.host.list(path))) }

  /**
   * Is this on another computer? Windows signs in there as soon as somebody looks, so AGF does not look before a
   * person has allowed the command. The computer on which the project is does not count.
   */
  isFar(path) {
    const share = this.paths.share(path)
    if (!share) return false
    const { home, temp, dataDir } = this.host
    return ![this.near, home, dataDir, ...temp].some(own => own && this.paths.share(own) === share)
  }

  async isFolder(path) {
    const found = await this.stat(path)
    if (found?.kind !== 'link') return found?.kind === 'folder'
    const real = await this.real(path)
    return real !== null && (await this.stat(real))?.kind === 'folder'
  }

  /** A folder as given, and its true path when a link makes that another one: then `..` can mean two places. */
  async spellings(folder) {
    const real = await this.real(folder)
    return real === null || this.paths.same(real, folder) ? [folder] : [folder, real]
  }

  /**
   * What stands at a path, under its true name: { path, kind, size, time }, or null.
   * A link stays a link unless `follow` is set.
   */
  async locate(path, { follow = false } = {}) {
    const found = await this.stat(path)
    if (!found) return null
    if (found.kind === 'link' && !follow) return { path, ...found }
    const real = await this.real(path)
    if (real === null) return null
    return { path: real, ...(found.kind === 'link' ? await this.stat(real) : found) }
  }

  /**
   * The paths that a place stands for. A place is a folder and one pattern per level below it:
   * { path, levels, dots }. Without levels it is the path itself.
   */
  async matches({ path, levels, dots = false }) {
    let found = [path]
    for (const [at, level] of levels.entries()) {
      const pattern = toRegex(level, { fold: this.paths.folds })
      const hidden = dots || /^(\\?\.)/.test(level)
      const last = at === levels.length - 1
      const lists = await Promise.all(found.map(async folder => {
        const entries = await this.list(folder)
        return entries
          .filter(({ name, kind }) => (last || kind !== 'file') && (hidden || name[0] !== '.') && pattern.test(name))
          .map(({ name }) => this.paths.join(folder, name))
      }))
      found = lists.flat()
    }
    return found
  }

  /** The top folder of the repository that holds `folder`, or null. */
  repository(folder) {
    return this.#once(`repository ${folder}`, async () => {
      const tops = [folder]
      while (!this.paths.isRoot(tops.at(-1))) tops.push(this.paths.parent(tops.at(-1)))
      const marks = await Promise.all(tops.map(top => this.isRepository(top)))
      return tops[marks.indexOf(true)] ?? null
    })
  }

  /** Does git take this folder for a repository? It passes over a .git folder that is not complete. */
  isRepository(top) {
    return this.#once(`is repository ${top}`, async () => {
      const git = this.paths.join(top, '.git')
      if (!await this.stat(git)) return false
      if (!await this.isFolder(git)) return true // a file that names the real one
      const parts = await Promise.all(['HEAD', 'objects', 'refs'].map(name => this.stat(`${git}/${name}`)))
      if (!parts.every(Boolean)) return false
      const head = await this.host.read(`${git}/HEAD`).catch(() => null)
      return head === null || /^(?:ref:\s*refs\/|[0-9a-f]{40})/i.test(head)
    })
  }

  /** Runs git in a folder and returns what it prints, or null when it refuses. */
  async git(folder, args, input = '') {
    const { code, out } = await this.#run(folder, args, input)
    return code === 0 ? out : null
  }

  /**
   * The same for a question whose answer AGF needs. Null means: no repository here. When git refuses in one, as it
   * does with a wrong word in its settings, the command of the user can still destroy files.
   */
  async sure(folder, args, input = '') {
    const { code, out, err = '' } = await this.#run(folder, args, input)
    if (code === 0) return out
    const where = ['rev-parse', '--git-dir']
    if (await this.git(folder, where) !== null) throw new Unsure(`git stops with "${err.trim().split('\n')[0]}"`)
    if (await this.git(folder, ['-c', 'safe.bareRepository=all', ...where]) === null) return null
    throw new Unsure(`${folder} is a git repository without a .git folder`)
  }

  #run(folder, args, input) {
    return this.#once(`git ${[folder, ...args, input].join('\0')}`, async () => {
      if (this.isFar(folder)) return { code: 128, out: '' }
      const argv = ['git', '-C', folder, ...CAREFUL, '-c', 'diff.relative=false', ...args]
      return this.host.run(argv, { env: { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' }, input })
    })
  }

  /** The branches, tags and other names below `root`: see refs.js. */
  async names(folder, root) { return readNames(await this.sure(folder, listNames(root))) }

  /** The branch of a remote that `git checkout NAME` takes when there is no such branch here, or null. */
  async onRemote(folder, name) {
    const out = await this.git(folder, ['for-each-ref', '--format=%(refname)', `refs/remotes/*/${name}`])
    return out?.split('\n')[0] || null
  }

  /**
   * What git calls changed, untracked or ignored: [{ index, disk, path }], or null outside a repository.
   * `index` and `disk` are git's two status letters. An ignored folder or a repository inside this one
   * is one entry whose path ends with a slash. A changed file that git does not look at has the letter H.
   */
  async status(folder, paths, { untracked = 'all', options = LITERAL } = {}) {
    const [out, hidden] = await Promise.all([
      this.sure(folder, [...options, 'status', '--porcelain=v1', '-z', '--ignored=matching',
        `--untracked-files=${untracked}`, '--no-renames', '--ignore-submodules=none', '--', ...paths]),
      this.hidden(folder, paths, options),
    ])
    return out === null ? null : entriesOf(out, hidden)
  }

  /** The same without the files that git does not track, which is much quicker, and without those of --skip-worktree. */
  async tracked(folder) {
    const [out, hidden] = await Promise.all([
      this.sure(folder, ['status', '--porcelain=v1', '-z', '--untracked-files=no', '--no-renames', '--ignore-submodules=none']),
      this.hidden(folder, ['.'], LITERAL, { sparse: false }),
    ])
    return entriesOf(out ?? '', hidden)
  }

  /** Does git track a file of this name, or one below it? */
  async tracks(top, name) { return (await this.#index(top, [name], LITERAL)).length > 0 }

  /** The files that a stash holds, or null when nobody can tell. */
  async stashed(folder, which) {
    if (which === 'all') return null
    const [own, untracked] = await Promise.all([
      this.git(folder, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', `stash@{${which}}^1`, `stash@{${which}}`]),
      this.git(folder, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', `stash@{${which}}^3`]),
    ])
    return own && `${own}${untracked ?? ''}`.split('\0').filter(Boolean)
  }

  /** Repositories that this one records as one entry each: submodules, and folders added with their own .git. */
  async links(folder, paths, options = LITERAL) {
    return (await this.#index(folder, paths, options)).filter(({ mode }) => mode === '160000').map(({ path }) => path)
  }

  /** The same, but none of them in a repository too large to list. */
  submodules(folder, paths, options) { return orNothing(this.links(folder, paths, options)) }

  /** A setting that is on or off, or null when nobody has set it. */
  async setting(folder, name) {
    const out = await this.git(folder, ['config', '--type=bool', '--get', name])
    return out === null ? null : out.trim() === 'true'
  }

  /**
   * Changed files that git was told not to look at, with --assume-unchanged or --skip-worktree. It calls them
   * unchanged, whatever stands there. In a repository too large to list, AGF does not know them.
   * `sparse`: also those with --skip-worktree.
   */
  async hidden(folder, paths, options = LITERAL, { sparse = true } = {}) {
    const all = await orNothing(this.#index(folder, paths, options))
    const marked = all.filter(({ flag }) => (sparse ? /[a-zS]/ : /[a-rt-z]/).test(flag))
    if (!marked.length) return []
    const top = await this.repository(folder)
    // a sparse checkout marks every file that it leaves out
    const stands = await Promise.all(marked.map(({ path }) => this.#stands(this.paths.join(top, path), top)))
    return orNothing(this.changed(top, marked.filter((_, at) => stands[at])))
  }

  /** Of `files`, [{ path, id }], the paths where another content stands. All of them when git cannot read one. */
  async changed(top, files) {
    const ids = await this.#contents(top, files.map(({ path }) => path))
    return files.filter(({ id }, at) => !ids[at]?.startsWith(id)).map(({ path }) => path)
  }

  /** The files that a commit has and the staging area has not: [{ path, id }], or null when git does not know it. */
  async lacking(folder, paths, rev) {
    const found = await this.#compare(folder, ['diff-index', '--cached', '--diff-filter=D'], [rev], paths)
    return found && found.map(one => ({ ...one, letter: 'A' })) // with that commit they come
  }

  /** The new files in the staging area, or null before the first commit. */
  added(top) { return this.#compare(top, ['diff-index', '--cached', '--diff-filter=A'], ['HEAD'], ['.']) }

  /** What comes (A) and goes (D) between the current commit and another one: [{ letter, path, id }], or null. */
  between(top, rev) { return this.#compare(top, ['diff-tree', '-r', '--diff-filter=AD'], ['HEAD', rev], ['.']) }

  async #compare(folder, command, revs, paths) {
    const args = [...command, '-z', '--no-renames', '--abbrev=16', '--end-of-options', ...revs, '--', ...paths]
    const parts = (await this.git(folder, args))?.split('\0')
    if (!parts) return null
    const found = []
    for (let at = 0; at + 1 < parts.length; at += 2) {
      const [mode, other, old, id, letter] = parts[at].split(' ')
      const isSubmodule = mode === ':160000' || other === '160000' // git writes nothing there
      if (!isSubmodule) found.push({ letter, path: parts[at + 1], id: letter === 'D' ? old : id })
    }
    return found
  }

  /** The files that git tracks and whose content a commit does not have. Before the first commit, all of them. */
  async differing(folder, paths, rev, options = LITERAL) {
    const rest = ['--', ...paths]
    const diff = ['diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', '--ignore-submodules=all', '--diff-filter=d']
    const out = await this.git(folder, [...options, ...diff, rev, ...rest])
      ?? await this.sure(folder, [...options, 'ls-files', '-z', '--full-name', ...rest])
    return (out ?? '').split('\0').filter(Boolean)
  }

  /** Is there something at this path? Asks for its folders first, because whole folders can be missing. */
  async #stands(path, top) {
    const folder = this.paths.parent(path)
    if (folder !== top && !await this.#once(`stands ${folder}`, () => this.#stands(folder, top))) return false
    return await this.stat(path) !== null
  }

  /** The ids that git would give to these files, or an empty list when it cannot read one of them. */
  async #contents(top, names) {
    if (!names.length || names.some(name => name.includes('\n'))) return []
    return (await this.git(top, ['hash-object', '--stdin-paths'], names.join('\n')) ?? '').split('\n')
  }

  /** What git tracks: [{ flag, mode, id, path }]. The paths begin at the top of the repository. */
  #index(folder, paths, options) {
    const args = [...options, 'ls-files', '-s', '-v', '-z', '--full-name', '--', ...paths]
    return this.#once(`index ${folder} ${args.join('\0')}`, async () => {
      const lines = (await this.sure(folder, args) ?? '').split('\0').filter(Boolean)
      return lines.map(line => {
        const [flag, mode, id] = line.split(' ', 3)
        return { flag, mode, id, path: line.slice(line.indexOf('\t') + 1) }
      })
    })
  }

  /** Every file below a folder, git or not: { files, repositories }. Folders that a tool rebuilds are left out. */
  walk(folder) {
    return this.#once(`walk ${folder}`, async () => {
      const store = await this.#emptyStore()
      const out = await this.git(folder, [`--git-dir=${store}`, `--work-tree=${folder}`,
        'ls-files', '-z', '--others', ...REBUILT.flatMap(name => ['-x', name])])
      if (out === null) throw new Error(`git could not list ${folder}`)
      const found = out.split('\0').filter(Boolean).map(name => this.paths.join(folder, name))
      return {
        files: found.filter(path => !path.endsWith('/')),
        repositories: found.filter(path => path.endsWith('/')).map(path => path.slice(0, -1)),
      }
    })
  }

  #emptyStore() { return this.#once('empty store', () => emptyStore(this.host)) }
}

/**
 * A repository without content. Seen from it, every file is untracked, so git lists them all.
 * Two sessions can make it at the same moment, so none of its files is ever there half written.
 */
export async function emptyStore(host) {
  const store = `${host.dataDir}/empty`
  if (!await host.stat(`${store}/HEAD`)) await makeStore({ write: (file, text) => writeWhole(host, file, text) }, store)
  return store
}

/** Gives the file its name only when it is complete. */
async function writeWhole(host, file, text) {
  if (await host.stat(file)) return
  const draft = `${file}.${Math.random().toString(36).slice(2, 10)}`
  await host.write(draft, text)
  try {
    await host.rename(draft, file)
  } catch (error) {
    // Windows replaces no file that a program reads right now, and then somebody else has made it
    if (!await host.stat(file)) throw error
  }
}

/** The few files that make a folder a git repository. */
export async function makeStore(host, folder, config = '') {
  await Promise.all([
    host.write(`${folder}/config`, `[core]\n\trepositoryformatversion = 0\n\tbare = false\n${config}`),
    host.write(`${folder}/objects/.keep`, ''),
    host.write(`${folder}/refs/.keep`, ''),
  ])
  await host.write(`${folder}/HEAD`, 'ref: refs/heads/none\n')
}
