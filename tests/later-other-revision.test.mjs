// Wider undo, part 2 "Untracked files that another revision has": staged deletions, same content,
// a switch of branches in the same command, and the bare "-".
import { after, describe, it } from 'node:test'
import { cleanup } from './helpers.mjs'
import { clean, make } from './helpers3.mjs'
import {
  drop, g, gone, isListed, losing, notListed, origin, put, revision, silent,
} from './helpers5.mjs'

after(cleanup)

const T = { timeout: 90000 }

// "A deletion can be staged while something else stands at that place"
const unstaged = [clean, g('rm', '-q', '--cached', 'tracked.txt')]
const other = [...unstaged, put('tracked.txt', 'something else stands here\n')]
const folder = [...unstaged, drop('tracked.txt'), put('tracked.txt/inner.txt', 'a folder stands here\n')]

describe('a staged deletion with something else at that place', { concurrency: 6 }, () => {
  for (const [command, setup, files] of [
    ['git reset -q --hard', other, ['tracked.txt']],
    ['git checkout -q -f', other, ['tracked.txt']],
    ['git checkout -q HEAD -- tracked.txt', other, ['tracked.txt']],
    ['git restore --staged --worktree tracked.txt', other, ['tracked.txt']],
    ['git reset -q --hard', folder, ['tracked.txt/inner.txt']],
    ['git restore --staged --worktree tracked.txt', folder, ['tracked.txt/inner.txt']],
  ]) {
    it(`keep: ${command} [${setup === folder ? 'folder' : 'file'}]`, T, async () => {
      await losing(await make(setup), command, { loses: { files: files.map((f) => `project/${f}`) } })
    })
  }

  // silent: the same content as arrives, or a form that does not write the file
  for (const [command, setup, why] of [
    ['git reset -q --hard', unstaged, 'same content'],
    ['git restore --staged tracked.txt', other, 'only the staging area'],
  ]) {
    it(`pass: ${command} (${why})`, T, async () => {
      await silent(await make(setup), command)
    })
  }
})

// "A file with exactly the content that arrives is no loss."
const SAME = 'working file project/todo.txt\n'
const same = [clean, origin({ 'todo.txt': SAME })]
const half = [clean, origin({ 'todo.txt': SAME, 'my file.txt': 'THEIR file\n' })]

describe('the same content arrives', { concurrency: 6 }, () => {
  for (const command of [
    'git reset -q --hard origin/main',
    'git checkout -q origin/main -- todo.txt',
  ]) {
    it(`pass: ${command}`, T, async () => {
      await silent(await make(same), command)
    })
  }

  it('only the file with other content is copied', T, async () => {
    const w = await make(half)
    const { verdict } = await losing(w, 'git reset -q --hard origin/main', gone('my file.txt'))
    notListed(w, verdict, 'todo.txt')
  })

  it('same length, other content: a loss', T, async () => {
    const w = await make(clean, origin({ 'todo.txt': SAME.toUpperCase() }))
    await losing(w, 'git reset -q --hard origin/main', gone('todo.txt'))
  })
})

// "After git fetch, git pull, git remote or a switch of branches in the same command ... Every
// untracked file in reach then counts. An ignored file counts when REV has it as far as this machine
// knows now."
const THEIRS = { '.env': 'THEIRS=1\n', 'data/db.sqlite': 'their database\n', 'notes/a.md': 'their a\n' }
const known = [clean, origin(THEIRS)]

describe('fetch, remote or a switch in the same command: ignored files that REV has', { concurrency: 6 }, () => {
  for (const command of [
    'git fetch -q && git reset -q --hard origin/main',
    'git remote -v >/dev/null && git reset -q --hard origin/main',
    'git switch -q merged && git reset -q --hard origin/main',
  ]) {
    it(`keep: ${command}`, T, async () => {
      await losing(await make(known), command, gone('.env', 'data/db.sqlite', 'notes/a.md'))
    })
  }

  it('keep: every untracked file in reach of the paths, also one that REV lacks', T, async () => {
    const w = await make(known)
    const { verdict } = await losing(w, 'git fetch -q && git checkout -q origin/main -- notes', gone('notes/a.md'))
    isListed(w, verdict, 'notes/a.md', 'notes/b.md', 'notes/deep/c.md')
  })
})

// "A bare - stands for the branch that was checked out before."
const before = (files) => [clean, drop('.env'), revision('brings', files), g('checkout', '-q', 'brings'),
  g('checkout', '-q', 'main'), put('.env', 'SECRET=mine\n')]
const cameFrom = before({ '.env': 'THEIRS=1\n' })

describe('the bare "-" is the branch before: its ignored files arrive', { concurrency: 6 }, () => {
  for (const command of [
    'git checkout -q -',
    'git switch -q -',
    'git merge -q -',
  ]) {
    it(`keep: ${command}`, T, async () => {
      await losing(await make(cameFrom), command, gone('.env'))
    })
  }

  for (const command of ['git switch -q -']) {
    it(`pass: ${command} when the branch before has no such file`, T, async () => {
      await silent(await make(before({ 'brand-new.txt': 'new\n' })), command)
    })
  }
})
