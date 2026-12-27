// Point 5: removing a worktree.
import assert from 'node:assert/strict'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { judge } from '../src/judge.js'
import { bringBack, keep } from '../src/keep.js'
import { createNodeHost } from '../src/host-node.js'
import { cleanup, git, hostFor, lost, record, runBash } from './helpers.mjs'
import { promiseRows, verdictRows, world } from './helpers2.mjs'
import { WORKTREE_LOSING, WORKTREE_VERDICTS } from './rows2.mjs'

after(cleanup)
promiseRows('worktree removal: the promise', WORKTREE_LOSING, { judge, keep, bringBack, createNodeHost })
verdictRows('worktree removal: fixed answers', WORKTREE_VERDICTS, { judge, createNodeHost })

describe('a removed worktree works again', { concurrency: 6 }, () => {
  for (const setup of ['wtDirty', 'wtStaged', 'wtDiffers', 'wtDeleted', ['wtDirty', 'clean']]) {
    it(`git worktree remove --force ../wt [${[setup].flat().join(' ')}]`, { timeout: 90000 }, async () => {
      const w = await world(setup)
      const wt = path.join(w.dir, 'wt')
      const status = () => git(wt, 'status', '--porcelain', '-uall')
      const before = { status: status(), head: git(wt, 'rev-parse', '--symbolic-full-name', 'HEAD'), files: await record(w) }
      const host = hostFor(createNodeHost, w)
      const command = 'git worktree remove --force ../wt'
      const verdict = await judge({ tool: 'Bash', command, cwd: w.project, project: w.project }, host)
      assert.equal(verdict.answer, 'keep', JSON.stringify(verdict))
      const { id } = await keep(verdict, { command, cwd: w.project, at: Date.now() }, host)
      const run = await runBash(w, command)
      assert.equal(run.code, 0, run.stderr)
      const result = await bringBack(id, host)
      assert.deepEqual(result.failed, [], JSON.stringify(result))
      assert.equal(status(), before.status, `${command}\nthe worktree shows other changes after bringBack`)
      assert.equal(git(wt, 'rev-parse', '--symbolic-full-name', 'HEAD'), before.head)
      assert.deepEqual(await lost(w, before.files), [], `${command}\ncontent is gone`)
    })
  }
})
