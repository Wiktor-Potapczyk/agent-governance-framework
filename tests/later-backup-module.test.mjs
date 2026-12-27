// Wider contract part 8: "Part 8" (AGF_CALLS) and "Part 10" (tool.call). claude.mjs does not fire
// tool.call; helpers6.mjs does.
import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { cleanup } from './helpers.mjs'
import { callHooks, captureDollar, inputFor, open, script, session, toolCall } from './helpers6.mjs'

after(cleanup)

const T = { timeout: 60000 }
const calls = (s) => s.env.AGF_CALLS
const RESULT = () => ({ ref: 1, result: { stdout: 'x\n', stderr: '', interrupted: false }, text: 'x\n' })

/** Ends an open call and waits for it. */
async function end(call, out = RESULT()) {
  call.finish(out)
  return call.done
}

describe('part 10: tool.call passes every call on unchanged', { concurrency: 4 }, () => {
  test('a hook on tool.call is registered for Bash and for Monitor', T, async () => {
    const { s } = await session()
    for (const tool of ['Bash', 'Monitor']) {
      assert.ok(callHooks(s, { tool, tool_use_id: 'a', command: 'ls' }).length, `no tool.call hook for ${tool}`)
    }
  })

  test('the event and the result are not changed, also a deny, also a risky command', T, async () => {
    const { s } = await session()
    for (const [tool, command, out] of [
      ['Bash', 'rm -rf notes', RESULT()],
      ['Bash', 'rm -rf "$UNKNOWN"', { deny: 'from below' }],
      ['Monitor', 'git status', { ref: 2, isError: true, result: 'boom', text: 'boom' }],
    ]) {
      const e = { tool, tool_use_id: `id-${command}`, command }
      const seen = []
      const got = await toolCall(s, e, (x) => { seen.push(x); return structuredClone(out) })
      assert.equal(seen.length, 1, `next must be called once: ${command}`)
      assert.deepEqual(got, out, command)
      assert.deepEqual(e, { tool, tool_use_id: `id-${command}`, command }, 'the event was changed')
    }
  })
})

describe('part 8: AGF_CALLS counts the calls that wait for their permission check', { concurrency: 4 }, () => {
  test('it is 0 after session.start, also when a value was left over', T, async () => {
    const { s } = await session({ start: false })
    s.env.AGF_CALLS = '7'
    await s.start()
    assert.equal(calls(s), '0', s.why())
  })

  for (const tool of ['Bash', 'Monitor']) {
    test(`${tool}: 1 when next is called, 0 after the permission check, 0 after the end`, T, async () => {
      const { s } = await session()
      const a = open(s, 'a', { tool })
      assert.equal(await a.entered, '1', 'the new value must be there before next is called')
      await s.check('echo hi', { tool, id: 'a' })
      assert.equal(calls(s), '0', `after the check: ${s.why()}`)
      await end(a)
      assert.equal(calls(s), '0', 'the end took the call away a second time')
    })
  }

  test('a call of another tool does not count', T, async () => {
    const { s } = await session()
    let inside
    await toolCall(s, { tool: 'Read', tool_use_id: 'r', file_path: 'x' }, () => { inside = calls(s); return RESULT() })
    assert.equal(inside, '0')
    assert.equal(calls(s), '0')
  })

  test('two calls wait at once: 2, then 1, then 0; also with calls of subagents', T, async () => {
    const { s } = await session()
    const a = open(s, 'a', { agentId: 'agent-1' })
    assert.equal(await a.entered, '1')
    const b = open(s, 'b', { tool: 'Monitor' })
    assert.equal(await b.entered, '2')
    await s.check('echo hi', { id: 'b', tool: 'Monitor' })
    assert.equal(calls(s), '1', s.why())
    await s.check('echo hi', { id: 'a', agentId: 'agent-1' })
    assert.equal(calls(s), '0', s.why())
    await end(a)
    await end(b)
    assert.equal(calls(s), '0')
  })

  test('two calls that start at the same moment are both counted', T, async () => {
    const { s } = await session()
    const many = ['a', 'b', 'c'].map((id) => open(s, id))
    await Promise.all(many.map((c) => c.entered))
    assert.equal(calls(s), '3')
    await Promise.all(many.map((c) => end(c)))
    assert.equal(calls(s), '0')
  })

  test('a call that ends without a permission check takes itself away', T, async () => {
    const { s } = await session()
    for (const out of [RESULT(), { deny: 'another mod refused before the check' }]) {
      const a = open(s, `a${Math.random()}`)
      assert.equal(await a.entered, '1')
      await end(a, out)
      assert.equal(calls(s), '0', JSON.stringify(out))
    }
  })

  test('also when next throws, at once or later', T, async () => {
    const { s } = await session()
    const a = open(s, 'a')
    assert.equal(await a.entered, '1')
    a.break(new Error('the tool failed'))
    await assert.rejects(a.done)
    assert.equal(calls(s), '0', 'after a rejected next')
    await toolCall(s, { tool: 'Bash', tool_use_id: 'b', command: 'echo hi' }, () => { throw new Error('at once') }).catch(() => {})
    assert.equal(calls(s), '0', 'after a next that threw at once')
  })

  test('one ends without a check while another waits: 1 stays', T, async () => {
    const { s } = await session()
    const a = open(s, 'a')
    await a.entered
    const b = open(s, 'b')
    assert.equal(await b.entered, '2')
    await end(a)
    assert.equal(calls(s), '1')
    await s.check('echo hi', { id: 'b' })
    assert.equal(calls(s), '0', s.why())
    await end(b)
  })

  test('a checked call that ends does not take away a second time: the waiting one stays counted', T, async () => {
    const { s } = await session()
    const a = open(s, 'a')
    await a.entered
    const b = open(s, 'b')
    await b.entered
    await s.check('echo hi', { id: 'a' })
    assert.equal(calls(s), '1', s.why())
    await end(a)
    assert.equal(calls(s), '1', 'the end of the checked call took the other one away')
    await end(b)
    assert.equal(calls(s), '0')
  })

  test('a permission check without a call id never makes the number wrong', T, async () => {
    const { s } = await session()
    const $ = await captureDollar(s)
    await $.tool.check({ tool: 'Bash', input: { command: 'echo hi' } })
    assert.equal(calls(s), '0', 'with nothing waiting')
    const a = open(s, 'a')
    await a.entered
    await $.tool.check({ tool: 'Bash', input: { command: 'echo hi' } })
    await $.tool.check({ tool: 'Bash', input: { command: 'rm todo.txt' } })
    assert.equal(calls(s), '1', s.why())
    await end(a)
    assert.equal(calls(s), '0')
  })

  test('a check for an unknown id, and a second check of one call, never make it wrong', T, async () => {
    const { s } = await session()
    await s.check('echo hi', { id: 'nobody' })
    assert.equal(calls(s), '0', 'with nothing waiting')
    const a = open(s, 'a')
    await a.entered
    const b = open(s, 'b')
    await b.entered
    await s.check('echo hi', { id: 'nobody' })
    assert.equal(calls(s), '2', s.why())
    await s.check('echo hi', { id: 'a' })
    await s.check('echo hi', { id: 'a' })
    assert.equal(calls(s), '1', 'the second check of one call took another call away')
    await end(a)
    await end(b)
    assert.equal(calls(s), '0')
  })

  test('a call that starts again under another id, after and inside the first one', T, async () => {
    const { s } = await session()
    const a = open(s, 'first')
    await a.entered
    await end(a, { deny: 'start again' })
    const b = open(s, 'second')
    assert.equal(await b.entered, '1')
    await s.check('echo hi', { id: 'second' })
    assert.equal(calls(s), '0', s.why())
    await end(b)
    assert.equal(calls(s), '0')

    const outer = open(s, 'outer')
    await outer.entered
    const inner = open(s, 'inner')
    await inner.entered
    await s.check('echo hi', { id: 'inner' })
    await end(inner)
    assert.equal(calls(s), '1', 'the first id still waits')
    await end(outer)
    assert.equal(calls(s), '0')
  })

  for (const [what, command, base] of [
    ['a deny from below', 'rm todo.txt', { decision: 'deny', reason: 'below' }],
    ['a deny of AGF itself', 'rm -rf "$SOME_UNKNOWN_NAME"', undefined],
    ['an ask of AGF', 'git reflog expire --expire=now --all', undefined],
  ]) {
    test(`the permission check takes the call away when it ends in ${what}`, T, async () => {
      const { s } = await session()
      const a = open(s, 'a', { command })
      await a.entered
      await s.check(command, { id: 'a', base })
      assert.equal(calls(s), '0', s.why())
      await end(a, { deny: 'no' })
      assert.equal(calls(s), '0')
    })
  }

  test('the permission check takes the call away also when AGF fails in it', T, async () => {
    const { s } = await session()
    const a = open(s, 'a', { command: 'rm todo.txt' })
    await a.entered
    s.fault = (name) => (/^(process\.run|fs\.)/.test(name) ? 'reject' : undefined)
    await s.check('rm todo.txt', { id: 'a' })
    s.release()
    assert.equal(calls(s), '0', s.why())
    await end(a, { deny: 'no' })
  })

  test('the ordinary hook lets a risky command of a waiting call through, and only then', T, async () => {
    const { s } = await session()
    const hook = () => script(inputFor('rm todo.txt'),
      { AGF_ALIVE: s.env.AGF_ALIVE, AGF_CALLS: s.env.AGF_CALLS, CLAUDE_CODE_SESSION_ID: s.id })
    assert.equal((await hook()).code, 2, 'no call waits')
    const a = open(s, 'a', { command: 'rm todo.txt' })
    await a.entered
    assert.equal((await hook()).code, 0, 'the call waits for its check')
    await s.check('rm todo.txt', { id: 'a' })
    await end(a)
    assert.equal((await hook()).code, 2, 'the call is over')
  })
})

describe('part 10: a failing $.env.set does not stop a harmless call', { concurrency: 4 }, () => {
  for (const how of ['reject', 'throw']) {
    test(`tool.call goes on, once, with its result (${how}), and later calls are counted right`, T, async () => {
      const { s } = await session()
      let count = 0
      const got = await toolCall(s, { tool: 'Bash', tool_use_id: 'a', command: 'echo hi' },
        () => { count++; return RESULT() }, { setFails: how })
      assert.equal(count, 1)
      assert.deepEqual(got, RESULT())
      const b = open(s, 'b')
      assert.equal(await b.entered, '1', 'the failed call is still counted')
      await end(b)
      assert.equal(calls(s), '0')
    })
  }
})
