// The same host as host-node.js, made of what Claude Code gives a mod.
import { TooMuch, emptyStore } from './disk.js'

const LIMITS = { files: 5000, bytes: 200_000_000 }
const KINDS = { file: 'file', dir: 'folder', other: 'other' }
/** Errors that mean: nothing stands there. After any other one AGF does not know. */
const NOTHING = /\b(ENOENT|ENOTDIR|ENAMETOOLONG|EINVAL|ELOOP)\b/

const slashes = path => path.replace(/\\/g, '/')
const kindOf = ({ kind, isLink }) => (isLink ? 'link' : KINDS[kind])

/** The full path first: a session can change PATH, and then the bare name is not found. */
async function isMac($) {
  const { stdout } = await $.process.run(['/usr/bin/uname']).catch(() => $.process.run(['uname']))
  return stdout.trim() === 'Darwin'
}

/** What stays the same while Claude Code runs: the system, the folders, and variables that commands name. */
export async function findPlaces($) {
  const [{ CLAUDE_PLUGIN_DATA: data }, ...values] = await Promise.all([
    $.process.hookEnv(), $.env.get('HOME'), $.env.get('USERPROFILE'),
    $.env.get('TMPDIR'), $.env.get('TMP'), $.env.get('TEMP'), $.env.get('APPDATA'), $.env.get('LOCALAPPDATA'),
    $.env.get('XDG_CONFIG_HOME'), $.env.get('XDG_DATA_HOME'), $.env.get('XDG_CACHE_HOME'), $.env.get('XDG_STATE_HOME'),
  ])
  const names = ['HOME', 'USERPROFILE', 'TMPDIR', 'TMP', 'TEMP', 'APPDATA', 'LOCALAPPDATA',
    'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME']
  const variables = Object.fromEntries(names.map((name, at) => [name, values[at] && slashes(values[at])]).filter(([, value]) => value))
  const isWindows = /^(?:[A-Za-z]:|\\\\)/.test(data)
  const { HOME, USERPROFILE, TMPDIR, TMP, TEMP } = variables
  const temp = isWindows ? [TMP, TEMP] : [TMPDIR, '/tmp', '/var/tmp']
  return {
    platform: isWindows ? 'win32' : await isMac($) ? 'darwin' : 'linux',
    dataDir: slashes(data),
    home: HOME ?? USERPROFILE,
    temp: [...new Set(temp.filter(Boolean))],
    limits: LIMITS,
    variables: { HOME: HOME ?? USERPROFILE, ...variables },
  }
}

export function createModHost($, places) {
  const host = {
    ...places,

    async stat(file) {
      try {
        const found = await $.fs.stat(file)
        return { kind: kindOf(found), size: found.size, time: found.mtimeMs }
      } catch (error) {
        return nothing(error, null)
      }
    },

    async list(folder) {
      try {
        return (await $.fs.list(folder)).map(entry => ({ name: entry.name, kind: kindOf(entry) }))
      } catch (error) {
        return nothing(error, [])
      }
    },

    async real(file) {
      try {
        const { realPath, mtimeMs } = await $.fs.stat(file, { resolve: true })
        if (!realPath && !mtimeMs) throw new Error(`Claude Code does not let AGF look at ${file}`)
        return realPath ? slashes(realPath) : null
      } catch (error) {
        return nothing(error, null)
      }
    },

    read: file => $.fs.read(file),
    write: (file, text) => $.fs.write(file, text),
    rename: (from, to) => $.fs.rename(from, to),

    /** One git process deletes a whole folder faster than one call for each file. */
    async remove(folder) {
      const cut = folder.lastIndexOf('/')
      const [parent, name] = [folder.slice(0, cut), folder.slice(cut + 1)]
      const argv = ['git', '--literal-pathspecs', '-C', parent, `--git-dir=${await emptyStore(host)}`, `--work-tree=${parent}`,
        'clean', '-ffdxq', '--', name]
      const { code, err } = await host.run(argv)
      if (code) throw new Error(err.trim())
    },

    async run(argv, { cwd, env = {}, input = '' } = {}) {
      const options = { env, stdin: input, timeoutMs: 60_000, ...(cwd && { cwd }) }
      const { exitCode, stdout, stderr, isStdoutTruncated } = await $.process.run(argv, options).catch(error => {
        throw /\bENOENT\b/.test(error?.message) ? new Error(`AGF needs ${argv[0]}, and this machine does not seem to have it`) : error
      })
      if (isStdoutTruncated) throw new TooMuch(`${argv[0]} printed too much`)
      return { code: exitCode, out: stdout, err: stderr }
    },
  }
  return host
}

function nothing(error, answer) {
  if (NOTHING.test(error?.message)) return answer
  throw error
}
