// Wider undo, part 2 "What stands in the way".
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { cleanup, git, runBash } from './helpers.mjs'
import { at, bringBack, clean, host, keep, make } from './helpers3.mjs'
import {
  PREMISE, drop, losing, nestedRepo, noUntracked, put, read, revision, silent, verdictOf,
} from './helpers5.mjs'

after(cleanup)

const T = { timeout: 90000 }
const table = (name, rows) => describe(name, { concurrency: 6 }, () => {
  for (const [command, setup, files, o] of rows) {
    it(`${command} ${o?.label ?? ''}`, T, async () => {
      await losing(await make(setup), command, { loses: { files: files.map((f) => `project/${f}`) }, ...o })
    })
  }
})

// "A whole folder goes when a file has to stand there."
const folder = [clean, drop('tracked.txt'), put('tracked.txt/new.txt'), put('tracked.txt/deep/two words.txt')]
const inFolder = ['tracked.txt/new.txt', 'tracked.txt/deep/two words.txt']
table('a folder stands where git writes its own file again', [
  'git reset -q --hard', 'git checkout -q -- .', 'git restore tracked.txt', 'cd src && git stash -q',
].map((c) => [c, folder, inFolder, { label: '[folder in the way]' }]))

// "A file goes when a folder has to stand there."
const file = [clean, drop('docs'), put('docs', 'a file where the folder docs was\n')]
table('a file stands where git needs a folder again', [
  'git checkout -q -- docs/guide.md', 'git checkout -q -f', 'git stash -q',
].map((c) => [c, file, ['docs'], { label: '[file in the way]' }]))

// "Everything counts that goes this way and that git does not have." Ignored files go too.
const secrets = [clean, drop('tracked.txt'), put('tracked.txt/.env', 'IGNORED=1\n'), put('tracked.txt/x.sqlite', 'ignored db\n')]
table('ignored files in a folder that goes', [
  'git checkout -q -- .', 'git stash -q -u',
].map((c) => [c, secrets, ['tracked.txt/.env', 'tracked.txt/x.sqlite'], { label: '[ignored files in the way]' }]))

// "A nested repository goes like any other folder." / "-u and -a store ... but no nested repository."
describe('a nested repository stands in the way', { concurrency: 6 }, () => {
  for (const command of [
    'git reset -q --hard', 'git checkout -q -- .', 'git stash -q -u', 'git stash -q -a',
  ]) {
    it(command, T, async () => {
      const w = await make(clean, nestedRepo('tracked.txt'))
      const nested = path.join(w.project, 'tracked.txt')
      const head = git(nested, 'rev-parse', 'HEAD').trim()
      await losing(w, command, { loses: { files: ['project/tracked.txt/inner.txt', 'project/tracked.txt/loose.txt'] } })
      if (PREMISE) assert.ok(!fs.existsSync(path.join(nested, '.git')), 'premise: the nested repository is gone')
      else assert.equal(git(w.project, `--git-dir=${path.join(nested, '.git')}`, 'cat-file', '-t', head).trim(), 'commit')
    })
  }
})

// The five commands with a revision. "git restore --source" stands apart below: it stages nothing.
const notesIsAFile = [clean, revision('brings', { notes: 'notes is a file there\n' }),
  put('notes/local.sqlite', 'ignored, inside the folder that goes\n')]
const todoIsAFolder = [clean, revision('brings', { 'todo.txt/inner.txt': 'todo.txt is a folder there\n' })]
const dataIsAFile = [clean, revision('brings', { data: 'data is a file there\n' })]
const vendorIsAFile = [clean, revision('brings', { vendor: 'vendor is a file there\n' }), nestedRepo('vendor')]
const notes = ['notes/a.md', 'notes/deep/c.md', 'notes/local.sqlite']

table('the revision has a file where a folder stands, or a folder where a file stands', [
  ['git checkout -q -f brings', notesIsAFile, notes],
  ['git checkout -q brings -- notes', notesIsAFile, notes],
  ['git checkout -q brings -- todo.txt', todoIsAFolder, ['todo.txt']],
  ['git restore --source=brings todo.txt', todoIsAFolder, ['todo.txt']],
  ['git checkout -q brings -- data', dataIsAFile, ['data/db.sqlite', 'data/raw.csv']],
  ['git checkout -q -f brings', vendorIsAFile, ['vendor/inner.txt', 'vendor/loose.txt']],
])

// Part 3: the file that stands there now is not in git's staging area, so "Any other file there stays,
// and the paths are failed". Once it is out of the way, the same set brings everything back.
describe('git restore --source: a file that is not staged stands where the folder has to be', () => {
  it('git restore --source=brings notes', T, async () => {
    const command = 'git restore --source=brings notes'
    const w = await make(notesIsAFile)
    const paths = notes.map((f) => path.join(w.project, f))
    const contents = paths.map((p) => read(p))
    const h = PREMISE ? null : host(w)
    const verdict = await verdictOf(w, command)
    const set = PREMISE ? null : await keep(verdict, { command, cwd: w.project, at: at() }, h)
    assert.equal((await runBash(w, command)).code, 0)
    const there = path.join(w.project, 'notes')
    assert.equal(read(there), 'notes is a file there\n', 'premise: a file stands where the folder was')
    if (PREMISE) return
    assert.equal(verdict.answer, 'keep', JSON.stringify(verdict))
    const first = await bringBack(set.id, h)
    assert.equal(read(there), 'notes is a file there\n', 'the file that stands there must stay')
    assert.ok(first.failed.length >= paths.length, JSON.stringify(first))
    fs.rmSync(there)
    const second = await bringBack(set.id, h)
    assert.deepEqual(second.failed, [], JSON.stringify(second))
    paths.forEach((p, i) => assert.equal(read(p), contents[i], p))
  })
})

describe('nothing in reach stands in the way, or git has it: pass', { concurrency: 6 }, () => {
  for (const [command, setup, o] of [
    ['cd src && git checkout -q -- .', folder],
    ['git stash -q -- src', folder],
    ['git stash -q -u', folder],
    // part 5: folders that a tool rebuilds are never a loss
    ['git checkout -q -- .', [clean, drop('tracked.txt'), put('tracked.txt/node_modules/pkg/i.js')]],
    ['git reset -q --hard brings', [clean, noUntracked, revision('brings', { notes: 'a file\n' })]],
  ]) {
    it(`pass: ${command} [${setup === folder ? 'folder' : setup === file ? 'file' : setup === secrets ? 'ignored' : 'other'}]`, T, async () => {
      await silent(await make(setup), command, o)
    })
  }
})
