// Wider undo, part 2: other spellings of the listed commands, and several losses in one command.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { cleanup, git, write } from './helpers.mjs'
import { ahead, clean, losing, make, read, side, tagOnly, worktree, wt, commit } from './helpers3.mjs'

after(cleanup)

const T = { timeout: 90000 }
const FEATURE = 'refs/heads/feature'
const moved = (ref) => ({ ref, moved: true })

describe('part 2: long and joined spellings', { concurrency: 6 }, () => {
  for (const [command, setup] of [
    ['git switch -q --force-create feature main', [clean]],
    ['git switch -q --force-create=feature main', [clean]],
    ['git switch -q -Cfeature main', [clean]],
    ['git checkout -q -Bfeature main', [clean]],
    ['git checkout -qB feature merged', [clean]],
    ['git branch -qf feature main', []],
    ['git branch -Mf merged feature', []],
    ['git branch --force --quiet feature merged', []],
    ['git update-ref --no-deref refs/heads/feature main', []],
    ['git --no-pager branch -f feature main', []],
    ['git -c core.quotepath=false branch -f feature main', []],
    ['for b in feature; do git branch -f "$b" main; done', []],
    ['move() { git branch -f "$1" main; }; move feature', []],
  ]) {
    it(command, T, async () => {
      await losing(await make(setup), command, { refs: [moved(FEATURE)], loses: { refs: [FEATURE] } })
    })
  }
})

describe('several losses in one command come back together', { concurrency: 4 }, () => {
  it('a moved branch, a deleted branch, a deleted tag, dropped stashes and changed files', T, async () => {
    const w = await make(ahead(1), side('solo'), tagOnly('v1'))
    await losing(w, 'git reset -q --hard HEAD~1 && git branch -q -D solo && git tag -d v1 && git stash clear', {
      loses: {
        refs: ['refs/heads/main', 'refs/heads/solo', 'refs/tags/v1'],
        stashes: 2,
        files: ['project/changed.txt', 'project/src/changed.js'],
      },
    })
    assert.ok(fs.existsSync(path.join(w.project, 'ahead1.txt')))
  })

  it('a branch that is checked out in a worktree is reset while the main one is reset too', T, async () => {
    const w = await make(clean, ahead(1), worktree(), (x) => commit(wt(x), 'in-wt.txt'))
    await losing(w, 'git reset -q --hard HEAD~1 && git -C ../wt reset -q --hard HEAD~2', {
      loses: { refs: ['refs/heads/main', 'refs/heads/wtb'] },
    })
    assert.ok(fs.existsSync(path.join(wt(w), 'in-wt.txt')))
    assert.ok(fs.existsSync(path.join(w.project, 'ahead1.txt')))
  })

  it('a moved branch with a file name that has spaces and non-ASCII letters, changed on top', T, async () => {
    const name = 'docs/zmiany w pliku ą.txt'
    const w = await make(clean, (x) => commit(x.project, name, 'committed\n'), (x) => write(x.project, name, 'changed on top\n'))
    await losing(w, 'git reset -q --hard HEAD~1', {
      refs: [moved('refs/heads/main')],
      files: [`project/${name}`],
      loses: { refs: ['refs/heads/main'], files: [`project/${name}`] },
    })
    assert.equal(read(path.join(w.project, name)), 'changed on top\n')
    assert.equal(git(w.project, 'log', '-1', '--format=%s').trim(), `extra ${name}`)
  })
})
