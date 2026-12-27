// Point 2: ask carries files and refs, and keep accepts the verdict.
// Point 3: unreadable.
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { judge } from '../src/judge.js'
import { bringBack, keep, kept } from '../src/keep.js'
import { createNodeHost } from '../src/host-node.js'
import { cleanup, hostFor, lost, record, runBash } from './helpers.mjs'
import { assertListed, sharedWorld2, verdictRows, world } from './helpers2.mjs'
import { ASK_EMPTY, ASK_KEEP, UNREADABLE_VERDICTS } from './rows2.mjs'

after(cleanup)

describe('ask: what the person allows is kept and comes back', { concurrency: 6 }, () => {
  for (const row of ASK_KEEP) {
    it(JSON.stringify(row.command), { timeout: 90000 }, async () => {
      const w = await world(row.setup)
      const host = hostFor(createNodeHost, w)
      const { command } = row
      const before = await record(w)
      const verdict = await judge({ tool: 'Bash', command, cwd: w.project, project: w.project }, host)
      assert.equal(verdict.answer, 'ask', `${command}\n${JSON.stringify(verdict)}`)
      assert.equal(verdict.rule, row.rule, `${command}\n${JSON.stringify(verdict)}`)
      assertListed(command, verdict, w, row.files, row.refs)
      const { id } = await keep(verdict, { command, cwd: w.project, at: Date.now() }, host)
      const [entry] = await kept(host)
      assert.equal(entry.id, id)
      const run = await runBash(w, command)
      const result = await bringBack(id, host)
      assert.deepEqual(result.failed, [], JSON.stringify(result))
      const gone = await lost(w, before)
      assert.deepEqual(gone, [], `${command}\nlost for good: ${gone.join(', ')}\n${JSON.stringify(result)}\nbash: ${run.stderr.trim()}`)
    })
  }
})

describe('ask: empty files and refs', { concurrency: 6 }, () => {
  for (const row of ASK_EMPTY) {
    it(`${row.rule}: ${JSON.stringify(row.command)}`, { timeout: 60000 }, async () => {
      const w = await sharedWorld2(row.setup)
      const host = hostFor(createNodeHost, w, row.limits ? { limits: row.limits } : {})
      const verdict = await judge({ tool: 'Bash', command: row.command, cwd: w.project, project: w.project }, host)
      assert.equal(verdict.answer, 'ask', `${row.command}\n${JSON.stringify(verdict)}`)
      assert.equal(verdict.rule, row.rule, `${row.command}\n${JSON.stringify(verdict)}`)
      assert.ok(typeof verdict.text === 'string' && verdict.text.length > 0)
      assert.deepEqual([verdict.files, verdict.refs], [[], []], `${row.command}\n${JSON.stringify(verdict)}`)
    })
  }
})

verdictRows('unreadable', UNREADABLE_VERDICTS, { judge, createNodeHost })
