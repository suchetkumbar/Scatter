import { lazy, Suspense, useMemo } from 'react'
import { Link } from 'react-router-dom'
import TopBar from '../components/TopBar.jsx'
import { useAuth } from '../auth/AuthProvider.jsx'
import { makeSampleRows, SAMPLE_MAPPING } from '../lib/sample.js'

const Explorer = lazy(() => import('../viz/Explorer.jsx'))

export default function Landing() {
  const { user } = useAuth()
  const rows = useMemo(() => makeSampleRows(7000, 11), [])
  return (
    <div className="landing">
      <div className="landing-cloud">
        <Suspense fallback={null}>
          <Explorer rows={rows} mapping={SAMPLE_MAPPING} compact />
        </Suspense>
      </div>
      <TopBar />
      <main className="landing-copy">
        <h1>
          Your data,
          <br />
          as a cloud you can touch.
        </h1>
        <p>
          Drop in a CSV or JSON file, map its columns, and explore every row as a particle. Sweep the cursor through it,
          filter it by value or category, and share a read-only link when you're ready.
        </p>
        <div className="landing-cta">
          <Link className="btn primary" to={user ? '/app' : '/login'}>
            {user ? 'Open your datasets' : 'Get started, it’s free'}
          </Link>
          <Link className="btn ghost" to={user ? '/app/new?sample=1' : '/login'}>
            Try the sample dataset
          </Link>
        </div>
        <p className="hint">Move your cursor through the galaxy behind this text.</p>
      </main>
    </div>
  )
}
