// Wider undo, part 2 "The staging area": commands of the same form that lose nothing.
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { cleanup } from './helpers.mjs'
import { ahead, clean, make, rev } from './helpers3.mjs'
import { PREMISE, losing, noUntracked, silent, silentFiles, stage, gone, g } from './helpers5.mjs'

after(cleanup)

const T = { timeout: 90000 }
const newFile = [clean, stage('staged.txt')]
const stagedChange = [clean, stage('tracked.txt')]

// "When these commands throw nothing away, the answer is pass."
describe('staging area: throws nothing away: pass', { concurrency: 6 }, () => {
  for (const [command, setup] of [
    ['git reset -q --soft HEAD~3 && git commit -qm all', [clean, ahead(3)]],
    ['git rm -r -q --cached . && git add .', [clean]],
    ['git rm -rf -q --cached . && git add . && git commit -qm x', [clean]],
    ['cd src && git rm -r -q --cached . && git add . && git commit -qm x', [clean]],
    ['git reset -q && git add -A', newFile],
    ['git restore --staged .', stagedChange],
    ['git rm -q --cached staged.txt', newFile],
    ['git add -A && git commit -qm wip', []],
    // the contract's own example: after a plain commit, a commit has the file
    ['rm staged.txt && git commit -qm x', newFile],
    ['rm tracked.txt && git add -A', [clean]],
    ['git commit -qam x && git reset -q HEAD~1', []],
  ]) {
    it(`pass: ${command}${setup.length ? '' : ' [with uncommitted changes]'}`, T, async () => {
      await silentFiles(await make(setup), command)
    })
  }
})

// "A branch that a soft or mixed reset moved stays where it is."
describe('staging area: a soft or mixed reset moves a branch and the undo leaves it there', { concurrency: 4 }, () => {
  for (const command of [
    'git reset -q --soft HEAD~1 && git reset -q --hard',
    'git reset -q --mixed HEAD~1 && git checkout -q -- . && git clean -qfd',
  ]) {
    it(command, T, async () => {
      const w = await make(clean, noUntracked, ahead(1), g('push', '-q', 'origin', 'main'), stage('tracked.txt'))
      const before = rev(w.project, 'HEAD~1')
      await losing(w, command, gone('tracked.txt'))
      if (!PREMISE) assert.equal(rev(w.project, 'refs/heads/main'), before, 'main was moved by bringBack')
    })
  }
})
