// Wider undo contract part 5: what the line under the answer covers, failures, nobody watching.
import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { cleanup, git } from './helpers.mjs'
import { scene, text, there } from './story.mjs'
import { answer, clean, commit, commitFile, lone, put, ran, rev } from './helpers4.mjs'

after(cleanup)

const UNDO = /\/agf undo/
// "When nobody watches, or when something fails, they stay for the next answer."

describe('wider part 5: the line covers what was copied since AGF last looked', { concurrency: 4 }, () => {

test('nobody watches for two answers: the next watched answer names both', async () => {
  const { s } = await scene({ surfaces: [] })
  assert.equal((await answer(s, 'rm todo.txt')).line, null)
  assert.equal((await answer(s, 'rm file1.log')).line, null)
  s.surfaces = ['terminal']
  const { line } = await answer(s)
  assert.ok(line, `the copies did not stay. ${s.why()}`)
  assert.match(line, /todo\.txt/)
  assert.match(line, /file1\.log/)
  assert.match(line, UNDO)
  assert.equal((await answer(s)).line, null, 'the same news twice')
})

test('nobody watches, a branch is deleted: the next watched answer names it', async () => {
  const { w, s } = await scene({ surfaces: [] })
  lone(w)
  await answer(s, 'git branch -D lone')
  s.surfaces = ['terminal']
  const { line } = await answer(s)
  assert.ok(line, s.why())
  assert.match(line, /branch lone/)
})

test('everything fails at the end of an answer: the next answer says it', async () => {
  const { s } = await scene()
  await s.prompt()
  await ran(s, 'rm todo.txt')
  s.fault = () => 'reject'
  assert.equal((await s.answer()).line, null)
  s.fault = null
  const { line } = await answer(s)
  assert.ok(line, `the copies did not stay. ${s.why()}`)
  assert.match(line, /todo\.txt/)
})

for (const broken of ['process.run', 'fs.write', 'fs.list', 'fs.read', 'fs.stat', 'session.surfaces']) {
  test(`${broken} fails at the end of an answer: the news is told then or stays for the next answer`, async () => {
    const { w, s } = await scene()
    lone(w)
    await s.prompt()
    await ran(s, 'git branch -D lone && rm todo.txt')
    s.fault = (name) => (name === broken ? 'reject' : undefined)
    const first = (await s.answer()).line
    s.fault = null
    const second = (await answer(s)).line
    const told = [first, second].filter(Boolean).join('\n')
    assert.match(told, /lone/, `the branch was never told. ${s.why()}`)
    assert.match(told, /todo\.txt/, `the file was never told. ${s.why()}`)
  })
}

test('a subagent that goes on after the answer: its loss is in the line of the next answer', async () => {
  const { s } = await scene()
  await s.prompt()
  await s.prompt('Work in the background.', { agentId: 'agent-1' })
  await s.answer()
  await ran(s, 'rm todo.txt', { agentId: 'agent-1' })
  await s.prompt('Next.')
  const { line } = await s.answer()
  assert.ok(line, s.why())
  assert.match(line, /todo\.txt/)
})

test('what /agf undo brought back before the answer ends is not missing: no line', async () => {
  const { w, s } = await scene()
  lone(w)
  await s.prompt()
  await ran(s, 'git branch -D lone && rm todo.txt')
  await s.agf('undo 1')
  assert.equal((await s.answer()).line, null, s.why())
})

test('a branch that moved forward again before the answer ends is safe: no line about it', async () => {
  const { w, s } = await scene()
  const tip = lone(w)
  await s.prompt()
  await ran(s, 'git branch -f lone main')
  await ran(s, `git branch -f lone ${tip}`)
  assert.equal((await s.answer()).line, null, s.why())
})

test('a deleted branch whose commit a tag of the same answer holds again: nothing is missing', async () => {
  const { w, s } = await scene()
  const tip = lone(w)
  await s.prompt()
  await ran(s, 'git branch -D lone')
  await ran(s, `git tag again ${tip}`)
  assert.equal((await s.answer()).line, null, s.why())
})

test('files, a branch and a tag: the line counts them and names three at most', async () => {
  const { w, s } = await scene()
  lone(w, 'lonebranch')
  git(w.project, 'tag', 'lonetag', commit(w.project, 'main', 'tagged'))
  for (const n of ['one.dat', 'two.dat', 'three.dat', 'four.dat']) put(w, n, `${n}\n`)
  const { line } = await answer(s, 'rm one.dat two.dat three.dat four.dat && git branch -D lonebranch && git tag -d lonetag')
  assert.ok(line, s.why())
  assert.match(line, /(^|[^\w.-])4([^\w.-]|$)/, line)
  const named = ['one.dat', 'two.dat', 'three.dat', 'four.dat', 'lonebranch', 'lonetag'].filter((n) => line.includes(n))
  assert.ok(named.length >= 1 && named.length <= 3, `names ${named.length}: ${line}`)
  assert.match(line, UNDO)
})

test('a moved branch: the line names it, "branch NAME"', async () => {
  const { w, s } = await scene()
  clean(w)
  commitFile(w, 'one.txt', 'one\n')
  const { line } = await answer(s, 'git reset -q --hard HEAD~1')
  assert.ok(line, s.why())
  assert.match(line, /branch main/)
  assert.match(line, UNDO)
})

})

describe('wider part 5: a plain /agf undo and names', { concurrency: 4 }, () => {

test('the newest answer that still misses some: one whose branch is safe again is passed over', async () => {
  const { w, s } = await scene()
  const tip = lone(w)
  await answer(s, 'rm todo.txt')
  await answer(s, 'git branch -D lone')
  git(w.project, 'branch', 'lone', tip) // the person put it back by hand
  await s.agf('undo')
  assert.ok(there(w, 'todo.txt'), `the undo did not go on to the answer that misses a file. ${s.why()}`)
})

test('the newest answer that still misses some: a tag deleted there is what it misses', async () => {
  const { w, s } = await scene()
  git(w.project, 'tag', 'old', commit(w.project, 'main', 'tagged'))
  const tip = rev(w.project, 'refs/tags/old')
  await answer(s, 'rm todo.txt')
  await answer(s, 'git tag -d old')
  await s.agf('undo')
  assert.equal(rev(w.project, 'refs/tags/old'), tip, s.why())
  assert.ok(!there(w, 'todo.txt'), 'one undo went back two answers')
  await s.agf('undo')
  assert.ok(there(w, 'todo.txt'))
})

test('one answer, a command moves a branch and a later one deletes it: one plain undo, and it is on the old commit', async () => {
  const { w, s } = await scene()
  const tip = lone(w)
  await answer(s, 'git branch -f lone main', 'git branch -D lone')
  await s.agf('undo')
  assert.equal(rev(w.project, 'lone'), tip, s.why())
})

test('one answer, a branch moved back twice: one plain undo brings it to where it was before the answer', async () => {
  const { w, s } = await scene()
  clean(w)
  commitFile(w, 'one.txt', 'one\n')
  const tip = commitFile(w, 'two.txt', 'two\n')
  await answer(s, 'git reset -q --hard HEAD~1', 'git reset -q --hard HEAD~1')
  await s.agf('undo')
  assert.equal(rev(w.project, 'main'), tip, s.why())
  assert.equal(text(w, 'two.txt'), 'two\n')
})

})
