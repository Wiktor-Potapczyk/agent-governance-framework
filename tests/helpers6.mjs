// Helpers of the later-backup-*.test.mjs files: a driver for `tool.call`, which claude.mjs does not
// fire, and a way to start hooks/backup.sh and the commands of hooks.json.
// Nothing here knows how the product works inside.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { REGISTER, claude } from './claude.mjs'
import { BASH, ROOT, WIN, fwd, makeWorld } from './helpers.mjs'

export const HOOKS = path.dirname(REGISTER)
export const PLUGIN = path.dirname(HOOKS)
export const SCRIPT = path.join(HOOKS, 'backup.sh')
// never C:\Windows\System32\bash.exe: the sh of Git for Windows, started without Git's wrapper
export const SH = WIN ? path.join(path.dirname(BASH), '..', 'usr', 'bin', 'sh.exe') : '/bin/sh'
// "The script uses only what sh has": no program can be found on this PATH
export const NOTHING = path.join(ROOT, 'no-programs')
fs.mkdirSync(NOTHING, { recursive: true })

// ---------------------------------------------------------------- the ordinary hook

/** The environment of a hook: AGF's variables only when `vars` names them. */
function hookEnv(PATH, vars) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(PATH|AGF_ALIVE|AGF_CALLS|CLAUDE_CODE_SESSION_ID|CLAUDE_PLUGIN_ROOT)$/i.test(k)) env[k] = v
  }
  Object.assign(env, { PATH })
  for (const [k, v] of Object.entries(vars)) if (v !== undefined) env[k] = v
  return env
}

function start(args, env, input) {
  return new Promise((done, fail) => {
    const began = Date.now()
    const child = spawn(SH, args, { env, cwd: ROOT, timeout: 25000, windowsHide: true })
    let stderr = ''
    child.stderr.on('data', (d) => { stderr += d })
    child.stdout.resume()
    child.on('error', fail)
    child.on('close', (code) => done({ code, stderr, ms: Date.now() - began }))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

export const inputFor = (command) => JSON.stringify({
  session_id: 'S1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command },
})

/** hooks/backup.sh with this text on standard input. */
export function script(input, vars = {}) {
  assert.ok(fs.existsSync(SCRIPT), `there is no ${SCRIPT}`)
  return start([fwd(SCRIPT)], hookEnv(NOTHING, vars), input)
}

/** A command string of hooks.json, run with `sh -c`. The string itself needs to find `sh`. */
export function hookCommand(text, input, vars = {}, root = PLUGIN) {
  return start(['-c', text], hookEnv(path.dirname(SH), { CLAUDE_PLUGIN_ROOT: fwd(root), ...vars }), input)
}

export function hookEntries() {
  const config = JSON.parse(fs.readFileSync(path.join(HOOKS, 'hooks.json'), 'utf8'))
  const found = (config.hooks?.PreToolUse ?? []).flatMap((g) => g.hooks)
    .filter((h) => [h.command, ...(h.args ?? [])].join(' ').includes('backup.sh'))
  assert.ok(found.length, 'no PreToolUse hook runs backup.sh')
  return found
}

/** Six at a time. */
export async function pool(items, work) {
  const out = []
  for (let i = 0; i < items.length; i += 6) out.push(...await Promise.all(items.slice(i, i + 6).map(work)))
  return out
}

// ---------------------------------------------------------------- the module and tool.call

export async function session(options) {
  const w = await makeWorld()
  return { w, s: await claude(w, options) }
}

const fits = (pattern, event) =>
  pattern === event || pattern === '*' || (pattern.endsWith('.*') && event.startsWith(pattern.slice(0, -1)))

function matches(matcher, e) {
  return Object.entries(matcher ?? {}).every(([key, want]) => {
    const got = e?.[key]
    if (want instanceof RegExp) return typeof got === 'string' && want.test(got)
    if (Array.isArray(want)) return want.includes(got)
    if (want && typeof want === 'object') return matches(want, got)
    return got === want
  })
}

export const callHooks = (s, e) => s.hooks.filter((h) => fits(h.event, 'tool.call') && matches(h.matcher, e))

/** The small `$` of a tool.call. `env.set` takes a moment, so that a hook which does not wait for it shows. */
function small(s, { setFails, delay = 20 } = {}) {
  return {
    session: {
      cwd: async () => s.cwdOf(), root: async () => s.project, id: async () => s.id,
      surfaces: async () => [...s.surfaces], version: async () => ({ version: '2.1.355' }),
    },
    env: {
      get: async (name) => s.env[name],
      set: (name, value) => {
        if (setFails === 'throw') throw new Error('$.env.set threw: a fault the test put there')
        if (setFails === 'reject') return Promise.reject(new Error('$.env.set failed: a fault the test put there'))
        return new Promise((done) => setTimeout(() => {
          if (value === undefined) delete s.env[name]
          else s.env[name] = String(value)
          done({})
        }, delay))
      },
    },
    clock: { now: async () => s.now() },
    ui: { log: (text) => { s.logs.push(String(text)) } },
  }
}

/** Sends one event through the tool.call hooks, as claude.mjs does for the other events. */
export function toolCall(s, e, core, options) {
  const chain = callHooks(s, e)
  const $ = small(s, options)
  const step = async (i) => {
    if (i === chain.length) return core(e)
    const { hook, handler } = chain[i]
    let below = null
    const next = (e2) => (below ??= step(i + 1, e2))
    Object.assign(next, { origin: { plugin: 'engine', tier: 'core' }, signal: new AbortController().signal })
    try {
      return await hook($, e, (e2) => {
        for (const k of ['tool', 'tool_use_id', 'command', 'agentId']) assert.equal(e2?.[k], e[k], `the hook rewrote e.${k}`)
        return next(e2)
      })
    } catch (error) {
      s.failures.push({ event: 'tool.call', error })
      if (handler) {
        const again = (e2) => next(e2)
        Object.assign(again, { called: below !== null, error: { kind: 'throw', message: error.message } })
        const out = await handler($, e, again)
        if (out !== undefined) return out
      }
      return below ?? step(i + 1)
    }
  }
  return step(0)
}

/**
 * A call that stays open until the test ends it.
 * `entered` resolves with the value of AGF_CALLS at the moment `next` is called.
 */
export function open(s, id, { tool = 'Bash', command = 'echo hi', agentId, ...options } = {}) {
  const e = { tool, tool_use_id: id, command, ...(agentId ? { agentId } : {}) }
  assert.ok(callHooks(s, e).length, `no tool.call hook is registered for ${tool}`)
  let finish
  let break_
  let arrived
  const entered = new Promise((done) => { arrived = done })
  const below = new Promise((done, fail) => { finish = done; break_ = fail })
  below.catch(() => {})
  const done = toolCall(s, e, () => { arrived(s.env.AGF_CALLS); return below }, options)
  done.catch(() => {})
  const reached = Promise.race([
    entered,
    done.then(() => { throw new Error('the call ended without calling next') }),
    new Promise((_, fail) => setTimeout(() => fail(new Error('next was not called within 10 s')), 10000).unref()),
  ])
  return { e, id, entered: reached, done, finish, break: break_ }
}

/** A `$` of claude.mjs, to ask `$.tool.check`, which runs the permission check without a call id. */
export async function captureDollar(s) {
  let $ = null
  const probe = { event: 'tool.check', matcher: undefined, hook: async (d, e, next) => { $ = d; return next(e) }, handler: null }
  s.hooks.unshift(probe)
  await s.check('echo capture')
  s.hooks.splice(s.hooks.indexOf(probe), 1)
  assert.ok($, 'no $ was captured')
  return $
}
