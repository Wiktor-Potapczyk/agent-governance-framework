// Wider undo, part 2 "Files that do not stop git" and "Which revision arrives".
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { cleanup, git, norm, runBash } from './helpers.mjs'
import { ask, bringBack, clean, host, keep, make } from './helpers3.mjs'
import { PREMISE, committed, drop, g, gone, losing, origin, put, revision, silent, stage } from './helpers5.mjs'

// Under core.ignorecase, which git sets where the file system ignores case (Windows, macOS), git goes on here and the
// staged file is gone: it takes an unchanged file that the staging area holds for one that may go. Without it git stops.
// (check_ok_to_remove in git's unpack-trees.c; seen with 2.34.1 and 2.52.0, the setting on and off.)
// Asked before the first test is declared: a later await would let after(cleanup) run under the worlds still being made.
const IGNORECASE = git((await make([clean])).project, 'config', '--type=bool', '--default=false', 'core.ignorecase').trim() === 'true'

after(cleanup)

const T = { timeout: 90000 }
const table = (name, rows) => describe(name, { concurrency: 6 }, () => {
  for (const [command, setup, files, label = ''] of rows) {
    it(`${command} ${label}`, T, async () => {
      await losing(await make(setup), command, gone(...files))
    })
  }
})

const THEIRS = { '.env': 'THEIRS=1\n' }
const brings = [clean, revision('brings', THEIRS)]

table('an ignored file that the revision has', [
  'git switch -q brings', 'git merge -q brings', 'git rebase -q brings', 'git cherry-pick brings',
  'git reset -q --keep brings', 'git switch -q -c topic brings',
].map((c) => [c, brings, ['.env']]))

// "With git revert REV it is the commit before REV."
table('git revert brings back what REV removed', [
  ['git revert --no-edit HEAD', [clean, committed({ '.env': 'OLD=1\n' }), g('rm', '-q', '.env'), g('commit', '-qm', 'no env'),
    put('.env', 'SECRET=mine\n')], ['.env']],
])

// "when it stands in the way"
table('an ignored file or folder stands in the way', [
  ['git checkout -q brings', [clean, revision('brings', { data: 'a file\n' })], ['data/db.sqlite', 'data/raw.csv'], '[data is a file there]'],
  ['git merge -q brings', [clean, revision('brings', { '.env/inner': 'x\n' })], ['.env'], '[.env is a folder there]'],
])

// "With git pull it is the upstream branch, as far as this machine knows it before the command."
const upstream = [clean, origin(THEIRS)]
table('git pull: the upstream branch', [
  ['git pull -q --ff-only', upstream, ['.env']],
  ['git pull -q --rebase', upstream, ['.env']],
  // "After git checkout main in the same command, it is the upstream of main."
  ['git checkout -q main && git pull -q --ff-only', [...upstream, g('checkout', '-q', 'merged')], ['.env'], '[on merged]'],
])

// "FETCH_HEAD after git fetch is the branch that the fetch names, or else the upstream branch"
const elsewhere = [clean, origin(THEIRS, { branch: 'other' })]
table('FETCH_HEAD', [
  ['git fetch -q origin other && git merge -q FETCH_HEAD', elsewhere, ['.env'], '[the fetch names other]'],
  ['git fetch -q && git merge -q FETCH_HEAD', upstream, ['.env'], '[no branch named]'],
])

// "A new file that is staged and not committed. It counts when it stands in the way of a file or folder."
const stagedFile = [clean, revision('brings', { 'extra/inner.txt': 'x\n' }), stage('extra')]
const stagedInFolder = [clean, revision('brings', { newdir: 'a file\n' }), stage('newdir/n.txt')]
const tookThePlace = [clean, revision('brings', {}, { remove: ['tracked.txt'] }), drop('tracked.txt'), stage('tracked.txt/new.txt')]

const STAGED_FILE = ['git checkout -q brings', stagedFile, ['extra'], '[staged file, a folder there]']

table('a new staged file stands in the way, or its folder replaced a tracked file', [
  ...(IGNORECASE ? [STAGED_FILE] : []),
  ['git merge -q brings', stagedInFolder, ['newdir/n.txt'], '[staged folder, a file there]'],
  ['git checkout -q brings', tookThePlace, ['tracked.txt/new.txt'], '[folder for a tracked file that brings lacks]'],
  // "git reset --merge REV is the exception: it throws staged changes away"
  ['git reset -q --merge brings', [clean, revision('brings', { 'staged.txt': 'theirs\n' }), stage('staged.txt')], ['staged.txt'], '[same name]'],
])

// AGF cannot be sure that git stops, and "AGF may keep more here than git overwrites". The copy must do no harm.
if (!IGNORECASE) {
  const [command, setup, [rel], label] = STAGED_FILE
  describe('a new staged file stands in the way, and git stops', () => {
    it(`${command} ${label}`, T, async () => {
      const w = await make(setup)
      const file = path.join(w.project, rel)
      const mine = fs.readFileSync(file, 'utf8')
      const head = git(w.project, 'symbolic-ref', 'HEAD')
      const h = PREMISE ? null : host(w)
      let id = null
      if (!PREMISE) {
        const verdict = await ask(w, h, command)
        assert.equal(verdict.answer, 'keep', JSON.stringify(verdict))
        assert.ok(verdict.files.map(norm).includes(norm(file)), JSON.stringify(verdict))
        ;({ id } = await keep(verdict, { command, cwd: w.project, at: Date.now() }, h))
      }

      const run = await runBash(w, command)
      assert.notEqual(run.code, 0, 'premise: git did not stop')
      assert.equal(git(w.project, 'symbolic-ref', 'HEAD'), head, 'premise: the branch changed')
      assert.equal(fs.readFileSync(file, 'utf8'), mine, `premise: the file changed. ${run.stderr}`)

      if (PREMISE) return
      const result = await bringBack(id, h)
      assert.equal(fs.readFileSync(file, 'utf8'), mine, JSON.stringify(result))
      assert.ok(!fs.existsSync(`${file}.agf-kept`), JSON.stringify(result))
      assert.deepEqual([result.beside, result.failed], [[], []], JSON.stringify(result))
    })
  })
}

// "When the revision has a file of the same name as a new staged file, these commands stop. Nothing is lost then."
const sameName = [clean, revision('brings', { 'staged.txt': 'theirs\n' }), stage('staged.txt')]
describe('git stops, or no such file stands there: pass', { concurrency: 6 }, () => {
  for (const command of ['git merge -q brings']) {
    it(`pass: ${command} stops at the staged file of the same name`, T, async () => {
      await silent(await make(sameName), command, { exit: false })
    })
  }

  // "git rebase and git cherry-pick stop at any staged change."
  for (const [command, name, setup] of [
    ['git rebase -q brings', 'staged file', stagedFile],
    ['git cherry-pick brings', 'staged folder', stagedInFolder],
  ]) {
    it(`pass: ${command} stops [${name}]`, T, async () => {
      await silent(await make(setup), command, { exit: false })
    })
  }

  for (const [command, setup, label] of [
    ['git switch -q feature', [clean], 'feature has no ignored file'],
    ['git pull -q --ff-only', [clean, origin({ 'brand-new.txt': 'new\n' })], 'upstream has no such file'],
    ['git fetch -q origin main && git checkout -q FETCH_HEAD', [clean, origin({ 'brand-new.txt': 'new\n' })], 'no such file'],
    ['git checkout -q brings', [clean, revision('brings', { 'data/seed.csv': 'x\n' })], 'another name in the ignored folder'],
    ['git switch -q feature', [clean, stage('staged.txt')], 'staged file not in the way'],
    ['git checkout -q -b topic brings', [clean, drop('.env'), revision('brings', THEIRS)], 'no .env on disk'],
  ]) {
    it(`pass: ${command} (${label})`, T, async () => {
      await silent(await make(setup), command)
    })
  }
})
