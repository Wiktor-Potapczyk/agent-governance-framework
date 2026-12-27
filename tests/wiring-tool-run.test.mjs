// Wiring contract part 2: the moment the command runs.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { after, describe, test } from 'node:test'
import { cleanup } from './helpers.mjs'
import { at, bytes, put, scene, snapshot, text, there } from './story.mjs'

after(cleanup)

const UNKNOWN = 'rm -rf "$SOME_UNKNOWN_NAME"'
const NET = 'git reflog expire --expire=now --all'

// Processes are slow on Windows. Each story has its own world and session, so four run at a time.
describe('part 2: the moment the command runs', { concurrency: 4 }, () => {

test('part 2: a person who says yes gets the command, and the untracked file it also destroys comes back', async () => {
  const { w, s } = await scene()
  const before = bytes(w, 'todo.txt')
  await s.prompt()
  const call = await s.bash(`rm todo.txt && ${NET}`)
  assert.equal(call.decision, 'ask', s.why())
  assert.ok(call.ran, `${call.denied} ${s.why()}`)
  assert.ok(!there(w, 'todo.txt'))
  await s.answer()
  await s.agf('undo')
  assert.ok(there(w, 'todo.txt'), 'the file is not back')
  assert.ok(bytes(w, 'todo.txt').equals(before))
})

test('part 2: a person who says no keeps everything, and that yes is not there for a later call', async () => {
  const { w, s } = await scene()
  await s.prompt()
  const command = `rm todo.txt && ${NET}`
  const call = await s.bash(command, { yes: false })
  assert.equal(call.ran, false)
  // the same command again, under a new id that AGF never asked about
  const later = await s.run(command)
  assert.equal(later.ran, false, 'it ran without a question')
  assert.ok(later.out.deny?.length > 5)
  assert.ok(there(w, 'todo.txt'))
})

test('part 2: an ask or an unknown target that AGF did not raise for the call does not run', async () => {
  const { w, s } = await scene()
  await s.prompt()
  for (const command of [`rm todo.txt && ${NET}`, `rm todo.txt; ${UNKNOWN}`]) {
    const run = await s.run(command)
    assert.equal(run.ran, false, `${command} ran`)
    assert.ok(run.out.deny?.length > 10, `${command}: no reason`)
  }
  assert.ok(there(w, 'todo.txt'))
})

test('part 2: two questions that are open at the same time both count', async () => {
  const { s } = await scene()
  await s.prompt()
  const commands = [NET, 'git gc --prune=now']
  for (const [i, command] of commands.entries()) assert.equal((await s.check(command, { id: `open-${i}` })).decision, 'ask', s.why())
  for (const [i, command] of commands.entries()) {
    const run = await s.run(command, { id: `open-${i}` })
    assert.ok(run.ran, `${command}: ${run.out.deny} ${s.why()}`)
  }
})

test('part 2: judged again before it runs: a change while the person decides can stop it', async () => {
  const { w, s } = await scene()
  await s.prompt()
  // harmless at the check; at the run it holds more bytes than AGF can keep (a sparse 200 MB file)
  const call = await s.bash('rm -rf notes', {
    meanwhile: () => {
      s.advance(60_000)
      fs.closeSync(fs.openSync(at(w, 'notes/huge.bin'), 'w'))
      fs.truncateSync(at(w, 'notes/huge.bin'), 200_000_001)
    },
  })
  assert.equal(call.decision, 'allow')
  assert.equal(call.ran, false, 'it ran although nobody was asked and no copy can hold it')
  assert.ok(call.denied?.length > 10)
  assert.ok(there(w, 'notes/huge.bin') && there(w, 'notes/a.md'))
})

test('part 2: a minute passes before the yes and a new file appears: it is kept too', async () => {
  const { w, s } = await scene()
  await s.prompt()
  const call = await s.bash(`rm -rf notes && ${NET}`, {
    meanwhile: () => { s.advance(60_000); put(w, 'notes/late.md', 'written while the question was open\n') },
  })
  assert.equal(call.decision, 'ask', s.why())
  assert.ok(call.ran, `${call.denied} ${s.why()}`)
  assert.ok(!there(w, 'notes'))
  await s.answer()
  await s.agf('undo 1')
  assert.equal(text(w, 'notes/late.md'), 'written while the question was open\n')
  assert.equal(text(w, 'notes/a.md'), 'working file project/notes/a.md\n')
})

test('part 2: the same with a question of the mode, not of AGF', async () => {
  const { w, s } = await scene()
  await s.prompt()
  const call = await s.bash('rm -rf notes', {
    base: { decision: 'ask' },
    meanwhile: () => { s.advance(60_000); put(w, 'notes/late.md', 'late\n') },
  })
  assert.ok(call.ran, `${call.denied} ${s.why()}`)
  await s.answer()
  await s.agf('undo 1')
  assert.equal(text(w, 'notes/late.md'), 'late\n')
})

for (const moment of ['before the check', 'between the check and the run']) {
  test(`part 2: a copy cannot be made (the data folder is a file, ${moment}): the command does not run`, async () => {
    const { w, s } = await scene()
    await s.prompt()
    const block = () => {
      fs.rmSync(s.dataDir, { recursive: true, force: true })
      fs.writeFileSync(s.dataDir, 'not a folder')
    }
    if (moment === 'before the check') block()
    const before = snapshot(w, 'notes')
    const call = await s.bash('rm -rf notes', moment === 'before the check' ? {} : { meanwhile: block })
    assert.equal(call.ran, false, 'the command ran without a copy')
    const reason = call.denied ?? call.reason
    assert.match(String(reason), /agf|cop|keep|kept|sav/i, 'the reason does not say why')
    assert.deepEqual(snapshot(w, 'notes'), before)
  })
}

})
