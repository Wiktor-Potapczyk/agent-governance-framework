// cp, mv, install, ln and rsync: programs that write to a place named last.
import { field, lastName } from './expand.js'
import { options } from './options.js'
import { OWN, PLAIN, hasSign, isOpen } from './patterns.js'

const LONG = ['target-directory', 'suffix', 'mode', 'owner', 'group']

/** cp, mv, install, ln and `git mv`. */
export async function transfer(args, call) {
  const { name } = call
  const { has, values, rest } = options(args, { values: name === 'install' ? 'tSmog' : 'tS', long: LONG })
  if (name === 'install' && has('d', 'directory')) return
  const moves = name === 'mv'
  const spares = name === 'ln' ? !has('f', 'force') : has('n', 'no-clobber')
  if (spares && !moves) return

  const into = values.t ?? values['target-directory']
  const alone = name === 'ln' && rest.length === 1
  const last = into ?? (alone ? field('.') : rest.at(-1))
  const sources = into || alone ? rest : rest.slice(0, -1)
  if (!last || !sources.length) return
  if (isOpen(last.text)) {
    const by = call.byFile(last.text)
    call.overwrite(last, { deep: true, follow: name === 'cp', isMove: moves, by })
    for (const { path, levels, reach } of (moves && call.marked(last)) || []) {
      const to = reach || levels.length ? call.paths.join(path, PLAIN) : path
      for (const one of sources) call.comes(one, to, by)
    }
    return
  }

  const deep = moves ? false : name === 'cp' && has('r', 'R', 'recursive', 'a', 'archive')
  const isWhole = name === 'cp' && has('parents') // the name below the target is the whole source
  const names = await call.named(sources)
  for (const target of await call.names([last])) {
    for (const folder of call.state.folders) {
      const base = call.paths.absolute(target, folder)
      const inside = !has('T', 'no-target-directory') && (into || alone || isWhole || names.length > 1 || /\/$/.test(target)
        || (await call.isFolder(base) && !(name === 'ln' && has('n', 'h', 'no-dereference') && (await call.disk.stat(base))?.kind === 'link')))
      for (const source of names) {
        const from = isOpen(source.text) ? null : call.paths.absolute(source.text, folder)
        const whole = source.text.replace(/\/+$/, '')
        const own = isWhole ? whole.replace(/^(?:[A-Za-z]:)?\/+/, '') : lastName(whole)
        const to = inside && !/^\.{0,2}$/.test(own) ? call.paths.join(base, own) : base
        const isApart = last.text.includes(OWN) || (inside && own.includes(OWN)) // each file of the source goes to a place of its own
        const by = moves && !from && isApart ? `${call.byFile(source.text) ?? ''} ${last.text}` : null
        if (!spares) call.overwrite(field(to), { deep, like: from, follow: name === 'cp', isMove: moves, isNamed: !deep && !inside, by })
        if (by) call.note('gather', { places: call.marked(source) ?? [] })
        if (moves) await (from ? moved(call, from, to) : call.comes(source, to, by))
      }
    }
  }
}

/** From here on, what stood at `from` stands at `to`. */
export async function moved(call, from, to) {
  if (hasSign(from)) return call.comes(field(from), to) // any file with such a name
  const isFolder = await call.isFolder(from)
  const { moves, gone, made } = call.state.disk
  const others = made.filter(path => !call.paths.within(path, to))
  call.note('away', { from, to })
  call.did({ moves: [...moves, { from, to }], gone: [...gone, from], made: isFolder ? [...others, to] : others })
}

const RSYNC_LONG = ['exclude', 'include', 'filter', 'exclude-from', 'include-from', 'files-from', 'rsh', 'rsync-path',
  'chmod', 'chown', 'bwlimit', 'port', 'timeout', 'compare-dest', 'copy-dest', 'link-dest', 'backup-dir', 'suffix',
  'max-size', 'min-size', 'partial-dir', 'temp-dir', 'block-size', 'log-file', 'password-file', 'out-format', 'info']

export async function rsync(args, call) {
  const { flags, has, rest } = options(args, { values: 'efBTM', long: RSYNC_LONG })
  const last = rest.at(-1)
  if (rest.length < 2 || has('n', 'dry-run') || isRemote(last.text)) return
  const deletes = flags.some(flag => flag === 'del' || flag.startsWith('delete'))
  if (isOpen(last.text)) return void (deletes ? call.remove(last, { deep: true }) : call.overwrite(last, { deep: true }))
  const sources = await call.names(rest.slice(0, -1))
  for (const source of sources) {
    // `src/` means the content of src, `src` the folder itself
    const own = /\/\.?$|^\.$/.test(source) ? '' : lastName(source)
    for (const folder of call.state.folders) {
      const base = call.paths.absolute(last.text, folder)
      const inside = sources.length > 1 || /\/$/.test(last.text) || await call.isFolder(base)
      const to = field(own && inside ? call.paths.join(base, own) : base)
      const like = isOpen(source) || isRemote(source) ? null : call.paths.absolute(source, folder)
      if (deletes) call.remove(field(`${to.text}/`), { deep: true }) // through a link too
      else if (!has('ignore-existing')) call.overwrite(to, { deep: true, like })
    }
  }
}

/** host:path, but not C:/path. */
const isRemote = text => /^[^/\\]*:/.test(text) && !/^[A-Za-z]:/.test(text)
