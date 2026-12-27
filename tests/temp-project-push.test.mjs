// Points 7, 8 and 9: unknown names in a temp folder, find and rsync on the project, forced pushes.
import { after } from 'node:test'
import { judge } from '../src/judge.js'
import { createNodeHost } from '../src/host-node.js'
import { cleanup } from './helpers.mjs'
import { verdictRows } from './helpers2.mjs'
import { PROJECT_VERDICTS, PUSH_VERDICTS, TEMP_VERDICTS } from './rows2.mjs'

after(cleanup)
verdictRows('unknown names in a temp folder', TEMP_VERDICTS, { judge, createNodeHost })
verdictRows('find and rsync on the project', PROJECT_VERDICTS, { judge, createNodeHost })
verdictRows('forced pushes', PUSH_VERDICTS, { judge, createNodeHost })
