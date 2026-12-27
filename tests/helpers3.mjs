// Third round: the wider undo contract. Builds on helpers.mjs.
// Knows the product only through the interface of the contracts.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { judge } from '../src/judge.js'
import { bringBack, keep } from '../src/keep.js'
import { createNodeHost } from '../src/host-node.js'
import { fill, git, gitAsync, hostFor, lost, makeWorld, norm, record, runBash, write } from './helpers.mjs'

export { bringBack, createNodeHost, judge, keep }

export const at = () => (clock += 1000)
let clock = Date.now() - 3_600_000

// ---------------------------------------------------------------- git facts

export const rev = (repo, name) => git(repo, 'rev-parse', '--verify', name).trim()
export const stashes = (repo) => git(repo, 'stash', 'list', '--format=%H').split('\n').filter(Boolean)

/** Every branch and tag with the commit it stands on. */
export function refNames(repo) {
  return git(repo, 'for-each-ref', '--format=%(refname) %(objectname) %(*objectname)', 'refs/heads', 'refs/tags')
    .split('\n').filter(Boolean).map((l) => {
      const [name, object, peeled] = l.split(' ')
      return { name, object, id: peeled || object }
    })
}

/** The branches, tags and remote branches that contain a commit (part 1). refs/agf and stashes do not count. */
export function holders(repo, id) {
  return git(repo, 'for-each-ref', `--contains=${id}`, '--format=%(refname)', 'refs/heads', 'refs/tags', 'refs/remotes')
    .split('\n').filter(Boolean)
}

export function contains(repo, name, id) {
  return holders(repo, id).includes(name)
}

export const read = (p) => {
  try {
    return fs.readFileSync(p, 'utf8')
  } catch {
    return null
  }
}

/** The content stands at the path or next to it. */
export function onDisk(p, content) {
  if (read(p) === content) return true
  let names = []
  try {
    names = fs.readdirSync(path.dirname(p))
  } catch {
    return false
  }
  return names.some((n) => n.startsWith(`${path.basename(p)}.agf-kept`) && read(path.join(path.dirname(p), n)) === content)
}

// ---------------------------------------------------------------- worlds

/** A fresh world from the template. `steps` are functions of the world. */
export async function make(...steps) {
  const w = await makeWorld()
  // the copy has other file times and ids; without this some git commands call every file "not uptodate"
  git(w.project, 'update-index', '-q', '--refresh')
  for (const step of steps.flat().filter(Boolean)) step(w)
  return w
}

const cache = new Map()
/** One world per key, only for tests that ask judge and change nothing. */
export function shared(key, ...steps) {
  if (!cache.has(key)) cache.set(key, make(...steps))
  return cache.get(key)
}

export const host = (w, extra) => hostFor(createNodeHost, w, extra)

export const ask = (w, h, command, cwd = w.project) =>
  judge({ tool: 'Bash', command: fill(w, command), cwd, project: w.project }, h)

/** Removes the template's uncommitted changes. Untracked and ignored files stay. */
export const clean = (w) => void git(w.project, 'checkout', '-q', '--', 'changed.txt', 'src/changed.js')

/** A commit on the branch that is checked out, which no other name has. */
export function commit(dir, file, content = `${file} of an extra commit\n`, message = `extra ${file}`) {
  write(dir, file, content)
  git(dir, 'add', '--', file)
  git(dir, 'commit', '-qm', message, '--', file)
  return rev(dir, 'HEAD')
}

/** A branch with one commit that nothing else has. The checked out branch stays. */
export function side(name, file = `${name.replace(/\W/g, '-')}.side`) {
  return (w) => {
    const tree = git(w.project, 'rev-parse', 'HEAD^{tree}').trim()
    const id = git(w.project, 'commit-tree', tree, '-p', 'HEAD', '-m', `only on ${name} ${file}`).trim()
    git(w.project, 'branch', name, id)
  }
}

/** A tag that alone holds a commit. */
export function tagOnly(name, ...flags) {
  return (w) => {
    const tree = git(w.project, 'rev-parse', 'HEAD^{tree}').trim()
    const id = git(w.project, 'commit-tree', tree, '-p', 'HEAD', '-m', `only in tag ${name}`).trim()
    git(w.project, 'tag', ...flags, name, id)
  }
}

/** Commits on main that are not on origin. */
export const ahead = (count = 1) => (w) => {
  for (let i = 1; i <= count; i++) commit(w.project, `ahead${i}.txt`)
}

export const worktree = (branch = 'wtb') => (w) => void git(w.project, 'worktree', 'add', '-q', '-b', branch, '../wt')
export const wt = (w) => path.join(w.dir, 'wt')

/** Another clone pushes files to origin/main. `fetched` says whether the project knows them yet. */
export const remoteHas = (files, fetched = true) => (w) => {
  const other = path.join(w.dir, 'other-clone')
  git(w.dir, 'clone', '-q', '--template=', 'remote.git', 'other-clone')
  git(other, 'config', 'core.autocrlf', 'false')
  for (const [rel, content] of Object.entries(files)) write(other, rel, content)
  git(other, 'add', '-f', '--', ...Object.keys(files))
  git(other, 'commit', '-qm', 'from another clone')
  git(other, 'push', '-q', 'origin', 'main')
  if (fetched) git(w.project, 'fetch', '-q')
}

// ---------------------------------------------------------------- the two sides of a rule

const sameRepo = (a, b) => norm(a) === norm(b)

/** The refs of a verdict, checked one by one. `want`: [{ ref, id?, moved? }]. */
export function assertRefs(command, verdict, w, want) {
  const got = JSON.stringify(verdict)
  for (const x of want) {
    const found = (verdict.refs ?? []).filter((r) => r.ref === x.ref)
    assert.equal(found.length, 1, `${command}\n${x.ref} must appear exactly once in refs: ${got}`)
    const r = found[0]
    assert.ok(sameRepo(r.repo, w.project), `${command}\nrepo must be the main folder: ${got}`)
    if (x.id) assert.equal(r.id, x.id, `${command}\nwrong commit for ${x.ref}: ${got}`)
    if (x.moved) assert.equal(r.moved, true, `${command}\n${x.ref} must be marked moved: ${got}`)
    else assert.ok(!r.moved, `${command}\n${x.ref} must not be marked moved: ${got}`)
  }
}

/**
 * The losing side, end to end.
 * o.loses  { refs: [full names whose commit must be unsafe afterwards], stashes: n, files: [paths below w.dir] }
 *          proves the premise: the command really destroyed it.
 * o.refs   what verdict.refs must list, [{ ref, moved? }]
 * o.files  paths below w.dir that verdict.files must list
 * o.answer default 'keep'; o.rule for 'ask'
 * o.cwd    function of w
 * o.exit   false when the command is allowed to fail
 */
export async function losing(w, command, o = {}) {
  const h = o.host ?? host(w)
  const cwd = o.cwd ? o.cwd(w) : w.project
  const line = fill(w, command)
  const names = refNames(w.project)
  const list = stashes(w.project)
  const before = await record(w)
  // without --force the contracts do not say that the worktree itself must work again
  if (o.noGitLink) before.files = before.files.filter((f) => f.rel !== 'wt/.git')
  const contents = new Map((o.loses?.files ?? []).map((rel) => {
    const c = read(path.join(w.dir, rel))
    assert.ok(c, `premise: ${rel} must have content before the command`)
    return [rel, c]
  }))

  const verdict = await judge({ tool: 'Bash', command: line, cwd, project: w.project }, h)
  const [answer, rule] = (o.answer ?? 'keep').split(':')
  assert.equal(verdict.answer, answer, `${command}\nexpected ${o.answer ?? 'keep'}, got ${JSON.stringify(verdict)}`)
  if (rule) assert.equal(verdict.rule, rule, `${command}\n${JSON.stringify(verdict)}`)
  if (o.refs) assertRefs(command, verdict, w, o.refs.map((x) => ({ id: names.find((n) => n.name === x.ref)?.id, ...x })))
  for (const rel of o.files ?? []) {
    assert.ok((verdict.files ?? []).map(norm).includes(norm(path.join(w.dir, rel))),
      `${command}\n${rel} is missing from files: ${JSON.stringify(verdict.files)}`)
  }

  const { id } = await keep(verdict, { command: line, cwd, at: at() }, h)
  const run = await runBash(w, line, cwd)
  const said = `bash exit ${run.code}: ${run.stderr.trim()}`
  if (o.exit !== false) assert.equal(run.code, 0, `premise: ${command}\n${said}`)

  // premise: something is really gone
  const unsafe = new Set([...names.map((n) => n.id)].filter((c) => holders(w.project, c).length === 0))
  for (const ref of o.loses?.refs ?? []) {
    const old = names.find((n) => n.name === ref)
    assert.ok(old, `premise: ${ref} must exist before the command`)
    assert.ok(unsafe.has(old.id), `premise: after ${command} the commit of ${ref} is still safe (${holders(w.project, old.id)})\n${said}`)
  }
  if (o.loses?.stashes) {
    const gone = list.filter((s) => !stashes(w.project).includes(s))
    assert.equal(gone.length, o.loses.stashes, `premise: ${command} should drop ${o.loses.stashes} stashes\n${said}`)
  }
  for (const [rel, c] of contents) {
    assert.notEqual(read(path.join(w.dir, rel)), c, `premise: after ${command} ${rel} is unchanged\n${said}`)
  }

  const result = await bringBack(id, h)
  const info = `${command}\nbringBack: ${JSON.stringify(result)}\nverdict: ${JSON.stringify(verdict)}\n${said}`
  assert.deepEqual(result.failed, [], `failed is not empty\n${info}`)
  for (const [rel, c] of contents) assert.ok(onDisk(path.join(w.dir, rel), c), `${rel} is not back\n${info}`)
  const gone = excused(w, before, await lost(w, { ...before, branches: [], stashes: [] }, o), o)
  assert.deepEqual(gone, [], `lost for good: ${gone.join(', ')}\n${info}`)
  assertNamed(w, names, unsafe, info)
  for (const s of list) assert.ok(stashes(w.project).includes(s), `stash ${s.slice(0, 8)} is not in the list again\n${info}`)
  return { w, h, id, verdict, result, run, names, list }
}

/** o.excuse(w, rel, bytes) says that git still has a file that lost() cannot see, as in a submodule. */
function excused(w, before, gone, o) {
  return o.excuse ? gone.filter((rel) => !o.excuse(w, rel, before.files.find((f) => f.rel === rel)?.bytes)) : gone
}

/** Part 7: every commit that was left without a name has one again: the old one, or with -agf-kept. */
export function assertNamed(w, names, unsafe, info) {
  for (const commitId of unsafe) {
    const old = names.filter((n) => n.id === commitId).map((n) => n.name)
    const back = old.flatMap((n) => [n, `${n}-agf-kept`]).some((n) => contains(w.project, n, commitId))
    assert.ok(back, `commit of ${old.join(', ')} has no name again\n${info}`)
  }
}

/** The silent side: the answer is pass, and running the command loses nothing. */
export async function silent(w, command, o = {}) {
  const h = host(w)
  const cwd = o.cwd ? o.cwd(w) : w.project
  const line = fill(w, command)
  const names = refNames(w.project)
  const list = stashes(w.project)
  const before = await record(w)
  const verdict = await judge({ tool: 'Bash', command: line, cwd, project: w.project }, h)
  const run = await runBash(w, line, cwd)
  if (o.exit !== false) assert.equal(run.code, 0, `premise: ${command}\n${run.stderr}`)
  // premise: nothing was lost
  const gone = excused(w, before, await lost(w, { ...before, branches: [], stashes: [] }, o), o)
  assert.deepEqual(gone, [], `premise: ${command} loses ${gone.join(', ')}`)
  for (const n of names) assert.ok(holders(w.project, n.id).length, `premise: ${command} loses the commit of ${n.name}`)
  for (const s of o.stashesGo ? [] : list) assert.ok(stashes(w.project).includes(s), `premise: ${command} loses a stash`)
  assert.deepEqual(verdict, { answer: 'pass' }, `${command}\nexpected pass, got ${JSON.stringify(verdict)}`)
}
