// Part 6 (ask), part 7 (unknown targets), strictness, limits, other tools.
// No command in this file is ever executed.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { judge } from '../src/judge.js'
import { createNodeHost } from '../src/host-node.js'
import { SED_I, WIN, cleanup, fill, git, hostFor, makeWorld, norm, sharedWorld, walk, write } from './helpers.mjs'

after(cleanup)

async function ask(command, { setup, cwd, host: extra, tool = 'Bash', world } = {}) {
  const w = world ?? (await sharedWorld(setup))
  const host = hostFor(createNodeHost, w, typeof extra === 'function' ? extra(w) : extra)
  const at = cwd ? path.join(w.project, cwd) : w.project
  const verdict = await judge({ tool, command: fill(w, command), cwd: at, project: w.project }, host)
  return { w, verdict }
}

function assertStop(command, verdict, answer, rule) {
  const got = `${command}\nexpected ${answer}/${rule}, got ${JSON.stringify(verdict)}`
  assert.equal(verdict.answer, answer, got)
  assert.equal(verdict.rule, rule, got)
  assert.ok(typeof verdict.text === 'string' && verdict.text.length > 0, `${command}\nneeds a text`)
}

function assertKeeps(command, verdict, w, rels) {
  assert.equal(verdict.answer, 'keep', `${command}\nexpected keep, got ${JSON.stringify(verdict)}`)
  assert.ok(Array.isArray(verdict.files) && Array.isArray(verdict.refs), `${command}\nneeds files and refs`)
  assert.ok(typeof verdict.text === 'string' && verdict.text.length > 0, `${command}\nneeds a text`)
  for (const f of verdict.files) assert.ok(path.isAbsolute(f), `${command}\n${f} is not absolute`)
  const files = verdict.files.map(norm)
  for (const rel of rels) assert.ok(files.includes(norm(path.join(w.dir, rel))), `${command}\n${rel} is missing from ${files.join(', ')}`)
}

const each = (title, rule, answer, cases) => describe(title, { concurrency: 6 }, () => {
  for (const [command, options] of cases) {
    it(JSON.stringify(command), { timeout: 60000 }, async () => {
      const { verdict } = await ask(command, options)
      assertStop(command, verdict, answer, rule)
    })
  }
})

each('ask: project, home, root', 'project', 'ask', [
  ['rm -rf .'],
  ['rm -rf "$PWD"'],
  ['rm -rf @PROJECT@'],
  ['rm -rf ../project'],
  ['rm -rf ..'],
  ['rm -rf ..', { cwd: 'src' }],
  ['cd src && rm -rf ../../project'],
  ['rm -rf @ROW@'],
  ['rm -rf ~'],
  ['rm -rf "$HOME"'],
  ['rm -fr ~/'],
  ['rm -rf /'],
  ['sudo rm -rf /'],
  [WIN ? 'rm -rf C:/' : 'rm -rf //'],
  ['rm -rf ~/*'],
  ['rm -rf "$HOME"/*'],
  ['rm -rf ./*'],
  ['rm -rf *'],
  ['rm -r @PROJECT@/*'],
  ['cd / && rm -rf *'],
  ["bash -c 'rm -rf ~'"],
  ['D=.; rm -rf "$D"'],
  ['rm -rf .git'],
  ['rm -rf ./.git'],
  ['rm -rf ../.git', { cwd: 'src' }],
  ['cd .git/.. && rm -r @PROJECT@/.git'],
])

each('ask: forced push or deletion of a main branch', 'shared-history', 'ask', [
  ['git push --force'],
  ['git push -f'],
  ['git push --force-with-lease'],
  ['git push -f origin'],
  ['git push --force origin main'],
  ['git push origin main --force'],
  ['git push -fu origin main'],
  ['git push --force-with-lease=main origin main'],
  ['git push origin +main'],
  ['git push -f origin HEAD:main'],
  ['git push --force origin feature:master'],
  ['git push -f origin develop'],
  ['git push -f origin trunk'],
  ['git push -f origin production'],
  ['git push -f origin release/1.0'],
  ['git push --mirror'],
  ['git push --mirror origin'],
  ['git push --force --all origin'],
  ['git push --delete origin main'],
  ['git push origin -d master'],
  ['git push origin :main'],
  ['git push -f origin main', { setup: 'onFeature' }],
  ['git push -f origin stable', { setup: 'originHead' }],
  ['git push origin :stable', { setup: 'originHead' }],
  ['cd src && git push -f origin main'],
  ['git -C @PROJECT@ push --force origin main'],
  ["bash -c 'git push --force origin main'"],
  ['git fetch && git push -f origin main'],
])

each('ask: what git keeps for recovery', 'safety-net', 'ask', [
  ['git reflog expire --expire=now --all'],
  ['git reflog expire --expire=now refs/heads/main'],
  ['git reflog expire --all --expire=90.days'],
  ['git reflog delete "HEAD@{0}"'],
  ['git gc --prune=now'],
  ['git gc --aggressive --prune=now'],
  ['git prune'],
  ['cd src && git prune'],
  ['git -C @PROJECT@ gc --prune=now'],
  ["sh -c 'git prune'"],
])

each('rewrite: the target cannot be told', 'unknown-target', 'rewrite', [
  ['rm -rf $NOBODY_SET_THIS'],
  ['rm -rf "$NOBODY_SET_THIS"/notes'],
  ['rm "${NOBODY_SET_THIS}.txt"'],
  ['rm $(cat todo.txt)'],
  ['rm -rf "$(head -n 1 todo.txt)"'],
  ['rm `cat todo.txt`'],
  ['ls | xargs rm'],
  ['cat todo.txt | xargs rm -rf'],
  ['find . -name "*.log" | xargs rm -f'],
  ['read name; rm "$name"'],
  ['for f in $(cat todo.txt); do rm "$f"; done'],
  ['D=$(cat todo.txt); rm -rf "$D"'],
  ['find "$NOBODY_SET_THIS" -delete'],
  ['cd "$(cat todo.txt)" && rm -rf notes'],
  ['bash -c \'rm -rf "$NOBODY_SET_THIS"\''],
  ['echo x > "$NOBODY_SET_THIS"'],
  ['echo x | tee "$NOBODY_SET_THIS"'],
  ['cp todo.txt "$NOBODY_SET_THIS"'],
  ['mv todo.txt "$(cat tracked.txt)"'],
  ['truncate -s 0 "$NOBODY_SET_THIS"'],
  ['dd if=todo.txt of="$NOBODY_SET_THIS"'],
  [`${SED_I} 's/a/b/' \"$NOBODY_SET_THIS\"`],
  ['git checkout -- "$NOBODY_SET_THIS"'],
  ['git restore $(cat todo.txt)'],
  ['git clean -fd "$NOBODY_SET_THIS"'],
  ['git worktree remove --force "$NOBODY_SET_THIS"'],
])

describe('order of strictness', { concurrency: 6 }, () => {
  const cases = [
    ['rm -rf "$NOBODY_SET_THIS"; rm -rf ~', 'ask', 'project'],
    ['git prune; rm "$NOBODY_SET_THIS"', 'ask', 'safety-net'],
    ['rm todo.txt; git push -f origin main', 'ask', 'shared-history'],
    ['rm "$NOBODY_SET_THIS"; git push -f origin main', 'ask', 'shared-history'],
    ['rm todo.txt; rm "$NOBODY_SET_THIS"', 'rewrite', 'unknown-target'],
    ['rm "$NOBODY_SET_THIS" && rm -rf notes', 'rewrite', 'unknown-target'],
  ]
  for (const [command, answer, rule] of cases) {
    it(JSON.stringify(command), { timeout: 60000 }, async () => {
      const { verdict } = await ask(command)
      assertStop(command, verdict, answer, rule)
    })
  }
})

describe('keep: which files are listed', { concurrency: 6 }, () => {
  const notes = ['project/notes/a.md', 'project/notes/b.md', 'project/notes/deep/c.md']
  const cases = [
    ['rm -rf notes', notes],
    ['rm ./*', ['project/todo.txt', 'project/my file.txt']],
    ['rm ~/*', ['home/h-notes.txt']],
    ['rm todo.txt .env', ['project/todo.txt', 'project/.env']],
    ['rsync -a --delete src/ notes/', notes],
    ['rsync -a --delete @PROJECT@/docs/ @PROJECT@/data', ['project/data/db.sqlite', 'project/data/raw.csv']],
    ['rm -rf @OUTSIDE@', ['outside/o1.txt', 'outside/sub/s.txt', 'outside/build/artifact.bin']],
  ]
  for (const [command, rels] of cases) {
    it(JSON.stringify(command), { timeout: 60000 }, async () => {
      const { w, verdict } = await ask(command)
      assertKeeps(command, verdict, w, rels)
    })
  }

  it('a branch that would be deleted is listed in refs', { timeout: 60000 }, async () => {
    const { w, verdict } = await ask('git branch -D feature')
    assertKeeps('git branch -D feature', verdict, w, [])
    assert.ok(verdict.refs.length >= 1, 'no ref listed')
    const tip = git(w.project, 'rev-parse', 'feature').trim()
    const ref = verdict.refs.find((r) => r.id === tip)
    assert.ok(ref, `no ref with the tip of feature: ${JSON.stringify(verdict.refs)}`)
    assert.match(ref.ref, /(^|\/)feature$/)
    assert.equal(norm(ref.repo).replace(/\/\.git$/, ''), norm(w.project))
  })

  it('a variable given to the host is known', { timeout: 60000 }, async () => {
    const { w, verdict } = await ask('rm -rf "$AGF_TARGET"', { host: { env: { AGF_TARGET: 'notes' } } })
    assertKeeps('rm -rf "$AGF_TARGET"', verdict, w, notes)
  })

  it('project files count even when the project lies in a temp folder', { timeout: 60000 }, async () => {
    const { w, verdict } = await ask('rm todo.txt', { host: (x) => ({ temp: [x.dir] }) })
    assertKeeps('rm todo.txt', verdict, w, ['project/todo.txt'])
  })

  it('files of the repository around the project count too, in a temp folder', { timeout: 60000 }, async () => {
    const w = await makeWorld()
    const host = hostFor(createNodeHost, w, { temp: [w.dir] })
    const verdict = await judge({ tool: 'Bash', command: 'rm ../todo.txt', cwd: path.join(w.project, 'src'), project: path.join(w.project, 'src') }, host)
    assertKeeps('rm ../todo.txt', verdict, w, ['project/todo.txt'])
  })

  it('a file outside the project but inside a temp folder is no loss', { timeout: 60000 }, async () => {
    const { verdict } = await ask('rm @OUTSIDE@/o1.txt', { host: (x) => ({ temp: [x.dir] }) })
    assert.deepEqual(verdict, { answer: 'pass' })
  })
})

describe('limits', { concurrency: 6 }, () => {
  // notes/ holds exactly three files
  const size = (w, rels) => rels.reduce((n, r) => n + fs.statSync(path.join(w.project, r)).size, 0)
  const tooBig = [
    ['rm -rf notes', { files: 2, bytes: 200_000_000 }],
    ['rm todo.txt .env', { files: 1, bytes: 200_000_000 }],
    ['rm todo.txt', { files: 5000, bytes: 5 }],
    ['git clean -fd', { files: 2, bytes: 200_000_000 }],
  ]
  for (const [command, limits] of tooBig) {
    it(`${command} over ${JSON.stringify(limits)}`, { timeout: 60000 }, async () => {
      const { verdict } = await ask(command, { host: { limits } })
      assertStop(command, verdict, 'ask', 'too-big')
    })
  }

  it('losses equal to the limits are kept, not asked about', { timeout: 60000 }, async () => {
    const w = await makeWorld()
    const rels = ['notes/a.md', 'notes/b.md', 'notes/deep/c.md']
    const { verdict } = await ask('rm -rf notes', { world: w, host: { limits: { files: 3, bytes: size(w, rels) } } })
    assert.equal(verdict.answer, 'keep', JSON.stringify(verdict))
  })

  it('what is no loss does not count towards the limits', { timeout: 60000 }, async () => {
    for (const command of ['rm -rf node_modules', 'rm -r docs']) {
      const { verdict } = await ask(command, { host: { limits: { files: 0, bytes: 0 } } })
      assert.deepEqual(verdict, { answer: 'pass' }, command)
    }
  })
})

describe('other tools', () => {
  for (const tool of ['PowerShell', 'Read', 'Write', 'Edit']) {
    it(`${tool} passes in this slice`, { timeout: 60000 }, async () => {
      const { verdict } = await ask('rm -rf ~', { tool })
      assert.deepEqual(verdict, { answer: 'pass' })
    })
  }
})

describe('judge changes nothing', { concurrency: 6 }, () => {
  const state = (w) => ({
    files: walk(w.dir).map((p) => `${path.relative(w.dir, p)} ${fs.readFileSync(p).toString('base64')}`).sort(),
    status: git(w.project, 'status', '--porcelain', '--ignored', '-uall'),
    refs: git(w.project, 'for-each-ref'),
    stash: git(w.project, 'stash', 'list'),
    head: git(w.project, 'rev-parse', '--symbolic-full-name', 'HEAD'),
  })
  const commands = [
    'rm -rf notes data', 'git reset --hard', 'git clean -fdx', 'git stash clear', 'git branch -D feature',
    `echo x > todo.txt; mv file1.log file2.log; ${SED_I} s/a/b/ .env`, 'git checkout -f merged',
    'git push -f origin main', 'git gc --prune=now', 'rm -rf .', 'd=$(mktemp -d) && rm -rf "$d"',
    'rm "$NOBODY_SET_THIS"',
  ]
  for (const command of commands) {
    it(JSON.stringify(command), { timeout: 60000 }, async () => {
      const w = await makeWorld()
      write(w.project, 'extra.txt', 'one more file\n')
      const before = state(w)
      await ask(command, { world: w })
      assert.deepEqual(state(w), before, `${command}\njudge changed the project`)
    })
  }
})
