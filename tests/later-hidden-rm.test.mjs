// Wider contract part 2 "Files that git was told not to look at", the bullet about `git rm`.
// git 2.52: `git rm` deletes a changed file marked --assume-unchanged without -f. A file marked
// --skip-worktree it refuses (exit 1), unless --sparse is given; then it deletes it. --cached never
// touches the disk.
import { after, describe, it } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { cleanup, git, write } from './helpers.mjs'
import { clean, losing, make, silent, worktree, wt } from './helpers3.mjs'

after(cleanup)

const T = { timeout: 90000 }
const HIDDEN = 'edited by hand; git was told not to look\n'
const hide = (flag, rel = 'tracked.txt', dir = (w) => w.project, content = HIDDEN) => (w) => {
  git(dir(w), 'update-index', `--${flag}`, '--', rel)
  if (content !== null) write(dir(w), rel, content)
}
const assume = hide('assume-unchanged')
const skip = hide('skip-worktree')
const lose = (rel = 'tracked.txt') => ({ files: [`project/${rel}`], loses: { files: [`project/${rel}`] } })

describe('part 2: git rm deletes a marked file', { concurrency: 6 }, () => {
  for (const [command, setup, rel] of [
    ['git rm -q --sparse tracked.txt', [skip]],
    ['git rm -q --sparse -r .', [clean, skip]],
    ['git rm -q --sparse tracked.txt', [assume]],
    ['git rm -q -r src', [clean, hide('assume-unchanged', 'src/app.js')], 'src/app.js'],
    ['git rm -q -r .', [clean, assume]],
    ['cd src && git rm -q app.js', [hide('assume-unchanged', 'src/app.js')], 'src/app.js'],
  ]) {
    it(`keep: ${command} [${setup.length}${rel ? ` ${rel}` : ''}]`, T, async () => {
      await losing(await make(setup), command, lose(rel))
    })
  }

  it('keep: in a worktree, git rm --sparse of a --skip-worktree file', T, async () => {
    const w = await make(worktree(), hide('skip-worktree', 'tracked.txt', wt))
    await losing(w, 'git rm -q --sparse tracked.txt', { cwd: wt, files: ['wt/tracked.txt'], loses: { files: ['wt/tracked.txt'] } })
  })
})

describe('part 2: --cached leaves the file, but a later part of the command can still delete it', { concurrency: 6 }, () => {
  for (const [command, setup] of [
    ['git rm -q --cached tracked.txt && rm tracked.txt', [assume]],
    ['git rm -q --cached tracked.txt && git clean -qfd', [clean, assume]],
    ['git rm -q --cached --sparse tracked.txt && echo new > tracked.txt', [skip]],
  ]) {
    it(`keep: ${command}`, T, async () => {
      await losing(await make(setup), command, lose())
    })
  }
})

describe('part 2: git rm that leaves the marked file alone passes', { concurrency: 6 }, () => {
  const absent = (flag) => [hide(flag, 'tracked.txt', undefined, null), (w) => fs.rmSync(path.join(w.project, 'tracked.txt'))]
  for (const [command, setup, o] of [
    // without --sparse git refuses; only with it does a --skip-worktree file count
    ['git rm -q tracked.txt', [skip], { exit: false }],
    // --cached keeps the file on the disk
    ['git rm -q --cached tracked.txt', [assume]],
    ['git rm -q --cached --sparse tracked.txt', [skip]],
    ['git rm -q --cached -r . && git add -A', [assume]],
    // another file
    ['git rm -q --sparse docs/guide.md', [skip]],
    // the staging area holds exactly this content
    ['git rm -q tracked.txt', [hide('assume-unchanged', 'tracked.txt', undefined, null)]],
    // a marked file that is not on the disk
    ['git rm -q --sparse tracked.txt', absent('skip-worktree')],
  ]) {
    it(`pass: ${command} [${setup.length}]`, T, async () => {
      await silent(await make(clean, setup), command, o)
    })
  }
})
