// Wider undo, part 2 "Stashes".
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { cleanup, git } from './helpers.mjs'
import { ask, clean, host, losing, make, rev, silent, stashes } from './helpers3.mjs'

after(cleanup)

const T = { timeout: 60000 }
/** Three stashes; the template has two. */
const three = (w) => {
  fs.appendFileSync(path.join(w.project, 'docs', 'guide.md'), 'third stash\n')
  git(w.project, 'stash', 'push', '-q', '--', 'docs/guide.md')
}
const x = (w) => fs.writeFileSync(path.join(w.project, 'x'), 'x exists\n')

describe('part 2: a second drop after an earlier drop, clear or pop keeps every stash', { concurrency: 6 }, () => {
  for (const [command, setup, count] of [
    ['git stash drop -q && git stash drop -q', [three], 2],
    ['git stash drop -q; git stash drop -q', [three], 2],
    ['git stash drop -q "stash@{0}" && git stash drop -q "stash@{0}"', [three], 2],
    ['git stash drop -q "stash@{1}" && git stash drop -q "stash@{1}"', [three], 2],
    ['git stash drop -q\ngit stash drop -q\ngit stash drop -q', [three], 3],
    ['git stash pop -q && git stash drop -q', [clean, three], 2],
    ['for i in 1 2; do git stash drop -q; done', [three], 2],
  ]) {
    it(command, T, async () => {
      const w = await make(setup)
      await losing(w, command, { refs: [{ ref: 'stash@{0}' }, { ref: 'stash@{1}' }, { ref: 'stash@{2}' }], loses: { stashes: count } })
    })
  }
})

describe('part 2: an earlier git stash may or may not have run', { concurrency: 6 }, () => {
  for (const [command, setup, count] of [
    // x does not exist: the drop hits the old stash@{0}
    ['test -f x && git stash -q; git stash drop -q', [], 1],
    // x exists: the new stash is made and dropped at once; the changes go with it
    ['test -f x && git stash -q; git stash drop -q', [x], 0],
    ['test -f x && git stash -q; git stash drop -q "stash@{1}"', [x], 1],
    ['test -f x || git stash -q; git stash drop -q "stash@{1}"', [], 1],
    ['if test -f x; then git stash -q; fi; git stash drop -q "stash@{1}"', [x], 1],
  ]) {
    it(`${command} [${setup.length ? 'x exists' : 'no x'}]`, T, async () => {
      const w = await make(setup)
      // where the new stash is dropped at once, the changes of the work tree are gone with it
      const changed = count === 0 ? { files: ['project/changed.txt', 'project/src/changed.js'] } : {}
      await losing(w, command, { refs: [{ ref: 'stash@{0}' }, { ref: 'stash@{1}' }], loses: { stashes: count, ...changed } })
    })
  }
})

describe('part 2: git reflog destroys stashes: ask safety-net holds every stash', { concurrency: 6 }, () => {
  for (const [command, count] of [
    ['git reflog expire --expire=now --all', 3],
    ['git reflog expire --expire=now refs/stash --all', 3],
    ['git reflog delete "stash@{1}"', 1],
    ['git reflog delete "stash@{0}"', 1],
    ['git reflog expire --expire=now --all && git gc -q --prune=now', 3],
  ]) {
    it(command, T, async () => {
      const w = await make(three)
      await losing(w, command, {
        answer: 'ask:safety-net', loses: { stashes: count },
        refs: [{ ref: 'stash@{0}' }, { ref: 'stash@{1}' }, { ref: 'stash@{2}' }],
      })
    })
  }

  it('the refs carry the commit of each stash', T, async () => {
    const w = await make(three)
    const before = stashes(w.project)
    const verdict = await ask(w, host(w), 'git reflog delete "stash@{2}"')
    assert.equal(verdict.answer, 'ask', JSON.stringify(verdict))
    for (const i of [0, 1, 2]) {
      assert.equal(verdict.refs.find((r) => r.ref === `stash@{${i}}`)?.id, before[i], JSON.stringify(verdict))
    }
    assert.equal(rev(w.project, 'stash@{0}'), before[0])
  })
})

describe('part 2: stash commands that lose nothing pass', { concurrency: 6 }, () => {
  for (const [command, setup] of [
    ['git stash list', []],
    ['git stash show -p "stash@{1}" > /dev/null', []],
    ['git stash apply -q', [clean]],
    ['git stash -q', []],
    ['git stash -q; git stash -q || true', []],
    ['git reflog', []],
    ['git reflog show stash', []],
    ['git stash -q && git stash pop -q', []],
  ]) {
    it(command, T, async () => {
      await silent(await make(setup), command)
    })
  }
})
