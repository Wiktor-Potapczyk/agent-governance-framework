// File system, git and environment for plain Node. The tests use it.
// host-mod.js offers the same to a Claude Code mod.
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

const slashes = file => file.replace(/\\/g, '/')
const kindOf = entry =>
  entry.isSymbolicLink() ? 'link' : entry.isDirectory() ? 'folder' : entry.isFile() ? 'file' : 'other'

export function createNodeHost({ dataDir, home, temp = [], env = {}, limits = {} }) {
  const folders = temp.map(slashes)
  const temporary = folders[0] ? { TMPDIR: folders[0], TMP: folders[0], TEMP: folders[0] } : {}
  return {
    platform: process.platform,
    dataDir: slashes(dataDir),
    home: slashes(home),
    temp: folders,
    limits: { files: 5000, bytes: 200_000_000, ...limits },
    variables: { HOME: slashes(home), ...temporary, ...env },

    /** What stands at a path. Links are not followed. Null when nothing is there. */
    async stat(file) {
      try {
        const found = await fs.lstat(file)
        return { kind: kindOf(found), size: found.size, time: found.mtimeMs }
      } catch {
        return null
      }
    },

    async list(folder) {
      try {
        const entries = await fs.readdir(folder, { withFileTypes: true })
        return entries.map(entry => ({ name: entry.name, kind: kindOf(entry) }))
      } catch {
        return []
      }
    },

    /** The path without links, as the file system spells it. Null when nothing is there. */
    async real(file) {
      try {
        return slashes(await fs.realpath(file))
      } catch {
        return null
      }
    },

    read: file => fs.readFile(file, 'utf8'),

    async write(file, text) {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, text)
    },

    /** Moves a file in one step. */
    rename: (from, to) => fs.rename(from, to),

    remove: file => fs.rm(file, { recursive: true, force: true }),

    /** Runs a program without a shell. Rejects only when it cannot start or takes too long. */
    run(argv, { cwd, env: more = {}, input = '' } = {}) {
      return new Promise((resolve, reject) => {
        const options = { cwd, env: { ...process.env, ...more }, maxBuffer: 1 << 30, timeout: 60_000, windowsHide: true }
        const child = execFile(argv[0], argv.slice(1), options, (error, out, err) => {
          if (error && typeof error.code !== 'number') reject(error)
          else resolve({ code: error?.code ?? 0, out, err })
        })
        child.stdin.on('error', () => {}) // the program may stop reading early
        child.stdin.end(input)
      })
    },
  }
}
