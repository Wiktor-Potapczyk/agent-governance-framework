// Wider undo, part 2 "Ignore rules that change": what loses nothing, and files that do not count.
import { after, describe, it } from 'node:test'
import { cleanup } from './helpers.mjs'
import { clean, make } from './helpers3.mjs'
import {
  P, append, committed, losing, noUntracked, notListed, put, silent,
} from './helpers5.mjs'

after(cleanup)

const T = { timeout: 90000 }
const bare = [clean, noUntracked]

// no rule changes and nothing untracked: clean -fd spares every ignored file
describe('no line goes and nothing else is there: pass', { concurrency: 6 }, () => {
  for (const [command, setup] of [
    ['git checkout -q . && git clean -qfd', bare],
    ['git stash -q && git clean -qfd', [noUntracked]],
    ['git switch -q feature && git clean -qfd', bare],
  ]) {
    it(`pass: ${command}`, T, async () => {
      await silent(await make(setup), command)
    })
  }
})

const newLine = [clean, append('.gitignore', 'secret.txt\n'), put('secret.txt')]

// "When git clean runs first and the rules change after it, these files do not count."
describe('git clean first, the rules change after it: the hidden file does not count', { concurrency: 6 }, () => {
  // git stash keeps the changed .gitignore in the stash, the other three destroy it
  for (const [command, destroyed] of [
    ['git clean -qfd && git checkout -q .', ['todo.txt', '.gitignore']],
    ['git clean -qfd; git stash -q', ['todo.txt']],
    ['git clean -qfd\ngit restore .', ['todo.txt', '.gitignore']],
  ]) {
    it(command.replaceAll('\n', ' \\n '), T, async () => {
      const w = await make(newLine)
      const { verdict } = await losing(w, command, { loses: { files: P(...destroyed) } })
      notListed(w, verdict, 'secret.txt', '.env', 'data/raw.csv')
    })
  }
})

// "git clean -fd spares what git ignores." Files that no part takes out of hiding are not copied.
describe('git clean alone, or a line that stays: hidden files do not count', { concurrency: 6 }, () => {
  it('git clean -qfd with an uncommitted new line', T, async () => {
    const w = await make(newLine)
    const { verdict } = await losing(w, 'git clean -qfd', { loses: { files: P('todo.txt') } })
    notListed(w, verdict, 'secret.txt', '.env', 'data/raw.csv')
  })

  // the line is committed, so the last commit does not lack it
  it('git checkout -q . && git clean -qfd with a committed line', T, async () => {
    const w = await make(clean, committed({ '.gitignore': '.env\ndata/\nlogs/\n*.sqlite\nsecret.txt\n' }), put('secret.txt'))
    const { verdict } = await losing(w, 'git checkout -q . && git clean -qfd', { loses: { files: P('todo.txt') } })
    notListed(w, verdict, 'secret.txt', '.env', 'data/raw.csv')
  })

  it('git rm of another file leaves the rules', T, async () => {
    const w = await make(clean)
    const { verdict } = await losing(w, 'git rm -q README.md && git clean -qfd', { loses: { files: P('todo.txt') } })
    notListed(w, verdict, '.env', 'data/raw.csv', 'logs/app.log')
  })
})
