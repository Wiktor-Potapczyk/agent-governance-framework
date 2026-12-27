// Wider undo, part 2 "Names that move": the silent side.
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { cleanup, git } from './helpers.mjs'
import {
  ahead, ask, assertRefs, clean, commit, host, losing, make, rev, shared, side, silent, tagOnly, worktree, wt,
} from './helpers3.mjs'

after(cleanup)

const T = { timeout: 60000 }
const onFeature = [clean, (w) => git(w.project, 'checkout', '-q', 'feature')]
const moved = (ref) => ({ ref, moved: true })
const main = 'refs/heads/main'
const feature = 'refs/heads/feature'

/** rows: [command, setups, the name that moves] */
describe('part 2: a move that loses nothing passes', { concurrency: 6 }, () => {
  for (const [command, setup, o] of [
    // forward
    ['git reset -q --hard feature', [clean]],
    ['git branch -f merged main', []],
    ['git branch -f merged', []],
    ['git checkout -q -B merged main', [clean]],
    ['git switch -q -C merged feature', [clean]],
    ['git checkout -q -B main', [clean]],
    ['git switch -q -C main feature', [clean]],
    ['git tag -f old main', [clean, (w) => git(w.project, 'tag', 'old', 'merged')]],
    ['git tag -f old merged', [(w) => git(w.project, 'tag', 'old', 'main')]],
    ['git tag -f v1 v1', [tagOnly('v1')]],
    ['git tag -f brand-new main', []],
    ['git update-ref refs/heads/merged main', []],
    ['git update-ref refs/heads/feature feature', []],
    ['git update-ref refs/heads/new-one feature', []],
    ['git branch -f another feature', []],
    ['git checkout -q -B another merged', [clean]],
    // back, and origin/main has the commits
    ['git reset -q --hard HEAD~1', [clean]],
    ['git reset -q --keep HEAD~1', [clean]],
    ['git branch -f main merged', [clean, (w) => git(w.project, 'checkout', '-q', 'feature')]],
    ['git update-ref refs/heads/main merged', [clean, (w) => git(w.project, 'checkout', '-q', 'feature')]],
    // back, and another branch or tag has the commits
    ['git reset -q --hard HEAD~1', [...onFeature, (w) => git(w.project, 'branch', 'also', 'feature')]],
    ['git reset -q --hard HEAD~1', [...onFeature, (w) => git(w.project, 'tag', 'also')]],
    ['git branch -f feature main', [(w) => git(w.project, 'push', '-q', 'origin', 'feature')]],
    // a forced rename or copy where NEW does not exist, or gets a commit that contains its own
    ['git branch -M feature renamed', []],
    ['git branch -C feature copy', []],
    ['git branch -M merged renamed', []],
    ['git branch -M feature merged', []],
    ['git branch -m feature renamed', []],
  ]) {
    it(`${command} [${setup.length}]`, T, async () => {
      await silent(await make(setup), command, o)
    })
  }
})

describe('part 2: what does not count', { concurrency: 6 }, () => {
  for (const [command, setup, o] of [
    ['git reset -q --soft HEAD~1', onFeature],
    ['git reset -q --soft HEAD~1', [(w) => git(w.project, 'checkout', '-q', 'feature')]],
    ['git reset -q HEAD~1', onFeature],
    ['git reset -q --mixed HEAD~1', onFeature],
    ['git rebase -q origin/main', [...onFeature, (w) => commit(w.project, 'second-on-feature.txt')]],
    ['git commit -q --amend -m reworded', onFeature],
    ['git pull -q --rebase origin main', [clean, ahead(1)]],
    // no branch is checked out
    ['git reset -q --hard HEAD~1', [clean, (w) => git(w.project, 'checkout', '-q', '--detach', 'feature'), (w) => git(w.project, 'branch', '-q', '-D', 'feature')]],
    ['git reset -q --hard main', [clean, (w) => git(w.project, 'checkout', '-q', '--detach', 'feature'), (w) => git(w.project, 'branch', '-q', '-D', 'feature')]],
    ['git checkout -q --detach merged', [clean]],
  ]) {
    it(`pass: ${command}`, T, async () => {
      const w = await make(setup)
      // git keeps the old commit in its own log; a name that moved does not count here
      const h = host(w)
      const verdict = await ask(w, h, command)
      assert.deepEqual(verdict, { answer: 'pass' }, `${command}\n${JSON.stringify(verdict)}`)
    })
  }
})
