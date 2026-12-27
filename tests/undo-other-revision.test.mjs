// Wider undo, part 2 "Untracked files that another revision has".
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { cleanup, fwd, git, norm, walk, write } from './helpers.mjs'
import { ask, clean, commit, host, losing, make, read, remoteHas, silent } from './helpers3.mjs'

after(cleanup)

const T = { timeout: 90000 }
const THEIRS = { 'todo.txt': 'their todo\n', 'notes/a.md': 'their a\n', '.env': 'THEIRS=1\n' }
const origin = remoteHas(THEIRS)
const later = remoteHas({ 'todo.txt': 'their todo\n', 'my file.txt': 'their file with a space\n' }, false)
const rels = (...names) => names.map((n) => `project/${n}`)
const overwritten = (...names) => ({ files: rels(...names), loses: { files: rels(...names) } })
const listed = (w, verdict) => (verdict.files ?? []).map((f) => fwd(path.relative(w.project, f))).sort()

describe('part 2: REV can be read: exactly the files that REV has', { concurrency: 6 }, () => {
  for (const [command, o, names] of [
    ['git reset -q --hard origin/main', {}, ['.env', 'notes/a.md', 'todo.txt']],
    ['git checkout -q -f origin/main', {}, ['.env', 'notes/a.md', 'todo.txt']],
    ['git checkout -q origin/main -- .', {}, ['.env', 'notes/a.md', 'todo.txt']],
    ['git checkout origin/main -- todo.txt', {}, ['todo.txt']],
    ['git checkout -q origin/main -- notes', {}, ['notes/a.md']],
    ['cd src && git reset -q --hard origin/main', {}, ['.env', 'notes/a.md', 'todo.txt']],
    ['R=origin/main; git reset -q --hard "$R"', {}, ['.env', 'notes/a.md', 'todo.txt']],
  ]) {
    it(`keep exactly ${names.join(', ')}: ${command}`, T, async () => {
      const w = await make(clean, origin)
      const verdict = await ask(w, host(w), command)
      assert.equal(verdict.answer, 'keep', `${command}\n${JSON.stringify(verdict)}`)
      assert.deepEqual(listed(w, verdict), names, command)
      await losing(w, command, overwritten(...names))
    })
  }
})

describe('part 2 and the promise: other ways to write what another revision has', { concurrency: 6 }, () => {
  const branchHas = (w) => {
    git(w.project, 'checkout', '-q', '-b', 'brings')
    commit(w.project, 'todo.txt', 'their todo\n')
    git(w.project, 'checkout', '-q', 'main')
    write(w.project, 'todo.txt', 'mine, untracked\n')
  }
  for (const [command, why] of [
    ['git switch -q -f brings', 'first contract part 1: the promise'],
    ['git checkout -q -f brings', 'wider part 2: git checkout -f REV'],
    ['git reset -q --hard brings', 'wider part 2: git reset --hard REV'],
    ['git restore --source=brings todo.txt', 'first contract part 4: git restore PATHS'],
    ['git restore -s brings .', 'first contract part 4: git restore PATHS'],
    ['git restore -s brings --staged --worktree -- todo.txt', 'first contract part 4: git restore PATHS'],
  ]) {
    it(`keep: ${command} (${why})`, T, async () => {
      await losing(await make(clean, branchHas), command, overwritten('todo.txt'))
    })
  }

  it('keep: REV has a file where an untracked folder stands (the promise, first contract part 1)', T, async () => {
    const w = await make(clean, remoteHas({ notes: 'notes is a file over there\n' }))
    await losing(w, 'git reset -q --hard origin/main', overwritten('notes/a.md', 'notes/b.md', 'notes/deep/c.md'))
  })

  it('keep: REV has a folder where an untracked file stands (the promise, first contract part 1)', T, async () => {
    const w = await make(clean, remoteHas({ 'todo.txt/inner.txt': 'todo.txt is a folder over there\n' }))
    await losing(w, 'git reset -q --hard origin/main', overwritten('todo.txt'))
  })

  it('keep: names with spaces and non-ASCII letters', T, async () => {
    const name = 'zażółć gęślą jaźń.txt'
    const w = await make(clean, remoteHas({ [name]: 'theirs\n', 'my file.txt': 'theirs too\n' }),
      (x) => write(x.project, name, 'mine\n'))
    await losing(w, 'git reset -q --hard origin/main', overwritten(name, 'my file.txt'))
  })
})
