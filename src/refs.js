// Branches, tags and the other names that git has for commits, and which commits only one of them holds.
// One question answers this for a whole repository, however many names it has.

/** Lists every name below `root`. readNames reads what git prints. */
export const listNames = (root = 'refs/') =>
  ['for-each-ref', '--format=%(objectname) %(refname) %(*objectname) %(objecttype) %(*objecttype)', root]

/** [{ ref, id, commit }]. A tag can have an id of its own, and `commit` is null when the name is not one of a commit. */
export const readNames = out => (out ?? '').split('\n').filter(Boolean).map(line => {
  const [id, ref, inner, type, innerType] = line.split(' ')
  return { ref, id, commit: (innerType || type) === 'commit' ? inner || id : null }
})

/** A stash or a copy that AGF keeps can be gone one day, so these names do not count. */
const isLasting = ({ ref }) => ref !== 'refs/stash' && !ref.startsWith('refs/agf/')

/** Asks which of `commits` no name in `names` leads to. Git prints their ids. */
export const askNameless = (commits, names) => [
  ['rev-list', '--simplify-by-decoration', '--stdin'],
  [...commits, ...new Set(names.filter(isLasting).flatMap(({ commit }) => (commit ? [`^${commit}`] : [])))].map(line => `${line}\n`).join(''),
]

/** [[key, items]] */
export function groups(items, keyOf) {
  const found = new Map()
  for (const item of items) {
    const key = keyOf(item)
    if (found.has(key)) found.get(key).push(item)
    else found.set(key, [item])
  }
  return [...found]
}
