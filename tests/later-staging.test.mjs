// Wider undo, part 2 "The staging area": the losing side.
import { after, describe, it } from 'node:test'
import { cleanup } from './helpers.mjs'
import { clean, make } from './helpers3.mjs'
import { drop, g, gone, losing, noUntracked, stage } from './helpers5.mjs'

after(cleanup)

const T = { timeout: 90000 }
const newFile = [clean, noUntracked, stage('staged.txt')]
const stagedChange = [clean, noUntracked, stage('tracked.txt')]
const table = (name, rows) => describe(name, { concurrency: 6 }, () => {
  for (const [command, setup, files, o] of rows) {
    it(command.replaceAll('\n', ' \\n '), T, async () => {
      await losing(await make(setup), command, { ...gone(...files), ...o })
    })
  }
})

// bullet 1: "When the same command also throws files away, only the commit helps that is current by then."
table('staging area: a command empties it and then files are thrown away', [
  ['git reset -q && git clean -qfd', newFile, ['staged.txt']],
  ['git reset -q --mixed && git checkout -q -- .', stagedChange, ['tracked.txt']],
  ['git restore --staged . && git checkout -q -- .', stagedChange, ['tracked.txt']],
  ['git rm -r -q --cached . && git clean -qfd', newFile, ['staged.txt']],
  ['git read-tree HEAD && git clean -qfd', newFile, ['staged.txt']],
  ['git rm -q --cached staged.txt && rm staged.txt', newFile, ['staged.txt']],
  // the order: thrown away first, unstaged after
  ['rm staged.txt && git reset -q', newFile, ['staged.txt']],
  ['cd src && git reset -q && git clean -qfd', [clean, noUntracked, stage('src/new.js')], ['src/new.js']],
  ['git reset -q && git clean -qfd', [clean, noUntracked, stage('zażółć plik.txt'), stage('two words.txt')],
    ['zażółć plik.txt', 'two words.txt']],
])

// bullet 2: "A file that the same command also deletes or overwrites then needs the last commit."
table('staging area: git add and its relatives after a deletion or an overwrite', [
  ['rm staged.txt && git add -A', newFile, ['staged.txt']],
  ['rm staged.txt && git add staged.txt', newFile, ['staged.txt']],
  ['rm staged.txt && echo more >> README.md && git commit -qam x', newFile, ['staged.txt']],
  ['echo newer > tracked.txt && git add tracked.txt', stagedChange, ['tracked.txt']],
  ['echo newer > tracked.txt && git commit -qm x tracked.txt', stagedChange, ['tracked.txt']],
  ['git mv -f README.md staged.txt', newFile, ['staged.txt']],
])

// bullet 3: "A commit that the same command makes and drops again does not help."
const UNTRACKED = ['changed.txt', 'src/changed.js', 'todo.txt', 'my file.txt', 'notes/a.md', 'notes/deep/c.md', 'src/scratch.js']
table('staging area: a commit that the same command makes and drops again', [
  ['git commit -qam wip && git reset -q --hard HEAD~1', [], ['changed.txt', 'src/changed.js']],
  ['git add -A && git commit -qm wip && git reset -q --hard HEAD~1', [], UNTRACKED],
  ['git add -A && git commit -qm wip && git switch -q -C main HEAD~1', [], UNTRACKED],
  ['git commit -qam wip && git reset -q --soft HEAD~1 && git reset -q --hard', [], ['changed.txt', 'src/changed.js']],
  ['git add -A && git stash -q && git stash drop -q', [], UNTRACKED],
  ['(cd src && git add -A && git commit -qm wip && git reset -q --hard HEAD~1)', [], UNTRACKED],
  ['git add -f .env && git commit -qm wip && git reset -q --hard HEAD~1', [clean, noUntracked], ['.env']],
])
