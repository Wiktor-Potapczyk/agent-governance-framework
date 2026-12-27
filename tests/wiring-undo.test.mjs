// Wiring contract part 5: /agf undo.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { after, describe, test } from 'node:test'
import { cleanup, git } from './helpers.mjs'
import { answer, holders, put, scene, snapshot, text, there } from './story.mjs'

after(cleanup)

const TODO = 'working file project/todo.txt\n'
const LOG1 = 'working file project/file1.log\n'

// Processes are slow on Windows. Each story has its own world and session, so four run at a time.
describe('part 5: /agf undo', { concurrency: 4 }, () => {

test('part 5: three commands, one /agf undo brings back all of them; the next one goes one answer further back', async () => {
  const { w, s } = await scene()
  const notes = snapshot(w, 'notes')
  await answer(s, 'rm file2.log')
  await answer(s, 'rm todo.txt', 'rm -rf notes', 'echo replaced > file1.log')
  const first = (await s.agf('undo')).text
  assert.equal(text(w, 'todo.txt'), TODO, s.why())
  assert.deepEqual(snapshot(w, 'notes'), notes)
  assert.ok(holders(w, LOG1).length >= 1, 'the overwritten content is not on the disk')
  assert.equal(text(w, 'file1.log'), LOG1, 'the overwritten file did not get its place back')
  assert.match(first, /todo\.txt/, 'the answer does not name what came back')
  assert.ok(!there(w, 'file1.log.agf-kept'), 'the copy went next to the file that Claude left there')
  const number = /\/agf undo (\d+)/.exec(first)?.[1]
  assert.ok(number, `the answer does not name the number that brings the replaced file back: ${first}`)
  assert.ok(!there(w, 'file2.log'), 'one undo went back two answers')
  await s.agf('undo')
  assert.equal(text(w, 'file2.log'), 'working file project/file2.log\n')
  const none = (await s.agf('undo')).text
  assert.match(none, /\/agf/, 'with nothing left it does not point to /agf')
  await s.agf(`undo ${number}`)
  assert.equal(text(w, 'file1.log'), 'replaced\n', 'the replaced file was not kept')
})

test('part 5: the second undo works with branches and stashes too', async () => {
  const { w, s } = await scene()
  const tip = git(w.project, 'rev-parse', 'refs/heads/feature').trim()
  await answer(s, 'rm todo.txt')
  await answer(s, 'git branch -D feature')
  await s.agf('undo')
  assert.equal(git(w.project, 'rev-parse', 'refs/heads/feature').trim(), tip)
  assert.ok(!there(w, 'todo.txt'))
  await s.agf('undo')
  assert.equal(text(w, 'todo.txt'), TODO)
})

test('part 5: /agf undo 2 brings back exactly what command 2 of the list destroyed', async () => {
  const { w, s } = await scene()
  const notes = snapshot(w, 'notes')
  await answer(s, 'rm file1.log', 'rm -rf notes', 'rm todo.txt')
  await s.agf('undo 2')
  assert.deepEqual(snapshot(w, 'notes'), notes, s.why())
  assert.ok(!there(w, 'todo.txt') && !there(w, 'file1.log'), 'more came back than command 2 destroyed')
})

test('part 5: a plain undo leaves what Claude made itself; undo with the number brings it too', async () => {
  const { w, s } = await scene()
  await s.prompt()
  assert.ok((await s.bash('echo made by Claude > fresh-made.txt')).ran, s.why())
  assert.ok((await s.bash('rm fresh-made.txt todo.txt')).ran, s.why())
  await s.answer()
  await s.agf('undo')
  assert.equal(text(w, 'todo.txt'), TODO, s.why())
  assert.ok(!there(w, 'fresh-made.txt'), 'a plain undo brought back a file of Claude')
  await s.agf('undo 1')
  assert.equal(text(w, 'fresh-made.txt'), 'made by Claude\n')
})

test('part 5: an answer that destroyed only its own files is passed over by a plain undo', async () => {
  const { w, s } = await scene()
  await answer(s, 'rm todo.txt')
  await answer(s, 'echo made by Claude > fresh-made.txt', 'rm fresh-made.txt')
  await s.agf('undo')
  assert.equal(text(w, 'todo.txt'), TODO, s.why())
})

test('part 5: an old file that is overwritten twice in one answer comes back as it was before the answer', async () => {
  const { w, s } = await scene()
  await answer(s, 'echo one > file1.log', 'echo two > file1.log')
  await s.agf('undo')
  assert.ok(holders(w, LOG1).length >= 1, `the old content is not back: ${s.why()}`)
  assert.equal(holders(w, 'one\n').length, 0, 'the content that Claude made in between came back')
})

test('part 5: a set that is brought back again reports what stood there already', async () => {
  const { w, s } = await scene()
  await answer(s, 'rm todo.txt')
  await s.agf('undo 1')
  const again = (await s.agf('undo 1')).text
  assert.match(again, /todo\.txt/)
  assert.equal(text(w, 'todo.txt'), TODO)
  assert.deepEqual(fs.readdirSync(w.project).filter((n) => n.includes('agf-kept')), [])
})

test('part 5: what fails is named, and nothing is destroyed', async () => {
  const { w, s } = await scene()
  await answer(s, 'rm -rf notes')
  put(w, 'notes', 'a file now stands where the folder was\n')
  const { text: out } = await s.agf('undo')
  assert.match(out, /notes/)
  assert.match(out, /a\.md|b\.md|c\.md/, 'the files that failed are not named')
  assert.equal(text(w, 'notes'), 'a file now stands where the folder was\n')
})

})
