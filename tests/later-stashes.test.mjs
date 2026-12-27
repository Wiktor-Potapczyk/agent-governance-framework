// Wider contract part 2 "Stashes", and part 3 "A stash comes back once".
// git 2.52: `git stash` with nothing changed makes no stash and exits 0. After the last entry of the
// reflog of refs/stash is gone, `git stash list` is empty although refs/stash still names the commit,
// and `git stash store` of that same commit writes no new entry.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { cleanup, git, walk } from './helpers.mjs'
import { bringBack, clean, losing, make, read, silent, stashes } from './helpers3.mjs'

after(cleanup)

const T = { timeout: 90000 }
/** The template has two stashes. */
const S0 = { ref: 'stash@{0}' }
const S1 = { ref: 'stash@{1}' }
const one = (w) => void git(w.project, 'stash', 'drop', '-q')
const none = (w) => void git(w.project, 'stash', 'clear')
const CHANGED = ['project/changed.txt', 'project/src/changed.js']

/** "The list has as many entries as before the command", and a second bringBack changes nothing. */
async function asMany({ w, h, id, list }) {
  const now = stashes(w.project)
  assert.equal(now.length, list.length, `before ${list.length} stashes, after the undo ${now.length}`)
  assert.deepEqual([...now].sort(), [...list].sort(), 'other stashes than before')
  await bringBack(id, h)
  assert.deepEqual(stashes(w.project), now, 'the second bringBack changed the list')
}

describe('part 2: git stash on a clean project makes nothing, so the drop takes an older stash', { concurrency: 6 }, () => {
  for (const [command, refs] of [
    ['git stash -q && git stash drop -q', [S0]],
    ['git stash -q -- docs && git stash drop -q', [S0]],
    ['git stash -q && git stash drop -q "stash@{1}"', [S1]],
    ['cd src && git stash -q && git stash drop -q', [S0]],
  ]) {
    it(command, T, async () => {
      await asMany(await losing(await make(clean), command, { refs, loses: { stashes: 1 } }))
    })
  }

  it('git stash -q; git stash drop -q "stash@{1}"; git stash drop -q takes both', T, async () => {
    const w = await make(clean)
    await asMany(await losing(w, 'git stash -q; git stash drop -q "stash@{1}"; git stash drop -q',
      { refs: [S0, S1], loses: { stashes: 2 } }))
  })
})

describe('part 2: on a changed project the same command loses the changes', { concurrency: 6 }, () => {
  for (const command of ['git stash -q && git stash drop -q']) {
    it(`${command}: the changes come back and the list is as before`, T, async () => {
      // part 2: it keeps the uncommitted changes, and also stash@{0}
      await asMany(await losing(await make(), command, { refs: [S0], files: CHANGED, loses: { stashes: 0, files: CHANGED } }))
    })
  }

  it('stash@{1} after a git stash that made one is the old stash@{0}: both are kept', T, async () => {
    const w = await make()
    const { list, h, id } = await losing(w, 'git stash -q; git stash drop -q "stash@{1}"', { refs: [S0, S1], loses: { stashes: 1 } })
    // the new stash of the command stays; each old one is there once
    const now = stashes(w.project)
    for (const s of list) assert.equal(now.filter((x) => x === s).length, 1, `${s.slice(0, 8)} is there ${now.filter((x) => x === s).length} times`)
    await bringBack(id, h)
    assert.deepEqual(stashes(w.project), now)
  })
})

describe('part 2: git stash -a and -u followed by drop lose what they took', { concurrency: 4 }, () => {
  const U = ['project/todo.txt', 'project/my file.txt', 'project/notes/deep/c.md', 'project/src/scratch.js']
  const A = [...U, 'project/.env', 'project/data/db.sqlite', 'project/logs/app.log']
  for (const [command, files, cwd] of [
    ['git stash -q -u && git stash drop -q', U],
    ['git stash -q -a && git stash drop -q', A],
    ['cd src && git stash -q -u && git stash drop -q', U],
    ['git stash -q -a && git stash drop -q', A, 'docs'],
  ]) {
    it(`${command}${cwd ? ` [started in ${cwd}]` : ''}`, T, async () => {
      const o = { loses: { files }, files }
      if (cwd) o.cwd = (w) => path.join(w.project, cwd)
      const w = await make(clean)
      const { list, h, id } = await losing(w, command, o)
      // `git stash clear` also drops the two old ones; either way the list is as before
      await asMany({ w, h, id, list })
    })
  }

  it('git stash -u on a clean project with nothing untracked takes nothing: the drop takes stash@{0}', T, async () => {
    const tidy = (w) => void git(w.project, 'clean', '-qfdx')
    await asMany(await losing(await make(clean, tidy), 'git stash -q -u && git stash drop -q', { refs: [S0], loses: { stashes: 1 } }))
  })
})

describe('part 2: git reflog with exactly one stash', { concurrency: 6 }, () => {
  for (const command of [
    'git reflog delete "stash@{0}"',
    'git reflog delete --updateref --rewrite "stash@{0}"',
    'git reflog expire --expire=now --all',
    'git reflog expire --expire=now refs/stash',
  ]) {
    it(`${command}: the stash is in the list again, once`, T, async () => {
      const w = await make(one)
      assert.equal(stashes(w.project).length, 1, 'premise')
      await asMany(await losing(w, command, { answer: 'ask:safety-net', refs: [S0], loses: { stashes: 1 } }))
    })
  }
})

describe('part 2: after the undo the list has exactly as many entries as before', { concurrency: 6 }, () => {
  for (const [command, count] of [
    ['git stash drop -q "stash@{1}"', 1],
    ['git reflog delete "stash@{1}"', 1],
  ]) {
    it(command, T, async () => {
      const o = { loses: { stashes: count } }
      if (command.includes('reflog')) o.answer = 'ask:safety-net'
      await asMany(await losing(await make(clean), command, o))
    })
  }
})

describe('part 2: nothing is dropped, or there is nothing to drop: pass', { concurrency: 6 }, () => {
  for (const [command, setup] of [
    ['git stash -q -u && git stash pop -q', [clean]],
    ['git stash -q -a', []],
    ['git stash -q && git stash drop -q || true', [clean, none]],
    ['git reflog exists refs/stash', []],
    ['echo "git stash && git stash drop"', [clean]],
  ]) {
    it(command, T, async () => {
      await silent(await make(setup), command)
    })
  }
})
