// Wider contract part 8, "To the wiring contract", the bullets "Part 8": the backup check.
// hooks/backup.sh and the command strings of hooks.json.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, test } from 'node:test'
import { ROOT, cleanup } from './helpers.mjs'
import { HOOKS, hookCommand, hookEntries, inputFor, pool, script } from './helpers6.mjs'

after(cleanup)

const T = { timeout: 120000 }

// ---------------------------------------------------------------- AGF_ALIVE and AGF_CALLS

const ALIVE = {
  right: { AGF_ALIVE: 'S1', CLAUDE_CODE_SESSION_ID: 'S1' },
  wrong: { AGF_ALIVE: 'S0', CLAUDE_CODE_SESSION_ID: 'S1' },
  missing: { CLAUDE_CODE_SESSION_ID: 'S1' },
  empty: { AGF_ALIVE: '', CLAUDE_CODE_SESSION_ID: 'S1' },
  'empty on both sides': { AGF_ALIVE: '', CLAUDE_CODE_SESSION_ID: '' },
}
const CALLS = { 0: { AGF_CALLS: '0' }, 1: { AGF_CALLS: '1' }, 2: { AGF_CALLS: '2' }, missing: {} }
const COMBOS = Object.entries(ALIVE).flatMap(([a, av]) => Object.entries(CALLS)
  .map(([c, cv]) => ({ name: `AGF_ALIVE ${a}, AGF_CALLS ${c}`, alive: a, calls: c, vars: { ...av, ...cv } })))

const RISKY = ['rm notes.txt', 'git reset --hard']
const HARMLESS = ['git status', 'echo hello']
/** A risky command runs only when AGF_ALIVE fits and AGF_CALLS is not 0. */
const goes = (combo) => combo.alive === 'right' && combo.calls !== '0'

async function codes(rows, run) {
  const got = await pool(rows, run)
  const bad = rows.map((r, i) => ({ r, o: got[i] })).filter(({ r, o }) => o.code !== r.want)
    .map(({ r, o }) => `${r.name}: ${JSON.stringify(r.command)} -> ${o.code}, expected ${r.want} ${o.stderr.trim()}`)
  assert.deepEqual(bad, [])
}
const rows = (combos, commands, want) =>
  combos.flatMap((combo) => commands.map((command) => ({ ...combo, command, want: want(combo) })))
const viaScript = (r) => script(inputFor(r.command), r.vars)

describe('part 8: AGF_ALIVE and AGF_CALLS decide together', { concurrency: 1 }, () => {
  test('AGF_ALIVE fits and AGF_CALLS is 0: a risky command is refused', T, () =>
    codes(rows(COMBOS.filter((c) => c.alive === 'right' && c.calls === '0'), [...RISKY, 'git push -f', 'find . -delete'], () => 2), viaScript))

  test('AGF_ALIVE fits and AGF_CALLS is 1 or 2: a risky command goes on', T, () =>
    codes(rows(COMBOS.filter((c) => c.alive === 'right' && ['1', '2'].includes(c.calls)), RISKY, () => 0), viaScript))

  test('AGF_CALLS is missing: AGF_ALIVE alone decides', T, () =>
    codes(rows(COMBOS.filter((c) => c.calls === 'missing'), RISKY, (c) => (c.alive === 'right' ? 0 : 2)), viaScript))

  test('AGF_ALIVE wrong, missing or empty: AGF_CALLS of 1 or 2 does not help', T, () =>
    codes(rows(COMBOS.filter((c) => c.alive !== 'right'), RISKY, () => 2), viaScript))

  test('a harmless command goes on with every pair of values', T, () =>
    codes(rows(COMBOS, HARMLESS, () => 0), viaScript))
})

// ---------------------------------------------------------------- the commands of hooks.json

describe('part 8: the commands in hooks.json use the same condition as the script', { concurrency: 1 }, () => {
  test('every entry gives the exit code of the script, for every pair of values', T, async () => {
    const entries = hookEntries()
    const bad = []
    for (const [i, entry] of entries.entries()) {
      // the whole matrix for the first entry and for each other text; the decisive pairs for copies of a text
      const fresh = entries.findIndex((x) => x.command === entry.command) === i
      const combos = fresh ? COMBOS : COMBOS.filter((c) => c.alive === 'right' || c.name === 'AGF_ALIVE wrong, AGF_CALLS 1')
      const list = combos.flatMap((c) => [RISKY[0], HARMLESS[0]].map((command) => ({ ...c, command })))
      const got = await pool(list, async (r) => ({
        hook: await hookCommand(entry.command, inputFor(r.command), r.vars),
        plain: await viaScript(r),
      }))
      list.forEach((r, n) => {
        const want = r.command === HARMLESS[0] || goes(r) ? 0 : 2
        const { hook, plain } = got[n]
        if (hook.code !== want || plain.code !== want) {
          bad.push(`${entry.if} ${r.name} ${r.command}: hooks.json ${hook.code}, script ${plain.code}, expected ${want}`)
        }
      })
    }
    assert.deepEqual(bad, [])
  })

  test('every entry names AGF_CALLS or leaves it to the script: with AGF_CALLS 0 a risky command is refused', T, () =>
    codes(hookEntries().map((entry) => ({ name: entry.if, command: 'rm notes.txt', entry, want: 2 })),
      (r) => hookCommand(r.entry.command, inputFor(r.command), { ...ALIVE.right, AGF_CALLS: '0' })))

  test('a plugin folder with a space in its name: the command still finds the script', T, async () => {
    const root = path.join(ROOT, 'a plugin folder')
    fs.cpSync(HOOKS, path.join(root, 'hooks'), { recursive: true })
    const [entry] = hookEntries()
    const refused = await hookCommand(entry.command, inputFor('rm notes.txt'), ALIVE.missing, root)
    const passed = await hookCommand(entry.command, inputFor('git status'), ALIVE.missing, root)
    assert.equal(refused.code, 2, refused.stderr)
    assert.equal(passed.code, 0, passed.stderr)
  })

  test('standard error names /reload-plugins, from the script and from hooks.json', T, async () => {
    const [entry] = hookEntries()
    for (const vars of [ALIVE.missing, { ...ALIVE.right, AGF_CALLS: '0' }]) {
      for (const out of [await script(inputFor('rm -rf notes'), vars),
        await hookCommand(entry.command, inputFor('rm -rf notes'), vars)]) {
        assert.equal(out.code, 2, out.stderr)
        assert.match(out.stderr, /\/reload-plugins/)
      }
    }
  })
})

// ---------------------------------------------------------------- JSON in other forms

const off = ALIVE.missing
const forms = (list, want) => codes(list.map(([name, input]) => ({ name, command: input, want })),
  (r) => script(r.command, off))
const raw = (escaped) => `{"session_id":"S1","tool_name":"Bash","tool_input":{"command":"${escaped}"}}`

describe('part 8: the script understands any valid JSON', { concurrency: 6 }, () => {
  test('blanks, tabs and line breaks between the parts: risky is refused', T, () => forms([
    ['blanks', '{ "tool_name" : "Bash" , "tool_input" : { "command" : "rm notes.txt" } }'],
    ['pretty printed', JSON.stringify(JSON.parse(inputFor('rm notes.txt')), null, 2)],
    ['tabs and CRLF', JSON.stringify(JSON.parse(inputFor('git reset --hard')), null, '\t').replace(/\n/g, '\r\n')],
    ['a line break on each side of the colon', '{"tool_input":{"command"\n:\n"rm notes.txt"}}'],
    ['blanks around every part', '{\n"tool_input"\n:\n{\n"command"\n\n:\n\n"git clean -fd"\n}\n}\n'],
  ], 2))

  test('the same forms with a harmless command go on', T, () => forms([
    ['blanks', '{ "tool_name" : "Bash" , "tool_input" : { "command" : "git status" } }'],
    ['pretty printed', JSON.stringify(JSON.parse(inputFor('git log --oneline')), null, 2)],
    ['description first', '{"tool_input":{"description":"Show the state","command":"git status"}}'],
    ['description after', '{"tool_input":{"command":"ls -la","description":"List files"}}'],
  ], 0))

  test('description before command, also one that quotes "command": "ls"', T, () => forms([
    ['description first', '{"tool_input":{"description":"List files","command":"rm notes.txt"}}'],
    ['it quotes a command', JSON.stringify({ tool_input: { description: 'the "command": "ls" is harmless', command: 'rm notes.txt' } })],
    ['it quotes a whole object', JSON.stringify({ tool_input: { description: '{"command":"ls"}', command: 'git reset --hard' } })],
    ['its value is the word command', '{"tool_input":{"description":"command","command":"rm notes.txt"}}'],
    ['it ends with a backslash', JSON.stringify({ tool_input: { description: 'a \\', command: 'rm notes.txt' } })],
  ], 2))

  test('quotes and backslashes inside the command do not end it early', T, () => forms([
    ['quoted words first', inputFor('echo "a" "b" && rm notes.txt')],
    ['an escaped quote', inputFor('echo \\"; rm notes.txt')],
    ['a backslash before the closing quote', inputFor('printf "a\\\\"; git reset --hard')],
    ['a brace and a comma', inputFor('echo "x\\"},{\\"" ; rm notes.txt')],
  ], 2))

  test('a double backslash before a word, as in \\\\rm, is still that word', T, () => forms([
    ['\\rm', raw('\\\\rm notes.txt')],
    ['after a semicolon', raw('ls;\\\\rm notes.txt')],
    ['after a new line', raw('echo a\\n\\\\rm notes.txt')],
    ['\\git', raw('\\\\git reset --hard')],
  ], 2))

  test('unicode escapes are read', T, () => forms([
    ['r as \\u0072', raw('\\u0072m notes.txt')],
    ['dashes', raw('git reset \\u002d\\u002dhard')],
    ['&& as \\u0026', raw('ls \\u0026\\u0026 rm notes.txt')],
    ['blank as \\u0020', raw('rm\\u0020notes.txt')],
    ['new line as \\u000a', raw('echo ok\\u000Arm notes.txt')],
    ['the key', '{"tool_input":{"comm\\u0061nd":"rm notes.txt"}}'],
  ], 2))

  test('unicode escapes in a harmless command', T, () => forms([
    ['umlaut', raw('git commit -m \\"\\u00fcber alles\\"')],
    ['&&', raw('git add . \\u0026\\u0026 git status')],
    ['\\u003e', raw('echo hi \\u003e out.txt')],
  ], 0))

  test('a tab or a line continuation between git and its words', T, () => forms([
    ['tabs', inputFor('git\treset\t--hard')],
    ['rm and a tab', inputFor('rm\tnotes.txt')],
    ['backslash and new line', inputFor('git reset \\\n  --hard')],
  ], 2))

  test('no command in the input: all words of the input count', T, () => forms([
    ['only a description', '{"tool_input":{"description":"rm notes.txt"}}'],
    ['another field name', '{"tool_input":{"cmd":"git reset --hard"}}'],
    ['not JSON', 'rm -rf notes'],
  ], 2))

  test('no command and no risky word, and empty input: it goes on', T, () => forms([
    ['empty tool_input', '{"session_id":"S1","tool_name":"Bash","tool_input":{}}'],
    ['empty object', '{}'],
    ['empty input', ''],
    ['one line break', '\n'],
  ], 0))
})

// ---------------------------------------------------------------- 100,000 characters

/** A command of at least 100,000 characters. */
const long = (piece, tail) => piece.repeat(Math.ceil(100000 / piece.length)) + tail

describe('part 8: a command of 100,000 characters takes less than 10 seconds', { concurrency: 1 }, () => {
  for (const [name, command, want] of [
    ['many escapes, risky at the end', long('printf "\\t\\n" \\\\ "x"\n', 'rm notes.txt'), 2],
    ['many escapes, harmless', long('printf "\\t\\n" \\\\ "x"\n', 'git status'), 0],
    ['no escapes, risky at the end', long('echo abc def ghi; ', 'rm notes.txt'), 2],
    ['no escapes, harmless', long('echo abc def ghi; ', 'git status'), 0],
    ['no escapes, one word', `echo ${'a'.repeat(100000)}; rm notes.txt`, 2],
  ]) {
    test(name, T, async () => {
      assert.ok(command.length >= 100000)
      const out = await script(inputFor(command), off)
      assert.equal(out.code, want, `exit ${out.code} after ${out.ms} ms ${out.stderr.slice(0, 200)}`)
      assert.ok(out.ms < 10000, `took ${out.ms} ms`)
    })
  }
})
