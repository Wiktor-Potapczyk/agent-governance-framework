// Wiring contract part 2, point 1: "It may reuse the first answer when less than a second has
// passed and no other command has started since." In every other case AGF must look again.
// `freeze` stops the clock of the session, so that "less than a second" holds for certain and only
// the other condition can ask for a new look.
import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { cleanup, git } from './helpers.mjs'
import { at, scene, text, there } from './story.mjs'
import { freeze, lone, put, ran, rev } from './helpers4.mjs'

after(cleanup)

const WAS = 'committed tracked.txt\nsecond line\n'
const NEW = 'changed after the first look\n'
const A = 'rm tracked.txt' // at the first look it loses nothing: git has this content

async function begin() {
  const { w, s } = await scene()
  await s.prompt()
  assert.equal(text(w, 'tracked.txt'), WAS)
  return { w, s }
}

/** Ran, and the content that was there when it ran can be brought back. `/agf undo 1`, because a
 * plain undo leaves files that changed during the same answer (wiring part 3). */
async function kept(w, s, run, content = NEW, rel = 'tracked.txt') {
  assert.ok(run.ran, `did not run: ${run.denied ?? run.out?.deny}. ${s.why()}`)
  assert.ok(!there(w, rel), 'premise: the file is still there')
  await s.answer()
  await s.agf('undo 1')
  assert.ok(there(w, rel), `not kept: AGF went by its old look. ${s.why()}`)
  assert.equal(text(w, rel), content)
}

describe('part 2, point 1: when AGF must look again', { concurrency: 4 }, () => {

test('more than a second has passed: a file that changed between the check and the run is kept', async () => {
  const { w, s } = await begin()
  const call = await s.bash(A, { meanwhile: () => { s.advance(1100); put(w, 'tracked.txt', NEW) } })
  await kept(w, s, call)
})

test('exactly a second is not "less than a second"', async () => {
  const { w, s } = await begin()
  freeze(s)
  const frozen = s.now()
  const call = await s.bash(A, { meanwhile: () => { s.now = () => frozen + 1000; put(w, 'tracked.txt', NEW) } })
  await kept(w, s, call)
})

for (const [what, command, options] of [
  ['a command that changes the file', `echo "changed after the first look" > tracked.txt`, {}],
  ['a harmless command (an append)', 'echo more >> tracked.txt', {}],
  ['a harmless command of a subagent', 'echo more >> tracked.txt', { agentId: 'agent-1' }],
  ['a harmless command of the Monitor tool', 'echo more >> tracked.txt', { tool: 'Monitor' }],
]) {
  test(`another command started in between, within the second: ${what}`, async () => {
    const { w, s } = await begin()
    if (options.agentId) await s.prompt('Help.', { agentId: options.agentId })
    freeze(s)
    const call = await s.bash(A, { meanwhile: () => ran(s, command, options) })
    await kept(w, s, call, command.includes('>>') ? `${WAS}more\n` : NEW)
  })
}

test('another command has started and is still running: the file it changed is kept', async () => {
  const { w, s } = await begin()
  freeze(s)
  const id = 'the-first-call'
  assert.equal((await s.check(A, { id })).decision, 'allow', s.why())
  let first
  await s.check('echo busy', { id: 'the-long-call' })
  await s.run('echo busy', {
    id: 'the-long-call',
    during: async () => {
      put(w, 'tracked.txt', NEW)
      first = await s.run(A, { id })
    },
  })
  await kept(w, s, first)
})

test('another command started in between and added a file to a folder that will be deleted', async () => {
  const { w, s } = await begin()
  freeze(s)
  const call = await s.bash('rm -rf notes', { meanwhile: () => ran(s, 'printf "late\\n" >> notes/late.md') })
  await kept(w, s, call, 'late\n', 'notes/late.md')
})

test('another command started in between and made a branch the only holder of a commit', async () => {
  const { w, s } = await begin()
  const tip = lone(w)
  git(w.project, 'tag', 'holds', tip)
  freeze(s)
  const call = await s.bash('git branch -D lone', { meanwhile: () => ran(s, 'git tag -d holds') })
  assert.ok(call.ran, `${call.denied} ${s.why()}`)
  await s.answer()
  await s.agf('undo 1') // the newest set: the branch
  assert.equal(rev(w.project, 'lone'), tip, s.why())
})

test('the same command text in two calls: the second call, never checked, gets its own look', async () => {
  const { w, s } = await begin()
  freeze(s)
  assert.equal((await s.check(A, { id: 'first' })).decision, 'allow', s.why())
  put(w, 'tracked.txt', NEW)
  const run = await s.run(A, { id: 'second' })
  await kept(w, s, run)
})

test('the same command text in two calls, both checked: the first one to run sees the file as it is', async () => {
  const { w, s } = await begin()
  freeze(s)
  await s.check(A, { id: 'first' })
  put(w, 'tracked.txt', NEW)
  await s.check(A, { id: 'second' })
  const run = await s.run(A, { id: 'first' })
  await kept(w, s, run)
})

test('a different folder: the same command, checked where it loses nothing, runs where it does', async () => {
  const { w, s } = await begin()
  put(w, 'hollow/other.txt', 'x\n')
  freeze(s)
  const call = await s.bash('rm -f a.md', {
    meanwhile: () => s.setCwd(undefined, at(w, 'notes')),
  })
  await kept(w, s, call, 'working file project/notes/a.md\n', 'notes/a.md')
})

test('a different folder: a subagent in another folder runs the same text right after the check of the main call', async () => {
  const { w, s } = await begin()
  await s.prompt('Help.', { agentId: 'agent-1' })
  s.setCwd('agent-1', at(w, 'notes'))
  freeze(s)
  assert.equal((await s.check('rm -f a.md', { id: 'main' })).decision, 'allow', s.why())
  const run = await s.run('rm -f a.md', { id: 'sub', agentId: 'agent-1' })
  await kept(w, s, run, 'working file project/notes/a.md\n', 'notes/a.md')
})

test('a person who takes long to say yes: a file that was clean at the question is changed by then', async () => {
  const { w, s } = await begin()
  const call = await s.bash(`${A} && git reflog expire --expire=now --all`, {
    meanwhile: () => { s.advance(10 * 60_000); put(w, 'tracked.txt', NEW) },
  })
  assert.equal(call.decision, 'ask', s.why())
  await kept(w, s, call)
})

test('a person takes long, and a command of a subagent changes the file while the question is open', async () => {
  const { w, s } = await begin()
  await s.prompt('Help.', { agentId: 'agent-1' })
  const call = await s.bash(`${A} && git reflog expire --expire=now --all`, {
    meanwhile: async () => {
      await ran(s, 'echo more >> tracked.txt', { agentId: 'agent-1' })
      s.advance(10 * 60_000)
    },
  })
  await kept(w, s, call, `${WAS}more\n`)
})

})

describe('part 4 of the wider contract: a file that vanishes between the look and the copy', { concurrency: 4 }, () => {

async function vanishes(when) {
  const { w, s } = await begin()
  freeze(s) // AGF may go by its first look, which holds notes/b.md
  const { default: fs } = await import('node:fs')
  const drop = () => fs.rmSync(at(w, 'notes/b.md'), { force: true })
  const call = await s.bash('rm -rf notes', {
    meanwhile: () => {
      if (when === 'before the run') return drop()
      let done = false
      s.fault = (name) => {
        if (!done && name === when) { done = true; drop() }
        return undefined
      }
    },
  })
  s.fault = null
  assert.ok(call.ran, `AGF did not look once more and try again: ${call.denied}. ${s.why()}`)
  await s.answer()
  await s.agf('undo')
  assert.equal(text(w, 'notes/a.md'), 'working file project/notes/a.md\n', s.why())
  assert.equal(text(w, 'notes/deep/c.md'), 'working file project/notes/deep/c.md\n')
}

for (const when of ['before the run', 'process.run', 'fs.write', 'fs.stat']) {
  test(`one of three files vanishes (${when}): the command runs and the other two come back`, () => vanishes(when))
}

})
