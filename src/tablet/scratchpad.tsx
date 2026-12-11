import { memo, useCallback, useEffect, useRef, useState } from 'react'
import {
  addPoint,
  cleanTitle,
  countPoints,
  eraseAt,
  hasText,
  kindLabel,
  PAD_KINDS,
  PAD_LIMITS,
  padFields,
  padSummary,
  renamePad,
  sheetHeight,
  SHEET_WIDTH,
  sketchFull,
  sortPads,
  newPad,
  whenChanged
} from '../core/scratchpad'
import type { Pad, PadKind, PadList, PadSaveResult, PadStroke } from '../shared/scratchpad'
import './scratchpad.css'
import { Empty, Scroll } from './ui'

/** SPIKE. The Scratchpad: pads to jot a clearance, the ATIS or anything else on during a flight. */

type Call = (method: string, args: unknown[]) => Promise<unknown>
type Saving = { state: 'idle' | 'saving' | 'saved' } | { state: 'failed'; reason: string }

/** How long after the last change a pad is saved. */
const SAVE_AFTER_MS = 900
const FULL = `The Scratchpad holds ${PAD_LIMITS.pads} pads and is full. Delete one you no longer need to start a new one.`
const NOT_SAVED = "Journeys couldn't save this pad."

const pointsOf = (p: number[]) => {
  let out = ''
  for (let i = 0; i + 1 < p.length; i += 2) out += `${i ? ' ' : ''}${p[i]},${p[i + 1]}`
  // A single point is drawn as a dot.
  return p.length === 2 ? `${out} ${p[0] + 0.1},${p[1]}` : out
}
const penWidth = (w: 1 | 2) => (w === 2 ? 9 : 4)

/** The lines already drawn. Kept apart so they aren't worked out again for every point of the line being drawn. */
const Lines = memo(function Lines({ strokes }: { strokes: PadStroke[] }) {
  return (
    <g>
      {strokes.map((stroke, i) => (
        <polyline key={i} className="sp-line" points={pointsOf(stroke.p)} strokeWidth={penWidth(stroke.w)} />
      ))}
    </g>
  )
})

/**
 * A sheet to draw on with the mouse or a finger: pen and eraser, two pen widths, Undo and Clear. Lines are kept as
 * points, thinned as they are drawn, and shown as SVG.
 */
function Sketch({ kind, strokes, onChange }: { kind: PadKind; strokes: PadStroke[]; onChange: (strokes: PadStroke[]) => void }) {
  const height = sheetHeight(kind)
  const sheet = useRef<SVGSVGElement>(null)
  const [tool, setTool] = useState<'pen' | 'eraser'>('pen')
  const [width, setWidth] = useState<1 | 2>(1)
  const [live, setLive] = useState<number[] | null>(null)
  const [asking, setAsking] = useState(false)
  const [undos, setUndos] = useState(0)
  const history = useRef<PadStroke[][]>([])
  const latest = useRef({ strokes, tool, width, onChange })
  latest.current = { strokes, tool, width, onChange }
  const full = sketchFull(strokes)

  const remember = useCallback((before: PadStroke[]) => {
    history.current.push(before)
    if (history.current.length > 40) history.current.shift()
    setUndos(history.current.length)
  }, [])

  useEffect(() => {
    const element = sheet.current
    if (!element) return
    let line: number[] | null = null
    let erasing = false
    let before: PadStroke[] | null = null
    let held = false

    const commit = (next: PadStroke[]) => {
      latest.current.strokes = next
      latest.current.onChange(next)
    }
    const keepLine = () => {
      if (line && line.length >= 2) commit(latest.current.strokes.concat([{ w: latest.current.width, p: line }]))
      line = null
    }
    const at = (clientX: number, clientY: number) => {
      const box = element.getBoundingClientRect()
      if (!(box.width > 0 && box.height > 0)) return null
      return { x: ((clientX - box.left) / box.width) * SHEET_WIDTH, y: ((clientY - box.top) / box.height) * height }
    }
    const erase = (x: number, y: number) => {
      const next = eraseAt(latest.current.strokes, x, y)
      if (next !== latest.current.strokes) commit(next)
    }
    const start = (clientX: number, clientY: number) => {
      const point = at(clientX, clientY)
      if (!point) return
      const focused = document.activeElement as HTMLElement | null
      if (focused && focused !== document.body && typeof focused.blur === 'function') focused.blur()
      before = latest.current.strokes
      if (latest.current.tool === 'eraser') {
        erasing = true
        erase(point.x, point.y)
        return
      }
      if (sketchFull(latest.current.strokes)) return
      line = []
      addPoint(line, point.x, point.y, height)
      setLive(line.slice())
    }
    const move = (clientX: number, clientY: number) => {
      const point = at(clientX, clientY)
      if (!point) return
      if (erasing) return erase(point.x, point.y)
      if (!line || !addPoint(line, point.x, point.y, height)) return
      const used = countPoints(latest.current.strokes) + line.length / 2
      if (used >= PAD_LIMITS.points) {
        keepLine()
      } else if (line.length >= PAD_LIMITS.strokePoints * 2) {
        // A long line carries on as a new one from where it got to.
        const last = line.slice(-2)
        keepLine()
        line = sketchFull(latest.current.strokes) ? null : last
      }
      setLive(line ? line.slice() : null)
    }
    const end = () => {
      keepLine()
      erasing = false
      setLive(null)
      if (before && before !== latest.current.strokes) remember(before)
      before = null
    }

    const mouseMove = (event: MouseEvent) => move(event.clientX, event.clientY)
    const mouseUp = () => {
      if (!held) return
      held = false
      window.removeEventListener('mousemove', mouseMove)
      window.removeEventListener('mouseup', mouseUp)
      end()
    }
    const mouseDown = (event: MouseEvent) => {
      if (event.button !== 0) return
      // Kept from the page behind, which would take the drag as scrolling.
      event.stopPropagation()
      event.preventDefault()
      if (held) return
      held = true
      window.addEventListener('mousemove', mouseMove)
      window.addEventListener('mouseup', mouseUp)
      start(event.clientX, event.clientY)
    }
    let finger: number | null = null
    const touchOf = (event: TouchEvent) => {
      for (let i = 0; i < event.changedTouches.length; i++) if (event.changedTouches[i].identifier === finger) return event.changedTouches[i]
      return null
    }
    const touchStart = (event: TouchEvent) => {
      event.stopPropagation()
      event.preventDefault()
      if (finger !== null || held || !event.changedTouches.length) return
      finger = event.changedTouches[0].identifier
      start(event.changedTouches[0].clientX, event.changedTouches[0].clientY)
    }
    const touchMove = (event: TouchEvent) => {
      event.preventDefault()
      const touch = touchOf(event)
      if (touch) move(touch.clientX, touch.clientY)
    }
    const touchEnd = (event: TouchEvent) => {
      if (finger === null || !touchOf(event)) return
      event.preventDefault()
      finger = null
      end()
    }
    const active = { passive: false } as AddEventListenerOptions
    element.addEventListener('mousedown', mouseDown)
    element.addEventListener('touchstart', touchStart, active)
    element.addEventListener('touchmove', touchMove, active)
    element.addEventListener('touchend', touchEnd, active)
    element.addEventListener('touchcancel', touchEnd, active)
    return () => {
      element.removeEventListener('mousedown', mouseDown)
      element.removeEventListener('touchstart', touchStart)
      element.removeEventListener('touchmove', touchMove)
      element.removeEventListener('touchend', touchEnd)
      element.removeEventListener('touchcancel', touchEnd)
      window.removeEventListener('mousemove', mouseMove)
      window.removeEventListener('mouseup', mouseUp)
    }
  }, [height, remember])

  const undo = () => {
    const back = history.current.pop()
    setUndos(history.current.length)
    if (back) onChange(back)
  }
  const clear = () => {
    setAsking(false)
    if (!strokes.length) return
    remember(strokes)
    onChange([])
  }
  const pick = (on: boolean) => (on ? 'sp-tool on' : 'sp-tool')
  const pen = (w: 1 | 2) => {
    setTool('pen')
    setWidth(w)
  }

  return (
    <div className="sp-sketch">
      <div className="sp-tools">
        <div className="sp-toolset">
          <button type="button" className={pick(tool === 'pen' && width === 1)} aria-pressed={tool === 'pen' && width === 1} onClick={() => pen(1)}>
            Thin pen
          </button>
          <button type="button" className={pick(tool === 'pen' && width === 2)} aria-pressed={tool === 'pen' && width === 2} onClick={() => pen(2)}>
            Thick pen
          </button>
          <button type="button" className={pick(tool === 'eraser')} aria-pressed={tool === 'eraser'} onClick={() => setTool('eraser')}>
            Eraser
          </button>
        </div>
        <div className="sp-toolset end">
          <button type="button" className="sp-tool" disabled={!undos} onClick={undo}>
            Undo
          </button>
          <button type="button" className="sp-tool" disabled={!strokes.length} onClick={() => setAsking(true)}>
            Clear
          </button>
        </div>
      </div>
      {asking && (
        <div className="sp-ask">
          <span className="sp-ask-text">Clear the whole sketch?</span>
          <button type="button" className="sp-quiet bad" onClick={clear}>
            Clear
          </button>
          <button type="button" className="sp-quiet" onClick={() => setAsking(false)}>
            Keep
          </button>
        </div>
      )}
      {full && <p className="sp-note">This sketch is as big as a pad can hold. Erase some of it, or start another pad, to draw more.</p>}
      <div className="sp-sheet" style={{ paddingBottom: `${(height / SHEET_WIDTH) * 100}%` }}>
        <svg ref={sheet} className={tool === 'eraser' ? 'sp-sheet-in erasing' : 'sp-sheet-in'} viewBox={`0 0 ${SHEET_WIDTH} ${height}`} role="img" aria-label="Sketch">
          <Lines strokes={strokes} />
          {live && <polyline className="sp-line" points={pointsOf(live)} strokeWidth={penWidth(width)} />}
        </svg>
      </div>
    </div>
  )
}

const BackIcon = () => (
  <svg className="sp-back-icon" viewBox="0 0 10 16" aria-hidden="true">
    <path d="M8 1L2 8l6 7" />
  </svg>
)

/** One pad, open: its title, its form or text, its sketch, and Delete. */
function PadEditor({
  pad,
  saving,
  wide,
  onChange,
  onBack,
  onDelete
}: {
  pad: Pad
  saving: Saving
  wide: boolean
  onChange: (pad: Pad) => void
  onBack: () => void
  onDelete: () => void
}) {
  const drawn = pad.kind === 'blank'
  const [sketching, setSketching] = useState(drawn || pad.sketch.length > 0)
  const [asking, setAsking] = useState(false)
  const fields = padFields(pad.kind)
  const setField = (key: string, value: string) => onChange({ ...pad, fields: { ...pad.fields, [key]: value } })

  return (
    <div className="sp-pane">
      <div className="sp-head">
        {!wide && (
          <button type="button" className="sp-back" onClick={onBack} aria-label="Back to the pads">
            <div className="sp-back-in">
              <BackIcon />
              <span>Pads</span>
            </div>
          </button>
        )}
        <input
          type="text"
          className="sp-title"
          aria-label="Title"
          value={pad.title}
          maxLength={PAD_LIMITS.title}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => onChange({ ...pad, title: event.target.value })}
          onBlur={() => pad.title !== cleanTitle(pad.title, pad.kind) && onChange(renamePad(pad, pad.title))}
        />
        <span className="sp-saved">{saving.state === 'saved' ? 'Saved' : saving.state === 'failed' ? 'Not saved' : ''}</span>
      </div>
      {saving.state === 'failed' && <p className="sp-failed">{saving.reason} What you wrote is still here; Journeys tries again at your next change and when you leave the pad.</p>}
      <Scroll resetKey={pad.id}>
        {fields.length > 0 && (
          <div className="sp-band">
            <h3>{kindLabel(pad.kind)}</h3>
          </div>
        )}
        {fields.map((field) => (
          <label key={field.key} className={field.long ? 'sp-field long' : 'sp-field'}>
            <span className="sp-field-label">{field.label}</span>
            {field.long ? (
              <textarea
                className="sp-input area"
                rows={3}
                value={pad.fields[field.key] ?? ''}
                maxLength={PAD_LIMITS.field}
                spellCheck={false}
                onChange={(event) => setField(field.key, event.target.value)}
              />
            ) : (
              <input
                type="text"
                className="sp-input"
                value={pad.fields[field.key] ?? ''}
                maxLength={PAD_LIMITS.field}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => setField(field.key, event.target.value)}
              />
            )}
          </label>
        ))}
        {hasText(pad.kind) && (
          <textarea
            className="sp-text"
            aria-label="Note"
            placeholder="Type here"
            rows={12}
            value={pad.text}
            maxLength={PAD_LIMITS.text}
            spellCheck={false}
            onChange={(event) => onChange({ ...pad, text: event.target.value })}
          />
        )}
        {!drawn && (
          <div className="sp-band">
            <h3>Sketch</h3>
            <button type="button" className="sp-quiet" aria-expanded={sketching} onClick={() => setSketching(!sketching)}>
              {sketching ? 'Hide' : pad.sketch.length ? 'Show' : 'Add a sketch'}
            </button>
          </div>
        )}
        {sketching && <Sketch kind={pad.kind} strokes={pad.sketch} onChange={(sketch) => onChange({ ...pad, sketch })} />}
        <div className="sp-foot">
          {asking ? (
            <div className="sp-ask">
              <span className="sp-ask-text">Delete this pad? It can't be brought back.</span>
              <button type="button" className="sp-quiet bad" onClick={onDelete}>
                Delete
              </button>
              <button type="button" className="sp-quiet" onClick={() => setAsking(false)}>
                Keep
              </button>
            </div>
          ) : (
            <button type="button" className="sp-quiet bad" onClick={() => setAsking(true)}>
              Delete pad
            </button>
          )}
        </div>
      </Scroll>
    </div>
  )
}

/** The pads, newest first, under the kinds a new one can be. */
function PadsList({
  pads,
  limit,
  openId,
  notice,
  failed,
  onNew,
  onOpen
}: {
  pads: Pad[] | null
  limit: number
  openId: string | null
  notice: string | null
  failed: boolean
  onNew: (kind: PadKind) => void
  onOpen: (pad: Pad) => void
}) {
  const now = Date.now()
  return (
    <div className="sp-pane">
      <Scroll>
        <div className="sp-band">
          <h3>New</h3>
        </div>
        <div className="sp-kinds">
          {PAD_KINDS.map((kind) => (
            <div key={kind} className="sp-kind-cell">
              <button type="button" className="sp-kind" onClick={() => onNew(kind)}>
                {kindLabel(kind)}
              </button>
            </div>
          ))}
        </div>
        {notice && <p className="sp-failed">{notice}</p>}
        {!notice && pads && pads.length >= limit && <p className="sp-note">{FULL}</p>}
        <div className="sp-band">
          <h3>Pads</h3>
          {pads && pads.length > 0 && (
            <span className="sp-band-aside">
              {pads.length} of {limit}
            </span>
          )}
        </div>
        {failed ? (
          <Empty>Journeys couldn't read your pads. Leave this page and come back to try again.</Empty>
        ) : !pads ? (
          <Empty>Reading your pads</Empty>
        ) : !pads.length ? (
          <Empty>No pads yet. Start one above to jot a clearance, the ATIS or anything else.</Empty>
        ) : (
          pads.map((pad) => (
            <button key={pad.id} type="button" className={pad.id === openId ? 'sp-item on' : 'sp-item'} onClick={() => onOpen(pad)}>
              <div className="sp-item-in">
                <div className="sp-item-main">
                  <strong>{pad.title}</strong>
                  <span className="sp-item-sub">
                    {kindLabel(pad.kind)} · {padSummary(pad)}
                  </span>
                </div>
                <span className="sp-item-when">{whenChanged(pad.changedAt, now)}</span>
              </div>
            </button>
          ))
        )}
      </Scroll>
    </div>
  )
}

/**
 * The Scratchpad page: the list of pads, and the one that is open. Side by side when wide; in portrait the list,
 * then the pad with a way back. A pad saves itself a moment after the last change and when it is left.
 */
export function ScratchpadScreen(props: { wide: boolean; call: Call; legLabel?: string | null }) {
  const { wide } = props
  const [pads, setPads] = useState<Pad[] | null>(null)
  const [limit, setLimit] = useState(PAD_LIMITS.pads)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState<Pad | null>(null)
  const [saving, setSaving] = useState<Saving>({ state: 'idle' })
  const [notice, setNotice] = useState<string | null>(null)

  const call = useRef(props.call)
  call.current = props.call
  const alive = useRef(true)
  const current = useRef<Pad | null>(null)
  const dirty = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Pads whose last save didn't go through: their text is kept here and sent again when they are next opened. */
  const unsaved = useRef<Record<string, Pad>>({})
  /** Saves, deletes and reads go one after another, so an older save never lands on top of a newer one. */
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const next = (work: () => Promise<unknown>, done: (answer: unknown) => void, wrong: () => void) => {
    queue.current = queue.current
      .then(work)
      .then(
        (answer) => alive.current && done(answer),
        () => alive.current && wrong()
      )
      .then(undefined, () => undefined)
  }
  const replace = (pad: Pad) =>
    setPads((list) => (list ? sortPads(list.some((kept) => kept.id === pad.id) ? list.map((kept) => (kept.id === pad.id ? pad : kept)) : list.concat([pad])) : list))

  const read = () => {
    next(
      () => call.current('tabletPadsList', []),
      (answer) => {
        const got = answer as PadList | null
        if (!got || !Array.isArray(got.pads)) return setFailed(true)
        setFailed(false)
        if (typeof got.limit === 'number' && got.limit > 0) setLimit(got.limit)
        // What couldn't be saved yet is shown as the player left it, not as the file has it.
        const kept = got.pads.map((pad) => unsaved.current[pad.id] ?? pad)
        const missing = Object.keys(unsaved.current)
          .filter((id) => !got.pads.some((pad) => pad.id === id))
          .map((id) => unsaved.current[id])
        setPads(sortPads(kept.concat(missing)))
      },
      () => setFailed(true)
    )
  }

  /** Send the open pad now, if it has changed since it was last sent. */
  const flush = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    const pad = current.current
    if (!pad || !dirty.current) return
    dirty.current = false
    const sent = renamePad(pad, pad.title)
    if (alive.current) {
      replace({ ...sent, changedAt: Date.now() })
      setSaving({ state: 'saving' })
    }
    const wrong = (reason: string) => {
      unsaved.current[sent.id] = sent
      if (current.current && current.current.id === sent.id) {
        dirty.current = true
        setSaving({ state: 'failed', reason })
      } else setNotice(`Journeys couldn't save your last changes to "${sent.title}". Open it to try again; what you wrote is still there.`)
    }
    next(
      () => call.current('tabletPadSave', [sent]),
      (answer) => {
        const result = answer as PadSaveResult | null
        if (!result || !result.ok) return wrong(result && typeof result.reason === 'string' ? result.reason : NOT_SAVED)
        delete unsaved.current[sent.id]
        replace(result.pad)
        if (current.current && current.current.id === sent.id) setSaving({ state: dirty.current ? 'idle' : 'saved' })
      },
      () => wrong(NOT_SAVED)
    )
  }
  const flushNow = useRef(flush)
  flushNow.current = flush

  useEffect(() => {
    alive.current = true
    read()
    return () => {
      // Leaving the page saves the open pad; the answer is no longer waited for.
      flushNow.current()
      alive.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const show = (pad: Pad | null) => {
    flush()
    current.current = pad
    setOpen(pad)
    setSaving({ state: 'idle' })
    setNotice(null)
    dirty.current = !!pad && !!unsaved.current[pad.id]
    if (dirty.current) timer.current = setTimeout(() => flushNow.current(), SAVE_AFTER_MS)
  }

  const change = (pad: Pad) => {
    current.current = pad
    setOpen(pad)
    dirty.current = true
    setSaving((was) => (was.state === 'saved' ? { state: 'idle' } : was))
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => flushNow.current(), SAVE_AFTER_MS)
  }

  const start = (kind: PadKind) => {
    flush()
    if (pads && pads.length >= limit) return setNotice(FULL)
    setNotice(null)
    const draft = newPad(kind, props.legLabel, Date.now())
    next(
      () => call.current('tabletPadSave', [draft]),
      (answer) => {
        const result = answer as PadSaveResult | null
        if (!result || !result.ok) return setNotice(result && typeof result.reason === 'string' ? result.reason : "Journeys couldn't start a new pad. Try again.")
        replace(result.pad)
        show(result.pad)
      },
      () => setNotice("Journeys couldn't start a new pad. Try again.")
    )
  }

  const remove = (pad: Pad) => {
    // What was typed goes first, so a delete that fails loses nothing.
    flush()
    const kept = () => {
      setNotice(`Journeys couldn't delete "${pad.title}". It is still in the list.`)
      current.current = null
      setOpen(null)
    }
    next(
      () => call.current('tabletPadDelete', [pad.id]),
      (answer) => {
        if (answer !== true) return kept()
        delete unsaved.current[pad.id]
        setPads((list) => (list ? list.filter((other) => other.id !== pad.id) : list))
        if (current.current && current.current.id === pad.id) {
          current.current = null
          setOpen(null)
        }
        setNotice(null)
      },
      kept
    )
  }

  const back = () => {
    show(null)
    read()
  }

  const list = <PadsList pads={pads} limit={limit} openId={open ? open.id : null} notice={notice} failed={failed} onNew={start} onOpen={show} />
  const editor = open && <PadEditor key={open.id} pad={open} saving={saving} wide={wide} onChange={change} onBack={back} onDelete={() => remove(open)} />

  if (!wide) return <div className="sp">{editor || list}</div>
  return (
    <div className="sp wide">
      <div className="sp-side">{list}</div>
      <div className="sp-main">
        {editor || (
          <div className="sp-pane">
            <Empty>Pick a pad on the left, or start a new one.</Empty>
          </div>
        )}
      </div>
    </div>
  )
}
