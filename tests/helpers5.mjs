// Later round: staging area, what stands in the way, ignored files, ignore rules.
// Builds on helpers.mjs and helpers3.mjs; knows the product only through them.
//
// With AGF_PREMISE_ONLY=1 the product is not asked at all: every test then only proves its
// premise with real git and bash (what is destroyed, or that nothing is).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fill, git, lost, norm, record, runBash, write } from './helpers.mjs'
import { ask, holders, host, losing as losing3, onDisk, read, refNames, silent as silent3 } from './helpers3.mjs'

export const PREMISE = !!process.env.AGF_PREMISE_ONLY

export const P = (...names) => names.map((n) => `project/${n}`)
/** The files must be listed, destroyed by the command, and back afterwards. */
export const gone = (...names) => ({ files: P(...names), loses: { files: P(...names) } })
/** Destroyed and back; `files` may name them in any way (a whole folder, say). */
export const goneUnlisted = (...names) => ({ loses: { files: P(...names) } })

/** Paths of verdict.files relative to the project, with forward slashes, lower case on Windows. */
export const listed = (w, verdict) =>
  (verdict.files ?? []).map((f) => norm(f).replace(`${norm(w.project)}/`, ''))
const lower = (n) => norm(path.join('/x', n)).split('/x/').pop()

export function notListed(w, verdict, ...names) {
  if (PREMISE) return
  const got = listed(w, verdict)
  for (const n of names) assert.ok(!got.includes(lower(n)), `${n} must not be copied: ${got}`)
}
export function isListed(w, verdict, ...names) {
  if (PREMISE) return
  const got = listed(w, verdict)
  for (const n of names) assert.ok(got.includes(lower(n)), `${n} is missing from files: ${got}`)
}

async function destroyed(w, command, o) {
  const line = fill(w, command)
  const cwd = o.cwd ? o.cwd(w) : w.project
  const before = await record(w)
  for (const rel of o.loses?.files ?? []) assert.ok(read(path.join(w.dir, rel)), `premise: ${rel} has no content before`)
  const run = await runBash(w, line, cwd)
  if (o.exit !== false) assert.equal(run.code, 0, `premise: ${command}\n${run.stderr}`)
  const all = await lost(w, { ...before, branches: [], stashes: [] }, o)
  return { all, said: `bash exit ${run.code}: ${run.stderr.trim()}` }
}

export async function losing(w, command, o = {}) {
  if (!PREMISE) return losing3(w, command, o)
  const { all, said } = await destroyed(w, command, o)
  for (const rel of o.loses?.files ?? []) {
    assert.ok(all.includes(rel), `premise: ${command} does not destroy ${rel}; destroyed: ${all}\n${said}`)
  }
  return { w, verdict: { files: (o.loses?.files ?? []).map((r) => path.join(w.dir, r)) }, premiseOnly: true }
}

export async function silent(w, command, o = {}) {
  if (!PREMISE) return silent3(w, command, o)
  const { all } = await destroyed(w, command, o)
  assert.deepEqual(all, [], `premise: ${command} loses ${all}`)
}

/**
 * pass, and no file is lost. For a soft reset followed by a commit: the old commits lose their
 * name on purpose ("These moves of a branch do not count"), so names are not checked.
 */
export async function silentFiles(w, command, o = {}) {
  const h = PREMISE ? null : host(w)
  const cwd = o.cwd ? o.cwd(w) : w.project
  const verdict = PREMISE ? { answer: 'pass' } : await ask(w, h, command, cwd)
  const { all } = await destroyed(w, command, o)
  assert.deepEqual(all, [], `premise: ${command} loses ${all}`)
  assert.deepEqual(verdict, { answer: 'pass' }, `${command}\nexpected pass, got ${JSON.stringify(verdict)}`)
}

/** judge only; skipped in premise mode. */
export async function verdictOf(w, command, cwd) {
  if (PREMISE) return null
  return ask(w, host(w), command, cwd)
}

export { holders, onDisk, read, refNames }

// ---------------------------------------------------------------- setups

/** A file on disk, untracked or a change. */
export const put = (rel, content = `working file ${rel}\n`) => (w) => void write(w.project, rel, content)
export const append = (rel, text) => (w) => fs.appendFileSync(path.join(w.project, rel), text)
export const drop = (rel) => (w) => fs.rmSync(path.join(w.project, rel), { recursive: true, force: true })
export const g = (...args) => (w) => void git(w.project, ...args)
export const stage = (rel, content = `staged and in no commit: ${rel}\n`) => (w) => {
  write(w.project, rel, content)
  git(w.project, 'add', '-f', '--', rel)
}
/** No untracked files left; ignored files stay. */
export const noUntracked = g('clean', '-q', '-f', '-d')
/** Commits the files (also ignored ones) on the branch that is checked out. */
export const committed = (files) => (w) => {
  for (const [rel, content] of Object.entries(files)) {
    write(w.project, rel, content)
    git(w.project, 'add', '-f', '--', rel)
  }
  git(w.project, 'commit', '-qm', `adds ${Object.keys(files).join(' ')}`, '--', ...Object.keys(files))
}

/**
 * A commit made of `base` plus `files` minus `remove`, under the branch `name`.
 * It is built with an index of its own: the work tree and the index of the project stay as they are.
 */
export const revision = (name, files = {}, { remove = [], base = 'HEAD' } = {}) => (w) => {
  const index = path.join(w.dir, `index-${name.replace(/\W/g, '-')}`)
  const env = { ...process.env, GIT_INDEX_FILE: index }
  const run = (args, input) => execFileSync('git', args, { cwd: w.project, env, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim()
  run(['read-tree', base])
  if (remove.length) run(['update-index', '--force-remove', '--', ...remove])
  for (const [rel, content] of Object.entries(files)) {
    const blob = run(['hash-object', '-w', '--stdin'], content)
    run(['update-index', '--add', '--replace', '--cacheinfo', `100644,${blob},${rel}`])
  }
  const id = run(['commit-tree', run(['write-tree']), '-p', base, '-m', `only on ${name}`])
  run(['update-ref', `refs/heads/${name}`, id])
  fs.rmSync(index, { force: true })
}

/**
 * origin/main (or origin/BRANCH) gets a commit with these files, made by another clone, and the
 * project fetches it. main tracks origin/main.
 */
export const origin = (files = {}, { remove = [], branch = 'main', fetched = true } = {}) => (w) => {
  const other = path.join(w.dir, `clone-${branch}`)
  git(w.dir, 'clone', '-q', '--template=', 'remote.git', `clone-${branch}`)
  git(other, 'config', 'core.autocrlf', 'false')
  if (branch !== 'main') git(other, 'checkout', '-q', '-b', branch)
  if (remove.length) git(other, 'rm', '-q', '-r', '--', ...remove)
  for (const [rel, content] of Object.entries(files)) {
    write(other, rel, content)
    git(other, 'add', '-f', '--', rel)
  }
  git(other, 'commit', '-qm', `from another clone on ${branch}`)
  git(other, 'push', '-q', 'origin', branch)
  if (fetched) git(w.project, 'fetch', '-q')
  git(w.project, 'branch', '-q', '--set-upstream-to=origin/main', 'main')
}

/** A nested repository with a commit at rel. */
export const nestedRepo = (rel) => (w) => {
  const dir = path.join(w.project, rel)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '--template=', '--initial-branch=main')
  git(dir, 'config', 'core.autocrlf', 'false')
  write(dir, 'inner.txt', `committed in the nested repository ${rel}, never pushed\n`)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'unpushed')
  write(dir, 'loose.txt', `untracked in the nested repository ${rel}\n`)
}
