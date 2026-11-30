import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import Explorer from '../viz/Explorer.jsx'
import { makeSampleRows, SAMPLE_MAPPING } from '../lib/sample.js'

/** Development only: the viewer on generated data. ?n= sets the row count. */
export default function DevViewer() {
  const n = Math.min(100000, Number(new URLSearchParams(window.location.search).get('n')) || 9000)
  const rows = useMemo(() => makeSampleRows(n), [n])
  const quality = new URLSearchParams(window.location.search).get('q') || 'auto'
  return (
    <Explorer
      rows={rows}
      mapping={SAMPLE_MAPPING}
      quality={quality}
      title="Synthetic galaxy survey (dev)"
      meta="Only you can see it"
      actions={
        <Link className="btn" to="/">
          Home
        </Link>
      }
    />
  )
}
