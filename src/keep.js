// Keeps copies before a command destroys something, and brings them back.
//
// Each set of copies is a small git repository of its own, <dataDir>/copies/<id>/:
//   objects     the contents
//   index-0 …   which content stood at which path, one index per root
//   kept.json   what the set holds; written last, so a set without it does not count
//   after.json  the files that the command left in the places of the copies: path -> size and time
//   back        only there when the set was brought back; it says "partly" when something was left out
// One git process stores two thousand files in about two seconds. No filter, attribute or line ending
// rule of the project applies, so every copy is exact.
import { CAREFUL, Disk, makeStore } from './disk.js'
import { Paths } from './paths.js'
import { askNameless, groups, listNames, readNames } from './refs.js'

const DAY = 24 * 60 * 60 * 1000
const DAYS = 14
const MOST_BYTES = 2_000_000_000 // of all sets together
const MOST_PLACES = 1000 // so many files AGF looks at after a command, at most
const KEPT = '.agf-kept' // the end of a name next to a file that stays
const SETTINGS = {
  autocrlf: false, safecrlf: false, fsync: 'none', fsmonitor: false, ignorecase: false, precomposeunicode: false,
  protectNTFS: false, protectHFS: false, longpaths: true,
  looseCompression: 1, bigFileThreshold: 1, // everything goes into one pack, so a set is about ten files
  sharedRepository: '0600', // copies can hold secrets, so nobody else may read them
}
const PLAIN_ENV = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0' }

const isStash = ({ ref }) => !ref.startsWith('refs/')
const markOf = ({ size, time }) => `${size} ${time}`

/**
 * Keeps what a verdict lists. Rejects when one file could not be kept.
 * `about` says where the copies come from: command, cwd, at, and in a session also project, session, turn (the
 * time when the answer began) and own (for each of `files` and `also`: did Claude make it itself?).
 */
export async function keep({ files, also = [], times = [], trees = [], refs, bytes = 0 }, { at, ...about }, host) {
  const id = `${Math.round(at).toString(36)}-${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`
  const set = new CopySet({ id, refs }, host)
  try {
    const { roots, pointers } = await set.store([...files, ...also])
    await set.holdRefs()
    const facts = { ...about, id, at, files, refs, also, times, trees, bytes, roots, pointers }
    await host.write(`${set.folder}/kept.json`, JSON.stringify(facts, null, 1))
    return facts
  } catch (error) {
    await set.dropRefs()
    await host.remove(set.folder).catch(() => {})
    throw error
  }
}

/** Notes which files a command left in the places of its copies. While one still looks the same, nobody else has changed it. */
export async function noteLeft({ id, files, also, times }, host) {
  const places = [...files, ...also]
  if (places.length > MOST_PLACES) return
  const found = await Promise.all(places.map(path => host.stat(path)))
  const left = places.flatMap((path, n) => (found[n]?.kind === 'file' && found[n].time !== times[n] ? [[path, markOf(found[n])]] : []))
  if (left.length) await host.write(`${host.dataDir}/copies/${id}/after.json`, JSON.stringify(Object.fromEntries(left)))
}

/** Every set, the newest first. `isBack` tells whether it was brought back already, `isPartly` that something was left out. */
export async function kept(host) {
  const sets = await Promise.all((await folders(host)).map(async folder => {
    try {
      const [text, back] = await Promise.all([host.read(`${folder}/kept.json`), host.read(`${folder}/back`).catch(() => null)])
      return { ...JSON.parse(text), isBack: back !== null, isPartly: Boolean(back) }
    } catch {
      return null // a set that was never finished
    }
  }))
  return sets.filter(Boolean).sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1))
}

const folders = async host => (await host.list(`${host.dataDir}/copies`))
  .filter(({ kind }) => kind === 'folder').map(({ name }) => `${host.dataDir}/copies/${name}`)

/** The files of a set that Claude did not make itself. Without a session, those that last changed before the answer began. */
const oldOnes = ({ files, also, times, own, turn = Infinity }) => (
  [...files, ...also].filter((_, n) => (own ? !own[n] : !(times[n] >= turn))))

/** The old files of a set that are gone or different now, and the branches and stashes that are gone. */
export async function missing(facts, host) {
  const set = new CopySet(facts, host)
  const old = new Set(oldOnes(facts))
  const files = facts.files.filter(path => old.has(path))
  const [changed, lost] = await Promise.all([files.length ? set.changed() : new Set(), set.lostRefs()])
  return { files: files.filter(path => changed.has(path)), refs: facts.refs.filter(ref => lost.has(ref)) }
}

/** Brings one set back: see bringBackAll. `old`: leave out the files that Claude made itself. */
export async function bringBack(id, host, { old = false } = {}) {
  const facts = (await kept(host)).find(one => one.id === id)
  if (!facts) throw new Error(`AGF keeps no copies under the name ${id}`)
  const { results } = await bringBackAll([{ facts, only: old ? oldOnes(facts) : null }], host)
  return results[0]
}

/**
 * Brings sets back, the oldest first: [{ facts, only }]. `only` has the paths that come back, or null for all of them.
 *
 * Nothing is destroyed. A copy takes its place again when nothing stands there, or a file that git has. Next to
 * anything else it gets a name of its own. With `about` it also takes the place of what Claude left there, and AGF
 * keeps that first. `about` says where the undo comes from, as in `keep`, and has isWork(time): was Claude at work then?
 *
 * Returns { results, replaced }: what became of each set, and the set of what AGF kept first, or null.
 */
export async function bringBackAll(wanted, host, about = null) {
  const taken = new Map() // key of a path -> the content that comes there
  const left = about ? await leftFiles(host) : null
  const isClaudes = (key, found) => about !== null && (left.has(`${markOf(found)} ${key}`) || about.isWork(found.time))
  const sets = wanted.map(({ facts, only }) => new CopySet(facts, host, { only: only && new Set(only), taken, isClaudes }))
  // a branch that only moved goes first: then git has the files of its last commit, and the copies fit on top
  for (const set of sets) await set.restoreMoved()
  for (const set of sets) await set.plan()
  const replaced = about && await keepFirst(sets, about, host)
  for (const set of sets) await set.restoreFiles()
  for (const set of sets) await set.restoreNames()
  // the last stash that goes back stands first in the list
  for (const set of sets.toReversed()) await set.restoreStashes()
  for (const set of sets) await set.finish()
  if (replaced) await noteLeft(replaced, host)
  return { results: sets.map(({ result }) => result), replaced }
}

/** What noteLeft has noted in all sets: "size time key of the path". */
async function leftFiles(host) {
  const paths = new Paths(host)
  const notes = await Promise.all((await folders(host)).map(folder => host.read(`${folder}/after.json`).then(JSON.parse).catch(() => ({}))))
  return new Set(notes.flatMap(Object.entries).map(([path, mark]) => `${mark} ${paths.key(path)}`))
}

/** Keeps what has to leave its place for the copies. When that fails, everything stays where it is. */
async function keepFirst(sets, { isWork, ...about }, host) {
  const files = sets.flatMap(set => set.leaving())
  if (!files.length) return null
  const bytes = files.reduce((sum, { size }) => sum + size, 0)
  try {
    if (bytes > host.limits.bytes) throw new Error('too much')
    const losses = { files: files.map(({ path }) => path), times: files.map(({ time }) => time), refs: [], bytes }
    return await keep(losses, { ...about, undid: sets.map(({ id }) => id) }, host)
  } catch {
    sets.forEach(set => set.stay())
    return null
  }
}

/** Deletes sets. */
export async function forget(sets, host) {
  for (const facts of sets) {
    const set = new CopySet(facts, host)
    await set.dropRefs()
    await host.remove(set.folder)
  }
}

/** Deletes the sets that are older than two weeks, and the oldest ones when all together take too much room. */
export async function expire(now, host) {
  const sets = await kept(host)
  let room = MOST_BYTES
  const old = sets.filter(({ at, bytes = 0 }) => (room -= bytes) < 0 || now - at > DAYS * DAY)
  // what a crash left behind; a set that is being made right now is younger than a day
  const names = new Set(sets.map(({ id }) => id))
  const broken = (await host.list(`${host.dataDir}/copies`))
    .filter(({ name }) => !names.has(name) && now - parseInt(name.split('-')[0], 36) > DAY)
    .map(({ name }) => ({ id: name, refs: [] }))
  await forget([...old, ...broken], host)
}

class CopySet {
  result = { back: [], same: [], beside: [], failed: [] }
  #plans = [] // { root, index, copies } for each root
  #going = new Map() // path -> what stands where a folder has to be, and may leave
  #blockers = new Map() // folder -> what stands in the way of the paths in it
  #done = new Set() // branches that are back already

  /**
   * `facts`: what `keep` returned. For bringing it back also `only`, the paths that come back or null, `taken`, and
   * isClaudes(key, found), which tells whether Claude left a file there: see bringBackAll.
   */
  constructor(facts, host, { only = null, taken, isClaudes } = {}) {
    Object.assign(this, { facts, id: facts.id, host, only, taken, isClaudes })
    this.paths = new Paths(host)
    this.folder = `${host.dataDir}/copies/${facts.id}`
  }

  /** Runs git on the copies, with `root` as its work tree. Returns what it prints. */
  async git(root, index, args, input = '', { fails = false } = {}) {
    const argv = ['git', '-C', root, `--git-dir=${this.folder}`, `--work-tree=${root}`, ...args]
    const { code, out, err } = await this.host.run(argv, { env: { ...PLAIN_ENV, GIT_INDEX_FILE: `${this.folder}/${index}` }, input })
    if (code && !fails) throw new Error(err.trim() || `git ${args[0]} failed`)
    return out
  }

  /** Runs git in a repository of the user. */
  runIn(repo, args, input = '') { return this.host.run(['git', '-C', repo, ...CAREFUL, ...args], { input }) }

  async inRepository(repo, args, input) {
    const { code, out, err } = await this.runIn(repo, args, input)
    if (code) throw new Error(err.trim() || `git ${args[0]} failed`)
    return out.trim()
  }

  // --- keeping ---

  /** Stores files. Returns the roots, and as pointers what git does not take: the .git files of worktrees and submodules. */
  async store(files) {
    const { host, paths } = this
    const [places, pointers] = [[], []]
    for (const path of files) {
      const parts = path.split('/')
      const at = parts.lastIndexOf('.git')
      if (at === parts.length - 1) { pointers.push({ path, text: await host.read(path) }); continue }
      // git takes no path with a .git in it, so what stands in such a folder is stored relative to it
      const root = at < 0 ? paths.root(path, true) : parts.slice(0, at + 1).join('/')
      places.push({ root, name: paths.steps(path, root).join('/') })
    }
    const settings = { ...SETTINGS, filemode: !paths.windows, symlinks: !paths.windows }
    const lines = Object.entries(settings).map(([name, value]) => `\t${name} = ${value}\n`).join('')
    await makeStore(host, this.folder, `${lines}[pack]\n\tcompression = 1\n`)
    await host.write(`${this.folder}/info/attributes`, '* -text -filter -ident -working-tree-encoding -diff\n')
    const roots = groups(places, ({ root }) => root)
    for (const [n, [root, group]] of roots.entries()) {
      await this.git(root, `index-${n}`, ['update-index', '--add', '-z', '--stdin'], group.map(({ name }) => name).join('\0'))
    }
    return { roots: roots.map(([root]) => root), pointers }
  }

  hiddenName(n) { return `refs/agf/${this.id}/${n}` }

  /** Holds commits under hidden names, so that git does not delete them. */
  holdRefs() { return this.nameRefs(({ id }, name) => `create ${name} ${id}\n`) }

  /** Lets go of them. A name that is missing is no error for git, but a repository that is gone would be one. */
  dropRefs() { return this.nameRefs((_, name) => `delete ${name}\n`).catch(() => {}) }

  nameRefs(lineOf) {
    const lines = this.facts.refs.map((ref, n) => ({ repo: ref.repo, line: lineOf(ref, this.hiddenName(n)) }))
    return Promise.all(groups(lines, ({ repo }) => repo).map(([repo, group]) => (
      this.inRepository(repo, ['update-ref', '--stdin'], group.map(({ line }) => line).join('')))))
  }

  // --- what is missing ---

  /** The paths whose content is gone or different now. */
  async changed() {
    const lists = await Promise.all(this.facts.roots.map(async (root, n) => {
      const changes = await this.changes(root, `index-${n}`)
      const names = changes ? [...changes.keys()] : (await this.git(this.paths.root(root, true), `index-${n}`, ['ls-files', '-z'])).split('\0')
      return names.filter(Boolean).map(name => this.paths.join(root, name))
    }))
    return new Set(lists.flat())
  }

  /** What stands on disk now, compared with the copies: name -> M, T or D. Null when the root is gone. */
  async changes(root, index) {
    if ((await this.host.stat(root))?.kind !== 'folder') return null
    await this.git(root, index, ['update-index', '-q', '--refresh'], '', { fails: true })
    const parts = (await this.git(root, index, ['diff-files', '--name-status', '--no-renames', '-z'])).split('\0')
    return new Map(Array.from({ length: Math.floor(parts.length / 2) }, (_, at) => [parts[at * 2 + 1], parts[at * 2]]))
  }

  /** The branches and tags whose commits no other name holds, and the stashes that are not in the list any more. */
  async lostRefs() {
    const all = this.facts.refs.map((ref, n) => ({ ref, name: this.hiddenName(n) }))
    const lists = await Promise.all(groups(all, ({ ref }) => `${isStash(ref)} ${ref.repo}`).map(([, group]) => {
      const lost = isStash(group[0].ref) ? this.lostStashes(group) : this.lostNames(group)
      return lost.catch(() => group) // git does not tell, so better say it
    }))
    return new Set(lists.flat().map(({ ref }) => ref))
  }

  async lostStashes(group) {
    const listed = (await this.inRepository(group[0].ref.repo, ['stash', 'list', '--format=%H'])).split('\n')
    return group.filter(({ ref }) => !listed.includes(ref.id))
  }

  async lostNames(group) {
    const { repo } = group[0].ref
    const names = readNames(await this.inRepository(repo, listNames()))
    const hidden = new Map(names.map(({ ref, commit }) => [ref, commit]))
    const commitOf = ({ ref, name }) => (hidden.has(name) ? hidden.get(name) : ref.id)
    const commits = [...new Set(group.map(commitOf).filter(Boolean))]
    const nameless = commits.length ? (await this.inRepository(repo, ...askNameless(commits, names))).split('\n') : []
    const isThere = one => names.some(({ ref, id }) => ref === one.ref.ref && id === one.ref.id)
    return group.filter(one => (commitOf(one) ? nameless.includes(commitOf(one)) : !isThere(one)))
  }

  // --- bringing files back ---

  isWanted(path) { return !this.only || this.only.has(path) }

  /**
   * Finds out what becomes of each copy: `same` when it stands there already, `back` where nothing stands, `over` a file
   * that may go, `beside` one that may not, `failed`, or nothing when an older copy with this content has the place.
   */
  async plan() {
    await this.findRoom()
    for (const [n, root] of this.facts.roots.entries()) {
      const index = `index-${n}`
      const drive = this.paths.root(root, true)
      const listed = await this.git(drive, index, ['ls-files', '-s', '-z'])
      // an index without times and sizes makes git compare the contents themselves
      await this.git(drive, `${index}-now`, ['update-index', '-z', '--index-info'], listed)
      const copies = listed.split('\0').filter(Boolean).map(line => {
        const [facts, name] = line.split(/\t([^]*)/)
        const [mode, hash] = facts.split(' ')
        const path = this.paths.join(root, name)
        return { mode, hash, name, path, key: this.paths.key(path) }
      }).filter(({ path }) => this.isWanted(path))
      if (!copies.length) continue
      const changes = await this.changes(root, `${index}-now`)
      await Promise.all(copies.map(async copy => {
        copy.how = await this.look(copy, changes ? changes.get(copy.name) : 'D')
      }))
      await this.allow(copies.filter(({ found }) => found?.kind === 'file'))
      for (const { how, key, hash } of copies) if (['same', 'back', 'over'].includes(how)) this.taken.set(key, hash)
      this.#plans.push({ root, index, copies })
    }
  }

  async look(copy, change) {
    if (this.taken.has(copy.key)) return this.taken.get(copy.key) === copy.hash ? null : 'beside'
    if (!change) return 'same'
    const blocker = await this.blocker(copy.path)
    if (blocker) return this.#going.has(blocker) ? 'back' : 'failed'
    copy.found = await this.host.stat(copy.path)
    return copy.found ? 'beside' : 'back'
  }

  /** Lets copies take the place of what git has or Claude left there. */
  async allow(copies) {
    const known = await this.inGit(copies.map(({ path }) => path))
    for (const copy of copies) {
      if (!known.has(copy.path) && !this.isClaudes(copy.key, copy.found)) continue
      copy.how = 'over'
      copy.isUnsaved = !known.get(copy.path)
    }
  }

  /**
   * Which of these files does git have under the same name, exactly as they stand there? path -> true when the last
   * commit has it, false when only the staging area has it.
   */
  async inGit(files) {
    const disk = new Disk(this.host, files[0])
    const found = (await Promise.all(files.map(async path => {
      const isPlain = !/[\n"]/.test(path) && !path.includes('/.git/') // git reads one name per line
      const top = isPlain && (await this.host.stat(path))?.kind === 'file' && await disk.repository(this.paths.parent(path))
      return top ? { path, top, name: this.paths.steps(path, top).join('/') } : null
    }))).filter(Boolean)
    const known = new Map()
    await Promise.all(groups(found, ({ top }) => top).map(async ([top, group]) => {
      const lines = start => group.map(({ name }) => `${start}${name}\n`).join('')
      const [now, staged, last, filters] = (await Promise.all([
        disk.git(top, ['hash-object', '--stdin-paths'], lines('')),
        disk.git(top, ['cat-file', '--batch-check=%(objectname)'], lines(':0:')),
        disk.git(top, ['cat-file', '--batch-check=%(objectname)'], lines('HEAD:')),
        disk.git(top, ['check-attr', '-z', '--stdin', 'filter'], group.map(({ name }) => name).join('\0')),
      ])).map((out, at) => (out ?? '').split(at < 3 ? '\n' : '\0'))
      for (const [at, { path }] of group.entries()) {
        // a filter can leave something out, and then git has less than what stands there
        const isWhole = ['unspecified', 'unset'].includes(filters[at * 3 + 2])
        if (isWhole && now[at] && now[at] === staged[at]) known.set(path, now[at] === last[at])
      }
    }))
    return known
  }

  /** Finds the files that stand where a folder has to be and may go. */
  async findRoom() {
    const wanted = [...this.facts.files, ...this.facts.also].filter(path => this.isWanted(path))
    const oneOfEach = [...new Map(wanted.map(path => [this.paths.parent(path), path])).values()]
    const blockers = [...new Set((await Promise.all(oneOfEach.map(path => this.blocker(path)))).filter(Boolean))]
    const known = await this.inGit(blockers)
    for (const path of blockers) {
      const found = await this.host.stat(path)
      const isFree = found?.kind === 'file' && (known.has(path) || this.isClaudes?.(this.paths.key(path), found))
      if (isFree) this.#going.set(path, { ...found, path, isUnsaved: !known.get(path) })
    }
  }

  /** What has to leave its place and is in no commit: [{ path, size, time }]. */
  leaving() {
    const under = this.#plans.flatMap(({ copies }) => copies).map(({ path, found, isUnsaved }) => ({ ...found, path, isUnsaved }))
    return [...this.#going.values(), ...under].filter(({ isUnsaved }) => isUnsaved)
  }

  /** Nothing leaves its place that is in no commit. */
  stay() {
    for (const { path } of this.leaving()) this.#going.delete(path)
    for (const copy of this.#plans.flatMap(({ copies }) => copies)) if (copy.isUnsaved) copy.how = 'beside'
  }

  /**
   * What stands in the way where a folder of this path has to be: a file, or a link, which would lead the copy to
   * another place. Null when nothing does.
   */
  blocker(path) {
    const folder = this.paths.parent(path)
    if (!this.#blockers.has(folder)) this.#blockers.set(folder, this.#blocking(folder))
    return this.#blockers.get(folder)
  }

  async #blocking(folder) {
    for (let at = folder; !this.paths.isRoot(at); at = this.paths.parent(at)) {
      const found = await this.host.stat(at)
      if (!found) continue
      return found.kind === 'folder' && this.paths.same(await this.host.real(at) ?? '', at) ? null : at
    }
    return null
  }

  async restoreFiles() {
    const { host, facts, result } = this
    for (const path of this.#going.keys()) await host.remove(path).catch(() => {})
    this.#blockers.clear()
    for (const { root, index, copies } of this.#plans) {
      const those = how => copies.filter(copy => copy.how === how)
      const [free, blocked] = [[], those('failed')]
      for (const copy of those('back')) (await this.blocker(copy.path) ? blocked : free).push(copy)
      const written = await this.write(root, index, free)
      for (const { path } of free) (written.has(path) ? result.back : result.failed).push(path)
      await this.replace(root, `${index}-now`, those('over'))
      await this.besides(root, those('beside'))
      result.same.push(...those('same').map(({ path }) => path))
      result.failed.push(...blocked.map(({ path }) => path))
    }
    for (const pointer of facts.pointers) await this.restorePointer(pointer)
    for (const tree of facts.trees) await this.restoreTree(tree)
    await this.hide().catch(() => {}) // the copies are there in any case
  }

  /** Writes copies to paths where nothing stands. Returns the paths that now hold them. */
  async write(root, index, copies) {
    if (!copies.length) return new Set()
    await this.checkout(root, index, copies)
    const found = await Promise.all(copies.map(async ({ path }) => (await this.host.stat(path) ? path : null)))
    return new Set(found.filter(Boolean))
  }

  /** Writes copies over the files that may go. */
  async replace(root, index, copies) {
    if (!copies.length) return
    await this.checkout(root, index, copies, ['-f'])
    const changes = await this.changes(root, index)
    for (const { path, name } of copies) (changes?.has(name) ? this.result.failed : this.result.back).push(path)
  }

  async checkout(root, index, copies, options = []) {
    const drive = this.paths.root(root, true)
    const prefix = root === drive ? '' : `${this.paths.steps(root, drive).join('/')}/`
    const names = copies.map(({ name }) => name).join('\0')
    await this.git(drive, index, ['checkout-index', '-q', ...options, '-z', '--stdin', `--prefix=${prefix}`], names, { fails: true })
  }

  /** Puts copies next to what stands in their place now. */
  async besides(root, copies) {
    if (!copies.length) return
    const free = await Promise.all(copies.map(async ({ mode, hash, name, path }) => {
      for (let n = 1; ; n++) {
        const end = `${KEPT}${n > 1 ? n : ''}`
        const as = path + end
        const found = await this.host.stat(as)
        if (!found) return { mode, hash, name: name + end, path, as }
        if (found.kind === 'file' && await this.hash(as) === hash) return { path, as, stands: true }
      }
    }))
    const now = free.filter(({ stands }) => !stands).map(({ as, ...copy }) => ({ ...copy, path: as }))
    const index = 'index-beside'
    if (now.length) {
      const lines = now.map(({ mode, hash, name }) => `${mode} ${hash} 0\t${name}\0`).join('')
      await this.git(this.paths.root(root, true), index, ['update-index', '-z', '--index-info'], lines)
    }
    const written = await this.write(root, index, now)
    for (const { path, as, stands } of free) {
      if (stands || written.has(as)) this.result.beside.push({ path, as })
      else this.result.failed.push(path)
    }
  }

  async hash(path) {
    return (await this.git(this.paths.root(path, true), 'index-0', ['hash-object', '--no-filters', '--', path])).trim()
  }

  /** The copy of a file that git ignores can hold a secret, so git must ignore its new name too. */
  async hide() {
    const { host, paths } = this
    const files = this.result.beside.filter(({ path }) => !path.startsWith('refs/'))
    const disk = new Disk(host, files[0]?.path)
    const places = await Promise.all(files.map(async one => ({ ...one, top: await disk.repository(paths.parent(one.path)) })))
    for (const [top, group] of groups(places.filter(({ top }) => top), ({ top }) => top)) {
      const nameOf = path => paths.steps(path, top).join('/')
      const names = group.flatMap(({ path, as }) => [path, as]).map(nameOf)
      const ignored = (await disk.git(top, ['check-ignore', '-z', '--stdin'], names.join('\0')) ?? '').split('\0')
      if (!group.some(({ path, as }) => ignored.includes(nameOf(path)) && !ignored.includes(nameOf(as)))) continue
      const file = paths.absolute((await this.inRepository(top, ['rev-parse', '--git-path', 'info/exclude'])), top)
      const text = await host.stat(file) ? await host.read(file) : ''
      const isText = !text.includes('\uFFFD') // otherwise it would change when AGF writes it again
      if (isText) await host.write(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}*${KEPT}*\n`)
    }
  }

  async restorePointer({ path, text }) {
    const { host, result } = this
    if (!this.isWanted(path)) return
    if (await this.blocker(path)) { result.failed.push(path); return }
    for (let n = 0; ; n++) {
      const as = n ? `${path}${KEPT}${n > 1 ? n : ''}` : path
      const found = await host.stat(as)
      if (found && (found.kind !== 'file' || await host.read(as) !== text)) continue
      if (!found) await host.write(as, text)
      if (n) result.beside.push({ path, as })
      else (found ? result.same : result.back).push(path)
      return
    }
  }

  /** Fills a worktree or a repository that was removed: git has the files that nobody had changed. */
  async restoreTree({ path, gone }) {
    if (await this.blocker(`${path}/x`)) return
    try {
      const names = (await this.inRepository(path, ['ls-files', '-z'])).split('\0').filter(name => name && !gone.includes(name))
      await this.runIn(path, ['checkout-index', '-q', '-z', '--stdin'], names.join('\0'))
    } catch {
      // the copies are back in any case
    }
  }

  /** Remembers that the set was brought back, when everything is there. */
  async finish() {
    const { host, facts } = this
    if (this.result.failed.length) return
    const isPartly = ![...facts.files, ...facts.also].every(path => this.isWanted(path))
    await host.write(`${this.folder}/back`, isPartly ? 'partly' : '')
    // when an undo is undone, what that one had brought back can be missing again
    for (const id of facts.undid ?? []) await host.remove(`${host.dataDir}/copies/${id}/back`).catch(() => {})
  }

  // --- bringing branches, tags and stashes back ---

  async restoreMoved() {
    for (const ref of this.facts.refs) {
      if (!ref.moved || !await this.host.stat(`${ref.repo}/.git`)) continue
      this.#done.add(ref)
      await this.restoreName(ref)
    }
  }

  /** The other branches and tags. Git makes all of them at once when their names are free. */
  async restoreNames() {
    const refs = this.facts.refs.filter(ref => !isStash(ref) && !this.#done.has(ref))
    for (const [repo, group] of groups(refs, ({ repo }) => repo)) {
      const names = await this.names(repo).catch(() => null)
      const free = new Set(group.filter(({ ref }) => names && !names.has(ref)))
      const lines = [...free].map(({ ref, id }) => `create ${ref} ${id}\n`).join('')
      const isMade = free.size > 0 && await this.inRepository(repo, ['update-ref', '--stdin'], lines).then(() => true, () => false)
      if (isMade) this.result.back.push(...[...free].map(({ ref }) => ref))
      for (const ref of group) if (!isMade || !free.has(ref)) await this.restoreName(ref)
    }
  }

  /** name -> { id, folder }, where a branch that is checked out has a folder. */
  async names(repo) {
    const listed = await this.inRepository(repo, ['for-each-ref', '--format=%(refname) %(objectname) %(worktreepath)', 'refs/heads', 'refs/tags'])
    const lines = listed.split('\n').map(line => /^(\S+) (\S+) ?(.*)$/.exec(line)).filter(Boolean)
    return new Map(lines.map(([, name, id, folder]) => [name, { id, folder }]))
  }

  async restoreName({ repo, ref, id, moved }) {
    const { result } = this
    try {
      const names = await this.names(repo)
      const now = names.get(ref)
      if (moved && now && now.id !== id) {
        if (await this.isPart(repo, id, ref)) { result.same.push(ref); return }
        if (await this.isPart(repo, ref, id) && await this.forward({ repo, ref, id }, now)) { result.back.push(ref); return }
      }
      for (let n = 0; ; n++) {
        const as = n ? `${ref}-agf-kept${n > 1 ? n : ''}` : ref
        if (names.has(as) && names.get(as).id !== id) continue
        if (!names.has(as)) await this.inRepository(repo, ['update-ref', as, id, ''])
        if (n) result.beside.push({ path: ref, as })
        else (names.has(as) ? result.same : result.back).push(ref)
        return
      }
    } catch {
      result.failed.push(ref)
    }
  }

  async restoreStashes() {
    for (const { repo, ref, id } of this.facts.refs.filter(isStash).reverse()) {
      try {
        const listed = (await this.inRepository(repo, ['stash', 'list', '--format=%H'])).split('\n').filter(Boolean)
        if (listed.includes(id)) { this.result.same.push(ref); continue }
        const [title] = (await this.inRepository(repo, ['log', '-1', '--format=%s', id])).split('\n')
        const isTwice = await this.leaveStash(repo, id, listed[0])
        await this.inRepository(repo, ['stash', 'store', '-m', title, id])
        if (isTwice) await this.inRepository(repo, ['reflog', 'delete', '--rewrite', 'stash@{1}']).catch(() => {})
        this.result.back.push(ref)
      } catch {
        this.result.failed.push(ref)
      }
    }
  }

  /**
   * After `git reflog delete`, refs/stash can stand on a stash that is no longer in the list. Git would not list
   * that one again, because nothing changes for it. So refs/stash has to stand elsewhere first: on `next`, which
   * is then in the list twice, or nowhere.
   */
  async leaveStash(repo, id, next) {
    const { out } = await this.runIn(repo, ['rev-parse', '-q', '--verify', 'refs/stash'])
    if (out.trim() !== id) return false
    await this.inRepository(repo, next ? ['update-ref', '-m', 'AGF', 'refs/stash', next] : ['update-ref', '-d', 'refs/stash'])
    return Boolean(next)
  }

  /** Does one commit belong to the history of another one? */
  async isPart(repo, one, other) { return (await this.runIn(repo, ['merge-base', '--is-ancestor', one, other])).code === 0 }

  /** Moves a branch forward to a later commit. */
  async forward({ repo, ref, id }, { id: now, folder }) {
    if (!folder) return this.inRepository(repo, ['update-ref', ref, id, now]).then(() => true)
    // git refuses this when a file stands in the way
    const quiet = ['gc.auto=0', 'maintenance.auto=false', 'merge.autoStash=false'].flatMap(one => ['-c', one])
    return (await this.runIn(folder, [...quiet, 'merge', '-q', '--ff-only', '--no-overwrite-ignore', id])).code === 0
  }
}
