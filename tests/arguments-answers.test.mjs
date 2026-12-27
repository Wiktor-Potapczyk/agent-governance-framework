// Point 10: arguments and unknown names: fixed answers.
import { after } from 'node:test'
import { judge } from '../src/judge.js'
import { createNodeHost } from '../src/host-node.js'
import { cleanup } from './helpers.mjs'
import { verdictRows } from './helpers2.mjs'
import { ARG_VERDICTS } from './rows2.mjs'

after(cleanup)
verdictRows('arguments and unknown names: fixed answers', ARG_VERDICTS, { judge, createNodeHost })
