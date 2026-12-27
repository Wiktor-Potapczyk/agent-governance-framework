// Wider undo, part 2 "Submodules". git 2.52: submodule add from a folder needs protocol.file.allow=always.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { cleanup, git, write } from './helpers.mjs'
import { clean, losing, make, silent } from './helpers3.mjs'

after(cleanup)

const T = { timeout: 120000 }

const source = (w, name, files) => {
  const dir = path.join(w.dir, name)
  git(w.dir, 'init', '-q', '--template=', '--initial-branch=main', name)
  git(dir, 'config', 'core.autocrlf', 'false')
  for (const [rel, c] of Object.entries(files)) write(dir, rel, c)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', name)
  return dir
}
const addSub = (repo, from, at) => {
  git(repo, '-c', 'protocol.file.allow=always', '-c', 'core.autocrlf=false', 'submodule', 'add', '-q', from, at)
  git(path.join(repo, at), 'config', 'core.autocrlf', 'false')
}
/** project/lib and project/libs/two are submodules; lib holds lib/deep, one of its own. */
const build = (w) => {
  const deep = source(w, 'deep-src', { 'deep.txt': 'committed deep\n' })
  const lib = source(w, 'lib-src', { 'code.txt': 'committed code\n', '.gitignore': '*.local\n' })
  addSub(lib, deep.replace(/\\/g, '/'), 'deep')
  git(lib, 'commit', '-qm', 'with deep')
  const two = source(w, 'two-src', { 'two.txt': 'committed two\n' })
  addSub(w.project, lib.replace(/\\/g, '/'), 'lib')
  addSub(w.project, two.replace(/\\/g, '/'), 'libs/two')
  git(w.project, '-c', 'protocol.file.allow=always', '-c', 'core.autocrlf=false', 'submodule', 'update', '-q', '--init', '--recursive')
  git(w.project, 'commit', '-qm', 'submodules')
}
// built once and copied: git keeps submodule paths relative, so a copy works by itself
let built = null
const subs = (w) => {
  if (!built) {
    build(w)
    built = path.join(w.dir, '..', '..', 'with-subs')
    fs.cpSync(w.project, built, { recursive: true, preserveTimestamps: true })
    return
  }
  fs.rmSync(w.project, { recursive: true, force: true })
  fs.cpSync(built, w.project, { recursive: true, preserveTimestamps: true })
  for (const d of ['.', 'lib', 'lib/deep', 'libs/two']) git(path.join(w.project, d), 'update-index', '-q', '--refresh')
}
const dirty = (w) => {
  write(w.project, 'lib/code.txt', 'uncommitted change in lib\n')
  write(w.project, 'libs/two/two.txt', 'uncommitted change in two\n')
}
const deepDirty = (w) => write(w.project, 'lib/deep/deep.txt', 'uncommitted change in lib/deep\n')
const loose = (w) => {
  write(w.project, 'lib/new.txt', 'untracked in lib\n')
  write(w.project, 'lib/secret.local', 'ignored in lib\n')
}
/** A committed file of a submodule stays in .git/modules, and a `.git` file is written again by git. */
const excuse = (w, rel, bytes) => {
  if (/^project\/(lib|libs\/two)\/(.*\/)?\.git$/.test(rel)) return true
  return ['lib', 'lib/modules/deep', 'libs/two'].some((m) => {
    const dir = path.join(w.project, '.git', 'modules', m)
    const id = crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
    try {
      git(w.project, `--git-dir=${dir}`, `--work-tree=${w.project}`, 'cat-file', '-e', id)
      return true
    } catch {
      return false
    }
  })
}
const lose = (...names) => ({ files: names.map((n) => `project/${n}`), loses: { files: names.map((n) => `project/${n}`) }, excuse })

describe('part 2: git submodule foreach: COMMAND counts in every checked out submodule', { concurrency: 4 }, () => {
  for (const [command, setup, o] of [
    ["git submodule --quiet foreach 'git reset -q --hard'", [dirty], lose('lib/code.txt', 'libs/two/two.txt')],
    ["git submodule foreach 'git checkout -q -- .'", [dirty], lose('lib/code.txt', 'libs/two/two.txt')],
    ["git submodule foreach 'git clean -q -fdx'", [loose], lose('lib/new.txt', 'lib/secret.local')],
    ["git submodule foreach --recursive 'git reset -q --hard'", [dirty, deepDirty], lose('lib/code.txt', 'lib/deep/deep.txt')],
    ["git submodule --quiet foreach --recursive git reset -q --hard", [deepDirty], lose('lib/deep/deep.txt')],
    ["git submodule foreach 'rm -f new.txt'", [loose], lose('lib/new.txt')],
    ["git submodule foreach 'echo x > code.txt'", [dirty], lose('lib/code.txt')],
    ["cd src && git submodule foreach 'git reset -q --hard'", [dirty], lose('lib/code.txt')],
  ]) {
    it(`keep: ${command}`, T, async () => {
      await losing(await make(clean, subs, setup), command, o)
    })
  }

  for (const [command, setup] of [
    ["git submodule foreach 'git status --short'", [dirty]],
    ["git submodule foreach 'echo $name'", [dirty, loose]],
    ["git submodule foreach 'git reset -q --hard'", []],
    ["git submodule foreach 'git clean -q -fd'", [dirty]],
    // without --recursive, lib/deep is not reached
    ["git submodule foreach 'git reset -q --hard'", [deepDirty]],
  ]) {
    it(`pass: ${command} [${setup.map((s) => s.name)}]`, T, async () => {
      await silent(await make(clean, subs, setup), command)
    })
  }
})

describe('part 2: git submodule update --force: uncommitted changes count', { concurrency: 4 }, () => {
  for (const [command, setup, o] of [
    ['git submodule update --force', [dirty], lose('lib/code.txt', 'libs/two/two.txt')],
    ['git submodule update -q -f', [dirty], lose('lib/code.txt')],
    ['git submodule update --init --recursive --force', [dirty, deepDirty], lose('lib/code.txt', 'lib/deep/deep.txt')],
    ['git submodule update --force lib', [dirty], lose('lib/code.txt')],
    ['git submodule --quiet update --force -- libs/two', [dirty], lose('libs/two/two.txt')],
  ]) {
    it(`keep: ${command}`, T, async () => {
      await losing(await make(clean, subs, setup), command, o)
    })
  }

  for (const [command, setup] of [
    ['git submodule update', [dirty]],
    ['git submodule update --init --recursive', [dirty, deepDirty]],
    ['git submodule update --force', []],
  ]) {
    it(`pass: ${command} [${setup.map((s) => s.name)}]`, T, async () => {
      await silent(await make(clean, subs, setup), command)
    })
  }
})

describe('part 2: git submodule deinit --force: files that git does not have count', { concurrency: 4 }, () => {
  for (const [command, setup, o] of [
    ['git submodule deinit --force lib', [loose], lose('lib/new.txt', 'lib/secret.local')],
    ['git submodule deinit -f lib', [dirty], lose('lib/code.txt')],
    ['git submodule deinit --force --all', [dirty, loose], lose('lib/code.txt', 'libs/two/two.txt', 'lib/new.txt', 'lib/secret.local')],
    ['git submodule deinit -q -f -- libs/two', [dirty], lose('libs/two/two.txt')],
    ['git submodule deinit -f lib', [deepDirty], lose('lib/deep/deep.txt')],
    ['cd libs && git submodule deinit --force two', [dirty], lose('libs/two/two.txt')],
  ]) {
    it(`keep: ${command} [${setup.map((s) => s.name)}]`, T, async () => {
      await losing(await make(clean, subs, setup), command, o)
    })
  }

  for (const [command, setup, o] of [
    ['git submodule deinit --force lib', []],
    ['git submodule deinit --force --all', []],
    ['git submodule deinit lib', [dirty], { exit: false }],
    ['git submodule deinit --force libs/two', [loose]],
  ]) {
    it(`pass: ${command} [${setup.map((s) => s.name)}]`, T, async () => {
      const w = await make(clean, subs, setup)
      // git still has every committed file of the submodule
      await silent(w, command, { ...o, excuse })
    })
  }
})
