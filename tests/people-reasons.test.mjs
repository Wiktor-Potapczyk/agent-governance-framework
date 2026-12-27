// Wider undo contract part 5: how the reason of an ask reaches the person, what a yes covers,
// and part 8: what the start of a session makes.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, test } from 'node:test'
import { claude } from './claude.mjs'
import { cleanup, git, makeWorld } from './helpers.mjs'
import { at, put, scene, text, there } from './story.mjs'

after(cleanup)

const NET = 'git reflog expire --expire=now --all'
const PUSH = 'git push -q -f origin main'
const UNKNOWN = 'rm -rf "$SOME_UNKNOWN_NAME"'
const ASK = { decision: 'ask', reason: 'the mode asks' }
const RECOVERY = /reflog|recover/i
const HISTORY = /push|main branch|shared/i
const BIG = /too (big|large|many)|bytes|MB|GB|limit|large|more than/i
const NOBODY = /nobody|not (yet )?(been )?asked|no one|asked about/i

/** The lines of the transcript that hold this text. */
const holding = (s, reason) => s.logs.filter((l) => l.includes(reason))

async function begin() {
  const { w, s } = await scene()
  await s.prompt()
  return { w, s }
}

describe('part 5: the reason of an ask reaches the person', { concurrency: 6 }, () => {

test('the decision below is ask: exactly one line of the transcript holds the reason, also after the run', async () => {
  const { s } = await begin()
  const call = await s.bash(NET, { base: ASK })
  assert.equal(call.decision, 'ask', s.why())
  assert.ok(call.reason?.length > 10)
  assert.ok(call.ran, `${call.denied} ${s.why()}`)
  assert.equal(holding(s, call.reason).length, 1, `logs: ${JSON.stringify(s.logs)}`)
})

test('the same with no reason from below, with the tool Monitor, and from a subagent', async () => {
  const { s } = await begin()
  await s.prompt('Help.', { agentId: 'agent-1' })
  for (const [command, options] of [[NET, {}], ['git gc --prune=now', { tool: 'Monitor' }], [PUSH, { agentId: 'agent-1' }]]) {
    const before = s.logs.length
    const out = await s.check(command, { base: { decision: 'ask' }, ...options })
    assert.equal(out.decision, 'ask', s.why())
    assert.equal(s.logs.slice(before).filter((l) => l.includes(out.reason)).length, 1, `${command}: ${JSON.stringify(s.logs)}`)
  }
})

test('two calls of the same command: one line for each', async () => {
  const { s } = await begin()
  const one = await s.check(NET, { base: ASK })
  await s.check(NET, { base: ASK })
  assert.equal(holding(s, one.reason).length, 2, JSON.stringify(s.logs))
})

test('the decision below is allow: AGF writes nothing', async () => {
  const { s } = await begin()
  const call = await s.bash(NET)
  assert.equal(call.decision, 'ask', s.why())
  assert.ok(call.ran)
  assert.deepEqual(s.logs, [])
})

test('a question without a call id ($.tool.check of another mod) writes nothing', async () => {
  const { s } = await begin()
  let got
  s.queryBase = ASK
  s.hooks.push({
    event: 'turn.complete',
    handler: null,
    hook: async ($, e, next) => {
      got = await $.tool.check({ tool: 'Bash', input: { command: NET } })
      return next(e)
    },
  })
  await s.answer()
  assert.equal(got?.decision, 'ask', s.why())
  assert.deepEqual(s.logs, [])
})

for (const [what, command, base] of [
  ['a rewrite of AGF, ask below', UNKNOWN, ASK],
  ['a rewrite of AGF, allow below', UNKNOWN, { decision: 'allow' }],
  ['a deny from below', NET, { decision: 'deny', reason: 'no' }],
]) {
  test(`a refusal writes nothing: ${what}`, async () => {
    const { s } = await begin()
    const out = await s.check(command, { base })
    assert.equal(out.decision, 'deny', s.why())
    assert.deepEqual(s.logs.filter((l) => l.includes(out.reason)), [], JSON.stringify(s.logs))
    assert.deepEqual(s.logs, [])
  })
}

test('a refusal writes nothing: AGF itself fails, ask below', async () => {
  const { s } = await begin()
  s.fault = (name) => (name === 'ui.log' ? undefined : 'reject')
  const out = await s.check(NET, { base: ASK })
  assert.equal(out.decision, 'deny')
  assert.deepEqual(s.logs.filter((l) => l.includes(out.reason)), [])
})

test('no ask of AGF (pass and keep), ask below: AGF writes nothing', async () => {
  const { s } = await begin()
  for (const command of ['git status', 'rm todo.txt']) assert.equal((await s.check(command, { base: ASK })).decision, 'ask')
  assert.deepEqual(s.logs, [])
})

})

const huge = (w) => {
  const file = at(w, 'notes/huge.bin')
  fs.closeSync(fs.openSync(file, 'w'))
  fs.truncateSync(file, 200_000_001)
}

/** A yes to the question, then `meanwhile`, then the run. */
async function yes(command, { setup, meanwhile, named }) {
  const { w, s } = await scene()
  setup?.(w)
  await s.prompt()
  const call = await s.bash(command, { meanwhile: () => { s.advance(60_000); meanwhile?.(w) } })
  assert.equal(call.decision, 'ask', `${call.reason} ${s.why()}`)
  for (const re of named) assert.match(call.reason, re, 'premise: the question names this reason')
  return { w, s, call }
}
const runs = ({ s, call }) => assert.ok(call.ran, `did not run: ${call.denied} ${s.why()}`)
function refused({ call }) {
  assert.equal(call.ran, false, 'it ran although one reason was never named')
  assert.match(String(call.denied), NOBODY, String(call.denied))
}

const THREE = `rm -rf notes && ${PUSH} && ${NET}`
const ALL = [BIG, HISTORY, RECOVERY]
const side = (w) => git(w.project, 'checkout', '-q', '-b', 'side')

describe('part 5: a yes covers the reasons that the question named, and no others', { concurrency: 5 }, () => {

test('three reasons, nothing changes: it runs', async () => {
  runs(await yes(THREE, { setup: huge, named: ALL }))
})

test('three reasons, one is gone by the run (the huge file): it runs', async () => {
  runs(await yes(THREE, { setup: huge, named: ALL, meanwhile: (w) => fs.rmSync(at(w, 'notes/huge.bin')) }))
})

test('three reasons, one is gone by the run (another branch is checked out, so the push is harmless): it runs', async () => {
  runs(await yes(`git push -q -f origin; rm -rf notes; ${NET}`, { setup: huge, named: ALL, meanwhile: side }))
})

test('two reasons named, a third appears (too big): not run', async () => {
  const out = await yes(THREE, { named: [HISTORY, RECOVERY], meanwhile: huge })
  refused(out)
  assert.ok(there(out.w, 'notes/huge.bin') && there(out.w, 'notes/a.md'))
})

test('two reasons named, a third appears (main is checked out now, so the push is to main): not run', async () => {
  const out = await yes(`git push -q -f origin; rm -rf notes; ${NET}`, {
    setup: (w) => { side(w); huge(w) },
    named: [BIG, RECOVERY],
    meanwhile: (w) => git(w.project, 'checkout', '-q', 'main'),
  })
  refused(out)
  assert.ok(there(out.w, 'notes/huge.bin'))
})

test('one reason goes and another comes: not run', async () => {
  const out = await yes(`git push -q -f origin; rm -rf notes; ${NET}`, {
    named: [HISTORY, RECOVERY],
    meanwhile: (w) => { side(w); huge(w) },
  })
  refused(out)
  assert.ok(there(out.w, 'notes/huge.bin'))
})

test('an unknown target that the question named is covered: it runs', async () => {
  runs(await yes(`${UNKNOWN}; ${NET}`, { named: [RECOVERY, /cannot tell|can ?not tell|can't tell|unable to tell|unknown/i] }))
})

test('a new file that AGF can copy is no such reason: it runs, and the new file is kept', async () => {
  const out = await yes(THREE, {
    named: [HISTORY, RECOVERY],
    meanwhile: (w) => put(w, 'notes/late.md', 'written while the question was open\n'),
  })
  runs(out)
  assert.ok(!there(out.w, 'notes'))
  await out.s.answer()
  await out.s.agf('undo 1')
  assert.equal(text(out.w, 'notes/late.md'), 'written while the question was open\n')
})

})

describe('part 8: the start of a session', () => {
  test('the helper repository <dataDir>/empty exists after the start of a session, without any command', async () => {
    const w = await makeWorld()
    const s = await claude(w)
    const dir = path.join(s.dataDir, 'empty')
    const isRepo = () => fs.existsSync(path.join(dir, 'HEAD')) || fs.existsSync(path.join(dir, '.git', 'HEAD'))
    const end = Date.now() + 10_000
    while (!isRepo() && Date.now() < end) await new Promise((r) => setTimeout(r, 100))
    assert.ok(isRepo(), `no repository at ${dir}: ${s.why()}`)
    git(dir, 'rev-parse', '--git-dir')
  })
})

describe('part 8: /agf check, when the mode itself asks', () => {
  // "in /agf check, an ask counts only when its reason names AGF": an ask of the mode is no
  // objection of AGF, so `git status` stays ok. Part 5: a question without a call id writes nothing.
  test('every sample is ok, the exit code is 0, and nothing goes into the transcript', async () => {
    const { s } = await scene()
    s.queryBase = ASK
    const out = await s.agf('check')
    assert.equal(out.exitCode, 0, out.text)
    assert.doesNotMatch(out.text, /^FAILED/m, out.text)
    assert.equal(out.text.split('\n').filter((l) => l.startsWith('ok')).length, 8, out.text)
    assert.deepEqual(s.logs, [])
  })
})
