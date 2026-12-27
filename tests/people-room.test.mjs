// Wider undo contract part 4: the size of a set, expiry, the limit on disk space, what a crash left.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, test } from 'node:test'
import { claude } from './claude.mjs'
import { cleanup, git, makeWorld, walk } from './helpers.mjs'
import { age, at, scene, text, there } from './story.mjs'
import { answer, listed, lone, put, ran } from './helpers4.mjs'

after(cleanup)

const DAY = 24 * 3600_000
const nap = (ms) => new Promise((r) => setTimeout(r, ms))

/** The sets on the disk: every folder of copies/ with a kept.json. */
function sets(s) {
  const root = path.join(s.dataDir, 'copies')
  if (!fs.existsSync(root)) return []
  const out = []
  for (const name of fs.readdirSync(root)) {
    const file = path.join(root, name, 'kept.json')
    if (fs.existsSync(file)) out.push({ name, file, json: JSON.parse(fs.readFileSync(file, 'utf8')) })
  }
  return out
}
const setOf = (s, command) => {
  const found = sets(s).find((x) => JSON.stringify(x.json).includes(command))
  assert.ok(found, `no set on the disk for ${command}: ${s.why()}`)
  return found
}
const resize = (s, command, bytes) => {
  const set = setOf(s, command)
  fs.writeFileSync(set.file, JSON.stringify({ ...set.json, bytes }))
}
async function until(cond, ms = 15000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (cond()) return true
    await nap(100)
  }
  return cond()
}
const has = (s, command) => sets(s).some((x) => JSON.stringify(x.json).includes(command))

describe('wider part 4: copies', { concurrency: 4 }, () => {

test('each set stores bytes, the size of its files', async () => {
  const { w, s } = await scene()
  put(w, 'sized/one.bin', 'x'.repeat(1234))
  put(w, 'sized/two.bin', 'y'.repeat(4321))
  await answer(s, 'rm -rf sized')
  assert.equal(setOf(s, 'rm -rf sized').json.bytes, 5555)
})

async function three(sizes) {
  const { w, s } = await scene()
  const commands = sizes.map((_, i) => `rm part${i}.txt`)
  for (const [i] of sizes.entries()) {
    put(w, `part${i}.txt`, `part ${i}\n`)
    await answer(s, commands[i])
    await nap(30)
  }
  for (const [i, bytes] of sizes.entries()) resize(s, commands[i], bytes)
  const next = await claude(w, { id: 'next' })
  return { w, s, next, commands }
}

test('the oldest sets go until the others hold at most 2,000,000,000 bytes', async () => {
  const { w, s, next, commands } = await three([900_000_000, 900_000_000, 900_000_000])
  assert.ok(await until(() => !has(s, commands[0])), `the oldest set is still there: ${next.why()}`)
  await nap(500)
  assert.ok(has(s, commands[1]) && has(s, commands[2]), 'more went than had to')
  assert.ok(!(await listed(next)).includes(commands[0]))
  await next.agf('undo 1')
  assert.equal(text(w, 'part2.txt'), 'part 2\n')
})

test('exactly 2,000,000,000 bytes is "at most": nothing goes', async () => {
  const { s, commands } = await three([1_000_000_000, 1_000_000_000])
  await nap(3000)
  assert.ok(commands.every((c) => has(s, c)), 'a set went')
})

test('one huge old set goes, the small newer ones stay', async () => {
  const { s, next, commands } = await three([1_999_999_999, 100, 100])
  assert.ok(await until(() => !has(s, commands[0])), next.why())
  await nap(500)
  assert.ok(has(s, commands[1]) && has(s, commands[2]))
})

test('with an old set its names refs/agf/... go too, and the names of a young set stay', async () => {
  const w = await makeWorld()
  age(w.dir)
  lone(w, 'ancient')
  const early = await claude(w, { id: 'long-ago', offset: -20 * DAY })
  await answer(early, 'git branch -D ancient')
  const old = git(w.project, 'for-each-ref', '--format=%(refname)', 'refs/agf').split('\n').filter(Boolean)
  assert.ok(old.length > 0, `premise: no refs/agf name for the kept branch. ${early.why()}`)
  lone(w, 'recent')
  const recent = await claude(w, { id: 'yesterday', offset: -1 * DAY })
  await answer(recent, 'git branch -D recent')
  const now = await claude(w, { id: 'today' })
  const names = () => git(w.project, 'for-each-ref', '--format=%(refname)', 'refs/agf').split('\n').filter(Boolean)
  assert.ok(await until(() => !names().some((n) => old.includes(n))), `still there: ${names()} ${now.why()}`)
  assert.ok(names().length > 0, 'the names of the young set went too')
  assert.ok(!has(now, 'git branch -D ancient'))
  assert.ok(has(now, 'git branch -D recent'))
})

test('what a crash left goes after a day: a folder in copies/ without kept.json; a fresh one stays', async () => {
  const { w, s } = await scene()
  await answer(s, 'rm todo.txt')
  const root = path.join(s.dataDir, 'copies')
  const leftover = (ms) => {
    const dir = path.join(root, `${(Date.now() - ms).toString(36)}-crash`)
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'files', '0'), 'half a copy')
    const then = new Date(Date.now() - ms)
    for (const p of [...walk(dir), path.join(dir, 'files'), dir]) fs.utimesSync(p, then, then)
    return dir
  }
  const old = leftover(2 * DAY)
  const fresh = leftover(3600_000)
  const next = await claude(w, { id: 'next' })
  assert.ok(await until(() => !fs.existsSync(old)), `the leftover of two days ago is still there: ${next.why()}`)
  await nap(500)
  assert.ok(fs.existsSync(fresh), 'a folder of one hour ago went')
  assert.ok(has(s, 'rm todo.txt'), 'a real set went')
})

})

describe('wider part 4: after 200,000,000 bytes of new copies', () => {

test('more than 200,000,000 bytes in one session: a tidying runs, and the command does not wait for it', async () => {
  const { w, s } = await scene()
  put(w, 'early.txt', 'early\n')
  await answer(s, 'rm early.txt')
  resize(s, 'rm early.txt', 1_900_000_000) // together with the new copies, over the limit
  const big = (name) => {
    const file = at(w, name)
    fs.closeSync(fs.openSync(file, 'w'))
    fs.truncateSync(file, 110_000_000)
  }
  await s.prompt()
  big('big1.bin')
  await ran(s, 'rm big1.bin')
  big('big2.bin')
  await ran(s, 'rm big2.bin')
  assert.ok(await until(() => !has(s, 'rm early.txt'), 30000), `no tidying after 220,000,000 bytes. ${s.why()}`)
  assert.ok(has(s, 'rm big1.bin') && has(s, 'rm big2.bin'), 'newer sets went')
  // a third time over the threshold, with every removal hanging: the command still runs
  resize(s, 'rm big1.bin', 1_900_000_000)
  s.fault = (name) => (name === 'fs.remove' ? 'hang' : undefined)
  big('big3.bin')
  big('big4.bin')
  let timer
  const late = new Promise((r) => { timer = setTimeout(r, 90_000, 'waiting') })
  const out = await Promise.race([(async () => { await ran(s, 'rm big3.bin'); await ran(s, 'rm big4.bin'); return 'ran' })(), late])
  clearTimeout(timer)
  s.release()
  assert.equal(out, 'ran', 'a command waited for the tidying')
  assert.ok(!there(w, 'big4.bin'))
})

})
