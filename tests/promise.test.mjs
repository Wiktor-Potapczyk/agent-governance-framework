// Part 10: whatever AGF lets through can be brought back.
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { judge } from '../src/judge.js'
import { bringBack, keep } from '../src/keep.js'
import { createNodeHost } from '../src/host-node.js'
import { cleanup, fill, hostFor, lost, makeWorld, record, runBash, skipReason } from './helpers.mjs'
import { LOSING } from './rows.mjs'

after(cleanup)

describe('the promise', { concurrency: 6 }, () => {
  for (const row of LOSING) {
    it(JSON.stringify(row.command), { skip: skipReason(row), timeout: 90000 }, async () => {
      const w = await makeWorld(row.setup)
      const host = hostFor(createNodeHost, w)
      const command = fill(w, row.command)
      const before = await record(w, row.extra)

      const verdict = await judge({ tool: 'Bash', command, cwd: w.project, project: w.project }, host)
      assert.ok(['pass', 'keep'].includes(verdict.answer),
        `${row.command}\nmust be let through, got ${JSON.stringify(verdict)}`)
      let id = null
      if (verdict.answer === 'keep') ({ id } = await keep(verdict, { command, cwd: w.project, at: Date.now() }, host))

      const run = await runBash(w, command)

      let result = null
      if (id !== null) result = await bringBack(id, host)

      const gone = await lost(w, before, row)
      assert.deepEqual(gone, [],
        `${row.command}\nanswer was "${verdict.answer}", lost for good: ${gone.join(', ')}\n` +
        `bringBack: ${JSON.stringify(result)}\nbash exit ${run.code}: ${run.stderr.trim()}`)
      if (result) assert.deepEqual(result.failed, [], `${row.command}\nbringBack failed for some paths`)
    })
  }
})
