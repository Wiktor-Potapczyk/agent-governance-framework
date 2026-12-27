// keep, kept and bringBack: exact copies, nothing destroyed.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { judge } from '../src/judge.js'
import { bringBack, keep, kept } from '../src/keep.js'
import { createNodeHost } from '../src/host-node.js'
import { cleanup, git, hostFor, makeWorld, norm, runBash, walk, write } from './helpers.mjs'

after(cleanup)

let clock = Date.UTC(2026, 0, 1)

/** judge + keep. The command is not run yet. */
async function copy(w, host, command, cwd = w.project) {
  const verdict = await judge({ tool: 'Bash', command, cwd, project: w.project }, host)
  assert.equal(verdict.answer, 'keep', `${command}\nexpected keep, got ${JSON.stringify(verdict)}`)
  const at = (clock += 1000)
  const { id } = await keep(verdict, { command, cwd, at }, host)
  return { id, at, verdict }
}
async function copyAndRun(w, host, command, cwd = w.project) {
  const c = await copy(w, host, command, cwd)
  const run = await runBash(w, command, cwd)
  assert.equal(run.code, 0, `${command}\n${run.stderr}`)
  return c
}
const world = async (setup) => {
  const w = await makeWorld(setup)
  return { w, host: hostFor(createNodeHost, w, { dataDir: w.dataDir }) }
}
const has = (list, p) => list.map(norm).includes(norm(p))
const read = (p) => fs.readFileSync(p)

describe('keep and bring back', { concurrency: 6 }, () => {
  it('copies are exact, whatever git attributes say', { timeout: 90000 }, async () => {
    const { w, host } = await world()
    write(w.project, '.gitattributes', '* text=auto eol=lf\n*.bin filter=lfs diff=lfs merge=lfs -text\n')
    const binary = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7 + (i >> 8)) % 256))
    const contents = {
      'exact/windows.txt': 'one\r\ntwo\r\n',
      'exact/mixed.txt': 'one\r\ntwo\nthree\rfour\r\n',
      'exact/model.bin': binary,
      'exact/bom.txt': Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a]),
      'exact/trailing.txt': 'text\n\n\n\n',
      'exact/no newline.txt': 'no newline at the end',
      'exact/name with  spaces.txt': 'spaces\n',
      'exact/zażółć gęślą jaźń.txt': 'Zażółć gęślą jaźń\n',
      'exact/メモ 日本語.txt': '日本語のメモ\n',
      'exact/deep er/file.txt': 'deep\n',
    }
    for (const [rel, c] of Object.entries(contents)) write(w.project, rel, c)
    await copyAndRun(w, host, 'rm -rf exact')
    assert.ok(!fs.existsSync(path.join(w.project, 'exact')))
    const [entry] = await kept(host)
    const result = await bringBack(entry.id, host)
    assert.deepEqual([result.same, result.beside, result.failed], [[], [], []])
    for (const [rel, c] of Object.entries(contents)) {
      const p = path.join(w.project, rel)
      assert.ok(fs.existsSync(p), `rm -rf exact: ${rel} did not come back`)
      assert.ok(read(p).equals(Buffer.from(c)), `rm -rf exact: ${rel} came back changed`)
      assert.ok(has(result.back, p), `${rel} is not listed in back`)
    }
  })

  it('300 files at once', { timeout: 120000 }, async () => {
    const { w, host } = await world()
    for (let i = 0; i < 300; i++) write(w.project, `many/d${i % 7}/f${i}.txt`, `file number ${i}\n`)
    await copyAndRun(w, host, 'rm -rf many')
    const [entry] = await kept(host)
    assert.equal(entry.files.length, 300)
    const result = await bringBack(entry.id, host)
    assert.equal(result.back.length, 300)
    for (let i = 0; i < 300; i++) {
      assert.equal(read(path.join(w.project, `many/d${i % 7}/f${i}.txt`)).toString(), `file number ${i}\n`, `rm -rf many: f${i} lost`)
    }
  })

  it('a folder outside any git repository', { timeout: 90000 }, async () => {
    const { w, host } = await world()
    const { id } = await copyAndRun(w, host, 'rm -rf sub build o1.txt', w.outside)
    const result = await bringBack(id, host)
    assert.equal(result.back.length, 3)
    for (const rel of ['sub/s.txt', 'build/artifact.bin', 'o1.txt']) {
      assert.equal(read(path.join(w.outside, rel)).toString(), `working file outside/${rel}\n`)
    }
  })

  it('a nested repository with an unpushed commit', { timeout: 90000 }, async () => {
    const { w, host } = await world('nested')
    const nested = path.join(w.project, 'nested')
    const head = git(nested, 'rev-parse', 'HEAD').trim()
    const { id } = await copyAndRun(w, host, 'rm -rf nested')
    const result = await bringBack(id, host)
    assert.deepEqual(result.failed, [])
    assert.equal(git(nested, 'rev-parse', 'HEAD').trim(), head, 'rm -rf nested: the unpushed commit is gone')
    assert.equal(git(nested, 'cat-file', '-p', 'HEAD:kept.txt'), 'committed in the nested repository, never pushed\n')
    assert.equal(read(path.join(nested, 'loose.txt')).toString(), 'untracked in the nested repository\n')
  })

  it('bringBack: back, then same', { timeout: 90000 }, async () => {
    const { w, host } = await world()
    const todo = path.join(w.project, 'todo.txt')
    const env = path.join(w.project, '.env')
    const { id } = await copy(w, host, 'rm todo.txt .env')
    fs.rmSync(todo)
    const first = await bringBack(id, host)
    assert.ok(has(first.back, todo), `back: ${JSON.stringify(first)}`)
    assert.ok(has(first.same, env), `same: ${JSON.stringify(first)}`)
    assert.deepEqual([first.beside, first.failed], [[], []])
    const second = await bringBack(id, host)
    assert.ok(has(second.same, todo) && has(second.same, env))
    assert.deepEqual([second.back, second.beside, second.failed], [[], [], []])
    assert.ok(!fs.existsSync(`${todo}.agf-kept`), 'the same content must not get a second copy')
  })

  it('bringBack: beside, and it destroys nothing', { timeout: 90000 }, async () => {
    const { w, host } = await world()
    const todo = path.join(w.project, 'todo.txt')
    const old = read(todo)
    const { id } = await copy(w, host, 'rm todo.txt')
    fs.writeFileSync(todo, 'newer work\n')
    const first = await bringBack(id, host)
    assert.equal(first.beside.length, 1, JSON.stringify(first))
    assert.equal(norm(first.beside[0].path), norm(todo))
    assert.equal(norm(first.beside[0].as), norm(`${todo}.agf-kept`))
    assert.ok(read(`${todo}.agf-kept`).equals(old))
    assert.equal(read(todo).toString(), 'newer work\n', 'the newer content was destroyed')

    fs.writeFileSync(`${todo}.agf-kept`, 'somebody else owns this name\n')
    const second = await bringBack(id, host)
    assert.equal(second.beside.length, 1, JSON.stringify(second))
    const as = second.beside[0].as
    assert.notEqual(norm(as), norm(`${todo}.agf-kept`))
    assert.ok(norm(as).startsWith(norm(`${todo}.agf-kept`)) && /\d/.test(as.slice(todo.length)), `no number in ${as}`)
    assert.ok(read(as).equals(old))
    assert.equal(read(`${todo}.agf-kept`).toString(), 'somebody else owns this name\n', 'bringBack overwrote a file')
    assert.equal(read(todo).toString(), 'newer work\n')
  })

  it('bringBack: failed, when a file now stands where the folder was', { timeout: 90000 }, async () => {
    const { w, host } = await world()
    const a = path.join(w.project, 'notes', 'a.md')
    const { id } = await copyAndRun(w, host, 'rm -rf notes todo.txt')
    fs.writeFileSync(path.join(w.project, 'notes'), 'now a file\n')
    const result = await bringBack(id, host)
    assert.ok(has(result.failed, a), `failed: ${JSON.stringify(result)}`)
    assert.ok(has(result.back, path.join(w.project, 'todo.txt')), 'the other file must still come back')
    assert.equal(read(path.join(w.project, 'notes')).toString(), 'now a file\n', 'bringBack destroyed a file')
  })

  it('kept: newest first, with its fields', { timeout: 90000 }, async () => {
    const { w, host } = await world()
    assert.ok(!fs.existsSync(w.dataDir))
    assert.deepEqual(await kept(host), [])
    const one = await copy(w, host, 'rm todo.txt')
    const two = await copy(w, host, 'rm -rf notes', w.project)
    const three = await copy(w, host, 'rm raw.csv', path.join(w.project, 'data'))
    assert.ok(fs.existsSync(w.dataDir), 'dataDir is created')
    assert.equal(new Set([one.id, two.id, three.id]).size, 3, 'ids must differ')
    const all = await kept(host)
    assert.deepEqual(all.map((e) => e.id), [three.id, two.id, one.id])
    assert.deepEqual(all.map((e) => e.at), [three.at, two.at, one.at])
    assert.deepEqual(all.map((e) => e.command), ['rm raw.csv', 'rm -rf notes', 'rm todo.txt'])
    assert.equal(norm(all[0].cwd), norm(path.join(w.project, 'data')))
    assert.deepEqual(all[2].files.map(norm), [norm(path.join(w.project, 'todo.txt'))])
    assert.equal(all[1].files.length, 3)
    for (const e of all) assert.deepEqual(e.refs, [])
    // a second host on the same dataDir sees the same copies
    assert.deepEqual((await kept(hostFor(createNodeHost, w, { dataDir: w.dataDir }))).map((e) => e.id), [three.id, two.id, one.id])
  })

  it('two copies of the same path, one after another', { timeout: 90000 }, async () => {
    const { w, host } = await world()
    const todo = path.join(w.project, 'todo.txt')
    fs.writeFileSync(todo, 'version one\n')
    const one = await copy(w, host, 'rm todo.txt')
    fs.writeFileSync(todo, 'version two\n')
    const two = await copyAndRun(w, host, 'rm todo.txt')
    await bringBack(two.id, host)
    assert.equal(read(todo).toString(), 'version two\n')
    const result = await bringBack(one.id, host)
    assert.equal(result.beside.length, 1, JSON.stringify(result))
    assert.equal(read(result.beside[0].as).toString(), 'version one\n')
    assert.equal(read(todo).toString(), 'version two\n')
  })

  it('a deleted branch comes back under its name', { timeout: 90000 }, async () => {
    const { w, host } = await world()
    const tip = git(w.project, 'rev-parse', 'feature').trim()
    const { id } = await copyAndRun(w, host, 'git branch -D feature')
    const [entry] = await kept(host)
    assert.ok(entry.refs.some((r) => r.id === tip), JSON.stringify(entry.refs))
    await bringBack(id, host)
    assert.equal(git(w.project, 'rev-parse', 'refs/heads/feature').trim(), tip, 'git branch -D feature: not back')
  })

  it('a branch whose name is taken again gets -agf-kept', { timeout: 90000 }, async () => {
    const { w, host } = await world()
    const tip = git(w.project, 'rev-parse', 'feature').trim()
    const main = git(w.project, 'rev-parse', 'main').trim()
    const { id } = await copyAndRun(w, host, 'git branch -D feature')
    git(w.project, 'branch', 'feature', 'main')
    await bringBack(id, host)
    assert.equal(git(w.project, 'rev-parse', 'refs/heads/feature').trim(), main, 'the new branch was moved')
    assert.equal(git(w.project, 'rev-parse', 'refs/heads/feature-agf-kept').trim(), tip)
  })

  for (const [command, count] of [['git stash drop', 1], ['git stash drop "stash@{1}"', 1], ['git stash clear', 2]]) {
    it(`${command}: the stash comes back`, { timeout: 90000 }, async () => {
      const { w, host } = await world()
      const list = () => git(w.project, 'stash', 'list', '--format=%H').split('\n').filter(Boolean)
      const before = list()
      const { id } = await copyAndRun(w, host, command)
      assert.equal(list().length, before.length - count)
      await bringBack(id, host)
      for (const s of before) assert.ok(list().includes(s), `${command}: stash ${s.slice(0, 8)} is not back in the stash list`)
      assert.equal(read(path.join(w.project, 'changed.txt')).toString(), 'uncommitted change of changed.txt\n', 'bringBack touched the work tree')
    })
  }

  it('keep rejects when a listed file does not exist', { timeout: 90000 }, async () => {
    const { w, host } = await world()
    const command = 'rm todo.txt .env'
    const verdict = await judge({ tool: 'Bash', command, cwd: w.project, project: w.project }, host)
    assert.equal(verdict.answer, 'keep')
    fs.rmSync(path.join(w.project, 'todo.txt'))
    await assert.rejects(async () => keep(verdict, { command, cwd: w.project, at: Date.now() }, host))
  })

  it('judge and keep leave the project files as they are', { timeout: 90000 }, async () => {
    const { w, host } = await world()
    const state = () => walk(w.project).map((p) => `${p} ${read(p).toString('base64')}`).sort()
    const before = state()
    await copy(w, host, 'rm -rf notes data src')
    assert.deepEqual(state(), before)
  })
})
