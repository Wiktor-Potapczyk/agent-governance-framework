// How findPlaces in src/host-mod.js gets the name of the system, on machines that are made up here. So these cases
// run on every system, and they do not depend on when in a session the name is asked for.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { findPlaces } from '../src/host-mod.js'

/**
 * What Claude Code offers, on a machine without Windows that has these programs and this PATH. A program named with
 * a folder starts when it is there; a bare name only when a folder of PATH has it.
 */
function machine({ programs, path, says = 'Linux' }) {
  const missing = (call) => new Error(`${call} failed: ENOENT`)
  return {
    env: { get: async (name) => ({ HOME: '/home/someone', PATH: path })[name] },
    fs: {
      stat: async (file) => {
        if (!programs.includes(file)) throw missing(`$.fs.stat(${file})`)
        return { kind: 'file', size: 1, mtimeMs: 1, isLink: false }
      },
      exists: async (file) => programs.includes(file),
    },
    process: {
      hookEnv: async () => ({ CLAUDE_PLUGIN_DATA: '/home/someone/data' }),
      run: async ([name], { env = {} } = {}) => {
        const folders = (env.PATH ?? path).split(':').filter(Boolean)
        const files = name.includes('/') ? [name] : folders.map((folder) => `${folder}/${name}`)
        const found = files.find((file) => programs.includes(file))
        if (!found) throw new Error(`$.process.run(${name}) failed: spawn ${name} ENOENT`)
        assert.match(found, /\/uname$/, 'another program than uname was started')
        return { exitCode: 0, stdout: `${says}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
      },
    },
  }
}

const platformOf = async (options) => (await findPlaces(machine(options))).platform

describe('the name of the system', () => {
  for (const [says, platform] of [['Linux', 'linux'], ['Darwin', 'darwin']]) {
    test(`PATH holds no program, /usr/bin/uname is there: ${platform}`, async () => {
      assert.equal(await platformOf({ programs: ['/usr/bin/uname'], path: '/tmp/empty', says }), platform)
    })

    test(`uname is only in a folder of PATH: ${platform}`, async () => {
      assert.equal(await platformOf({ programs: ['/usr/local/bin/uname'], path: '/usr/local/bin', says }), platform)
    })
  }

  test('no uname can be started: no name is made up, so the command does not run', async () => {
    await assert.rejects(platformOf({ programs: [], path: '/tmp/empty' }), /uname/)
  })
})
