// Wiring contract part 4: the line beside other mods, and what happens when AGF throws inside a hook.
import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { cleanup, git } from './helpers.mjs'
import { answer, scene, text, there } from './story.mjs'

after(cleanup)

const UNDO = /\/agf undo/

// Processes are slow on Windows. Each story has its own world and session, so four run at a time.
describe('part 4: the line beside other mods, and what happens when AGF throws inside a hook', { concurrency: 4 }, () => {

test('part 4: a line comes once: the next answers are quiet about it', async () => {
  const { s } = await scene()
  assert.ok((await answer(s, 'rm todo.txt')).line, s.why())
  assert.equal((await answer(s, 'git status')).line, null)
  assert.equal((await answer(s)).line, null)
  const { line } = await answer(s, 'rm file1.log')
  assert.ok(line, s.why())
  assert.doesNotMatch(line, /todo\.txt/)
})

test('part 4: a deleted branch gets a line and comes back at the same commit', async () => {
  const { w, s } = await scene()
  const tip = git(w.project, 'rev-parse', 'refs/heads/feature').trim()
  const { line } = await answer(s, 'git branch -D feature')
  assert.ok(line, s.why())
  assert.match(line, /feature/)
  assert.match(line, UNDO)
  assert.ok(/(^|[^\w.-])1([^\w.-]|$)/.test(line), line)
  await s.agf('undo')
  assert.equal(git(w.project, 'rev-parse', 'refs/heads/feature').trim(), tip)
})

test('part 4: a dropped stash gets a line and comes back', async () => {
  const { w, s } = await scene()
  const stashes = git(w.project, 'stash', 'list', '--format=%H').trim().split('\n')
  const { line } = await answer(s, 'git stash drop')
  assert.ok(line, s.why())
  assert.match(line, /stash/i)
  assert.match(line, UNDO)
  await s.agf('undo')
  const now = git(w.project, 'stash', 'list', '--format=%H')
  for (const id of stashes) assert.ok(now.includes(id), 'a stash is missing')
})

test('part 4: the note of another mod stays, and the line comes after it', async () => {
  const { s } = await scene()
  await s.prompt()
  assert.ok((await s.bash('rm todo.txt')).ran, s.why())
  const { out } = await s.answer('Done.', { below: 'NOTE OF ANOTHER MOD' })
  const note = out.text.indexOf('NOTE OF ANOTHER MOD')
  assert.ok(note >= 0, `the note is gone: ${out.text}`)
  assert.ok(out.text.indexOf('/agf undo') > note, `the line is not after the note: ${out.text}`)
})

test('part 4: with nothing to say, the answer from below comes back as it is', async () => {
  const { s } = await scene()
  await s.prompt()
  assert.deepEqual((await s.answer('Done.')).out, { text: 'Done.' }, s.why())
  await s.prompt()
  assert.deepEqual((await s.answer('Done.', { below: 'NOTE' })).out, { text: 'NOTE' })
})

test('part 4: a run of claude -p gets no line, and the copies are made all the same', async () => {
  const { w, s } = await scene({ surfaces: [] })
  assert.equal((await answer(s, 'rm todo.txt')).line, null)
  assert.ok(!there(w, 'todo.txt'))
  await s.agf('undo 1')
  assert.ok(there(w, 'todo.txt'), s.why())
})

test('AGF throws at the end of an answer: the answer stays as it was', async () => {
  const { s } = await scene()
  await s.prompt()
  assert.ok((await s.bash('rm todo.txt')).ran, s.why())
  s.fault = () => 'reject'
  assert.deepEqual((await s.answer('Done.')).out, { text: 'Done.' })
  await s.prompt()
  assert.deepEqual((await s.answer('Done.', { below: 'NOTE' })).out, { text: 'NOTE' })
})

test('AGF throws at tool.check: the command is refused and the reason names AGF', async () => {
  const { s } = await scene()
  await s.prompt()
  s.fault = () => 'reject'
  const out = await s.check('rm todo.txt')
  assert.equal(out.decision, 'deny')
  assert.match(out.reason, /agf/i)
})

test('AGF throws before the run: the command does not run', async () => {
  const { w, s } = await scene()
  await s.prompt()
  const call = await s.bash('rm todo.txt', { meanwhile: () => { s.advance(60_000); s.fault = () => 'reject' } })
  assert.equal(call.ran, false, 'it ran')
  assert.ok(call.denied?.length > 0)
  assert.ok(there(w, 'todo.txt'))
})

test('AGF fails after the command ran: the result stands', async () => {
  const { w, s } = await scene()
  await s.prompt()
  const call = await s.bash('rm todo.txt && echo gone', { during: () => { s.fault = () => 'reject' } })
  assert.ok(call.ran, `${call.denied} ${s.why()}`)
  assert.deepEqual(call.out, call.core)
  assert.ok(!there(w, 'todo.txt'))
  s.fault = null
})

})
