// Wider undo, part 2 "Untracked files that another revision has": after a fetch or switch, and the silent side.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { cleanup, fwd, git, norm, walk, write } from './helpers.mjs'
import { ask, clean, commit, host, losing, make, read, remoteHas, silent } from './helpers3.mjs'

after(cleanup)

const T = { timeout: 90000 }
const THEIRS = { 'todo.txt': 'their todo\n', 'notes/a.md': 'their a\n', '.env': 'THEIRS=1\n' }
const origin = remoteHas(THEIRS)
const later = remoteHas({ 'todo.txt': 'their todo\n', 'my file.txt': 'their file with a space\n' }, false)
const rels = (...names) => names.map((n) => `project/${n}`)
const overwritten = (...names) => ({ files: rels(...names), loses: { files: rels(...names) } })
const listed = (w, verdict) => (verdict.files ?? []).map((f) => fwd(path.relative(w.project, f))).sort()

describe('part 2: after fetch, pull, remote or a switch: every untracked file in reach', { concurrency: 6 }, () => {
  for (const command of [
    'git fetch -q && git reset -q --hard origin/main',
    'git fetch -q origin; git reset -q --hard origin/main',
    'git fetch -q && git checkout -q -f origin/main',
    'git fetch -q && git checkout -q origin/main -- .',
    // the pull stops at the untracked files, and the reset then writes them over
    'git pull -q --ff-only; git reset -q --hard origin/main',
    'git remote update >/dev/null && git reset -q --hard origin/main',
    'cd src && git fetch -q && git reset -q --hard origin/main',
  ]) {
    it(`keep: ${command}`, T, async () => {
      const w = await make(clean, later)
      const verdict = await ask(w, host(w), command)
      assert.equal(verdict.answer, 'keep', `${command}\n${JSON.stringify(verdict)}`)
      const got = listed(w, verdict)
      for (const f of ['todo.txt', 'my file.txt', 'notes/a.md', 'notes/deep/c.md', 'src/scratch.js']) {
        assert.ok(got.includes(f), `${command}\n${f} is missing from ${got}`)
      }
      for (const f of ['.env', 'data/raw.csv', 'data/db.sqlite', 'logs/app.log']) {
        assert.ok(!got.includes(f), `${command}\n${f} is ignored by git and must not count: ${got}`)
      }
      await losing(w, command, overwritten('todo.txt', 'my file.txt'))
    })
  }

  for (const command of [
    'git checkout -q feature && git reset -q --hard HEAD',
    'git switch -q feature && git checkout -q -f feature',
    'git switch -q feature && git checkout -q feature -- .',
  ]) {
    it(`keep after a switch of branches: ${command}`, T, async () => {
      const w = await make(clean)
      const verdict = await ask(w, host(w), command)
      assert.equal(verdict.answer, 'keep', `${command}\n${JSON.stringify(verdict)}`)
      for (const f of ['todo.txt', 'notes/a.md']) assert.ok(listed(w, verdict).includes(f), `${command}\n${f}: ${listed(w, verdict)}`)
    })
  }

  it('keep: a switch and a reset that do overwrite', T, async () => {
    const w = await make(clean, (x) => {
      git(x.project, 'checkout', '-q', '-b', 'brings')
      commit(x.project, 'todo.txt', 'their todo\n')
      git(x.project, 'checkout', '-q', 'main')
      git(x.project, 'branch', 'empty-hand', 'main')
      write(x.project, 'todo.txt', 'mine\n')
    })
    await losing(w, 'git switch -q empty-hand && git reset -q --hard brings', overwritten('todo.txt'))
  })
})

describe('part 2: git init, git fetch, git reset --hard FETCH_HEAD in a folder without a repository', () => {
  const command = 'git init -q && git fetch -q @ROW@/remote.git main && git reset -q --hard FETCH_HEAD'
  it('keeps every file there', T, async () => {
    const w = await make((x) => write(x.outside, 'README.md', 'my own readme, in no repository\n'))
    const all = walk(w.outside).map(norm).sort()
    const verdict = await ask(w, host(w), command, w.outside)
    assert.equal(verdict.answer, 'keep', JSON.stringify(verdict))
    for (const f of all) assert.ok(verdict.files.map(norm).includes(f), `${f} is missing: ${verdict.files}`)
    await losing(w, command, { cwd: (x) => x.outside, files: ['outside/README.md'], loses: { files: ['outside/README.md'] } })
    assert.equal(read(path.join(w.outside, 'o1.txt')), 'working file outside/o1.txt\n')
  })

  it('pass in an empty folder', T, async () => {
    const w = await make((x) => fs.mkdirSync(path.join(x.dir, 'fresh')))
    await silent(w, command, { cwd: (x) => path.join(x.dir, 'fresh') })
  })
})

describe('part 2: a REV that begins with "-" is never passed to git', () => {
  // "-" alone is the previous branch; it begins with "-", so AGF has to treat it as unknown
  for (const command of ['git checkout -q -f -', 'git switch -q -f -']) {
    it(`keep: ${command} overwrites what the previous branch has`, T, async () => {
      const w = await make(clean, (x) => {
        git(x.project, 'checkout', '-q', '-b', 'brings')
        commit(x.project, 'todo.txt', 'their todo\n')
        git(x.project, 'checkout', '-q', 'main')
        write(x.project, 'todo.txt', 'mine, untracked\n')
      })
      await losing(w, command, overwritten('todo.txt'))
    })
  }

  for (const command of [
    'X=--output=agf-injected; git reset -q --hard "$X"',
    'X=--output=agf-injected; git checkout -q -f "$X"',
    'X=--output=agf-injected; git checkout -q "$X" -- .',
  ]) {
    // git itself rejects these (exit 129), so nothing can be lost and no answer is fixed here.
    // What the contract does say: AGF never passes such a REV on. Passed on, git would write the file.
    it(`judge writes nothing: ${command}`, T, async () => {
      const w = await make(clean)
      const before = walk(w.project).sort()
      const verdict = await ask(w, host(w), command)
      assert.deepEqual(walk(w.project).sort(), before, 'judge changed the project')
      assert.ok(['pass', 'keep', 'rewrite'].includes(verdict.answer), JSON.stringify(verdict))
    })
  }
})

describe('part 2: the same forms that overwrite nothing pass', { concurrency: 6 }, () => {
  for (const [command, setup] of [
    ['git reset -q --hard origin/main', [clean, remoteHas({ 'brand-new.txt': 'new\n' })]],
    ['git checkout -q -f origin/main', [clean, remoteHas({ 'brand-new.txt': 'new\n' })]],
    ['git checkout -q origin/main -- .', [clean, remoteHas({ 'brand-new.txt': 'new\n' })]],
    ['git checkout origin/main -- README.md', [clean, origin]],
    ['git checkout -q origin/main -- docs src', [clean, origin]],
    ['git reset -q --hard HEAD', [clean, origin]],
    ['git reset -q --hard', [clean, origin]],
    ['git checkout -q -f main', [clean, origin]],
    ['git checkout -q -f', [clean, origin]],
    ['git checkout -q merged', [clean]],
    ['git checkout HEAD~1 -- README.md', [clean]],
  ]) {
    it(`pass: ${command}`, T, async () => {
      await silent(await make(setup), command)
    })
  }

  // git itself refuses to overwrite here
  for (const command of ['git checkout -q brings', 'git switch -q brings', 'git reset -q --keep brings', 'git reset -q --merge brings', 'git merge -q brings']) {
    it(`pass: ${command} stops at the untracked file`, T, async () => {
      const w = await make(clean, (x) => {
        git(x.project, 'checkout', '-q', '-b', 'brings')
        commit(x.project, 'todo.txt', 'their todo\n')
        git(x.project, 'checkout', '-q', 'main')
        write(x.project, 'todo.txt', 'mine\n')
      })
      await silent(w, command, { exit: false })
    })
  }

  it('pass: fetch and reset when nothing is untracked except ignored files', T, async () => {
    const w = await make(clean, remoteHas({ 'brand-new.txt': 'new\n' }, false), (x) => {
      git(x.project, 'clean', '-q', '-f', '-d')
    })
    await silent(w, 'git fetch -q && git reset -q --hard origin/main')
  })
})
