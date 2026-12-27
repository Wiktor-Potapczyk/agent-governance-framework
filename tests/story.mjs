// Small tools for the wiring stories: a world whose files are old, and looks at the disk.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { claude } from './claude.mjs'
import { makeWorld, walk } from './helpers.mjs'

const HOUR = 3600_000

export function age(dir, ms = HOUR) {
  const then = new Date(Date.now() - ms)
  for (const file of walk(dir)) fs.utimesSync(file, then, then)
}

/** A scratch world in which every file is an hour old, and a session in it. */
export async function scene(options = {}) {
  const w = await makeWorld()
  age(w.dir)
  const s = await claude(w, options)
  return { w, s }
}

export function put(w, rel, content, { old = true } = {}) {
  const file = path.join(w.project, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  if (old) {
    const then = new Date(Date.now() - HOUR)
    fs.utimesSync(file, then, then)
  }
  return file
}

export const at = (w, rel) => path.join(w.project, rel)
export const there = (w, rel) => fs.existsSync(at(w, rel))
export const bytes = (w, rel) => fs.readFileSync(at(w, rel))
export const text = (w, rel) => fs.readFileSync(at(w, rel), 'utf8')

/** The content of every file below a folder of the project. */
export function snapshot(w, rel = '.') {
  const root = at(w, rel)
  return Object.fromEntries(walk(root).map((p) => [path.relative(root, p).replace(/\\/g, '/'), fs.readFileSync(p).toString('base64')]))
}

/** Every file that ends below a folder and holds exactly this content. */
export const holders = (w, content) =>
  walk(w.project).filter((p) => fs.readFileSync(p).equals(Buffer.from(content)))

export const lines = (t) => String(t).split('\n')

/** The number stands alone in the text: not part of a name, a time or a version. */
export const hasNumber = (t, n) => new RegExp(`(^|[^\\w.:-])${n}($|[^\\w.:-]|[.:](\\s|$))`).test(String(t))

/** A whole answer: one prompt, the commands (each must run), the end. */
export async function answer(s, ...commands) {
  await s.prompt()
  for (const command of commands) {
    const call = await s.bash(command)
    assert.ok(call.ran, `"${command}" did not run: ${call.decision} ${call.reason ?? ''} ${call.denied ?? ''}. Hook failures: ${s.why()}`)
  }
  return s.answer()
}

/** AGF asked only for calls that part 10 lists. */
export function onlyListed(s) {
  assert.deepEqual(s.unlisted, [], 'AGF used calls that part 10 does not list')
}
