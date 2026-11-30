import { lazy, Suspense, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import TopBar from '../components/TopBar.jsx'
import { useAuth } from '../auth/AuthProvider.jsx'
import { makeSampleRows, SAMPLE_MAPPING } from '../lib/sample.js'

const Explorer = lazy(() => import('../viz/Explorer.jsx'))

export default function Landing() {
  const { user } = useAuth()
  const rows = useMemo(() => makeSampleRows(7000, 11), [])
  const [arrangement, setArrangement] = useState('scatter')
  return (
    <div className="landing">
      <div className="landing-cloud">
        <Suspense fallback={null}>
          <Explorer rows={rows} mapping={SAMPLE_MAPPING} compact layout={arrangement} />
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
        <div className="landing-arrange">
          <p>Rearrange the sample. Each star keeps its place in the data as it moves.</p>
          <div className="segmented" role="radiogroup" aria-label="Arrange the sample">
            {[
              ['scatter', 'Scatter'],
              ['groups', 'Groups'],
              ['distribution', 'Distribution'],
              ['ranked', 'Ranked'],
            ].map(([id, label]) => (
              <button
                key={id}
                role="radio"
                aria-checked={arrangement === id}
                className={arrangement === id ? 'on' : ''}
                onClick={() => setArrangement(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <p className="hint">The galaxy is generated sample data. Move your pointer through it.</p>
      </main>
    </div>
  )
}
