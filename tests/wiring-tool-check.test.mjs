// Wiring contract part 1: the permission check.
import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { cleanup, git } from './helpers.mjs'
import { age, at, onlyListed, scene, text, there } from './story.mjs'

after(cleanup)

const UNKNOWN = 'rm -rf "$SOME_UNKNOWN_NAME"'
const NET = 'git reflog expire --expire=now --all'

// Processes are slow on Windows. Each story has its own world and session, so four run at a time.
describe('part 1: the permission check', { concurrency: 4 }, () => {

test('part 1: a deny from below comes back unchanged, whatever the command is', async () => {
  const { s } = await scene()
  const base = { decision: 'deny', reason: 'a rule of the person', rule: 'Bash(rm:*)' }
  for (const command of ['rm todo.txt', UNKNOWN, NET, 'git status']) {
    assert.deepEqual(await s.check(command, { base }), base, command)
  }
  onlyListed(s)
})

test('part 1: pass and keep return the answer from below unchanged, also ask and allow', async () => {
  const { w, s } = await scene()
  for (const base of [
    { decision: 'allow', reason: 'allowed below', rule: 'Bash' },
    { decision: 'ask', reason: 'the mode asks' },
  ]) {
    for (const command of ['git status', 'rm todo.txt', 'rm -rf notes']) {
      assert.deepEqual(await s.check(command, { base }), base, `${command} over ${base.decision}: ${s.why()}`)
    }
  }
  assert.ok(there(w, 'todo.txt'), 'the check changed the project')
})

test('part 1: an unknown target is denied with a reason, over allow and over ask', async () => {
  const { s } = await scene()
  for (const decision of ['allow', 'ask']) {
    const out = await s.check(UNKNOWN, { base: { decision } })
    assert.equal(out.decision, 'deny', s.why())
    assert.ok(out.reason?.length > 10, 'no reason for Claude to read')
  }
})

test('part 1: a command that a copy cannot undo is asked about, never allowed', async () => {
  const { s } = await scene()
  for (const command of [NET, 'rm -rf "$PWD"']) {
    for (const decision of ['allow', 'ask']) {
      const out = await s.check(command, { base: { decision } })
      assert.equal(out.decision, 'ask', `${command}: ${s.why()}`)
      assert.ok(out.reason?.length > 10, `${command}: no reason for the person`)
    }
  }
})

test('part 1: a Bash call without a command goes on unchanged', async () => {
  const { s } = await scene()
  const base = { decision: 'ask', reason: 'from below' }
  assert.deepEqual(await s.check(undefined, { input: {}, base }), base, s.why())
})

test('part 1: Monitor carries a command too: judged at the check, kept at the run', async () => {
  const { w, s } = await scene()
  await s.prompt()
  assert.equal((await s.check(UNKNOWN, { tool: 'Monitor' })).decision, 'deny', s.why())
  const call = await s.bash('rm todo.txt', { tool: 'Monitor' })
  assert.ok(call.ran, `${call.reason} ${call.denied} ${s.why()}`)
  assert.ok(!there(w, 'todo.txt'))
  await s.answer()
  await s.agf('undo')
  assert.equal(text(w, 'todo.txt'), 'working file project/todo.txt\n')
})

test('part 2: the result of the tool comes back unchanged', async () => {
  const { s } = await scene()
  await s.prompt()
  for (const command of ['echo hello', 'rm todo.txt', 'false']) {
    const call = await s.bash(command)
    assert.ok(call.ran, `${command}: ${s.why()}`)
    assert.deepEqual(call.out, call.core, command)
  }
  onlyListed(s)
})

test('part 1 and 2: relative paths are judged where the shell stands after a cd', async () => {
  const { w, s } = await scene()
  await s.prompt()
  assert.ok((await s.bash('cd notes')).ran, s.why())
  const call = await s.bash('rm a.md')
  assert.ok(call.ran, `${call.reason} ${call.denied}`)
  assert.ok(!there(w, 'notes/a.md'))
  await s.answer()
  await s.agf('undo')
  assert.equal(text(w, 'notes/a.md'), 'working file project/notes/a.md\n')
})

test('part 1: a subagent that works in another folder is judged in its own folder', async () => {
  const { w, s } = await scene()
  await s.prompt()
  s.setCwd('agent-1', at(w, 'notes'))
  await s.prompt('Look at the notes.', { agentId: 'agent-1' })
  // there is no a.md where the main session stands
  const call = await s.bash('rm a.md', { agentId: 'agent-1' })
  assert.ok(call.ran, `${call.reason} ${call.denied} ${s.why()}`)
  await s.answer('Done.', { agentId: 'agent-1' })
  await s.answer()
  await s.agf('undo')
  assert.ok(there(w, 'notes/a.md'), 'the file of the subagent is not back')
})

test('part 2: run without a preceding check, a harmless keep still keeps first', async () => {
  const { w, s } = await scene()
  await s.prompt()
  const run = await s.run('rm todo.txt')
  assert.ok(run.ran, `${run.out.deny} ${s.why()}`)
  await s.answer()
  await s.agf('undo')
  assert.ok(there(w, 'todo.txt'))
})

test('part 8: AGF_ALIVE holds the id of the session, from its start and again at each prompt', async () => {
  const { s } = await scene({ start: false })
  const start = await s.start()
  assert.deepEqual(start, { cwd: s.project })
  assert.equal(s.env.AGF_ALIVE, s.id, `after session.start: ${s.why()}`)
  delete s.env.AGF_ALIVE
  await s.prompt()
  assert.equal(s.env.AGF_ALIVE, s.id, 'after turn.start')
  s.id = `${s.id}-next`
  await s.prompt()
  assert.equal(s.env.AGF_ALIVE, s.id, 'after turn.start in a session with a new id')
})

test('part 2: a command that loses nothing leaves no copy behind', async () => {
  const { w, s } = await scene()
  await s.prompt()
  git(w.project, 'status')
  age(w.project)
  for (const command of ['git status', 'ls', 'echo "rm -rf notes"']) assert.ok((await s.bash(command)).ran, s.why())
  assert.equal((await s.answer()).line, null)
})

})
