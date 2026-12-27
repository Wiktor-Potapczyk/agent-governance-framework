// Wiring contract part 5: /agf, its list, and what changes nothing.
import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { cleanup } from './helpers.mjs'
import { answer, hasNumber, lines, onlyListed, put, scene, text, there } from './story.mjs'

after(cleanup)

const TODO = 'working file project/todo.txt\n'

// Processes are slow on Windows. Each story has its own world and session, so four run at a time.
describe('part 5: /agf, its list, and what changes nothing', { concurrency: 4 }, () => {

test('part 5: /agf says how many commands it looked at in this session, and no model takes part', async () => {
  const { s } = await scene()
  assert.ok(s.commands.has('agf'), `not registered at session.start: ${s.why()}`)
  await s.prompt()
  for (let i = 0; i < 7; i++) assert.ok((await s.bash('git status')).ran, s.why())
  const { text: out } = await s.agf()
  assert.ok(hasNumber(out, 7), `7 commands are not in: ${out}`)
  onlyListed(s)
})

test('part 5: the list holds the newest first, with time, command and number of files, and marks what is back', async () => {
  const { w, s } = await scene()
  put(w, 'notes/d.md', 'a fourth note\n')
  await answer(s, 'rm file1.log', 'rm -rf notes', 'rm todo.txt')
  const before = (await s.agf()).text
  const places = ['rm todo.txt', 'rm -rf notes', 'rm file1.log'].map((c) => before.indexOf(c))
  assert.ok(places.every((p) => p >= 0), `a command is missing in: ${before}`)
  assert.deepEqual([...places].sort((a, b) => a - b), places, `not newest first: ${before}`)
  // the entry of a command: its line, and what follows up to the next command
  const commands = ['rm todo.txt', 'rm -rf notes', 'rm file1.log']
  const line = (t, command) => {
    const all = lines(t)
    const from = all.findIndex((l) => l.includes(command))
    const to = all.findIndex((l, i) => i > from && commands.some((c) => l.includes(c)))
    return all.slice(from, to < 0 ? from + 1 : to).join('\n')
  }
  assert.match(before, /\d{1,2}[:.h]\d{2}/, 'no time')
  assert.match(line(before, 'rm -rf notes'), /(^|[^\w.:-])4([^\w.:-]|$)/, 'no number of files')
  await s.agf('undo 2')
  const afterwards = (await s.agf()).text
  assert.notEqual(line(afterwards, 'rm -rf notes'), line(before, 'rm -rf notes'), 'the set is not marked as back')
  assert.equal(line(afterwards, 'rm todo.txt'), line(before, 'rm todo.txt'))
})

test('part 5: ten sets at most, and how many more there are', async () => {
  const { w, s } = await scene()
  const names = Array.from({ length: 13 }, (_, i) => `u${String(i + 1).padStart(2, '0')}.txt`)
  for (const n of names) put(w, n, `old ${n}\n`)
  await answer(s, ...names.map((n) => `rm ${n}`))
  const { text: out } = await s.agf()
  assert.deepEqual(names.filter((n) => out.includes(`rm ${n}`)), names.slice(3), out)
  const rest = lines(out).filter((l) => !l.includes('rm u')).join('\n')
  assert.ok(hasNumber(rest, 3), `the 3 sets that are not shown are not counted: ${out}`)
})

test('part 5: a number that is not in the list and any other word change nothing', async () => {
  const { w, s } = await scene()
  await answer(s, 'rm todo.txt')
  for (const args of ['undo 99', 'undo 0']) {
    const { text: out } = await s.agf(args)
    assert.ok(out.length > 0, `/agf ${args} says nothing`)
    assert.ok(!there(w, 'todo.txt'), `/agf ${args} brought something back`)
  }
  for (const args of ['help', 'redo', 'undo everything now']) {
    const { text: out } = await s.agf(args)
    assert.match(out, /undo/, `/agf ${args} shows no help: ${out}`)
    assert.ok(!there(w, 'todo.txt'), `/agf ${args} brought something back`)
  }
  await s.agf('undo')
  assert.equal(text(w, 'todo.txt'), TODO, 'the set was used up by a command that should change nothing')
})

test('part 5: with nothing ever destroyed, /agf undo says so and points to /agf', async () => {
  const { s } = await scene()
  assert.match((await s.agf('undo')).text, /\/agf/)
})

})
