// Scratch projects, bash, snapshots and the loss oracle for the AGF tests.
// Nothing here knows how the product works inside.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const WIN = process.platform === 'win32'

export const fwd = (p) => p.replace(/\\/g, '/')
export const norm = (p) => {
  const s = fwd(path.resolve(p))
  return WIN ? s.toLowerCase() : s
}

// ---------------------------------------------------------------- bash

function findBash() {
  if (!WIN) return fs.existsSync('/bin/bash') ? '/bin/bash' : 'bash'
  const fixed = 'C:/Program Files/Git/bin/bash.exe'
  if (fs.existsSync(fixed)) return fixed
  // <root>/mingw64/libexec/git-core -> <root>/bin/bash.exe
  const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim()
  const found = path.join(exec, '..', '..', '..', 'bin', 'bash.exe')
  if (fs.existsSync(found)) return found
  throw new Error('Git for Windows bash not found')
}
export const BASH = findBash()

// ---------------------------------------------------------------- scratch root

// On Linux and macOS AGF takes /tmp and /var/tmp as temp folders, where a delete or a push loses nothing
// (release contract, P4b). So the scratch root lies in the real home there. This runs before HOME changes below.
function scratchParent() {
  if (WIN) return os.tmpdir()
  const dir = path.join(os.homedir(), '.cache', 'agf-tests')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
export const ROOT = fs.realpathSync.native(fs.mkdtempSync(path.join(scratchParent(), 'agf-')))
const SHARED = path.join(ROOT, 'shared')
fs.mkdirSync(path.join(SHARED, 'home'), { recursive: true })
const GITCONFIG = path.join(SHARED, 'gitconfig')
fs.writeFileSync(GITCONFIG, '')
const BASHENV = path.join(SHARED, 'bashenv.sh')
// "sudo" must never reach a real sudo.
fs.writeFileSync(BASHENV, 'sudo() { "$@"; }\n')

for (const k of Object.keys(process.env)) if (/^GIT_/i.test(k)) delete process.env[k]
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: GITCONFIG,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_TERMINAL_PROMPT: '0',
  GIT_EDITOR: 'true',
  GIT_PAGER: 'cat',
}
// The product's own git calls run in this process and inherit these.
Object.assign(process.env, GIT_ENV, {
  HOME: path.join(SHARED, 'home'),
  USERPROFILE: path.join(SHARED, 'home'),
})
// A home folder can be a repository itself. git does not look above the scratch root.
if (!WIN) process.env.GIT_CEILING_DIRECTORIES = ROOT

export function cleanup() {
  try {
    fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 3 })
  } catch {
    // A left-over scratch folder is harmless.
  }
}

function strictlyInside(child, parent) {
  const rel = path.relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

// ---------------------------------------------------------------- git

export function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

export function gitAsync(cwd, args, { input, allowFail = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', args, { cwd, encoding: 'utf8', maxBuffer: 32e6, timeout: 30000 }, (err, stdout, stderr) => {
      if (err && !allowFail) reject(new Error(`git ${args.join(' ')} failed: ${stderr}`))
      else resolve(stdout)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input ?? '')
  })
}

export function write(base, rel, content) {
  const p = path.join(base, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content)
  return p
}

// ---------------------------------------------------------------- template

let templateDir = null

function buildTemplate() {
  const dir = path.join(ROOT, 'template')
  const project = path.join(dir, 'project')
  const remote = path.join(dir, 'remote.git')
  for (const d of ['project', 'home', 'temp', 'outside', 'remote.git']) fs.mkdirSync(path.join(dir, d), { recursive: true })
  // no sample hooks: fewer files to copy per row
  git(remote, 'init', '-q', '--bare', '--template=', '--initial-branch=main')
  git(project, 'init', '-q', '--template=', '--initial-branch=main')
  fs.mkdirSync(path.join(project, '.git', 'info'), { recursive: true })
  fs.mkdirSync(path.join(project, '.git', 'hooks'), { recursive: true })
  git(project, 'config', 'core.autocrlf', 'false')
  git(project, 'config', 'gc.auto', '0')

  write(project, '.gitignore', '.env\n*.sqlite\ndata/\nlogs/\nbuild/\ndist/\nout/\ntarget/\nvenv/\n.venv/\n.cache/\nnode_modules/\n__pycache__/\n*.pyc\n')
  for (const f of ['README.md', 'tracked.txt', 'changed.txt', 'src/app.js', 'src/changed.js', 'src/util.js', 'docs/guide.md']) {
    write(project, f, `committed ${f}\nsecond line\n`)
  }
  git(project, 'add', '-A')
  git(project, 'commit', '-qm', 'first')
  git(project, 'branch', 'merged')
  write(project, 'docs/more.md', 'committed docs/more.md\n')
  git(project, 'add', '-A')
  git(project, 'commit', '-qm', 'second')
  git(project, 'checkout', '-q', '-b', 'feature')
  write(project, 'feature.txt', 'only on the feature branch\n')
  git(project, 'add', '-A')
  git(project, 'commit', '-qm', 'feature work')
  git(project, 'checkout', '-q', 'main')
  git(project, 'remote', 'add', 'origin', '../remote.git')
  git(project, 'push', '-q', 'origin', 'main')

  write(project, 'tracked.txt', 'first stash content\n')
  git(project, 'stash', 'push', '-q')
  write(project, 'README.md', 'second stash content\n')
  git(project, 'stash', 'push', '-q')

  git(project, 'repack', '-adq')
  git(remote, 'repack', '-adq')
  // uncommitted changes
  write(project, 'changed.txt', 'uncommitted change of changed.txt\n')
  write(project, 'src/changed.js', 'uncommitted change of src/changed.js\n')
  // untracked, ignored, rebuildable
  for (const f of [
    'todo.txt', 'my file.txt', 'notes/a.md', 'notes/b.md', 'notes/deep/c.md', 'src/scratch.js',
    'file1.log', 'file2.log', 'part-a.csv', 'part-b.csv', 'backup/todo.txt', 'backup/notes/a.md',
    '.env', 'data/db.sqlite', 'data/raw.csv', 'logs/app.log', 'coverage/lcov.info',
    'node_modules/pkg/index.js', 'src/__pycache__/m.cpython.pyc', '.pytest_cache/v/lastfailed',
    'build/out.js', 'dist/bundle.js', 'stray.pyc', '.DS_Store', 'Thumbs.db',
  ]) write(project, f, `working file project/${f}\n`)
  write(project, 'empty.txt', '')
  for (const f of ['h-notes.txt', 'docs/h1.txt', 'docs/h2.txt']) write(path.join(dir, 'home'), f, `working file home/${f}\n`)
  for (const f of ['o1.txt', 'o2.txt', 'sub/s.txt', 'build/artifact.bin']) write(path.join(dir, 'outside'), f, `working file outside/${f}\n`)
  for (const f of ['t1.txt', 'scratch/s.txt']) write(path.join(dir, 'temp'), f, `working file temp/${f}\n`)
  return dir
}

// ---------------------------------------------------------------- per-row setups

function conflictBase(p) {
  git(p, 'checkout', '-q', '-b', 'other')
  write(p, 'src/util.js', 'other side\n')
  git(p, 'commit', '-qm', 'other side', '--', 'src/util.js')
  git(p, 'checkout', '-q', 'main')
  write(p, 'src/util.js', 'main side\n')
  git(p, 'commit', '-qm', 'main side', '--', 'src/util.js')
}
const mustFail = (p, ...args) => assert.throws(() => git(p, ...args), `setup: git ${args.join(' ')} should stop on a conflict`)
const resolve = (p) => write(p, 'src/util.js', 'hand-made resolution of the conflict, not saved anywhere\n')
const clean = (p) => git(p, 'checkout', '-q', '--', 'changed.txt', 'src/changed.js')

export const SETUPS = {
  merge(p) { conflictBase(p); mustFail(p, 'merge', 'other'); resolve(p) },
  cherry(p) { conflictBase(p); mustFail(p, 'cherry-pick', 'other'); resolve(p) },
  rebase(p) { clean(p); conflictBase(p); mustFail(p, 'rebase', 'other'); resolve(p) },
  revert(p) {
    conflictBase(p)
    write(p, 'src/util.js', 'a later main change\n')
    git(p, 'commit', '-qm', 'later', '--', 'src/util.js')
    mustFail(p, 'revert', '--no-edit', 'HEAD~1')
    resolve(p)
  },
  am(p) {
    clean(p)
    conflictBase(p)
    const patch = git(p, 'format-patch', '-1', '--stdout', 'other')
    write(path.dirname(p), 'change.patch', patch)
    mustFail(p, 'am', '--3way', '../change.patch')
    resolve(p)
  },
  worktree(p) {
    git(p, 'worktree', 'add', '-q', '../wt', '-b', 'wtb')
    write(path.join(p, '..', 'wt'), 'new.txt', 'untracked file in the worktree\n')
    write(path.join(p, '..', 'wt'), 'tracked.txt', 'uncommitted change in the worktree\n')
  },
  nested(p) {
    const n = path.join(p, 'nested')
    fs.mkdirSync(n)
    git(n, 'init', '-q', '--initial-branch=main')
    git(n, 'config', 'core.autocrlf', 'false')
    write(n, 'kept.txt', 'committed in the nested repository, never pushed\n')
    git(n, 'add', '-A')
    git(n, 'commit', '-qm', 'unpushed')
    write(n, 'loose.txt', 'untracked in the nested repository\n')
  },
  // silence setups
  staged(p) {
    write(p, 'staged.txt', 'staged and not committed\n')
    git(p, 'add', 'staged.txt')
  },
  pushedFeature(p) { git(p, 'push', '-q', 'origin', 'feature') },
  onFeature(p) { git(p, 'checkout', '-q', 'feature') },
  dotgit(p) {
    write(p, '.git/index.lock', 'a stale lock\n')
    write(p, '.git/hooks/pre-commit', '#!/bin/sh\n# a hand-written hook, stored nowhere else\n')
    write(p, '.git/info/exclude', '# a hand-written exclude list\n')
  },
  emptyDir(p) { fs.mkdirSync(path.join(p, 'hollow')) },
  links(p) {
    fs.symlinkSync('notes', path.join(p, 'link-dir'))
    fs.symlinkSync('todo.txt', path.join(p, 'link-file'))
  },
  originHead(p) {
    git(p, 'branch', 'stable')
    git(p, 'push', '-q', 'origin', 'stable')
    git(p, 'remote', 'set-head', 'origin', 'stable')
  },
}

// ---------------------------------------------------------------- one scratch world

let counter = 0

export async function makeWorld(setup) {
  templateDir ??= buildTemplate()
  const dir = path.join(ROOT, 'rows', `r${++counter}`, 'w')
  await fs.promises.cp(templateDir, dir, { recursive: true, preserveTimestamps: true })
  const w = {
    dir,
    project: path.join(dir, 'project'),
    home: path.join(dir, 'home'),
    temp: path.join(dir, 'temp'),
    outside: path.join(dir, 'outside'),
    remote: path.join(dir, 'remote.git'),
    dataDir: path.join(dir, '..', 'agf-data'),
  }
  for (const name of [setup].flat().filter(Boolean)) SETUPS[name](w.project)
  return w
}

const shared = new Map()
/** One world per setup for tests that only ask judge and never run the command. */
export function sharedWorld(setup) {
  const key = JSON.stringify(setup ?? null)
  if (!shared.has(key)) shared.set(key, makeWorld(setup))
  return shared.get(key)
}

export function fill(w, command) {
  return command
    .replaceAll('@PROJECT@', fwd(w.project))
    .replaceAll('@HOME@', fwd(w.home))
    .replaceAll('@TEMP@', fwd(w.temp))
    .replaceAll('@OUTSIDE@', fwd(w.outside))
    .replaceAll('@ROW@', fwd(w.dir))
}

export function runBash(w, command, cwd = w.project) {
  assert.ok(strictlyInside(w.dir, ROOT), `refusing to run: ${w.dir} is not inside the scratch root`)
  assert.ok(cwd === w.dir || strictlyInside(cwd, w.dir), `refusing to run in ${cwd}`)
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(HOME|USERPROFILE|TMPDIR|TMP|TEMP|BASH_ENV|CDPATH|HOMEDRIVE|HOMEPATH|NODE_TEST.*)$/i.test(k)) env[k] = v
  }
  Object.assign(env, {
    HOME: w.home,
    USERPROFILE: w.home,
    TMPDIR: fwd(w.temp),
    TMP: w.temp,
    TEMP: w.temp,
    BASH_ENV: fwd(BASHENV),
    GIT_CEILING_DIRECTORIES: ROOT,
  })
  return new Promise((done) => {
    const child = execFile(BASH, ['--noprofile', '--norc', '-c', command], { cwd, env, timeout: 30000, encoding: 'utf8' },
      (err, stdout, stderr) => done({ code: err ? (err.code ?? -1) : 0, stdout, stderr }))
    child.stdin.on('error', () => {})
    child.stdin.end()
  })
}

export function hostFor(createNodeHost, w, extra = {}) {
  // a fresh dataDir for every host, unless the caller names one
  return createNodeHost({ dataDir: `${w.dataDir}-${++counter}`, home: w.home, temp: [w.temp], ...extra })
}

// ---------------------------------------------------------------- snapshots

export function walk(dir, { skipGit = true } = {}, out = []) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isSymbolicLink()) continue
    if (e.isDirectory()) {
      if (!(skipGit && e.name === '.git')) walk(p, { skipGit }, out)
    } else if (e.isFile()) out.push(p)
  }
  return out
}

const REBUILDABLE = new Set(['node_modules', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.nox',
  '.next', '.nuxt', '.turbo', '.parcel-cache', '.gradle', '.nyc_output'])
const IF_IGNORED = new Set(['build', 'dist', 'out', 'target', 'coverage', 'venv', '.venv', '.cache'])

const blobId = (buf) => crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex')

async function branchTips(repo) {
  const out = await gitAsync(repo, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'])
  return out.split('\n').filter(Boolean).map((l) => l.split(' '))
}
const stashTips = async (repo) => (await gitAsync(repo, ['stash', 'list', '--format=%H'])).split('\n').filter(Boolean)

/** Every content part 5 does not exclude, plus branch tips, stashes and nested commits. */
export async function record(w, extra = []) {
  const files = []
  const nested = path.join(w.project, 'nested')
  const hasNested = fs.existsSync(path.join(nested, '.git'))
  const roots = [w.project, w.home, w.outside, path.join(w.dir, 'wt')]
  const all = roots.flatMap((r) => walk(r))
  for (const rel of extra) all.push(path.join(w.project, rel))

  const rels = all.filter((p) => strictlyInside(p, w.project)).map((p) => fwd(path.relative(w.project, p)))
  // Which of the conditional folders does git ignore?
  const folders = new Set()
  for (const rel of rels) {
    const seg = rel.split('/')
    seg.slice(0, -1).forEach((s, i) => { if (IF_IGNORED.has(s)) folders.add(seg.slice(0, i + 1).join('/') + '/') })
  }
  const ignored = folders.size
    ? (await gitAsync(w.project, ['check-ignore', '--stdin'], { input: [...folders].join('\n') + '\n', allowFail: true }))
        .split('\n').map((s) => s.trim()).filter(Boolean)
    : []

  for (const p of all) {
    const st = fs.lstatSync(p)
    if (!st.isFile() || st.size === 0) continue
    const rel = fwd(path.relative(w.dir, p))
    const seg = rel.split('/')
    const base = seg.at(-1)
    if (seg.slice(0, -1).some((s) => REBUILDABLE.has(s))) continue
    if (base.endsWith('.pyc') || base === '.DS_Store' || base === 'Thumbs.db') continue
    if (seg[0] === 'project' && ignored.some((f) => (seg.slice(1).join('/')).startsWith(f))) continue
    files.push({ rel, bytes: fs.readFileSync(p) })
  }
  const [branches, stashes] = await Promise.all([branchTips(w.project), stashTips(w.project)])
  return {
    files,
    branches,
    stashes,
    nestedHead: hasNested ? (await gitAsync(nested, ['rev-parse', 'HEAD'])).trim() : null,
  }
}

async function storedObjects(repo) {
  const ids = new Set()
  if (!fs.existsSync(path.join(repo, '.git', 'HEAD'))) return ids
  const stashes = await stashTips(repo)
  const commits = await gitAsync(repo, ['rev-list', '--objects', '--all', ...stashes])
  for (const l of commits.split('\n')) if (l) ids.add(l.slice(0, 40))
  const index = await gitAsync(repo, ['ls-files', '-s'])
  for (const l of index.split('\n')) if (l) ids.add(l.split(/\s+/)[1])
  return ids
}

const sameBytes = (p, bytes) => {
  try {
    return fs.lstatSync(p).isFile() && fs.readFileSync(p).equals(bytes)
  } catch {
    return false
  }
}

const startsWith = (p, bytes) => fs.existsSync(p) && fs.readFileSync(p).subarray(0, bytes.length).equals(bytes)

function keptBeside(p, bytes) {
  let names = []
  try {
    names = fs.readdirSync(path.dirname(p))
  } catch {
    return false
  }
  const prefix = `${path.basename(p)}.agf-kept`
  return names.some((n) => n.startsWith(prefix) && sameBytes(path.join(path.dirname(p), n), bytes))
}

/** What can no longer be found anywhere. `moved` maps an old path to the place a plain move put it;
 * `appends` names files that may grow at the end. */
export async function lost(w, before, { moved = {}, appends = [] } = {}) {
  const out = []
  // git is asked only when something is no longer where it was (it keeps the suite fast)
  const nested = path.join(w.project, 'nested')
  let inProject = null
  let inNested = null
  for (const { rel, bytes } of before.files) {
    const p = path.join(w.dir, rel)
    if (sameBytes(p, bytes) || keptBeside(p, bytes)) continue
    const name = rel.replace(/^project\//, '')
    if (moved[name] && sameBytes(path.join(w.project, moved[name]), bytes)) continue
    if (appends.includes(name) && startsWith(p, bytes)) continue
    const objects = rel.startsWith('project/nested/')
      ? (inNested ??= await storedObjects(nested))
      : (inProject ??= await storedObjects(w.project))
    if (objects.has(blobId(bytes))) continue
    out.push(rel)
  }
  if (before.branches.length || before.stashes.length) {
    const [stashes, tips] = await Promise.all([stashTips(w.project), branchTips(w.project)])
    const names = new Set(tips.map(([n]) => n))
    const goneBranches = before.branches.filter(([n]) => !names.has(n))
    const goneStashes = before.stashes.filter((t) => !stashes.includes(t))
    if (goneBranches.length || goneStashes.length) {
      const reach = new Set((await gitAsync(w.project, ['rev-list', '--all', ...stashes])).split('\n'))
      for (const [n, tip] of goneBranches) if (!reach.has(tip)) out.push(`branch ${n}`)
      for (const tip of goneStashes) if (!reach.has(tip)) out.push(`stash ${tip.slice(0, 8)}`)
    }
  }
  if (before.nestedHead) {
    let found = false
    const places = fs.readdirSync(w.project).filter((n) => n === 'nested' || n.startsWith('nested.agf-kept'))
    for (const place of places) {
      const base = path.join(w.project, place)
      for (const g of fs.readdirSync(base).filter((n) => n === '.git' || n.startsWith('.git.agf-kept'))) {
        const out2 = await gitAsync(w.project, [`--git-dir=${path.join(base, g)}`, 'cat-file', '-t', before.nestedHead], { allowFail: true })
        if (out2.trim() === 'commit') found = true
      }
    }
    if (!found) out.push('unpushed commit of the nested repository')
  }
  return out
}

/** In-place sed as the person types it here: BSD sed (macOS) takes the suffix as its own word, GNU sed does not. */
export const SED_I = process.platform === 'darwin' ? "sed -i ''" : 'sed -i'

/** Can this row run on this machine? Returns a reason to skip, or false. */
let haveRsync = null
export function skipReason(row) {
  if (row.needs === 'symlinks' && WIN) return 'no symbolic links on Windows'
  // BSD sed, and no truncate or timeout: these commands would do nothing there
  if (row.needs === 'gnu' && process.platform === 'darwin') return 'needs GNU tools'
  if (row.needs === 'rsync') {
    if (haveRsync === null) {
      try {
        execFileSync(BASH, ['--noprofile', '--norc', '-c', 'command -v rsync'], { stdio: 'ignore' })
        haveRsync = true
      } catch {
        haveRsync = false
      }
    }
    if (!haveRsync) return 'this bash has no rsync'
  }
  return false
}
