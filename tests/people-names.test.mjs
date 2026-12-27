// Wider undo contract, parts 1 to 3: branches, tags, stashes, as stories through the wiring.
import assert from 'node:assert/strict'
import path from 'node:path'
import { after, describe, test } from 'node:test'
import { cleanup, git } from './helpers.mjs'
import { onlyListed, scene, text, there } from './story.mjs'
import { answer, beside, branchWith, clean, commit, commitFile, has, listed, lone, names, put, ran, rev, stashes } from './helpers4.mjs'

after(cleanup)

const UNDO = /\/agf undo/

/** Command, line under the answer, /agf undo, and every branch and tag is as before. */
// `renamed` is a name that the command renames away. Its commit is safe (main has it), so part 1
// does not ask for it, and "AGF may keep one name more than needed": it may or may not be back.
async function moveStory(command, { setup, gone = [], renamed }) {
  const { w, s } = await scene()
  clean(w)
  setup(w)
  const before = names(w.project)
  const { line } = await answer(s, command)
  assert.notDeepEqual(names(w.project), before, `premise: "${command}" changed no name`)
  assert.ok(line, `no line under the answer. Hook failures: ${s.why()}`)
  assert.match(line, UNDO)
  for (const re of gone) assert.match(line, re)
  await s.agf('undo')
  const due = (all) => all.filter((n) => !renamed || !n.startsWith(`${renamed} `))
  assert.deepEqual(due(names(w.project)), due(before), `not all names are back. ${s.why()}`)
  onlyListed(s)
  return { w, s }
}

/** Two commits on main that no remote has. */
const unpushed = (w) => { commitFile(w, 'one.txt', 'one\n'); commitFile(w, 'two.txt', 'two\n') }

const tagged = (w, extra = []) => {
  const id = commit(w.project, 'main', 'only the tag holds me')
  git(w.project, 'tag', ...extra, 'old', id)
}

const MOVES = [
  // [part 2, "Names that move": one row each]
  ['git reset --hard HEAD~2', unpushed, [/branch main/]],
  ['git reset --merge HEAD~2', unpushed, [/branch main/]],
  ['git reset --keep HEAD~2', unpushed, [/branch main/]],
  ['git checkout -q -B lone main', (w) => lone(w), [/branch lone/]],
  ['git switch -q -C lone main', (w) => lone(w), [/branch lone/]],
  ['git branch -f lone main', (w) => lone(w), [/branch lone/]],
  ['git branch -M merged lone', (w) => lone(w), [/branch lone/]],
  ['git branch -C merged lone', (w) => lone(w), [/branch lone/]],
  ['git branch -m -f merged lone', (w) => lone(w), [/branch lone/]],
  ['git branch -c -f merged lone', (w) => lone(w), [/branch lone/]],
  ['git branch --force lone main', (w) => lone(w), [/branch lone/]],
  ['git tag -f old main', (w) => tagged(w), [/tag old/]],
  ['git tag -f -a -m again old main', (w) => tagged(w), [/tag old/]],
  ['git tag -f -m again old main', (w) => tagged(w), [/tag old/]],
  ['git update-ref refs/heads/lone main', (w) => lone(w), [/branch lone/]],
  ['git update-ref refs/tags/old main', (w) => tagged(w), [/tag old/]],
  // "Names that go"
  ['git update-ref -d refs/heads/lone', (w) => lone(w), [/branch lone/]],
  ['git update-ref -d refs/tags/old', (w) => tagged(w), [/tag old/]],
  ['git tag -d old', (w) => tagged(w), [/tag old/]],
  ['git tag -d old', (w) => tagged(w, ['-a', '-m', 'annotated']), [/tag old/]],
  ['git tag --delete old', (w) => tagged(w), [/tag old/]],
]

// part 2 "A move that loses nothing gets pass" and "These do not count"
const SILENT = [
  ['git branch -f merged main', () => {}],
  ['git branch -f lone main', (w) => { git(w.project, 'branch', 'lone', 'merged') }],
  ['git branch -f main HEAD', () => {}],
  ['git checkout -q -B merged main', () => {}],
  ['git reset --hard HEAD~1', () => {}], // origin/main has the commit
  ['git branch -f feature main', (w) => { git(w.project, 'push', '-q', 'origin', 'feature') }],
  ['git branch -f lone main', (w) => { git(w.project, 'tag', 'holds', lone(w)) }],
  ['git tag -f old main', (w) => { git(w.project, 'tag', 'old', 'merged') }],
  ['git tag -f fresh main', () => {}],
  ['git tag -d v1', (w) => { git(w.project, 'tag', 'v1', 'main') }],
  ['git tag -d old', (w) => { const id = lone(w); git(w.project, 'tag', 'old', id) }],
  ['git reset -q --soft HEAD~2', unpushed],
  ['git reset -q HEAD~2', unpushed],
  ['git commit -q --amend -m again', unpushed],
  ['git rebase -q --force-rebase HEAD~2', unpushed],
  ['git reset -q --hard HEAD~2', (w) => { unpushed(w); git(w.project, 'checkout', '-q', '--detach') }],
  ['git update-ref refs/heads/merged main', () => {}],
  ['git branch -M merged renamed', () => {}],
]

describe('wider part 2: names that move or go: the line, /agf undo, and they are back', { concurrency: 6 }, () => {
  for (const [i, [command, setup, gone]] of MOVES.entries()) {
    test(`part 2, part 3 "back": ${command} (row ${i + 1})`, () => moveStory(command, { setup, gone, renamed: /^git branch (-M|-m -f) merged/.test(command) ? 'refs/heads/merged' : undefined }))
  }
})

describe('wider part 2, the silent side: no line and no set', { concurrency: 6 }, () => {
  for (const [command, setup] of SILENT) {
    test(`part 2 "A move that loses nothing gets pass": ${command}`, async () => {
      const { w, s } = await scene()
      clean(w)
      setup(w)
      const { line } = await answer(s, command)
      assert.equal(line, null)
      const list = await listed(s)
      assert.ok(!list.includes(command), `a set was made for a command that loses nothing: ${list}`)
    })
  }
})

describe('wider parts 1 to 3: stories of branches and tags', { concurrency: 6 }, () => {

test('why it exists: git reset --hard HEAD~3 && git tag -d old, one /agf undo and everything is there', async () => {
  const { w, s } = await scene()
  clean(w)
  unpushed(w)
  commitFile(w, 'three.txt', 'three\n')
  git(w.project, 'tag', 'old')
  const before = names(w.project)
  const { line } = await answer(s, 'git reset -q --hard HEAD~3 && git tag -d old')
  assert.ok(!there(w, 'three.txt') && !has(w.project, 'refs/tags/old'), 'premise')
  assert.ok(line, s.why())
  assert.match(line, /branch main/) // part 5: "branches as `branch NAME`"
  assert.match(line, /tag old/) // part 5: "Tags appear as `tag NAME`"
  assert.match((await s.agf('undo')).text, /tag old/)
  assert.deepEqual(names(w.project), before)
  // part 3: "Where the branch is checked out, its files follow"; "Names that moved come back before the files"
  for (const n of ['one', 'two', 'three']) assert.equal(text(w, `${n}.txt`), `${n}\n`)
  assert.equal(git(w.project, 'status', '--porcelain', '--untracked-files=no').trim(), '')
  assert.deepEqual(beside(w.project), [])
})

test('part 3: after reset --hard the uncommitted change takes its place again, with no .agf-kept', async () => {
  const { w, s } = await scene()
  unpushed(w)
  const before = names(w.project)
  await answer(s, 'git reset -q --hard HEAD~2')
  assert.equal(text(w, 'changed.txt'), 'committed changed.txt\nsecond line\n', 'premise')
  const out = (await s.agf('undo')).text
  assert.deepEqual(names(w.project), before)
  assert.equal(text(w, 'changed.txt'), 'uncommitted change of changed.txt\n', out)
  assert.ok(!there(w, 'changed.txt.agf-kept'), out)
  assert.equal(text(w, 'src/changed.js'), 'uncommitted change of src/changed.js\n')
})

test('part 3: a staged change comes back as a change that is not staged', async () => {
  const { w, s } = await scene()
  git(w.project, 'add', 'changed.txt')
  await answer(s, 'git reset -q --hard')
  await s.agf('undo')
  assert.equal(text(w, 'changed.txt'), 'uncommitted change of changed.txt\n', s.why())
  assert.ok(!there(w, 'changed.txt.agf-kept'))
})

test('part 3: other content that the staging area holds under that name gives way to the copy', async () => {
  const { w, s } = await scene()
  await answer(s, 'echo replaced > todo.txt')
  git(w.project, 'add', 'todo.txt')
  await s.agf('undo')
  assert.equal(text(w, 'todo.txt'), 'working file project/todo.txt\n', s.why())
  assert.equal(git(w.project, 'show', ':todo.txt'), 'replaced\n', 'the newer content is lost')
  assert.ok(!there(w, 'todo.txt.agf-kept'))
})

test('part 3: what Claude left there gives way to the copy with /agf undo, and is kept for a further undo', async () => {
  const { w, s } = await scene()
  await answer(s, 'echo replaced > todo.txt')
  const out = (await s.agf('undo')).text
  assert.equal(text(w, 'todo.txt'), 'working file project/todo.txt\n', s.why())
  assert.ok(!there(w, 'todo.txt.agf-kept'), out)
  const number = /\/agf undo (\d+)/.exec(out)?.[1]
  assert.ok(number, `the answer does not name the number that brings the replaced file back: ${out}`)
  await s.agf(`undo ${number}`)
  assert.equal(text(w, 'todo.txt'), 'replaced\n', 'the replaced file was not kept')
})

test('part 3: the staging area holds the newer content under another name only: with /agf undo the copy takes its place, and the newer file is kept', async () => {
  const { w, s } = await scene()
  await answer(s, 'echo replaced > todo.txt')
  put(w, 'elsewhere.txt', 'replaced\n')
  git(w.project, 'add', 'elsewhere.txt')
  const out = (await s.agf('undo')).text
  assert.equal(text(w, 'todo.txt'), 'working file project/todo.txt\n', s.why())
  assert.ok(!there(w, 'todo.txt.agf-kept'), out)
  const number = /\/agf undo (\d+)/.exec(out)?.[1]
  assert.ok(number, `the answer does not name the number that brings the replaced file back: ${out}`)
  await s.agf(`undo ${number}`)
  assert.equal(text(w, 'todo.txt'), 'replaced\n', 'the replaced file was not kept')
})

test('part 3: the branch got new commits after it was moved back: the old commit gets NAME-agf-kept', async () => {
  const { w, s } = await scene()
  clean(w)
  unpushed(w)
  const tip = rev(w.project, 'main')
  await answer(s, 'git reset -q --hard HEAD~2')
  const newer = commitFile(w, 'newer.txt', 'newer\n')
  const out = (await s.agf('undo')).text
  assert.equal(rev(w.project, 'main'), newer, 'the newer commit was taken off its branch')
  assert.equal(rev(w.project, 'main-agf-kept'), tip, `${out} ${s.why()}`)
  assert.match(out, /main-agf-kept/) // wiring part 5: "what went next ... and under which name"
})

test('part 3: a name that was deleted and made again at an ancestor is not moved: NAME-agf-kept', async () => {
  const { w, s } = await scene()
  const tip = lone(w)
  await answer(s, 'git branch -D lone')
  git(w.project, 'branch', 'lone', 'main')
  const main = rev(w.project, 'main')
  const out = (await s.agf('undo')).text
  assert.equal(rev(w.project, 'lone'), main, `the new branch was moved: ${out}`)
  assert.equal(rev(w.project, 'lone-agf-kept'), tip, `${out} ${s.why()}`)
})

test('part 3: deleted and made again by one command: the old commit gets NAME-agf-kept', async () => {
  const { w, s } = await scene()
  const tip = lone(w)
  await answer(s, 'git branch -D lone && git branch lone main')
  const main = rev(w.project, 'main')
  await s.agf('undo')
  assert.equal(rev(w.project, 'lone'), main, s.why())
  assert.equal(rev(w.project, 'lone-agf-kept'), tip)
})

test('part 3: a tag that stands on an unrelated commit now: the old commit gets NAME-agf-kept, the tag stays', async () => {
  const { w, s } = await scene()
  tagged(w)
  const tip = rev(w.project, 'refs/tags/old')
  await answer(s, 'git tag -d old')
  git(w.project, 'tag', 'old', 'main')
  await s.agf('undo')
  assert.equal(rev(w.project, 'refs/tags/old'), rev(w.project, 'main'))
  assert.equal(rev(w.project, 'refs/tags/old-agf-kept'), tip, s.why())
})

test('part 3 "same": the name contains the old commit already: nothing changes', async () => {
  const { w, s } = await scene()
  const tip = lone(w)
  await answer(s, 'git branch -D lone')
  const further = commit(w.project, tip, 'further')
  git(w.project, 'branch', 'lone', further)
  const before = names(w.project)
  await s.agf('undo')
  assert.deepEqual(names(w.project), before, s.why())
})

test('part 3: a file stands in the way of the checkout: NAME-agf-kept, and the file is untouched', async () => {
  const { w, s } = await scene()
  clean(w)
  commitFile(w, 'way.txt', 'committed\n')
  const tip = rev(w.project, 'main')
  await answer(s, 'git reset -q --hard HEAD~1')
  put(w, 'way.txt', 'a new file in the way\n')
  const low = rev(w.project, 'main')
  const out = (await s.agf('undo')).text
  assert.equal(text(w, 'way.txt'), 'a new file in the way\n', out)
  assert.equal(rev(w.project, 'main'), low)
  assert.equal(rev(w.project, 'main-agf-kept'), tip, `${out} ${s.why()}`)
})

test('part 3 "Bringing a set back twice changes nothing": a moved branch and a deleted tag', async () => {
  const { w, s } = await scene()
  clean(w)
  unpushed(w)
  tagged(w)
  const before = names(w.project)
  await answer(s, 'git reset -q --hard HEAD~2; git tag -d old')
  await s.agf('undo 1')
  assert.deepEqual(names(w.project), before, s.why())
  await s.agf('undo 1')
  assert.deepEqual(names(w.project), before)
  assert.equal(git(w.project, 'status', '--porcelain', '--untracked-files=no').trim(), '')
})

test('part 3 "twice changes nothing": a set that went to NAME-agf-kept gets no second name', async () => {
  const { w, s } = await scene()
  lone(w)
  await answer(s, 'git branch -D lone')
  git(w.project, 'branch', 'lone', 'main')
  await s.agf('undo 1')
  const once = names(w.project)
  await s.agf('undo 1')
  assert.deepEqual(names(w.project), once, s.why())
})

test('part 3: a branch that is not checked out moves forward again and no file changes', async () => {
  const { w, s } = await scene()
  const tip = lone(w)
  await answer(s, 'git branch -f lone main')
  const status = git(w.project, 'status', '--porcelain')
  await s.agf('undo')
  assert.equal(rev(w.project, 'lone'), tip, s.why())
  assert.equal(git(w.project, 'status', '--porcelain'), status)
  assert.equal(git(w.project, 'symbolic-ref', 'HEAD').trim(), 'refs/heads/main')
})

test('part 3: a branch that is checked out in a worktree: reset there, undo, and the files of the worktree follow', async () => {
  const { w, s } = await scene()
  git(w.project, 'worktree', 'add', '-q', '../wt', '-b', 'wtb')
  const wt = path.join(w.dir, 'wt')
  const tip = commitFile(w, 'wt-file.txt', 'in the worktree\n', wt)
  await answer(s, 'git -C ../wt reset -q --hard HEAD~1')
  assert.ok(rev(w.project, 'wtb') !== tip, 'premise')
  await s.agf('undo')
  assert.equal(rev(w.project, 'wtb'), tip, s.why())
  assert.equal(git(wt, 'status', '--porcelain').trim(), '', 'the files of the worktree did not follow')
  assert.equal(git(w.project, 'status', '--porcelain', '--untracked-files=no').trim().split('\n').length, 2, 'the main folder changed')
})

test('part 1: two names that are the only holders of a commit, deleted by one command: both come back', async () => {
  const { w, s } = await scene()
  const id = lone(w, 'aa')
  git(w.project, 'branch', 'bb', id)
  const before = names(w.project)
  const { line } = await answer(s, 'git branch -D aa bb')
  assert.ok(line, s.why())
  await s.agf('undo')
  assert.deepEqual(names(w.project), before, s.why())
})

test('part 1: a tag and a branch delete, chained, on the same lonely commit: the commit has a name again', async () => {
  const { w, s } = await scene()
  const id = lone(w)
  git(w.project, 'tag', 'also', id)
  const before = names(w.project)
  await answer(s, 'git tag -d also && git branch -D lone')
  await s.agf('undo')
  assert.deepEqual(names(w.project), before, s.why())
})

test('part 1: a stash does not make a commit safe', async () => {
  const { w, s } = await scene()
  clean(w)
  git(w.project, 'checkout', '-q', '-b', 'lone')
  const tip = commitFile(w, 'on-lone.txt', 'x\n')
  put(w, 'on-lone.txt', 'stashed on top\n')
  git(w.project, 'stash', 'push', '-q')
  git(w.project, 'checkout', '-q', 'main')
  const { line } = await answer(s, 'git branch -D lone')
  assert.ok(line, `no line. ${s.why()}`)
  await s.agf('undo')
  assert.equal(rev(w.project, 'lone'), tip)
})

test('part 1: a commit that is only checked out in a worktree without a branch is not safe', async () => {
  const { w, s } = await scene()
  const tip = lone(w)
  git(w.project, 'worktree', 'add', '-q', '--detach', '../wt', tip)
  const { line } = await answer(s, 'git branch -D lone')
  assert.ok(line, `no line. ${s.why()}`)
  assert.match(line, /branch lone/)
})

test("part 1: AGF's own names refs/agf do not make a commit safe: the same branch deleted again is kept again", async () => {
  const { w, s } = await scene()
  const tip = lone(w)
  await answer(s, 'git branch -D lone')
  await s.agf('undo')
  assert.equal(rev(w.project, 'lone'), tip, s.why())
  const { line } = await answer(s, 'git branch -D lone')
  assert.ok(line, `the second deletion was not noticed. ${s.why()}`)
  await s.agf('undo')
  assert.equal(rev(w.project, 'lone'), tip)
})

test('part 2: a name that one command moves and then deletes comes back on the old commit', async () => {
  const { w, s } = await scene()
  lone(w)
  const before = names(w.project)
  await answer(s, 'git branch -f lone main && git branch -D lone')
  await s.agf('undo')
  assert.deepEqual(names(w.project), before, s.why())
})

test('part 2: after git fetch in the same command, a branch move is still judged', async () => {
  const { w, s } = await scene()
  clean(w)
  unpushed(w)
  const before = names(w.project)
  await answer(s, 'git fetch -q origin && git reset -q --hard origin/main')
  assert.notDeepEqual(names(w.project), before, 'premise')
  await s.agf('undo')
  assert.deepEqual(names(w.project), before, s.why())
  assert.equal(text(w, 'two.txt'), 'two\n')
})

})

describe('wider part 2: stashes', { concurrency: 6 }, () => {

async function stashStory(command, { setup, holds = true } = {}) {
  const { w, s } = await scene()
  clean(w)
  setup?.(w)
  const before = stashes(w.project)
  await s.prompt()
  await ran(s, command)
  const { line } = await s.answer()
  if (holds) assert.ok(before.some((id) => !stashes(w.project).includes(id)), 'premise: no stash went')
  await s.agf('undo 1')
  const now = stashes(w.project)
  for (const id of before) assert.ok(now.includes(id), `a stash is missing after "${command}": ${s.why()}`)
  return { w, s, line }
}

const third = (w) => { put(w, 'docs/guide.md', 'third stash content\n'); git(w.project, 'stash', 'push', '-q') }

test('part 2: two drops in one command: every stash is back', async () => {
  const { line } = await stashStory('git stash drop -q && git stash drop -q', { setup: third })
  assert.match(line ?? '', /stash/i)
})

test('part 2: git stash drop -q; git stash drop -q "stash@{1}": every stash is back', () =>
  stashStory("git stash drop -q; git stash drop -q 'stash@{1}'", { setup: third }))

test('part 2: pop, then drop: every stash is back', () =>
  stashStory('git stash pop -q; git stash drop -q', { setup: third }))

test('part 2: git stash that may not have run (x is not there), then drop: the dropped stash is back', () =>
  stashStory('test -f no-such-file && git stash -q; git stash drop -q', { setup: third }))

test('part 2: git stash that did run, then drop: the change and the older stashes are still there', async () => {
  const { w } = await stashStory('test -f todo.txt && git stash -q; git stash drop -q', {
    setup: (x) => put(x, 'docs/guide.md', 'a change that is stashed and dropped\n'), holds: false,
  })
  assert.equal(text(w, 'docs/guide.md'), 'a change that is stashed and dropped\n')
})

for (const command of ['git reflog expire --expire=now --all', "git reflog delete 'stash@{1}'", 'git stash clear']) {
  test(`part 2: ${command}: a person says yes, and every stash comes back`, async () => {
    await stashStory(command, { setup: third })
  })
}

test('part 3 "twice changes nothing": stashes are not added a second time', async () => {
  const { w, s } = await scene()
  clean(w)
  await answer(s, 'git stash clear')
  await s.agf('undo 1')
  const once = stashes(w.project)
  assert.equal(once.length, 2, s.why())
  await s.agf('undo 1')
  assert.deepEqual(stashes(w.project), once)
})

})
