// Finds out what the effects of a command cost: file contents and commits that nothing else holds.
//
// losses(effects, project, disk, { command, ignores, seen }) returns
//   asks      [{ rule, what }]      what a copy cannot make undoable
//   unknown   [{ program, what }]   targets that nobody can tell
//   files     [{ path, size, time }]  files whose content would be gone
//   also      [{ path, time }]      empty files and links that go with them; no loss, but worth bringing back
//   trees     [{ path, gone }]      worktrees and repositories to fill again from git, without the files that were gone before
//   refs      [{ repo, ref, id }]   branches, tags and stashes; `moved` when a branch only loses its last commits
//   bytes     the size of all files
//   project   the true path of the project
//
// `ignores`: the text of the command may change which files git ignores.
// `seen` tells what earlier commands did, and gets what this one does: see nothingSeen.
import { REBUILT, TooMuch, Unsure, orNull } from './disk.js'
import { UNKNOWN, hasSign, isOpen, quote, toRegex } from './patterns.js'
import { askNameless, groups } from './refs.js'

/** Folders that a tool builds again. These names are too common to trust, so git must ignore them. */
const BUILT = ['build', 'dist', 'out', 'target', 'coverage', 'venv', '.venv', '.cache']
const JUNK = /\.pyc$|^\.DS_Store$|^Thumbs\.db$/
const MAIN = /^(main|master|develop|trunk|production|release\/.*)$/
const EVERYTHING = /^[*?]*\*[*?]*$/
const MANY = 2000 // more files than this beyond the limit are not even measured
const LONGEST = 7000 // characters of paths on one git command line
const FEW = 100 // names that AGF looks up on the disk one by one
const LISTED = 1000 // files of a list, of which the command needs only some
/** When git stops at nearly everything by itself, a question about a list that is too long would only be a nuisance. */
const QUIET = ['arrive', 'refused']
/** Steps that throw away changes of files that they do not name. */
const SWEEPING = ['discard', 'clean', 'refused', 'arrive']
/** After these answers a copy would not help, or could go as well, or there is no room for one. */
const HOPELESS = ['project', 'copies', 'too-big']

/** Where a revision counts from the commit that is checked out: HEAD~2, @, @{upstream}. */
const HERE = /^(?:HEAD|@)(?=$|[~^])|^(?=@\{u)/

const wholeFolder = path => ({ path, kind: 'folder', whole: true, covers: () => true })
/** 'a/b/c' -> ['a', 'a/b'] */
const above = name => name.split('/').slice(0, -1).map((_, at, all) => all.slice(0, at + 1).join('/'))

/** The name of a commit for git, or null when nobody can tell. Of a range, the end counts. */
function revision(text) {
  const name = text === '-' ? '@{-1}' : text.split(/\.{2,3}/).at(-1)
  return isOpen(name) || !name || name.startsWith('-') ? null : name // git would take the last one for an option
}

/**
 * What a session has to know about the commands before this one, and what it learns from this one:
 *   moved   places to which earlier commands moved something of the user
 *   made    what this command makes where nothing stands now
 *   away    [{ from, to, isTemporary }]   what it moves; in a temp folder that is no loss of the user
 */
export const nothingSeen = () => ({ made: [], away: [], moved: [] })

export async function losses(effects, project, disk, { command = '', ignores = false, seen = nothingSeen() } = {}) {
  const staging = effects.filter(({ kind }) => kind === 'staging')
  const finder = new Finder(disk, { staging, command, ignores, seen })
  await finder.prepare(project)
  await Promise.all(effects.map((effect, at) => (
    effect.kind !== 'staging' && finder.attempt(effect.kind, effect.kind === 'popped' ? { ...effect, later: effects.slice(at + 1) } : effect))))
  await Promise.all([finder.attempt('search', finder.claims), finder.attempt('orphans', finder.going)])
  return finder.result()
}

/**
 * A claim is a file, or a folder with everything below it, that the command takes away:
 * { path, kind, covers, whole }. `covers(file)` tells whether a file below is meant, and `whole`
 * that nothing is left out.
 */
class Finder {
  asks = []
  lost = []
  refs = []
  trees = []
  claims = []
  going = [] // branches and tags that are deleted or moved: { repo, folder, ref, id, moved, to }
  lists = [] // the lists of files on which the command works: { program, what, files, isGit }
  #files = new Map() // key -> path
  #also = [] // no loss by themselves, but the rest is of little use without them

  constructor(disk, details) {
    Object.assign(this, details)
    this.disk = disk
    this.paths = disk.paths
  }

  async prepare(project) {
    const { home, temp, dataDir } = this.disk.host
    const [at, own, ...temps] = await Promise.all([project, home, ...temp].map(path => this.real(path)))
    const copies = await this.future(`${dataDir}/copies`)
    Object.assign(this, { project: at, home: own, copies, temps, top: await this.disk.repository(at) })
  }

  /** Does one step. When a list is too long to read, or on another computer, a person decides. */
  async attempt(step, about) {
    const far = [about.folder, about.path].find(path => path && this.disk.isFar(path))
    if (far && step !== 'create') {
      this.asks.push({ rule: 'network', what: far })
      return
    }
    try {
      await this[step](about)
    } catch (error) {
      if (!(error instanceof TooMuch)) throw error
      if (!QUIET.includes(step)) this.tooBig(null)
    }
  }

  /** More files than AGF can list or keep. When a list names them, nobody can tell which of them the command needs. */
  tooBig(what) {
    const [list] = this.lists
    if (list) this.lost.push(list)
    else this.asks.push({ rule: 'too-big', what })
  }

  async real(path) {
    return (await this.disk.locate(path, { follow: true }))?.path ?? this.paths.tidy(path)
  }

  // --- files that are deleted or overwritten ---

  remove(effect) { return this.taken(effect, { isDeep: effect.deep && (!effect.reach || effect.all) }) }

  overwrite(effect) {
    return Promise.all([this.taken(effect, { follow: effect.follow }), !effect.isMove && this.create(effect)])
  }

  /** A file or folder that comes where nothing stands now. */
  async create({ path, levels = [] }) {
    if (levels.length || hasSign(path) || this.disk.isFar(path) || await this.disk.stat(path)) return
    this.seen.made.push(await this.future(path))
  }

  async away({ from, to }) {
    const [start, end] = [await this.real(from), await this.future(to)]
    this.seen.away.push({ from: start, to: end, isTemporary: this.isTemporary(start) })
  }

  /** The true path of something that may not stand there yet. */
  async future(path) {
    const missing = []
    for (let at = path; !this.paths.isRoot(at); at = this.paths.parent(at)) {
      const found = await this.disk.real(at)
      if (found !== null) return missing.reduceRight((folder, name) => this.paths.join(folder, name), found)
      missing.push(this.paths.name(at))
    }
    return path
  }

  /** `end` is the end of the path, as far as it is known: `/node_modules` for `$X/node_modules`. */
  async unknown({ program, what, above, end }) {
    const names = end.split('/').slice(1)
    if (names.some(name => REBUILT.includes(name)) && !names.includes('..')) return // a tool builds that again
    if (!above || !this.isTemporary(await this.real(above))) this.lost.push({ program, what })
  }

  /**
   * `isDeep`: whole folders go. `follow`: a link stands for the file that it names.
   * `loose`: only one of the files that the pattern matches is meant, and nobody can tell which. `list`: only some of them.
   */
  async taken({ moves, loose, program, follows, isNamed, isTracked, list, ...place }, { isDeep = false, follow = false } = {}) {
    const source = list ? { program, what: list, files: new Set(), isGit: false } : null
    if (source) this.lists.push(source)
    for (const { path, levels, dots, inside, what, isPart, ...own } of this.origins(place, moves)) {
      if (isOpen(path)) { this.lost.push({ program, what }); continue } // nobody can tell what was moved there
      if (isDeep && !isPart && levels.length === 1 && EVERYTHING.test(levels[0])) {
        const all = await this.real(path)
        if (this.guards(all)) { this.asks.push({ rule: this.guards(all), what: all }); continue }
      }
      const matches = await this.disk.matches({ path, levels, dots })
      if (loose && matches.length > FEW) {
        this.lost.push({ program, what: loose })
        return
      }
      const found = await Promise.all(matches.map(one => this.disk.locate(one, { follow: follow || follows })))
      if (isDeep && !isPart && !levels.length && !found.some(Boolean)) { // AGF makes its folder only when it needs one
        const place = await this.future(path)
        if (this.guards(place) === 'copies') this.asks.push({ rule: 'copies', what: place })
      }
      for (const one of found) {
        if (!one) continue
        if (one.kind === 'link') this.#files.set(this.paths.key(one.path), one.path)
        if (one.kind !== 'file' && !(one.kind === 'folder' && own.deep)) continue
        if (one.kind === 'folder' && isDeep && !isPart && this.guards(one.path)) this.asks.push({ rule: this.guards(one.path), what: one.path })
        else this.claims.push({
          path: one.path, kind: one.kind, whole: !own.reach && !own.like, isNamed: isNamed && one.kind === 'file',
          isTracked: isTracked && !moves.length, list: source, covers: this.covering(one.path, inside, own),
        })
      }
    }
  }

  /** `inside`: the names that lead from the place of the effect to `start`, for something that was moved there. */
  covering(start, inside, { reach, like }) {
    if (!reach && !like) return () => true
    return async file => {
      const steps = [...inside, ...this.paths.steps(file, start)]
      if (inside.some(hasSign)) return true
      if (reach && !reach(steps)) return false
      return !like || !steps.length || !await this.disk.isFolder(like)
        || await this.disk.stat(this.paths.join(like, steps.join('/'))) !== null
    }
  }

  /** The place itself, and the places from which the command moved something there. */
  origins(place, moves) {
    const found = new Map()
    const numbers = new Map([[undefined, 0]]) // for the key: a number for each `reach`
    const add = one => {
      if (!numbers.has(one.reach)) numbers.set(one.reach, numbers.size)
      const key = JSON.stringify([this.paths.key(one.path), one.levels, Boolean(one.deep), one.inside, numbers.get(one.reach)])
      if (!found.has(key)) found.set(key, one)
    }
    add({ ...place, inside: [] })
    for (const { from, to, by } of moves.toReversed()) {
      if (by && by === place.by) continue // that was another file at another place
      for (const one of [...found.values()]) {
        const origin = this.origin(one, from, to)
        if (origin) add(origin)
      }
    }
    return [...found.values()]
  }

  /** Files of a find or a list move into one folder. When two of them have the same name, one takes the place of the other. */
  async gather({ places }) {
    const found = new Map()
    await Promise.all(places.map(async ({ path, levels, dots, reach }) => {
      for (const at of await this.disk.matches({ path, levels, dots })) {
        const one = await this.disk.locate(at)
        const files = one?.kind === 'folder' && reach ? (await this.disk.walk(at)).files.filter(file => reach(this.paths.steps(file, at))) : [at]
        for (const file of one ? files : []) found.set(this.paths.key(file), file)
      }
    }))
    for (const [, twins] of groups([...found.values()], file => this.paths.key(this.paths.name(file)))) {
      if (twins.length > 1) this.claims.push(...twins.map(path => ({ path, kind: 'file', whole: true, covers: () => true })))
    }
  }

  /**
   * Something that the command moves into a repository, before git throws it away there. Git compares it with its own
   * files only then, so AGF counts everything of which `takes(name)` is true.
   */
  async arrivals(top, moves, takes) {
    await Promise.all(moves.map(async ({ to }, at) => {
      const place = await this.future(to)
      if (!this.paths.below(place, top)) return
      const steps = this.paths.steps(place, top)
      const cut = steps.findIndex(hasSign) // of a name that nobody knows, its folder counts
      if (!await takes((cut < 0 ? steps : steps.slice(0, cut)).join('/'))) return
      await this.taken({ path: to, levels: [], deep: true, program: 'git', moves: moves.slice(0, at + 1) })
    }))
  }

  /** Does a file belong to a place: a folder, a pattern for each level below it, and with `deep` everything below those? */
  isAt(file, { path, levels, deep }) {
    if (!this.paths.within(file, path)) return false
    const steps = this.paths.steps(file, path)
    return (deep ? steps.length >= levels.length : steps.length === levels.length)
      && levels.every((level, at) => toRegex(level, { fold: this.paths.folds }).test(steps[at]))
  }

  /** Where something at a place stood before the command moved `from` to `to`. Null when that is something else. */
  origin({ path, levels, inside, ...rest }, from, to) {
    const { paths } = this
    if (isOpen(path)) return null
    const [name, folder] = [paths.name(to), paths.parent(to)]
    const fits = (pattern, text) => toRegex(pattern, { fold: paths.folds }).test(text)
    const isAbove = paths.below(to, path)
    const isBelow = paths.within(path, to) || (hasSign(name) && paths.below(path, folder) && fits(quote(name), paths.steps(path, folder)[0]))
    if (!isAbove && !isBelow) return null
    const steps = isAbove ? paths.steps(to, path) : []
    if (steps.length > levels.length && !rest.deep) return null
    if (!steps.every((step, at) => !levels[at] || hasSign(step) || fits(levels[at], step))) return null
    if (typeof from !== 'string') return { ...from, deep: true, like: null, inside: [], isPart: true }
    if (!isAbove) return { path: paths.tidy([from, ...paths.steps(path, folder).slice(1)].join('/')), levels, inside, ...rest }
    return { path: from, levels: levels.slice(steps.length), inside: [...inside, ...steps.slice(levels.length)], ...rest }
  }

  /**
   * The rule for a folder that must not go without a question, or null: the project, the home folder, a folder around
   * them, the git history of the project, or a place where AGF keeps its copies.
   */
  guards(path) {
    const { paths, project, home, top, copies } = this
    if (paths.isRoot(path) || paths.within(project, path) || paths.within(home, path)) return 'project'
    if (top !== null && ['', '/objects', '/refs'].some(part => paths.same(path, `${paths.join(top, '.git')}${part}`))) return 'project'
    return paths.within(copies, path) || paths.within(path, copies) ? 'copies' : null
  }

  /** Nothing in a temp folder counts, except the project itself and what an earlier command moved there. */
  isTemporary(path) {
    const { paths, temps, project, top, seen } = this
    return temps.some(temp => paths.within(path, temp)) && !seen.moved.some(one => paths.within(path, one))
      && ![project, top].some(own => own && (paths.within(path, own) || paths.within(own, path)))
  }

  /**
   * Does a tool build this file again? `ignored`: a folder below which git ignores everything. `isNamed`: the command
   * names this very file, as in `cp new.csv out/results.csv`. Then it is hardly one that a tool builds.
   */
  isRebuilt(file, ignored = null, isNamed = false) {
    const { paths } = this
    const base = [this.top, this.project, this.home].filter(own => own && paths.below(file, own))
      .sort((a, b) => b.length - a.length)[0] ?? paths.root(file)
    const names = paths.steps(file, base)
    const name = names.pop()
    if (JUNK.test(name) || names.includes('node_modules') || (names.includes('.git') && name.endsWith('.lock'))) return true
    if (isNamed) return false
    return names.some(one => REBUILT.includes(one))
      || (ignored !== null && paths.steps(file, paths.parent(ignored)).slice(0, -1).some(one => BUILT.includes(one)))
  }

  async add(file, { path, whole, covers = () => true, isNamed = false, list = null } = {}, ignored = null) {
    if (this.isTemporary(file) || this.isRebuilt(file, ignored, isNamed) || !await covers(file)) return
    if (file.includes('\uFFFD') && !await this.disk.stat(file)) throw new Unsure(`the name of ${file} is not valid text`)
    if (list && !whole && this.paths.steps(file, path).slice(0, -1).includes('.git')) { list.isGit = true; return }
    const key = this.paths.key(file)
    list?.files.add(key)
    this.#files.set(key, file)
  }

  // --- which of them git has ---

  async search(claims) {
    const found = []
    await Promise.all(claims.map(async claim => {
      const { path, kind, whole } = claim
      const isFolder = kind === 'folder'
      if (this.isTemporary(path) || this.isRebuilt(isFolder ? `${path}/x` : path, null, claim.isNamed)) return
      if (path.split('/').includes('.git')) return this.inGitFolder(claim)
      const own = isFolder ? await this.disk.stat(`${path}/.git`) : null
      const isTop = own !== null && await this.disk.isRepository(path)
      if (isTop && (whole || await this.takesGit(claim, own))) {
        if (whole || !claim.list) return this.repositoryGoes(path, claim, own)
        claim.list.isGit = true
        return
      }
      if (own?.kind === 'folder') await this.below(`${path}/.git`, claim)
      const top = isTop ? path : await this.disk.repository(this.paths.parent(path))
      if (top) found.push({ top, claim })
      else await (isFolder ? this.below(path, claim) : this.add(path, claim))
    }))
    await Promise.all(groups(found, ({ top }) => top).map(([top, group]) => this.inRepository(top, group.map(({ claim }) => claim))))
  }

  /** Does a claim that leaves something out, as from a find, still take what makes the folder a repository? */
  async takesGit({ path, covers }, own) {
    const parts = own.kind === 'folder' ? ['/HEAD', '/objects/x'] : ['']
    return (await Promise.all(parts.map(part => covers(`${path}/.git${part}`)))).every(Boolean)
  }

  /** Everything below a folder that no repository tracks. */
  async below(folder, claim, ignored = null) {
    const { files, repositories } = await this.disk.walk(folder)
    await Promise.all([
      ...files.map(file => this.add(file, claim, ignored)),
      ...(claim.sparesRepositories ? [] : [this.search(repositories.map(path => ({ ...claim, path, kind: 'folder' })))]),
    ])
  }

  async inGitFolder(claim) {
    const { path, kind } = claim
    if (kind === 'file') return this.add(path, claim)
    if (path.endsWith('/.git') && !await this.isUnpushed(this.paths.parent(path))) return
    return this.below(path, claim)
  }

  async inRepository(top, claims) {
    const names = [...new Set(claims.map(({ path }) => this.paths.steps(path, top).join('/') || '.'))]
    const isLong = names.length > 100 || names.join(' ').length > LONGEST
    const asked = isLong ? ['.'] : names
    const [entries, links, unsaved] = await Promise.all([
      orNull(this.disk.status(top, asked)),
      claims.some(({ kind }) => kind === 'folder') ? orNull(this.disk.links(top, asked)) : [],
      orNull(this.unsaved(top, top, asked, { any: true })),
    ])
    if (!entries || !links || !unsaved) { // as if there were no repository
      return Promise.all(claims.map(claim => (claim.kind === 'file' ? this.add(claim.path, claim) : this.below(claim.path, claim))))
    }
    const changed = entries.filter(({ disk }) => disk !== ' ') // the index has the others
    await Promise.all([
      ...changed.map(entry => this.entry(top, entry, claims)),
      ...[...links, ...unsaved].map(path => this.entry(top, { index: ' ', disk: 'M', path }, claims)),
    ])
  }

  /**
   * Files that only the staging area holds, or a commit that the branch leaves, when the command empties the
   * staging area. `any`: also when it only puts other content there, as `git add` does.
   */
  async unsaved(top, folder, paths, { any = false, options } = {}) {
    const bases = await this.bases(top, any)
    if (!bases.length) return []
    return (await Promise.all([
      ...bases.map(rev => this.disk.differing(folder, paths, rev, options)),
      this.disk.hidden(folder, paths, options), // the comparison leaves these out
    ])).flat()
  }

  /** The commits that have the files for sure after everything that the command does to the staging area. */
  async bases(top, any = false) {
    const found = await Promise.all(this.staging.filter(({ emptied }) => any || emptied).map(async ({ folder, rev }) => {
      if ((await this.place(folder)).top !== top) return null
      const name = rev === 'HEAD' ? null : revision(rev)
      const id = name && await this.disk.git(top, ['rev-parse', '--verify', '-q', `${name}^{commit}`])
      return id ? id.trim() : 'HEAD' // `git reset NAME` can also name a file
    }))
    return [...new Set(found.filter(Boolean))]
  }

  /** One line of `git status`: a file, an ignored folder or a repository inside this one. */
  async entry(top, { index, path }, claims) {
    const isFolder = path.endsWith('/')
    const at = this.paths.join(top, isFolder ? path.slice(0, -1) : path)
    const isInner = isFolder || (/[^?!]/.test(index) && await this.disk.isFolder(at)) // a submodule
    await Promise.all(claims.map(async claim => {
      if (claim.isTracked && (isInner || /[?!]/.test(index))) return // git tracks every file of such a list
      const isInside = isInner && this.paths.within(claim.path, at)
      if (!isInside && !(this.paths.within(at, claim.path) && (claim.kind === 'folder' || !isInner))) return
      if (!isInner) return this.add(at, claim)
      const { path: start, kind } = isInside ? claim : { path: at, kind: 'folder' }
      const ignored = index === '!' ? at : null
      if (kind === 'file') return this.add(start, claim, ignored)
      if (this.isRebuilt(`${start}/x`, ignored)) return
      return await this.disk.isRepository(start) ? this.search([{ ...claim, path: start, kind }]) : this.below(start, claim, ignored)
    }))
  }

  /** A whole repository goes: its changed files, and its commits unless a remote has them. */
  async repositoryGoes(top, claim, own) {
    const git = `${top}/.git`
    const entries = await orNull(this.disk.status(top, ['.']))
    const before = this.#files.size
    if (entries) await Promise.all(entries.map(entry => this.entry(top, entry, [claim])))
    else await this.below(top, claim)
    if (own.kind !== 'folder') {
      if (this.#files.size > before) await this.add(git, claim)
    } else if (!entries || await this.isUnpushed(top)) {
      await this.below(git, claim)
      this.fill(top, entries)
    }
  }

  /** Once the copies are back, git can write the files again that nobody had changed. */
  fill(top, entries) {
    this.trees.push({ path: top, gone: (entries ?? []).filter(({ disk }) => disk === 'D').map(({ path }) => path) })
  }

  /** Does the repository hold commits or stashes that no remote has? */
  async isUnpushed(top) {
    return await this.disk.git(top, ['rev-list', '--all', '--not', '--remotes', '--max-count=1']) !== ''
  }

  // --- what git commands throw away ---

  /** The true path of a folder, and the top of its repository or null. */
  async place(folder) {
    const at = await this.real(folder)
    const top = await this.disk.repository(at)
    // a variable can tell git where a repository is, and then AGF would look at nothing
    if (!top && await this.disk.sure(at, ['rev-parse', '--git-dir']) !== null) throw new Unsure(`git works in ${at}, but there is no .git folder`)
    return { at, top }
  }

  /**
   * What a revision can mean when git gets there: revisions of now. The command may have switched to another branch
   * before, and then HEAD is another commit.
   */
  async meanings(folder, rev, switched) {
    const found = []
    for (const one of HERE.test(rev) ? switched.filter(one => one.folder === folder).reverse() : []) {
      const name = await this.known(folder, one.made ? one.from : one.name)
      if (name) found.push(rev.replace(HERE, () => name))
      if (name && !one.maybe) return found
    }
    return [...found, rev]
  }

  /** The name of what git checks out for `rev`, or null when that is no commit. */
  async known(folder, rev) {
    const name = rev ? revision(rev) : null
    if (!name) return null
    const isHere = await this.disk.git(folder, ['rev-parse', '--verify', '-q', `${name}^{commit}`]) !== null
    return isHere ? name : this.disk.onRemote(folder, name)
  }

  /**
   * `newer`: git may track files by then that it does not track now. `stored`: a stash takes the changes, and what
   * else it takes: { untracked, ignored }. `recurse`: submodules follow. `deletes`: they go as a whole.
   */
  async discard({ folder, paths, index: staged, rev, switched = [], newer, stored, recurse, deletes, moves = [] }) {
    const { at, top } = await this.place(folder)
    if (!top && newer) this.claims.push({ ...wholeFolder(at), sparesRepositories: true }) // git init, fetch, reset
    if (!top) return
    const asked = paths ? await this.withBlockers(paths, at, top) : [':/']
    const [entries, unsaved, bases, submodules] = await Promise.all([
      this.disk.status(at, asked, { options: [] }),
      ...(stored ? [[], [], []] : [this.unsaved(top, at, asked, { options: [] }), this.bases(top), this.disk.submodules(at, asked, [])]),
    ])
    if (!entries) return
    const others = entries.filter(({ index }) => /[?!]/.test(index)) // git does not track them here
    // a stash leaves a repository inside this one alone, so git deletes it when it needs the place
    const safe = new Set(others.filter(({ index, path }) => stored?.[index === '?' ? 'untracked' : 'ignored'] && !path.endsWith('/'))
      .map(({ path }) => this.paths.key(this.paths.join(top, path))))
    const covers = file => !safe.has(this.paths.key(file))
    const names = entries.filter(({ index, disk }) => !/[?!]/.test(index) && (staged || disk !== ' '))
    // git writes the files of these commits, also those that are not in the staging area now
    const last = rev ?? (staged && names.some(({ index }) => index === 'D') ? 'HEAD' : null)
    const from = [...bases, ...(last ? await this.meanings(folder, last, switched) : [])]
    const lists = others.length ? await Promise.all(from.map(one => this.lacking(one, at, asked))) : []
    const isOpenEnded = newer || lists.includes(null)
    // when a deletion is staged, `others` holds what stands there now
    const going = names.filter(({ index, disk }) => (stored ? disk === 'H' : index !== 'D' || isOpenEnded))
    if (isOpenEnded) going.push(...others.filter(({ index }) => index === '?'))
    await Promise.all([
      ...[...going.map(({ path }) => path), ...unsaved].filter(path => !path.endsWith('/')).map(path => this.add(this.paths.join(top, path))),
      // git does not say what stands in the place of a file that is gone or has a conflict
      ...names.filter(({ disk }) => /[ADTU]/.test(disk)).map(({ path }) => this.replaced(this.paths.join(top, path), top, covers)),
      this.inTheWay(top, lists.flat().filter(Boolean), others, { stored, covers }),
      !stored && this.arrivals(top, moves, name => this.disk.tracks(top, name || '.')),
      this.inside(top, submodules, entries, { recurse, deletes }),
    ])
  }

  /**
   * Git resets the files before it says that it refuses a merge, and with --autostash. It puts the changes back that
   * a stash can hold. The others are gone: what it was told not to look at, and what stands in the place of a file.
   */
  async refused({ folder, hidden }) {
    const { top } = await this.place(folder)
    if (!top) return
    await Promise.all((await this.disk.tracked(top)).map(({ index, disk, path }) => {
      const at = this.paths.join(top, path)
      if (disk === 'H') return hidden && this.add(at)
      return /[DT]/.test(index + disk) && this.replaced(at, top)
    }))
  }

  /** What goes inside submodules: everything when they are deleted, and their changes when the command takes them along. */
  async inside(top, submodules, entries, { recurse, deletes }) {
    const full = path => this.paths.join(top, path)
    if (deletes) this.claims.push(...submodules.map(path => wholeFolder(full(path))))
    const changed = submodules.filter(path => entries.some(one => one.path === path && one.disk === 'M'))
    if (deletes || !changed.length || !(recurse || await this.disk.setting(top, 'submodule.recurse'))) return
    await Promise.all(changed.map(path => this.discard({ folder: full(path), paths: null, index: true, recurse: true })))
  }

  /** The files that a commit has and the staging area has not. Null when nobody can tell. */
  lacking(rev, folder, paths) {
    const name = revision(rev)
    return name && this.disk.lacking(folder, paths, name)
  }

  /**
   * Another revision comes, as with `git checkout BRANCH`. Git stops when it would write over a file that it
   * does not track, but not when it ignores that file. It also deletes a new staged file without a word when
   * a folder has to stand there, or when a file comes where its folder is, or leaves that place.
   * `moved`: the command has changed the current commit before, so only the staging area tells what comes.
   * `ruled`: it may have changed before what git ignores. `stops`: git stops at any staged change.
   */
  async arrive({ folder, rev, switched, moved, ruled, stops, moves = [] }) {
    const { top } = await this.place(folder)
    if (!top) return
    const added = stops ? [] : this.disk.added(top)
    const read = async name => {
      const list = name && !moved ? await this.disk.between(top, name) : null
      return list ?? (name && (moved || !await added) ? this.disk.lacking(top, ['.'], name) : null) // no commit yet
    }
    const [lists, fresh, unsaved] = await Promise.all([
      Promise.all((await this.meanings(folder, rev, switched)).map(async one => {
        const name = revision(one)
        return await read(name) ?? read(name && await this.disk.onRemote(top, name))
      })),
      added,
      this.unsaved(top, top, ['.']),
    ])
    const changes = lists.flatMap(list => list ?? [])
    if (!lists.some(Boolean)) return
    const { paths } = this
    const coming = changes.filter(({ letter }) => letter === 'A')
    const files = new Set(changes.map(({ path }) => paths.key(path)))
    const folders = new Set(coming.flatMap(({ path }) => above(path)).map(one => paths.key(one)))
    const going = (fresh ?? []).map(({ path }) => path)
      .filter(path => folders.has(paths.key(path)) || above(path).some(one => files.has(paths.key(one))))
    await Promise.all([
      ...[...going, ...unsaved].map(path => this.add(paths.join(top, path))),
      this.inTheWay(top, coming, await this.unseen(top, coming, ruled)),
      this.arrivals(top, moves, name => !name || files.has(paths.key(name)) || folders.has(paths.key(name))),
    ])
  }

  /** What git ignores, or may ignore by then, where these files have to stand. */
  async unseen(top, coming, ruled) {
    let places = ['.']
    if (coming.length <= FEW) {
      const found = await Promise.all(coming.map(({ path }) => this.standing(this.paths.join(top, path), top)))
      places = [...new Set(found.filter(Boolean))].map(path => this.paths.steps(path, top).join('/'))
    }
    const entries = (places.length ? await this.disk.status(top, places) : null) ?? []
    const isRuled = ruled || (entries.some(({ index }) => index === '?') && await this.namesIgnores(top))
    return entries.filter(({ index }) => index === '!' || (index === '?' && isRuled))
  }

  /** Does the command name a file that tells git what to ignore? People can have such a file under any name. */
  async namesIgnores(top) {
    if (this.ignores) return true
    const own = await this.disk.git(top, ['config', '--get', '--path', 'core.excludesFile'])
    const name = own?.trim().split(/[\\/]/).at(-1)
    return Boolean(name) && this.command.includes(name === 'ignore' ? '/ignore' : name)
  }

  /** Git writes a tracked file again, and something else stands in its place or where its folder has to be. */
  async replaced(path, top, covers) {
    const found = await this.standing(path, top)
    if (found && (found !== path || (await this.disk.stat(path)).kind === 'folder')) await this.takes(found, covers)
  }

  async takes(path, covers) {
    if ((await this.disk.stat(path))?.kind === 'folder') this.claims.push({ ...wholeFolder(path), covers })
    else await this.add(path, { covers })
  }

  /**
   * What goes when git writes the files `coming`, [{ path, id }]: of `others`, which it does not track, the ones
   * of the same name with another content, a file where a folder has to be, and a whole folder where a file has to
   * be. `stored`: a stash takes the first ones. `covers(file)`: does nobody else keep that file?
   */
  async inTheWay(top, coming, others, { stored = false, covers = () => true } = {}) {
    if (!coming.length || !others.length) return
    const { paths } = this
    const files = new Map(coming.map(one => [paths.key(one.path), one]))
    const folders = new Set(coming.flatMap(({ path }) => above(path)).map(name => paths.key(name)))
    const same = []
    const going = new Set()
    await Promise.all(others.map(async ({ path }) => {
      const own = path.replace(/\/$/, '')
      const isFolder = own !== path
      const folder = [...above(own), ...(isFolder ? [own] : [])].find(one => files.has(paths.key(one)))
      if (folder !== undefined) going.add(paths.join(top, folder))
      else if (!isFolder && files.has(paths.key(own))) same.push({ ...files.get(paths.key(own)), path: own })
      else if (!isFolder && folders.has(paths.key(own))) going.add(paths.join(top, own))
      else if (folders.has(paths.key(own))) {
        await Promise.all(coming.filter(one => paths.below(one.path, own)).map(async one => {
          const place = paths.join(top, one.path)
          const found = await this.standing(place, top)
          if (found === place && (await this.disk.stat(place)).kind !== 'folder') same.push(one)
          else if (found) going.add(found)
        }))
      }
    }))
    await Promise.all([
      ...(stored ? [] : await this.disk.changed(top, same)).map(path => this.add(paths.join(top, path))),
      ...[...going].map(path => this.takes(path, covers)),
    ])
  }

  /** What stands at a path, or else the file that stands where one of its folders has to be. */
  async standing(path, top) {
    let at = top
    for (const step of this.paths.steps(path, top)) {
      at = this.paths.join(at, step)
      const found = await this.disk.stat(at)
      if (found?.kind !== 'folder') return found && at
    }
    return path
  }

  /** `git status PATH` does not name a file that stands where a folder of PATH has to be, so ask for it too. */
  async withBlockers(paths, folder, top) {
    const found = await Promise.all(paths.filter(path => path[0] !== ':').map(async path => {
      const full = this.paths.absolute(path.replace(/[*?[][^]*$/, ''), folder)
      const one = await this.standing(full, top)
      return one && one !== full ? `:(top,literal)${this.paths.steps(one, top).join('/')}` : null
    }))
    return [...paths, ...found.filter(Boolean)]
  }

  async clean({ folder, paths, folders, ignored, nested, rules, moves = [] }) {
    const { at, top } = await this.place(folder)
    if (!top) return
    const asked = paths.length ? paths : ['.']
    const [entries, unsaved] = await Promise.all([
      this.disk.status(at, asked, { untracked: folders ? 'all' : 'normal', options: [] }),
      this.unsaved(top, at, asked, { options: [] }), // git may not track them any more by then
      this.namesIgnores(top), // `reruled` needs this too
      this.arrivals(top, moves, () => true),
    ])
    const claim = { ...wholeFolder(top), sparesRepositories: !nested }
    const changed = ignored === 'too' ? new Set() : await this.reruled(top, entries ?? [], rules)
    await Promise.all([...unsaved.map(path => this.add(this.paths.join(top, path))), ...(entries ?? []).map(async entry => {
      const { index, path } = entry
      if (!/[?!]/.test(index) || (ignored === (index === '?' ? 'only' : 'no') && !changed.has(path))) return
      if (path.endsWith('/') && (!folders || (!nested && await this.isSpared(this.paths.join(top, path.slice(0, -1)))))) return
      return this.entry(top, entry, [claim])
    })])
  }

  /** Does git leave this folder alone, because it is a repository of its own? */
  async isSpared(folder) {
    return await this.disk.isRepository(folder) && await this.disk.git(folder, ['rev-parse', '--git-dir']) !== null
  }

  /**
   * The untracked files that git ignores by then although it does not now, or the other way round: an earlier part of
   * the command can write or take back .gitignore files.
   */
  async reruled(top, entries, rules) {
    if (await this.namesIgnores(top)) return new Set(entries.map(({ path }) => path))
    const own = []
    const revs = new Set()
    for (const one of rules) {
      const place = await this.place(one.folder)
      if (place.top !== top) continue
      own.push({ ...one, at: place.at })
      for (const rev of one.rev ? await this.meanings(one.folder, one.rev, one.switched) : []) {
        const name = revision(rev)
        if (name) revs.add(name)
      }
    }
    const args = ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--end-of-options']
    const read = rev => this.disk.git(top, [...args, rev, '--', ':(top,glob)**/.gitignore'])
    const patches = await Promise.all([...revs].map(async rev => (
      await read(rev) ?? await this.disk.onRemote(top, rev).then(name => name && read(name)) ?? '')))
    const lines = patches.join('\n').split(/\r?\n/)
    const come = lines.filter(line => /^-[^-]/.test(line)).map(line => line.slice(1))
    const gone = lines.filter(line => /^\+[^+]/.test(line)).map(line => line.slice(1))
    const [seen, unseen] = ['?', '!'].map(letter => entries.filter(({ index }) => index === letter).map(({ path }) => path))
    const isIgnoreFile = path => /(^|\/)\.gitignore$/.test(path)
    const leaving = own.some(({ untracked }) => untracked) ? seen.filter(isIgnoreFile) : []
    const cleared = own.flatMap(({ at, removed = [] }) => removed.map(path => (
      path[0] === ':' ? top : this.paths.absolute(path.replace(/[^/]*[*?[][^]*$/, '') || '.', at))))
    const isLeaving = source => leaving.includes(source)
      || (isIgnoreFile(source) && cleared.some(path => this.paths.within(this.paths.absolute(source, top), path)))
    const found = new Set(come.length ? seen : [])
    if (come.some(line => line[0] === '!')) unseen.forEach(path => found.add(path))
    else if (unseen.length && (gone.length || leaving.length || cleared.length)) {
      // git names the line that makes it ignore a file: source, number, pattern, path
      const parts = (await this.disk.git(top, ['check-ignore', '-v', '-z', '--stdin'], unseen.join('\0')) ?? '').split('\0')
      for (let at = 0; at + 3 < parts.length; at += 4) {
        if (gone.includes(parts[at + 2]) || isLeaving(parts[at])) found.add(parts[at + 3])
      }
    }
    return found
  }

  async worktree({ folder, path, force }) {
    const found = await this.disk.locate(this.paths.absolute(path, folder), { follow: true })
    const top = found?.path ?? await this.worktreeNamed(folder, path)
    const entries = top && !this.isTemporary(top) && await this.disk.status(top, ['.'])
    if (!entries) return
    const claim = wholeFolder(top)
    const before = this.#files.size
    // without --force git refuses, unless only ignored files are in the way, or files that it does not look at
    await Promise.all(entries.filter(({ index, disk }) => force || index === '!' || disk === 'H').map(entry => this.entry(top, entry, [claim])))
    const own = this.#files.size > before && await this.disk.git(top, ['rev-parse', '--absolute-git-dir'])
    if (!own) return
    const { files } = await this.disk.walk(this.paths.tidy(own.trim()))
    this.#also.push(...[`${top}/.git`, ...files].map(path => ({ path, time: 0 })))
    this.fill(top, entries)
  }

  /** git also takes the end of a path, when only one worktree fits. */
  async worktreeNamed(folder, name) {
    const out = await this.disk.sure(folder, ['worktree', 'list', '--porcelain'])
    return [...(out ?? '').matchAll(/^worktree (.+)$/gm)].map(([, path]) => path).find(path => path.endsWith(`/${name}`)) ?? null
  }

  /** Branches or tags go: the `names` below `root`, or all of them when `names` is null. */
  async branches({ folder, root, names }) {
    const [repo, all] = await Promise.all([this.owner(folder), this.disk.names(folder, root)])
    const going = all.filter(({ ref }) => !names || names.includes(ref.slice(root.length)))
    this.going.push(...going.map(one => ({ repo, folder, ...one })))
  }

  /** A branch or tag moves to another commit, so the old one may be left without a name. HEAD: the branch that is checked out. */
  async rewind({ folder, root, name, rev, switched }) {
    const own = name === 'HEAD' && root === 'refs/heads/'
    const [repo, all, names] = await Promise.all([
      this.owner(folder), this.disk.names(folder, root), own ? this.current(folder, switched) : [name],
    ])
    for (const one of all.filter(({ ref }) => hasSign(name) || names.includes(ref.slice(root.length)))) {
      // HEAD~2 counts from the branch that is checked out by then
      const to = isOpen(rev) || rev.startsWith('-') ? null : own ? rev.replace(/^(?:HEAD|@)(?=$|[~^@])/, one.ref) : rev
      this.going.push({ repo, folder, ...one, moved: true, to })
    }
  }

  /** The folder of the repository that has the branches. It stays when one of its worktrees goes. */
  async owner(folder) {
    const top = await this.disk.repository(folder)
    if (!top || (await this.disk.stat(`${top}/.git`))?.kind !== 'file') return top
    const shared = this.paths.absolute((await this.disk.sure(top, ['rev-parse', '--git-common-dir']) ?? '').trim(), top)
    return shared.endsWith('/.git') ? this.paths.parent(shared) : top
  }

  /**
   * Which branches and tags that go or move hold commits that no other name holds? All of them count as gone,
   * because one of them can be the last holder of another one.
   */
  async orphans(going) {
    await Promise.all(groups(going, ({ repo }) => repo).map(async ([, group]) => {
      const [{ folder }] = group
      const gone = new Set(group.map(({ ref }) => ref))
      const others = (await this.disk.names(folder)).filter(({ ref }) => !gone.has(ref))
      const commits = [...new Set(group.flatMap(({ commit }) => commit ?? []))]
      const nameless = new Set((await this.disk.sure(folder, ...askNameless(commits, others)) ?? '').split('\n'))
      await Promise.all(group.map(async ({ folder: at, to, commit, ...one }) => {
        if (commit && !nameless.has(commit)) return
        // a branch that only moves on loses nothing; git also refuses when it does not know `to`
        const movesOn = commit && to && await this.disk.git(at, ['merge-base', '--is-ancestor', commit, to]) !== null
        if (!movesOn) this.refs.push(one)
      }))
    }))
  }

  /** Changed files that git was told not to look at, so it does not notice that a command destroys them. */
  async hidden({ folder, paths, sparse }) {
    const { at, top } = await this.place(folder)
    const names = top ? await this.disk.hidden(at, paths ?? [':/'], [], { sparse }) : []
    await Promise.all(names.map(name => this.add(this.paths.join(top, name))))
  }

  async stashes({ folder, which }) {
    const [repo, out] = await Promise.all([this.owner(folder), this.disk.sure(folder, ['stash', 'list', '--format=%H'])])
    for (const [at, id] of (out ?? '').split('\n').filter(Boolean).entries()) {
      if (which === 'all' || which === at) this.refs.push({ repo, ref: `stash@{${at}}`, id })
    }
  }

  /** A stash goes when its changes are back in the files. That is a loss when a later part of the command destroys those. */
  async popped({ folder, which, later }) {
    const { top } = await this.place(folder)
    const writes = later.filter(({ kind }) => ['remove', 'overwrite'].includes(kind))
    const isSwept = later.some(({ kind }) => SWEEPING.includes(kind))
    if (!top || !(writes.length || isSwept)) return
    const names = isSwept ? null : await this.disk.stashed(folder, which)
    const isHit = name => writes.some(one => this.isAt(this.paths.join(top, name), one))
    if (!names || names.some(isHit)) await this.stashes({ folder, which })
  }

  async push({ folder, remote, place, branch, switched, remotes }) {
    const places = place ? [place] : folder && !remotes ? await this.addresses(folder, remote) : []
    const real = await Promise.all(places.map(path => this.real(path)))
    if (real.length && real.every(path => this.isTemporary(path))) return
    if (folder) await this.disk.sure(folder, ['rev-parse', '--git-dir']) // stops when AGF cannot ask anything here
    const names = branch === 'HEAD' ? await this.current(folder, switched) : [branch]
    const main = folder && await this.disk.git(folder, ['symbolic-ref', '-q', '--short', `refs/remotes/${remote}/HEAD`])
    const isMain = name => !folder || hasSign(name) || MAIN.test(name) || `${remote}/${name}` === main?.trim()
    if (names.some(isMain)) this.asks.push({ rule: 'shared-history', what: '' })
  }

  /** Where a remote is, when it is on this disk: a list of folders. */
  async addresses(folder, remote) {
    const out = await this.disk.git(folder, ['remote', 'get-url', '--push', '--all', remote]) ?? ''
    const found = out.split('\n').filter(Boolean).map(url => url.replace(/^file:\/\/(?=\/)/, '').replace(/^\/(?=[A-Za-z]:)/, ''))
    if (!found.every(url => /^(\.{0,2}\/|[A-Za-z]:[\\/])/.test(url))) return []
    const top = await this.disk.repository(folder) ?? folder
    return found.map(path => this.paths.absolute(path, top))
  }

  /** The branch on which the command may stand when it pushes. */
  async current(folder, switched) {
    if (!folder) return [UNKNOWN]
    const names = []
    for (const one of switched.filter(one => one.folder === folder).reverse()) {
      const name = one.name === '-' ? (await this.disk.git(folder, ['rev-parse', '--abbrev-ref', '@{-1}']) ?? '').trim() : one.name
      const isBranch = one.made || (name && (await this.disk.git(folder, ['show-ref', '--verify', `refs/heads/${name}`])
        ?? await this.disk.onRemote(folder, name)) !== null)
      if (isBranch) names.push(name)
      if (isBranch && !one.maybe) return names
    }
    const now = await this.disk.git(folder, ['symbolic-ref', '-q', '--short', 'HEAD'])
    return now === null ? names : [...names, now.trim()]
  }

  async safety({ folder, stashes }) {
    this.asks.push({ rule: 'safety-net', what: '' })
    if (folder && stashes) await this.stashes({ folder, which: 'all' })
  }

  // --- the sum ---

  async result() {
    const { files: most, bytes } = this.disk.host.limits
    const { asks, lost: unknown, trees, project } = this
    unknown.push(...this.lists.filter(({ files, isGit }) => isGit || files.size > LISTED))
    // one that is moved and deleted counts once, as deleted
    const once = new Map(this.refs.toSorted((a, b) => Boolean(b.moved) - Boolean(a.moved)).map(one => [`${one.repo} ${one.ref}`, one]))
    const refs = [...once.values()]
    const nothing = { asks, unknown, files: [], also: [], trees: [], refs: [], bytes: 0, project }
    const paths = [...this.#files.values()]
    // the whole folder has its answer already, this is for single files in it
    if (!asks.some(({ rule }) => rule === 'copies') && paths.some(path => this.paths.within(path, this.copies))) {
      asks.push({ rule: 'copies', what: `files in ${this.copies}` })
    }
    if (paths.length > most + MANY) this.tooBig(`more than ${most} files`)
    if (paths.length > most + MANY || asks.some(({ rule }) => HOPELESS.includes(rule))) return nothing
    const found = await Promise.all(paths.map(async path => ({ path, ...await this.disk.stat(path) })))
    const files = found.filter(({ kind, size }) => kind === 'file' && size > 0)
    const also = found.filter(({ kind, size }) => (kind === 'link' && !this.paths.windows) || (kind === 'file' && !size))
    const sum = files.reduce((all, { size }) => all + size, 0)
    if (files.length > most || sum > bytes) {
      this.tooBig(`${files.length} files (${(sum / 1e6).toFixed(1)} MB)`)
      return nothing
    }
    return { asks, unknown, files, also: [...also, ...this.#also], trees, refs, bytes: sum, project }
  }
}
