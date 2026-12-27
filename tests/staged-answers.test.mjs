// Point 1: near misses of staged content: fixed answers.
import { after } from 'node:test'
import { judge } from '../src/judge.js'
import { createNodeHost } from '../src/host-node.js'
import { cleanup } from './helpers.mjs'
import { verdictRows } from './helpers2.mjs'
import { STAGED_VERDICTS } from './rows2.mjs'

after(cleanup)
verdictRows('staged content: fixed answers', STAGED_VERDICTS, { judge, createNodeHost })
