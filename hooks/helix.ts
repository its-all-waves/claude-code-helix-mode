// Helix-style modal editing over a plain string. Pure: no engine calls.
//
// A selection is an inclusive range of characters between `anchor` and
// `head`; `head` is where the caret is drawn. In insert mode only `head`
// matters and it is a caret position between characters (0..text.length).

export type Mode = 'insert' | 'normal' | 'select'

export type Snapshot = { text: string; anchor: number; head: number }

export type State = {
  mode: Mode
  text: string
  anchor: number
  head: number
  /** A key waiting for its second half: `g`, `f`, `t`, `F`, `T`, `r`. */
  pending: string | null
  register: string
  undo: Snapshot[]
  redo: Snapshot[]
  /** Column kept across j/k moves through shorter lines. */
  goalColumn: number | null
}

export type Key = { key: string; ctrl?: boolean; shift?: boolean; meta?: boolean }

export const initialState = (): State => ({
  mode: 'insert',
  text: '',
  anchor: 0,
  head: 0,
  pending: null,
  register: '',
  undo: [],
  redo: [],
  goalColumn: null,
})

// ---------- text helpers ----------

const isSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r'
const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c)

type Kind = 0 | 1 | 2 // 0 whitespace, 1 word, 2 punctuation

const kindOf = (c: string | undefined, isLong: boolean): Kind => {
  if (c === undefined || isSpace(c)) return 0
  if (isLong) return 1
  return isWordChar(c) ? 1 : 2
}

export const lineStart = (text: string, i: number) => text.lastIndexOf('\n', i - 1) + 1

/** Index of the newline ending the line holding `i`, or text.length. */
export const lineEnd = (text: string, i: number) => {
  const n = text.indexOf('\n', i)
  return n === -1 ? text.length : n
}

const lastIndex = (text: string) => Math.max(0, text.length - 1)
const clampNormal = (text: string, i: number) => Math.max(0, Math.min(i, lastIndex(text)))

export const selectionRange = (s: State): [number, number] => {
  if (s.text.length === 0) return [0, 0]
  const a = Math.min(s.anchor, s.head)
  const b = Math.max(s.anchor, s.head)
  return [a, Math.min(b + 1, s.text.length)]
}

// ---------- motions: each returns [anchor, head] ----------

const nextWordStart = (t: string, h: number, isLong: boolean): [number, number] => {
  let start = h
  if (kindOf(t[h], isLong) !== kindOf(t[h + 1], isLong)) start = h + 1
  if (start >= t.length) return [h, h]
  let i = start
  const k = kindOf(t[i], isLong)
  if (k !== 0) while (i < t.length && kindOf(t[i], isLong) === k) i++
  while (i < t.length && isSpace(t[i])) i++
  return [start, clampNormal(t, i - 1)]
}

const nextWordEnd = (t: string, h: number, isLong: boolean): [number, number] => {
  let start = h
  if (kindOf(t[h], isLong) !== kindOf(t[h + 1], isLong)) start = h + 1
  if (start >= t.length) return [h, h]
  let i = start
  while (i < t.length && isSpace(t[i])) i++
  const k = kindOf(t[i], isLong)
  while (i < t.length && kindOf(t[i], isLong) === k) i++
  return [start, clampNormal(t, i - 1)]
}

const prevWordStart = (t: string, h: number, isLong: boolean): [number, number] => {
  let start = h
  if (h > 0 && kindOf(t[h], isLong) !== kindOf(t[h - 1], isLong)) start = h - 1
  if (start <= 0 && h === 0) return [0, 0]
  let i = start
  while (i > 0 && isSpace(t[i])) i--
  const k = kindOf(t[i], isLong)
  while (i > 0 && kindOf(t[i - 1], isLong) === k) i--
  return [start, i]
}

const findInLine = (t: string, h: number, ch: string, how: string): number | null => {
  if (how === 'f' || how === 't') {
    const end = lineEnd(t, h)
    const from = how === 't' ? h + 2 : h + 1
    const at = t.indexOf(ch, from)
    if (at === -1 || at >= end) return null
    return how === 't' ? at - 1 : at
  }
  const start = lineStart(t, h)
  const from = how === 'T' ? h - 2 : h - 1
  if (from < 0) return null
  const at = t.lastIndexOf(ch, from)
  if (at === -1 || at < start) return null
  return how === 'T' ? at + 1 : at
}

const verticalMove = (s: State, dir: 1 | -1): State => {
  const t = s.text
  const ls = lineStart(t, s.head)
  const col = s.goalColumn ?? s.head - ls
  let target: number
  if (dir === 1) {
    const le = lineEnd(t, s.head)
    if (le >= t.length) return s
    const nextStart = le + 1
    target = Math.min(nextStart + col, lineEnd(t, nextStart))
  } else {
    if (ls === 0) return s
    const prevStart = lineStart(t, ls - 1)
    target = Math.min(prevStart + col, ls - 1)
  }
  target = clampNormal(t, target)
  return { ...s, head: target, anchor: s.mode === 'select' ? s.anchor : target, goalColumn: col }
}

// ---------- edits ----------

const snapshot = (s: State): Snapshot => ({ text: s.text, anchor: s.anchor, head: s.head })

const withUndo = (s: State): State => ({
  ...s,
  undo: [...s.undo.slice(-199), snapshot(s)],
  redo: [],
})

const replaceRange = (s: State, from: number, to: number, insert: string): State => ({
  ...s,
  text: s.text.slice(0, from) + insert + s.text.slice(to),
})

const enterInsert = (s: State, caret: number): State => ({
  ...s,
  mode: 'insert',
  anchor: caret,
  head: caret,
  goalColumn: null,
})

const mapSelection = (s: State, fn: (piece: string) => string): State => {
  if (s.text.length === 0) return s
  const [a, b] = selectionRange(s)
  return replaceRange(withUndo(s), a, b, fn(s.text.slice(a, b)))
}

// ---------- the key handler ----------

export type Outcome = {
  state: State
  /** False lets the key go on to the editor (Enter, Tab, arrows, ctrl chords). */
  isConsumed: boolean
}

const motion = (s: State, [anchor, head]: [number, number]): State => ({
  ...s,
  anchor: s.mode === 'select' ? s.anchor : anchor,
  head,
  goalColumn: null,
})

const move = (s: State, head: number): State => ({
  ...s,
  head: clampNormal(s.text, head),
  anchor: s.mode === 'select' ? s.anchor : clampNormal(s.text, head),
  goalColumn: null,
})

/** The character a key types, or null for a named key (`escape`, `left`, ...). */
export const charOf = (k: Key): string | null => {
  if (k.key === 'space') return ' '
  if ([...k.key].length !== 1) return null
  return k.shift ? k.key.toUpperCase() : k.key
}

/** Applies one key to the state. Insert mode only watches for Escape. */
export const press = (s: State, k: Key): Outcome => {
  if (s.mode === 'insert') {
    if (k.key === 'escape' && !k.ctrl && !k.meta) {
      const head = clampNormal(s.text, s.head)
      return { state: { ...s, mode: 'normal', anchor: head, head, pending: null }, isConsumed: true }
    }
    return { state: s, isConsumed: false }
  }

  if (k.ctrl) return { state: s, isConsumed: false }

  if (k.key === 'escape') {
    if (s.pending !== null) return { state: { ...s, pending: null }, isConsumed: true }
    if (s.mode === 'select' || s.anchor !== s.head) {
      return { state: { ...s, mode: 'normal', anchor: s.head }, isConsumed: true }
    }
    return { state: s, isConsumed: false }
  }

  const c = charOf(k)

  if (c === null) {
    if (k.key === 'left') return { state: move(s, s.head - 1), isConsumed: true }
    if (k.key === 'right') return { state: move(s, s.head + 1), isConsumed: true }
    if (k.key === 'home') return { state: move(s, lineStart(s.text, s.head)), isConsumed: true }
    if (k.key === 'end') return { state: move(s, lineEnd(s.text, s.head) - 1), isConsumed: true }
    if (k.key === 'backspace' || k.key === 'delete') return { state: s, isConsumed: true }
    return { state: s, isConsumed: false }
  }

  if (s.pending !== null) return { state: pendingKey(s, s.pending, c), isConsumed: true }

  return { state: normalKey(s, c, k.meta === true), isConsumed: true }
}

const pendingKey = (s0: State, p: string, c: string): State => {
  const s = { ...s0, pending: null }
  const t = s.text
  if (p === 'g') {
    if (c === 'g') return move(s, 0)
    if (c === 'e') return move(s, lineStart(t, t.length))
    if (c === 'h') return move(s, lineStart(t, s.head))
    if (c === 'l') return move(s, lineEnd(t, s.head) - 1)
    if (c === 's') {
      let i = lineStart(t, s.head)
      while (i < t.length && (t[i] === ' ' || t[i] === '\t')) i++
      return move(s, i)
    }
    return s
  }
  if (p === 'r') {
    return mapSelection(s, piece => piece.replace(/[^\n]/g, c))
  }
  const at = findInLine(t, s.head, c, p)
  if (at === null) return s
  return motion(s, [s.head, at])
}

const normalKey = (s: State, c: string, isAlt: boolean): State => {
  const t = s.text
  const [a, b] = selectionRange(s)

  if (isAlt) {
    if (c === ';') return { ...s, anchor: s.head, head: s.anchor }
    if (c === '`') return mapSelection(s, x => x.toUpperCase())
    if (c === 'd') return { ...replaceRange(withUndo(s), a, b, ''), ...collapsedAt(t.length - (b - a), a) }
    if (c === 'c') return enterInsert(replaceRange(withUndo(s), a, b, ''), a)
    return s
  }

  switch (c) {
    case 'h': return move(s, s.head - 1)
    case 'l': return move(s, s.head + 1)
    case 'j': return verticalMove(s, 1)
    case 'k': return verticalMove(s, -1)
    case 'w': return motion(s, nextWordStart(t, s.head, false))
    case 'W': return motion(s, nextWordStart(t, s.head, true))
    case 'e': return motion(s, nextWordEnd(t, s.head, false))
    case 'E': return motion(s, nextWordEnd(t, s.head, true))
    case 'b': return motion(s, prevWordStart(t, s.head, false))
    case 'B': return motion(s, prevWordStart(t, s.head, true))
    case '0': return move(s, lineStart(t, s.head))
    case '$': return move(s, lineEnd(t, s.head) - 1)
    case 'G': return move(s, lineStart(t, t.length))

    case 'g': case 'f': case 't': case 'F': case 'T': case 'r':
      return { ...s, pending: c }

    case 'v': return { ...s, mode: s.mode === 'select' ? 'normal' : 'select' }
    case ';': return { ...s, anchor: s.head }
    case '%': return { ...s, anchor: 0, head: lastIndex(t) }

    case 'x': {
      if (t.length === 0) return s
      const isWholeLines = a === lineStart(t, a) && (b === t.length || t[b - 1] === '\n')
      const from = isWholeLines ? a : lineStart(t, a)
      const searchFrom = isWholeLines ? b : b - 1
      if (isWholeLines && b >= t.length) return s
      const end = lineEnd(t, Math.max(searchFrom, from))
      return { ...s, anchor: from, head: clampNormal(t, end), goalColumn: null }
    }

    case 'd': {
      if (t.length === 0) return s
      const next = replaceRange(withUndo({ ...s, register: t.slice(a, b) }), a, b, '')
      return { ...next, ...collapsedAt(next.text.length, a), mode: 'normal' }
    }
    case 'c': {
      const next = replaceRange(withUndo({ ...s, register: t.slice(a, b) }), a, b, '')
      return enterInsert(next, a)
    }
    case 'y': return { ...s, register: t.slice(a, b) }
    case 'p': case 'P': {
      if (s.register === '') return s
      const at = t.length === 0 ? 0 : c === 'p' ? b : a
      const next = replaceRange(withUndo(s), at, at, s.register)
      return { ...next, anchor: at, head: at + s.register.length - 1, mode: 'normal' }
    }
    case 'R': {
      if (s.register === '' || t.length === 0) return s
      const next = replaceRange(withUndo(s), a, b, s.register)
      return { ...next, anchor: a, head: a + s.register.length - 1, mode: 'normal' }
    }

    case 'i': return enterInsert(withUndo(s), a)
    case 'a': return enterInsert(withUndo(s), t.length === 0 ? 0 : b)
    case 'I': {
      let i = lineStart(t, a)
      while (i < t.length && (t[i] === ' ' || t[i] === '\t')) i++
      return enterInsert(withUndo(s), i)
    }
    case 'A': return enterInsert(withUndo(s), lineEnd(t, Math.max(a, b - 1)))
    case 'o': {
      const at = lineEnd(t, Math.max(a, b - 1))
      return enterInsert(replaceRange(withUndo(s), at, at, '\n'), at + 1)
    }
    case 'O': {
      const at = lineStart(t, a)
      return enterInsert(replaceRange(withUndo(s), at, at, '\n'), at)
    }

    case '~': return mapSelection(s, x => [...x].map(ch => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase())).join(''))
    case '`': return mapSelection(s, x => x.toLowerCase())

    case 'u': {
      const prev = s.undo[s.undo.length - 1]
      if (!prev) return s
      return { ...s, ...prev, undo: s.undo.slice(0, -1), redo: [...s.redo, snapshot(s)], mode: 'normal' }
    }
    case 'U': {
      const next = s.redo[s.redo.length - 1]
      if (!next) return s
      return { ...s, ...next, redo: s.redo.slice(0, -1), undo: [...s.undo, snapshot(s)], mode: 'normal' }
    }

    default: return s
  }
}

const collapsedAt = (length: number, at: number) => {
  const i = Math.max(0, Math.min(at, length - 1))
  return { anchor: i, head: i }
}

/** Where the engine should put its caret, and the span to highlight. */
export const view = (s: State): { cursor: number; highlight: [number, number] | null } => {
  if (s.mode === 'insert') return { cursor: s.head, highlight: null }
  if (s.text.length === 0) return { cursor: 0, highlight: null }
  if (s.anchor === s.head) return { cursor: clampNormal(s.text, s.head), highlight: null }
  const [a, b] = selectionRange(s)
  return { cursor: clampNormal(s.text, s.head), highlight: [a, b] }
}

export const modeLabel = (s: State) =>
  s.mode === 'insert' ? 'INS' : `${s.mode === 'select' ? 'SEL' : 'NOR'}${s.pending ? ` ${s.pending}` : ''}`
