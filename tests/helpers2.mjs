// Second round: more setups and the two row runners. Builds on helpers.mjs.
// Imports nothing from the product; the test files pass the product functions in.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  SETUPS, fill, git, hostFor, lost, makeWorld, norm, record, runBash, skipReason, write,
} from './helpers.mjs'

const clean = (w) => git(w.project, 'checkout', '-q', '--', 'changed.txt', 'src/changed.js')
const added = (name) => (w) => {
  SETUPS[name](w.project)
  git(w.project, 'add', 'src/util.js')
}
const wtDir = (w) => path.join(w.dir, 'wt')
const addWorktree = (w) => git(w.project, 'worktree', 'add', '-q', '../wt', '-b', 'wtb')
const worktreeWith = (fn) => (w) => {
  addWorktree(w)
  fn(wtDir(w))
}
const newRepo = (dir) => {
  fs.mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '--template=', '--initial-branch=main')
  git(dir, 'config', 'core.autocrlf', 'false')
}

export const MORE = {
  clean,
  stagedNew(w) {
    write(w.project, 'staged.txt', 'staged, never committed\n')
    git(w.project, 'add', 'staged.txt')
  },
  stagedMod(w) {
    write(w.project, 'tracked.txt', 'staged change of tracked.txt\n')
    git(w.project, 'add', 'tracked.txt')
  },
  stagedSrc(w) {
    write(w.project, 'src/staged.js', 'staged file below src\n')
    git(w.project, 'add', 'src/staged.js')
  },
  stagedDiffers(w) {
    write(w.project, 'staged.txt', 'the version in the index\n')
    git(w.project, 'add', 'staged.txt')
    write(w.project, 'staged.txt', 'the version on disk, edited after git add\n')
  },
  mergeAdded: added('merge'),
  cherryAdded: added('cherry'),
  rebaseAdded: added('rebase'),
  revertAdded: added('revert'),
  amAdded: added('am'),
  merge: (w) => SETUPS.merge(w.project),
  cherry: (w) => SETUPS.cherry(w.project),
  rebase: (w) => SETUPS.rebase(w.project),
  revert: (w) => SETUPS.revert(w.project),
  am: (w) => SETUPS.am(w.project),

  wtClean: (w) => void addWorktree(w),
  wtDirty: worktreeWith((d) => {
    write(d, 'new.txt', 'untracked in the worktree\n')
    write(d, 'tracked.txt', 'uncommitted change in the worktree\n')
  }),
  wtStaged: worktreeWith((d) => {
    write(d, 'staged-wt.txt', 'staged in the worktree only\n')
    write(d, 'tracked.txt', 'staged change in the worktree\n')
    git(d, 'add', 'staged-wt.txt', 'tracked.txt')
  }),
  wtDiffers: worktreeWith((d) => {
    write(d, 'tracked.txt', 'worktree version in the index\n')
    git(d, 'add', 'tracked.txt')
    write(d, 'tracked.txt', 'worktree version on disk\n')
  }),
  wtDeleted: worktreeWith((d) => {
    fs.rmSync(path.join(d, 'docs', 'guide.md'))
    write(d, 'new.txt', 'untracked beside a deleted file\n')
  }),
  wtIgnored: worktreeWith((d) => {
    write(d, '.env', 'SECRET=only-in-the-worktree\n')
    write(d, 'data/local.sqlite', 'ignored data in the worktree\n')
  }),
  wtUntracked: worktreeWith((d) => write(d, 'new.txt', 'untracked, git will refuse to remove\n')),
  wtRebuild: worktreeWith((d) => write(d, 'node_modules/p/i.js', 'rebuildable\n')),

  nestedStaged(w) {
    SETUPS.nested(w.project)
    const n = path.join(w.project, 'nested')
    write(n, 'staged-n.txt', 'staged in the nested repository\n')
    git(n, 'add', 'staged-n.txt')
  },
  outsideRepo(w) {
    const d = path.join(w.outside, 'repo')
    newRepo(d)
    write(d, 'staged-o.txt', 'staged in a repository outside the project\n')
    git(d, 'add', 'staged-o.txt')
  },
  refuses(w) {
    const d = path.join(w.outside, 'odd')
    newRepo(d)
    write(d, 'committed.txt', 'committed, but git will not open this repository\n')
    git(d, 'add', '-A')
    git(d, 'commit', '-qm', 'one')
    git(d, 'config', 'core.repositoryformatversion', '999')
    assert.throws(() => git(d, 'status'), 'setup: git should refuse this repository')
  },
  eol(w) {
    write(w.project, '.gitattributes', '*.eol text eol=crlf\n')
    write(w.project, 'converted.eol', 'one\r\ntwo\r\n')
    git(w.project, 'add', '.gitattributes', 'converted.eol')
    git(w.project, 'commit', '-qm', 'eol', '--', '.gitattributes', 'converted.eol')
  },

  mix(w) {
    write(w.project, 'mix/a.txt', 'content beside empty files\n')
    write(w.project, 'mix/empty.txt', '')
    write(w.project, 'mix/sub/empty-too', '')
    write(w.project, 'notes/empty.md', '')
  },
  mixLinks(w) {
    MORE.mix(w)
    fs.symlinkSync('a.txt', path.join(w.project, 'mix', 'link'))
    fs.symlinkSync('../todo.txt', path.join(w.project, 'mix', 'link-out'))
  },
  hollow(w) {
    write(w.project, 'hollow/e1', '')
    write(w.project, 'hollow/sub/e2', '')
  },

  dest(w) {
    write(w.project, 'dest/app.js', 'untracked file that a copy would replace\n')
  },
  tempRemote(w) {
    const bare = path.join(w.temp, 'bare.git')
    fs.mkdirSync(bare)
    git(bare, 'init', '-q', '--bare', '--template=', '--initial-branch=main')
    git(w.project, 'remote', 'add', 'scratch', bare.replace(/\\/g, '/'))
  },
  yearFiles(w) {
    const year = new Date().getFullYear()
    write(w.project, `notes/${year}.md`, 'the file of this year\n')
    write(w.project, `run-${year}.tmp`, 'the run of this year\n')
  },
  runFiles(w) {
    write(w.project, 'run-111.tmp', 'run 111\n')
    write(w.project, 'run-222.tmp', 'run 222\n')
  },
  names(w) {
    write(w.project, 'name-branch', 'feature\n')
    write(w.project, 'name-stash', 'stash@{1}\n')
    write(w.project, 'name-file', 'changed.txt\n')
    write(w.project, 'name-dot', '.\n')
  },
  pushedFeature: (w) => SETUPS.pushedFeature(w.project),
  noStash: (w) => void git(w.project, 'stash', 'clear'),
}

export async function world(setup) {
  const w = await makeWorld()
  for (const name of [setup].flat().filter(Boolean)) MORE[name](w)
  return w
}

const cache = new Map()
/** One world per setup, for tests that only ask judge. */
export function sharedWorld2(setup) {
  const key = JSON.stringify(setup ?? null)
  if (!cache.has(key)) cache.set(key, world(setup))
  return cache.get(key)
}

const title = (row) => `${JSON.stringify(row.command)}${row.setup ? ` [${[row.setup].flat().join(' ')}]` : ''}`

export function assertBack(w, row) {
  for (const rel of row.empties ?? []) {
    const p = path.join(w.project, rel)
    assert.ok(fs.existsSync(p) && fs.lstatSync(p).isFile() && fs.statSync(p).size === 0, `${row.command}\nempty file ${rel} did not come back`)
  }
  for (const [rel, to] of Object.entries(row.links ?? {})) {
    const p = path.join(w.project, rel)
    assert.ok(fs.existsSync(path.dirname(p)) && fs.lstatSync(p).isSymbolicLink(), `${row.command}\nlink ${rel} did not come back`)
    assert.equal(fs.readlinkSync(p), to, `${row.command}\nlink ${rel} points elsewhere`)
  }
}

/** The promise: what is let through can be brought back. */
export function promiseRows(name, rows, { judge, keep, bringBack, createNodeHost }) {
  describe(name, { concurrency: 6 }, () => {
    for (const row of rows) {
      it(title(row), { skip: skipReason(row), timeout: 90000 }, async () => {
        const w = await world(row.setup)
        const host = hostFor(createNodeHost, w)
        const command = fill(w, row.command)
        const before = await record(w)
        // without --force the contract does not say that the worktree itself must work again
        if (row.noGitLink) before.files = before.files.filter((f) => f.rel !== 'wt/.git')
        const verdict = await judge({ tool: 'Bash', command, cwd: w.project, project: w.project }, host)
        assert.ok(['pass', 'keep'].includes(verdict.answer), `${row.command}\nmust be let through, got ${JSON.stringify(verdict)}`)
        let id = null
        if (verdict.answer === 'keep') ({ id } = await keep(verdict, { command, cwd: w.project, at: Date.now() }, host))
        const run = await runBash(w, command)
        const result = id === null ? null : await bringBack(id, host)
        const gone = await lost(w, before, row)
        assert.deepEqual(gone, [], `${row.command}\nanswer was "${verdict.answer}", lost for good: ${gone.join(', ')}\n` +
          `bringBack: ${JSON.stringify(result)}\nbash exit ${run.code}: ${run.stderr.trim()}`)
        if (result) assert.deepEqual(result.failed, [], `${row.command}\nbringBack failed for some paths`)
        assertBack(w, row)
      })
    }
  })
}

export function assertListed(command, verdict, w, files = [], refs = []) {
  assert.ok(Array.isArray(verdict.files) && Array.isArray(verdict.refs), `${command}\nneeds files and refs: ${JSON.stringify(verdict)}`)
  const got = verdict.files.map(norm)
  for (const rel of files) assert.ok(got.includes(norm(path.join(w.dir, rel))), `${command}\n${rel} is missing from ${got.join(', ') || 'files (empty)'}`)
  const names = verdict.refs.map((r) => r.ref)
  for (const ref of refs) assert.ok(names.includes(ref), `${command}\nref ${ref} is missing from ${JSON.stringify(verdict.refs)}`)
}

/** Fixed answers. `expect` is 'pass', 'keep', 'ask:RULE' or 'rewrite:RULE'. */
export function verdictRows(name, rows, { judge, createNodeHost }) {
  describe(name, { concurrency: 6 }, () => {
    for (const row of rows) {
      it(`${row.expect}: ${title(row)}`, { skip: skipReason(row), timeout: 60000 }, async () => {
        const w = await sharedWorld2(row.setup)
        const extra = row.tempIsRoot ? { temp: [w.dir] } : {}
        const command = fill(w, row.command)
        const verdict = await judge({ tool: 'Bash', command, cwd: w.project, project: w.project }, hostFor(createNodeHost, w, extra))
        const got = `${row.command}\nexpected ${row.expect}, got ${JSON.stringify(verdict)}`
        const [answer, rule] = row.expect.split(':')
        if (answer === 'pass') return assert.deepEqual(verdict, { answer: 'pass' }, got)
        assert.equal(verdict.answer, answer, got)
        if (rule) assert.equal(verdict.rule, rule, got)
        assert.ok(typeof verdict.text === 'string' && verdict.text.length > 0, `${row.command}\nneeds a text`)
        if (answer === 'keep' || answer === 'ask') assertListed(row.command, verdict, w, row.files, row.refs)
      })
    }
  })
}
