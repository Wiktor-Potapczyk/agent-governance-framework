// Point 3: failed, the numbered names, a second call, and the names of refs.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { judge } from '../src/judge.js'
import { bringBack, keep, kept } from '../src/keep.js'
import { createNodeHost } from '../src/host-node.js'
import { cleanup, git, hostFor, norm, runBash, walk } from './helpers.mjs'
import { world } from './helpers2.mjs'

after(cleanup)

let clock = Date.UTC(2026, 1, 1)

async function copy(w, host, command) {
  const verdict = await judge({ tool: 'Bash', command, cwd: w.project, project: w.project }, host)
  assert.equal(verdict.answer, 'keep', `${command}\nexpected keep, got ${JSON.stringify(verdict)}`)
  const { id } = await keep(verdict, { command, cwd: w.project, at: (clock += 1000) }, host)
  return { id, verdict }
}
async function fresh(setup) {
  const w = await world(setup)
  return { w, host: hostFor(createNodeHost, w), todo: path.join(w.project, 'todo.txt') }
}
const read = (p) => fs.readFileSync(p, 'utf8')
const OLD = 'working file project/todo.txt\n'
const siblings = (p) => fs.readdirSync(path.dirname(p)).filter((n) => n.startsWith(path.basename(p))).sort()
const mentions = (list, p) => list.map(norm).includes(norm(p))

describe('numbered names', { concurrency: 6 }, () => {
  it('.agf-kept2 when other content has .agf-kept', { timeout: 90000 }, async () => {
    const { w, host, todo } = await fresh()
    const { id } = await copy(w, host, 'rm todo.txt')
    fs.writeFileSync(todo, 'newer\n')
    fs.writeFileSync(`${todo}.agf-kept`, 'somebody else\n')
    const result = await bringBack(id, host)
    assert.equal(result.beside.length, 1, JSON.stringify(result))
    assert.equal(norm(result.beside[0].as), norm(`${todo}.agf-kept2`))
    assert.equal(read(`${todo}.agf-kept2`), OLD)
    assert.equal(read(`${todo}.agf-kept`), 'somebody else\n')
    assert.equal(read(todo), 'newer\n')
  })

  it('.agf-kept3 when .agf-kept and .agf-kept2 hold other content', { timeout: 90000 }, async () => {
    const { w, host, todo } = await fresh()
    const { id } = await copy(w, host, 'rm todo.txt')
    fs.writeFileSync(todo, 'newer\n')
    fs.writeFileSync(`${todo}.agf-kept`, 'first other\n')
    fs.writeFileSync(`${todo}.agf-kept2`, 'second other\n')
    const result = await bringBack(id, host)
    assert.equal(norm(result.beside[0]?.as ?? '.'), norm(`${todo}.agf-kept3`), JSON.stringify(result))
    assert.equal(read(`${todo}.agf-kept3`), OLD)
    assert.equal(read(`${todo}.agf-kept`), 'first other\n')
    assert.equal(read(`${todo}.agf-kept2`), 'second other\n')
  })

  it('two copies of one path take .agf-kept and .agf-kept2', { timeout: 90000 }, async () => {
    const { w, host, todo } = await fresh()
    fs.writeFileSync(todo, 'version one\n')
    const one = await copy(w, host, 'rm todo.txt')
    fs.writeFileSync(todo, 'version two\n')
    const two = await copy(w, host, 'rm todo.txt')
    fs.writeFileSync(todo, 'version three\n')
    await bringBack(one.id, host)
    await bringBack(two.id, host)
    assert.equal(read(`${todo}.agf-kept`), 'version one\n')
    assert.equal(read(`${todo}.agf-kept2`), 'version two\n')
    assert.equal(read(todo), 'version three\n')
  })

  for (const taken of [false, true]) {
    const name = taken ? '.agf-kept2' : '.agf-kept'
    it(`the second call writes nothing new (copy stands at ${name})`, { timeout: 90000 }, async () => {
      const { w, host, todo } = await fresh()
      const { id } = await copy(w, host, 'rm todo.txt')
      fs.writeFileSync(todo, 'newer\n')
      if (taken) fs.writeFileSync(`${todo}.agf-kept`, 'somebody else\n')
      await bringBack(id, host)
      const old = new Date(Date.UTC(2020, 0, 1))
      fs.utimesSync(`${todo}${name}`, old, old)
      const names = siblings(todo)
      const second = await bringBack(id, host)
      assert.deepEqual(siblings(todo), names, 'a second copy was written')
      assert.equal(fs.statSync(`${todo}${name}`).mtimeMs, old.getTime(), 'the copy was written again')
      assert.equal(read(`${todo}${name}`), OLD)
      // "is reported": the list is not named, so beside (with that name) or same is accepted
      const beside = second.beside.find((b) => norm(b.path) === norm(todo))
      assert.ok(beside || mentions(second.same, todo), `the path is not reported: ${JSON.stringify(second)}`)
      if (beside) assert.equal(norm(beside.as), norm(`${todo}${name}`))
      assert.deepEqual([second.back, second.failed], [[], []])
    })
  }

  it('the content decides, not the size or the time', { timeout: 90000 }, async () => {
    const { w, host, todo } = await fresh()
    const env = path.join(w.project, '.env')
    const stamp = new Date(Date.UTC(2021, 0, 1))
    fs.utimesSync(todo, stamp, stamp)
    const { id } = await copy(w, host, 'rm todo.txt .env')
    const other = OLD.replace('working', 'changed')
    assert.equal(other.length, OLD.length)
    fs.writeFileSync(todo, other)
    fs.utimesSync(todo, stamp, stamp)
    fs.utimesSync(env, stamp, stamp) // same content, another time
    const result = await bringBack(id, host)
    assert.ok(mentions(result.same, env), JSON.stringify(result))
    assert.equal(result.beside.length, 1, JSON.stringify(result))
    assert.equal(read(`${todo}.agf-kept`), OLD)
    assert.ok(!fs.existsSync(`${env}.agf-kept`))
  })
})

describe('a file stands where a parent folder has to be', { concurrency: 6 }, () => {
  it('every path below it is failed, the rest comes back', { timeout: 90000 }, async () => {
    const { w, host, todo } = await fresh()
    const { id } = await copy(w, host, 'rm -rf notes todo.txt')
    await runBash(w, 'rm -rf notes todo.txt')
    const blocker = path.join(w.project, 'notes')
    fs.writeFileSync(blocker, 'now a file\n')
    const result = await bringBack(id, host)
    for (const rel of ['a.md', 'b.md', 'deep/c.md']) assert.ok(mentions(result.failed, path.join(blocker, rel)), `${rel}: ${JSON.stringify(result)}`)
    assert.equal(result.failed.length, 3)
    assert.deepEqual(result.back.map(norm), [norm(todo)])
    assert.deepEqual(result.beside, [])
    assert.equal(read(blocker), 'now a file\n')
    assert.deepEqual(fs.readdirSync(w.project).filter((n) => n.startsWith('notes')), ['notes'], 'something was added beside the blocking file')
  })

  it('only the part below the blocking file is failed', { timeout: 90000 }, async () => {
    const { w, host } = await fresh()
    const { id } = await copy(w, host, 'rm -rf notes')
    await runBash(w, 'rm -rf notes')
    fs.mkdirSync(path.join(w.project, 'notes'))
    fs.writeFileSync(path.join(w.project, 'notes', 'deep'), 'now a file\n')
    const result = await bringBack(id, host)
    assert.deepEqual(result.failed.map(norm), [norm(path.join(w.project, 'notes/deep/c.md'))], JSON.stringify(result))
    assert.equal(result.back.length, 2)
    assert.equal(read(path.join(w.project, 'notes', 'deep')), 'now a file\n')
  })
})

describe('names of refs', { concurrency: 6 }, () => {
  const tip = (w, ref) => git(w.project, 'rev-parse', ref).trim()
  const stashes = (w) => git(w.project, 'stash', 'list', '--format=%H').split('\n').filter(Boolean)

  it('a branch: full name in verdict, kept and the result', { timeout: 90000 }, async () => {
    const { w, host } = await fresh()
    const id0 = tip(w, 'feature')
    const { id, verdict } = await copy(w, host, 'git branch -D feature')
    assert.deepEqual(verdict.refs.map((r) => [r.ref, r.id]), [['refs/heads/feature', id0]])
    assert.deepEqual((await kept(host))[0].refs.map((r) => [r.ref, r.id]), [['refs/heads/feature', id0]])
    await runBash(w, 'git branch -D feature')
    const first = await bringBack(id, host)
    assert.ok(first.back.includes('refs/heads/feature'), JSON.stringify(first))
    const second = await bringBack(id, host)
    assert.ok(second.same.includes('refs/heads/feature'), JSON.stringify(second))
    assert.deepEqual([second.back, second.beside, second.failed], [[], [], []])
  })

  it('a taken branch name: beside, once', { timeout: 90000 }, async () => {
    const { w, host } = await fresh()
    const id0 = tip(w, 'feature')
    const { id } = await copy(w, host, 'git branch -D feature')
    await runBash(w, 'git branch -D feature')
    git(w.project, 'branch', 'feature', 'main')
    const first = await bringBack(id, host)
    const entry = first.beside.find((b) => b.path === 'refs/heads/feature')
    assert.ok(entry, `beside does not list the ref: ${JSON.stringify(first)}`)
    assert.match(entry.as, /(^|\/)feature-agf-kept$/)
    assert.equal(tip(w, 'refs/heads/feature-agf-kept'), id0)
    assert.equal(tip(w, 'refs/heads/feature'), tip(w, 'main'))
    const branches = git(w.project, 'for-each-ref', '--format=%(refname)', 'refs/heads')
    await bringBack(id, host)
    assert.equal(git(w.project, 'for-each-ref', '--format=%(refname)', 'refs/heads'), branches, 'a second branch was made')
  })

  for (const [command, names] of [
    ['git stash drop', ['stash@{0}']],
    ['git stash drop "stash@{1}"', ['stash@{1}']],
    ['git stash clear', ['stash@{0}', 'stash@{1}']],
  ]) {
    it(`${command}: stash@{N}`, { timeout: 90000 }, async () => {
      const { w, host } = await fresh()
      const before = stashes(w)
      const { id, verdict } = await copy(w, host, command)
      assert.deepEqual(verdict.refs.map((r) => r.ref).sort(), names)
      for (const r of verdict.refs) assert.equal(r.id, before[Number(r.ref.match(/\d+/)[0])], `${command}: wrong commit for ${r.ref}`)
      await runBash(w, command)
      const result = await bringBack(id, host)
      for (const n of names) assert.ok(result.back.includes(n), `${command}: back has no ${n}: ${JSON.stringify(result)}`)
      for (const s of before) assert.ok(stashes(w).includes(s))
      const list = stashes(w)
      await bringBack(id, host)
      assert.deepEqual(stashes(w), list, `${command}: the second call added a stash`)
    })
  }

  for (const [command, rev] of [['git branch -D feature', 'feature'], ['git stash clear', 'stash@{1}']]) {
    it(`${command}: the commit survives git's own cleanup`, { timeout: 90000 }, async () => {
      const { w, host } = await fresh()
      const id0 = tip(w, rev)
      const { id } = await copy(w, host, command)
      await runBash(w, command)
      git(w.project, 'reflog', 'expire', '--expire=now', '--expire-unreachable=now', '--all')
      git(w.project, 'gc', '-q', '--prune=now')
      assert.equal(git(w.project, 'cat-file', '-t', id0).trim(), 'commit', `${command}: git cleaned the kept commit away`)
      const result = await bringBack(id, host)
      assert.deepEqual(result.failed, [], JSON.stringify(result))
      const now = git(w.project, 'rev-list', '--all', ...stashes(w))
      assert.ok(now.includes(id0), `${command}: the commit did not come back`)
    })
  }

  it('bringBack writes nothing outside the paths it reports', { timeout: 90000 }, async () => {
    const { w, host, todo } = await fresh()
    const { id } = await copy(w, host, 'rm todo.txt')
    await runBash(w, 'rm todo.txt')
    const before = walk(w.dir).map(norm)
    await bringBack(id, host)
    assert.deepEqual(walk(w.dir).map(norm).sort(), [...before, norm(todo)].sort())
  })
})
