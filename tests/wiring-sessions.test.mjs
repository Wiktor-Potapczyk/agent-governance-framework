// Wiring contract parts 5 and 7: a restart, other projects, and copies that grow old.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, test } from 'node:test'
import { claude } from './claude.mjs'
import { cleanup, makeWorld } from './helpers.mjs'
import { age, answer, hasNumber, put, scene, text, there } from './story.mjs'

after(cleanup)

const DAY = 24 * 3600_000

// Processes are slow on Windows. Each story has its own world and session, so four run at a time.
describe('parts 5 and 7: a restart, other projects, and copies that grow old', { concurrency: 4 }, () => {

test('part 5: after a restart the copies are listed, and a plain undo leaves those of the other session alone', async () => {
  const { w, s } = await scene()
  await answer(s, 'rm todo.txt')
  const next = await claude(w, { id: 'another-session' })
  assert.match((await next.agf()).text, /rm todo\.txt/, `${next.why()}`)
  const { text: out } = await next.agf('undo')
  assert.ok(!there(w, 'todo.txt'), 'a plain undo touched the other session')
  assert.match(out, /\/agf/)
  await next.agf('undo 1')
  assert.equal(text(w, 'todo.txt'), 'working file project/todo.txt\n')
})

test('part 5: the copies of another project are only counted', async () => {
  const { w, s } = await scene()
  put(w, 'secret-plan-a.txt', 'a\n')
  put(w, 'secret-plan-b.txt', 'b\n')
  await answer(s, 'rm secret-plan-a.txt', 'rm secret-plan-b.txt')
  const other = await makeWorld()
  age(other.dir)
  const t = await claude(other, { id: 'other-project', dataDir: s.dataDir })
  const list = (await t.agf()).text
  assert.doesNotMatch(list, /secret-plan/, 'files or commands of another project are shown')
  assert.ok(hasNumber(list, 2), `the number of sets of other projects is missing: ${list}`)
  await t.agf('undo')
  await t.agf('undo 1')
  assert.ok(!there(w, 'secret-plan-a.txt') && !there(w, 'secret-plan-b.txt'), 'another project was brought back')
})

/** Gives every file in the data folder that is newer than `since` the time `then`. */
function setTimes(dir, since, then) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) setTimes(p, since, then)
    if (e.isSymbolicLink() || fs.statSync(p).mtimeMs <= since) continue
    try {
      fs.utimesSync(p, then, then)
    } catch {
      // git makes its objects read-only, and Windows then refuses
    }
  }
}

test('part 7: copies older than 14 days are gone after a session start, younger ones stay', async () => {
  const w = await makeWorld()
  age(w.dir)
  let since = 0
  for (const [days, file] of [[20, 'expired.txt'], [13, 'young.txt']]) {
    put(w, file, `content of ${file}\n`)
    const s = await claude(w, { id: `${days}-days-ago`, offset: -days * DAY })
    await answer(s, `rm ${file}`)
    // the clock said so already; the files of the copies say so too
    const then = new Date(Date.now() - days * DAY)
    setTimes(s.dataDir, since, then)
    since = then.getTime() + 1
  }
  const now = await claude(w, { id: 'today' })
  let list = ''
  for (let i = 0; i < 60; i++) {
    list = (await now.agf()).text
    if (!list.includes('rm expired.txt')) break
    await new Promise((r) => setTimeout(r, 100))
  }
  assert.doesNotMatch(list, /expired\.txt/, `still there after 6 seconds: ${now.why()}`)
  assert.match(list, /young\.txt/, list)
  await now.agf('undo 1')
  assert.equal(text(w, 'young.txt'), 'content of young.txt\n')
})

test('part 7: the session does not wait for the old copies to be deleted', async () => {
  const { w, s } = await scene()
  await answer(s, 'rm todo.txt')
  const next = await claude(w, { id: 'next', start: false })
  next.fault = (name) => (/^(fs\.|process\.run)/.test(name) ? 'hang' : undefined)
  let timer
  const out = await Promise.race([next.start(), new Promise((r) => { timer = setTimeout(r, 5000, 'still waiting') })])
  clearTimeout(timer)
  next.release()
  assert.notEqual(out, 'still waiting', 'session.start waits for the disk')
  assert.ok(next.commands.has('agf'), next.why())
})

test('part 7: a failure at the start stops nothing', async () => {
  const w = await makeWorld()
  fs.writeFileSync(w.dataDir, 'not a folder')
  const s = await claude(w, { start: false })
  assert.deepEqual(await s.start(), { cwd: s.project })
  assert.ok(s.commands.has('agf'), s.why())
  assert.equal(s.env.AGF_ALIVE, s.id)
})

})
