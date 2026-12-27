// Wider undo, part 3 "Bringing back".
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { cleanup, git, norm, runBash, walk, write } from './helpers.mjs'
import {
  ask, at, bringBack, clean, commit, host, keep, make, read, refNames, rev, side, stashes, tagOnly, worktree, wt,
} from './helpers3.mjs'

after(cleanup)

const T = { timeout: 60000 }
const MAIN = 'refs/heads/main'
const FEATURE = 'refs/heads/feature'
const onFeature = [clean, (w) => git(w.project, 'checkout', '-q', 'feature')]
/** main is one commit ahead of origin; that commit changes tracked.txt and adds new.txt. */
const oneAhead = [clean, (w) => {
  write(w.project, 'new.txt', 'added by the extra commit\n')
  write(w.project, 'tracked.txt', 'changed by the extra commit\n')
  git(w.project, 'add', 'new.txt', 'tracked.txt')
  git(w.project, 'commit', '-qm', 'extra')
}]
const RESET = 'git reset -q --hard HEAD~1'

async function run(w, command, cwd = w.project) {
  const h = host(w)
  const verdict = await ask(w, h, command, cwd)
  assert.equal(verdict.answer, 'keep', `${command}\n${JSON.stringify(verdict)}`)
  const { id } = await keep(verdict, { command, cwd, at: at() }, h)
  const out = await runBash(w, command, cwd)
  assert.equal(out.code, 0, `${command}\n${out.stderr}`)
  return { h, id, back: () => bringBack(id, h) }
}
const names = (w) => refNames(w.project).map((n) => `${n.name} ${n.object}`)
const state = (w) => [
  ...walk(w.project).sort().map((p) => `${p} ${fs.readFileSync(p).toString('base64')}`),
  ...names(w), ...stashes(w.project), rev(w.project, 'HEAD'),
]
const tracked = (dir) => git(dir, 'status', '--porcelain', '--untracked-files=no').trim()
const besideEntry = (result, ref) => {
  const e = result.beside.find((b) => b.path === ref)
  assert.ok(e, `beside has no ${ref}: ${JSON.stringify(result)}`)
  assert.equal(e.as, `${ref}-agf-kept`, JSON.stringify(result))
  return e
}
async function twice(w, back) {
  const before = state(w)
  const again = await back()
  assert.deepEqual(state(w), before, `the second call changed something: ${JSON.stringify(again)}`)
  assert.deepEqual([again.back, again.failed], [[], []], JSON.stringify(again))
  return again
}

describe('part 3: a name that a command moved back moves forward again', { concurrency: 6 }, () => {
  it('checked out: its files follow', T, async () => {
    const w = await make(oneAhead)
    const old = rev(w.project, 'main')
    const { back } = await run(w, RESET)
    assert.ok(!fs.existsSync(path.join(w.project, 'new.txt')), 'premise')
    const result = await back()
    assert.ok(result.back.includes(MAIN), JSON.stringify(result))
    assert.deepEqual([result.beside, result.failed], [[], []], JSON.stringify(result))
    assert.equal(rev(w.project, 'main'), old)
    assert.equal(git(w.project, 'symbolic-ref', 'HEAD').trim(), MAIN)
    assert.equal(read(path.join(w.project, 'new.txt')), 'added by the extra commit\n')
    assert.equal(read(path.join(w.project, 'tracked.txt')), 'changed by the extra commit\n')
    assert.equal(tracked(w.project), '', 'the files did not follow the branch')
    const again = await twice(w, back)
    assert.ok(again.same.includes(MAIN), JSON.stringify(again))
  })

  it('a file that the moved commits deleted goes again', T, async () => {
    const w = await make(clean, (x) => {
      git(x.project, 'rm', '-q', 'docs/guide.md')
      git(x.project, 'commit', '-qm', 'delete guide')
    })
    const old = rev(w.project, 'main')
    const { back } = await run(w, RESET)
    assert.ok(fs.existsSync(path.join(w.project, 'docs', 'guide.md')), 'premise')
    await back()
    assert.equal(rev(w.project, 'main'), old)
    assert.ok(!fs.existsSync(path.join(w.project, 'docs', 'guide.md')))
    assert.equal(tracked(w.project), '')
  })

  it('with local changes on top, in a file the commits did not touch: back, and the change stays', T, async () => {
    const w = await make(oneAhead)
    const old = rev(w.project, 'main')
    const { back } = await run(w, RESET)
    write(w.project, 'README.md', 'written after the reset\n')
    const result = await back()
    assert.ok(result.back.includes(MAIN), JSON.stringify(result))
    assert.equal(rev(w.project, 'main'), old)
    assert.equal(read(path.join(w.project, 'README.md')), 'written after the reset\n')
    assert.equal(read(path.join(w.project, 'new.txt')), 'added by the extra commit\n')
    assert.equal(tracked(w.project), 'M README.md')
  })

  for (const [what, block, rel] of [
    ['a changed file', (w) => write(w.project, 'tracked.txt', 'written after the reset\n'), 'tracked.txt'],
    ['a staged file', (w) => {
      write(w.project, 'tracked.txt', 'staged after the reset\n')
      git(w.project, 'add', 'tracked.txt')
    }, 'tracked.txt'],
    ['an untracked file', (w) => write(w.project, 'new.txt', 'somebody made this after the reset\n'), 'new.txt'],
    ['a folder of that name', (w) => write(w.project, 'new.txt/inner', 'a folder now\n'), 'new.txt/inner'],
  ]) {
    it(`${what} stands in the way of the checkout: the old commit gets -agf-kept`, T, async () => {
      const w = await make(oneAhead)
      const old = rev(w.project, 'main')
      const { back } = await run(w, RESET)
      const reset = rev(w.project, 'main')
      block(w)
      const mine = read(path.join(w.project, rel))
      const result = await back()
      besideEntry(result, MAIN)
      assert.equal(rev(w.project, 'main'), reset, 'the branch moved although a file stands in the way')
      assert.equal(rev(w.project, `${MAIN}-agf-kept`), old)
      assert.equal(read(path.join(w.project, rel)), mine, 'the file in the way was destroyed')
      await twice(w, back)
    })
  }

  it('an ignored file stands in the way of the checkout: it is not overwritten', T, async () => {
    const w = await make(clean, (x) => {
      write(x.project, 'data/seed.csv', 'the committed seed\n')
      git(x.project, 'add', '-f', 'data/seed.csv')
      git(x.project, 'commit', '-qm', 'seed')
    })
    const old = rev(w.project, 'main')
    const { back } = await run(w, RESET)
    write(w.project, 'data/seed.csv', 'ignored, written after the reset\n')
    const result = await back()
    besideEntry(result, MAIN)
    assert.equal(read(path.join(w.project, 'data', 'seed.csv')), 'ignored, written after the reset\n')
    assert.equal(rev(w.project, `${MAIN}-agf-kept`), old)
  })

  it('checked out in a worktree: the files of the worktree follow', T, async () => {
    const w = await make(clean, worktree(), (x) => commit(wt(x), 'in-wt.txt', 'committed in the worktree\n'))
    const old = rev(w.project, 'wtb')
    const { back } = await run(w, RESET, wt(w))
    assert.ok(!fs.existsSync(path.join(wt(w), 'in-wt.txt')), 'premise')
    const result = await back()
    assert.ok(result.back.includes('refs/heads/wtb'), JSON.stringify(result))
    assert.equal(rev(w.project, 'wtb'), old)
    assert.equal(read(path.join(wt(w), 'in-wt.txt')), 'committed in the worktree\n')
    assert.equal(tracked(wt(w)), '')
    assert.ok(!fs.existsSync(path.join(w.project, 'in-wt.txt')), 'the file went to the main folder')
  })

  it('checked out in a worktree with a file in the way: -agf-kept', T, async () => {
    const w = await make(clean, worktree(), (x) => commit(wt(x), 'in-wt.txt', 'committed in the worktree\n'))
    const old = rev(w.project, 'wtb')
    const { back } = await run(w, RESET, wt(w))
    write(wt(w), 'in-wt.txt', 'in the way\n')
    const result = await back()
    besideEntry(result, 'refs/heads/wtb')
    assert.equal(read(path.join(wt(w), 'in-wt.txt')), 'in the way\n')
    assert.equal(rev(w.project, 'refs/heads/wtb-agf-kept'), old)
  })

  it('not checked out any more: only the name moves', T, async () => {
    const w = await make(onFeature)
    const old = rev(w.project, 'feature')
    const { back } = await run(w, RESET)
    git(w.project, 'checkout', '-q', 'merged')
    const files = walk(w.project).map(norm).sort()
    const result = await back()
    assert.ok(result.back.includes(FEATURE), JSON.stringify(result))
    assert.equal(rev(w.project, 'feature'), old)
    assert.deepEqual(walk(w.project).map(norm).sort(), files)
  })

  for (const [command, setup, ref] of [
    ['git branch -f feature merged', [], FEATURE],
    ['git update-ref refs/heads/feature HEAD~1', [], FEATURE],
    ['git tag -f v1 main', [tagOnly('v1')], 'refs/tags/v1'],
  ]) {
    it(`${command}: back`, T, async () => {
      const w = await make(setup)
      const old = rev(w.project, ref)
      const { back } = await run(w, command)
      const result = await back()
      assert.ok(result.back.includes(ref), JSON.stringify(result))
      assert.equal(rev(w.project, ref), old)
      await twice(w, back)
    })
  }

  it('moved, then deleted by hand: nothing of that name, so it comes back', T, async () => {
    const w = await make()
    const old = rev(w.project, 'feature')
    const { back } = await run(w, 'git branch -f feature merged')
    git(w.project, 'branch', '-q', '-D', 'feature')
    const result = await back()
    assert.ok(result.back.includes(FEATURE), JSON.stringify(result))
    assert.equal(rev(w.project, 'feature'), old)
  })
})

describe('part 3: same', { concurrency: 6 }, () => {
  it('the name contains the old commit again, with more on top', T, async () => {
    const w = await make(onFeature)
    const old = rev(w.project, 'feature')
    const { back } = await run(w, RESET)
    git(w.project, 'reset', '-q', '--hard', old)
    const newer = commit(w.project, 'on-top.txt')
    const result = await back()
    assert.ok(result.same.includes(FEATURE), JSON.stringify(result))
    assert.deepEqual([result.back, result.beside, result.failed], [[], [], []])
    assert.equal(rev(w.project, 'feature'), newer)
  })

  it('a deleted name made again on a commit that contains the old one', T, async () => {
    const w = await make()
    const old = rev(w.project, 'feature')
    const { back } = await run(w, 'git branch -q -D feature')
    git(w.project, 'branch', 'feature', old)
    const result = await back()
    assert.ok(result.same.includes(FEATURE), JSON.stringify(result))
    assert.ok(!refNames(w.project).some((n) => n.name === `${FEATURE}-agf-kept`))
  })
})

describe('part 3: beside', { concurrency: 6 }, () => {
  it('new commits after the reset', T, async () => {
    const w = await make(onFeature)
    const old = rev(w.project, 'feature')
    const { back } = await run(w, RESET)
    const newer = commit(w.project, 'after-the-reset.txt')
    const result = await back()
    besideEntry(result, FEATURE)
    assert.equal(rev(w.project, 'feature'), newer)
    assert.equal(rev(w.project, `${FEATURE}-agf-kept`), old)
    assert.equal(tracked(w.project), '')
    await twice(w, back)
  })

  it('the command moved the branch to a commit outside the old history', T, async () => {
    const w = await make(onFeature, side('other'))
    git(w.project, 'branch', '-f', 'other', git(w.project, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'elsewhere').trim())
    const old = rev(w.project, 'feature')
    const elsewhere = rev(w.project, 'other')
    const { back } = await run(w, 'git reset -q --hard other')
    const result = await back()
    besideEntry(result, FEATURE)
    assert.equal(rev(w.project, 'feature'), elsewhere)
    assert.equal(rev(w.project, `${FEATURE}-agf-kept`), old)
  })

  it('a moved tag now outside the old history', T, async () => {
    const w = await make(tagOnly('v1'))
    const old = rev(w.project, 'v1')
    const { back } = await run(w, 'git tag -f v1 feature')
    const result = await back()
    besideEntry(result, 'refs/tags/v1')
    assert.equal(rev(w.project, 'refs/tags/v1'), rev(w.project, 'feature'))
    assert.equal(rev(w.project, 'refs/tags/v1-agf-kept'), old)
    await twice(w, back)
  })

  for (const [what, place] of [['an older commit', 'merged'], ['another line', 'main']]) {
    it(`deleted and made again at ${what}`, T, async () => {
      const w = await make()
      const old = rev(w.project, 'feature')
      const { back } = await run(w, 'git branch -q -D feature')
      git(w.project, 'branch', 'feature', place)
      const result = await back()
      besideEntry(result, FEATURE)
      assert.equal(rev(w.project, 'feature'), rev(w.project, place), 'the new branch was moved')
      assert.equal(rev(w.project, `${FEATURE}-agf-kept`), old)
      await twice(w, back)
    })
  }

  it('a deleted tag made again elsewhere', T, async () => {
    const w = await make(tagOnly('v1'))
    const old = rev(w.project, 'v1')
    const { back } = await run(w, 'git tag -d v1')
    git(w.project, 'tag', 'v1', 'merged')
    const result = await back()
    besideEntry(result, 'refs/tags/v1')
    assert.equal(rev(w.project, 'refs/tags/v1'), rev(w.project, 'merged'))
    assert.equal(rev(w.project, 'refs/tags/v1-agf-kept'), old)
  })

  it('the name -agf-kept already belongs to somebody else: it is not overwritten (first contract: destroys nothing)', T, async () => {
    const w = await make()
    const old = rev(w.project, 'feature')
    const { back } = await run(w, 'git branch -q -D feature')
    git(w.project, 'branch', 'feature', 'main')
    git(w.project, 'branch', 'feature-agf-kept', 'merged')
    const result = await back()
    assert.equal(rev(w.project, 'feature'), rev(w.project, 'main'))
    assert.equal(rev(w.project, 'feature-agf-kept'), rev(w.project, 'merged'), 'somebody else\'s branch was moved')
    const named = refNames(w.project).some((n) => n.id === old && n.name.startsWith(`${FEATURE}-agf-kept`))
    assert.ok(named || result.failed.includes(FEATURE), `neither named nor failed: ${JSON.stringify(result)}`)
  })
})

describe('part 3: files, and what git staging area holds', { concurrency: 6 }, () => {
  const DIRTY = 'uncommitted work\n'
  const dirtyOnTop = [...oneAhead, (w) => write(w.project, 'tracked.txt', DIRTY)]

  it('names come back before the files, and the copy takes its place on top', T, async () => {
    const w = await make(dirtyOnTop)
    const old = rev(w.project, 'main')
    const { back } = await run(w, RESET)
    const result = await back()
    const file = path.join(w.project, 'tracked.txt')
    assert.equal(rev(w.project, 'main'), old, JSON.stringify(result))
    assert.equal(read(file), DIRTY, JSON.stringify(result))
    assert.ok(result.back.map(norm).includes(norm(file)), JSON.stringify(result))
    assert.deepEqual([result.beside, result.failed], [[], []], JSON.stringify(result))
    assert.ok(!fs.existsSync(`${file}.agf-kept`))
    await twice(w, back)
  })

  it('a staged change comes back as a change that is not staged', T, async () => {
    const w = await make(dirtyOnTop, (x) => git(x.project, 'add', 'tracked.txt'))
    const { back } = await run(w, RESET)
    await back()
    assert.equal(read(path.join(w.project, 'tracked.txt')), DIRTY)
    assert.equal(git(w.project, 'diff', '--cached', '--name-only').trim(), '')
    assert.equal(tracked(w.project), 'M tracked.txt')
  })

  it('git checkout -- FILE: the staged version stands there, so the copy takes its place again', T, async () => {
    const w = await make(clean, (x) => write(x.project, 'tracked.txt', DIRTY))
    const { back } = await run(w, 'git checkout -- tracked.txt')
    const result = await back()
    const file = path.join(w.project, 'tracked.txt')
    assert.equal(read(file), DIRTY)
    assert.ok(result.back.map(norm).includes(norm(file)), JSON.stringify(result))
    assert.deepEqual(result.beside, [])
  })

  for (const [what, later] of [
    ['content that git does not have', (w) => write(w.project, 'tracked.txt', 'newer work\n')],
    ['the committed content while the staging area holds another', (w) => {
      write(w.project, 'tracked.txt', 'a third version, staged\n')
      git(w.project, 'add', 'tracked.txt')
      write(w.project, 'tracked.txt', 'committed tracked.txt\nsecond line\n')
    }],
    ['content that git has staged under another name only', (w) => {
      write(w.project, 'elsewhere.txt', 'staged elsewhere\n')
      git(w.project, 'add', 'elsewhere.txt')
      write(w.project, 'tracked.txt', 'staged elsewhere\n')
    }],
  ]) {
    it(`${what} stands at the path: the copy goes next to it`, T, async () => {
      const w = await make(clean, (x) => write(x.project, 'tracked.txt', DIRTY))
      const { back } = await run(w, 'git checkout -- tracked.txt')
      later(w)
      const file = path.join(w.project, 'tracked.txt')
      const mine = read(file)
      const result = await back()
      assert.equal(read(file), mine, JSON.stringify(result))
      assert.equal(read(`${file}.agf-kept`), DIRTY, JSON.stringify(result))
      assert.equal(result.beside.length, 1, JSON.stringify(result))
    })
  }

  it('an untracked file made again with other content: next to it', T, async () => {
    const w = await make()
    const { back } = await run(w, 'rm todo.txt')
    write(w.project, 'todo.txt', 'newer\n')
    await back()
    assert.equal(read(path.join(w.project, 'todo.txt')), 'newer\n')
    assert.equal(read(path.join(w.project, 'todo.txt.agf-kept')), 'working file project/todo.txt\n')
  })
})
