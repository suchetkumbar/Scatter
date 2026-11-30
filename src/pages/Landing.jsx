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
        <h1>See every row of your data.</h1>
        <p>
          Upload a CSV or JSON file and Scatter turns each row into a particle. Sweep through it, filter it by value
          or group, and share a view-only link when you’re ready.
        </p>
        <div className="landing-cta">
          <Link className="btn primary" to={user ? '/app' : '/login'}>
            {user ? 'Open your datasets' : 'Start for free'}
          </Link>
          <Link className="btn outline" to={user ? '/app/new?sample=1' : '/login'}>
            Try the sample dataset
          </Link>
        </div>
        <p className="hint">The galaxy on this page is sample data. Move your pointer through it.</p>
      </main>
    </div>
  )
}
