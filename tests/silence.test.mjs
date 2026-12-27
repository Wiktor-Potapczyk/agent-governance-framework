// Commands that lose nothing get exactly "pass".
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { judge } from '../src/judge.js'
import { createNodeHost } from '../src/host-node.js'
import { cleanup, fill, hostFor, sharedWorld, skipReason } from './helpers.mjs'
import { SILENT } from './rows.mjs'

after(cleanup)

describe('silence', { concurrency: 6 }, () => {
  for (const row of SILENT) {
    it(JSON.stringify(row.command), { skip: skipReason(row), timeout: 60000 }, async () => {
      const w = await sharedWorld(row.setup)
      const command = fill(w, row.command)
      const verdict = await judge({ tool: 'Bash', command, cwd: w.project, project: w.project }, hostFor(createNodeHost, w))
      assert.deepEqual(verdict, { answer: 'pass' }, `${row.command}\nloses nothing, got ${JSON.stringify(verdict)}`)
    })
  }
})
