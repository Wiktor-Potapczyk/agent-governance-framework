// Connects AGF to Claude Code. What happens at each event stands in src/session.js.
import { createModHost, findPlaces } from '../src/host-mod.js'
import { isWorthALook } from '../src/judge.js'
import { Session } from '../src/session.js'

const SHELLS = { tool: ['Bash', 'Monitor'] } // both carry a Bash command
const EDITORS = { tool: ['Write', 'Edit', 'NotebookEdit'] }
const COMMAND = {
  name: 'agf',
  description: 'Show what AGF kept, bring it back, or check that AGF works',
  argumentHint: '[undo [number] | check]',
  immediate: true, // people want an undo most while Claude is still at work
}

/** The calls for which Claude Code may run ordinary hooks now. */
const underWay = new Set()
const session = new Session()
let places = null

async function hostOf($) {
  places ??= await findPlaces($)
  return createModHost($, places)
}

async function momentOf($) {
  const [cwd, project, id, now] = await Promise.all([$.session.cwd(), $.session.root(), $.session.id(), $.clock.now()])
  return { cwd, project, session: id, now }
}

/** hooks/backup.sh lets no risky command through while this is 0: then nobody looks after the call. */
async function mark($) {
  await $.env.set('AGF_CALLS', String(underWay.size))
}

/** An answer begins. The variable tells hooks/backup.sh that AGF runs in this session. */
async function begin($) {
  const moment = await momentOf($)
  session.begin(moment.now)
  await $.env.set('AGF_ALIVE', moment.session)
}

async function tidy($) {
  await session.tidy(await $.clock.now(), await hostOf($))
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await mark($)
    await begin($)
    await $.command.register(COMMAND)
    tidy($).catch(() => {}) // the session does not wait for it
    return result
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    if (e.agentId) session.answerOf(e.agentId)
    else await begin($)
    return next(e)
  }).catch(($, e, next) => next(e))

  // the ordinary hooks run between this event and `tool.check`
  on('tool.call', SHELLS, async ($, e, next) => {
    underWay.add(e.tool_use_id)
    try {
      await mark($)
      return await next(e)
    } finally {
      if (underWay.delete(e.tool_use_id)) await mark($).catch(() => {})
    }
  }).catch(($, e, next) => next(e))

  on('tool.check', SHELLS, async ($, e, next) => {
    if (underWay.delete(e.tool_use_id)) await mark($)
    const below = await next(e)
    const { command } = e.input
    if (below.decision === 'deny' || !command) return below
    if (e.tool_use_id) session.count(command)
    if (!isWorthALook(command)) return below
    const { answer, text } = await session.check({ id: e.tool_use_id, command, ...await momentOf($) }, await hostOf($))
    if (answer === 'ask') {
      // the dialog leaves our reason out when Claude Code would have asked anyway
      if (below.decision === 'ask' && e.tool_use_id) $.ui.log(text)
      return { decision: 'ask', reason: text }
    }
    if (answer === 'rewrite') return { decision: 'deny', reason: text }
    return below
  }).catch(async ($, e, next) => ({
    decision: 'deny', reason: `AGF could not check this command, so it did not run: ${next.error?.message}`,
  }))

  on('tool.run', SHELLS, async ($, e, next) => {
    const { command, tool_use_id: id, agentId } = e
    const host = await hostOf($)
    session.starts()
    if (command && isWorthALook(command)) {
      const problem = await session.prepare({ id, agentId, command, ...await momentOf($) }, host)
      if (problem) return { deny: problem }
    }
    const from = Date.now()
    try {
      return await next(e)
    } finally {
      await session.ends({ id, from, to: Date.now() }, host).catch(() => {}) // the command has run in any case
    }
  }).catch(($, e, next) => (next.called ? next(e) : {
    deny: `AGF could not check this command, so it did not run: ${next.error?.message}`,
  }))

  // these can be undone with /rewind; AGF only notes them, to tell Claude's files from those of a person
  on('tool.run', EDITORS, async ($, e, next) => {
    const [host, path] = [await hostOf($), e.file_path ?? e.notebook_path]
    const isNew = await host.stat(path) === null
    session.starts()
    const from = Date.now()
    try {
      return await next(e)
    } finally {
      const made = isNew ? await host.real(path).catch(() => null) : null
      session.edited({ made, agentId: e.agentId, from, to: Date.now() }, host)
    }
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const below = await next(e)
    if (e.agentId || !session.hasNews) return below
    const watching = await $.session.surfaces()
    const line = watching.length ? await session.line(await momentOf($), await hostOf($)) : null
    if (!line) return below
    return { text: below.text === e.answer ? line : `${below.text}\n${line}` }
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'agf' }, async ($, e) => {
    const { version } = await $.session.version()
    const tools = {
      version,
      run: command => $.tool.call({ tool: 'Bash', command, description: 'Check that AGF can undo this' }),
      ask: command => $.tool.check({ tool: 'Bash', input: { command } }),
    }
    return session.answer(e.args, await momentOf($), tools, await hostOf($))
  }).catch(async ($, e, next) => ({ text: `AGF could not do that: ${next.error?.message}`, exitCode: 1 }))
}
