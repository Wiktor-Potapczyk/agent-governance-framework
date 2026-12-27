// What AGF remembers while a session runs, and what it does at each event.
// It knows nothing about Claude Code: hooks/register.js hands it a host and the moment of each event,
// { cwd, project, session, now }.
import { selfCheck } from './check.js'
import { emptyStore } from './disk.js'
import { judge } from './judge.js'
import { bringBackAll, expire, forget, keep, kept, missing, noteLeft } from './keep.js'
import { nothingSeen } from './losses.js'
import { Paths } from './paths.js'
import * as say from './report.js'
import { Traces } from './traces.js'

const TIDY_AFTER = 200_000_000 // bytes of new copies
const AT_ONCE = 4 // sets that git compares with the disk at the same time
const SCRATCH = 'agf-check-'
const FRESH = 1000 // milliseconds in which the first look at a command still holds

export class Session {
  #began = 0 // when the current answer began
  #agents = new Map() // subagent -> when the answer began in which it first started
  #looked = 0
  #starts = 0 // commands that ran
  #latest = null // the last look at a command: { id, command, cwd, now, starts, verdict, seen }
  #asked = new Map() // call -> the command and the reasons of AGF's question
  #running = new Map() // call -> what AGF knows about a command that runs: { seen, turn, set }
  #traces = null
  #fresh = [] // the sets of copies since the last line
  #shown = null // the ids that the last list numbered
  #bytes = 0 // the size of the copies since the last tidying

  /** An answer begins. */
  begin(now) { this.#began = now }

  /** When the answer began to which a command belongs. A subagent stays with the one in which it first started. */
  answerOf(agentId) {
    if (!agentId) return this.#began
    if (!this.#agents.has(agentId)) this.#agents.set(agentId, this.#began)
    return this.#agents.get(agentId)
  }

  count(command) { if (!command.includes(SCRATCH)) this.#looked++ }

  /** A command or an edit starts, also a harmless one. It can change files, so earlier looks no longer hold. */
  starts() { this.#starts++ }

  /** The command has ended. `from` and `to`: when it ran. */
  async ends({ id, from, to }, host) {
    const { seen, turn, set } = this.#running.get(id) ?? {}
    this.#running.delete(id)
    const traces = this.#tracesOf(host)
    traces.ran(from, to)
    if (seen) traces.note(seen, turn)
    if (set) await noteLeft(set, host)
  }

  /** Claude has written a file with one of its own tools. `made`: its path when nothing stood there before, or null. */
  edited({ made, agentId, from, to }, host) {
    const traces = this.#tracesOf(host)
    traces.ran(from, to)
    if (made) traces.note({ made: [made], away: [] }, this.answerOf(agentId))
  }

  #tracesOf(host) { return (this.#traces ??= new Traces(host)) }

  // --- one command ---

  /** At the permission check. Returns the verdict. `id` names the call; a mere question has none. */
  async check({ id, command, cwd, project, now }, host) {
    this.#began ||= now // AGF came in the middle of an answer
    const starts = this.#starts
    const { verdict, seen } = await this.#look({ command, cwd, project }, host)
    if (id) this.#latest = { id, command, cwd, now, starts, verdict, seen }
    if (id && verdict.answer === 'ask') this.#asked.set(id, { command, rules: verdict.rules })
    return verdict
  }

  async #look({ command, cwd, project }, host) {
    const seen = { ...nothingSeen(), moved: this.#tracesOf(host).moved }
    return { verdict: await judge({ tool: 'Bash', command, cwd, project }, host, seen), seen }
  }

  /** The first look at a command, when nothing can have changed since then. */
  #firstLook({ id, command, cwd, now }) {
    const first = this.#latest
    const holds = first && first.id === id && first.command === command && first.cwd === cwd
      && now - first.now < FRESH && this.#starts === first.starts + 1 // its own start
    return holds ? first : null
  }

  /** Right before the command runs. Keeps the copies. Returns why the command must not run, or null. */
  async prepare({ id, agentId, command, cwd, project, session, now }, host) {
    const asked = this.#asked.get(id)
    this.#asked.delete(id)
    let first = this.#firstLook({ id, command, cwd, now })
    for (let again = true; ; again = false) {
      // files can change while a person decides, so the first look is seldom good enough
      const { verdict, seen } = first ?? await this.#look({ command, cwd, project }, host)
      first = null
      const { answer, rules, text } = verdict
      const turn = this.answerOf(agentId)
      const isReady = set => { this.#running.set(id, { seen, turn, set }); return null }
      if (answer === 'pass') return isReady(null)
      // a yes counts for the reasons that the question named, and for no other
      const isAllowed = answer === 'keep' || (answer === 'ask' && asked?.command === command && rules.every(rule => asked.rules.includes(rule)))
      if (!isAllowed) return `${text} Nobody was asked about that yet, so run the command again if you still need it.`
      if (!verdict.files.length && !verdict.refs.length) return isReady(null)
      try {
        const own = [...verdict.files, ...verdict.also].map((path, n) => this.#tracesOf(host).isOwn(path, verdict.times[n], turn))
        const set = await keep(verdict, { command, cwd, at: now, project, session, turn, own }, host)
        this.#add(set, now, host)
        return isReady(set)
      } catch (error) {
        // a file can vanish between the look and the copy
        if (!again) return `AGF could not keep a copy, so the command did not run: ${error.message}`
      }
    }
  }

  #add(set, now, host) {
    this.#fresh.push(set)
    this.#bytes += set.bytes
    if (this.#bytes < TIDY_AFTER) return
    this.#bytes = 0
    this.tidy(now, host).catch(() => {}) // the command does not wait for it
  }

  /** Deletes old copies, and prepares what the first command would have to wait for. */
  async tidy(now, host) {
    await emptyStore(host)
    await expire(now, host)
  }

  // --- the end of an answer ---

  /** Is there anything that the line under an answer could be about? */
  get hasNews() { return this.#fresh.length > 0 }

  /** The line under an answer, or null: which old files, branches and stashes are gone or different now. */
  async line({ project }, host) {
    const sets = [...this.#fresh]
    const lost = await inTurns(sets, set => missing(set, host))
    this.#fresh = this.#fresh.filter(set => !sets.includes(set))
    const losses = { files: [...new Set(lost.flatMap(({ files }) => files))], refs: lost.flatMap(({ refs }) => refs) }
    if (!losses.files.length && !losses.refs.length) return null
    return say.line(losses, await shortener(project, host))
  }

  // --- /agf ---

  /** Answers what a person typed after /agf. `tools` reaches Claude Code: see selfCheck. */
  async answer(args, moment, tools, host) {
    const text = args.trim()
    const number = /^undo\s+(\d+)$/.exec(text)?.[1]
    if (text === '') return { text: await this.#list(moment, host) }
    if (text === 'undo') return { text: await this.#undoAnswer(moment, host) }
    if (number) return { text: await this.#undoNumber(Number(number), moment, host) }
    if (text === 'check') return this.#check(moment, tools, host)
    return { text: say.HELP }
  }

  /** The sets of this project from every session, and how many belong to other projects. */
  async #sets(project, host) {
    const [paths, all] = [new Paths(host), await kept(host)]
    const sets = all.filter(set => paths.same(paths.absolute(set.project, '/'), paths.absolute(project, '/')))
    return { sets, others: all.length - sets.length }
  }

  async #list({ project, now }, host) {
    const { sets, others } = await this.#sets(project, host)
    this.#shown = sets.map(({ id }) => id)
    return say.list({ looked: this.#looked, sets, others, now })
  }

  /** Brings back what the newest answer in this session destroyed that still misses something. */
  async #undoAnswer(moment, host) {
    const { project, session, now } = moment
    const sets = (await kept(host)).filter(set => set.session === session && !set.isBack && !set.undid)
    const answers = [...new Set(sets.map(({ turn }) => turn))].sort((a, b) => b - a)
    for (const turn of answers) {
      const own = sets.filter(set => set.turn === turn)
      const lost = await inTurns(own, set => missing(set, host))
      const going = own.filter((_, at) => lost[at].files.length || lost[at].refs.length)
      // the oldest set holds what stood there before the answer, so it goes first
      if (going.length) return this.#bringBack(this.#wanted(going.reverse(), host), say.fromAnswer(turn, now), moment, host)
    }
    const all = (await this.#sets(project, host)).sets
    const last = all.find(set => set.session !== session && !set.isBack && !set.undid)
    this.#shown ??= last ? all.map(({ id }) => id) : null
    return say.nothingLeft(last, last && this.#shown.indexOf(last.id) + 1, now)
  }

  /**
   * What a person misses of these sets. That leaves out what Claude made itself, and of a file that went more than once
   * also what Claude had made of it in between.
   */
  #wanted(sets, host) {
    const { paths } = this.#tracesOf(host)
    const earlier = new Set()
    return sets.map(facts => ({ facts, only: [...facts.files, ...facts.also].filter((path, n) => {
      const key = paths.key(path)
      const isBetween = earlier.has(key) && this.#traces.isWork(facts.times[n])
      earlier.add(key)
      return !facts.own[n] && !isBetween
    }) }))
  }

  /** The number counts in the list that the person saw last. */
  async #undoNumber(number, moment, host) {
    const { sets } = await this.#sets(moment.project, host)
    const id = (this.#shown ?? sets.map(set => set.id))[number - 1]
    const facts = sets.find(one => one.id === id)
    if (!facts) return say.noSuchNumber(number)
    return this.#bringBack([{ facts, only: null }], say.fromCommand(facts, moment.now), moment, host)
  }

  async #bringBack(wanted, from, { cwd, project, session, now }, host) {
    const isWork = time => this.#tracesOf(host).isWork(time)
    const about = { command: '/agf undo', cwd, at: now, project, session, turn: this.#began, isWork }
    const { results, replaced } = await bringBackAll(wanted, host, about)
    // a new number comes after those that the person has seen, so that these stay
    if (replaced && this.#shown) this.#shown.push(replaced.id)
    else if (replaced) this.#shown = (await this.#sets(project, host)).sets.map(({ id }) => id)
    return say.undone(from, results, replaced && this.#shown.indexOf(replaced.id) + 1, await shortener(project, host))
  }

  async #check({ project, now }, tools, host) {
    const scratch = `${host.dataDir}/${SCRATCH}${now.toString(36)}`
    const setOf = command => this.#fresh.find(set => set.command === command)
    try {
      return await selfCheck({ scratch, project, setOf, ...tools }, host)
    } finally {
      const own = this.#fresh.filter(({ command }) => command.includes(scratch))
      this.#fresh = this.#fresh.filter(set => !own.includes(set))
      await forget(own, host)
      await host.remove(scratch)
    }
  }
}

/** Makes paths short for people. The copies carry true paths, so the project needs its true path too. */
async function shortener(project, host) {
  const paths = new Paths(host)
  const top = await host.real(project) ?? paths.absolute(project, '/')
  return path => paths.relative(path, top)
}

/** Does the work for every item, a few at a time. */
async function inTurns(items, work) {
  const results = []
  for (let at = 0; at < items.length; at += AT_ONCE) results.push(...await Promise.all(items.slice(at, at + AT_ONCE).map(work)))
  return results
}
