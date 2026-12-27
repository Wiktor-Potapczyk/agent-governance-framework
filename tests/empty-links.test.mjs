// Point 6: empty files and links come back with a loss: the promise.
import { after } from 'node:test'
import { judge } from '../src/judge.js'
import { bringBack, keep } from '../src/keep.js'
import { createNodeHost } from '../src/host-node.js'
import { cleanup } from './helpers.mjs'
import { promiseRows, verdictRows } from './helpers2.mjs'
import { EMPTY_LOSING, EMPTY_VERDICTS } from './rows2.mjs'

after(cleanup)
promiseRows('empty files and links: the promise', EMPTY_LOSING, { judge, keep, bringBack, createNodeHost })
verdictRows('empty files and links alone', EMPTY_VERDICTS, { judge, createNodeHost })
