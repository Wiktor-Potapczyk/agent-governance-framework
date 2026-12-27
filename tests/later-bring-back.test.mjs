// Wider contract part 3 "Files", and part 8 "To the first contract": rsync and perl -i.bak.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { cleanup, git, norm, runBash, skipReason, walk, write } from './helpers.mjs'
import { ask, at, bringBack, clean, commit, host, keep, losing, make, read, silent } from './helpers3.mjs'

after(cleanup)

const T = { timeout: 90000 }
const DIRTY = 'uncommitted work\n'

async function run(w, command, cwd = w.project) {
  const h = host(w)
  const line = command.replaceAll('@OUTSIDE@', w.outside.replace(/\\/g, '/'))
  const verdict = await ask(w, h, line, cwd)
  assert.equal(verdict.answer, 'keep', `${command}\n${JSON.stringify(verdict)}`)
  const { id } = await keep(verdict, { command: line, cwd, at: at() }, h)
  const out = await runBash(w, line, cwd)
  assert.equal(out.code, 0, `${command}\n${out.stderr}`)
  return () => bringBack(id, h)
}
const p = (w, rel) => path.join(w.project, rel)
const has = (list, file) => (list ?? []).map(norm).includes(norm(file))
const staged = (w, rel) => git(w.project, 'show', `:${rel}`)
const stage = (w, rel, content) => { write(w.project, rel, content); git(w.project, 'add', '--', rel) }

// ---------------------------------------------------------------- other content that git has staged

describe('part 3: the staging area holds what stands at the path: the copy takes its place again', { concurrency: 6 }, () => {
  it('the staged version differs from the last commit', T, async () => {
    const w = await make(clean, (w) => { stage(w, 'tracked.txt', 'staged version\n'); write(w.project, 'tracked.txt', DIRTY) })
    const back = await run(w, 'git checkout -- tracked.txt')
    assert.equal(read(p(w, 'tracked.txt')), 'staged version\n', 'premise')
    const result = await back()
    assert.equal(read(p(w, 'tracked.txt')), DIRTY, JSON.stringify(result))
    assert.ok(has(result.back, p(w, 'tracked.txt')), JSON.stringify(result))
    assert.deepEqual([result.beside, result.failed], [[], []])
    assert.equal(staged(w, 'tracked.txt'), 'staged version\n', 'the staged content must stay')
  })

  it('a file made again after the command and then staged', T, async () => {
    const w = await make()
    const back = await run(w, 'rm todo.txt')
    stage(w, 'todo.txt', 'newer, and staged\n')
    const result = await back()
    assert.equal(read(p(w, 'todo.txt')), 'working file project/todo.txt\n', JSON.stringify(result))
    assert.ok(has(result.back, p(w, 'todo.txt')), JSON.stringify(result))
    assert.deepEqual(result.beside, [])
    assert.equal(staged(w, 'todo.txt'), 'newer, and staged\n')
  })

  it('git checkout REV -- FILE stages what it writes: back', T, async () => {
    const w = await make(clean, (w) => commit(w.project, 'tracked.txt', 'second version\n'), (w) => write(w.project, 'tracked.txt', DIRTY))
    const back = await run(w, 'git checkout -q HEAD~1 -- tracked.txt')
    const result = await back()
    assert.equal(read(p(w, 'tracked.txt')), DIRTY, JSON.stringify(result))
    assert.deepEqual([result.beside, result.failed], [[], []])
  })

  it('git restore --source=REV leaves the staging area: what it wrote is not staged, so beside', T, async () => {
    const w = await make(clean, (w) => commit(w.project, 'tracked.txt', 'second version\n'), (w) => write(w.project, 'tracked.txt', DIRTY))
    const back = await run(w, 'git restore --source=HEAD~1 tracked.txt')
    const arrived = read(p(w, 'tracked.txt'))
    const result = await back()
    assert.equal(read(p(w, 'tracked.txt')), arrived, JSON.stringify(result))
    assert.equal(read(p(w, 'tracked.txt.agf-kept')), DIRTY, JSON.stringify(result))
    assert.equal(result.beside.length, 1)
  })
})

// ---------------------------------------------------------------- a file where a folder has to be

const NOTES = ['notes/a.md', 'notes/b.md', 'notes/deep/c.md']
const notesBack = (w) => {
  for (const rel of NOTES) assert.equal(read(p(w, rel)), `working file project/${rel}\n`, `${rel} is not back`)
}

describe('part 3: such a file stands where a folder has to be: the file goes, the folder comes back', { concurrency: 6 }, () => {
  it('a staged file stands where the deleted folder was', T, async () => {
    const w = await make()
    const back = await run(w, 'rm -rf notes')
    stage(w, 'notes', 'notes is a file now, staged\n')
    const result = await back()
    notesBack(w)
    assert.deepEqual(result.failed, [], JSON.stringify(result))
    for (const rel of NOTES) assert.ok(has(result.back, p(w, rel)), `${rel}: ${JSON.stringify(result)}`)
    assert.equal(staged(w, 'notes'), 'notes is a file now, staged\n', 'the staged content must stay')
  })

  for (const command of ['git checkout -- .', 'git reset -q --hard']) {
    it(`${command} puts the tracked file where the user had made a folder: the undo brings the folder back`, T, async () => {
      // part 2 "What stands in the way", the example
      const w = await make(clean, (w) => {
        fs.rmSync(p(w, 'tracked.txt'))
        write(w.project, 'tracked.txt/one.txt', 'new file one\n')
        write(w.project, 'tracked.txt/deeper/two.txt', 'new file two\n')
      })
      await losing(w, command, {
        files: ['project/tracked.txt/one.txt', 'project/tracked.txt/deeper/two.txt'],
        loses: { files: ['project/tracked.txt/one.txt', 'project/tracked.txt/deeper/two.txt'] },
      })
      assert.equal(read(p(w, 'tracked.txt/one.txt')), 'new file one\n', 'not back at its own place')
      assert.equal(read(p(w, 'tracked.txt/deeper/two.txt')), 'new file two\n', 'not back at its own place')
    })
  }
})

describe('part 3: any other file that stands there stays, and the paths are failed', { concurrency: 6 }, () => {
  for (const [what, block] of [
    ['a file that git does not have', (w) => write(w.project, 'notes', 'a file, not staged\n')],
    ['a staged file that was changed again', (w) => { stage(w, 'notes', 'staged\n'); write(w.project, 'notes', 'changed after staging\n') }],
    ['a file whose content is staged under another name only', (w) => { stage(w, 'elsewhere', 'same words\n'); write(w.project, 'notes', 'same words\n') }],
  ]) {
    it(what, T, async () => {
      const w = await make()
      const back = await run(w, 'rm -rf notes')
      block(w)
      const mine = read(p(w, 'notes'))
      const result = await back()
      assert.equal(read(p(w, 'notes')), mine, 'the file in the way was destroyed')
      for (const rel of NOTES) assert.ok(has(result.failed, p(w, rel)), `${rel} is not failed: ${JSON.stringify(result)}`)
    })
  }
})

// ---------------------------------------------------------------- a whole repository

/** A repository of its own below `dir`, never pushed, with unchanged, changed and untracked files. */
function repo(dir) {
  fs.mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '--template=', '--initial-branch=main')
  git(dir, 'config', 'core.autocrlf', 'false')
  for (const rel of ['plain.txt', 'lib/deep/util.js', 'a file.txt', '.gitignore', 'edited.txt']) {
    write(dir, rel, rel === '.gitignore' ? '*.secret\n' : `committed ${rel}\n`)
  }
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'never pushed')
  write(dir, 'edited.txt', 'changed, not committed\n')
  write(dir, 'loose.txt', 'untracked\n')
  write(dir, 'key.secret', 'ignored\n')
}
const WHOLE = {
  'plain.txt': 'committed plain.txt\n', 'lib/deep/util.js': 'committed lib/deep/util.js\n',
  'a file.txt': 'committed a file.txt\n', '.gitignore': '*.secret\n', 'edited.txt': 'changed, not committed\n',
  'loose.txt': 'untracked\n', 'key.secret': 'ignored\n',
}

describe('part 3: a deleted repository is complete after the undo', { concurrency: 6 }, () => {
  for (const [command, where] of [
    ['rm -rf vendor/lib', (w) => p(w, 'vendor/lib')],
    ['git clean -qffd', (w) => p(w, 'vendor/lib')],
    ['find vendor -delete', (w) => p(w, 'vendor/lib')],
    ['rm -rf @OUTSIDE@/lib', (w) => path.join(w.outside, 'lib')],
  ]) {
    it(command, T, async () => {
      const w = await make()
      const dir = where(w)
      repo(dir)
      const head = git(dir, 'rev-parse', 'HEAD').trim()
      const back = await run(w, command)
      assert.ok(!fs.existsSync(path.join(dir, 'plain.txt')), 'premise: the repository is gone')
      const result = await back()
      assert.deepEqual(result.failed, [], JSON.stringify(result))
      assert.equal(git(dir, 'rev-parse', 'HEAD').trim(), head)
      for (const [rel, content] of Object.entries(WHOLE)) assert.equal(read(path.join(dir, rel)), content, `${rel}: ${JSON.stringify(result)}`)
      // nothing is missing and nothing is extra
      const found = walk(dir).map((f) => path.relative(dir, f).replace(/\\/g, '/')).sort()
      assert.deepEqual(found, Object.keys(WHOLE).sort())
      const status = git(dir, 'status', '--porcelain', '--untracked-files=no').split('\n').filter(Boolean)
      assert.deepEqual(status.map((l) => l.slice(3)), ['edited.txt'], `git status: ${status.join(', ')}`)
    })
  }
})

// ---------------------------------------------------------------- part 8: rsync and perl

const bak = (w) => write(w.project, 'todo.txt.bak', 'an older backup, stored nowhere else\n')
const lose = (...rels) => ({ files: rels.map((r) => `project/${r}`), loses: { files: rels.map((r) => `project/${r}`) } })

describe('part 8: perl -i.bak keeps the old content itself, like sed -i.bak', { concurrency: 6 }, () => {
  for (const command of [
    "perl -i.bak -pe 's/working/edited/' todo.txt",
    "perl -pi.bak -e 's/working/edited/' todo.txt",
    "sed -i.bak 's/working/edited/' todo.txt",
  ]) {
    it(`pass: ${command}`, { ...T, skip: process.platform === 'darwin' && command.startsWith('sed') }, async () => {
      // the old content stands in the backup, not at its path: check the premise by hand
      const w = await make()
      const before = read(p(w, 'todo.txt'))
      const verdict = await ask(w, host(w), command)
      const out = await runBash(w, command)
      assert.equal(out.code, 0, out.stderr)
      assert.ok(['.bak', '.orig'].some((end) => read(p(w, `todo.txt${end}`)) === before), 'premise: no backup holds the old content')
      assert.deepEqual(verdict, { answer: 'pass' }, `${command}\n${JSON.stringify(verdict)}`)
    })
  }

  /** The content the file had before the command is not in the file, and no backup of the command holds it. */
  for (const [command, setup, rel] of [
    // the backup exists already and is overwritten
    ["perl -i.bak -pe 's/working/edited/' todo.txt", [bak], 'todo.txt.bak'],
    // the second run writes the edited text over the backup of the original
    ["perl -i.bak -pe 's/working/one/' todo.txt && perl -i.bak -pe 's/one/two/' todo.txt", [], 'todo.txt'],
    ["perl -i.bak -pe 's/working/one/' todo.txt && rm todo.txt.bak", [], 'todo.txt'],
    ["sed -i.bak 's/working/one/' todo.txt && rm todo.txt.bak", [], 'todo.txt'],
  ]) {
    it(`keep: ${command} [${setup.length}]`, { ...T, skip: process.platform === 'darwin' && command.startsWith('sed') }, async () => {
      await losing(await make(setup), command, lose(rel))
    })
  }
})

describe('part 8: rsync -n destroys nothing; --ignore-existing overwrites nothing, but --delete still deletes',
  { concurrency: 6, skip: skipReason({ needs: 'rsync' }) }, () => {
    const dest = (w) => { write(w.project, 'dest/app.js', 'mine\n'); write(w.project, 'dest/extra.js', 'only in dest\n') }
    it('keep: rsync -a --ignore-existing --delete src/ dest/', T, async () => {
      const w = await make(dest)
      await losing(w, 'rsync -a --ignore-existing --delete src/ dest/', lose('dest/extra.js'))
    })
    for (const command of [
      'rsync -a --ignore-existing src/ dest/',
      'rsync -n -a --delete src/ dest/',
      'rsync -a --delete -n src/ dest/',
    ]) {
      it(`pass: ${command}`, T, async () => {
        await silent(await make(dest), command)
      })
    }
  })
