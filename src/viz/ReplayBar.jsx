import { useEffect, useMemo, useRef, useState } from 'react'
import { formatSequenceValue, revealOrder } from '../lib/sequence.js'

/**
 * Replays the dataset in the order of a date or sequence column: points appear
 * as playback reaches them. Progress lives in the renderer; this bar only
 * mirrors it, so playback never re-renders the whole viewer.
 */
export default function ReplayBar({ controller, rows, points, columns, reduced, onClose }) {
  const [column, setColumn] = useState(columns[0])
  const [state, setState] = useState({ p: 0, playing: false })
  const info = useMemo(() => revealOrder(rows, points, column), [rows, points, column])
  const sorted = useMemo(() => Float32Array.from(info.order).sort(), [info])
  const started = useRef(false)

  useEffect(() => {
    const c = controller.current?.replay
    if (!c) return
    c.start(info.order, (p, playing) => setState({ p, playing }))
    if (!reduced) c.play()
    started.current = true
    return () => c.stop()
  }, [controller, info, reduced])

  // How many rows are on screen at the current point in time.
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid] <= state.p) lo = mid + 1
    else hi = mid
  }
  const shown = lo
  const span = info.max - info.min
  const at = formatSequenceValue(info.min + state.p * span, info.kind, span)
  const c = controller.current?.replay

  return (
    <div className="replay-bar" role="group" aria-label={`Replay by ${column.name}`}>
      {!reduced && (
        <button
          className="btn replay-play"
          onClick={() => (state.playing ? c?.pause() : c?.play())}
          aria-label={state.playing ? 'Pause' : state.p >= 1 ? 'Play again' : 'Play'}
        >
          {state.playing ? <PauseIcon /> : <PlayIcon />}
        </button>
      )}
      <input
        className="replay-scrub"
        type="range"
        min="0"
        max="1"
        step="0.001"
        value={state.p}
        aria-label="Point in time"
        onChange={(e) => {
          c?.pause()
          c?.seek(+e.target.value)
        }}
      />
      <div className="replay-readout">
        <strong>{at}</strong>
        <span className="muted num">{shown.toLocaleString()} rows</span>
      </div>
      {columns.length > 1 && (
        <select
          value={column.name}
          aria-label="Replay by column"
          onChange={(e) => setColumn(columns.find((x) => x.name === e.target.value))}
        >
          {columns.map((x) => (
            <option key={x.name} value={x.name}>
              by {x.name}
            </option>
          ))}
        </select>
      )}
      <button className="btn ghost" onClick={onClose}>
        Done
      </button>
    </div>
  )
}

const PlayIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden fill="currentColor">
    <path d="M3 1.8v10.4a.6.6 0 0 0 .9.5l8.4-5.2a.6.6 0 0 0 0-1L3.9 1.3a.6.6 0 0 0-.9.5Z" />
  </svg>
)
const PauseIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden fill="currentColor">
    <rect x="2.5" y="1.5" width="3.2" height="11" rx="0.8" />
    <rect x="8.3" y="1.5" width="3.2" height="11" rx="0.8" />
  </svg>
)
