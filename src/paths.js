// One form for every path: absolute, forward slashes, no "." or "..", a capital drive letter.
// A path that begins with an unknown part stays as it is, because that part can be absolute.
import { isOpen } from './patterns.js'

export class Paths {
  #keys = new Map()

  constructor({ platform, temp }) {
    this.windows = platform === 'win32'
    this.folds = platform !== 'linux' // "A" and "a" name the same file
    this.tmp = temp[0]
  }

  /** What a command means by `text` when it runs in `folder`. */
  absolute(text, folder) {
    let path = text
    if (this.windows) {
      path = path.replace(/\\/g, '/')
      // Git Bash writes C:/ as /c/ and calls the temp folder /tmp.
      path = path.replace(/^\/(?:cygdrive\/)?([A-Za-z])(?=\/|$)/, '$1:')
      if (this.tmp) path = path.replace(/^\/tmp(?=\/|$)/, () => this.tmp)
    }
    return this.tidy(this.isAbsolute(path) || isOpen(path[0]) ? path : `${folder}/${path}`)
  }

  isAbsolute(path) {
    return path[0] === '/' || (this.windows && /^[A-Za-z]:/.test(path))
  }

  tidy(path) {
    const root = this.root(path)
    const parts = []
    for (const part of path.slice(root.length).split('/')) {
      if (!part || part === '.') continue
      const last = parts.at(-1) ?? ''
      // nobody knows what stands above an unknown part
      if (part !== '..' || last === '..' || isOpen(last)) parts.push(part)
      else parts.pop()
    }
    return this.root(path, true) + parts.join('/')
  }

  /** The part of a path that ".." cannot leave: "/", "C:/" or "//server/share/". */
  root(path, tidy = false) {
    if (this.windows) {
      const drive = /^([A-Za-z]):\/*/.exec(path)
      if (drive) return tidy ? `${drive[1].toUpperCase()}:/` : drive[0]
      const share = /^\/\/([^/]+)\/+([^/]+)\/*/.exec(path)
      if (share) return tidy ? `//${share[1]}/${share[2]}/` : share[0]
    }
    const slashes = /^\/*/.exec(path)[0]
    return tidy && slashes ? '/' : slashes
  }

  isRoot(path) { return path === this.root(path, true) }

  /** "//computer/folder/" for a Windows path on another computer. "//./", "//?/C:/" and WSL are on this one. */
  share(path) {
    if (!this.windows || !/^[\\/]{2}/.test(path)) return null
    const [, who, rest = ''] = /^\/\/([^/]*)\/*(.*)$/.exec(path.replace(/\\/g, '/'))
    if (who === '?' && /^UNC\//i.test(rest)) return this.share(`//${rest.slice(4)}`)
    if (['.', '?', ''].includes(who) || /^wsl(\$|\.localhost)$/i.test(who)) return null
    return `//${who}/${rest.split('/')[0]}/`.toLowerCase()
  }

  parent(path) {
    const root = this.root(path)
    return path.slice(0, Math.max(root.length, path.lastIndexOf('/')))
  }

  name(path) { return path.slice(path.lastIndexOf('/') + 1) }

  join(folder, name) { return folder.endsWith('/') ? folder + name : `${folder}/${name}` }

  /** Two paths with the same key are the same file. */
  key(path) {
    if (!this.folds) return path
    if (!this.#keys.has(path)) this.#keys.set(path, path.normalize('NFC').toLowerCase())
    return this.#keys.get(path)
  }

  same(a, b) { return this.key(a) === this.key(b) }

  /** Is `path` the folder itself or something in it? */
  within(path, folder) { return this.same(path, folder) || this.below(path, folder) }

  /** Is `path` something in the folder, but not the folder itself? */
  below(path, folder) {
    const [key, start] = [this.key(path), this.key(this.join(folder, ''))]
    return key.length > start.length && key.startsWith(start)
  }

  /** The names that lead from `folder` to `path`. */
  steps(path, folder) { return path.slice(this.join(folder, '').length).split('/').filter(Boolean) }

  /** The short form for people: relative when the path is in the folder. */
  relative(path, folder) { return this.below(path, folder) ? this.steps(path, folder).join('/') : path }
}
