// Point 4: shred, install, perl -i, git mv -f, rsync, --skip, stash with drop or clear: the promise.
import { after } from 'node:test'
import { judge } from '../src/judge.js'
import { bringBack, keep } from '../src/keep.js'
import { createNodeHost } from '../src/host-node.js'
import { cleanup } from './helpers.mjs'
import { promiseRows } from './helpers2.mjs'
import { COMMAND_LOSING } from './rows2.mjs'

after(cleanup)
promiseRows('new commands: the promise', COMMAND_LOSING, { judge, keep, bringBack, createNodeHost })
