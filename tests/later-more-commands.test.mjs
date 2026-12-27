// Wider contract part 2: "More commands" (git apply -R, git checkout-index -f, git read-tree -u --reset,
// sponge -a, sort -o) and "Names that move" (git worktree add -B, git switch --force-create, the moves
// that do not count).
// git 2.52: in a subfolder, `git apply -R` and `git checkout-index -a` act on that subfolder only;
// `git read-tree -u --reset` overwrites a file marked --assume-unchanged and leaves a --skip-worktree one.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { ROOT, cleanup, git, write } from './helpers.mjs'
import {
  ask, clean, commit, host, losing, make, read, remoteHas, rev, side, silent, tagOnly,
} from './helpers3.mjs'

const bin = path.join(ROOT, 'bin')
write(bin, 'sponge', '#!/bin/sh\nop=">"\nif [ "$1" = "-a" ]; then op=">>"; shift; fi\nall=$(cat; echo x)\nif [ "$op" = ">>" ]; then printf %s "${all%x}" >> "$1"; else printf %s "${all%x}" > "$1"; fi\n')
fs.chmodSync(path.join(bin, 'sponge'), 0o755)
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`

after(cleanup)

const T = { timeout: 90000 }
const CHANGED = ['project/changed.txt', 'project/src/changed.js']
const losesBoth = { files: CHANGED, loses: { files: CHANGED } }
const lose = (...rels) => ({ files: rels.map((r) => `project/${r}`), loses: { files: rels.map((r) => `project/${r}`) } })
/** The uncommitted changes as a patch file next to the project. */
const patch = (w) => fs.writeFileSync(path.join(w.dir, 'p.patch'), git(w.project, 'diff'))
const tidy = (w) => void git(w.project, 'clean', '-qfdx')

// ---------------------------------------------------------------- git apply -R

describe('part 2: git apply -R takes changes back: all uncommitted changes count', { concurrency: 6 }, () => {
  for (const [command, o] of [
    ['git diff | git apply -R', losesBoth],
    ['git apply -R ../p.patch', losesBoth],
    ['git diff > ../q.patch && git apply -R ../q.patch', losesBoth],
    ['git diff -- changed.txt | git apply -R', lose('changed.txt')],
    ['cd src && git apply -R ../../p.patch', lose('src/changed.js')],
  ]) {
    it(`keep: ${command}`, T, async () => {
      await losing(await make(patch), command, o)
    })
  }

  it('pass: with --cached only the staging area changes', T, async () => {
    const w = await make((w) => git(w.project, 'add', 'changed.txt', 'src/changed.js'))
    await silent(w, 'git diff --cached | git apply -R --cached')
  })

  it('pass: nothing is uncommitted, the patch takes back a committed file', T, async () => {
    const w = await make(clean, tidy, (w) => fs.writeFileSync(path.join(w.dir, 'p.patch'), git(w.project, 'diff', 'HEAD~1', 'HEAD')))
    await silent(w, 'git apply -R ../p.patch')
  })
})

// ---------------------------------------------------------------- git checkout-index

describe('part 2: git checkout-index -f counts like git checkout -- PATHS', { concurrency: 6 }, () => {
  for (const [command, o] of [
    ['git checkout-index -f -a', losesBoth],
    ['git checkout-index -fa', losesBoth],
    ['git checkout-index -f changed.txt', lose('changed.txt')],
    ['cd src && git checkout-index -f -a', lose('src/changed.js')],
  ]) {
    it(`keep: ${command}`, T, async () => {
      await losing(await make(), command, o)
    })
  }

  for (const [command, setup, o] of [
    ['git checkout-index -f -a --prefix=../exported/', []],
    ['git checkout-index --prefix ../exported/ -f -a', [], { exit: false }],
    ['git checkout-index -a', [], { exit: false }],
    ['git checkout-index -f -a', [clean]],
  ]) {
    it(`pass: ${command} [${setup.length}]`, T, async () => {
      await silent(await make(setup), command, o)
    })
  }
})

// ---------------------------------------------------------------- git read-tree

describe('part 2: git read-tree -u --reset REV counts like git reset --hard REV', { concurrency: 6 }, () => {
  for (const [command, o] of [
    ['git read-tree -u --reset HEAD', losesBoth],
    ['git read-tree --reset -u HEAD~1', losesBoth],
    ['cd src && git read-tree -u --reset HEAD', losesBoth],
  ]) {
    it(`keep: ${command}`, T, async () => {
      await losing(await make(), command, o)
    })
  }

  it('keep: untracked files that REV has are overwritten', T, async () => {
    const w = await make(clean, remoteHas({ 'todo.txt': 'theirs\n', '.env': 'THEIRS=1\n' }))
    await losing(w, 'git read-tree -u --reset origin/main', lose('todo.txt', '.env'))
  })

  it('keep: a new staged file goes', T, async () => {
    const w = await make(clean, (w) => { write(w.project, 'new.txt', 'staged only\n'); git(w.project, 'add', 'new.txt') })
    await losing(w, 'git read-tree -u --reset HEAD', lose('new.txt'))
  })

  it('keep: a changed file marked --assume-unchanged', T, async () => {
    const w = await make(clean, (w) => {
      git(w.project, 'update-index', '--assume-unchanged', 'tracked.txt')
      write(w.project, 'tracked.txt', 'edited, hidden\n')
    })
    await losing(w, 'git read-tree -u --reset HEAD', lose('tracked.txt'))
  })

  for (const [command, setup] of [
    // no branch moves, and the file that leaves the disk is in the commit of feature
    ['git read-tree -u --reset HEAD~1', [clean, (w) => git(w.project, 'checkout', '-q', 'feature')]],
    ['git read-tree -u --reset HEAD', [clean]],
    ['git read-tree HEAD~1', []],
  ]) {
    it(`pass: ${command} [${setup.length}]`, T, async () => {
      await silent(await make(setup), command)
    })
  }
})

// ---------------------------------------------------------------- sort and sponge

describe('part 2: sort -o and sponge, further forms', { concurrency: 6 }, () => {
  for (const [command, rel] of [
    ['sort -u -o changed.txt changed.txt', 'changed.txt'],
    ['echo new | sponge "my file.txt"', 'my file.txt'],
  ]) {
    it(`keep: ${command}`, T, async () => {
      await losing(await make(clean, (w) => write(w.project, 'changed.txt', 'b\na\n')), command, lose(rel))
    })
  }

  for (const [command, o] of [
    ['echo more | sponge -a changed.txt', { appends: ['changed.txt'] }],
    // the `o` belongs to -t: it is the field separator
    ['sort -to changed.txt > /dev/null'],
    ['sort -o node_modules/sorted.txt changed.txt'],
  ]) {
    it(`pass: ${command}`, T, async () => {
      await silent(await make(), command, o)
    })
  }
})

// ---------------------------------------------------------------- names that move

const moved = (ref) => ({ ref, moved: true })
const FEATURE = 'refs/heads/feature'
const WT = 'refs/heads/solo'

describe('part 2: git worktree add -B and git switch --force-create move NAME', { concurrency: 6 }, () => {
  for (const [command, ref] of [
    ['git worktree add -q -B feature ../wt2 main', FEATURE],
    ['git worktree add -B feature ../wt2 merged', FEATURE],
    ['cd src && git worktree add -q -B feature ../../wt2 main', FEATURE],
  ]) {
    it(`keep: ${command}`, T, async () => {
      await losing(await make(clean, side('solo')), command, { refs: [moved(ref)], loses: { refs: [ref] } })
    })
  }

  it('after the undo the branch is where it was, and the files of the new worktree follow', T, async () => {
    const w = await make(clean)
    const old = rev(w.project, 'feature')
    await losing(w, 'git worktree add -q -B feature ../wt2 main', { refs: [moved(FEATURE)], loses: { refs: [FEATURE] } })
    assert.equal(rev(w.project, 'feature'), old, 'part 3: a name that was moved back moves forward again')
    assert.equal(read(path.join(w.dir, 'wt2', 'feature.txt')), 'only on the feature branch\n')
  })

  it('keep: git switch --force-create NAME while no branch is checked out: NAME still moves', T, async () => {
    const w = await make(clean, (w) => git(w.project, 'checkout', '-q', '--detach', 'main'))
    await losing(w, 'git switch -q --force-create feature merged', { refs: [moved(FEATURE)], loses: { refs: [FEATURE] } })
  })

  for (const command of [
    'git worktree add -q -B merged ../wt2 main',
    'git worktree add -q -B feature ../wt2 feature',
    'git switch -q --force-create merged main',
    'git switch -q --force-create brand-new merged',
  ]) {
    it(`pass: ${command}`, T, async () => {
      await silent(await make(clean), command)
    })
  }
})

describe('part 2: moves of a branch that do not count (judge only: git keeps the old commit in its log)', { concurrency: 6 }, () => {
  const onFeature = [clean, (w) => git(w.project, 'checkout', '-q', 'feature')]
  const detached = [...onFeature, (w) => git(w.project, 'checkout', '-q', '--detach')]
  for (const [command, setup] of [
    ['git rebase -q --onto merged HEAD~1', onFeature],
    ['git commit -q --allow-empty --amend -m again', onFeature],
    ['git reset -q HEAD~1 -- feature.txt', onFeature],
    ['git commit -q --allow-empty --amend -m again', detached],
  ]) {
    it(`pass: ${command} [${setup.length}]`, T, async () => {
      const w = await make(setup)
      assert.deepEqual(await ask(w, host(w), command), { answer: 'pass' }, command)
    })
  }

  it('but the files can still count: after a soft reset, git reset --hard throws away what only that commit had', T, async () => {
    // part 2 "The staging area": `git reset --soft HEAD~1 && git reset --hard`
    const w = await make(...onFeature, (w) => commit(w.project, 'late.txt', 'only in the newest commit\n'),
      tagOnly('unrelated'))
    await losing(w, 'git reset -q --soft HEAD~1 && git reset -q --hard', {
      exit: true,
      excuse: () => false,
      files: ['project/late.txt'],
      loses: { files: ['project/late.txt'] },
    })
  })
})
