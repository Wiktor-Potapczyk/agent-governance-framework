// Wiring contract part 11, with Claude Code's own test kit: `claude plugin test <plugin folder>`.
// It shows that the real engine loads the module and calls its hooks. No session, no model.
import { expect, test } from 'claude-code/testing'

const PROJECT = '/agf-kit-test/project'
const DATA = '/agf-kit-test/data'
const HOME = '/agf-kit-test/home'

/** Answers in Claude Code's place: a project that holds nothing and is no git repository. */
function nothingThere(on: any, below: any) {
  on('tool.check', () => below)
  on('session.cwd', () => ({ value: PROJECT }))
  on('session.root', () => ({ value: PROJECT }))
  on('session.id', () => ({ value: 'kit-session' }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('session.version', () => ({ value: { version: '2.1.355' } }))
  on('env.get', ($: any, e: any) => ({ value: e.name === 'HOME' || e.name === 'USERPROFILE' ? HOME : undefined }))
  on('env.set', () => ({ value: {} }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: DATA } }))
  on('process.run', () => ({
    value: { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', ($: any, e: any) => /agf-kit-test[\\/](project|home)$/.test(e.path)
    ? { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: e.path } }
    : { deny: 'ENOENT' })
  on('fs.list', () => ({ deny: 'ENOENT' }))
  on('fs.read', () => ({ deny: 'ENOENT' }))
  on('fs.write', () => ({ value: undefined }))
  on('fs.remove', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 1_800_000_000_000 }))
  on('ui.log', () => ({ value: undefined }))
}

const bash = (command: string) => ({ tool: 'Bash', input: { command } })

test('a deny from below comes back unchanged', async ($, on) => {
  const below = { decision: 'deny', reason: 'a rule of the person' }
  nothingThere(on, below)
  const out = await $.tool.check(bash('rm -rf "$SOME_UNKNOWN_NAME"'))
  expect(out.decision).toBe('deny')
  expect(out.reason).toBe('a rule of the person')
})

test('an unknown target is refused', async ($, on) => {
  nothingThere(on, { decision: 'allow' })
  const out = await $.tool.check(bash('rm -rf "$SOME_UNKNOWN_NAME"'))
  expect(out.decision).toBe('deny')
  expect((out.reason ?? '').length > 10).toBe(true)
  // not the refusal of a hook that failed for want of an answer: that would refuse this one too
  const harmless = await $.tool.check(bash('echo hello'))
  expect(harmless.decision).toBe('allow')
})

test('a harmless command goes through', async ($, on) => {
  nothingThere(on, { decision: 'allow', reason: 'allowed below' })
  for (const command of ['echo hello', 'ls -la', 'git status']) {
    const out = await $.tool.check(bash(command))
    expect(out.decision).toBe('allow')
    expect(out.reason).toBe('allowed below')
  }
})

test('the permission check of a Monitor call is judged too', async ($, on) => {
  nothingThere(on, { decision: 'allow' })
  const out = await $.tool.check({ tool: 'Monitor', input: { command: 'rm -rf "$SOME_UNKNOWN_NAME"' } })
  expect(out.decision).toBe('deny')
})
