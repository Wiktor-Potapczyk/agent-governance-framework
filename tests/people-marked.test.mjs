// Wider undo contract part 2, "Files that git was told not to look at": the silent side.
// "When git's staging area holds exactly that content, nothing is lost and the answer is pass."
// "A marked file that is not on the disk is no loss."
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { after, describe, test } from 'node:test'
import { SED_I, cleanup, git } from './helpers.mjs'
import { age, at, scene, text, there } from './story.mjs'
import { answer, clean, listed, ran } from './helpers4.mjs'

after(cleanup)

const FLAGS = ['--assume-unchanged', '--skip-worktree']

/** Runs the command: no question, no refusal by AGF, no set of copies and no line. */
async function silent(w, s, command) {
  // an ordinary change elsewhere, so that `git stash` really stashes; the stash holds it, so no loss
  const stashing = command.startsWith('git stash')
  const stashes = () => git(w.project, 'stash', 'list').split('\n').length
  const before = stashing ? stashes() : 0
  if (stashing) fs.writeFileSync(at(w, 'src/util.js'), 'an ordinary change\n')
  await s.prompt()
  const call = await s.bash(command)
  // git itself may refuse the command (skip-worktree); AGF must not
  assert.equal(call.decision, 'allow', `${command}: ${call.reason}`)
  assert.equal(call.denied, null, `${command}: ${call.denied}`)
  assert.ok(call.ran, s.why())
  if (stashing) assert.equal(stashes(), before + 1, 'premise: nothing was stashed')
  assert.equal((await s.answer()).line, null, `${command}: a line under the answer`)
  const list = await listed(s)
  assert.ok(!list.includes(command), `a copy was made: ${list}`)
}

const COMMANDS = [
  'git stash -q',
  'git reset -q --hard',
  'git checkout -q -- tracked.txt',
  'git checkout -q -- .',
  'git checkout -q -f',
  'git restore tracked.txt',
  'git restore .',
  'git rm -q -f tracked.txt',
  'git mv -f README.md tracked.txt',
  'rm tracked.txt',
  'echo short > tracked.txt',
  'cp todo.txt tracked.txt',
  'mv todo.txt tracked.txt',
  `${SED_I} s/committed/x/ tracked.txt`,
  'truncate -s 0 tracked.txt',
]

describe('a marked file whose content equals the staging area is no loss', { concurrency: 6 }, () => {
  for (const flag of FLAGS) {
    for (const command of COMMANDS) {
      test(`${flag}, ${command}`, async () => {
        const { w, s } = await scene()
        clean(w) // nothing else in the tree has a change that the command could destroy
        git(w.project, 'update-index', flag, 'tracked.txt')
        await silent(w, s, command)
      })
    }
  }

  test('a staged change, then marked: the staging area holds it, so rm loses nothing', async () => {
    const { w, s } = await scene()
    fs.writeFileSync(at(w, 'tracked.txt'), 'staged content\n')
    git(w.project, 'add', 'tracked.txt')
    git(w.project, 'update-index', '--assume-unchanged', 'tracked.txt')
    await silent(w, s, 'rm tracked.txt')
  })
})

describe('other line endings under core.autocrlf=true that git calls equal', { concurrency: 6 }, () => {

async function crlf() {
  const { w, s } = await scene()
  clean(w)
  git(w.project, 'config', 'core.autocrlf', 'true')
  fs.writeFileSync(at(w, 'tracked.txt'), 'committed tracked.txt\r\nsecond line\r\n')
  git(w.project, 'add', 'tracked.txt')
  age(w.dir)
  assert.equal(git(w.project, 'status', '--porcelain', '--untracked-files=no'), '', 'premise: git calls it equal')
  assert.equal(git(w.project, 'show', ':tracked.txt'), 'committed tracked.txt\nsecond line\n', 'premise: stored with LF')
  return { w, s }
}

for (const flag of FLAGS) {
  for (const command of ['rm tracked.txt', 'echo short > tracked.txt', 'git reset -q --hard', 'git checkout -q -- .', 'git restore .', 'git stash -q']) {
    test(`${flag}, CRLF on disk, ${command}: silent`, async () => {
      const { w, s } = await crlf()
      git(w.project, 'update-index', flag, 'tracked.txt')
      await silent(w, s, command)
    })
  }
}

test('CRLF on disk and other words too: that is a loss, and the bytes come back exactly', async () => {
  const { w, s } = await crlf()
  git(w.project, 'update-index', '--assume-unchanged', 'tracked.txt')
  const mine = 'my own words\r\nsecond line\r\n'
  fs.writeFileSync(at(w, 'tracked.txt'), mine)
  age(w.dir)
  const { line } = await answer(s, 'rm tracked.txt')
  assert.ok(line, s.why())
  await s.agf('undo')
  assert.equal(text(w, 'tracked.txt'), mine)
})

})

describe('a marked file that is not on the disk is no loss', { concurrency: 6 }, () => {
  for (const flag of FLAGS) {
    for (const command of ['git reset -q --hard', 'git checkout -q -- .', 'git checkout -q -f', 'git stash -q', 'git restore .',
      'rm -f changed.txt', 'echo new > changed.txt', 'cp todo.txt changed.txt', 'git rm -q -f changed.txt']) {
      test(`${flag}, the file is gone, ${command}`, async () => {
        const { w, s } = await scene()
        clean(w)
        fs.rmSync(at(w, 'changed.txt'))
        git(w.project, 'update-index', flag, 'changed.txt')
        await silent(w, s, command)
      })
    }
  }
})

describe('equal and different marked files in one command: only the different ones are kept', { concurrency: 6 }, () => {
  for (const flag of FLAGS) {
    test(`${flag}: rm of an equal and a different one`, async () => {
      const { w, s } = await scene()
      git(w.project, 'update-index', flag, 'changed.txt', 'tracked.txt')
      const { line } = await answer(s, 'rm changed.txt tracked.txt')
      assert.ok(line, s.why())
      assert.match(line, /changed\.txt/)
      assert.doesNotMatch(line, /tracked\.txt/)
      assert.match(line, /(^|[^\w.-])1([^\w.-]|$)/, line)
      await s.agf('undo 1')
      assert.equal(text(w, 'changed.txt'), 'uncommitted change of changed.txt\n', s.why())
      assert.ok(!there(w, 'tracked.txt'), 'the equal file was kept too')
    })
  }

  for (const command of ['git reset -q --hard', 'git stash -q', 'git checkout -q -- .']) {
    test(`--assume-unchanged on three files, one differs: ${command}`, async () => {
      const { w, s } = await scene()
      git(w.project, 'checkout', '-q', '--', 'src/changed.js')
      // git stash does nothing without an ordinary change; the stash then holds that one
      if (command.startsWith('git stash')) fs.writeFileSync(at(w, 'src/util.js'), 'an ordinary change\n')
      git(w.project, 'update-index', '--assume-unchanged', 'changed.txt', 'tracked.txt', 'README.md')
      await s.prompt()
      await ran(s, command)
      assert.equal(text(w, 'changed.txt'), 'committed changed.txt\nsecond line\n', 'premise')
      const { line } = await s.answer()
      assert.ok(line, s.why())
      assert.match(line, /changed\.txt/)
      assert.doesNotMatch(line, /tracked\.txt|README/)
      assert.match(line, /(^|[^\w.-])1([^\w.-]|$)/, line)
    })
  }
})
