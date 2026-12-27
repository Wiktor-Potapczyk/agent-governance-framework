// Reads a Bash command line into a tree. It runs nothing and expands nothing.
//
// parse(text) returns a list node, or throws Unreadable. The nodes:
//
//   list       items: [node]
//   and, or    left, right
//   not        body
//   pipe       parts: [node]
//   simple     assigns: [assign], words: [word], redirects: [redirect]
//   subshell   body, redirects                 ( ... ), and a command that ends with &
//   group      body, redirects                 { ...; }
//   if         clauses: [{ test, body }], otherwise, redirects
//   for        name, words or null, body, redirects
//   loop       test, body, redirects           while, until, for ((;;))
//   case       word, arms: [{ patterns, body }], redirects
//   function   name, body
//   check      words, redirects                [[ ... ]] and (( ... ))
//
// assign:   { name, append, value: word } or { name, append, items: [word] }
// redirect: { op, fd, target: word } or, for << and <<<, { op, fd, text: word }
// word:     { raw, parts: [part] }
//
//   text       value, quoted
//   param      name, op, arg, with, index, length, indirect, quoted
//   command    body, quoted                    $( ... ) and backticks
//   math       raw, parts, quoted              $(( ... ))
//   process    body                            <( ... ) and >( ... )

export class Unreadable extends Error {}

export function parse(text) {
  return new Reader(text).program()
}

/** A word that stands for exactly this text. */
export const literal = value => ({ raw: value, parts: [{ type: 'text', value, quoted: true }] })

const DEPTH = 200
const ENDS_WORD = ' \t\n;&|<>()'
const CLOSES = ['then', 'elif', 'else', 'fi', 'do', 'done', 'esac', '}'] // no command begins with these
const COMPOUND = ['{', 'if', 'for', 'select', 'while', 'until', 'case', '[[']
const DECLARES = new Set(['export', 'declare', 'typeset', 'local', 'readonly'])
const REDIRECT = /(\d+|\{[A-Za-z_]\w*\})?(<<<|<<-|<<|<>|<&|<|>>|>&|>\||>)|()(&>>|&>)/y
const ASSIGN = /^([A-Za-z_]\w*)(\+)?=/
const ASSIGN_ITEM = /^([A-Za-z_]\w*)\[[^\]]*\]\+?=/
const ESCAPES = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v' }

class Reader {
  constructor(text, depth = 0) {
    this.text = text
    this.at = 0
    this.depth = depth
    this.documents = []
    this.extglob = /\bextglob\b/.test(text)
  }

  // --- characters ---

  get char() { return this.text[this.at] }
  get done() { return this.at >= this.text.length }
  looking(at) { return this.text.startsWith(at, this.at) }

  take(what) {
    if (!this.looking(what)) return false
    this.at += what.length
    return true
  }

  match(sticky) {
    sticky.lastIndex = this.at
    const found = sticky.exec(this.text)
    if (found) this.at = sticky.lastIndex
    return found
  }

  fail(why) { throw new Unreadable(`${why}, character ${this.at + 1}`) }

  close(what) {
    this.lines()
    if (!this.take(what)) this.fail(`expected ${what}`)
  }

  /** A word with a meaning of its own, such as `then`, standing alone. */
  keyword(word) {
    if (!this.looking(word)) return false
    const next = this.text[this.at + word.length]
    return next === undefined || ENDS_WORD.includes(next)
  }

  takeKeyword(word) { return this.keyword(word) && this.take(word) }

  expect(word) {
    this.lines()
    if (!this.takeKeyword(word)) this.fail(`expected ${word}`)
  }

  /** Spaces, joined lines and a comment. */
  blank() {
    for (;;) {
      if (this.char === ' ' || this.char === '\t') this.at++
      else if (this.looking('\\\n')) this.at += 2
      else if (this.char === '#') while (!this.done && this.char !== '\n') this.at++
      else return
    }
  }

  /** The end of a line. The here-documents that began on it follow. */
  newline() {
    if (!this.take('\n')) return false
    for (const document of this.documents.splice(0)) this.hereDocument(document)
    return true
  }

  lines() { do this.blank(); while (this.newline()) }

  // --- commands ---

  program() {
    const tree = this.list(() => false)
    if (!this.done) this.fail(`unexpected ${this.char}`)
    for (const { redirect } of this.documents) redirect.text = literal('')
    return tree
  }

  list(stop) {
    if (++this.depth > DEPTH) this.fail('nested too deeply')
    const items = []
    for (;;) {
      this.lines()
      if (this.done || stop()) break
      items.push(this.andOr())
      this.blank()
      if (this.done || stop()) break
      if (this.looking(';;') || this.looking(';&')) this.fail('unexpected ;')
      if (this.take('&')) items.push(apart(items.pop()))
      else if (!this.take(';') && this.char !== '\n') this.fail(`unexpected ${this.char}`)
    }
    this.depth--
    return { type: 'list', items }
  }

  andOr() {
    let left = this.pipeline()
    for (;;) {
      this.blank()
      const type = this.take('&&') ? 'and' : this.take('||') ? 'or' : null
      if (!type) return left
      this.lines()
      left = { type, left, right: this.pipeline() }
    }
  }

  pipeline() {
    this.blank()
    if (this.takeKeyword('!')) return { type: 'not', body: this.pipeline() }
    if (this.takeKeyword('time')) {
      this.blank()
      if (this.takeKeyword('-p')) this.blank()
      return this.done || '\n;&|)'.includes(this.char) ? { type: 'list', items: [] } : this.pipeline()
    }
    const parts = [this.command()]
    for (;;) {
      this.blank()
      if (this.looking('||') || !this.take('|')) break
      this.take('&')
      this.lines()
      parts.push(this.command())
    }
    return parts.length > 1 ? { type: 'pipe', parts } : parts[0]
  }

  command() {
    this.blank()
    if (this.looking('((')) {
      const math = this.math(2)
      if (math) return this.redirected({ type: 'check', words: [{ raw: math.raw, parts: [math] }] })
    }
    if (this.take('(')) {
      const body = this.list(() => this.looking(')'))
      this.close(')')
      return this.redirected({ type: 'subshell', body })
    }
    if (this.takeKeyword('{')) return this.redirected(this.group())
    if (this.takeKeyword('if')) return this.redirected(this.ifCommand())
    if (this.takeKeyword('for') || this.takeKeyword('select')) return this.redirected(this.forCommand())
    if (this.takeKeyword('while') || this.takeKeyword('until')) {
      const test = this.list(() => this.keyword('do'))
      return this.redirected({ type: 'loop', test, body: this.doBlock() })
    }
    if (this.takeKeyword('case')) return this.redirected(this.caseCommand())
    if (this.takeKeyword('[[')) return this.redirected(this.testCommand())
    if (this.takeKeyword('coproc')) {
      this.blank()
      const start = this.at
      const isNamed = this.match(/[A-Za-z_]\w*[ \t]+/y) && (this.char === '(' || COMPOUND.some(word => this.keyword(word)))
      if (!isNamed) this.at = start // then the word is the program
      return apart(this.command())
    }
    if (this.takeKeyword('function')) {
      this.blank()
      const name = this.word().raw
      this.blank()
      if (this.take('(')) this.close(')')
      return this.functionBody(name)
    }
    const stray = CLOSES.find(word => this.keyword(word))
    if (stray) this.fail(`unexpected ${stray}`)
    return this.simple()
  }

  redirected(node) {
    node.redirects = []
    for (;;) {
      this.blank()
      const redirect = this.redirect()
      if (!redirect) return node
      node.redirects.push(redirect)
    }
  }

  group() {
    const body = this.list(() => this.keyword('}'))
    this.expect('}')
    return { type: 'group', body }
  }

  functionBody(name) {
    this.lines()
    return { type: 'function', name, body: this.command() }
  }

  ifCommand() {
    const clauses = []
    do {
      const test = this.list(() => this.keyword('then'))
      this.expect('then')
      const body = this.list(() => this.keyword('elif') || this.keyword('else') || this.keyword('fi'))
      clauses.push({ test, body })
    } while (this.takeKeyword('elif'))
    const otherwise = this.takeKeyword('else') ? this.list(() => this.keyword('fi')) : null
    this.expect('fi')
    return { type: 'if', clauses, otherwise }
  }

  forCommand() {
    this.blank()
    if (this.looking('((')) {
      const math = this.math(2) ?? this.fail('unreadable for')
      this.blank()
      this.take(';')
      const test = { type: 'check', words: [{ raw: math.raw, parts: [math] }], redirects: [] }
      return { type: 'loop', test, body: this.doBlock() }
    }
    const name = this.match(/[A-Za-z_]\w*/y)?.[0] ?? this.fail('for without a name')
    this.lines()
    let words = null
    if (this.takeKeyword('in')) {
      words = []
      for (this.blank(); !this.done && this.char !== '\n' && this.char !== ';'; this.blank()) words.push(this.word())
    }
    this.take(';')
    return { type: 'for', name, words, body: this.doBlock() }
  }

  doBlock() {
    this.lines()
    if (this.takeKeyword('{')) return this.group().body
    this.expect('do')
    const body = this.list(() => this.keyword('done'))
    this.expect('done')
    return body
  }

  caseCommand() {
    this.blank()
    const word = this.word()
    this.expect('in')
    const arms = []
    for (;;) {
      this.lines()
      if (this.takeKeyword('esac')) return { type: 'case', word, arms }
      if (this.done) this.fail('case without esac')
      this.take('(')
      const patterns = []
      do {
        this.blank()
        patterns.push(this.word())
        this.blank()
      } while (this.take('|'))
      this.close(')')
      const body = this.list(() => this.looking(';;') || this.looking(';&') || this.keyword('esac'))
      if (!this.take(';;&') && !this.take(';;')) this.take(';&')
      arms.push({ patterns, body })
    }
  }

  testCommand() {
    const words = []
    for (;;) {
      this.lines()
      if (this.takeKeyword(']]')) return { type: 'check', words }
      if (this.done) this.fail('[[ without ]]')
      if ('&|()<>'.includes(this.char)) { this.at++; continue }
      const word = this.word({ extglob: true })
      words.push(word)
      if (word.raw === '=~') {
        this.blank()
        words.push(this.word({ regex: true }))
      }
    }
  }

  simple() {
    const node = { type: 'simple', assigns: [], words: [], redirects: [] }
    const start = this.at
    for (;;) {
      this.blank()
      if (this.done) break
      const redirect = this.redirect()
      if (redirect) { node.redirects.push(redirect); continue }
      if (this.char === '(') {
        const named = node.words.length === 1 && !node.assigns.length && !node.redirects.length
        if (named && this.match(/\([ \t]*\)/y)) return this.functionBody(node.words[0].raw)
        this.fail('unexpected (')
      }
      const processes = this.looking('<(') || this.looking('>(')
      if (ENDS_WORD.includes(this.char) && !processes) break
      const word = this.word()
      const mayAssign = !node.words.length || DECLARES.has(node.words[0].raw)
      const assign = mayAssign && this.assign(word)
      if (assign) node.assigns.push(assign)
      else node.words.push(word)
    }
    if (this.at === start || !(node.words.length || node.assigns.length || node.redirects.length)) {
      this.fail(this.done ? 'unexpected end' : `unexpected ${this.char}`)
    }
    return node
  }

  assign(word) {
    const first = word.parts[0]
    if (first?.type !== 'text' || first.quoted) return null
    const item = ASSIGN_ITEM.exec(word.raw)
    if (item) return { name: item[1], append: true, items: [word] }
    const found = ASSIGN.exec(first.value)
    if (!found) return null
    const [prefix, name, append] = found
    if (word.raw === prefix && this.take('(')) {
      const items = []
      for (this.lines(); !this.take(')'); this.lines()) {
        if (this.done) this.fail('array without )')
        items.push(this.word())
      }
      return { name, append: Boolean(append), items }
    }
    const rest = first.value.slice(prefix.length)
    const parts = [...(rest ? [{ ...first, value: rest }] : []), ...word.parts.slice(1)]
    return { name, append: Boolean(append), value: { raw: word.raw.slice(prefix.length), parts } }
  }

  redirect() {
    const start = this.at
    const found = this.match(REDIRECT)
    if (!found) return null
    const fd = found[1] ?? null
    const op = found[2] ?? found[4]
    if (!fd && (op === '<' || op === '>') && this.char === '(') { this.at = start; return null }
    this.blank()
    if (op === '<<' || op === '<<-') {
      const end = this.word()
      const redirect = { op, fd, text: null }
      const isLiteral = /['"\\]/.test(end.raw)
      const name = isLiteral ? end.parts.map(part => part.value ?? '').join('') : end.raw
      this.documents.push({ redirect, end: name, tabs: op === '<<-', isLiteral })
      return redirect
    }
    const word = this.word()
    return op === '<<<' ? { op, fd, text: word } : { op, fd, target: word }
  }

  hereDocument({ redirect, end, tabs, isLiteral }) {
    const lines = []
    while (!this.done) {
      const stop = this.text.indexOf('\n', this.at)
      let line = this.text.slice(this.at, stop < 0 ? undefined : stop)
      this.at = stop < 0 ? this.text.length : stop + 1
      if (tabs) line = line.replace(/^\t+/, '')
      if (line === end) break
      lines.push(line + '\n')
    }
    const body = lines.join('')
    if (isLiteral) { redirect.text = literal(body); return }
    const reader = new Reader(body, this.depth)
    redirect.text = { raw: body, parts: reader.quoted(null) }
  }

  // --- words ---

  word({ regex = false, extglob = this.extglob } = {}) {
    const start = this.at
    const parts = []
    let depth = 0
    while (!this.done) {
      const c = this.char
      if (c === '\\') {
        if (this.take('\\\n')) continue
        this.at++
        add(parts, this.done ? '\\' : this.char, true)
        this.at++
      } else if (c === "'") {
        add(parts, this.singleQuoted(), true)
      } else if (c === '"') {
        this.at++
        add(parts, '', true)
        parts.push(...this.quoted('"'))
      } else if (c === '$') {
        this.dollar(parts, false)
      } else if (c === '`') {
        parts.push(this.backticks(false))
      } else if ((c === '<' || c === '>') && this.text[this.at + 1] === '(' && !regex && !depth) {
        this.at += 2
        const body = this.list(() => this.looking(')'))
        this.close(')')
        parts.push({ type: 'process', body })
      } else if (c === '(' && (regex || depth || (extglob && endsWithGlobSign(parts)))) {
        depth++
        add(parts, c, false)
        this.at++
      } else if (c === ')' && depth) {
        depth--
        add(parts, c, false)
        this.at++
      } else if (regex ? /\s/.test(c) && !depth : ENDS_WORD.includes(c) && !depth) {
        break
      } else {
        add(parts, c, false)
        this.at++
      }
    }
    if (this.at === start) this.fail(this.done ? 'unexpected end' : `unexpected ${this.char}`)
    return { raw: this.text.slice(start, this.at), parts }
  }

  singleQuoted() {
    const end = this.text.indexOf("'", this.at + 1)
    if (end < 0) this.fail("unclosed '")
    const value = this.text.slice(this.at + 1, end)
    this.at = end + 1
    return value
  }

  /** The inside of double quotes, or with `null` a whole here-document. */
  quoted(end) {
    const parts = []
    for (;;) {
      if (this.done) {
        if (end === null) return parts
        this.fail('unclosed "')
      }
      const c = this.char
      if (c === end) { this.at++; return parts }
      if (c === '\\') {
        const next = this.text[this.at + 1]
        if (next === '\n') this.at += 2
        else if (next === '$' || next === '`' || next === '\\' || (next === '"' && end)) {
          add(parts, next, true)
          this.at += 2
        } else {
          add(parts, c, true)
          this.at++
        }
      } else if (c === '$') this.dollar(parts, true)
      else if (c === '`') parts.push(this.backticks(true))
      else {
        const stop = this.text.slice(this.at).search(/["\\$`]/)
        const until = stop < 0 ? this.text.length : this.at + Math.max(stop, 1)
        add(parts, this.text.slice(this.at, until), true)
        this.at = until
      }
    }
  }

  backticks(quoted) {
    let inner = ''
    for (this.at++; !this.take('`');) {
      if (this.done) this.fail('unclosed `')
      const next = this.text[this.at + 1]
      if (this.char === '\\' && (next === '`' || next === '\\' || next === '$' || (quoted && next === '"'))) this.at++
      inner += this.char
      this.at++
    }
    return { type: 'command', body: new Reader(inner, this.depth + 1).program(), quoted }
  }

  dollar(parts, quoted) {
    const next = this.text[this.at + 1]
    if (next === '(') {
      const math = this.looking('$((') && this.math(3)
      if (math) { parts.push({ ...math, quoted }); return }
      this.at += 2
      const body = this.list(() => this.looking(')'))
      this.close(')')
      parts.push({ type: 'command', body, quoted })
    } else if (next === '{') {
      parts.push(this.braces(quoted))
    } else if (next === "'" && !quoted) {
      this.at += 2
      add(parts, this.escapedText(), true)
    } else if (next === '"' && !quoted) {
      this.at++
    } else {
      this.at++
      const name = this.match(/[A-Za-z_]\w*|[0-9@*#?$!-]/y)?.[0]
      if (name) parts.push({ type: 'param', name, quoted })
      else add(parts, '$', quoted)
    }
  }

  /** The inside of $'...'. */
  escapedText() {
    let value = ''
    for (;;) {
      if (this.done) this.fail("unclosed $'")
      const c = this.text[this.at++]
      if (c === "'") return value
      if (c !== '\\') { value += c; continue }
      const code = this.match(/x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([0-7]{1,3})/y)
      if (code) {
        const number = code[4] ? parseInt(code[4], 8) : parseInt(code[1] ?? code[2] ?? code[3], 16)
        value += number <= 0x10ffff ? String.fromCodePoint(number) : ''
      } else {
        const escaped = this.text[this.at++] ?? ''
        value += ESCAPES[escaped] ?? (`'"\\?`.includes(escaped) ? escaped : '\\' + escaped)
      }
    }
  }

  /** Arithmetic after `skip` characters, or null when the brackets do not fit. */
  math(skip) {
    const start = this.at
    const parts = []
    this.at += skip
    const inside = this.at
    for (let depth = 0; !this.done;) {
      const c = this.char
      if (c === '$') this.dollar(parts, true)
      else if (c === '`') parts.push(this.backticks(true))
      else if (c === ')' && !depth) {
        if (!this.looking('))')) break
        const raw = this.text.slice(inside, this.at)
        this.at += 2
        return { type: 'math', raw, parts, quoted: false }
      } else {
        if (c === '(') depth++
        if (c === ')') depth--
        this.at++
      }
    }
    this.at = start
    return null
  }

  /** ${...} in all its forms. */
  braces(quoted) {
    this.at += 2
    if (/[\s|]/.test(this.char ?? '')) {
      this.take('|')
      const body = this.list(() => this.keyword('}'))
      this.close('}')
      return { type: 'command', body, quoted }
    }
    const part = { type: 'param', quoted }
    if (this.match(/#(?=[A-Za-z_0-9@*])/y)) part.length = true
    else if (this.match(/!(?=[A-Za-z_0-9@*])/y)) part.indirect = true
    part.name = this.match(/[A-Za-z_]\w*|\d+|[@*#?$!-]/y)?.[0] ?? this.fail('unreadable ${}')
    if (this.take('[')) {
      part.index = this.until(']', quoted)
      this.at++
    }
    if (this.take('}')) return part
    const op = this.match(/:[-=?+]|[-=?+]|##?|%%?|\/[/#%]?|\^\^?|,,?|@[A-Za-z]?|\*|:/y)?.[0]
    if (!op) this.fail('unreadable ${}')
    part.op = op
    const keepsQuotes = quoted && /^:?[-=?+]$/.test(op)
    if (op[0] === '/' || op === ':') {
      const separator = op === ':' ? ':' : '/'
      part.arg = this.until(separator + '}', keepsQuotes)
      if (this.take(separator)) part.with = this.until('}', keepsQuotes)
    } else {
      part.arg = this.until('}', keepsQuotes)
    }
    if (!this.take('}')) this.fail('unclosed ${')
    return part
  }

  /** A word inside ${...}, up to one of `ends`. */
  until(ends, keepsQuotes) {
    const start = this.at
    const parts = []
    for (;;) {
      if (this.done) this.fail('unclosed ${')
      const c = this.char
      if (ends.includes(c)) return { raw: this.text.slice(start, this.at), parts }
      if (c === '\\') {
        this.at++
        if (this.char !== '\n') add(parts, this.char ?? '', true)
        this.at++
      } else if (c === "'" && !keepsQuotes) add(parts, this.singleQuoted(), true)
      else if (c === '"') {
        this.at++
        add(parts, '', true)
        parts.push(...this.quoted('"'))
      } else if (c === '$') this.dollar(parts, false)
      else if (c === '`') parts.push(this.backticks(false))
      else {
        add(parts, c, false)
        this.at++
      }
    }
  }
}

/** A command in the background runs in a shell of its own. */
const apart = node => ({ type: 'subshell', body: { type: 'list', items: [node] }, redirects: [] })

function add(parts, value, quoted) {
  const last = parts.at(-1)
  if (last?.type === 'text' && last.quoted === quoted) last.value += value
  else parts.push({ type: 'text', value, quoted })
}

function endsWithGlobSign(parts) {
  const last = parts.at(-1)
  return last?.type === 'text' && !last.quoted && /[?*+@!]$/.test(last.value)
}
