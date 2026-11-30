import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import Explorer from '../viz/Explorer.jsx'
import { loadSharedDataset } from '../lib/datasets.js'

/** Public, read-only view of a dataset opened through its share link. */
export default function SharedView() {
  const { token } = useParams()
  const [state, setState] = useState({ status: 'loading' })

  useEffect(() => {
    let alive = true
    loadSharedDataset(token)
      .then(({ ds, rows }) => alive && setState({ status: 'ready', ds, rows }))
      .catch((e) => alive && setState({ status: 'error', message: e.message }))
    return () => {
      alive = false
    }
  }, [token])

  if (state.status === 'loading') return <div className="page-center muted">Opening shared dataset…</div>
  if (state.status === 'error')
    return (
      <div className="page-center">
        <div className="card narrow">
          <h1>This link isn’t available</h1>
          <p className="muted">{state.message}</p>
          <Link className="btn primary" to="/">
            Go to Scatter
          </Link>
        </div>
      </div>
    )

  return (
    <Explorer
      rows={state.rows}
      mapping={state.ds.mapping}
      title={state.ds.name}
      meta="shared read-only"
      actions={
        <Link className="btn ghost" to="/">
          Make your own with Scatter
        </Link>
      }
    />
  )
}
