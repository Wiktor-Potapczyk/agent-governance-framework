// Wider undo contract part 2: "A sparse checkout marks every file that it leaves out, often
// thousands. AGF stays silent there." One world of 7,100 left-out files, used by all tests in turn.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { after, before, describe, test } from 'node:test'
import { cleanup, git } from './helpers.mjs'
import { age, at, scene, text, there } from './story.mjs'
import { clean, listed, ran } from './helpers4.mjs'

after(cleanup)

const NUMBER = 7100
const UTIL = 'committed src/util.js\nsecond line\n'
let w, s

describe('a sparse checkout that leaves out more than 7,000 files', { concurrency: 1, timeout: 180_000 }, () => {
  before(async () => {
    ;({ w, s } = await scene())
    clean(w)
    const run = (input, ...args) => execFileSync('git', args, { cwd: w.project, input, encoding: 'utf8', maxBuffer: 32e6 })
    const blob = run('small\n', 'hash-object', '-w', '--stdin').trim()
    const names = Array.from({ length: NUMBER }, (_, i) => `big/f${10001 + i}.txt`)
    run(names.map((n) => `100644 ${blob}\t${n}\n`).join(''), 'update-index', '--index-info')
    run('', 'commit', '-qm', 'many small files')
    run(`${names.join('\n')}\n`, 'update-index', '--skip-worktree', '--stdin')
    git(w.project, 'sparse-checkout', 'set', '--no-cone', '/*', '!/big/')
    age(w.dir)
    const marked = git(w.project, 'ls-files', '-t').split('\n').filter((l) => l.startsWith('S ')).length
    assert.equal(marked, NUMBER, 'premise: the files are marked')
    assert.ok(!there(w, 'big'), 'premise: they are not on the disk')
    assert.equal(git(w.project, 'status', '--porcelain', '--untracked-files=no'), '', 'premise: a clean tree')
  })

  const COMMANDS = ['git reset -q --hard', 'git checkout -q -- .', 'git checkout -q -f', 'git stash -q', 'git restore .']

  for (const command of COMMANDS) {
    test(`a clean tree: ${command} is silent`, async () => {
      await s.prompt()
      const call = await s.bash(command)
      assert.equal(call.decision, 'allow', `${call.reason}`)
      assert.ok(call.ran, `${call.denied} ${s.why()}`)
      assert.equal((await s.answer()).line, null)
      assert.ok(!(await listed(s)).includes(command))
    })
  }

  /** The command destroys exactly `rel`. The list is shown again before `undo 1`, because a number
   * means the list the person saw last (part 5). */
  async function onlyThis(command, rel, mine) {
    const file = at(w, rel)
    fs.mkdirSync(at(w, rel.split('/')[0]), { recursive: true })
    fs.writeFileSync(file, mine)
    const then = new Date(Date.now() - 3600_000)
    fs.utimesSync(file, then, then)
    await s.prompt()
    await ran(s, command)
    assert.ok(!there(w, rel) || text(w, rel) !== mine, 'premise: nothing was destroyed')
    const { line } = await s.answer()
    assert.ok(line, `${command}: no line. ${s.why()}`)
    assert.ok(line.includes(rel.split('/').at(-1)), line)
    assert.match(line, /(^|[^\w.-])1([^\w.-]|$)/, `more than this file was kept: ${line}`)
    assert.ok((await listed(s)).includes(command))
    await s.agf('undo 1')
    assert.equal(text(w, rel), mine, s.why())
  }

  // `git stash` holds an ordinary change itself; it destroys one that git was told not to look at
  for (const command of COMMANDS.filter((c) => !c.includes('stash'))) {
    test(`one changed file on the disk: ${command} keeps exactly this file`, async () => {
      await onlyThis(command, 'src/util.js', `changed before ${command}\n`)
      git(w.project, 'checkout', '-q', '--', 'src/util.js')
      assert.equal(text(w, 'src/util.js'), UTIL)
    })
  }

  test('git stash with an ordinary change only: the stash holds it, so it is silent', async () => {
    fs.writeFileSync(at(w, 'src/util.js'), 'an ordinary change\n')
    await s.prompt()
    await ran(s, 'git stash -q')
    assert.equal(text(w, 'src/util.js'), UTIL, 'premise: nothing was stashed')
    assert.equal((await s.answer()).line, null, s.why())
    git(w.project, 'stash', 'drop', '-q')
  })

  test('git stash with a changed --assume-unchanged file and an ordinary change: keeps exactly the marked one', async () => {
    git(w.project, 'update-index', '--assume-unchanged', 'src/app.js')
    fs.writeFileSync(at(w, 'src/util.js'), 'an ordinary change\n')
    await onlyThis('git stash -q', 'src/app.js', 'changed, and git was told not to look\n')
    git(w.project, 'update-index', '--no-assume-unchanged', 'src/app.js')
    git(w.project, 'checkout', '-q', '--', 'src/app.js')
    git(w.project, 'stash', 'drop', '-q')
  })

  test('a file of one\'s own at a left-out path, and rm -rf of that folder: exactly this file', async () => {
    await onlyThis('rm -rf big', 'big/f10001.txt', 'my own words at a left-out path\n')
  })
})
