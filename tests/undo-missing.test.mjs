// Wider undo, part 3 "What is still missing": missing(set, host).
// The contract names the lists { files, refs } but not the form of their entries, so a path may be
// a string or { path }, and a ref a string or { ref }.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import * as product from '../src/keep.js'
import { cleanup, git, norm, runBash, write } from './helpers.mjs'
import { ask, at, bringBack, clean, commit, host, keep, make, rev, tagOnly } from './helpers3.mjs'

after(cleanup)

const T = { timeout: 60000 }
const RESET = 'git reset -q --hard HEAD~1'
const onFeature = [clean, (w) => git(w.project, 'checkout', '-q', 'feature')]

async function set(w, command, meta = {}) {
  const h = host(w)
  const verdict = await ask(w, h, command)
  assert.ok(['keep', 'ask'].includes(verdict.answer), `${command}\n${JSON.stringify(verdict)}`)
  const { id } = await keep(verdict, { command, cwd: w.project, at: at(), ...meta }, h)
  const one = (await product.kept(h)).find((s) => s.id === id)
  const still = async () => {
    assert.equal(typeof product.missing, 'function', 'src/keep.js exports no missing(set, host)')
    const m = await product.missing(one, h)
    return {
      files: m.files.map((f) => norm(f.path ?? f)).sort(),
      refs: m.refs.map((r) => r.ref ?? r).sort(),
    }
  }
  const run = async () => {
    const out = await runBash(w, command)
    assert.equal(out.code, 0, `${command}\n${out.stderr}`)
  }
  return { h, id, still, run, back: () => bringBack(id, h) }
}
const NOTHING = { files: [], refs: [] }
const inProject = (w, ...rels) => rels.map((r) => norm(path.join(w.project, r))).sort()

describe('part 3: files that are gone or different', { concurrency: 6 }, () => {
  it('nothing before the command, the files after it, nothing after bringing back', T, async () => {
    const w = await make()
    const s = await set(w, 'rm -rf notes todo.txt')
    assert.deepEqual(await s.still(), NOTHING)
    await s.run()
    assert.deepEqual(await s.still(), { files: inProject(w, 'notes/a.md', 'notes/b.md', 'notes/deep/c.md', 'todo.txt'), refs: [] })
    await s.back()
    assert.deepEqual(await s.still(), NOTHING)
  })

  it('a file with different content counts', T, async () => {
    const w = await make()
    const s = await set(w, 'rm todo.txt .env')
    write(w.project, 'todo.txt', 'different\n')
    assert.deepEqual(await s.still(), { files: inProject(w, 'todo.txt'), refs: [] })
  })

  it('with a time in turn that is later than the files, they are old and listed', T, async () => {
    const w = await make()
    const s = await set(w, 'rm todo.txt', { turn: Date.now() + 60000 })
    await s.run()
    assert.deepEqual(await s.still(), { files: inProject(w, 'todo.txt'), refs: [] })
  })
})

describe('part 3: branches and tags whose commit is not safe now', { concurrency: 6 }, () => {
  for (const [command, setup, ref] of [
    ['git branch -q -D feature', [], 'refs/heads/feature'],
    ['git tag -d v1', [tagOnly('v1')], 'refs/tags/v1'],
    [RESET, onFeature, 'refs/heads/feature'],
    ['git branch -f feature merged', [], 'refs/heads/feature'],
  ]) {
    it(command, T, async () => {
      const w = await make(setup)
      const s = await set(w, command)
      assert.deepEqual((await s.still()).refs, [], 'before the command')
      await s.run()
      assert.deepEqual((await s.still()).refs, [ref])
      await s.back()
      assert.deepEqual((await s.still()).refs, [], 'after bringing back')
    })
  }

  for (const [what, rescue] of [
    ['another branch has it', (w, id) => git(w.project, 'branch', 'rescue', id)],
    ['a tag has it', (w, id) => git(w.project, 'tag', 'rescue', id)],
    ['a remote branch has it', (w, id) => git(w.project, 'push', '-q', 'origin', `${id}:refs/heads/rescue`)],
  ]) {
    it(`not missing once ${what}`, T, async () => {
      const w = await make()
      const id = rev(w.project, 'feature')
      const s = await set(w, 'git branch -q -D feature')
      await s.run()
      rescue(w, id)
      assert.deepEqual(await s.still(), NOTHING)
    })
  }

  for (const [what, hold] of [
    ['a stash', (w, id) => {
      git(w.project, 'checkout', '-q', '--detach', id)
      write(w.project, 'tracked.txt', 'on top of it\n')
      git(w.project, 'stash', 'push', '-q')
      git(w.project, 'checkout', '-q', 'main')
    }],
    ['a checkout without a branch', (w, id) => git(w.project, 'checkout', '-q', '--detach', id)],
  ]) {
    it(`still missing while only ${what} has it`, T, async () => {
      const w = await make(clean)
      const id = rev(w.project, 'feature')
      const s = await set(w, 'git branch -q -D feature')
      await s.run()
      hold(w, id)
      assert.deepEqual((await s.still()).refs, ['refs/heads/feature'])
    })
  }

  it('after beside, the commit is safe under -agf-kept', T, async () => {
    const w = await make(onFeature)
    const s = await set(w, RESET)
    await s.run()
    commit(w.project, 'newer.txt')
    await s.back()
    assert.deepEqual(await s.still(), NOTHING)
  })
})

describe('part 3: stashes that are not in the list', { concurrency: 6 }, () => {
  for (const [command, refs] of [
    ['git stash drop -q', ['stash@{0}']],
    ['git stash clear', ['stash@{0}', 'stash@{1}']],
  ]) {
    it(command, T, async () => {
      const w = await make()
      const s = await set(w, command)
      assert.deepEqual(await s.still(), NOTHING)
      await s.run()
      assert.deepEqual(await s.still(), { files: [], refs })
      await s.back()
      assert.deepEqual(await s.still(), NOTHING)
    })
  }

  it('a new stash in front does not make the kept one missing', T, async () => {
    const w = await make()
    const s = await set(w, 'git stash drop -q')
    write(w.project, 'tracked.txt', 'a newer stash\n')
    git(w.project, 'stash', 'push', '-q')
    assert.deepEqual(await s.still(), NOTHING)
  })
})
