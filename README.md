# AGF: undo for the shell commands Claude runs

When a shell command from Claude would destroy something that git cannot bring back, AGF keeps a copy before the command runs. `/agf undo` puts it back.

```
❯ git switch new-checkout, please

● Bash(git switch new-checkout && git status -sb | head -n 1)
  ⎿  Switched to branch 'new-checkout'
     ## new-checkout

● Switched to new-checkout. The working tree was clean, so nothing was carried over or lost.

∷ agf: AGF kept 1 file that a command deleted or overwrote: .env. /agf undo brings it back.

❯ /agf undo
  ⎿  agf: From the answer that began at 14:52:
       back: .env
```

Claude reported that nothing was lost, yet the switch had overwritten the ignored `.env` and its key.

AGF (Agent Governance Framework) is a plugin for Claude Code. It does not watch the PowerShell tool yet, and it cannot see what a script deletes by itself. See [all limits](#what-it-does-not-do).

## Install

In a Claude Code session:

```
/plugin install agf --marketplace Wiktor-Potapczyk/agent-governance-framework
```

Then check that it works on your machine:

```
/agf check
```

## What Claude Code shows at the install

An install from a shell shows these lines. They may make you stop, so here is what they mean.

```
⚠ Review what agf@agent-governance-framework can do:
  ❯ A hook may approve or rewrite every shell command before you're asked
    Couldn't check what this hook does
  ❯ A hook may approve or rewrite every tool call before you're asked
    Couldn't check what this hook does
  To see all permissions, run `claude plugin details agf@agent-governance-framework`.
```

Claude Code cannot see from outside what a hook of a plugin will answer. So it names the most that such a hook could do.

AGF answers "ask" or "deny", or it leaves Claude Code's answer as it is. It never answers "allow" and never changes a command. You can check this in one file, [`hooks/register.js`](hooks/register.js).

## Why you may need it

Claude Code's `/rewind` covers files that Claude edited with its file tools. Its [documentation](https://code.claude.com/docs/en/checkpointing) says that a file which only Bash commands changed is not tracked. Git covers what you committed, or at least staged. Your `.env`, notes, local databases and uncommitted work may be in neither.

These four commands can lose your work without a warning. We tried each one with git 2.52, and each one reported success.

| Command | What can be gone |
|---|---|
| `git checkout other-branch` | Your `.env`, when git ignores it and the other branch has a file of that name. |
| `git checkout . && git clean -fd` | Your ignored `.env`, when its line in `.gitignore` is not committed yet. `git checkout .` takes the line back. |
| `git stash && git stash drop` | An older stash, when there was nothing to save. No stash is made, so the drop hits the older one. |
| `git checkout -- .` | A whole folder of untracked files, when git tracks a file of that name. |

## What it does with a command

| Answer | When | What happens |
|---|---|---|
| Nothing | The command destroys nothing that git lacks. That is nearly every command. | The command runs, and AGF says nothing. |
| Keeps a copy | The command destroys something that git cannot bring back. | AGF copies it, then the command runs. A line under Claude's answer names what is gone. |
| Asks you | The command is one of the cases below. | You see the reason and decide. When nobody is there to ask (`claude -p`), the command does not run. |
| Sends it back | AGF cannot tell what the command would hit, as in `rm -rf "$DIR"` with an unknown `$DIR`. | The command does not run. Claude reads why and writes it with a plain path. |

AGF asks you before a command that

- deletes the whole project, your home folder, or files in the folder where AGF keeps its copies,
- forces a push to a main branch,
- destroys git's own safety net (`git reflog expire --expire=now`, `git gc --prune=now`),
- or destroys more than 5,000 files or 200 MB. AGF keeps no copy of that much.

## Commands

| You type | What it does |
|---|---|
| `/agf` | Lists the copies of this project. |
| `/agf undo` | Brings back what the latest answer destroyed. Type it again to go one answer further back. |
| `/agf undo 2` | Brings back what command 2 of the list destroyed. |
| `/agf check` | Tests on a scratch folder that AGF works here. It takes a few seconds and costs no tokens. |

When a later version of a file stands in the place, AGF does not overwrite it. The copy goes next to it, as `NAME.agf-kept`.

## What it covers

- **Deletes:** `rm`, `unlink`, `shred`, `find -delete`, `find -exec rm`, `git clean`, `git rm`, `rsync --delete`, `git worktree remove`.
- **Overwrites:** `>`, `tee`, `cp`, `mv`, `ln -f`, `sed -i`, `perl -i`, `dd`, `truncate`, `sort -o`, `curl -o`, `wget -O`.
- **Uncommitted work:** `git reset --hard`, `git checkout`, `git switch`, `git restore`, `git stash` followed by a drop, and `--abort` of a merge or rebase.
- **Branches, tags and stashes:** `git branch -D`, `git branch -f`, `git tag -d`, `git stash drop`, `git stash clear`, and a branch that `git reset --hard HEAD~3` moves back.

AGF reads a command like a shell does: `cd`, variables, loops, functions, `$( ... )`, `bash -c '...'`, here-documents, `git -C DIR`. It covers subagents and background commands too.

It makes no copy of folders that tools usually build again. These are `node_modules`, `__pycache__`, `.next`, `.gradle` and similar ones. When git ignores them, `build`, `dist`, `out`, `target`, `coverage`, `venv`, `.venv` and `.cache` count too. AGF goes by the name, so a file of your own in there is lost as well. It makes no copy of temp folders either.

## What it does not do

- **No PowerShell yet.** AGF watches the Bash and Monitor tools. On Windows, Claude Code can also use PowerShell for its commands.
- **No view inside programs.** It does not see what a program deletes by itself: `python clean.py`, `python -c "..."`, `make clean`, `npm run clean`, `tar -x`, `tar --remove-files`, `rsync --remove-source-files`, `unzip -o`, a script file, a database command. So such a program can also delete AGF's own copies.
- **No second look.** The copy is taken before the command starts. What the same command writes first and then deletes is lost.
- **Not every git command.** Your own git shortcuts (aliases), `GIT_DIR=...` and `git --git-dir=...` get past it.
- **No other machines.** It does not reach into `ssh`, `docker exec`, `kubectl` or `wsl`.
- **No wall against attacks.** It protects against accidents, not against a program that wants to do harm.
- **No staging area.** The undo brings back contents. A staged change comes back as an unstaged one.
- **No file edits.** For what Claude changes with its file tools, use `/rewind`.

## Your copies

They stay on your machine, in Claude Code's data folder for the plugin, below `~/.claude/plugins/data/`. AGF has no server and no account, and makes no network requests or model calls of its own.

**Copies can hold secrets**, for example those in an `.env` file.

When a session starts, AGF deletes copies older than 14 days, and the oldest ones when all together pass 2 GB.

## What it costs in time

| Command | AGF adds |
|---|---|
| `ls`, `git status` and other harmless commands | nothing that could be measured |
| A command that AGF has to look at, such as `git switch main` or `rm` of a committed file | about 0.1 seconds |
| A command that destroys something, with a copy | about 0.25 seconds |

Measured on 2026-12-25 on one Windows 11 laptop (12 logical processors, git 2.52, Node 24). The test suite's stand-in played Claude Code, so Claude Code's own share is not included.

## How it is tested

- More than 1,700 automated tests. Most of them run commands in a real `bash` on scratch repositories, with a stand-in for Claude Code.
- AI agents wrote these tests from the written rules, before the fixes. They were not the agent that built AGF.
- As of 2026-12-27, the automated tests pass on Windows, Ubuntu and macOS. AGF was tried in real sessions only on Windows 11 with git 2.52, not yet on Linux or macOS.
- To run them yourself, you need Node 22 or later, git and bash: `node --test tests/*.test.mjs`.

## When AGF itself breaks

When AGF cannot look at a command, the command does not run, and the text says why.

When AGF does not load, a small shell script refuses the most dangerous commands, such as `rm`, `git reset --hard` and `git clean`.

## Report a problem

Open an issue in this repository. Leave out passwords, keys and the exact steps of an attack. Write that you have more to tell, and we agree on a private way to send it.

These are worth a report:

- AGF approves or changes a command.
- `/agf undo` writes a file anywhere but where the lost file was, or next to it.
- AGF sends anything over the network.
- A command that this page says AGF covers destroys something without a copy and without a question.

Name your system, the version of Claude Code (`claude --version`) and the version of AGF (`claude plugin list`). Only the latest release gets repairs.

## Requirements

- Claude Code 2.1.355 or later. Older versions are untested.
- git. Tried with 2.52 on Windows. Older versions are untested.
- On Windows, Git for Windows. Claude Code uses its Bash too.

## Turn it off, update it, remove it

```
claude plugin disable agf@agent-governance-framework
claude plugin update agf@agent-governance-framework
```

`--safe-mode`, `--bare` and the setting `disableAllHooks` also switch AGF off.

To remove it:

```
claude plugin uninstall agf@agent-governance-framework
claude plugin marketplace remove agent-governance-framework
```

The first line removes AGF from your settings and deletes its copies. To keep the copies, add `--keep-data`. The second line removes this repository from the list of places Claude Code installs from. The install had added it to your settings.

Hidden references below `refs/agf/` stay in each project where AGF kept a branch, tag or stash. An uninstall cannot reach into your projects. They take hardly any space, but they keep the old commits alive.

To list them, run this in the project:

```
git for-each-ref refs/agf
```

To remove them, run the command below. **The kept branches and stashes are then gone for good.**

```
git for-each-ref --format='delete %(refname)' refs/agf | git update-ref --stdin
```

## Licence

Apache-2.0. This project is not related to Microsoft's Agent Governance Toolkit.
