// Wiring contract parts 3 and 4: answers, old files, and the line under the answer.
import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { cleanup } from './helpers.mjs'
import { answer, onlyListed, put, scene, snapshot, text, there } from './story.mjs'

after(cleanup)

const UNDO = /\/agf undo/
const FIVE = ['alpha.txt', 'bravo.txt', 'charlie.txt', 'delta.txt', 'echo.txt']
const named = (line, names) => names.filter((n) => line.includes(n))

// Processes are slow on Windows. Each story has its own world and session, so four run at a time.
describe('parts 3 and 4: answers, old files, and the line under the answer', { concurrency: 4 }, () => {

test('part 4: an untracked folder is deleted: the line names it, /agf undo brings it back byte for byte', async () => {
  const { w, s } = await scene()
  const before = snapshot(w, 'notes')
  const { line } = await answer(s, 'rm -rf notes')
  assert.ok(!there(w, 'notes'))
  assert.ok(line, `no line. Hook failures: ${s.why()}`)
  assert.match(line, UNDO)
  assert.ok(/notes|a\.md|b\.md|c\.md/.test(line), line)
  assert.ok(/(^|[^\w.-])3([^\w.-]|$)/.test(line), `the number of files is missing: ${line}`)
  await s.agf('undo')
  assert.deepEqual(snapshot(w, 'notes'), before)
  onlyListed(s)
})

test('part 4: of five files the line says five and names three at most', async () => {
  const { w, s } = await scene()
  for (const name of FIVE) put(w, `five/${name}`, `old ${name}\n`)
  const { line } = await answer(s, 'rm -rf five')
  assert.ok(line, s.why())
  assert.ok(/(^|[^\w.-])5([^\w.-]|$)/.test(line), line)
  const names = named(line, FIVE)
  assert.ok(names.length >= 1 && names.length <= 3, `names ${names.length} files: ${line}`)
})

test('part 3: a file that Claude made in the same answer is kept, but the line does not mention it', async () => {
  const { w, s } = await scene()
  await s.prompt()
  assert.ok((await s.bash('echo made by Claude > fresh-made.txt')).ran, s.why())
  assert.ok((await s.bash('rm fresh-made.txt')).ran, s.why())
  assert.equal((await s.answer()).line, null)
  await s.agf('undo 1')
  assert.equal(text(w, 'fresh-made.txt'), 'made by Claude\n')
})

test('part 3: beside an old file, only the old one is named', async () => {
  const { s } = await scene()
  await s.prompt()
  assert.ok((await s.bash('echo made by Claude > fresh-made.txt')).ran, s.why())
  assert.ok((await s.bash('rm fresh-made.txt todo.txt')).ran, s.why())
  const { line } = await s.answer()
  assert.ok(line, s.why())
  assert.match(line, /todo\.txt/)
  assert.doesNotMatch(line, /fresh-made/)
})

test('part 3: a file of the answer before is old in the next one', async () => {
  const { s } = await scene()
  await answer(s, 'echo made earlier > earlier.txt')
  const { line } = await answer(s, 'rm earlier.txt')
  assert.ok(line, s.why())
  assert.match(line, /earlier\.txt/)
})

test('part 3: a subagent does not begin an answer of its own', async () => {
  const { s } = await scene()
  await s.prompt()
  assert.ok((await s.bash('echo made by Claude > fresh-made.txt')).ran, s.why())
  await s.prompt('Tidy up.', { agentId: 'agent-1' })
  assert.ok((await s.bash('rm fresh-made.txt', { agentId: 'agent-1' })).ran, s.why())
  assert.equal((await s.answer('Sub done.', { agentId: 'agent-1' })).line, null, 'a line under the answer of a subagent')
  assert.equal((await s.answer()).line, null)
})

test('part 3: the commands of a subagent belong to the answer in which it first started', async () => {
  const { s } = await scene()
  await s.prompt()
  await s.prompt('Run in the background.', { agentId: 'agent-1' })
  assert.ok((await s.bash('echo made by Claude > fresh-made.txt')).ran, s.why())
  await s.answer()
  await s.prompt('Next thing.')
  await s.prompt('Go on.', { agentId: 'agent-1' })
  assert.ok((await s.bash('rm fresh-made.txt', { agentId: 'agent-1' })).ran, s.why())
  assert.equal((await s.answer()).line, null, 'the file was made during the answer the subagent belongs to')
})

test('part 4: content that did not change is no news; changed content is', async () => {
  const { w, s } = await scene()
  put(w, 'twin.txt', 'the same content\n')
  put(w, 'other-twin.txt', 'the same content\n')
  assert.equal((await answer(s, 'cp twin.txt other-twin.txt')).line, null)
  const { line } = await answer(s, 'cp todo.txt other-twin.txt')
  assert.ok(line, s.why())
  assert.match(line, /other-twin\.txt/)
  assert.match(line, UNDO)
})

test('part 4: a command that was allowed to delete but did not gets no line', async () => {
  const { w, s } = await scene()
  await s.prompt()
  assert.ok((await s.bash('false && rm todo.txt')).ran, s.why())
  assert.equal((await s.answer()).line, null)
  assert.ok(there(w, 'todo.txt'))
})

})
