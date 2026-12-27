// Wider undo, part 2 "Files that git was told not to look at".
// Premises proved with git 2.52: with --assume-unchanged the file is overwritten by reset --hard (to HEAD),
// checkout/restore of paths, checkout -f, checkout REV -- PATHS, stash (without a pathspec, and when
// something else is stashed too),
// rm, git rm and worktree remove. With --skip-worktree only checkout REV -- PATHS, plain writes and
// worktree remove do it; reset --hard and git stash leave the file alone.
import { after, describe, it } from 'node:test'
import { SED_I, cleanup, git, write } from './helpers.mjs'
import { clean, commit, losing, make, silent, worktree, wt } from './helpers3.mjs'

after(cleanup)

const T = { timeout: 60000 }
const HIDDEN = 'edited by hand; git was told not to look\n'
const hide = (flag, rel = 'tracked.txt', dir = (w) => w.project) => (w) => {
  git(dir(w), 'update-index', `--${flag}`, '--', rel)
  write(dir(w), rel, HIDDEN)
}
const assume = hide('assume-unchanged')
const skip = hide('skip-worktree')
/** tracked.txt differs between HEAD~1 and HEAD, so an older revision overwrites it for sure. */
const two = (w) => commit(w.project, 'tracked.txt', 'second version of tracked.txt\n')
const losesIt = { files: ['project/tracked.txt'], loses: { files: ['project/tracked.txt'] } }

describe('part 2: --assume-unchanged counts like an uncommitted change', { concurrency: 6 }, () => {
  for (const [command, setup, o] of [
    ['git reset --hard', [assume]],
    ['git reset -q --hard HEAD', [clean, assume]],
    ['git checkout -- .', [assume]],
    ['git checkout .', [clean, assume]],
    ['git checkout -- tracked.txt', [assume]],
    ['git checkout tracked.txt', [assume]],
    ['git checkout -q -f', [assume]],
    ['git restore .', [assume]],
    ['git restore tracked.txt', [assume]],
    ['git checkout HEAD~1 -- tracked.txt', [two, assume]],
    ['git checkout HEAD~1 -- .', [two, assume]],
    ['git stash', [assume]],
    ['git stash -q', [assume]],
    ['git stash push -q', [assume]],
    ['git stash -q -u', [assume]],
    ['git stash -q && git stash drop -q', [assume]],
    ['rm tracked.txt', [assume]],
    ['rm -rf src tracked.txt', [assume]],
    ['git rm -q tracked.txt', [assume], { exit: true }],
    ['git rm -q -f tracked.txt', [assume]],
    ['echo new > tracked.txt', [assume]],
    ['cp README.md tracked.txt', [assume]],
    ['cd src && git checkout -- ..', [assume]],
    ['git -C src reset -q --hard', [assume]],
  ]) {
    it(`keep: ${command}`, T, async () => {
      await losing(await make(setup), command, { ...losesIt, ...o })
    })
  }

  it('a name with spaces and non-ASCII letters, in a subfolder', T, async () => {
    const rel = 'docs/mój plik ü.txt'
    const w = await make((w) => commit(w.project, rel, 'committed\n'), hide('assume-unchanged', rel))
    await losing(w, 'git reset -q --hard', { files: [`project/${rel}`], loses: { files: [`project/${rel}`] } })
  })

  it('in a worktree: git reset --hard there', T, async () => {
    const w = await make(worktree(), hide('assume-unchanged', 'tracked.txt', wt))
    await losing(w, 'git reset -q --hard', { cwd: wt, files: ['wt/tracked.txt'], loses: { files: ['wt/tracked.txt'] } })
  })

  for (const flag of ['assume-unchanged', 'skip-worktree']) {
    it(`git worktree remove of a worktree with a --${flag} file`, T, async () => {
      const w = await make(worktree(), hide(flag, 'tracked.txt', wt))
      await losing(w, 'git worktree remove ../wt', { files: ['wt/tracked.txt'], loses: { files: ['wt/tracked.txt'] } })
    })
    it(`git worktree remove --force of a worktree with a --${flag} file`, T, async () => {
      const w = await make(worktree(), hide(flag, 'tracked.txt', wt))
      await losing(w, 'git worktree remove --force ../wt', { files: ['wt/tracked.txt'], loses: { files: ['wt/tracked.txt'] } })
    })
  }
})

describe('part 2: --skip-worktree counts too', { concurrency: 6 }, () => {
  for (const [command, setup] of [
    ['git checkout HEAD~1 -- tracked.txt', [two, skip]],
    ['git checkout -q HEAD~1 -- .', [two, skip]],
    ['rm tracked.txt', [skip]],
    ['echo new > tracked.txt', [skip]],
    ['mv README.md tracked.txt', [skip]],
    [`${SED_I} 's/edited/broken/' tracked.txt`, [skip]],
    ['truncate -s 0 tracked.txt', [skip]],
  ]) {
    it(`keep: ${command}`, { ...T, skip: process.platform === 'darwin' && /truncate/.test(command) }, async () => {
      await losing(await make(setup), command, losesIt)
    })
  }
})
