// Wider undo contract part 5: "/agf undo 2" means number 2 of the list the person saw last.
import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { claude } from './claude.mjs'
import { cleanup } from './helpers.mjs'
import { scene, text, there } from './story.mjs'
import { answer, listed, put } from './helpers4.mjs'

after(cleanup)

const FILES = ['aa.txt', 'bb.txt', 'cc.txt', 'dd.txt', 'ee.txt']
const own = (n) => `old ${n}\n`

async function start(extra = []) {
  const { w, s } = await scene()
  for (const n of [...FILES, ...extra]) put(w, n, own(n))
  return { w, s }
}
const deleted = new WeakMap()
async function gone(s, ...names) {
  await answer(s, ...names.map((n) => `rm ${n}`))
  const list = deleted.get(s.w) ?? []
  deleted.set(s.w, list.concat(names))
}
/** Which of the deleted files stand on the disk again, with their own content. */
const back = (w) => (deleted.get(w) ?? []).filter((n) => there(w, n) && text(w, n) === own(n)).sort()

describe('wider part 5: numbers', { concurrency: 4 }, () => {

test('number 2 of the list seen last, although newer sets came after it', async () => {
  const { w, s } = await start()
  await gone(s, 'aa.txt', 'bb.txt', 'cc.txt')
  assert.match(await listed(s), /rm bb\.txt/) // seen: 1 cc, 2 bb, 3 aa
  await gone(s, 'dd.txt', 'ee.txt')
  await s.agf('undo 2')
  assert.deepEqual(back(w), ['bb.txt'], s.why())
})

test('the list counts that was seen last, not the first one', async () => {
  const { w, s } = await start()
  await gone(s, 'aa.txt', 'bb.txt')
  await listed(s) // 1 bb, 2 aa
  await gone(s, 'cc.txt')
  await listed(s) // 1 cc, 2 bb, 3 aa
  await gone(s, 'dd.txt')
  await s.agf('undo 2')
  assert.deepEqual(back(w), ['bb.txt'], s.why())
})

test('two numbers in a row from the same seen list', async () => {
  const { w, s } = await start()
  await gone(s, 'aa.txt', 'bb.txt', 'cc.txt')
  await listed(s)
  await gone(s, 'dd.txt')
  await s.agf('undo 3')
  await s.agf('undo 1')
  assert.deepEqual(back(w), ['aa.txt', 'cc.txt'], s.why())
})

test('/agf help and a plain /agf undo are no lists: the numbers stay those of the list seen', async () => {
  const { w, s } = await start()
  await gone(s, 'aa.txt', 'bb.txt', 'cc.txt')
  await listed(s) // 1 cc, 2 bb, 3 aa
  await gone(s, 'dd.txt')
  await s.agf('help')
  await s.agf('undo') // brings back dd, the newest answer
  await gone(s, 'ee.txt')
  await s.agf('undo 2')
  assert.deepEqual(back(w), ['bb.txt', 'dd.txt'], s.why())
})

test('without a list in this session, number 2 is number 2 of the list that /agf would show now', async () => {
  const { w, s } = await start()
  await gone(s, 'aa.txt', 'bb.txt', 'cc.txt')
  await s.agf('undo 2')
  assert.deepEqual(back(w), ['bb.txt'], s.why())
})

test('a list that was seen in another session does not count in this one', async () => {
  const { w, s } = await start()
  await gone(s, 'aa.txt', 'bb.txt')
  await listed(s) // session one saw: 1 bb, 2 aa
  await gone(s, 'cc.txt')
  const other = await claude(w, { id: 'the-other-session' })
  await other.agf('undo 2') // no list there: now it is 1 cc, 2 bb, 3 aa
  assert.deepEqual(back(w), ['bb.txt'], other.why())
  await s.agf('undo 2') // session one still means aa
  assert.deepEqual(back(w), ['aa.txt', 'bb.txt'], s.why())
})

test('sets that another session adds after the list do not move the numbers', async () => {
  const { w, s } = await start()
  await gone(s, 'aa.txt', 'bb.txt')
  await listed(s)
  const other = await claude(w, { id: 'the-other-session' })
  await gone(other, 'cc.txt', 'dd.txt')
  await s.agf('undo 1')
  assert.deepEqual(back(w), ['bb.txt'], s.why())
})

test('wiring part 5: a number that is not in the list seen changes nothing, although the list has grown since', async () => {
  const { w, s } = await start()
  await gone(s, 'aa.txt', 'bb.txt')
  await listed(s)
  await gone(s, 'cc.txt')
  const out = (await s.agf('undo 3')).text
  assert.deepEqual(back(w), [], `the list that was seen has two numbers: ${out}`)
  assert.ok(out.length > 0)
})

const MANY = Array.from({ length: 13 }, (_, i) => `m${String(i + 1).padStart(2, '0')}.txt`)

test('numbers beyond the ten that are shown work, without and with a list seen', async () => {
  const { w, s } = await start(MANY)
  await gone(s, ...MANY) // newest first: 1 m13 ... 12 m02, 13 m01
  await s.agf('undo 13')
  assert.deepEqual(back(w), ['m01.txt'], s.why())
  await listed(s)
  await gone(s, 'aa.txt')
  await s.agf('undo 12')
  assert.deepEqual(back(w), ['m01.txt', 'm02.txt'], s.why())
  assert.ok(!there(w, 'aa.txt'))
  await s.agf('undo 14')
  assert.deepEqual(back(w), ['m01.txt', 'm02.txt'], 'the list seen has 13 numbers')
  assert.ok(!there(w, 'aa.txt'))
})

})
