// Wider undo, part 1: which commit is safe.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { cleanup, git, runBash } from './helpers.mjs'
import {
  ahead, ask, assertRefs, at, bringBack, clean, commit, host, keep, losing, make, refNames, rev, side, silent,
  tagOnly, worktree, wt,
} from './helpers3.mjs'

after(cleanup)

const T = { timeout: 60000 }
const feature = 'refs/heads/feature'
const gone = (ref) => ({ ref })
/** a and b stand on the same commit, and nothing else holds it. */
const twins = [side('a'), (w) => git(w.project, 'branch', 'b', 'a')]
const taggedFeature = (w) => git(w.project, 'tag', 'keeper', 'feature')

describe('part 1: what does not make a commit safe', { concurrency: 6 }, () => {
  it('a stash does not', T, async () => {
    // the stash is made on top of the commit of "solo", so it contains that commit
    const w = await make(clean, (w) => git(w.project, 'checkout', '-q', '-b', 'solo'), (w) => commit(w.project, 'solo.txt'),
      (w) => fs.appendFileSync(path.join(w.project, 'tracked.txt'), 'more\n'), (w) => git(w.project, 'stash', 'push', '-q'),
      (w) => git(w.project, 'checkout', '-q', 'main'))
    await losing(w, 'git branch -D solo', { refs: [gone('refs/heads/solo')], loses: { refs: ['refs/heads/solo'] } })
  })

  it('a commit checked out without a branch does not', T, async () => {
    const w = await make(clean, (w) => git(w.project, 'checkout', '-q', '--detach', 'feature'))
    await losing(w, 'git branch -D feature', { refs: [gone(feature)], loses: { refs: [feature] } })
  })

  it('nor one checked out without a branch in another worktree', T, async () => {
    const w = await make((w) => git(w.project, 'worktree', 'add', '-q', '--detach', '../wt', 'feature'))
    await losing(w, 'git branch -D feature', { refs: [gone(feature)], loses: { refs: [feature] } })
  })

  it('nor do the names in refs/agf that AGF made for an earlier copy', T, async () => {
    const w = await make()
    const h = host(w)
    const id0 = rev(w.project, 'feature')
    const first = await ask(w, h, 'git branch -D feature')
    await keep(first, { command: 'git branch -D feature', cwd: w.project, at: at() }, h)
    const again = await ask(w, h, 'git branch -D feature')
    assert.equal(again.answer, 'keep', JSON.stringify(again))
    assertRefs('second look', again, w, [{ ref: feature, id: id0 }])
  })
})

describe('part 1: from a subfolder and from a worktree; repo is the main folder', { concurrency: 6 }, () => {
  for (const [command, setup, o] of [
    ['git branch -D feature', [], { cwd: (w) => path.join(w.project, 'src') }],
    ['git branch -D feature', [], { cwd: (w) => path.join(w.project, 'notes', 'deep') }],
    ['git branch -D feature', [worktree()], { cwd: wt }],
    ['git -C ../wt branch -D feature', [worktree()], {}],
    ['cd ../wt/src && git branch -D feature', [worktree()], {}],
    ['git update-ref -d refs/heads/feature', [worktree()], { cwd: wt }],
  ]) {
    it(`keep: ${command} [${o.cwd ? 'other cwd' : 'project'}]`, T, async () => {
      await losing(await make(setup), command, { refs: [gone(feature)], loses: { refs: [feature] }, ...o })
    })
  }

  it('git worktree remove ../wt && git branch -D wtb', T, async () => {
    const w = await make(clean, worktree(), (w) => commit(wt(w), 'in-wt.txt'))
    await losing(w, 'git worktree remove ../wt && git branch -D wtb', { refs: [gone('refs/heads/wtb')], loses: { refs: ['refs/heads/wtb'] }, noGitLink: true })
  })
})

describe('first contract part 3: keep protects the commit from git own cleanup', { concurrency: 4 }, () => {
  for (const [command, setup, ref] of [
    ['git tag -d v1', [tagOnly('v1')], 'refs/tags/v1'],
    ['git branch -f feature main', [], feature],
    ['git reset -q --hard HEAD~1', [clean, (w) => git(w.project, 'checkout', '-q', 'feature')], feature],
  ]) {
    it(command, T, async () => {
      const w = await make(setup)
      const h = host(w)
      const id0 = rev(w.project, ref)
      const verdict = await ask(w, h, command)
      assert.equal(verdict.answer, 'keep', JSON.stringify(verdict))
      const { id } = await keep(verdict, { command, cwd: w.project, at: at() }, h)
      assert.equal((await runBash(w, command)).code, 0)
      git(w.project, 'reflog', 'expire', '--expire=now', '--expire-unreachable=now', '--all')
      git(w.project, 'gc', '-q', '--prune=now')
      assert.equal(git(w.project, 'cat-file', '-t', id0).trim(), 'commit', 'git cleaned the kept commit away')
      const result = await bringBack(id, h)
      assert.deepEqual(result.failed, [], JSON.stringify(result))
      assert.ok(refNames(w.project).some((n) => n.name.startsWith(ref) && n.id === id0), JSON.stringify(result))
    })
  }
})

describe('part 5: names in text', () => {
  it('tags appear as "tag NAME", branches as "branch NAME"', T, async () => {
    const w = await make(tagOnly('v1'), side('solo'))
    const verdict = await ask(w, host(w), 'git tag -d v1; git branch -D solo')
    assert.equal(verdict.answer, 'keep', JSON.stringify(verdict))
    assert.match(verdict.text, /tag v1/)
    assert.match(verdict.text, /branch solo/)
    assert.doesNotMatch(verdict.text, /refs\/(tags|heads)/)
  })
})
