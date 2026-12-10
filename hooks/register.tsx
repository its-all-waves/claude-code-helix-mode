import type { Color, EngineInterface, PromptDecoration, Register } from 'claude-code'

import { initialState, modeLabel, press, view } from './helix'
import type { State } from './helix'

const MODE_COLOR: Record<State['mode'], Color> = { insert: 'success', normal: 'suggestion', select: 'warning' }

const SELECTION: Omit<PromptDecoration, 'start' | 'end'> = { backgroundColor: 'suggestion', color: 'inverseText' }

let state: State = initialState()
// Box writes run one at a time, in key order, while each key is answered at once.
let writes: Promise<unknown> = Promise.resolve()
let shownLabel = ''

/** Redraws the status line when the mode label it shows has changed. */
function showMode($: EngineInterface) {
  const label = modeLabel(state)
  if (label === shownLabel) return
  shownLabel = label
  $.ui.invalidate('ui.render')
}

async function syncBox($: EngineInterface, snapshot: State, isTextChanged: boolean) {
  const { cursor, highlight } = view(snapshot)
  const decorations: PromptDecoration[] = highlight ? [{ start: highlight[0], end: highlight[1], ...SELECTION }] : []
  const box = await $.prompt.read()
  if (isTextChanged || box.text !== snapshot.text || box.cursor !== cursor) {
    await $.prompt.fill({ text: snapshot.text, mode: 'replace', cursor, decorations })
  } else {
    await $.prompt.paint({ text: snapshot.text, decorations })
  }
}

function write($: EngineInterface, isTextChanged: boolean) {
  const snapshot = state
  showMode($)
  writes = writes.then(() => syncBox($, snapshot, isTextChanged)).catch(() => undefined)
}

export const register: Register = (on, options) => {
  state = initialState()
  shownLabel = ''

  const isOn = options.helix !== 'off'

  on('session.start', ($, e, next) => {
    $.ui.status(undefined)
    return next(e)
  })

  if (!isOn) return

  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const { Box, Text } = $.ui.resolve(e)
    shownLabel = modeLabel(state)
    return (
      <Box flexDirection="column">
        <Text bold color={MODE_COLOR[state.mode]}>{shownLabel}</Text>
        {e.props.text !== null ? await next(e) : null}
      </Box>
    )
  })

  on('ui.key', { component: 'Prompt' }, ($, e, next) => {
    const before = state
    const { state: after, isConsumed } = press(before, e)
    if (!isConsumed) return next(e)
    state = after
    write($, after.text !== before.text)
    return {}
  })

  // Keep the mirror of the box in step with edits the editor itself made.
  on('prompt.edit', async ($, e, next) => {
    const box = await next(e)
    state = { ...state, text: box.text, anchor: box.cursor, head: box.cursor }
    return box
  })

  on('prompt.change', ($, e, next) => {
    if (e.text !== state.text) {
      const head = state.mode === 'insert' ? e.cursor : Math.max(0, Math.min(e.cursor, e.text.length - 1))
      state = { ...state, text: e.text, anchor: head, head, pending: null }
    }
    return next(e)
  })

  on('prompt.submit', ($, e, next) => {
    state = { ...initialState(), register: state.register }
    showMode($)
    return next(e)
  }).catch(($, e, next) => next(e))
}
