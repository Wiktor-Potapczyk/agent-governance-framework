// Proves the tables of rows2.mjs with real bash and git, without any product code.
//   node tests/prove-table2.mjs [1|2]     (all rows, or one half of the tables)
// Losing rows must lose content, silent rows nothing. Exit code 1 on a wrong row.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { cleanup, fill, lost, record, runBash, skipReason, walk } from './helpers.mjs'
import { world } from './helpers2.mjs'
import * as T from './rows2.mjs'

const jobs = []
for (const [name, rows] of Object.entries(T)) {
  if (name.startsWith('ASK_')) continue
  for (const row of rows) jobs.push({ name, row, mode: name.endsWith('_LOSING') ? 'loses' : row.prove })
}
// ask rows: what keep must hold has to be really destroyed by the command
for (const row of T.ASK_KEEP) jobs.push({ name: 'ASK_KEEP', row, mode: 'loses' })

// The whole run takes a few minutes, so it can be done in two halves.
const HALF = {
  1: ['STAGED_LOSING', 'STAGED_VERDICTS', 'COMMAND_LOSING', 'COMMAND_VERDICTS', 'WORKTREE_LOSING', 'WORKTREE_VERDICTS', 'EMPTY_LOSING', 'EMPTY_VERDICTS'],
}
const part = process.argv[2]
if (part) jobs.splice(0, jobs.length, ...jobs.filter((j) => HALF[1].includes(j.name) === (part === '1')))

async function prove({ row, mode }) {
  const w = await world(row.setup)
  const command = fill(w, row.command)
  if (mode === 'wrecks') {
    const before = walk(w.dir).length
    await runBash(w, command)
    return { ok: walk(w.dir).length < before, detail: 'no file was removed' }
  }
  const before = await record(w)
  const had = [...(row.empties ?? []), ...Object.keys(row.links ?? {})]
  const run = await runBash(w, command)
  // a removed worktree's own .git pointer is not content of the user
  if (row.noGitLink || mode === 'silent') before.files = before.files.filter((f) => f.rel !== 'wt/.git')
  let gone = await lost(w, before, row)
  // a converted file is safe when git writes the same bytes again
  gone = gone.filter((rel) => {
    const old = before.files.find((f) => f.rel === rel)
    if (!old || !rel.endsWith('.eol')) return true
    const again = execFileSync('git', ['cat-file', '--filters', `HEAD:${rel.replace(/^project\//, '')}`], { cwd: w.project })
    return !again.equals(old.bytes)
  })
  const stayed = had.filter((rel) => fs.existsSync(path.join(w.project, rel)) && row.empties?.includes(rel))
  const ok = mode === 'loses' ? gone.length > 0 && stayed.length === 0 : gone.length === 0
  return { ok, detail: `lost=${JSON.stringify(gone)} stayed=${JSON.stringify(stayed)} exit=${run.code} ${run.stderr.trim()}` }
}

const count = {}
let wrong = 0
let next = 0
await Promise.all(Array.from({ length: 6 }, async () => {
  while (next < jobs.length) {
    const job = jobs[next++]
    const c = (count[job.name] ??= { rows: 0, loses: 0, silent: 0, wrecks: 0, notProvable: 0, skipped: 0, wrong: 0 })
    c.rows++
    const why = skipReason(job.row)
    if (why) {
      c.skipped++
      console.log(`skip  ${job.name}: ${JSON.stringify(job.row.command)} (${why})`)
      continue
    }
    if (job.mode === 'no') {
      c.notProvable++
      continue
    }
    try {
      const { ok, detail } = await prove(job)
      if (ok) c[job.mode]++
      else {
        c.wrong++
        wrong++
        console.log(`WRONG ${job.name} (${job.mode}): ${JSON.stringify(job.row.command)} ${detail}`)
      }
    } catch (error) {
      c.wrong++
      wrong++
      console.log(`WRONG ${job.name}: ${JSON.stringify(job.row.command)} ${error.message}`)
    }
  }
}))
console.table(count)
cleanup()
process.exitCode = wrong ? 1 : 0
