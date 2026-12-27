// Point 10: arguments of functions, and the three cases that need no rewrite: the promise.
import { after } from 'node:test'
import { judge } from '../src/judge.js'
import { bringBack, keep } from '../src/keep.js'
import { createNodeHost } from '../src/host-node.js'
import { cleanup } from './helpers.mjs'
import { promiseRows } from './helpers2.mjs'
import { ARG_LOSING } from './rows2.mjs'

after(cleanup)
promiseRows('arguments and unknown names: the promise', ARG_LOSING, { judge, keep, bringBack, createNodeHost })
