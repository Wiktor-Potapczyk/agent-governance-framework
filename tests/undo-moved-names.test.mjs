// Wider undo, part 2 "Names that move" (and part 1, which commit is safe).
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
const table = (name, rows) => describe(name, { concurrency: 6 }, () => {
  for (const [command, setup, ref, o = {}] of rows) {
    it(`${command}: ${ref} moved`, T, async () => {
      await losing(await make(setup), command, { refs: [moved(ref)], loses: { refs: [ref] }, ...o })
    })
  }
})

table('part 2: git reset moves the branch that is checked out', [
  ['git reset -q --hard HEAD~1', onFeature, feature],
  ['git reset --hard -q HEAD^', onFeature, feature],
  ['git reset --hard origin/main', [clean, ahead(2)], main],
  ['git reset -q --hard @~1', [clean, ahead(1)], main],
  ['git reset -q --merge HEAD~1', onFeature, feature],
  ['git reset -q --keep HEAD~1', onFeature, feature],
  ['git reset -q --hard merged', onFeature, feature],
  ['R=HEAD~1; git reset -q --hard "$R"', onFeature, feature],
  ['git checkout -q feature && git reset -q --hard main', [clean], feature],
  ['git switch -q feature && git reset -q --hard HEAD~1', [clean], feature],
  ['git reset -q --hard HEAD~1 && git reset -q --hard HEAD~1', [clean, ahead(2)], main],
  ['git -C @PROJECT@ reset -q --hard HEAD~1', onFeature, feature, { cwd: (w) => w.outside }],
  ['cd src && git reset -q --hard HEAD~1', onFeature, feature],
  ["bash -c 'git reset -q --hard HEAD~1'", onFeature, feature],
])

table('part 2: a reset inside a worktree moves the branch of the worktree; repo is the main folder', [
  ['git reset -q --hard HEAD~1', [clean, worktree(), (w) => commit(wt(w), 'in-wt.txt')], 'refs/heads/wtb', { cwd: wt }],
  ['git -C ../wt reset -q --hard HEAD~1', [clean, worktree(), (w) => commit(wt(w), 'in-wt.txt')], 'refs/heads/wtb'],
  ['cd ../wt && git reset -q --keep HEAD~1', [clean, worktree(), (w) => commit(wt(w), 'in-wt.txt')], 'refs/heads/wtb'],
])

table('part 2: checkout -B and switch -C move NAME', [
  ['git checkout -q -B feature', [clean], feature],
  ['git checkout -q -B feature main', [], feature],
  ['git switch -q -C feature', [clean], feature],
  ['git switch -q -C feature main', [clean], feature],
  ['git switch -q -C feature merged', [clean], feature],
])

table('part 2: git branch -f moves NAME', [
  ['git branch -f feature', [], feature],
  ['git branch -f feature main', [], feature],
  ['git branch --force feature merged', [], feature],
])

table('part 2: a forced rename or copy onto a branch that exists moves NEW', [
  ['git branch -M merged feature', [], feature],
  ['git branch -C merged feature', [], feature],
  ['git branch -C main feature', [], feature],
  ['git branch -m -f merged feature', [], feature],
  ['git branch --move --force merged feature', [], feature],
  ['git branch -f -m merged feature', [], feature],
  ['git branch -c -f merged feature', [], feature],
  ['git branch --copy --force merged feature', [], feature],
  // without OLD, the branch that is checked out is OLD
  ['git branch -M feature', [clean, (w) => git(w.project, 'checkout', '-q', 'merged')], feature],
  ['git branch -C feature', [clean], feature],
])

table('part 2: git tag -f moves a tag that exists', [
  ['git tag -f v1', [tagOnly('v1')], 'refs/tags/v1'],
  ['git tag -f v1 main', [tagOnly('v1')], 'refs/tags/v1'],
  ['git tag --force v1 merged', [tagOnly('v1')], 'refs/tags/v1'],
  ['git tag -f -a -m again v1 main', [tagOnly('v1')], 'refs/tags/v1'],
  ['git tag -f -m again v1', [tagOnly('v1')], 'refs/tags/v1'],
  ['git tag -fa v1 -m "a new text" main', [tagOnly('v1')], 'refs/tags/v1'],
  ['git tag -f release/1.0 main', [tagOnly('release/1.0')], 'refs/tags/release/1.0'],
])

table('part 2: git update-ref moves a branch or tag', [
  ['git update-ref refs/heads/feature main', [], feature],
  ['git update-ref refs/heads/feature HEAD~1', [], feature],
  ['git update-ref -m "move it" refs/heads/feature main', [], feature],
  ['git update-ref refs/heads/feature main feature', [], feature],
  ['git update-ref refs/tags/v1 main', [tagOnly('v1')], 'refs/tags/v1'],
])

describe('part 2: a name that moves -s can create a signed tag', () => {
  it('git tag -f -s on a tag that alone holds a commit is kept (judge only: no key here)', T, async () => {
    const w = await shared('signed', tagOnly('v1'))
    const verdict = await ask(w, host(w), 'git tag -f -s -m signed v1 main')
    assert.equal(verdict.answer, 'keep', JSON.stringify(verdict))
    assertRefs('git tag -f -s', verdict, w, [{ ref: 'refs/tags/v1', id: rev(w.project, 'v1'), moved: true }])
  })
})

describe('part 2: moved and deleted in one command appears once, without moved', { concurrency: 4 }, () => {
  for (const [command, setup, ref] of [
    ['git branch -f feature main && git branch -q -D feature', [], feature],
    ['git tag -f v1 main && git tag -d v1', [tagOnly('v1')], 'refs/tags/v1'],
    ['git update-ref refs/heads/feature main && git update-ref -d refs/heads/feature', [], feature],
    ['git reset -q --hard HEAD~1 && git checkout -q main && git branch -q -D feature', onFeature, feature],
  ]) {
    it(command, T, async () => {
      await losing(await make(setup), command, { refs: [{ ref }], loses: { refs: [ref] } })
    })
  }
})

describe('part 2: after git fetch, REV is judged by what is known now', () => {
  it('git fetch && git reset --hard origin/main moves a branch that is ahead', T, async () => {
    await losing(await make(clean, ahead(1)), 'git fetch -q && git reset -q --hard origin/main',
      { refs: [moved(main)], loses: { refs: [main] } })
  })
})
