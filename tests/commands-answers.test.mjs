// Point 4: the new commands and their near misses: fixed answers.
import { after } from 'node:test'
import { judge } from '../src/judge.js'
import { createNodeHost } from '../src/host-node.js'
import { cleanup } from './helpers.mjs'
import { verdictRows } from './helpers2.mjs'
import { COMMAND_VERDICTS } from './rows2.mjs'

after(cleanup)
verdictRows('new commands: fixed answers', COMMAND_VERDICTS, { judge, createNodeHost })
