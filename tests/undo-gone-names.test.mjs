// Wider undo, part 1 (safe commits, names judged together) and part 2 "Names that go".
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

describe('part 2: tags that go', { concurrency: 6 }, () => {
  for (const [command, setup, refs] of [
    ['git tag -d v1', [tagOnly('v1')], ['refs/tags/v1']],
    ['git tag --delete v1', [tagOnly('v1')], ['refs/tags/v1']],
    ['git tag -d v1 v2', [tagOnly('v1'), tagOnly('v2')], ['refs/tags/v1', 'refs/tags/v2']],
    ['git tag -d release/1.0', [tagOnly('release/1.0')], ['refs/tags/release/1.0']],
    ['git tag -d "wersja-ą"', [tagOnly('wersja-ą')], ['refs/tags/wersja-ą']],
    ['git update-ref -d refs/tags/v1', [tagOnly('v1')], ['refs/tags/v1']],
    ['git update-ref -d refs/heads/feature', [], [feature]],
    ['git update-ref -d refs/heads/feature feature', [], [feature]],
    ['for t in v1 v2; do git tag -d "$t"; done', [tagOnly('v1'), tagOnly('v2')], ['refs/tags/v1', 'refs/tags/v2']],
    ['cd src && git tag -d v1', [tagOnly('v1')], ['refs/tags/v1']],
    ['git -C @PROJECT@ tag -d v1', [tagOnly('v1')], ['refs/tags/v1']],
  ]) {
    it(`keep: ${command}`, T, async () => {
      await losing(await make(setup), command, { refs: refs.map(gone), loses: { refs } })
    })
  }

  it('an annotated tag whose commit is unsafe comes back with its text (part 6 names only the safe case as a limit)', T, async () => {
    const w = await make(tagOnly('v1', '-a', '-m', 'the text of the tag'))
    const object = rev(w.project, 'refs/tags/v1')
    await losing(w, 'git tag -d v1', { refs: [{ ref: 'refs/tags/v1', id: undefined }], loses: { refs: ['refs/tags/v1'] } })
    assert.equal(rev(w.project, 'refs/tags/v1'), object, 'the annotated tag is not the same object')
  })
})

describe('part 1: names are judged together', { concurrency: 6 }, () => {
  for (const [command, setup, loses] of [
    ['git branch -D a b', twins, ['refs/heads/a', 'refs/heads/b']],
    ['git branch -q -D a && git branch -q -D b', twins, ['refs/heads/a', 'refs/heads/b']],
    ['git branch -q -D a; git branch -q -D b', twins, ['refs/heads/a', 'refs/heads/b']],
    ['git branch -D feature && git tag -d keeper', [taggedFeature], [feature, 'refs/tags/keeper']],
    ['git tag -d keeper; git branch -D feature', [taggedFeature], [feature, 'refs/tags/keeper']],
    ['git tag -d v1 v2', [tagOnly('v1'), (w) => git(w.project, 'tag', 'v2', 'v1')], ['refs/tags/v1', 'refs/tags/v2']],
    ['git update-ref -d refs/heads/a && git update-ref -d refs/heads/b', twins, ['refs/heads/a', 'refs/heads/b']],
    ['git branch -f feature main && git tag -d keeper', [taggedFeature], [feature, 'refs/tags/keeper']],
    ['git tag -f keeper main && git branch -D feature', [taggedFeature], [feature, 'refs/tags/keeper']],
  ]) {
    it(`keep: ${command}`, T, async () => {
      await losing(await make(setup), command, { loses: { refs: loses } })
    })
  }

  it('two branches with their own commits deleted at once', T, async () => {
    const w = await make(side('a'), side('b'))
    const refs = ['refs/heads/a', 'refs/heads/b']
    await losing(w, 'git branch -D a b', { refs: refs.map(gone), loses: { refs } })
  })

  it('the trial that started it: git reset --hard HEAD~3 && git tag -d old', T, async () => {
    const w = await make(clean, ahead(3), (w) => git(w.project, 'tag', 'old'))
    const { result } = await losing(w, 'git reset -q --hard HEAD~3 && git tag -d old', {
      refs: [{ ref: 'refs/heads/main', moved: true }, gone('refs/tags/old')],
      loses: { refs: ['refs/heads/main', 'refs/tags/old'] },
    })
    for (const i of [1, 2, 3]) assert.ok(fs.existsSync(path.join(w.project, `ahead${i}.txt`)), `${JSON.stringify(result)}: files did not follow`)
  })

  it('git tag -d old && git reset --hard HEAD~3, the other order', T, async () => {
    const w = await make(clean, ahead(3), (w) => git(w.project, 'tag', 'old'))
    await losing(w, 'git tag -d old && git reset -q --hard HEAD~3', {
      refs: [{ ref: 'refs/heads/main', moved: true }, gone('refs/tags/old')],
      loses: { refs: ['refs/heads/main', 'refs/tags/old'] },
    })
  })

  // each half alone loses nothing
  for (const [command, setup] of [
    ['git tag -d old', [clean, ahead(3), (w) => git(w.project, 'tag', 'old')]],
    ['git reset -q --hard HEAD~3', [clean, ahead(3), (w) => git(w.project, 'tag', 'old')]],
    ['git branch -D a', twins],
    ['git branch -D b', twins],
    ['git branch -D feature', [taggedFeature]],
    ['git tag -d keeper', [taggedFeature]],
    ['git tag -d v1', [(w) => git(w.project, 'tag', 'v1', 'main')]],
    ['git tag -d v1 v2', [(w) => git(w.project, 'tag', 'v1', 'main'), (w) => git(w.project, 'tag', 'v2', 'merged')]],
    ['git update-ref -d refs/heads/merged', []],
    ['git update-ref -d refs/tags/v1', [(w) => git(w.project, 'tag', 'v1', 'merged')]],
    ['git branch -D a b', [(w) => git(w.project, 'branch', 'a', 'main'), (w) => git(w.project, 'branch', 'b', 'merged')]],
    ['git branch -D feature', [(w) => git(w.project, 'push', '-q', 'origin', 'feature')]],
    ['git tag -d v1', [tagOnly('v1'), (w) => git(w.project, 'push', '-q', 'origin', 'v1:refs/heads/holds-v1')]],
    ['git tag -d v1 || true', []],
  ]) {
    it(`pass: ${command} [${setup.length}]`, T, async () => {
      await silent(await make(setup), command)
    })
  }
})
