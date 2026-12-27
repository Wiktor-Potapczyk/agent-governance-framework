// Wider undo, part 2 "Files that git was told not to look at": the silent side.
// Premises proved with git 2.52: with --assume-unchanged the file is overwritten by reset --hard (to HEAD),
// checkout/restore of paths, checkout -f, checkout REV -- PATHS, stash (without a pathspec, and when
// something else is stashed too),
// rm, git rm and worktree remove. With --skip-worktree only checkout REV -- PATHS, plain writes and
// worktree remove do it; reset --hard and git stash leave the file alone.
import { after, describe, it } from 'node:test'
import { cleanup, git, write } from './helpers.mjs'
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

describe('part 2: commands of the same form that leave the hidden file alone pass', { concurrency: 6 }, () => {
  for (const flag of ['assume-unchanged', 'skip-worktree']) {
    const h = hide(flag)
    for (const [command, setup] of [
      ['git checkout -- README.md', [h]],
      ['git restore docs', [h]],
      ['git checkout -- src/app.js docs/guide.md', [h]],
      ['git status', [h]],
      ['git add -A && git commit -qm all', [h]],
      ['rm -rf node_modules', [h]],
      ['git switch -q -c another', [h]],
    ]) {
      it(`pass: ${command} [${flag}]`, T, async () => {
        await silent(await make(clean, setup), command)
      })
    }
  }

  it('pass: git stash push -- another file (assume-unchanged)', T, async () => {
    await silent(await make(assume), 'git stash push -q -- changed.txt')
  })
})
