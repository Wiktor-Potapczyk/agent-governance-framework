// Helpers of the people-*.test.mjs files. Nothing here knows how the product works inside.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { git } from './helpers.mjs'
import { answer, put } from './story.mjs'

export const rev = (dir, name) => git(dir, 'rev-parse', '--verify', `${name}^{commit}`).trim()
export const has = (dir, ref) => {
  try {
    git(dir, 'show-ref', '--verify', '-q', ref)
    return true
  } catch {
    return false
  }
}
/** Every branch and tag with its commit, sorted. */
export const names = (dir) =>
  git(dir, 'for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/tags').split('\n').filter(Boolean)
    .map((n) => `${n} ${rev(dir, n)}`).sort()
export const stashes = (dir) => git(dir, 'stash', 'list', '--format=%H').split('\n').filter(Boolean)
export const beside = (dir) => git(dir, 'for-each-ref', '--format=%(refname)').split('\n').filter((n) => n.includes('agf-kept') && !n.startsWith('refs/agf/'))

/** A commit that nothing holds yet: same tree as `base`, so no file changes. */
export const commit = (dir, base = 'HEAD', message = 'lonely') =>
  git(dir, 'commit-tree', `${base}^{tree}`, '-p', base, '-m', message).trim()

/** A branch with a commit of its own, not checked out. Returns the commit. */
export function lone(w, name = 'lone', base = 'main') {
  const id = commit(w.project, base, `on ${name}`)
  git(w.project, 'branch', name, id)
  return id
}

/** A real commit with one file on the branch that is checked out (not pushed). */
export function commitFile(w, rel, content, dir = w.project) {
  const file = path.join(dir, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  const then = new Date(Date.now() - 3600_000)
  fs.utimesSync(file, then, then)
  git(dir, 'add', '-f', '--', rel)
  git(dir, 'commit', '-qm', `add ${rel}`, '--', rel)
  return rev(dir, 'HEAD')
}

/** Puts the two uncommitted changes of the template away, so that a command loses names only. */
export const clean = (w) => git(w.project, 'checkout', '-q', '--', 'changed.txt', 'src/changed.js')

/** A branch off main that tracks `rel` with `content`; main stays checked out. */
export function branchWith(w, name, rel, content) {
  git(w.project, 'checkout', '-q', '-b', name)
  fs.rmSync(path.join(w.project, rel), { force: true })
  const id = commitFile(w, rel, content)
  git(w.project, 'checkout', '-q', 'main')
  return id
}

export const listed = async (s) => (await s.agf()).text

/** The clock of the session stands still from now on. */
export function freeze(s) {
  const at = Date.now() + s.offset
  s.now = () => at
}

export async function ran(s, command, options) {
  const call = await s.bash(command, options)
  assert.ok(call.ran, `"${command}" did not run: ${call.decision} ${call.reason ?? ''} ${call.denied ?? ''}. Hook failures: ${s.why()}`)
  return call
}

export { answer, put }
