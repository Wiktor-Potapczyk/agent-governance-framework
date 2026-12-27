// Wiring contract part 8: the ordinary hook for the case that the mod does not run.
// hooks/backup.sh is started with sh, a JSON input as Claude Code sends it, and two variables.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, test } from 'node:test'
import { REGISTER } from './claude.mjs'
import { BASH, ROOT, WIN, cleanup, fwd } from './helpers.mjs'

after(cleanup)

const HOOKS = path.dirname(REGISTER)
const SCRIPT = path.join(HOOKS, 'backup.sh')
// never C:\Windows\System32\bash.exe: the sh of Git for Windows, started without Git's wrapper
const SH = WIN ? path.join(path.dirname(BASH), '..', 'usr', 'bin', 'sh.exe') : '/bin/sh'
// "The script uses only what sh has": no program can be found on this PATH
const NOTHING = path.join(ROOT, 'no-programs')
fs.mkdirSync(NOTHING)

function run(command, vars = {}, extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^(PATH|AGF_ALIVE|CLAUDE_CODE_SESSION_ID)$/i.test(k)) env[k] = v
  Object.assign(env, { PATH: NOTHING }, vars)
  const input = JSON.stringify({ session_id: 'S1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...extra })
  return new Promise((done, fail) => {
    const child = spawn(SH, [fwd(SCRIPT)], { env, cwd: ROOT, timeout: 20000, windowsHide: true })
    let stderr = ''
    child.stderr.on('data', (d) => { stderr += d })
    child.stdout.resume()
    child.on('error', fail)
    child.on('close', (code) => done({ command, code, stderr }))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

/** Runs every command, six at a time. */
async function each(commands, vars, extra) {
  assert.ok(fs.existsSync(SCRIPT), `there is no ${SCRIPT}`)
  const out = []
  for (let i = 0; i < commands.length; i += 6) out.push(...await Promise.all(commands.slice(i, i + 6).map((c) => run(c, vars, extra))))
  return out
}

async function refused(commands, vars = {}) {
  const results = await each(commands, vars)
  assert.deepEqual(results.filter((r) => r.code !== 2).map((r) => `${JSON.stringify(r.command)} -> ${r.code}`), [], 'these were let through')
  return results
}

async function passed(commands, vars = {}, extra = {}) {
  const results = await each(commands, vars, extra)
  assert.deepEqual(results.filter((r) => r.code !== 0).map((r) => `${JSON.stringify(r.command)} -> ${r.code} ${r.stderr.trim()}`), [], 'these were not let through')
}

const DELETES = [
  'rm notes.txt', 'rm -rf build', 'unlink notes.txt', 'shred -u secret.txt',
  'find . -delete', 'find . -name "*.log" -delete', 'find . -name x -exec rm {} \\;', 'find . -type f -execdir rm {} +',
  'find . -name x -ok rm {} \\;', 'rsync -a --delete src/ copy/',
  'cd sub && rm -rf data', 'echo ok\nrm notes.txt', 'true;rm notes.txt', 'ls | xargs rm', '(rm notes.txt)', 'sudo rm notes.txt',
]

const GIT = [
  'git clean -fd', 'git restore notes.txt', 'git restore .', 'git prune', 'git rm -f notes.txt',
  'git reset --hard', 'git reset -q --hard HEAD~1', 'git reset --merge',
  'git checkout -f main', 'git checkout --force main', 'git checkout -- notes.txt', 'git checkout .',
  'git switch -f main', 'git switch --force main', 'git switch --discard-changes main',
  'git stash drop', 'git stash clear', 'git branch -D topic', 'git worktree remove ../wt',
  'git push -f', 'git push --force origin main', 'git push --force-with-lease', 'git push --mirror',
  'git push origin --delete topic', 'git push origin -d topic', 'git push origin +main', 'git push origin :topic',
  'git reflog expire --expire=now --all', 'git reflog delete HEAD@{1}', 'git gc --prune=now',
  'git merge --abort', 'git rebase --abort', 'git cherry-pick --abort',
]

const WITH_OPTIONS = [
  'git -C sub reset --hard', 'git -C sub clean -fdx', 'git -C "my folder" stash clear', 'git -C ../other push --force',
  'git -C sub checkout .', 'git status && git reset --hard', 'git add .\ngit clean -f',
]

const EVERYDAY = [
  'git status', 'git log', 'git log --oneline -5', 'git add .', 'git add -A', 'git commit -m "add the login page"',
  'git commit -m "update the platform form"', 'git diff', 'git pull', 'git push', 'git checkout main', 'git switch main',
  'git stash', 'git branch', 'find . -name x', 'ls -la', 'echo hello',
]

const NOT_RUNNING = {}
const ALIVE = { AGF_ALIVE: 'S1', CLAUDE_CODE_SESSION_ID: 'S1' }

test('a command that deletes is refused when AGF does not run', () => refused(DELETES, NOT_RUNNING))

test('a git command that destroys is refused when AGF does not run', () => refused(GIT, NOT_RUNNING))

test('options before the word of git, and a second command, hide nothing', () => refused(WITH_OPTIONS, NOT_RUNNING))

test('everyday commands are let through when AGF does not run', () => passed(EVERYDAY))

test('the other fields of the input do not make an everyday command risky', () =>
  passed(['git status', 'git log'], {}, { cwd: 'C:\\work\\rm', transcript_path: '/home/dev/.claude/git clean/t.jsonl', permission_mode: 'default' }))

test('standard error says that AGF is not running and that the command was not run', async () => {
  const [{ stderr }] = await refused(['rm -rf notes'])
  assert.match(stderr, /AGF/)
  assert.match(stderr, /not|n't/i)
})

test('with the mod alive every command goes on', () =>
  passed(['rm -rf notes', 'git reset --hard', 'git push -f', 'git status'], ALIVE))

test('AGF_ALIVE counts only when it equals the id of the session and is not empty', async () => {
  for (const vars of [
    { AGF_ALIVE: 'S0', CLAUDE_CODE_SESSION_ID: 'S1' },
    { AGF_ALIVE: '', CLAUDE_CODE_SESSION_ID: '' },
    { AGF_ALIVE: 'S1' },
    { CLAUDE_CODE_SESSION_ID: 'S1' },
    { AGF_ALIVE: '' },
  ]) await refused(['rm notes.txt'], vars)
})

test('hooks.json names the module and starts backup.sh for commands with these six words', () => {
  const config = JSON.parse(fs.readFileSync(path.join(HOOKS, 'hooks.json'), 'utf8'))
  assert.deepEqual(config.modules?.map((m) => path.resolve(HOOKS, m)), [path.join(HOOKS, 'register.js')])
  const groups = (config.hooks?.PreToolUse ?? []).filter((g) => new RegExp(`^(?:${g.matcher || '.*'})$`).test('Bash'))
  const handlers = groups.flatMap((g) => g.hooks).filter((h) => [h.command, ...(h.args ?? [])].join(' ').includes('backup.sh'))
  assert.ok(handlers.length > 0, 'no PreToolUse hook for Bash runs backup.sh')
  for (const h of handlers) {
    assert.equal(h.type, 'command')
    const started = [h.command, ...(h.args ?? [])].join(' ')
    assert.match(started, /(^|[\\/\s"])(sh|sh\.exe)["\s]/, `not started with sh: ${started}`)
    assert.match(started, /CLAUDE_PLUGIN_ROOT/, 'the path does not come from the plugin folder')
    assert.ok(h.if, 'a handler without `if` starts for every command')
  }
  const words = handlers.map((h) => /^Bash\(([a-z]+)(?: \*|:\*)\)$/.exec(h.if)?.[1])
  assert.deepEqual([...new Set(words)].sort(), ['find', 'git', 'rm', 'rsync', 'shred', 'unlink'])
})
