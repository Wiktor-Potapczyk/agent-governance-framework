#!/bin/sh
# Runs before a Bash command when the AGF module may not be there: a mod can fail without a word.
# Input: the PreToolUse hook's JSON. Exit code 0 lets the command run, 2 refuses it.
# It reads words, not Bash, so it can refuse a harmless command that only mentions a risky one.
# Only what sh itself has is used here, because nothing else is certain to exist.

# AGF_CALLS is 0 when the module is not looking after any call: it was there, but it is gone.
[ -n "$AGF_ALIVE" ] && [ "$AGF_ALIVE" = "$CLAUDE_CODE_SESSION_ID" ] && [ "$AGF_CALLS" != 0 ] && exit 0

input=
while IFS= read -r line || [ -n "$line" ]; do input="$input$line "; done

refuse() {
  echo "AGF is not running in this session, so this command was not run: it could destroy what nobody can bring back. Ask the person to run /reload-plugins or to restart Claude Code. To work without AGF, they can turn the plugin off with /plugin." >&2
  exit 2
}

seen= git= find= rsync= word=
# Looks at a piece of the command. What it noticed counts for the pieces after it too.
look() {
  for one in $1; do
    case $one in
      rm | */rm | unlink | */unlink | shred | */shred) refuse ;;
      git | */git) seen=1 git=1 word= ;;
      find | */find) seen=1 find=1 ;;
      rsync | */rsync) seen=1 rsync=1 ;;
    esac
    [ -n "$seen" ] || continue
    [ -n "$find" ] && case $one in -delete | -exec | -execdir | -ok | -okdir | -fprint* | -fls) refuse ;; esac
    [ -n "$rsync" ] && case $one in --del*) refuse ;; esac
    [ -n "$git" ] || continue
    # the last of these words counts, because options and their values can stand in front of it
    case $one in
      clean | restore | prune | --abort) refuse ;;
      reset | checkout | switch | stash | branch | worktree | push | reflog | gc) word=$one ;;
    esac
    case $word:$one in
      reset:--hard | reset:--merge) refuse ;;
      checkout:-- | checkout:. | checkout:--force | switch:--force | switch:--discard-changes) refuse ;;
      checkout:-[!-]*f* | checkout:-f* | switch:-[!-]*f* | switch:-f*) refuse ;;
      stash:drop | stash:clear | worktree:remove | reflog:expire | reflog:delete | gc:--prune*) refuse ;;
      branch:-D* | branch:-[!-]*D*) refuse ;;
      push:--force* | push:--mirror | push:--delete | push:+* | push::*) refuse ;;
      push:-f* | push:-d* | push:-[!-]*f* | push:-[!-]*d*) refuse ;;
    esac
  done
}

# The same for a piece with a quote in it: the command ends there.
look_before_quote() {
  IFS='"' # far quicker on a long text than ${1%%\"*}
  set -- $1
  IFS=$between
  look "$1"
}

set -f
between=" 	;&|()<>{}'\"\`\$"

# The command is the JSON string of the field "command" in tool_input. It ends at the first quote without a backslash.
key=
rest=${input#*\"tool_input\"}
until case ${rest%%\"*} in *:*) [ -n "$key" ] ;; *) false ;; esac; do
  case $rest in
    *\"command\"*) rest=${rest#*\"command\"} key=1 ;; # a description can have this text too, but no colon follows it
    *) IFS=$between; look "$input"; exit 0 ;; # not what Claude Code sends, so all of it counts
  esac
done
rest=${rest#*\"}

IFS='\'
set -- $rest
IFS=$between
escape=
for piece do
  if [ -n "$escape" ]; then
    case $piece in
      '') escape=; continue ;; # two backslashes: the next piece begins with plain text
      u00[4-7]* | u002[b-eB-E]*) refuse ;; # nobody writes a letter or a dash as a number, except to hide it
      u*) piece=${piece#?????} ;;
      *) piece=${piece#?} ;; # the n of \n
    esac
  fi
  escape=1
  case $piece in
    *\"*) look_before_quote "$piece"; break ;;
    *rm* | *git* | *find* | *rsync* | *unlink* | *shred*) look "$piece" ;;
    ?*) [ -z "$seen" ] || look "$piece" ;;
  esac
done
exit 0
