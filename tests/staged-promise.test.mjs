// Point 1: staged content is a loss when the command replaces the index: the promise.
import { after } from 'node:test'
import { judge } from '../src/judge.js'
import { bringBack, keep } from '../src/keep.js'
import { createNodeHost } from '../src/host-node.js'
import { cleanup } from './helpers.mjs'
import { promiseRows } from './helpers2.mjs'
import { STAGED_LOSING } from './rows2.mjs'

after(cleanup)
promiseRows('staged content: the promise', STAGED_LOSING, { judge, keep, bringBack, createNodeHost })
