// Wider undo, part 4 "Copies": bytes, expire.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import * as product from '../src/keep.js'
import { cleanup, git, hostFor, walk, write } from './helpers.mjs'
import { ask, createNodeHost, keep, make, side } from './helpers3.mjs'

after(cleanup)

const T = { timeout: 90000 }
const DAY = 86_400_000

const setUp = async (...steps) => {
  const w = await make(...steps)
  return { w, h: hostFor(createNodeHost, w, { dataDir: w.dataDir }) }
}
const records = (w) => walk(path.join(w.dataDir, 'copies'), { skipGit: false }).filter((p) => path.basename(p) === 'kept.json' && path.dirname(path.dirname(p)) === path.join(w.dataDir, 'copies'))

/** Keeps a set, `age` milliseconds old. Returns its id and its kept.json. */
async function add({ w, h }, command, age) {
  const before = new Set(records(w))
  const verdict = await ask(w, h, command)
  assert.equal(verdict.answer, 'keep', `${command}\n${JSON.stringify(verdict)}`)
  const { id } = await keep(verdict, { command, cwd: w.project, at: Date.now() - age }, h)
  const made = records(w).filter((p) => !before.has(p))
  assert.equal(made.length, 1, `one new copies/*/kept.json expected: ${made}`)
  return { id, json: made[0] }
}
const resize = (set, bytes) => {
  const data = JSON.parse(fs.readFileSync(set.json, 'utf8'))
  assert.equal(typeof data.bytes, 'number', 'kept.json has no bytes')
  fs.writeFileSync(set.json, JSON.stringify({ ...data, bytes }))
}
const expire = async (h) => {
  assert.equal(typeof product.expire, 'function', 'src/keep.js exports no expire(now, host)')
  await product.expire(Date.now(), h)
}
const ids = async (h) => (await product.kept(h)).map((s) => s.id)

describe('part 4: bytes in kept.json', { concurrency: 4 }, () => {
  it('is the size of the files of the set', T, async () => {
    const world = await setUp((w) => {
      write(w.project, 'sized/a.bin', Buffer.alloc(1000, 1))
      write(w.project, 'sized/b.bin', Buffer.alloc(2345, 2))
      write(w.project, 'sized/zażółć.txt', 'zażółć\n')
    })
    const set = await add(world, 'rm -rf sized', 0)
    assert.equal(JSON.parse(fs.readFileSync(set.json, 'utf8')).bytes, 1000 + 2345 + Buffer.byteLength('zażółć\n'))
  })
})

describe('part 4: expire', { concurrency: 6 }, () => {
  it('deletes sets older than 14 days and no younger ones', T, async () => {
    const world = await setUp()
    const old = await add(world, 'rm todo.txt', 15 * DAY)
    const young = await add(world, 'rm .env', 13 * DAY)
    const fresh = await add(world, 'rm -rf notes', 0)
    await expire(world.h)
    assert.deepEqual(await ids(world.h), [fresh.id, young.id])
    assert.ok(!fs.existsSync(old.json))
  })

  for (const [name, sizes, left] of [
    ['three sets of 900 MB: the oldest goes', [900e6, 900e6, 900e6], 2],
    ['two sets of 1,000 MB are exactly the room: both stay', [1000e6, 1000e6], 2],
    ['the oldest go until the others fit', [100e6, 600e6, 1500e6], 1],
    ['one byte too many', [1000e6, 1000e6 + 1], 1],
  ]) {
    it(name, T, async () => {
      const world = await setUp()
      const commands = ['rm todo.txt', 'rm .env', 'rm -rf notes']
      const sets = []
      // oldest first
      for (let i = 0; i < sizes.length; i++) sets.push(await add(world, commands[i], (sizes.length - i) * 60000))
      sets.forEach((s, i) => resize(s, sizes[i]))
      await expire(world.h)
      assert.deepEqual(await ids(world.h), sets.slice(-left).map((s) => s.id).reverse())
    })
  }

  it('the names refs/agf/ID go with their set, and only those', T, async () => {
    const world = await setUp(side('a'), side('b'))
    const agf = (id) => git(world.w.project, 'for-each-ref', '--format=%(refname)', `refs/agf/${id}`).trim()
    const old = await add(world, 'git branch -D a', 15 * DAY)
    const young = await add(world, 'git branch -D b', DAY)
    assert.ok(agf(old.id) && agf(young.id), `premise: refs/agf/ID/ exists for both: ${git(world.w.project, 'for-each-ref')}`)
    await expire(world.h)
    assert.equal(agf(old.id), '', 'the names of the deleted set stayed')
    assert.ok(agf(young.id), 'the names of the other set are gone')
  })

  it('a set deleted for room takes its names with it', T, async () => {
    const world = await setUp(side('a'), side('b'))
    const agf = (id) => git(world.w.project, 'for-each-ref', '--format=%(refname)', `refs/agf/${id}`).trim()
    const one = await add(world, 'git branch -D a', 120000)
    const two = await add(world, 'git branch -D b', 60000)
    resize(one, 1500e6)
    resize(two, 1500e6)
    await expire(world.h)
    assert.deepEqual(await ids(world.h), [two.id])
    assert.equal(agf(one.id), '')
    assert.ok(agf(two.id))
  })

  it('deletes what a crash left behind, when it is older than a day', T, async () => {
    const world = await setUp()
    const set = await add(world, 'rm todo.txt', 0)
    const copies = path.join(world.w.dataDir, 'copies')
    // the name begins with the time in milliseconds in base 36
    const old = path.join(copies, `${(Date.now() - 2 * DAY).toString(36)}-abandoned`)
    const recent = path.join(copies, `${(Date.now() - DAY / 2).toString(36)}-running`)
    for (const d of [old, recent]) write(d, 'files/0', 'half a copy\n')
    await expire(world.h)
    assert.ok(!fs.existsSync(old), 'the old folder without kept.json stayed')
    assert.ok(fs.existsSync(recent), 'a folder younger than a day was deleted')
    assert.deepEqual(await ids(world.h), [set.id])
  })
})
