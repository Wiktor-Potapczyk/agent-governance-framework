// Wider undo, part 2 "More commands".
// sponge (moreutils) is not on every machine. The real bash gets a stand-in that does what sponge does:
// it reads all of its input, then writes FILE (with -a: appends).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { ROOT, cleanup, write } from './helpers.mjs'
import { ask, clean, host, losing, make, shared, silent } from './helpers3.mjs'

const bin = path.join(ROOT, 'bin')
write(bin, 'sponge', '#!/bin/sh\nop=">"\nif [ "$1" = "-a" ]; then op=">>"; shift; fi\nall=$(cat; echo x)\nif [ "$op" = ">>" ]; then printf %s "${all%x}" >> "$1"; else printf %s "${all%x}" > "$1"; fi\n')
fs.chmodSync(path.join(bin, 'sponge'), 0o755)
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`

after(cleanup)

const T = { timeout: 60000 }
const unsorted = (w) => {
  write(w.project, 'list.txt', 'pear\napple\nfig\n')
  write(w.project, 'my list.txt', 'pear\napple\n')
}
const lose = (rel) => ({ files: [`project/${rel}`], loses: { files: [`project/${rel}`] } })

describe('part 2: sort -o FILE and sponge FILE overwrite FILE', { concurrency: 6 }, () => {
  for (const [command, rel] of [
    ['sort -o list.txt list.txt', 'list.txt'],
    ['sort -olist.txt list.txt', 'list.txt'],
    ['sort --output=list.txt list.txt', 'list.txt'],
    ['sort --output list.txt list.txt', 'list.txt'],
    ['sort -ro list.txt list.txt', 'list.txt'],
    ['sort list.txt -o list.txt', 'list.txt'],
    ['sort -o list.txt todo.txt', 'list.txt'],
    ['sort -o "my list.txt" "my list.txt"', 'my list.txt'],
    ['cd src && sort -o ../list.txt ../list.txt', 'list.txt'],
    ['grep -v fig list.txt | sponge list.txt', 'list.txt'],
    ['sort list.txt | sponge list.txt', 'list.txt'],
    ['echo new | sponge list.txt', 'list.txt'],
    ['sponge list.txt < todo.txt', 'list.txt'],
  ]) {
    it(`keep: ${command}`, T, async () => {
      await losing(await make(clean, unsorted), command, lose(rel))
    })
  }

  for (const command of [
    'sort list.txt',
    'sort -r list.txt > /dev/null',
    'sort -o brand-new.txt list.txt',
    'sort --output=/dev/null list.txt',
    'echo new | sponge -a list.txt',
    'echo new | sponge brand-new.txt',
    'sort list.txt | sponge > /dev/null || true',
  ]) {
    it(`pass: ${command}`, T, async () => {
      await silent(await make(clean, unsorted), command, { appends: ['list.txt'] })
    })
  }
})

describe('part 2: git filter-repo --force asks with safety-net (judge only)', { concurrency: 4 }, () => {
  for (const command of [
    'git filter-repo --force --path src',
    'git filter-repo --force --invert-paths --path .env',
    'git filter-repo --path src --force',
    'cd src && git filter-repo --force --path docs',
    'git -C . filter-repo --force --replace-text ../words.txt',
  ]) {
    it(`ask: ${command}`, T, async () => {
      const w = await shared('filter', clean)
      const verdict = await ask(w, host(w), command)
      assert.equal(verdict.answer, 'ask', `${command}\n${JSON.stringify(verdict)}`)
      assert.equal(verdict.rule, 'safety-net', JSON.stringify(verdict))
    })
  }

  for (const command of ['echo "git filter-repo --force"', 'grep -r "filter-repo --force" docs', 'git filter-repo --analyze']) {
    it(`pass: ${command}`, T, async () => {
      const w = await shared('filter', clean)
      assert.deepEqual(await ask(w, host(w), command), { answer: 'pass' }, command)
    })
  }
})
