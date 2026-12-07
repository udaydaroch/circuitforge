// A small C compiler: C source -> async JavaScript.
//
// Supports the practical subset of C used for microcontroller programming:
//   int/long/short/char/float/double/bool/byte/unsigned..., const, String/char*
//   1-D and multi-dimensional arrays with initialiser lists, char arrays from strings
//   functions (with prototypes, recursion), if/else, while, do/while, for, switch,
//   break/continue/return, all C operators incl. ternary, compound assignment, casts,
//   sizeof, #define constants, #include (ignored), printf-style output.
// Not supported: pointers (other than char* strings), structs, unions, goto,
// function-like macros.
//
// The generated code calls the board runtime through the object `$`.

export interface CompileError { line: number; col: number; message: string }
export type CompileResult =
  | { ok: true; js: string; entry: 'arduino' | 'main' }
  | { ok: false; errors: CompileError[] };

class CError extends Error {
  constructor(message: string, public line: number, public col: number) { super(message); }
}

// ------------------------------------------------------------------ lexer
type TokKind = 'num' | 'str' | 'char' | 'id' | 'op' | 'eof';
interface Tok { kind: TokKind; value: string; line: number; col: number; isFloat?: boolean; num?: number }

const PUNCT = [
  '<<=', '>>=', '...',
  '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '==', '!=', '<=', '>=', '&&', '||', '->', '::',
  '(', ')', '{', '}', '[', ']', ';', ',', '.', '?', ':', '+', '-', '*', '/', '%', '&', '|', '^', '~', '!', '=', '<', '>',
];

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', '0': '\0', '\\': '\\', "'": "'", '"': '"', a: '\x07', b: '\b', f: '\f', v: '\v' };

function lex(src: string): Tok[] {
  const toks: Tok[] = [];
  const macros = new Map<string, Tok[]>();
  let i = 0, line = 1, col = 1, atLineStart = true;

  const adv = (n = 1) => {
    for (let k = 0; k < n; k++) {
      if (src[i] === '\n') { line++; col = 1; atLineStart = true; } else col++;
      i++;
    }
  };

  const readEscaped = (quote: string): string => {
    let out = '';
    while (i < src.length && src[i] !== quote) {
      if (src[i] === '\n') throw new CError('Unterminated literal', line, col);
      if (src[i] === '\\') {
        adv();
        const c = src[i];
        if (c === 'x') {
          let hex = ''; adv();
          while (/[0-9a-fA-F]/.test(src[i] ?? '') && hex.length < 2) { hex += src[i]; adv(); }
          out += String.fromCharCode(parseInt(hex || '0', 16));
          continue;
        }
        out += ESCAPES[c] ?? c;
        adv();
      } else { out += src[i]; adv(); }
    }
    if (src[i] !== quote) throw new CError('Unterminated literal', line, col);
    adv();
    return out;
  };

  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { adv(); continue; }
    if (/\s/.test(c)) { adv(); continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') adv(); continue; }
    if (c === '/' && src[i + 1] === '*') {
      const sl = line, sc = col; adv(2);
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) adv();
      if (i >= src.length) throw new CError('Unterminated comment', sl, sc);
      adv(2); continue;
    }
    if (c === '#' && atLineStart) {
      const dl = line, dc = col;
      let text = '';
      while (i < src.length && src[i] !== '\n') {
        if (src[i] === '\\' && src[i + 1] === '\n') { adv(2); text += ' '; continue; }
        text += src[i]; adv();
      }
      text = text.replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '');
      const m = /^#\s*(\w+)\s*(.*)$/.exec(text.trim());
      if (!m) continue;
      const [, directive, rest] = m;
      if (directive === 'include' || directive === 'pragma') continue;
      if (directive === 'define') {
        const dm = /^([A-Za-z_]\w*)(\()?/.exec(rest);
        if (!dm) throw new CError('Bad #define', dl, dc);
        if (dm[2]) throw new CError('Function-like macros are not supported; write a function instead', dl, dc);
        const body = rest.slice(dm[1].length);
        const bodyToks = body.trim() ? lex(body).slice(0, -1).map((t) => ({ ...t, line: dl, col: dc })) : [];
        macros.set(dm[1], bodyToks);
        continue;
      }
      if (directive === 'undef') { macros.delete(rest.trim()); continue; }
      throw new CError(`Unsupported directive #${directive}`, dl, dc);
    }
    atLineStart = false;
    const sl = line, sc = col;

    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      let text = '';
      let isFloat = false, num: number;
      if (c === '0' && /[xX]/.test(src[i + 1] ?? '')) {
        adv(2);
        while (/[0-9a-fA-F]/.test(src[i] ?? '')) { text += src[i]; adv(); }
        num = parseInt(text, 16);
      } else if (c === '0' && /[bB]/.test(src[i + 1] ?? '')) {
        adv(2);
        while (/[01]/.test(src[i] ?? '')) { text += src[i]; adv(); }
        num = parseInt(text, 2);
      } else {
        while (/[0-9.]/.test(src[i] ?? '')) { if (src[i] === '.') isFloat = true; text += src[i]; adv(); }
        if (/[eE]/.test(src[i] ?? '')) {
          isFloat = true; text += src[i]; adv();
          if (/[+-]/.test(src[i] ?? '')) { text += src[i]; adv(); }
          while (/[0-9]/.test(src[i] ?? '')) { text += src[i]; adv(); }
        }
        num = parseFloat(text);
      }
      while (/[uUlLfF]/.test(src[i] ?? '')) { if (/[fF]/.test(src[i]) && text.includes('.')) isFloat = true; adv(); }
      if (Number.isNaN(num)) throw new CError(`Bad number literal`, sl, sc);
      toks.push({ kind: 'num', value: text, num, isFloat, line: sl, col: sc });
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let text = '';
      while (/[A-Za-z0-9_]/.test(src[i] ?? '')) { text += src[i]; adv(); }
      toks.push({ kind: 'id', value: text, line: sl, col: sc });
      continue;
    }
    if (c === '"') {
      adv();
      let s = readEscaped('"');
      // Adjacent string literals concatenate.
      for (;;) {
        let j = i;
        while (j < src.length && /\s/.test(src[j])) j++;
        if (src[j] !== '"') break;
        while (i < j) adv();
        adv();
        s += readEscaped('"');
      }
      toks.push({ kind: 'str', value: s, line: sl, col: sc });
      continue;
    }
    if (c === "'") {
      adv();
      const s = readEscaped("'");
      if (s.length !== 1) throw new CError('Character literal must contain one character', sl, sc);
      toks.push({ kind: 'num', value: s, num: s.charCodeAt(0), isFloat: false, line: sl, col: sc });
      continue;
    }
    const p = PUNCT.find((p) => src.startsWith(p, i));
    if (!p) throw new CError(`Unexpected character '${c}'`, sl, sc);
    adv(p.length);
    toks.push({ kind: 'op', value: p, line: sl, col: sc });
  }
  toks.push({ kind: 'eof', value: '<end of file>', line, col });

  // Expand object-like macros.
  if (macros.size === 0) return toks;
  const expand = (list: Tok[], depth: number): Tok[] => {
    if (depth > 30) throw new CError('Macro expansion too deep (recursive #define?)', list[0]?.line ?? 1, 1);
    const out: Tok[] = [];
    for (const t of list) {
      if (t.kind === 'id' && macros.has(t.value)) {
        out.push(...expand(macros.get(t.value)!.map((m) => ({ ...m, line: t.line, col: t.col })), depth + 1));
      } else out.push(t);
    }
    return out;
  };
  return expand(toks, 0);
}

// ------------------------------------------------------------------ AST
type Base = 'int' | 'float' | 'bool' | 'char' | 'void' | 'string';
interface CType { base: Base; dims: number }
type N = any; // AST nodes are plain objects tagged with `k`

const BASE_WORDS = new Set([
  'int', 'long', 'short', 'float', 'double', 'char', 'bool', 'boolean', 'byte', 'void', 'unsigned', 'signed', 'String', 'word',
  'int8_t', 'uint8_t', 'int16_t', 'uint16_t', 'int32_t', 'uint32_t', 'int64_t', 'uint64_t', 'size_t',
]);
const QUALIFIERS = new Set(['const', 'static', 'volatile', 'register', 'extern', 'inline']);

// ------------------------------------------------------------------ parser
class Parser {
  i = 0;
  constructor(private t: Tok[]) {}

  peek(o = 0) { return this.t[Math.min(this.i + o, this.t.length - 1)]; }
  next() { return this.t[this.i++] ?? this.t[this.t.length - 1]; }
  is(v: string, o = 0) { const t = this.peek(o); return (t.kind === 'op' || t.kind === 'id') && t.value === v; }
  eat(v: string) { if (this.is(v)) { this.i++; return true; } return false; }
  err(msg: string, t = this.peek()): never { throw new CError(msg, t.line, t.col); }
  expect(v: string) {
    if (!this.is(v)) {
      const t = this.peek();
      this.err(`Expected '${v}' but found '${t.value}'` + (v === ';' ? ' (missing semicolon?)' : ''), v === ';' ? this.t[this.i - 1] ?? t : t);
    }
    return this.next();
  }
  ident() {
    const t = this.peek();
    if (t.kind !== 'id') this.err(`Expected a name but found '${t.value}'`);
    return this.next();
  }

  isTypeStart(o = 0) {
    const t = this.peek(o);
    return t.kind === 'id' && (BASE_WORDS.has(t.value) || QUALIFIERS.has(t.value));
  }

  parseType(): CType & { isConst: boolean } {
    const start = this.peek();
    let isConst = false;
    const words: string[] = [];
    while (this.isTypeStart()) {
      const w = this.next().value;
      if (w === 'const') isConst = true;
      else if (!QUALIFIERS.has(w)) words.push(w);
    }
    if (this.is('struct') || this.is('union') || this.is('enum')) this.err(`'${this.peek().value}' is not supported`);
    let base: Base;
    if (words.length === 0) {
      if (isConst) base = 'int'; else this.err('Expected a type', start);
    }
    if (words.includes('void')) base = 'void';
    else if (words.includes('float') || words.includes('double')) base = 'float';
    else if (words.includes('bool') || words.includes('boolean')) base = 'bool';
    else if (words.includes('String')) base = 'string';
    else if (words.includes('char') && !words.includes('unsigned') && !words.includes('signed')) base = 'char';
    else base = 'int';
    if (this.is('*')) {
      this.next();
      if (base === 'char') base = 'string';
      else this.err('Pointers are not supported in this simulator (use arrays instead)');
      if (this.is('*')) this.err('Pointers are not supported in this simulator');
      if (this.eat('const')) isConst = true;
    }
    if (this.is('&')) this.err('References are not supported; pass arrays or use return values');
    return { base: base!, dims: 0, isConst };
  }

  program(): N {
    const items: N[] = [];
    while (this.peek().kind !== 'eof') {
      if (this.eat(';')) continue;
      if (this.is('typedef')) this.err("'typedef' is not supported");
      if (!this.isTypeStart()) this.err(`Expected a declaration but found '${this.peek().value}'`);
      const typeTok = this.peek();
      const type = this.parseType();
      const nameTok = this.ident();
      if (this.is('(')) items.push(this.funcRest(type, nameTok));
      else items.push(this.varDeclRest(type, nameTok, typeTok));
    }
    return { k: 'Program', items };
  }

  funcRest(ret: CType, nameTok: Tok): N {
    this.expect('(');
    const params: N[] = [];
    if (this.is('void') && this.is(')', 1)) this.next();
    while (!this.is(')')) {
      const pt = this.parseType();
      let name = `_p${params.length}`;
      if (this.peek().kind === 'id') name = this.next().value;
      let dims = 0;
      while (this.eat('[')) { if (!this.is(']')) this.expr(); this.expect(']'); dims++; }
      params.push({ name, type: { base: pt.base, dims } });
      if (!this.eat(',')) break;
    }
    this.expect(')');
    if (this.eat(';')) return { k: 'Proto', name: nameTok.value, ret, params, line: nameTok.line };
    const body = this.block();
    return { k: 'Func', name: nameTok.value, ret, params, body, line: nameTok.line, col: nameTok.col };
  }

  varDeclRest(type: CType & { isConst: boolean }, firstName: Tok, typeTok: Tok): N {
    if (type.base === 'void') this.err("Variables can't have type 'void'", firstName);
    const decls: N[] = [];
    let nameTok = firstName;
    for (;;) {
      const dims: (N | null)[] = [];
      while (this.eat('[')) { dims.push(this.is(']') ? null : this.assign()); this.expect(']'); }
      let init: N = null;
      if (this.eat('=')) init = this.is('{') ? this.initList() : this.assign();
      decls.push({ name: nameTok.value, dims, init, line: nameTok.line, col: nameTok.col });
      if (!this.eat(',')) break;
      nameTok = this.ident();
    }
    this.expect(';');
    return { k: 'VarDecl', type, decls, line: typeTok.line };
  }

  initList(): N {
    const t = this.expect('{');
    const items: N[] = [];
    while (!this.is('}')) {
      items.push(this.is('{') ? this.initList() : this.assign());
      if (!this.eat(',')) break;
    }
    this.expect('}');
    return { k: 'InitList', items, line: t.line };
  }

  block(): N {
    const t = this.expect('{');
    const body: N[] = [];
    while (!this.is('}')) {
      if (this.peek().kind === 'eof') this.err("Missing '}'", t);
      body.push(this.stmt());
    }
    this.expect('}');
    return { k: 'Block', body, line: t.line };
  }

  stmt(): N {
    const t = this.peek();
    const line = t.line;
    if (this.is('{')) return this.block();
    if (this.eat(';')) return { k: 'Empty', line };
    if (t.kind === 'id') {
      switch (t.value) {
        case 'if': {
          this.next(); this.expect('(');
          const test = this.expr(); this.expect(')');
          const cons = this.stmt();
          const alt = this.eat('else') ? this.stmt() : null;
          return { k: 'If', test, cons, alt, line };
        }
        case 'while': {
          this.next(); this.expect('(');
          const test = this.expr(); this.expect(')');
          return { k: 'While', test, body: this.stmt(), line };
        }
        case 'do': {
          this.next();
          const body = this.stmt();
          this.expect('while'); this.expect('(');
          const test = this.expr(); this.expect(')'); this.expect(';');
          return { k: 'DoWhile', test, body, line };
        }
        case 'for': {
          this.next(); this.expect('(');
          let init: N = null;
          if (this.isTypeStart()) {
            const tt = this.peek();
            const ty = this.parseType();
            init = this.varDeclRest(ty, this.ident(), tt);
          } else if (!this.eat(';')) { init = { k: 'ExprStmt', expr: this.expr(), line }; this.expect(';'); }
          const test = this.is(';') ? null : this.expr(); this.expect(';');
          const update = this.is(')') ? null : this.expr(); this.expect(')');
          return { k: 'For', init, test, update, body: this.stmt(), line };
        }
        case 'switch': {
          this.next(); this.expect('(');
          const disc = this.expr(); this.expect(')'); this.expect('{');
          const cases: N[] = [];
          while (!this.is('}')) {
            if (this.eat('case')) { const test = this.ternary(); this.expect(':'); cases.push({ test, body: [] }); }
            else if (this.eat('default')) { this.expect(':'); cases.push({ test: null, body: [] }); }
            else {
              if (!cases.length) this.err("Expected 'case' or 'default'");
              cases[cases.length - 1].body.push(this.stmt());
            }
          }
          this.expect('}');
          return { k: 'Switch', disc, cases, line };
        }
        case 'return': {
          this.next();
          const arg = this.is(';') ? null : this.expr();
          this.expect(';');
          return { k: 'Return', arg, line, col: t.col };
        }
        case 'break': this.next(); this.expect(';'); return { k: 'Break', line };
        case 'continue': this.next(); this.expect(';'); return { k: 'Continue', line };
        case 'goto': this.err("'goto' is not supported");
      }
      if (this.isTypeStart()) {
        const ty = this.parseType();
        return this.varDeclRest(ty, this.ident(), t);
      }
      // `Servo myServo;` style C++ object declarations get a helpful message.
      if (this.peek(1).kind === 'id' && /^[A-Z]/.test(t.value) && (this.is(';', 2) || this.is('=', 2))) {
        this.err(`Unknown type '${t.value}'. This board is programmed in C: use servoWrite(pin, angle) instead of Servo objects`);
      }
    }
    const expr = this.expr();
    this.expect(';');
    return { k: 'ExprStmt', expr, line };
  }

  // ---- expressions (C precedence)
  expr(): N {
    let e = this.assign();
    while (this.is(',')) { const t = this.next(); e = { k: 'Comma', l: e, r: this.assign(), line: t.line, col: t.col }; }
    return e;
  }

  assign(): N {
    const left = this.ternary();
    const t = this.peek();
    if (t.kind === 'op' && ['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>='].includes(t.value)) {
      this.next();
      if (left.k !== 'Ident' && left.k !== 'Index') this.err('Left side of assignment must be a variable or array element', t);
      return { k: 'Assign', op: t.value, target: left, value: this.assign(), line: t.line, col: t.col };
    }
    return left;
  }

  ternary(): N {
    const test = this.binary(0);
    if (this.is('?')) {
      const t = this.next();
      const cons = this.expr();
      this.expect(':');
      const alt = this.ternary();
      return { k: 'Cond', test, cons, alt, line: t.line, col: t.col };
    }
    return test;
  }

  static PREC: string[][] = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];

  binary(level: number): N {
    if (level >= Parser.PREC.length) return this.unary();
    let left = this.binary(level + 1);
    for (;;) {
      const t = this.peek();
      if (t.kind !== 'op' || !Parser.PREC[level].includes(t.value)) return left;
      this.next();
      const right = this.binary(level + 1);
      left = { k: 'Binary', op: t.value, l: left, r: right, line: t.line, col: t.col };
    }
  }

  unary(): N {
    const t = this.peek();
    if (t.kind === 'op') {
      if (t.value === '++' || t.value === '--') {
        this.next();
        const arg = this.unary();
        if (arg.k !== 'Ident' && arg.k !== 'Index') this.err(`'${t.value}' needs a variable`, t);
        return { k: 'Update', op: t.value, prefix: true, arg, line: t.line, col: t.col };
      }
      if (['-', '+', '!', '~'].includes(t.value)) {
        this.next();
        return { k: 'Unary', op: t.value, arg: this.unary(), line: t.line, col: t.col };
      }
      if (t.value === '*' || t.value === '&') this.err('Pointers are not supported in this simulator', t);
      if (t.value === '(' && this.isTypeStart(1)) {
        this.next();
        const type = this.parseType();
        this.expect(')');
        return { k: 'Cast', type, arg: this.unary(), line: t.line, col: t.col };
      }
    }
    if (t.kind === 'id' && t.value === 'sizeof') {
      this.next();
      if (this.is('(') && this.isTypeStart(1)) {
        this.next();
        const type = this.parseType();
        this.expect(')');
        return { k: 'SizeofType', type, line: t.line };
      }
      return { k: 'Sizeof', arg: this.unary(), line: t.line, col: t.col };
    }
    return this.postfix();
  }

  postfix(): N {
    let e = this.primary();
    for (;;) {
      const t = this.peek();
      if (this.is('[')) {
        this.next();
        const index = this.expr();
        this.expect(']');
        e = { k: 'Index', obj: e, index, line: t.line, col: t.col };
      } else if (this.is('(')) {
        if (e.k !== 'Ident') this.err('Only named functions can be called', t);
        this.next();
        const args: N[] = [];
        while (!this.is(')')) {
          args.push(this.assign());
          if (!this.eat(',')) break;
        }
        this.expect(')');
        e = { k: 'Call', name: e.name, args, line: e.line, col: e.col };
      } else if (this.is('.') || this.is('->') || this.is('::')) {
        this.next();
        if (e.k !== 'Ident') this.err('Unexpected member access', t);
        const member = this.ident();
        e = { ...e, name: `${e.name}.${member.value}` };
      } else if (this.is('++') || this.is('--')) {
        this.next();
        if (e.k !== 'Ident' && e.k !== 'Index') this.err(`'${t.value}' needs a variable`, t);
        e = { k: 'Update', op: t.value, prefix: false, arg: e, line: t.line, col: t.col };
      } else return e;
    }
  }

  primary(): N {
    const t = this.next();
    switch (t.kind) {
      case 'num': return { k: 'Num', value: t.num, isFloat: t.isFloat, line: t.line, col: t.col };
      case 'str': return { k: 'Str', value: t.value, line: t.line, col: t.col };
      case 'id':
        if (t.value === 'true' || t.value === 'false') return { k: 'Num', value: t.value === 'true' ? 1 : 0, isFloat: false, isBool: true, line: t.line };
        return { k: 'Ident', name: t.value, line: t.line, col: t.col };
      case 'op':
        if (t.value === '(') { const e = this.expr(); this.expect(')'); return e; }
    }
    this.err(t.kind === 'eof' ? 'Unexpected end of file' : `Unexpected '${t.value}'`, t);
  }
}

// ------------------------------------------------------------------ built-in library
// [returnType, minArgs, maxArgs, isAsync]
type BuiltinSig = { ret: Base | 'num'; min: number; max: number; async?: boolean; js?: string };
const BUILTINS: Record<string, BuiltinSig> = {
  pinMode: { ret: 'void', min: 2, max: 2 },
  digitalWrite: { ret: 'void', min: 2, max: 2 },
  digitalRead: { ret: 'int', min: 1, max: 1 },
  analogRead: { ret: 'int', min: 1, max: 1 },
  analogWrite: { ret: 'void', min: 2, max: 2 },
  delay: { ret: 'void', min: 1, max: 1, async: true },
  delayMicroseconds: { ret: 'void', min: 1, max: 1, async: true },
  millis: { ret: 'int', min: 0, max: 0 },
  micros: { ret: 'int', min: 0, max: 0 },
  servoWrite: { ret: 'void', min: 2, max: 2 },
  servoRead: { ret: 'int', min: 1, max: 1 },
  servoDetach: { ret: 'void', min: 1, max: 1 },
  tone: { ret: 'void', min: 2, max: 3 },
  noTone: { ret: 'void', min: 1, max: 1 },
  map: { ret: 'int', min: 5, max: 5 },
  mapf: { ret: 'float', min: 5, max: 5 },
  constrain: { ret: 'num', min: 3, max: 3 },
  min: { ret: 'num', min: 2, max: 2 },
  max: { ret: 'num', min: 2, max: 2 },
  abs: { ret: 'num', min: 1, max: 1 },
  random: { ret: 'int', min: 1, max: 2 },
  rand: { ret: 'int', min: 0, max: 0 },
  randomSeed: { ret: 'void', min: 1, max: 1 },
  srand: { ret: 'void', min: 1, max: 1 },
  sqrt: { ret: 'float', min: 1, max: 1, js: 'Math.sqrt' },
  pow: { ret: 'float', min: 2, max: 2, js: 'Math.pow' },
  sin: { ret: 'float', min: 1, max: 1, js: 'Math.sin' },
  cos: { ret: 'float', min: 1, max: 1, js: 'Math.cos' },
  tan: { ret: 'float', min: 1, max: 1, js: 'Math.tan' },
  atan2: { ret: 'float', min: 2, max: 2, js: 'Math.atan2' },
  floor: { ret: 'float', min: 1, max: 1, js: 'Math.floor' },
  ceil: { ret: 'float', min: 1, max: 1, js: 'Math.ceil' },
  round: { ret: 'float', min: 1, max: 1, js: 'Math.round' },
  fabs: { ret: 'float', min: 1, max: 1, js: 'Math.abs' },
  log: { ret: 'float', min: 1, max: 1, js: 'Math.log' },
  exp: { ret: 'float', min: 1, max: 1, js: 'Math.exp' },
  'Serial.begin': { ret: 'void', min: 1, max: 1 },
  'Serial.print': { ret: 'void', min: 1, max: 2 },
  'Serial.println': { ret: 'void', min: 0, max: 2 },
  'Serial.available': { ret: 'int', min: 0, max: 0 },
  'Serial.read': { ret: 'int', min: 0, max: 0 },
  'Serial.parseInt': { ret: 'int', min: 0, max: 0 },
  printf: { ret: 'void', min: 1, max: 20 },
  puts: { ret: 'void', min: 1, max: 1 },
  putchar: { ret: 'void', min: 1, max: 1 },
  radioSend: { ret: 'void', min: 2, max: 2 },
  radioRead: { ret: 'int', min: 1, max: 1 },
  radioReadFloat: { ret: 'float', min: 1, max: 1 },
  radioAvailable: { ret: 'int', min: 1, max: 1 },
  radioConnected: { ret: 'int', min: 0, max: 0 },
  screenClear: { ret: 'void', min: 0, max: 0 },
  screenFill: { ret: 'void', min: 1, max: 1 },
  screenShow: { ret: 'void', min: 0, max: 0 },
  screenPixel: { ret: 'void', min: 2, max: 3 },
  screenGetPixel: { ret: 'int', min: 2, max: 2 },
  screenLine: { ret: 'void', min: 4, max: 5 },
  screenRect: { ret: 'void', min: 4, max: 5 },
  screenFillRect: { ret: 'void', min: 4, max: 5 },
  screenCircle: { ret: 'void', min: 3, max: 4 },
  screenFillCircle: { ret: 'void', min: 3, max: 4 },
  screenText: { ret: 'void', min: 3, max: 3 },
  screenTextSize: { ret: 'void', min: 1, max: 1 },
};

const CONSTANTS: Record<string, [number, Base]> = {
  HIGH: [1, 'int'], LOW: [0, 'int'], INPUT: [0, 'int'], OUTPUT: [1, 'int'], INPUT_PULLUP: [2, 'int'],
  LED_BUILTIN: [13, 'int'], A0: [14, 'int'], A1: [15, 'int'], A2: [16, 'int'], A3: [17, 'int'], A4: [18, 'int'], A5: [19, 'int'],
  PI: [Math.PI, 'float'], NULL: [0, 'int'], DEC: [10, 'int'], HEX: [16, 'int'], BIN: [2, 'int'], OCT: [8, 'int'],
  SCREEN_WIDTH: [128, 'int'], SCREEN_HEIGHT: [64, 'int'], WHITE: [1, 'int'], BLACK: [0, 'int'], INVERT: [2, 'int'],
  RAND_MAX: [32767, 'int'], INT_MAX: [2147483647, 'int'], INT_MIN: [-2147483648, 'int'],
};

const SIZEOF: Record<Base, number> = { int: 4, float: 4, bool: 1, char: 1, string: 2, void: 1 };

// ------------------------------------------------------------------ code generator
interface VarInfo { type: CType; isConst: boolean; js: string }
interface FuncInfo { ret: CType; params: { name: string; type: CType }[]; defined: boolean; line: number }
interface Ex { code: string; type: CType }

const T = (base: Base, dims = 0): CType => ({ base, dims });
const isNumeric = (t: CType) => t.dims === 0 && (t.base === 'int' || t.base === 'float' || t.base === 'bool' || t.base === 'char');
const isIntLike = (t: CType) => t.dims === 0 && (t.base === 'int' || t.base === 'bool' || t.base === 'char');
const typeName = (t: CType) => (t.base === 'string' ? 'string' : t.base) + '[]'.repeat(t.dims);

class Gen {
  scopes: Map<string, VarInfo>[] = [new Map()];
  funcs = new Map<string, FuncInfo>();
  curFunc: FuncInfo | null = null;
  loopDepth = 0;
  switchDepth = 0;
  out: string[] = [];
  indent = 1;

  err(msg: string, n: N): never { throw new CError(msg, n?.line ?? 1, n?.col ?? 1); }

  emit(s: string) { this.out.push('  '.repeat(this.indent) + s); }

  lookup(name: string): VarInfo | null {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const v = this.scopes[i].get(name);
      if (v) return v;
    }
    return null;
  }

  declare(name: string, info: Omit<VarInfo, 'js'>, n: N) {
    const scope = this.scopes[this.scopes.length - 1];
    if (scope.has(name)) this.err(`'${name}' is already declared in this scope`, n);
    if (CONSTANTS[name] || BUILTINS[name]) this.err(`'${name}' is a built-in name and can't be redeclared`, n);
    const js = 'v_' + name;
    scope.set(name, { ...info, js });
    return js;
  }

  // Convert an expression's value to the representation of `to`.
  coerce(e: Ex, to: CType, n: N, what = 'value'): string {
    if (to.dims > 0 || e.type.dims > 0) {
      if (to.dims !== e.type.dims || (to.base !== e.type.base && !(isIntLike(T(to.base)) && isIntLike(T(e.type.base)))))
        this.err(`Cannot use ${typeName(e.type)} as ${typeName(to)} ${what}`, n);
      return e.code;
    }
    if (to.base === 'string') {
      if (e.type.base !== 'string') this.err(`Cannot use a number as a string ${what}`, n);
      return e.code;
    }
    if (e.type.base === 'string') this.err(`Cannot use a string as a ${to.base} ${what}`, n);
    if (e.type.base === 'void') this.err(`A void function has no value to use as a ${what}`, n);
    switch (to.base) {
      case 'float': return e.code;
      case 'bool': return e.type.base === 'bool' ? e.code : `(${e.code} ? 1 : 0)`;
      case 'char': return `$.toChar(${e.code})`;
      case 'int': return e.type.base === 'float' ? `((${e.code}) | 0)` : e.code;
    }
    return e.code;
  }

  cond(n: N): string {
    const e = this.expr(n);
    if (e.type.dims > 0 || e.type.base === 'void') this.err('Condition must be a number', n);
    return e.code;
  }

  // ---- program
  program(ast: N): { js: string; entry: 'arduino' | 'main' } {
    // Pass 1: collect function signatures so calls can come before definitions.
    for (const it of ast.items) {
      if (it.k !== 'Func' && it.k !== 'Proto') continue;
      if (BUILTINS[it.name]) this.err(`'${it.name}' is a built-in function and can't be redefined`, it);
      const existing = this.funcs.get(it.name);
      if (existing && existing.defined && it.k === 'Func') this.err(`Function '${it.name}' is defined twice`, it);
      if (existing && existing.params.length !== it.params.length) this.err(`'${it.name}' declared with different parameters`, it);
      this.funcs.set(it.name, { ret: it.ret, params: it.params, defined: (existing?.defined ?? false) || it.k === 'Func', line: it.line });
    }
    for (const [name, f] of this.funcs) {
      if (!f.defined) this.err(`Function '${name}' is declared but never defined`, { line: f.line });
    }
    const hasMain = this.funcs.has('main');
    const hasSetup = this.funcs.has('setup'), hasLoop = this.funcs.has('loop');
    if (!hasMain && !(hasSetup && hasLoop)) {
      this.err('Program needs either main(), or both setup() and loop()', { line: 1 });
    }

    // Pass 2: globals (in order) then functions.
    const globalsOut: string[] = [];
    const funcsOut: string[] = [];
    for (const it of ast.items) {
      if (it.k === 'VarDecl') {
        this.out = [];
        this.indent = 1;
        this.varDecl(it);
        globalsOut.push(...this.out);
      }
    }
    for (const it of ast.items) {
      if (it.k === 'Func') {
        this.out = [];
        this.indent = 1;
        this.func(it);
        funcsOut.push(...this.out);
      }
    }
    const entry = hasMain ? 'main' : 'arduino';
    const ret = hasMain ? '{ main: f_main }' : '{ setup: f_setup, loop: f_loop }';
    const js = [
      '"use strict";',
      ...funcsOut,
      ...globalsOut,
      `return ${ret};`,
    ].join('\n');
    return { js, entry };
  }

  func(f: N) {
    const info = this.funcs.get(f.name)!;
    this.curFunc = info;
    this.scopes.push(new Map());
    const params = f.params.map((p: N) => this.declare(p.name, { type: p.type, isConst: false }, f));
    this.emit(`async function f_${f.name}(${params.join(', ')}) {`);
    this.indent++;
    this.emit('if ($.c++ > 2000) await $.yield();');
    for (const s of f.body.body) this.stmt(s);
    this.indent--;
    this.emit('}');
    this.scopes.pop();
    this.curFunc = null;
  }

  // ---- statements
  varDecl(d: N) {
    const { base, isConst } = d.type;
    for (const v of d.decls) {
      const dims = v.dims.length;
      const type = T(base, dims);
      let initCode: string;
      if (dims > 0) {
        const sizes: string[] = [];
        v.dims.forEach((dim: N, i: number) => {
          if (dim) {
            const e = this.expr(dim);
            if (!isIntLike(e.type)) this.err('Array size must be an integer', dim);
            sizes.push(e.code);
          } else if (i === 0 && v.init) {
            if (v.init.k === 'InitList') sizes.push(String(v.init.items.length));
            else if (v.init.k === 'Str') sizes.push(String(v.init.value.length + 1));
            else this.err('Array needs a size', v);
          } else this.err('Array needs a size', v);
        });
        let init = 'null';
        if (v.init) {
          if (v.init.k === 'Str') {
            if (base !== 'char' || dims !== 1) this.err('Only char arrays can be initialised from a string', v.init);
            init = JSON.stringify([...v.init.value].map((c) => c.charCodeAt(0)));
          } else if (v.init.k === 'InitList') init = this.initList(v.init, T(base, 0), dims);
          else this.err('Arrays must be initialised with { ... }', v.init);
        }
        initCode = `$.arr("${base}", [${sizes.join(', ')}], ${init})`;
      } else {
        if (v.init?.k === 'InitList') this.err(`'${v.name}' is not an array`, v.init);
        if (isConst && !v.init) this.err(`const '${v.name}' needs a value`, v);
        initCode = v.init ? this.coerce(this.expr(v.init), type, v.init, 'initial value') : base === 'string' ? '""' : '0';
      }
      // Declare after evaluating the initialiser so `int x = x;` refers to an outer x like C.
      const js = this.declare(v.name, { type, isConst }, v);
      this.emit(`${isConst ? 'const' : 'let'} ${js} = ${initCode};`);
    }
  }

  initList(list: N, elem: CType, dims: number): string {
    return '[' + list.items.map((it: N) => {
      if (it.k === 'InitList') {
        if (dims <= 1) this.err('Too many braces in initialiser', it);
        return this.initList(it, elem, dims - 1);
      }
      return this.coerce(this.expr(it), elem, it, 'array element');
    }).join(', ') + ']';
  }

  body(s: N) {
    // Bodies of loops/ifs always get braces in the output so we can add the yield check.
    this.scopes.push(new Map());
    if (s.k === 'Block') for (const x of s.body) this.stmt(x);
    else this.stmt(s);
    this.scopes.pop();
  }

  stmt(s: N) {
    switch (s.k) {
      case 'Empty': return;
      case 'Block':
        this.emit('{'); this.indent++;
        this.body(s);
        this.indent--; this.emit('}');
        return;
      case 'VarDecl': this.emit(`$.ln = ${s.line};`); this.varDecl(s); return;
      case 'ExprStmt': this.emit(`$.ln = ${s.line}; ${this.expr(s.expr).code};`); return;
      case 'If': {
        this.emit(`$.ln = ${s.line};`);
        this.emit(`if (${this.cond(s.test)}) {`); this.indent++;
        this.body(s.cons);
        this.indent--;
        if (s.alt) {
          this.emit('} else {'); this.indent++;
          this.body(s.alt);
          this.indent--;
        }
        this.emit('}');
        return;
      }
      case 'While':
        this.emit(`$.ln = ${s.line};`);
        this.emit(`while (${this.cond(s.test)}) {`); this.loopBody(s.body); this.emit('}');
        return;
      case 'DoWhile':
        this.emit('do {'); this.loopBody(s.body); this.emit(`} while (${this.cond(s.test)});`);
        return;
      case 'For': {
        this.emit(`$.ln = ${s.line};`);
        this.scopes.push(new Map());
        this.emit('{'); this.indent++;
        if (s.init?.k === 'VarDecl') this.varDecl(s.init);
        else if (s.init) this.emit(`${this.expr(s.init.expr).code};`);
        const test = s.test ? this.cond(s.test) : '';
        const update = s.update ? this.expr(s.update).code : '';
        this.emit(`for (; ${test}; ${update}) {`); this.loopBody(s.body); this.emit('}');
        this.indent--; this.emit('}');
        this.scopes.pop();
        return;
      }
      case 'Switch': {
        const d = this.expr(s.disc);
        if (!isIntLike(d.type)) this.err('switch needs an integer value', s.disc);
        this.emit(`$.ln = ${s.line};`);
        this.emit(`switch (${d.code}) {`); this.indent++;
        this.switchDepth++;
        this.scopes.push(new Map());
        for (const c of s.cases) {
          if (c.test) {
            const t = this.expr(c.test);
            if (!isIntLike(t.type)) this.err('case label must be an integer', c.test);
            this.emit(`case ${t.code}:`);
          } else this.emit('default:');
          this.indent++;
          for (const b of c.body) this.stmt(b);
          this.indent--;
        }
        this.scopes.pop();
        this.switchDepth--;
        this.indent--; this.emit('}');
        return;
      }
      case 'Return': {
        const f = this.curFunc!;
        this.emit(`$.ln = ${s.line};`);
        if (!s.arg) {
          if (f.ret.base !== 'void') this.err('This function must return a value', s);
          this.emit('return;');
        } else {
          if (f.ret.base === 'void') this.err("A void function can't return a value", s);
          this.emit(`return ${this.coerce(this.expr(s.arg), f.ret, s.arg, 'return value')};`);
        }
        return;
      }
      case 'Break':
        if (!this.loopDepth && !this.switchDepth) this.err("'break' outside a loop or switch", s);
        this.emit('break;');
        return;
      case 'Continue':
        if (!this.loopDepth) this.err("'continue' outside a loop", s);
        this.emit('continue;');
        return;
    }
    this.err(`Unexpected statement`, s);
  }

  loopBody(b: N) {
    this.indent++;
    this.loopDepth++;
    const savedSwitch = this.switchDepth;
    this.switchDepth = 0;
    this.emit('if ($.c++ > 2000) await $.yield();');
    this.body(b);
    this.switchDepth = savedSwitch;
    this.loopDepth--;
    this.indent--;
  }

  // ---- expressions
  expr(e: N): Ex {
    switch (e.k) {
      case 'Num':
        return { code: e.isFloat ? String(e.value) : String(Math.trunc(e.value)), type: T(e.isBool ? 'bool' : e.isFloat ? 'float' : 'int') };
      case 'Str':
        return { code: JSON.stringify(e.value), type: T('string') };
      case 'Ident': {
        const v = this.lookup(e.name);
        if (v) return { code: v.js, type: v.type };
        const c = CONSTANTS[e.name];
        if (c) return { code: String(c[0]), type: T(c[1]) };
        if (this.funcs.has(e.name) || BUILTINS[e.name]) this.err(`'${e.name}' is a function; call it with ()`, e);
        if (e.name.startsWith('Serial')) this.err(`Unknown name '${e.name}'`, e);
        this.err(`'${e.name}' is not declared`, e);
      }
      case 'Comma': {
        const l = this.expr(e.l), r = this.expr(e.r);
        return { code: `(${l.code}, ${r.code})`, type: r.type };
      }
      case 'Cond': {
        const test = this.cond(e.test);
        const a = this.expr(e.cons), b = this.expr(e.alt);
        let type = a.type;
        if (isNumeric(a.type) && isNumeric(b.type)) type = a.type.base === 'float' || b.type.base === 'float' ? T('float') : T('int');
        else if (a.type.base !== b.type.base || a.type.dims !== b.type.dims) this.err('Both sides of ?: must have the same type', e);
        return { code: `(${test} ? ${a.code} : ${b.code})`, type };
      }
      case 'Unary': {
        const a = this.expr(e.arg);
        if (!isNumeric(a.type)) this.err(`Operator '${e.op}' needs a number`, e);
        switch (e.op) {
          case '-': return { code: a.type.base === 'float' ? `(-${a.code})` : `((-${a.code}) | 0)`, type: a.type.base === 'float' ? a.type : T('int') };
          case '+': return { code: `(+${a.code})`, type: a.type.base === 'float' ? a.type : T('int') };
          case '!': return { code: `(${a.code} ? 0 : 1)`, type: T('bool') };
          case '~':
            if (a.type.base === 'float') this.err("'~' needs an integer", e);
            return { code: `(~${a.code})`, type: T('int') };
        }
        break;
      }
      case 'Binary': return this.binary(e.op, this.expr(e.l), this.expr(e.r), e);
      case 'Assign': return this.assign(e);
      case 'Update': {
        const target = this.lvalue(e.arg);
        if (!isNumeric(target.type)) this.err(`'${e.op}' needs a number variable`, e);
        const delta = e.op === '++' ? 1 : -1;
        if (target.ix) return { code: `$.inc(${target.ix.obj}, ${target.ix.idx}, ${delta}, ${e.prefix ? 1 : 0})`, type: target.type };
        return { code: e.prefix ? `(${e.op}${target.code})` : `(${target.code}${e.op})`, type: target.type };
      }
      case 'Index': {
        const p = this.indexParts(e);
        if (p.str) return { code: `$.charAt(${p.obj}, ${p.idx})`, type: T('char') };
        return { code: `$.get(${p.obj}, ${p.idx})`, type: p.type };
      }
      case 'Cast': {
        const a = this.expr(e.arg);
        const to = T(e.type.base);
        if (to.base === 'void') return { code: `(${a.code}, undefined)`, type: T('void') };
        if (to.base === 'int' && a.type.base === 'float') return { code: `$.toInt(${a.code})`, type: to };
        return { code: this.coerce(a, to, e, 'cast'), type: to };
      }
      case 'Sizeof': {
        // sizeof(array) / sizeof(array[0]) is the common idiom; compute it at runtime from the array.
        const a = this.expr(e.arg);
        if (a.type.dims > 0) return { code: `$.sizeofArr(${a.code}, ${SIZEOF[a.type.base]})`, type: T('int') };
        if (a.type.base === 'string') return { code: `(${a.code}.length + 1)`, type: T('int') };
        return { code: String(SIZEOF[a.type.base]), type: T('int') };
      }
      case 'SizeofType':
        return { code: String(SIZEOF[e.type.base as Base]), type: T('int') };
      case 'Call': return this.call(e);
    }
    this.err('Unsupported expression', e);
  }

  indexParts(e: N): { obj: string; idx: string; type: CType; str: boolean } {
    const obj = this.expr(e.obj);
    const idx = this.expr(e.index);
    if (!isIntLike(idx.type)) this.err('Array index must be an integer', e.index);
    if (obj.type.dims === 0) {
      if (obj.type.base === 'string') return { obj: obj.code, idx: idx.code, type: T('char'), str: true };
      this.err('Only arrays can be indexed with []', e);
    }
    return { obj: obj.code, idx: idx.code, type: T(obj.type.base, obj.type.dims - 1), str: false };
  }

  lvalue(n: N): Ex & { ix?: { obj: string; idx: string } } {
    if (n.k === 'Ident') {
      const v = this.lookup(n.name);
      if (!v) {
        if (CONSTANTS[n.name]) this.err(`'${n.name}' is a constant and can't be changed`, n);
        this.err(`'${n.name}' is not declared`, n);
      }
      if (v.isConst) this.err(`'${n.name}' is const and can't be changed`, n);
      if (v.type.dims > 0) this.err(`Can't assign to a whole array '${n.name}'; assign elements instead`, n);
      return { code: v.js, type: v.type };
    }
    if (n.k === 'Index') {
      const p = this.indexParts(n);
      if (p.str) this.err('Strings are read-only; use a char array to modify characters', n);
      if (p.type.dims > 0) this.err("Can't assign to a whole array row", n);
      return { code: '', type: p.type, ix: { obj: p.obj, idx: p.idx } };
    }
    this.err('Expected a variable', n);
  }

  assign(e: N): Ex {
    const target = this.lvalue(e.target);
    const value = this.expr(e.value);
    if (e.op === '=') {
      const v = this.coerce(value, target.type, e.value, 'assignment');
      if (target.ix) return { code: `$.set(${target.ix.obj}, ${target.ix.idx}, ${v})`, type: target.type };
      return { code: `(${target.code} = ${v})`, type: target.type };
    }
    const op = e.op.slice(0, -1);
    if (target.ix) {
      // Value is evaluated first (it may contain await), then combined with the element.
      const r = this.binary(op, { code: '__a', type: target.type }, { code: '__b', type: value.type }, e);
      const fn = `(__a, __b) => ${this.coerce(r, target.type, e, 'assignment')}`;
      return { code: `$.upd(${target.ix.obj}, ${target.ix.idx}, ${value.code}, ${fn})`, type: target.type };
    }
    const r = this.binary(op, target, value, e);
    return { code: `(${target.code} = ${this.coerce(r, target.type, e, 'assignment')})`, type: target.type };
  }

  binary(op: string, l: Ex, r: Ex, n: N): Ex {
    // String concatenation (Arduino String)
    if (op === '+' && (l.type.base === 'string' || r.type.base === 'string') && l.type.dims === 0 && r.type.dims === 0) {
      const str = (x: Ex) => x.type.base === 'string' ? x.code : x.type.base === 'float' ? `$.fmt(${x.code}, 2)` : x.type.base === 'char' ? `String.fromCharCode(${x.code})` : `String(${x.code})`;
      return { code: `(${str(l)} + ${str(r)})`, type: T('string') };
    }
    if ((op === '==' || op === '!=') && l.type.base === 'string' && r.type.base === 'string') {
      return { code: `(${l.code} ${op}= ${r.code} ? 1 : 0)`, type: T('bool') };
    }
    if (!isNumeric(l.type) || !isNumeric(r.type)) {
      const bad = !isNumeric(l.type) ? l : r;
      this.err(`Operator '${op}' can't be used with ${typeName(bad.type)}`, n);
    }
    const isF = l.type.base === 'float' || r.type.base === 'float';
    const num = isF ? T('float') : T('int');
    switch (op) {
      case '+': case '-':
        return { code: isF ? `(${l.code} ${op} ${r.code})` : `((${l.code} ${op} ${r.code}) | 0)`, type: num };
      case '*':
        return { code: isF ? `(${l.code} * ${r.code})` : `Math.imul(${l.code}, ${r.code})`, type: num };
      case '/':
        return { code: isF ? `(${l.code} / ${r.code})` : `$.idiv(${l.code}, ${r.code})`, type: num };
      case '%':
        return { code: isF ? `(${l.code} % ${r.code})` : `$.imod(${l.code}, ${r.code})`, type: num };
      case '<': case '>': case '<=': case '>=':
        return { code: `(${l.code} ${op} ${r.code} ? 1 : 0)`, type: T('bool') };
      case '==': case '!=':
        return { code: `(${l.code} ${op}= ${r.code} ? 1 : 0)`, type: T('bool') };
      case '&&': case '||':
        return { code: `((${l.code}) ${op} (${r.code}) ? 1 : 0)`, type: T('bool') };
      case '&': case '|': case '^': case '<<': case '>>':
        if (isF) this.err(`Operator '${op}' needs integers, not float`, n);
        return { code: `(${l.code} ${op} ${r.code})`, type: T('int') };
    }
    this.err(`Unknown operator '${op}'`, n);
  }

  call(e: N): Ex {
    const name: string = e.name;
    const user = this.funcs.get(name);
    if (user) {
      if (e.args.length !== user.params.length)
        this.err(`'${name}' expects ${user.params.length} argument(s) but got ${e.args.length}`, e);
      const args = e.args.map((a: N, i: number) => this.coerce(this.expr(a), user.params[i].type, a, `argument ${i + 1} of ${name}()`));
      return { code: `(await f_${name}(${args.join(', ')}))`, type: user.ret };
    }
    const b = BUILTINS[name];
    if (!b) {
      if (name.includes('.')) this.err(`Unknown function '${name}'. This board is programmed in C — see the Reference tab for available functions`, e);
      this.err(`Unknown function '${name}'`, e);
    }
    if (e.args.length < b.min || e.args.length > b.max) {
      const want = b.min === b.max ? `${b.min}` : `${b.min}-${b.max}`;
      this.err(`'${name}' expects ${want} argument(s) but got ${e.args.length}`, e);
    }
    const args = e.args.map((a: N) => this.expr(a));

    // Output functions need static type info to format values like C/Arduino does.
    if (name === 'Serial.print' || name === 'Serial.println') {
      const nl = name === 'Serial.println' ? 1 : 0;
      if (!args.length) return { code: `$.print("", 1)`, type: T('void') };
      const [v, fmtArg] = args;
      const kind = v.type.dims === 1 && v.type.base === 'char' ? 'cstr' : v.type.dims > 0 ? 'bad' : v.type.base;
      if (kind === 'bad') this.err('Serial.print cannot print a whole array; print elements in a loop', e.args[0]);
      return { code: `$.printv(${v.code}, "${kind}", ${fmtArg ? fmtArg.code : 'undefined'}, ${nl})`, type: T('void') };
    }
    if (name === 'printf') {
      if (args[0].type.base !== 'string' || args[0].type.dims) this.err('printf needs a format string first', e.args[0]);
      return { code: `$.printf(${args.map((a: Ex) => a.code).join(', ')})`, type: T('void') };
    }
    if (name === 'screenText') {
      const [x, y, v] = args;
      if (!isNumeric(x.type) || !isNumeric(y.type)) this.err('screenText(x, y, text): x and y must be numbers', e);
      let text: string;
      if (v.type.dims === 1 && v.type.base === 'char') text = `$.str(${v.code})`;
      else if (v.type.dims > 0) this.err('screenText cannot draw a whole array; draw elements in a loop', e.args[2]);
      else if (v.type.base === 'string') text = v.code;
      else if (v.type.base === 'float') text = `$.fmt(${v.code}, 2)`;
      else if (v.type.base === 'char') text = `String.fromCharCode(${v.code})`;
      else text = `String(${v.code})`;
      return { code: `$.screen.text(${x.code}, ${y.code}, ${text})`, type: T('void') };
    }
    if (name === 'puts') {
      if (args[0].type.base !== 'string' && !(args[0].type.base === 'char' && args[0].type.dims === 1)) this.err('puts needs a string', e.args[0]);
      return { code: `$.printv(${args[0].code}, "${args[0].type.dims ? 'cstr' : 'string'}", undefined, 1)`, type: T('void') };
    }

    args.forEach((a: Ex, i: number) => {
      if (!isNumeric(a.type)) this.err(`Argument ${i + 1} of ${name}() must be a number`, e.args[i]);
    });
    let ret: Base = b.ret === 'num' ? (args.some((a: Ex) => a.type.base === 'float') ? 'float' : 'int') : b.ret;
    const argCode = args.map((a: Ex) => a.code).join(', ');
    const fn = b.js ?? `$.lib[${JSON.stringify(name)}]`;
    const code = b.async ? `(await ${fn}(${argCode}))` : `${fn}(${argCode})`;
    return { code, type: T(ret) };
  }
}

export function compile(src: string): CompileResult {
  try {
    const toks = lex(src);
    const ast = new Parser(toks).program();
    const gen = new Gen();
    const { js, entry } = gen.program(ast);
    return { ok: true, js, entry };
  } catch (e) {
    if (e instanceof CError) return { ok: false, errors: [{ line: e.line, col: e.col, message: e.message }] };
    throw e;
  }
}

export const BUILTIN_NAMES = Object.keys(BUILTINS);
