// What Claude did in this session: which files it made itself, and when it was at work. What an answer made and
// deleted again is no loss for the user, and what Claude left in the place of a file may go when that one comes back.
import { Paths } from './paths.js'

const SLACK = 50 // milliseconds by which the time of a file can differ from that of the command that wrote it
const LONG = 10_000 // during a longer command a person can also have saved a file
const MOST_RUNS = 5000

export class Traces {
  #places = new Map() // key of a path -> what is known about everything there: { path, n, turn, isOwn }
  #runs = [] // [start, end] of every command and every edit
  #count = 0

  constructor(host) { this.paths = new Paths(host) }

  /** Notes what a command made and moved: see nothingSeen in losses.js. `turn`: when its answer began. */
  note({ made, away }, turn) {
    for (const path of made) this.#set(path, turn, true)
    for (const { from, to, isTemporary } of away) {
      const inner = [...this.#places.values()].filter(({ path }) => this.paths.below(path, from))
      this.#set(to, turn, isTemporary || this.#isMade(from, turn))
      for (const one of inner) this.#set([to, ...this.paths.steps(one.path, from)].join('/'), one.turn, one.isOwn)
    }
  }

  #set(path, turn, isOwn) { this.#places.set(this.paths.key(path), { path, n: ++this.#count, turn, isOwn }) }

  /** Did Claude make what stands here, or a folder around it, in this answer? The newest note counts. */
  #isMade(path, turn) {
    let last = null
    for (let at = path; ; at = this.paths.parent(at)) {
      const one = this.#places.get(this.paths.key(at))
      if (one && !(last?.n > one.n)) last = one
      if (this.paths.isRoot(at)) return Boolean(last?.isOwn) && last.turn === turn
    }
  }

  /** Places to which Claude moved something of the user. */
  get moved() { return [...this.#places.values()].filter(({ isOwn }) => !isOwn).map(({ path }) => path) }

  ran(from, to) {
    this.#runs.push([from, to])
    if (this.#runs.length > MOST_RUNS) this.#runs.shift()
  }

  #isDuring(time, runs) { return runs.some(([from, to]) => time >= from - SLACK && time <= to + SLACK) }

  /** Did Claude make this file in this answer, and has nobody else changed it since? */
  isOwn(path, time, turn) { return this.#isMade(path, turn) && (time < turn || this.#isDuring(time, this.#runs)) }

  /** Was Claude at work when this file was written, and most likely nobody else? */
  isWork(time) { return this.#isDuring(time, this.#runs.filter(([from, to]) => to - from < LONG)) }
}
