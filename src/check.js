// /agf check: does AGF really work on this machine?
// Four commands destroy something in a scratch folder, and AGF has to bring it back. Four more only go
// through the permission check, so none of them runs.
import { bringBack } from './keep.js'

// what a careless copy would change: the line ending, the letters, the missing end of the last line
const CONTENT = 'AGF check\r\n\u017c\u00f3\u0142\u0107 \u6587\u5b57\nthe last line has no end'
const BRANCH = 'refs/heads/agf-check'
const AS_AGF = ['-c', 'user.name=AGF', '-c', 'user.email=agf@localhost', '-c', 'commit.gpgSign=false']

const quote = path => `'${path.replaceAll("'", String.raw`'\''`)}'`

/**
 * `scratch`  a folder that does not exist yet
 * `run`      sends a command through Claude Code's Bash tool: { deny } or what the tool returned
 * `ask`      sends a command to the permission check only: { decision, reason }
 * `setOf`    finds the copies that AGF made for a command
 */
export async function selfCheck({ scratch, project, run, ask, setOf, version }, host) {
  const git = async (...args) => {
    const { code, out, err } = await host.run(['git', '-C', scratch, ...args])
    if (code) throw new Error(err.trim() || `git ${args[0]} failed`)
    return out.trim()
  }

  /** What stands at a place: the content of a file, the commit of a branch, or null. */
  const look = place => (place === BRANCH ? git('rev-parse', '--verify', '-q', BRANCH) : host.read(place)).catch(() => null)

  /** Returns what went wrong, or null. */
  async function destroy({ command, places }) {
    const before = await Promise.all(places.map(look))
    const { deny } = await run(command)
    if (deny) return `the command was refused: ${deny}`
    if ((await Promise.all(places.map(look))).some((now, at) => now === before[at])) return 'the command destroyed nothing'
    const set = setOf(command)
    if (!set) return 'AGF kept no copy'
    const { beside } = await bringBack(set.id, host)
    const now = await Promise.all(places.map(place => look(beside.find(({ path }) => path === place)?.as ?? place)))
    return now.every((content, at) => content === before[at]) ? null : 'what came back is not the same'
  }

  async function question({ command, isHarmless }) {
    const { decision, reason = '' } = await ask(command)
    const isOurs = decision !== 'allow' && /\bAGF\b/.test(reason)
    if (isHarmless) return isOurs ? `AGF objected: ${reason}` : null
    return isOurs || decision === 'deny' ? null : 'AGF did not object'
  }

  const at = await setUp(scratch, git, host)
  const folder = quote(at)
  const samples = [
    { name: 'a deleted folder comes back (rm -rf)', test: destroy, command: `rm -rf ${quote(`${at}/notes`)}`, places: [`${at}/notes/one.txt`, `${at}/notes/more/two.txt`] },
    { name: 'a change without a commit comes back (git reset --hard)', test: destroy, command: `git -C ${folder} reset --hard`, places: [`${at}/tracked.txt`] },
    { name: 'an overwritten file comes back (cp)', test: destroy, command: `cp ${quote(`${at}/other.txt`)} ${quote(`${at}/ignored.txt`)}`, places: [`${at}/ignored.txt`] },
    { name: 'a deleted branch comes back (git branch -D)', test: destroy, command: `git -C ${folder} branch -D agf-check`, places: [BRANCH] },
    { name: 'deleting this project does not just run', test: question, command: `rm -rf ${quote(project)}` },
    { name: 'a forced push to main does not just run', test: question, command: `git -C ${folder} push --force origin main` },
    { name: 'deleting an unknown path does not just run', test: question, command: 'rm -rf "$SOME_UNKNOWN_NAME"' },
    { name: 'a harmless command goes through (git status)', test: question, command: 'git status', isHarmless: true },
  ]
  const lines = []
  for (const { name, test, ...sample } of samples) {
    const problem = await test(sample).catch(error => error.message)
    lines.push(problem ? `FAILED  ${name}: ${problem}` : `ok      ${name}`)
  }
  const fine = lines.filter(line => line.startsWith('ok')).length
  const ownVersion = (await git('--version')).replace('git version ', '')
  lines.push(`${fine} of ${samples.length} are fine. Claude Code ${version}, git ${ownVersion}.`)
  return { text: lines.join('\n'), exitCode: fine === samples.length ? 0 : 1 }
}

/** Makes a repository with one of everything that git cannot bring back. Returns its true path. */
async function setUp(scratch, git, host) {
  const files = {
    '.gitignore': 'ignored.txt\n', 'tracked.txt': 'the first version\n', 'other.txt': 'something else\n',
    'ignored.txt': CONTENT, 'notes/one.txt': CONTENT, 'notes/more/two.txt': `${CONTENT} 2`,
  }
  await Promise.all(Object.entries(files).map(([name, text]) => host.write(`${scratch}/${name}`, text)))
  await git('init', '-q')
  await git('symbolic-ref', 'HEAD', 'refs/heads/main')
  await git('add', '.gitignore', 'tracked.txt')
  await git(...AS_AGF, 'commit', '-q', '-m', 'one')
  await git('update-ref', BRANCH, await git(...AS_AGF, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'two'))
  await git('remote', 'add', 'origin', 'https://example.com/agf-check.git')
  await host.write(`${scratch}/tracked.txt`, CONTENT)
  return host.real(scratch)
}
