// Wider undo contract part 5: what the texts of AGF say.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { after, describe, test } from 'node:test'
import { cleanup, git } from './helpers.mjs'
import { at, scene, there } from './story.mjs'
import { answer, listed, lone, commit, ran } from './helpers4.mjs'

after(cleanup)

const NET = 'git reflog expire --expire=now --all'
const PUSH = 'git push -f origin main'
const UNKNOWN = 'rm -rf "$SOME_UNKNOWN_NAME"'
const CANNOT = /cannot tell|can ?not tell|can't tell|unable to tell|does not know|cannot know|cannot see|unknown/i
const RECOVERY = /reflog|recover/i
const HISTORY = /push|main branch|shared/i
const BIG = /too (big|large|many)|bytes|MB|GB|limit|large|more than/i

const huge = (w) => {
  const file = at(w, 'notes/huge.bin')
  fs.closeSync(fs.openSync(file, 'w'))
  fs.truncateSync(file, 200_000_001)
}

async function asked(command, setup) {
  const { w, s } = await scene()
  setup?.(w)
  await s.prompt()
  const out = await s.check(command)
  assert.equal(out.decision, 'ask', `${command}: ${out.decision} ${out.reason} ${s.why()}`)
  return out.reason
}

describe('wider part 5: an ask with several reasons names all of them', { concurrency: 4 }, () => {

test('shared history and the safety net', async () => {
  const reason = await asked(`${PUSH} && ${NET}`)
  assert.match(reason, HISTORY, reason)
  assert.match(reason, RECOVERY, reason)
})

test('the same two, the other way round', async () => {
  const reason = await asked(`${NET}; ${PUSH}`)
  assert.match(reason, HISTORY, reason)
  assert.match(reason, RECOVERY, reason)
})

test('the project itself and a push to main', async () => {
  const reason = await asked(`${PUSH}; rm -rf "$PWD"`)
  assert.match(reason, HISTORY, reason)
  assert.match(reason, /project|whole|folder|directory/i, reason)
})

test('too big and the safety net', async () => {
  const reason = await asked(`rm -rf notes && ${NET}`, huge)
  assert.match(reason, BIG, reason)
  assert.match(reason, RECOVERY, reason)
})

test('an unknown target next to an ask is said too', async () => {
  const reason = await asked(`${UNKNOWN}; ${PUSH}`)
  assert.match(reason, HISTORY, reason)
  assert.match(reason, CANNOT, reason)
})

test('the same, the unknown target last', async () => {
  const reason = await asked(`${NET}; ${UNKNOWN}`)
  assert.match(reason, RECOVERY, reason)
  assert.match(reason, CANNOT, reason)
})

})

describe('wider part 5: failures, git missing, changed since the check', { concurrency: 4 }, () => {

test('AGF fails at the check: "AGF could not check this command"', async () => {
  const { s } = await scene()
  await s.prompt()
  s.fault = () => 'reject'
  const out = await s.check('rm todo.txt')
  assert.equal(out.decision, 'deny')
  assert.match(out.reason, /AGF could not check this command/)
})

test('git cannot be run at the check (a fault in $.process.run): the command is not let through silently', async () => {
  const { s } = await scene()
  await s.prompt()
  s.fault = (name) => (name === 'process.run' ? 'reject' : undefined)
  const out = await s.check('rm -rf notes')
  assert.notEqual(out.decision, 'allow', s.why())
  assert.match(out.reason, /AGF/)
})

test('AGF fails before the run: "AGF could not check this command", and it does not run', async () => {
  const { w, s } = await scene()
  await s.prompt()
  const call = await s.bash('rm todo.txt', { meanwhile: () => { s.advance(60_000); s.fault = () => 'reject' } })
  assert.equal(call.ran, false)
  assert.match(String(call.denied), /AGF could not check this command/)
  assert.ok(there(w, 'todo.txt'))
})

/** A PATH in which there is no git. */
function withoutGit(w, s) {
  const empty = at(w, '../no-git')
  fs.mkdirSync(empty, { recursive: true })
  for (const key of Object.keys(s.env)) if (key.toUpperCase() === 'PATH') s.env[key] = empty
}

// "When git is missing, the command does not run. The text says that AGF needs git."
for (const command of ['rm -rf notes', 'git reset --hard']) {
  test(`git is missing: the command does not run, and the text says that AGF needs git (${command})`, async () => {
    const { w, s } = await scene()
    await s.prompt()
    withoutGit(w, s)
    const { spawnSync } = await import('node:child_process')
    assert.ok(spawnSync('git', ['--version'], { env: s.env }).error, 'premise: git can still be started')
    const call = await s.bash(command)
    assert.equal(call.ran, false, 'it ran without git')
    assert.match(String(call.denied ?? call.reason), /need(s)? git|git is (needed|missing|not)/i)
    assert.ok(there(w, 'notes/a.md'))
  })
}

/** Allowed at the check; by the time it runs it would destroy more than a copy can hold. */
async function changed(command, before, meanwhile) {
  const { w, s } = await scene()
  await s.prompt()
  const call = await s.bash(command, { meanwhile: () => { s.advance(60_000); meanwhile(w) } })
  assert.equal(call.decision, before, `${call.reason} ${s.why()}`)
  assert.equal(call.ran, false, `it ran although nobody was asked about that; notes/huge.bin is ${there(w, 'notes/huge.bin') ? 'there' : 'gone'}`)
  assert.match(String(call.denied), /nobody|not (yet )?(been )?asked|no one|asked about/i, String(call.denied))
  return { w, s }
}

test('it passed at the check and is too big at the run: not run, nobody was asked about that yet', async () => {
  await changed('rm -rf notes', 'allow', huge)
})

test('a yes to the safety net is no yes to "too big": not run', async () => {
  await changed(`rm -rf notes && ${NET}`, 'ask', huge)
})

test('it passed at the check, and at the run the current branch is main under a forced push: not run', async () => {
  const { w, s } = await scene()
  git(w.project, 'checkout', '-q', '-b', 'side')
  await s.prompt()
  const call = await s.bash('git push -q -f origin', { meanwhile: () => { s.advance(60_000); git(w.project, 'checkout', '-q', 'main') } })
  assert.equal(call.decision, 'allow', `${call.reason} ${s.why()}`)
  assert.equal(call.ran, false, 'it ran')
  assert.match(String(call.denied), /nobody|not (yet )?(been )?asked|no one|asked about/i, String(call.denied))
})

})

describe('wider part 5: "tag NAME" and "branch NAME" in what a person reads', { concurrency: 4 }, () => {

test('the answer of /agf undo says tag NAME and branch NAME', async () => {
  const { w, s } = await scene()
  lone(w, 'lonebranch')
  git(w.project, 'tag', 'lonetag', commit(w.project, 'main', 'tagged'))
  await answer(s, 'git branch -D lonebranch && git tag -d lonetag')
  const out = (await s.agf('undo')).text
  assert.match(out, /branch lonebranch/, out)
  assert.match(out, /tag lonetag/, out)
  assert.doesNotMatch(out, /refs\/tags\//, out)
})

test('a tag that stood there already, and one that went to -agf-kept, are named as tags', async () => {
  const { w, s } = await scene()
  const id = commit(w.project, 'main', 'tagged')
  git(w.project, 'tag', 'lonetag', id)
  await answer(s, 'git tag -d lonetag')
  await s.agf('undo 1')
  const again = (await s.agf('undo 1')).text
  assert.match(again, /tag lonetag/, again)
  git(w.project, 'tag', '-f', 'lonetag', 'main')
  const out = (await s.agf('undo 1')).text
  assert.match(out, /lonetag-agf-kept/, out)
})

test('a set that holds only a branch shows in the list with its command', async () => {
  const { w, s } = await scene()
  lone(w)
  await s.prompt()
  await ran(s, 'git branch -D lone')
  assert.match(await listed(s), /git branch -D lone/, s.why())
})

})
