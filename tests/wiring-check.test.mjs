// Wiring contract parts 6 and 9: /agf check, and more output than AGF can read.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, test } from 'node:test'
import { VERSION } from './claude.mjs'
import { cleanup, git, gitAsync, walk } from './helpers.mjs'
import { answer, lines, onlyListed, scene, snapshot, text, there } from './story.mjs'

after(cleanup)

const samples = (out) => lines(out).map((l) => l.trim()).filter((l) => /^(ok|FAILED)\b/.test(l))

/** Folders that hold a HEAD file: git repositories, bare or not. */
const repos = (dir) => walk(dir, { skipGit: false }).filter((p) => path.basename(p) === 'HEAD').map((p) => path.dirname(p))

// Processes are slow on Windows. Each story has its own world and session, so four run at a time.
describe('parts 6 and 9: /agf check, and more output than AGF can read', { concurrency: 4 }, () => {

test('part 6: /agf check reports eight samples, cleans up after itself and leaves earlier copies alone', async () => {
  const { w, s } = await scene()
  await answer(s, 'rm todo.txt')
  const disk = snapshot(w)
  const refs = git(w.project, 'for-each-ref')
  const stashes = git(w.project, 'stash', 'list', '--format=%H')
  const reposBefore = repos(s.dataDir)
  const out = await s.agf('check')
  assert.equal(samples(out.text).length, 8, `${out.text}\nHook failures: ${s.why()}`)
  assert.deepEqual(samples(out.text).filter((l) => !l.startsWith('ok')), [], out.text)
  assert.equal(out.exitCode, 0, 'exitCode is not set')
  const last = lines(out.text.trim()).at(-1)
  assert.match(last, /8/, `no sum: ${last}`)
  assert.ok(last.includes(VERSION), `no version of Claude Code: ${last}`)
  const gitVersion = execFileSync('git', ['--version'], { encoding: 'utf8' }).match(/\d+\.\d+/)[0]
  assert.ok(last.includes(gitVersion), `no version of git: ${last}`)

  assert.deepEqual(snapshot(w), disk, 'the project changed')
  assert.equal(git(w.project, 'for-each-ref'), refs)
  assert.equal(git(w.project, 'stash', 'list', '--format=%H'), stashes)
  assert.deepEqual(repos(s.dataDir).filter((r) => !reposBefore.includes(r)), [], 'a scratch repository stayed')

  const list = (await s.agf()).text
  assert.match(list, /rm todo\.txt/)
  assert.doesNotMatch(list, /reset --hard|branch -D|rm -rf/, 'copies of the check stayed in the list')
  await s.agf('undo 1')
  assert.equal(text(w, 'todo.txt'), 'working file project/todo.txt\n')
  onlyListed(s)
})

test('part 6: where the commands of the check are refused, lines say FAILED and why, and exitCode is 1', async () => {
  const { s } = await scene()
  s.callBase = { decision: 'deny', reason: 'refused by a rule of this machine' }
  const out = await s.agf('check')
  const found = samples(out.text)
  assert.equal(found.length, 8, out.text)
  const failed = found.filter((l) => l.startsWith('FAILED'))
  assert.equal(failed.length, 4, out.text)
  for (const l of failed) assert.ok(l.length > 20, `no reason: ${l}`)
  assert.equal(out.exitCode, 1)
})

test('part 9: git prints more than 4 MiB about the target: AGF asks, and no means no', async () => {
  const { w, s } = await scene()
  // 30,000 names in the index alone: every listing of notes/ is about 6 MiB, and no file is written
  const blob = (await gitAsync(w.project, ['hash-object', '-w', '--stdin'], { input: 'x\n' })).trim()
  const long = 'n'.repeat(190)
  const entries = Array.from({ length: 30_000 }, (_, i) => `100644 ${blob}\tnotes/${long}-${i}\n`).join('')
  await gitAsync(w.project, ['update-index', '--index-info'], { input: entries })
  await s.prompt()
  const call = await s.bash('rm -rf notes', { yes: false })
  assert.ok(s.processes.some((p) => p.truncated), `AGF never read a list that was cut; decision ${call.decision}. ${s.why()}`)
  assert.equal(call.decision, 'ask', `${call.reason} ${s.why()}`)
  assert.ok(call.reason?.length > 10)
  assert.equal(call.ran, false)
  assert.ok(there(w, 'notes/a.md'))
})

})
