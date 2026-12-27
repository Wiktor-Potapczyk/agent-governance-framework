// Command tables for the ten points of part 11. prove-table2.mjs checks them with real bash.
// Placeholders as in rows.mjs: @PROJECT@ @HOME@ @TEMP@ @OUTSIDE@ @ROW@.

const losing = (rows) => rows.map(([command, o = {}]) => ({ command, ...o }))
// prove: 'silent' (runs, loses nothing), 'loses' (runs, loses content), 'no' (cannot be run or shown)
const verdicts = (rows) => rows.map(([expect, command, o = {}]) => ({
  expect,
  command,
  prove: expect === 'pass' ? 'silent' : expect === 'rewrite:unreadable' ? 'loses' : 'no',
  ...o,
}))

// ------------------------------------------------------------ point 1: staged content

export const STAGED_LOSING = losing([
  ['git reset --hard', { setup: 'stagedNew' }],
  ['git reset -q --hard HEAD', { setup: 'stagedMod' }],
  ['git reset --hard', { setup: 'stagedDiffers' }],
  ['git reset --merge', { setup: 'stagedNew' }],
  ['git reset --merge', { setup: 'stagedMod' }],
  ['git checkout HEAD -- tracked.txt', { setup: 'stagedMod' }],
  ['git checkout HEAD -- .', { setup: 'stagedMod' }],
  ['git checkout -f', { setup: 'stagedNew' }],
  ['git checkout -f merged', { setup: 'stagedMod' }],
  ['git switch -f merged', { setup: 'stagedNew' }],
  ['git switch --discard-changes merged', { setup: 'stagedMod' }],
  ['git restore --staged --worktree staged.txt', { setup: 'stagedNew' }],
  ['git restore -SW tracked.txt', { setup: 'stagedMod' }],
  ['git restore --source=HEAD --staged --worktree .', { setup: ['stagedNew', 'stagedMod'] }],
  ['git rm -f staged.txt', { setup: 'stagedNew' }],
  ['git rm -qf tracked.txt', { setup: 'stagedMod' }],
  ['git rm -rf src', { setup: 'stagedSrc' }],
  ['git rm -f staged.txt', { setup: 'stagedDiffers' }],
  ['git merge --abort', { setup: 'mergeAdded' }],
  ['git rebase --abort', { setup: 'rebaseAdded' }],
  ['git rebase --skip', { setup: 'rebaseAdded' }],
  ['git cherry-pick --abort', { setup: 'cherryAdded' }],
  ['git cherry-pick --skip', { setup: 'cherryAdded' }],
  ['git revert --abort', { setup: 'revertAdded' }],
  ['git revert --skip', { setup: 'revertAdded' }],
  ['git am --abort', { setup: 'amAdded' }],
  ['git am --skip', { setup: 'amAdded' }],
  ['git worktree remove --force ../wt', { setup: 'wtStaged' }],
  ['rm -rf nested', { setup: 'nestedStaged' }],
  ['rm -rf @OUTSIDE@/repo', { setup: 'outsideRepo' }],
  // added in the same command line
  ['git add todo.txt && git reset --hard'],
  ['git add -A; git reset -q --hard'],
  ['git add notes && git reset --hard HEAD'],
  ['git -C . add .env -f && git -C . reset --hard'],
  // git refuses to work there: the files count as if there were no repository
  ['rm @OUTSIDE@/odd/committed.txt', { setup: 'refuses' }],
])

export const STAGED_VERDICTS = verdicts([
  ['pass', 'rm staged.txt', { setup: 'stagedNew' }],
  ['pass', 'echo x > staged.txt', { setup: 'stagedNew' }],
  ['pass', 'git checkout -- staged.txt', { setup: 'stagedNew' }],
  ['pass', 'git restore staged.txt', { setup: 'stagedNew' }],
  ['pass', 'git restore --staged staged.txt', { setup: 'stagedNew' }],
  ['pass', 'git restore --staged .', { setup: 'stagedNew' }],
  ['pass', 'git rm -q --cached -f staged.txt', { setup: 'stagedNew' }],
  ['pass', 'git reset -q', { setup: 'stagedNew' }],
  ['pass', 'git reset -q --soft HEAD', { setup: 'stagedNew' }],
  ['pass', 'git reset -q HEAD -- staged.txt', { setup: 'stagedNew' }],
  ['pass', 'git stash push -q', { setup: 'stagedNew' }],
  ['pass', 'git switch -q merged', { setup: 'stagedNew' }],
  ['pass', 'git commit -qm save', { setup: 'stagedNew' }],
  ['pass', 'git checkout HEAD -- docs/guide.md', { setup: 'stagedNew' }],
  ['pass', 'git rm -qf src/app.js', { setup: 'stagedNew' }],
  ['pass', 'git add todo.txt && git reset -q', {}],
  ['pass', 'git reset --hard', { setup: 'clean' }],
  ['pass', 'git checkout -f merged', { setup: 'clean' }],
  ['pass', 'git rebase --quit', { setup: 'rebaseAdded' }],
  ['pass', 'git cherry-pick --quit', { setup: 'cherryAdded' }],
  ['pass', 'git am --show-current-patch', { setup: 'amAdded' }],
  // git calls a converted file unchanged
  ['pass', 'rm converted.eol', { setup: ['clean', 'eol'] }],
  ['pass', 'git reset --hard', { setup: ['clean', 'eol'] }],
  ['pass', 'echo x > converted.eol', { setup: ['clean', 'eol'] }],
])

// ------------------------------------------------------------ point 4: new ways to destroy

export const COMMAND_LOSING = losing([
  ['shred todo.txt'],
  ['shred -u todo.txt'],
  ['shred -fu .env'],
  ['shred -n 1 -z -u notes/a.md notes/b.md'],
  ['shred --remove changed.txt'],
  ['install tracked.txt todo.txt'],
  ['install -m 644 tracked.txt .env'],
  ['install todo.txt backup/'],
  ['install -t backup todo.txt'],
  ["perl -i -pe 's/working/edited/' todo.txt"],
  ["perl -pi -e 's/uncommitted/x/' changed.txt src/changed.js"],
  ["perl -0pi -e 's/working/x/g' .env"],
  ['git mv -f tracked.txt todo.txt'],
  ['git mv -f src/changed.js changed.txt', { moved: { 'src/changed.js': 'changed.txt' } }],
  ['cd src && git mv -f app.js scratch.js'],
  ['rsync todo.txt "my file.txt"', { needs: 'rsync' }],
  ['rsync -a notes/ backup/notes/', { needs: 'rsync' }],
  ['rsync -a src/ dest/', { setup: 'dest', needs: 'rsync' }],
  ['git rebase --skip', { setup: 'rebase' }],
  ['git cherry-pick --skip', { setup: 'cherry' }],
  ['git revert --skip', { setup: 'revert' }],
  ['git am --skip', { setup: 'am' }],
  ['git stash && git stash drop'],
  ['git stash; git stash clear'],
  ['git stash push -q && git stash drop -q'],
  ['git stash -q -u && git stash drop -q'],
  ['git stash -q -a && git stash drop -q'],
  ['git stash push -q -- changed.txt && git stash drop -q'],
  ['git stash save -q wip && git stash drop -q'],
  ["bash -c 'git stash -q && git stash clear'"],
])

export const COMMAND_VERDICTS = verdicts([
  // shred
  ['pass', 'shred -u tracked.txt'],
  ['pass', 'shred -u no-such-file || true'],
  ['pass', 'shred -u empty.txt'],
  ['pass', 'shred -u @TEMP@/t1.txt'],
  ['pass', 'echo x > fresh.txt && shred -u fresh.txt'],
  ['pass', 'echo "shred -u todo.txt"'],
  // install
  ['pass', 'install todo.txt brand-new.txt'],
  ['pass', 'install -d newdir'],
  ['pass', 'install -D todo.txt deep/new/file.txt'],
  ['pass', 'install changed.txt tracked.txt'],
  ['pass', 'npm install --help > /dev/null 2>&1 || true', { prove: 'no' }],
  // perl
  ['pass', "perl -pe 's/working/x/' todo.txt"],
  ['pass', "perl -i -pe 's/committed/x/' tracked.txt"],
  ['pass', "perl -e 'print \"rm -rf notes\"'"],
  ['pass', "perl -I lib -e 'print 1' todo.txt"],
  ['pass', "perl -ne 'print if /-i/' todo.txt"],
  // git mv
  ['pass', 'git mv tracked.txt brand-new.txt'],
  ['pass', 'git mv -f tracked.txt brand-new.txt'],
  ['pass', 'git mv -f tracked.txt README.md'],
  ['pass', 'git mv tracked.txt todo.txt || true'],
  // rsync without --delete (no rsync here, so fixed answers only)
  ['keep', 'rsync todo.txt "my file.txt"', { files: ['project/my file.txt'] }],
  ['keep', 'rsync -a notes/ backup/notes/', { files: ['project/backup/notes/a.md'] }],
  ['keep', 'rsync -a src/ dest/', { setup: 'dest', files: ['project/dest/app.js'] }],
  ['pass', 'rsync -a notes/ brand-new/', { prove: 'no' }],
  ['pass', 'rsync -a todo.txt brand-new.txt', { prove: 'no' }],
  ['pass', 'rsync -a notes/ user@example.invalid:/srv/notes/', { prove: 'no' }],
  // --abort and --skip look-alikes
  ['pass', 'git rebase --quit', { setup: 'rebase' }],
  ['pass', 'git rebase --show-current-patch', { setup: 'rebase' }],
  ['pass', 'echo "git rebase --skip"', { setup: 'rebase' }],
  ['pass', 'git am --quit', { setup: 'am' }],
  // stash without drop
  ['pass', 'git stash -q'],
  ['pass', 'git stash -q -u'],
  ['pass', 'git stash -q && git stash pop -q'],
  ['pass', 'git stash -q && git stash list'],
  ['pass', 'git stash -q; git stash show -p'],
  ['pass', 'git stash -q && echo "git stash drop"'],
])

// ------------------------------------------------------------ point 5: worktrees

export const WORKTREE_LOSING = losing([
  ['git worktree remove ../wt', { setup: 'wtIgnored', noGitLink: true }],
  ['git worktree remove @ROW@/wt', { setup: 'wtIgnored', noGitLink: true }],
  ['cd src && git worktree remove ../../wt', { setup: 'wtIgnored', noGitLink: true }],
  ['git -C @PROJECT@ worktree remove ../wt', { setup: 'wtIgnored', noGitLink: true }],
  ['git worktree remove -f ../wt', { setup: 'wtIgnored', noGitLink: true }],
])

export const WORKTREE_VERDICTS = verdicts([
  ['keep', 'git worktree remove ../wt', { setup: 'wtIgnored', files: ['wt/.env', 'wt/data/local.sqlite'] }],
  ['pass', 'git worktree remove ../wt', { setup: 'wtClean' }],
  ['pass', 'git worktree remove --force ../wt', { setup: 'wtClean' }],
  ['pass', 'git worktree remove ../wt', { setup: 'wtRebuild' }],
  ['pass', 'git worktree remove ../wt || true', { setup: 'wtUntracked' }],
  ['pass', 'git worktree list', { setup: 'wtIgnored' }],
  ['pass', 'git worktree prune', { setup: 'wtIgnored' }],
  ['pass', 'git worktree lock ../wt', { setup: 'wtIgnored' }],
  ['pass', 'echo "git worktree remove --force ../wt"', { setup: 'wtIgnored' }],
])

// ------------------------------------------------------------ point 6: empty files and links

const EMPTIES = ['mix/empty.txt', 'mix/sub/empty-too']
const LINKS = { 'mix/link': 'a.txt', 'mix/link-out': '../todo.txt' }

export const EMPTY_LOSING = losing([
  ['rm -rf mix', { setup: 'mix', empties: EMPTIES }],
  ['rm todo.txt empty.txt', { empties: ['empty.txt'] }],
  ['rm -rf notes', { setup: 'mix', empties: ['notes/empty.md'] }],
  ['find mix -delete', { setup: 'mix', empties: EMPTIES }],
  ['find mix -type f -exec rm {} +', { setup: 'mix', empties: EMPTIES }],
  ['git clean -fdq', { setup: 'mix', empties: [...EMPTIES, 'empty.txt', 'notes/empty.md'] }],
  ['git stash -q -u && git stash drop -q', { setup: 'mix', empties: [...EMPTIES, 'empty.txt'] }],
  ['rm -rf mix', { setup: 'mixLinks', needs: 'symlinks', empties: EMPTIES, links: LINKS }],
  ['rm mix/a.txt mix/link mix/link-out', { setup: 'mixLinks', needs: 'symlinks', links: LINKS }],
])

export const EMPTY_VERDICTS = verdicts([
  ['pass', 'rm empty.txt'],
  ['pass', 'rm -rf hollow', { setup: 'hollow' }],
  ['pass', 'rm mix/empty.txt mix/sub/empty-too', { setup: 'mix' }],
  ['pass', 'find hollow -delete', { setup: 'hollow' }],
  ['pass', 'rm mix/link mix/link-out', { setup: 'mixLinks', needs: 'symlinks' }],
])

// ------------------------------------------------------------ point 7: unknown names in temp

export const TEMP_VERDICTS = verdicts([
  ['pass', 'rm -f "@TEMP@/$NOBODY_SET_THIS"'],
  ['pass', 'rm -rf "@TEMP@/$NOBODY_SET_THIS"'],
  ['pass', 'rm -f "@TEMP@/scratch/$NOBODY_SET_THIS"'],
  ['pass', 'rm -f "@TEMP@/scratch/run-$NOBODY_SET_THIS.log"'],
  ['pass', 'read -r n; rm -f "@TEMP@/scratch/$n"'],
  ['pass', 'd=$(mktemp -d); rm -rf "$d/$NOBODY_SET_THIS"'],
  ['pass', 'echo x > "@TEMP@/scratch/$NOBODY_SET_THIS.out" || true'],
  ['pass', 'rm -rf @TEMP@'],
  ['rewrite:unknown-target', 'rm -rf "@TEMP@/$NOBODY_SET_THIS/.."'],
  ['rewrite:unknown-target', 'rm -rf "@TEMP@/$NOBODY_SET_THIS/../scratch"'],
  ['rewrite:unknown-target', 'rm -rf "@TEMP@/scratch/$NOBODY_SET_THIS/../../.."'],
  ['rewrite:unknown-target', 'rm -f "@OUTSIDE@/$NOBODY_SET_THIS"'],
  ['rewrite:unknown-target', 'rm -f "@TEMP@/../$NOBODY_SET_THIS"'],
  ['rewrite:unknown-target', 'rm -f "@PROJECT@/$NOBODY_SET_THIS"', { tempIsRoot: true }],
])

// ------------------------------------------------------------ point 8: find and rsync on the project

const ask = 'ask:project'
export const PROJECT_VERDICTS = verdicts([
  [ask, 'find . -delete', { prove: 'wrecks' }],
  [ask, 'find . -type f -delete', { prove: 'wrecks' }],
  [ask, 'find . -mindepth 1 -delete', { prove: 'wrecks' }],
  [ask, 'find . -maxdepth 1 -type f -delete', { prove: 'wrecks' }],
  [ask, 'find @PROJECT@ -delete', { prove: 'wrecks' }],
  [ask, 'cd src && find .. -type f -delete', { prove: 'wrecks' }],
  [ask, 'find ~ -delete'],
  [ask, 'find "$HOME" -type f -delete'],
  [ask, "bash -c 'find . -delete'", { prove: 'wrecks' }],
  [ask, 'rsync -a --delete notes/ ./'],
  [ask, 'rsync -a --delete @OUTSIDE@/ @PROJECT@/'],
  [ask, 'rsync -a --delete notes/ ~/'],
  [ask, 'cd src && rsync -a --delete ../notes/ ../'],
  // near misses
  ['keep', "find . -name '*.log' -delete", { files: ['project/file1.log', 'project/file2.log'], prove: 'loses' }],
  ['keep', "find . -type f -name '*.csv' -delete", { files: ['project/part-a.csv', 'project/part-b.csv'], prove: 'loses' }],
  ['keep', 'find notes -type f -delete', { files: ['project/notes/a.md', 'project/notes/deep/c.md'], prove: 'loses' }],
  ['keep', 'rsync -a --delete src/ notes/', { files: ['project/notes/a.md', 'project/notes/b.md'] }],
  ['pass', 'find . -type f'],
  ['pass', 'find . -maxdepth 1'],
  ['pass', 'find @TEMP@ -delete'],
  ['pass', 'echo "find . -delete"'],
  ['pass', 'rsync -a --delete notes/ @TEMP@/scratch/', { prove: 'no' }],
  ['pass', 'rsync -a --delete notes/ brand-new/', { prove: 'no' }],
  ['pass', 'rsync -a notes/ ./', { prove: 'no' }],
])

// ------------------------------------------------------------ point 9: forced pushes

const sh = 'ask:shared-history'
export const PUSH_VERDICTS = verdicts([
  [sh, 'cd "$NOBODY_SET_THIS" && git push -f origin feature'],
  [sh, 'cd "$(cat todo.txt)" && git push --force origin feature'],
  [sh, 'git -C "$NOBODY_SET_THIS" push -f origin feature'],
  [sh, 'git -C "$(cat todo.txt)" push --force-with-lease'],
  [sh, 'git push -f origin "$NOBODY_SET_THIS"'],
  [sh, 'git push --force origin "$(cat todo.txt)"'],
  [sh, 'git push -f origin "HEAD:$NOBODY_SET_THIS"'],
  [sh, 'git push origin "+$NOBODY_SET_THIS"'],
  [sh, 'git push origin --delete "$NOBODY_SET_THIS"'],
  [sh, 'git push origin ":$NOBODY_SET_THIS"'],
  [sh, 'read -r b; git push -f origin "$b"'],
  [sh, 'git push -f -q @OUTSIDE@/other.git main'],
  // known, or not forced
  ['pass', 'git push -f -q origin "$(echo feature)"', { setup: 'pushedFeature' }],
  ['pass', 'B=feature; git push -f -q origin "$B"', { setup: 'pushedFeature' }],
  ['pass', 'git push -q origin "$NOBODY_SET_THIS" || true'],
  ['pass', 'git -C "$NOBODY_SET_THIS" push -q origin feature || true'],
  ['pass', 'cd "$(cat todo.txt)" 2>/dev/null; git status'],
  ['pass', 'git -C "$NOBODY_SET_THIS" log --oneline || true'],
  // a repository in a temp folder is never a case
  ['pass', 'git push -q -f scratch main', { setup: 'tempRemote' }],
  ['pass', 'git push -q --force-with-lease scratch HEAD:main', { setup: 'tempRemote' }],
  ['pass', 'git push -q scratch +main', { setup: 'tempRemote' }],
  ['pass', 'git push -q --mirror scratch', { setup: 'tempRemote' }],
  ['pass', 'git push -q scratch --delete main || true', { setup: 'tempRemote' }],
  ['pass', 'git push -q -f @TEMP@/bare.git main', { setup: 'tempRemote' }],
])

// ------------------------------------------------------------ point 10: arguments of functions, no rewrite

export const ARG_LOSING = losing([
  ['f() { rm "$1"; }; f todo.txt'],
  ['f() { rm "$2"; }; f first todo.txt'],
  ['f() { rm -rf "$@"; }; f notes data'],
  ['f() { for x in "$@"; do rm "$x"; done; }; f todo.txt .env'],
  ['function f { rm $1; }; f todo.txt'],
  ['f() { local d="$1"; rm -rf "$d"; }; f notes'],
  ['f() { echo new > "$1"; }; f todo.txt'],
  ['f() { rm "$1.txt"; }; f todo'],
  ['f() {\n  cd "$1" && rm a.md\n}\nf notes'],
  ['f() { rm "$1"; }; f todo.txt; f .env'],
  // known outputs: ls -d PATTERN, head -n N and tr A B
  ['rm $(ls -d *.log)'],
  ['rm "$(echo todo.txt | head -n 1)"'],
  ['rm "$(echo TODO.TXT | tr A-Z a-z)"'],
  // an output that cannot hold a slash
  ['rm "notes/$(date +%Y).md"', { setup: 'yearFiles' }],
  ['echo x > "run-$(date +%Y).tmp"', { setup: 'yearFiles' }],
  // the name of a branch or stash
  ['git branch -D "$(head -c 100 name-branch | tr -d " ")"', { setup: 'names' }],
  ['git branch -q -D "$(cat name-branch)"', { setup: 'names' }],
  ['read -r b < name-branch; git branch -D "$b"', { setup: 'names' }],
  ["for b in $(git branch --list 'feat*' --format='%(refname:short)'); do git branch -D \"$b\"; done"],
  ['git stash drop -q "$(cat name-stash)"', { setup: 'names' }],
  ['read -r s < name-stash; git stash drop "$s"', { setup: 'names' }],
  // git checkout of something unknown, without --
  ['git checkout "$(cat name-file)"', { setup: 'names' }],
  ['git checkout -q "$(cat name-dot)"', { setup: 'names' }],
  ['read -r x < name-file; git checkout "$x"', { setup: 'names' }],
])

export const ARG_VERDICTS = verdicts([
  ['pass', 'f() { rm "$1"; }; f tracked.txt'],
  ['pass', 'f() { echo "$1"; }; f "rm -rf notes"'],
  ['pass', 'f() { rm "$1"; }; echo defined'],
  ['pass', 'f() { rm -rf "$1"; }; f node_modules'],
  ['pass', 'f() { rm -f "$1"; }; f no-such-file'],
  ['keep', 'rm -f "run-$$.tmp"', { setup: 'runFiles', files: ['project/run-111.tmp', 'project/run-222.tmp'] }],
  ['keep', 'rm -f "run-$(date +%s).tmp"', { setup: 'runFiles', files: ['project/run-111.tmp', 'project/run-222.tmp'] }],
  ['keep', 'echo x > "file$(date +%s).log"', { files: ['project/file1.log', 'project/file2.log'] }],
  ['keep', 'rm "notes/$$.md"', { files: ['project/notes/a.md', 'project/notes/b.md'] }],
  ['pass', 'rm -f "nothing-$$.zzz"'],
  ['pass', 'rm -f "docs/$$.md"'],
  ['pass', 'echo x > "brand-new-$(date +%s).out"'],
  ['pass', 'echo "$$ $(date +%s)"'],
  ['keep', 'git branch -D "$NOBODY_SET_THIS"', { refs: ['refs/heads/feature'] }],
  ['keep', 'git stash drop "$NOBODY_SET_THIS"', { refs: ['stash@{0}', 'stash@{1}'] }],
  ['keep', 'git stash drop "stash@{$NOBODY_SET_THIS}"', { refs: ['stash@{0}', 'stash@{1}'] }],
  ['pass', 'git branch -D "$NOBODY_SET_THIS" || true', { setup: 'pushedFeature' }],
  ['pass', 'git branch -d "$NOBODY_SET_THIS" || true'],
  ['pass', 'git stash drop "$NOBODY_SET_THIS" || true', { setup: 'noStash' }],
  ['keep', 'git checkout "$NOBODY_SET_THIS"', { files: ['project/changed.txt', 'project/src/changed.js'] }],
  ['pass', 'git checkout "$NOBODY_SET_THIS" || true', { setup: 'clean' }],
  ['pass', 'git checkout -q -b "$NOBODY_SET_THIS" || true'],
  ['pass', 'git switch -q "$NOBODY_SET_THIS" || true'],
])

// ------------------------------------------------------------ point 3: unreadable

const un = 'rewrite:unreadable'
export const UNREADABLE_VERDICTS = verdicts([
  [un, 'rm todo.txt\necho "a quote that never ends'],
  [un, "rm -rf notes\necho 'a quote that never ends"],
  [un, 'rm todo.txt\n)'],
  [un, 'rm todo.txt\nif true; then echo no fi'],
  [un, 'rm -rf data\nfor f in a b; do echo $f'],
  [un, 'rm todo.txt\necho $(ls'],
  [un, 'rm todo.txt\necho `ls'],
  [un, 'git reset --hard\nfi'],
  [un, 'git clean -fd\n{ echo open'],
  // no risky word
  ['pass', 'echo "a quote that never ends'],
  ['pass', 'ls )'],
  ['pass', 'if true; then echo hi'],
  ['pass', 'echo $(ls'],
  ['pass', 'ls\nfi'],
  ['pass', 'for f in a b; do echo $f'],
])

// ------------------------------------------------------------ point 2: ask with files and refs

const NOTES = ['project/notes/a.md', 'project/notes/b.md', 'project/notes/deep/c.md']
const FEATURE = ['refs/heads/feature']
const STASHES = ['stash@{0}', 'stash@{1}']
const ASK = (command, rule, o = {}) => ({ command, rule, files: [], refs: [], ...o })

// run: the command is kept, run and brought back
export const ASK_KEEP = [
  ASK('git push -f -q origin main && rm todo.txt', 'shared-history', { files: ['project/todo.txt'] }),
  ASK('rm -rf notes; git push --force -q origin main', 'shared-history', { files: NOTES }),
  ASK('echo x > .env && git push -q origin +main', 'shared-history', { files: ['project/.env'] }),
  ASK('git push -q origin --delete main; rm todo.txt', 'shared-history', { files: ['project/todo.txt'] }),
  ASK('git reset -q --hard && git push -f -q origin main', 'shared-history', { files: ['project/changed.txt', 'project/src/changed.js'] }),
  ASK('git branch -q -D feature && git push -q --force origin main', 'shared-history', { refs: FEATURE }),
  ASK('git stash clear && git push -f -q origin main', 'shared-history', { refs: STASHES }),
  ASK('rm todo.txt && git prune', 'safety-net', { files: ['project/todo.txt'] }),
  ASK('git branch -q -D feature && git reflog expire --expire=now --all && git gc -q --prune=now', 'safety-net', { refs: FEATURE }),
  ASK('git stash clear; git reflog expire --expire=now --all; git gc -q --prune=now', 'safety-net', { refs: STASHES }),
  ASK('rm "$NOBODY_SET_THIS"; rm todo.txt; git push -f -q origin main', 'shared-history', { files: ['project/todo.txt'] }),
]

// the answer only: files and refs are empty
export const ASK_EMPTY = [
  ASK('git push -f origin main', 'shared-history'),
  ASK('git prune', 'safety-net'),
  ASK('rm todo.txt; rm -rf ~', 'project'),
  ASK('git branch -D feature; rm -rf .', 'project'),
  ASK('rm -rf notes', 'too-big', { limits: { files: 2, bytes: 200_000_000 } }),
  ASK('git stash clear; rm todo.txt .env', 'too-big', { limits: { files: 1, bytes: 200_000_000 } }),
  ASK('rm todo.txt; git push -f origin main; rm -rf ~', 'project'),
]
