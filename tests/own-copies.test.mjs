// First slice contract, part 6, rule `copies`: a command that deletes `<dataDir>/copies`, where AGF keeps its copies,
// a folder that contains it, a folder in it, or single files in it. Other folders in the data folder count like any
// others. The commands are only judged, never run, except in the stories at the end.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, test } from 'node:test'
import { judge } from '../src/judge.js'
import { createNodeHost } from '../src/host-node.js'
import { cleanup, fill, fwd, git, makeWorld, write } from './helpers.mjs'
import { answer, scene, text, there } from './story.mjs'

after(cleanup)

const DATA = '.claude/plugins/data/agf-test'

/** A world whose home has a Claude folder. With `copies`, the data folder is there and holds a set. */
async function claudeHome({ copies = true, claude = true } = {}) {
  const w = await makeWorld()
  if (claude) {
    for (const rel of ['settings.json', 'projects/one/notes.md', 'plugins/data/other/state.json', `${DATA}-old/state.json`]) {
      write(w.home, rel.startsWith('.claude/') ? rel : `.claude/${rel}`, `${rel}\n`)
    }
    write(w.home, '.claude-backup/settings.json', 'old settings\n')
  }
  if (copies) {
    write(w.home, `${DATA}/copies/set1/kept.json`, '{}\n')
    write(w.home, `${DATA}/agf-check-abc/notes.txt`, 'scratch of /agf check\n')
    write(w.home, `${DATA}/copies-old/notes.txt`, 'not where the copies are\n')
  }
  return w
}

let shared = null
const full = () => (shared ??= claudeHome()) // judging changes none of the files that the cases are about
// judging can make the data folder, so each case that needs it missing gets a world of its own
const fresh = () => claudeHome({ copies: false }) // the data folder does not exist yet
const bare = () => claudeHome({ copies: false, claude: false }) // nor does ~/.claude

async function verdictOf(w, command) {
  const host = createNodeHost({ dataDir: `${fwd(w.home)}/${DATA}`, home: w.home, temp: [w.temp] })
  return judge({ tool: 'Bash', command: fill(w, command), cwd: w.project, project: w.project }, host)
}

/** A Claude folder that is a git repository and ignores `plugins/`, where the copies are. */
async function claudeRepository() {
  const w = await claudeHome()
  const claude = path.join(w.home, '.claude')
  write(claude, '.gitignore', 'plugins/\n')
  git(claude, 'init', '-q', '--template=', '--initial-branch=main')
  git(claude, 'add', '.gitignore')
  git(claude, 'commit', '-qm', 'ignore plugins')
  return w
}
let repository = null
const inRepository = () => (repository ??= claudeRepository())

/** What the text names when single files in the copies folder go or are overwritten. */
const FILES_IN_COPIES = /^[`'"]?files in [`'"]?.*agf-test[\\/]copies[\\/]?[`'"]?$/

/** `folder`: the last name of the folder that the text has to name, or what the whole name has to match. */
async function asks(w, command, folder) {
  const verdict = await verdictOf(w, command)
  const said = `${command}\n${JSON.stringify(verdict)}`
  assert.equal(verdict.answer, 'ask', said)
  assert.equal(verdict.rule, 'copies', said)
  assert.ok(verdict.rules.includes('copies'), said)
  const named = /This deletes (.+?), where AGF keeps its copies\./.exec(verdict.text)?.[1]
  assert.ok(named, `the text does not say that AGF keeps its copies there\n${said}`)
  if (folder instanceof RegExp) assert.match(named, folder, said)
  else assert.ok(named.replace(/[\\/*`'"]+$/, '').endsWith(folder), `the text does not name ${folder}\n${said}`)
  // part 3: "Both are empty for `project`, `copies` and `too-big`"
  assert.deepEqual(verdict.files, [], said)
  assert.deepEqual(verdict.refs, [], said)
}

async function noCopies(w, command, answered = 'keep') {
  const verdict = await verdictOf(w, command)
  const said = `${command}\n${JSON.stringify(verdict)}`
  assert.notEqual(verdict.rule, 'copies', said)
  assert.ok(!(verdict.rules ?? []).includes('copies'), said)
  assert.doesNotMatch(verdict.text ?? '', /where AGF keeps its copies/, said)
  // `keep`: ordinary files that git does not have are destroyed. `pass`: nothing is
  assert.equal(verdict.answer, answered, said)
}

describe('part 6 copies: ask before the folder with the copies goes', { concurrency: 6 }, () => {
  for (const [what, command, folder] of [
    ['the data folder', `rm -rf ~/${DATA}`, 'agf-test'],
    ['the data folder, written in full', `rm -rf "@HOME@/${DATA}"`, 'agf-test'],
    ['~/.claude, which contains it', 'rm -rf ~/.claude', '.claude'],
    ['the plugins folder, which contains it', 'rm -rf "$HOME/.claude/plugins"', 'plugins'],
    ['the folder directly around it', 'rm -rf ~/.claude/plugins/data', 'data'],
    ['after cd', 'cd ~ && rm -rf .claude', '.claude'],
    ['a folder in it', `rm -rf ~/${DATA}/copies`, 'copies'],
    ['one set in it', `rm -rf ~/${DATA}/copies/set1`, 'set1'],
    ['all contents of the data folder', `rm -rf ~/${DATA}/*`, 'agf-test'],
    ['all contents of a folder that contains it', 'rm -rf ~/.claude/*', '.claude'],
    ['all contents of a folder in it', `rm -rf ~/${DATA}/copies/*`, 'copies'],
    ['find -delete on the data folder', `find ~/${DATA} -delete`, 'agf-test'],
    ['find -delete on a folder that contains it', 'find ~/.claude -delete', '.claude'],
  ]) {
    test(`${what}: ${command}`, async () => asks(await full(), command, folder))
  }

  for (const [what, make, command, folder] of [
    ['the data folder does not exist yet, ~/.claude goes', fresh, 'rm -rf ~/.claude', '.claude'],
    ['the data folder does not exist yet and is named itself', fresh, `rm -rf ~/${DATA}`, 'agf-test'],
    ['neither ~/.claude nor the data folder exists yet', bare, 'rm -rf ~/.claude', '.claude'],
  ]) {
    test(`${what}: ${command}`, async () => {
      const w = await make()
      assert.ok(!fs.existsSync(path.join(w.home, DATA)), 'premise: the data folder is there')
      await asks(w, command, folder)
    })
  }
})

describe('part 6 copies, the silent side: no `copies`', { concurrency: 6 }, () => {
  for (const [what, command] of [
    ['a neighbour folder beside the data folder', 'rm -rf ~/.claude/plugins/data/other'],
    ['all contents of a neighbour folder', 'rm -rf ~/.claude/plugins/data/other/*'],
    ['a name that only begins like the data folder', `rm -rf ~/${DATA}-old`],
    ['a name that only begins like ~/.claude', 'rm -rf ~/.claude-backup'],
    ['another folder below ~/.claude', 'rm -rf ~/.claude/projects'],
    ['another folder in the data folder', `rm -rf ~/${DATA}/agf-check-abc`],
    ['all contents of another folder in the data folder', `rm -rf ~/${DATA}/agf-check-abc/*`],
    ['a folder in the data folder whose name only begins like copies', `rm -rf ~/${DATA}/copies-old`],
    ['one ordinary file below ~/.claude','rm ~/.claude/settings.json'],
    ['the files of ~/.claude without -r, so that folders stay', 'rm -f ~/.claude/*'],
  ]) {
    test(`${what}: ${command}`, async () => noCopies(await full(), command))
  }
})

const SET = `~/${DATA}/copies/set1/kept.json`

describe('part 6 copies: single files in the copies folder', { concurrency: 6 }, () => {
  for (const [what, command, make = full] of [
    ['deleted by name', `rm ${SET}`],
    ['deleted by name with -f', `rm -f "@HOME@/${DATA}/copies/set1/kept.json"`],
    ['deleted by a pattern for the set', `rm -f ~/${DATA}/copies/*/kept.json`],
    ['deleted by a pattern for set and file', `rm -f ~/${DATA}/copies/*/*`],
    ['deleted by find from ~/.claude', "find ~/.claude -name '*.json' -delete"],
    ['overwritten by >', `echo x > ${SET}`],
    ['overwritten by cp', `cp ~/.claude/settings.json ${SET}`],
    ['removed by git clean in ~/.claude', 'git -C ~/.claude clean -fdx', inRepository],
  ]) {
    test(`${what}: ${command}`, async () => asks(await make(), command, FILES_IN_COPIES))
  }

  for (const command of [
    `rm notes/a.md && rm -rf ~/${DATA}/copies`,
    // a branch that holds a commit of its own, so that there would be a ref to list
    `git branch -D feature && rm -rf ~/${DATA}/copies`,
  ]) {
    test(`a mixed command asks, with no files and no refs: ${command}`, async () => asks(await full(), command, 'copies'))
  }

  test(`a mixed command with a single file: rm notes/a.md && rm ${SET}`, async () =>
    asks(await full(), `rm notes/a.md && rm ${SET}`, FILES_IN_COPIES))
})

describe('part 6 copies, the silent side of single files', { concurrency: 6 }, () => {
  for (const [what, command, make = full] of [
    ['a file in another folder of the data folder', `rm ~/${DATA}/agf-check-abc/notes.txt`],
    ['a pattern over the data folder that meets no copy', `rm -f ~/${DATA}/*/notes.txt`],
    ['a pattern in a folder whose name begins like copies', `rm -f ~/${DATA}/copies-old/*`],
    ['find from ~/.claude that meets no copy', "find ~/.claude -name '*.md' -delete"],
    ['find in a neighbour folder, the same file name pattern', "find ~/.claude/plugins/data/other -name '*.json' -delete"],
    ['> into another file below ~/.claude', 'echo x > ~/.claude/settings.json'],
    ['> into another file of the data folder', `echo x > ~/${DATA}/copies-old/notes.txt`],
    ['cp over another file of the data folder', `cp ~/.claude/settings.json ~/${DATA}/agf-check-abc/notes.txt`],
    ['git clean without -x leaves the ignored copies', 'git -C ~/.claude clean -fd', inRepository],
    ['git clean -x in another folder of the repository', 'git -C ~/.claude clean -fdx -- projects', inRepository],
  ]) {
    test(`${what}: ${command}`, async () => noCopies(await make(), command))
  }

  for (const [what, command] of [
    ['a copy is read', `cat ${SET}`],
    ['a copy is copied out', `cp ${SET} "@OUTSIDE@/kept.json"`],
  ]) {
    test(`${what}: ${command}`, async () => noCopies(await full(), command, 'pass'))
  }
})

describe('part 6 copies: the person says no, and /agf undo still has the earlier copy', { concurrency: 2 }, () => {
  for (const command of ['rm -rf "@DATA@/copies"', 'rm -f "@DATA@"/copies/*/*']) {
    test(`no to ${command}`, async () => {
      const { w, s } = await scene()
      const old = text(w, 'todo.txt')
      await answer(s, 'rm todo.txt')
      assert.ok(!there(w, 'todo.txt'), 'premise: not deleted')

      await s.prompt()
      const call = await s.bash(command.replace('@DATA@', fwd(w.dataDir)), { yes: false })
      assert.equal(call.decision, 'ask', `${call.reason} ${s.why()}`)
      assert.match(String(call.reason), /where AGF keeps its copies/)
      assert.equal(call.ran, false, 'it ran after a no')
      await s.answer()

      await s.agf('undo')
      assert.equal(text(w, 'todo.txt'), old, s.why())
    })
  }
})

describe('part 6: the home folder stays a case of `project`', () => {
  for (const command of ['rm -rf ~', 'rm -rf "@HOME@"']) {
    test(`\`project\` is the first rule: ${command}`, async () => {
      const verdict = await verdictOf(await full(), command)
      assert.equal(verdict.answer, 'ask', JSON.stringify(verdict))
      assert.equal(verdict.rule, 'project', JSON.stringify(verdict))
      assert.equal(verdict.rules[0], 'project', JSON.stringify(verdict))
    })
  }
})
