// Wider undo contract, part 2 (hidden files, untracked files that a revision has, submodules,
// more commands) and part 3 (files), as stories through the wiring.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, test } from 'node:test'
import { SED_I, cleanup, git } from './helpers.mjs'
import { scene, text, there } from './story.mjs'
import { answer, branchWith, clean, commitFile, listed, put, ran, rev } from './helpers4.mjs'

after(cleanup)

const HIDDEN = 'uncommitted change of changed.txt\n'
const COMMITTED = 'committed changed.txt\nsecond line\n'
const TODO = 'working file project/todo.txt\n'

/** The content is at its path or next to it with the ending .agf-kept (part 3, "Files"). */
function atOrBeside(dir, rel, content) {
  const file = path.join(dir, rel)
  const folder = path.dirname(file)
  const found = fs.readdirSync(folder)
    .filter((n) => n === path.basename(file) || n.startsWith(`${path.basename(file)}.agf-kept`))
    .some((n) => fs.readFileSync(path.join(folder, n), 'utf8') === content)
  return found
}

/** A command destroys a hidden change; the line names the file; /agf undo brings it back. */
async function hiddenStory(flag, command) {
  const { w, s } = await scene()
  git(w.project, 'update-index', flag, 'changed.txt')
  assert.ok(!git(w.project, 'status', '--porcelain').includes(' changed.txt'), 'premise: git calls it unchanged')
  await s.prompt()
  await ran(s, command)
  assert.ok(!there(w, 'changed.txt') || text(w, 'changed.txt') !== HIDDEN, `premise: "${command}" destroyed nothing`)
  const { line } = await s.answer()
  assert.ok(line, `no line. ${s.why()}`)
  assert.match(line, /changed\.txt/)
  await s.agf('undo')
  assert.ok(atOrBeside(w.project, 'changed.txt', HIDDEN), `the hidden change is not back: ${s.why()}`)
}

describe('wider part 2: files that git was told not to look at', { concurrency: 6 }, () => {

for (const command of [
  'git stash -q', // "git stash counts here too"
  'git reset -q --hard',
  'git checkout -q -- changed.txt',
  'git checkout -q -- .',
  'git checkout -q -f',
  'git restore changed.txt',
  'git restore .',
  'git rm -q -f changed.txt',
  'rm changed.txt',
  'echo short > changed.txt',
  'cp todo.txt changed.txt',
  'mv todo.txt changed.txt',
  'git mv -f README.md changed.txt',
]) {
  test(`part 2 "it counts for every command that can overwrite or delete it": --assume-unchanged, ${command}`, () =>
    hiddenStory('--assume-unchanged', command))
}

for (const command of ['rm changed.txt', 'echo short > changed.txt', `${SED_I} s/uncommitted/x/ changed.txt`, 'rm -rf ./changed.txt src']) {
  test(`part 2: --skip-worktree, ${command}`, () => hiddenStory('--skip-worktree', command))
}

test('part 2, silent side: commands that cannot overwrite or delete a hidden file are silent about it', async () => {
  const { w, s } = await scene()
  git(w.project, 'update-index', '--assume-unchanged', 'changed.txt')
  const { line } = await answer(s, 'cat changed.txt', 'git status', 'git log --oneline -1', 'git reset -q')
  assert.equal(line, null)
  assert.doesNotMatch(await listed(s), /cat changed|git reset|git status|git log/)
})

})

describe('wider part 2: untracked files that another revision has', { concurrency: 6 }, () => {

async function revisionStory(command) {
  const { w, s } = await scene()
  clean(w)
  branchWith(w, 'other', 'todo.txt', 'the todo of the other revision\n')
  put(w, 'todo.txt', TODO)
  await s.prompt()
  await ran(s, command)
  assert.equal(text(w, 'todo.txt'), 'the todo of the other revision\n', 'premise: not overwritten')
  const { line } = await s.answer()
  assert.ok(line, `no line. ${s.why()}`)
  assert.match(line, /todo\.txt/)
  const out = (await s.agf('undo')).text
  // part 3: the staging area holds exactly the newer content, so the copy takes its place
  assert.equal(text(w, 'todo.txt'), TODO, out)
  assert.ok(!there(w, 'todo.txt.agf-kept'), out)
  return { w, s }
}

test('part 2: git reset --hard REV overwrites an untracked file that REV has', () => revisionStory('git reset -q --hard other'))
test('part 2: git checkout REV -- PATHS', () => revisionStory('git checkout -q other -- todo.txt'))
test('part 2: git checkout REV -- . (a folder)', () => revisionStory('git checkout -q other -- .'))

test('part 2: git checkout -f REV', async () => {
  const { w, s } = await scene()
  clean(w)
  branchWith(w, 'other', 'todo.txt', 'the todo of the other revision\n')
  put(w, 'todo.txt', TODO)
  const { line } = await answer(s, 'git checkout -q -f other')
  assert.equal(text(w, 'todo.txt'), 'the todo of the other revision\n', 'premise')
  assert.ok(line, s.why())
  assert.match(line, /todo\.txt/)
  await s.agf('undo')
  assert.ok(atOrBeside(w.project, 'todo.txt', TODO), s.why())
})

test('part 2: "exactly these files count": an untracked file that REV does not have is not in the set', async () => {
  const { w, s } = await scene()
  clean(w)
  branchWith(w, 'other', 'todo.txt', 'the todo of the other revision\n')
  put(w, 'todo.txt', TODO)
  const { line } = await answer(s, 'git reset -q --hard other')
  assert.ok(line, s.why())
  assert.doesNotMatch(line, /file1\.log|part-a|notes/)
  assert.match(line, /(^|[^\w.-])1([^\w.-]|$)/, `one file was destroyed: ${line}`)
})

test('part 2: after git fetch in the same command nobody can tell what REV holds: the file is kept', async () => {
  const { w, s } = await scene()
  clean(w)
  // somebody else pushes a todo.txt to the remote; this repository has not fetched it
  git(w.dir, 'clone', '-q', 'remote.git', 'someone')
  const someone = path.join(w.dir, 'someone')
  commitFile(w, 'todo.txt', 'the todo from the remote\n', someone)
  git(someone, 'push', '-q', 'origin', 'main')
  const { line } = await answer(s, 'git fetch -q origin && git reset -q --hard origin/main')
  assert.equal(text(w, 'todo.txt'), 'the todo from the remote\n', 'premise')
  assert.ok(line, `no line. ${s.why()}`)
  await s.agf('undo')
  assert.equal(text(w, 'todo.txt'), TODO, s.why())
})

test('part 2: after a switch of branches in the same command, a reset to HEAD^ of the new branch', async () => {
  const { w, s } = await scene()
  clean(w)
  // other: one commit with todo.txt, then one that removes it again. HEAD^ means it only after the switch.
  branchWith(w, 'other', 'todo.txt', 'the todo of the other revision\n')
  git(w.project, 'checkout', '-q', 'other')
  git(w.project, 'rm', '-q', 'todo.txt')
  git(w.project, 'commit', '-qm', 'without todo')
  git(w.project, 'checkout', '-q', 'main')
  put(w, 'todo.txt', TODO)
  await s.prompt()
  await ran(s, 'git switch -q other && git reset -q --hard HEAD^')
  assert.equal(text(w, 'todo.txt'), 'the todo of the other revision\n', 'premise')
  await s.answer()
  await s.agf('undo 1')
  assert.ok(atOrBeside(w.project, 'todo.txt', TODO), s.why())
})

test('part 2: git init && git fetch && git reset --hard FETCH_HEAD in a folder without a repository', async () => {
  const { w, s } = await scene()
  const mine = 'my own README, in no repository\n'
  const readme = path.join(w.outside, 'README.md')
  fs.writeFileSync(readme, mine)
  const then = new Date(Date.now() - 3600_000)
  fs.utimesSync(readme, then, then)
  await answer(s, 'cd ../outside && git init -q && git fetch -q ../remote.git main && git reset -q --hard FETCH_HEAD')
  assert.notEqual(fs.readFileSync(readme, 'utf8'), mine, 'premise')
  await s.agf('undo 1')
  assert.ok(atOrBeside(w.outside, 'README.md', mine), s.why())
})

})

function withSubmodule(w) {
  const source = path.join(w.dir, 'subsource')
  fs.mkdirSync(source)
  git(source, 'init', '-q', '--initial-branch=main')
  git(source, 'config', 'core.autocrlf', 'false')
  commitFile(w, 's.txt', 'committed in the submodule\n', source)
  git(w.project, '-c', 'protocol.file.allow=always', '-c', 'core.autocrlf=false', 'submodule', '--quiet', 'add', '../subsource', 'sm')
  git(w.project, 'commit', '-qm', 'submodule', '--', '.gitmodules', 'sm')
}

describe('wider part 2: submodules', { concurrency: 4 }, () => {

for (const [command, rel, content] of [
  ["git submodule foreach -q 'git checkout -q -- .'", 'sm/s.txt', 'changed in the submodule\n'],
  ["git submodule foreach -q 'rm -f loose.txt'", 'sm/loose.txt', 'untracked in the submodule\n'],
  ["git submodule foreach --recursive -q 'git clean -q -f'", 'sm/loose.txt', 'untracked in the submodule\n'],
  ['git submodule update -q --force', 'sm/s.txt', 'changed in the submodule\n'],
  ['git submodule deinit -q --force sm', 'sm/loose.txt', 'untracked in the submodule\n'],
  ['git submodule deinit -q --force --all', 'sm/loose.txt', 'untracked in the submodule\n'],
]) {
  test(`part 2 "Submodules": ${command}`, async () => {
    const { w, s } = await scene()
    withSubmodule(w)
    put(w, rel, content)
    await s.prompt()
    await ran(s, command)
    assert.ok(!there(w, rel) || text(w, rel) !== content, 'premise: nothing was destroyed')
    const { line } = await s.answer()
    assert.ok(line, `no line. ${s.why()}`)
    await s.agf('undo')
    assert.ok(there(w, rel), `${rel} is not back. ${s.why()}`)
    assert.equal(text(w, rel), content)
  })
}

})

describe('wider part 2: more commands', { concurrency: 4 }, () => {

test('part 2: sort -o FILE overwrites FILE', async () => {
  const { w, s } = await scene()
  put(w, 'unsorted.txt', 'b\na\n')
  const { line } = await answer(s, 'sort -o unsorted.txt unsorted.txt')
  assert.equal(text(w, 'unsorted.txt'), 'a\nb\n', 'premise')
  assert.ok(line, s.why())
  assert.match(line, /unsorted\.txt/)
  await s.agf('undo')
  assert.ok(atOrBeside(w.project, 'unsorted.txt', 'b\na\n'), s.why())
})

// sponge is not on every machine: a shell script of that name in the PATH plays it
async function withSponge(command) {
  const { w, s } = await scene()
  const bin = path.join(w.outside, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'sponge'), '#!/bin/sh\nif [ "$1" = -a ]; then cat >> "$2"; else cat > "$1"; fi\n', { mode: 0o755 })
  const key = Object.keys(s.env).find((k) => k.toUpperCase() === 'PATH')
  s.env[key] = `${bin}${path.delimiter}${s.env[key]}`
  await s.prompt()
  await ran(s, command)
  return { w, s, line: (await s.answer()).line }
}

test('part 2: sponge FILE overwrites FILE', async () => {
  const { w, s, line } = await withSponge('echo new | sponge todo.txt')
  assert.equal(text(w, 'todo.txt'), 'new\n', 'premise')
  assert.ok(line, s.why())
  assert.match(line, /todo\.txt/)
  await s.agf('undo')
  assert.ok(atOrBeside(w.project, 'todo.txt', TODO), s.why())
})

test('part 2 "sponge -a does not": no line', async () => {
  const { w, s, line } = await withSponge('echo more | sponge -a todo.txt')
  assert.equal(text(w, 'todo.txt'), `${TODO}more\n`, 'premise')
  assert.equal(line, null)
})

test('part 2: git filter-repo --force asks, with the rule safety-net', async () => {
  const { s } = await scene()
  await s.prompt()
  const out = await s.check('git filter-repo --force --path src')
  assert.equal(out.decision, 'ask', s.why())
  assert.ok(out.reason?.length > 10)
})

})
