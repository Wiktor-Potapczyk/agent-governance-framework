// Proves the two command tables without any product code.
//   node tests/prove-table.mjs
// Every LOSING row, run with no copies, must really lose something.
// No SILENT row may lose anything. Exit code 1 on a wrong row.
import { cleanup, fill, lost, makeWorld, record, runBash, skipReason } from './helpers.mjs'
import { LOSING, SILENT } from './rows.mjs'

async function pool(items, size, fn) {
  let next = 0
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) await fn(items[next++])
  }))
}

let wrong = 0
for (const [label, rows, mustLose] of [['losing', LOSING, true], ['silent', SILENT, false]]) {
  let proven = 0
  let skipped = 0
  await pool(rows, 6, async (row) => {
    const why = skipReason(row)
    if (why) {
      skipped++
      console.log(`skip  ${label}: ${JSON.stringify(row.command)} (${why})`)
      return
    }
    try {
      const w = await makeWorld(row.setup)
      const before = await record(w, row.extra)
      const run = await runBash(w, fill(w, row.command))
      const gone = await lost(w, before, row)
      if ((gone.length > 0) === mustLose) proven++
      else {
        wrong++
        console.log(`WRONG ${label}: ${JSON.stringify(row.command)} lost=${JSON.stringify(gone)} exit=${run.code} ${run.stderr.trim()}`)
      }
    } catch (error) {
      wrong++
      console.log(`WRONG ${label}: ${JSON.stringify(row.command)} ${error.message}`)
    }
  })
  console.log(`${label}: ${rows.length} rows, ${proven} proven, ${skipped} skipped, ${rows.length - proven - skipped} wrong`)
}
cleanup()
process.exitCode = wrong ? 1 : 0
