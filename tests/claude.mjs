// A stand-in for Claude Code, after parts 10 and 11 of the wiring contract.
// It loads hooks/register.js, runs its hooks the way Claude Code would, and offers a `$` that
// works on the real disk with real processes. It holds only the calls part 10 lists.
// AGF_REGISTER names another register.js (used to try the tests without the product).
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { register as registerLoader } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BASH, ROOT, WIN, norm } from './helpers.mjs'

export const REGISTER = process.env.AGF_REGISTER
  ? path.resolve(process.env.AGF_REGISTER)
  : fileURLToPath(new URL('../hooks/register.js', import.meta.url))

export const VERSION = '2.1.355'
const LIMIT = 4194304

const CALLS = {
  session: ['cwd', 'root', 'id', 'surfaces', 'version'],
  env: ['get', 'set'],
  process: ['run', 'hookEnv'],
  fs: ['read', 'write', 'stat', 'list', 'exists', 'remove', 'rename'],
  clock: ['now'],
  command: ['register'],
  tool: ['check', 'call'],
  ui: ['log'],
}

const inside = (child, parent) => {
  const rel = path.relative(norm(parent), norm(child))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

// ---------------------------------------------------------------- the file system of $.fs

const fsError = (call, p, err) => new Error(`$.fs.${call}(${p}) failed: ${err.code ?? err.message}`)

function kindOf(st) {
  return st.isFile() ? 'file' : st.isDirectory() ? 'dir' : 'other'
}

function fileSystem(abs) {
  return {
    async read(p, options) {
      try {
        const full = abs(p)
        const st = await fs.promises.stat(full)
        const ranged = options?.offset !== undefined || options?.length !== undefined
        if (!ranged && st.size > LIMIT) throw new Error('over 4 MiB')
        let buf = await fs.promises.readFile(full)
        if (ranged) {
          const from = options.offset ?? 0
          buf = buf.subarray(from, from + Math.min(options.length ?? LIMIT, LIMIT))
        }
        return options?.as === 'bytes' ? { base64: buf.toString('base64') } : buf.toString('utf8')
      } catch (err) {
        throw fsError('read', p, err)
      }
    },
    async write(p, data, options) {
      if (options !== undefined) throw new Error('not in part 10 of the contract: $.fs.write with options')
      try {
        const full = abs(p)
        const there = fs.lstatSync(full, { throwIfNoEntry: false })
        if (there && (there.isSymbolicLink() || there.isDirectory())) throw new Error('a link or a folder stands there')
        await fs.promises.mkdir(path.dirname(full), { recursive: true })
        await fs.promises.writeFile(full, typeof data === 'string' ? data : Buffer.from(data.base64, 'base64'))
      } catch (err) {
        throw fsError('write', p, err)
      }
    },
    async stat(p, options) {
      try {
        const full = abs(p)
        const own = await fs.promises.lstat(full)
        const isLink = own.isSymbolicLink()
        let target = own
        if (isLink) target = await fs.promises.stat(full).catch(() => null)
        const out = {
          kind: target ? kindOf(target) : 'other',
          size: target?.isFile() ? target.size : 0,
          mtimeMs: (target ?? own).mtimeMs,
          isLink,
        }
        if (options?.resolve) {
          const real = await fs.promises.realpath(full).catch(() => null)
          if (real) out.realPath = fs.realpathSync.native(real)
        }
        return out
      } catch (err) {
        throw fsError('stat', p, err)
      }
    },
    async list(p = '.') {
      try {
        const full = abs(p)
        const entries = await fs.promises.readdir(full, { withFileTypes: true })
        return await Promise.all(entries.map(async (e) => {
          const isLink = e.isSymbolicLink()
          const kind = isLink ? 'other' : kindOf(e)
          const st = kind === 'file' ? await fs.promises.lstat(path.join(full, e.name)) : null
          return { name: e.name, kind, size: st?.size ?? 0, mtimeMs: st?.mtimeMs ?? 0, isLink }
        }))
      } catch (err) {
        throw fsError('list', p, err)
      }
    },
    async exists(p) {
      return fs.existsSync(abs(p))
    },
    async remove(p) {
      try {
        const full = abs(p)
        const st = await fs.promises.lstat(full)
        if (st.isDirectory()) await fs.promises.rmdir(full)
        else await fs.promises.unlink(full)
      } catch (err) {
        throw fsError('remove', p, err)
      }
    },
    // one regular file, in one step, over a regular file at `to`; a link or a folder is neither moved nor replaced
    async rename(from, to) {
      try {
        const [source, target] = [abs(from), abs(to)]
        if (!(await fs.promises.lstat(source)).isFile()) throw new Error('only a regular file is moved')
        const there = fs.lstatSync(target, { throwIfNoEntry: false })
        if (there && !there.isFile()) throw new Error('a link or a folder stands there')
        await fs.promises.mkdir(path.dirname(target), { recursive: true })
        await fs.promises.rename(source, target)
      } catch (err) {
        throw fsError('rename', `${from}, ${to}`, err)
      }
    },
  }
}

// ---------------------------------------------------------------- processes

function runProcess(argv, { cwd, env, stdin, timeoutMs = 30000 }) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(argv[0], argv.slice(1), { cwd, env, windowsHide: true })
    } catch (err) {
      reject(new Error(`$.process.run(${argv[0]}) failed: ${err.message}`))
      return
    }
    const streams = { stdout: [], stderr: [] }
    const size = { stdout: 0, stderr: 0 }
    const cut = { stdout: false, stderr: false }
    for (const name of ['stdout', 'stderr']) {
      child[name].on('data', (chunk) => {
        const room = LIMIT - size[name]
        if (chunk.length > room) cut[name] = true
        if (room > 0) streams[name].push(chunk.subarray(0, room))
        size[name] += Math.min(chunk.length, Math.max(room, 0))
      })
    }
    let late = false
    const timer = setTimeout(() => { late = true; child.kill() }, timeoutMs)
    child.on('error', (err) => { clearTimeout(timer); reject(new Error(`$.process.run(${argv[0]}) failed: ${err.message}`)) })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (late) return reject(new Error(`$.process.run(${argv[0]}) timed out`))
      resolve({
        exitCode: code ?? 1,
        stdout: Buffer.concat(streams.stdout).toString('utf8'),
        stderr: Buffer.concat(streams.stderr).toString('utf8'),
        isStdoutTruncated: cut.stdout,
        isStderrTruncated: cut.stderr,
      })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(stdin ?? '')
  })
}

// ---------------------------------------------------------------- hooks

function matches(matcher, e) {
  return Object.entries(matcher ?? {}).every(([key, want]) => {
    const got = e?.[key]
    if (want instanceof RegExp) return typeof got === 'string' && want.test(got)
    if (Array.isArray(want)) return want.includes(got)
    if (want && typeof want === 'object') return matches(want, got)
    return got === want
  })
}

function registry() {
  const hooks = []
  const on = (event, a, b) => {
    const matcher = typeof a === 'function' ? undefined : a
    const hook = typeof a === 'function' ? a : b
    assert.equal(typeof hook, 'function', `on("${event}") without a hook`)
    if (!matcher && hooks.some((h) => h.event === event && !h.matcher)) {
      throw new Error(`on("${event}") is registered twice without a matcher`)
    }
    const entry = { event, matcher, hook, handler: null }
    hooks.push(entry)
    const registration = { catch(handler) { entry.handler = handler; return registration } }
    return registration
  }
  return { hooks, on }
}

const eventFits = (pattern, event) =>
  pattern === event || pattern === '*' || (pattern.endsWith('.*') && event.startsWith(pattern.slice(0, -1)))

const SHAPES = {
  'tool.check': (r) => ['allow', 'ask', 'deny'].includes(r?.decision),
  'tool.run': (r) => typeof r?.deny === 'string' || r?.result !== undefined,
  'tool.call': (r) => typeof r?.deny === 'string' || r?.result !== undefined,
  'turn.start': (r) => typeof r?.turnId === 'string',
  'turn.complete': (r) => typeof r?.text === 'string',
  'command.run': (r) => r !== null && typeof r === 'object',
  'session.start': (r) => typeof r?.cwd === 'string',
}

// ---------------------------------------------------------------- one session

// Each session loads the whole mod afresh, also what register.js imports: in Claude Code, no two
// sessions share the variables of a module. The session mark of the importer is handed down.
const LOADER = `export async function resolve(specifier, context, next) {
  const found = await next(specifier, context)
  const mark = context.parentURL && new URL(context.parentURL).searchParams.get("session")
  if (!mark || !found.url.startsWith("file:")) return found
  const url = new URL(found.url)
  url.searchParams.set("session", mark)
  return { ...found, url: url.href }
}`
registerLoader(`data:text/javascript,${encodeURIComponent(LOADER)}`)

let loaded = 0

/**
 * claude(w, options) starts a session over the world `w` of helpers.makeWorld.
 * options: id, project, dataDir, surfaces, offset (clock, ms), start (default true).
 */
export async function claude(w, options = {}) {
  const project = path.resolve(options.project ?? w.project)
  const s = {
    w,
    project,
    dataDir: path.resolve(options.dataDir ?? w.dataDir),
    id: options.id ?? `session-${process.pid}-${loaded + 1}`,
    surfaces: options.surfaces ?? ['terminal'],
    offset: options.offset ?? 0,
    logs: [],
    commands: new Map(),
    failures: [],
    unlisted: [],
    processes: [],
    fault: null, // (call name) => 'reject' | 'hang' | undefined
    hanging: [],
    cwds: new Map(),
    turns: new Map(),
  }

  s.env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(HOME|USERPROFILE|TMPDIR|TMP|TEMP|LOCALAPPDATA|HOMEDRIVE|HOMEPATH|BASH_ENV|CDPATH|AGF_ALIVE|AGF_REGISTER|CLAUDE.*|NODE_TEST.*)$/i.test(k)) s.env[k] = v
  }
  Object.assign(s.env, {
    HOME: w.home,
    USERPROFILE: w.home,
    TMPDIR: w.temp,
    TMP: w.temp,
    TEMP: w.temp,
    LOCALAPPDATA: path.join(w.home, 'AppData', 'Local'),
    GIT_CEILING_DIRECTORIES: ROOT,
    CLAUDECODE: '1',
    CLAUDE_CODE_SESSION_ID: s.id,
  })
  const envKey = (name) => (WIN ? Object.keys(s.env).find((k) => k.toLowerCase() === name.toLowerCase()) ?? name : name)
  s.now = () => Date.now() + s.offset
  s.advance = (ms) => { s.offset += ms }
  s.cwdOf = (agentId) => s.cwds.get(agentId ?? '') ?? s.cwds.get('') ?? s.project
  s.setCwd = (agentId, dir) => s.cwds.set(agentId ?? '', path.resolve(dir))

  // -------- loading

  const source = pathToFileURL(REGISTER)
  source.searchParams.set('session', String(++loaded))
  const { register } = await import(source.href)
  assert.equal(typeof register, 'function', 'hooks/register.js must export register(on)')
  const { hooks, on } = registry()
  await register(on, {})
  s.hooks = hooks

  // -------- the $ of one dispatch

  function dollar(agentId) {
    const abs = (p) => path.resolve(s.cwdOf(agentId), p)
    const real = {
      session: {
        cwd: async () => s.cwdOf(agentId),
        root: async () => s.project,
        id: async () => s.id,
        surfaces: async () => [...s.surfaces],
        version: async () => ({ version: VERSION }),
      },
      env: {
        get: async (name) => s.env[envKey(name)],
        set: async (name, value) => {
          if (value === undefined) delete s.env[envKey(name)]
          else s.env[envKey(name)] = String(value)
          return {}
        },
      },
      process: {
        run: async (argv, init = {}) => {
          const out = await runProcess(argv, {
            cwd: abs(init.cwd ?? '.'),
            env: { ...s.env, ...init.env },
            stdin: init.stdin,
            timeoutMs: init.timeoutMs,
          })
          s.processes.push({ argv, truncated: out.isStdoutTruncated })
          return out
        },
        hookEnv: async () => {
          await fs.promises.mkdir(s.dataDir, { recursive: true })
          return {
            CLAUDECODE: '1',
            CLAUDE_CODE_SESSION_ID: s.id,
            CLAUDE_PROJECT_DIR: s.project,
            CLAUDE_PLUGIN_ROOT: path.dirname(path.dirname(REGISTER)),
            CLAUDE_PLUGIN_DATA: s.dataDir,
          }
        },
      },
      fs: fileSystem(abs),
      clock: { now: async () => s.now() },
      command: {
        register: async (spec) => {
          s.commands.set(spec.name, spec)
          return { command: spec.name, dispose: async () => { s.commands.delete(spec.name) } }
        },
      },
      tool: {
        check: async ({ tool, input }) => checkChain({ tool, input }, s.queryBase ?? { decision: 'allow' }, undefined),
        call: async (args) => modCall(args),
      },
      ui: { log: (text) => { s.logs.push(String(text)) } },
    }
    const refuse = (name) => {
      s.unlisted.push(name)
      throw new Error(`the stand-in has no ${name}: part 10 of the contract does not list it`)
    }
    const space = (ns) => new Proxy({}, {
      get(_, key) {
        if (typeof key === 'symbol' || key === 'then') return undefined
        if (!CALLS[ns].includes(key)) return refuse(`$.${ns}.${key}`)
        const name = `${ns}.${key}`
        return (...args) => {
          const fault = s.fault?.(name)
          if (fault === 'reject') return Promise.reject(new Error(`$.${name} failed: a fault the test put there`))
          if (fault === 'hang') return new Promise((_, reject) => s.hanging.push(() => reject(new Error(`$.${name} was released`))))
          return real[ns][key](...args)
        }
      },
    })
    return new Proxy({}, {
      get(_, key) {
        if (typeof key === 'symbol' || key === 'then') return undefined
        return Object.hasOwn(CALLS, key) ? space(key) : refuse(`$.${String(key)}`)
      },
    })
  }

  // -------- running a chain of hooks

  async function dispatch(event, e, core, agentId) {
    const chain = s.hooks.filter((h) => eventFits(h.event, event) && matches(h.matcher, e))
    const $ = dollar(agentId)
    const step = async (i) => {
      if (i === chain.length) return core()
      const { hook, handler } = chain[i]
      let below = null // the promise of the first next()
      const next = (e2) => {
        if (event.startsWith('tool.') && e2 !== e) {
          for (const k of ['tool', 'tool_use_id', 'command', 'agentId']) assert.equal(e2?.[k], e[k], `a hook rewrote e.${k}`)
        }
        return (below ??= step(i + 1))
      }
      Object.assign(next, { origin: { plugin: 'engine', tier: 'core' }, signal: new AbortController().signal })
      try {
        const out = await hook($, e, next)
        if (SHAPES[event] && !SHAPES[event](out)) throw new Error(`${event} hook returned ${JSON.stringify(out)}`)
        return out
      } catch (error) {
        s.failures.push({ event, error })
        if (handler) {
          const again = (e2) => next(e2)
          Object.assign(again, { called: below !== null, error: { kind: 'throw', message: error.message }, origin: next.origin, signal: next.signal })
          try {
            const out = await handler($, e, again)
            if (out !== undefined && (!SHAPES[event] || SHAPES[event](out))) return out
          } catch (second) {
            s.failures.push({ event, error: second })
          }
        }
        return below ?? step(i + 1)
      }
    }
    return step(0)
  }

  const checkChain = (e, base, agentId) => dispatch('tool.check', e, async () => structuredClone(base), agentId)

  let calls = 0
  const newId = () => `toolu_${s.id}_${++calls}`

  function shell(command, agentId) {
    const cwd = s.cwdOf(agentId)
    assert.ok(inside(cwd, w.dir) && inside(w.dir, ROOT), `refusing to run in ${cwd}`)
    const pwdFile = path.join(w.temp, `.pwd-${++calls}`)
    const script = `trap '{ pwd -W 2>/dev/null || pwd; } >| "$AGF_PWD_FILE"' EXIT\n${command}`
    return new Promise((done) => {
      runProcess([BASH, '--noprofile', '--norc', '-c', script], { cwd, env: { ...s.env, AGF_PWD_FILE: pwdFile.replace(/\\/g, '/') } })
        .then((out) => {
          // a `cd` carries over while it ends inside the project, as in Claude Code
          try {
            const after = fs.readFileSync(pwdFile, 'utf8').trim()
            fs.rmSync(pwdFile)
            if (after && command.includes('cd ')) s.cwds.set(agentId ?? '', inside(after, s.project) ? path.resolve(after) : s.project)
          } catch {
            // the command removed the temp folder
          }
          done(out)
        }, (err) => done({ exitCode: 1, stdout: '', stderr: err.message }))
    })
  }

  async function runChain(e, agentId, during) {
    let core = null
    const out = await dispatch('tool.run', e, async () => {
      assert.equal(core, null, 'the tool ran twice')
      if (during) await during(s)
      const r = await shell(e.command, agentId)
      const text = r.stdout + r.stderr
      core = r.exitCode === 0
        ? { ref: ++calls, result: { stdout: r.stdout, stderr: r.stderr, interrupted: false }, text }
        : { ref: ++calls, isError: true, result: text, text }
      return core
    }, agentId)
    return { out, core, ran: core !== null }
  }

  async function modCall({ tool, tool_use_id = newId(), ...args }) {
    const e = { tool, tool_use_id, ...args }
    return dispatch('tool.call', e, async () => {
      const verdict = await checkChain({ tool, input: args, tool_use_id }, s.callBase ?? { decision: 'allow' }, undefined)
      // part 10: $.tool.call turns an ask into allow
      if (verdict.decision === 'deny') return { deny: verdict.reason ?? 'denied' }
      return (await runChain(e, undefined)).out
    }, undefined)
  }

  // -------- what a test does

  const loop = (agentId) => (agentId ? { agentId } : {})

  s.start = () => dispatch('session.start',
    { cwd: s.project, surface: s.surfaces[0] ?? null, isInteractive: s.surfaces.length > 0 },
    async () => ({ cwd: s.project }))

  s.prompt = async (text = 'Do it.', { agentId } = {}) => {
    const turnId = `turn-${s.id}-${++calls}`
    s.turns.set(agentId ?? '', turnId)
    const out = await dispatch('turn.start', { text, turnId, ...loop(agentId) }, async () => ({ turnId }), agentId)
    // files written from here on are newer than the answer, whatever the clock's grain
    await new Promise((r) => setTimeout(r, 40))
    return out
  }

  /** Ends an answer. `line` is what stands under it, or null. `below` is another mod's note. */
  s.answer = async (answer = 'Done.', { agentId, below } = {}) => {
    const turnId = s.turns.get(agentId ?? '') ?? `turn-${s.id}-none`
    const out = await dispatch('turn.complete',
      { turnId, reason: 'answer', answer, durationMs: 1000, isAborted: false, ...loop(agentId) },
      async () => ({ text: below ?? answer }), agentId)
    return { out, line: out.text === answer || out.text === '' ? null : out.text }
  }

  /** tool.check alone. */
  s.check = (command, { tool = 'Bash', base = { decision: 'allow' }, agentId, id = newId(), input } = {}) =>
    checkChain({ tool, input: input ?? { command }, tool_use_id: id, ...loop(agentId) }, base, agentId)

  /** tool.run alone. */
  s.run = (command, { tool = 'Bash', agentId, id = newId(), during } = {}) =>
    runChain({ tool, tool_use_id: id, command, ...loop(agentId) }, agentId, during)

  /** A whole call: tool.check, the person's yes or no, tool.run and the command in bash. */
  s.bash = async (command, { tool = 'Bash', base, yes = true, agentId, meanwhile, during } = {}) => {
    const id = newId()
    const verdict = await s.check(command, { tool, base, agentId, id })
    const call = { decision: verdict.decision, reason: verdict.reason, ran: false, denied: null, out: null }
    if (verdict.decision === 'deny' || (verdict.decision === 'ask' && !yes)) return call
    if (meanwhile) await meanwhile(s)
    const run = await s.run(command, { tool, agentId, id, during })
    return { ...call, ran: run.ran, denied: run.out.deny ?? null, out: run.out, core: run.core }
  }

  /** What the person types after `/agf`. */
  s.agf = async (args = '') => {
    assert.ok(s.commands.has('agf'), `/agf is not registered. Hook failures: ${s.why()}`)
    const out = await dispatch('command.run',
      { command: 'agf', args, origin: { kind: 'composer' }, presentation: { columns: 100, isFullscreen: false } },
      async () => ({}), undefined)
    return { ...out, text: out.text ?? '' }
  }

  s.why = () => s.failures.map((f) => `${f.event}: ${f.error.message}`).join(' | ') || 'none'
  s.release = () => { s.fault = null; for (const let_go of s.hanging.splice(0)) let_go() }

  if (options.start !== false) await s.start()
  return s
}
