// Wider undo, part 2 "Ignore rules that change": the losing side.
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { SED_I, cleanup, fwd, git, write } from './helpers.mjs'
import { clean, make } from './helpers3.mjs'
import {
  P, append, committed, g, isListed, losing, notListed, origin, put, revision,
} from './helpers5.mjs'

after(cleanup)

const T = { timeout: 90000 }
const table = (name, rows) => describe(name, { concurrency: 6 }, () => {
  for (const [command, setup, files, o = {}] of rows) {
    it(`${command.replaceAll('\n', ' \\n ')} ${o.label ?? ''}`, T, async () => {
      const w = await make(setup)
      const { verdict } = await losing(w, command, { loses: { files: P(...files) }, ...o })
      isListed(w, verdict, ...(o.listed ?? files))
      notListed(w, verdict, ...(o.not ?? []))
    })
  }
})

/** The template's ignore file. */
const BASE = '.env\n*.sqlite\ndata/\nlogs/\nbuild/\ndist/\nout/\ntarget/\nvenv/\n.venv/\n.cache/\nnode_modules/\n__pycache__/\n*.pyc\n'
const ignoreFile = (text) => (w) => void fs.writeFileSync(path.join(w.project, '.gitignore'), text)
const newLine = [clean, append('.gitignore', 'secret.txt\n'), put('secret.txt')]
// "Files that another line still hides do not, so there is no copy of them."
const still = ['data/raw.csv', 'logs/app.log']

// row 1: "those that the last commit lacks"
// A command that names .gitignore may count everything ("When the command names .gitignore ... itself"),
// so only the other rows also say which files must not be copied.
table('the last commit lacks the line', [
  ...['git checkout -q . && git clean -qfd', 'git reset -q --hard && git clean -qfd', 'git stash -q && git clean -qfd'].map((c) => [c, newLine, ['secret.txt'], { not: still }]),
  ['git checkout -q -- .gitignore && git clean -qfd', newLine, ['secret.txt']],
  ['git reset -q --hard && git clean -qfd', [...newLine, g('add', '.gitignore')], ['secret.txt'], { not: still, label: '[line is staged]' }],
  ['cd src && git checkout -q . && git clean -qfd', [clean, committed({ 'src/.gitignore': 'aaa\n' }), append('src/.gitignore', 'secret.txt\n'),
    put('src/secret.txt')], ['src/secret.txt'], { label: '[src/.gitignore]' }],
  ['git checkout -q . && git clean -qfd', [clean, append('.gitignore', 'my secret.txt\nzażółć.txt\nprivate/\n'),
    put('my secret.txt'), put('zażółć.txt'), put('private/deep/k.txt')], ['my secret.txt', 'zażółć.txt', 'private/deep/k.txt'],
  { label: '[names with spaces and non-ASCII letters]' }],
])

// row 2: "those that REV lacks"
const lacksLogs = revision('bare', { '.gitignore': BASE.replace('logs/\n', '') })
const noLogs = [clean, lacksLogs]
table('REV lacks the line', [
  ...['git switch -q bare && git clean -qfd', 'git merge -q bare && git clean -qfd']
    .map((c) => [c, noLogs, ['logs/app.log'], { not: ['data/raw.csv', '.env'] }]),
  ['git checkout -q bare -- .gitignore && git clean -qfd', noLogs, ['logs/app.log']],
])

table('REV lacks the line: pull', [
  ['git pull -q --ff-only && git clean -qfd', [clean, origin({ '.gitignore': BASE.replace('logs/\n', '') })], ['logs/app.log'], { not: ['data/raw.csv'] }],
])

// row 3: "those in a .gitignore that git does not track"
const untrackedRules = [clean, put('notes/.gitignore', '*.secret\n'), put('notes/k.secret')]
table('the line stands in a .gitignore that git does not track', [
  ['git stash -q -u && git clean -qfd', untrackedRules, ['notes/k.secret'], { not: ['data/raw.csv'] }],
  ['git clean -qfd && git clean -qfd', untrackedRules, ['notes/k.secret'], { not: ['data/raw.csv'] }],
  ['git stash push -q -a -- notes/.gitignore && git clean -qfd', untrackedRules, ['notes/k.secret']],
])

// row 4: "those in the files that go"
const hidden = ['.env', 'data/raw.csv', 'data/db.sqlite', 'logs/app.log']
table('the file with the lines goes', [
  'git rm -q .gitignore && git clean -qfd',
  'git switch -q --orphan empty && git clean -qfd',
].map((c) => [c, [clean], hidden]))

table('git rm of a nested ignore file', [
  ['git rm -q src/.gitignore && git clean -qfd', [clean, committed({ 'src/.gitignore': 'secret.txt\n' }), put('src/secret.txt')],
    ['src/secret.txt']],
])

// "A line such as !.env can also come. It takes files out of hiding. All ignored files count then."
const negationGone = [clean, committed({ '.gitignore': `${BASE}!.env\n` }), ignoreFile(BASE)]
table('a ! line comes back', [
  'git checkout -q . && git clean -qfd',
].map((c) => [c, negationGone, ['.env'], { listed: ['.env', 'data/raw.csv', 'logs/app.log'] }]))

table('a ! line arrives with REV', [
  ['git switch -q neg && git clean -qfd', [clean, revision('neg', { '.gitignore': `${BASE}!.env\n` })], ['.env'],
    { listed: ['.env', 'data/raw.csv'] }],
])

// "git clean -X deletes only what git ignores. When lines come, all untracked files count."
const lineGone = [clean, committed({ '.gitignore': `${BASE}notes/\n` }), ignoreFile(BASE)]
table('git clean -X after a line comes', [
  'git checkout -q . && git clean -qfdX',
].map((c) => [c, lineGone, ['notes/a.md', 'notes/b.md'], { listed: ['notes/a.md', 'notes/b.md', 'todo.txt', 'src/scratch.js'] }]))

// "When the command names .gitignore, info/exclude or core.excludesFile itself, all untracked and all
// ignored files count."
const all = ['.env', 'data/raw.csv', 'logs/app.log', 'todo.txt']
table('the command names .gitignore', [
  'echo "*.tmp" > .gitignore && git clean -qfd',
  `${SED_I} '/^data/d;/^logs/d;/^.env/d;/sqlite/d' .gitignore && git clean -qfd`,
].map((c) => [c, [clean], ['.env', 'data/raw.csv', 'logs/app.log'], { listed: all }]))

const excluded = [clean, (w) => write(w.project, '.git/info/exclude', 'secret.txt\n'), put('secret.txt')]
table('the command names info/exclude', [
  ': > .git/info/exclude && git clean -qfd',
].map((c) => [c, excluded, ['secret.txt'], { listed: ['secret.txt', ...all] }]))

const global = [clean, (w) => {
  write(w.home, 'my-ignores', 'secret.txt\n')
  git(w.project, 'config', 'core.excludesFile', fwd(path.join(w.home, 'my-ignores')))
}, put('secret.txt')]
table('the command names core.excludesFile', [
  ': > "@HOME@/my-ignores" && git clean -qfd',
  'git config --unset core.excludesFile && git clean -qfd', 'git -c core.excludesFile=/dev/null clean -qfd',
].map((c) => [c, global, ['secret.txt'], { listed: ['secret.txt', ...all] }]))

// combinations that people type
table('combinations', [
  ['git stash -q && git switch -q other && git clean -qfd', [revision('other', { 'o.txt': 'o\n' }), append('.gitignore', 'secret.txt\n'), put('secret.txt')],
    ['secret.txt', 'todo.txt', 'notes/a.md'], { not: still }],
  ['git checkout -q . && git clean -qfd', [append('.gitignore', '.local\n'), put('.local')], ['.local', 'changed.txt', 'todo.txt'], { not: still }],
])
