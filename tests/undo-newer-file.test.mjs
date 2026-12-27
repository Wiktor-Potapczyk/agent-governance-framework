// Wider undo contract, part 3, "Files": somebody else wrote a newer file after the answer, then /agf undo runs.
// "Any other file [...]: the copy goes next to it, with the ending .agf-kept." It is not a file that Claude left there.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { after, describe, test } from 'node:test'
import { cleanup } from './helpers.mjs'
import { answer, at, scene, text, there } from './story.mjs'

after(cleanup)

const TODO = 'working file project/todo.txt\n'
const LOG1 = 'working file project/file1.log\n'

/**
 * Somebody outside the session saves a file after the answer has ended. Its time is set one minute ahead instead of
 * waiting: that is after every command of the session, also with any slack, and not the time that a command left.
 */
function somebodyWrites(w, rel, content) {
  fs.writeFileSync(at(w, rel), content)
  const later = new Date(Date.now() + 60_000)
  fs.utimesSync(at(w, rel), later, later)
}

/** The command destroys `rel`, the answer ends, somebody writes `newer` there, and then the person types `undo`. */
async function story({ command, rel, old, newer, undo = 'undo', premise }) {
  const { w, s } = await scene()
  assert.equal(text(w, rel), old, 'premise: the old file')
  await answer(s, command)
  premise?.(w)
  somebodyWrites(w, rel, newer)
  const out = (await s.agf(undo)).text
  assert.equal(text(w, rel), newer, `the newer file was overwritten: ${out} ${s.why()}`)
  assert.ok(there(w, `${rel}.agf-kept`), `the copy is not next to it: ${out} ${s.why()}`)
  assert.equal(text(w, `${rel}.agf-kept`), old)
  assert.ok(out.includes(`${rel}.agf-kept`), `the answer does not say under which name the copy went: ${out}`)
  assert.doesNotMatch(out, /\/agf undo \d/, `nothing had to leave its place, yet a set was made: ${out}`)
}

const deleted = { command: 'rm todo.txt', rel: 'todo.txt', old: TODO, premise: (w) => assert.ok(!there(w, 'todo.txt'), 'premise: not deleted') }
const overwritten = {
  command: 'echo replaced > file1.log', rel: 'file1.log', old: LOG1,
  premise: (w) => assert.equal(text(w, 'file1.log'), 'replaced\n', 'premise: not overwritten'),
}

describe('part 3: a newer file of somebody else stays, and the copy goes next to it', { concurrency: 3 }, () => {
  for (const undo of ['undo', 'undo 1']) {
    test(`a deleted untracked file that somebody made again: /agf ${undo}`, () =>
      story({ ...deleted, newer: 'written by somebody else\n', undo }))

    test(`an overwritten file that somebody changed afterwards: /agf ${undo}`, () =>
      story({ ...overwritten, newer: 'written by somebody else\n', undo }))
  }

  // "its size and time have not changed": here only the time tells the two apart
  test('somebody changed the overwritten file without changing its size', () => {
    const newer = 'REPLACED\n'
    assert.equal(newer.length, 'replaced\n'.length, 'premise')
    return story({ ...overwritten, newer })
  })
})
