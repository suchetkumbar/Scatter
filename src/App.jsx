import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider, ProtectedRoute } from './auth/AuthProvider.jsx'
import Landing from './pages/Landing.jsx'
import Login from './pages/Login.jsx'
import Dashboard from './pages/Dashboard.jsx'
import NewDataset from './pages/NewDataset.jsx'
import ResetPassword from './pages/ResetPassword.jsx'

// three.js only loads on the pages that draw the cloud.
const Viewer = lazy(() => import('./pages/Viewer.jsx'))
const SharedView = lazy(() => import('./pages/SharedView.jsx'))
// Dev-only harness: the full viewer on sample data, no sign-in. Removed from production builds.
const DevViewer = import.meta.env.DEV ? lazy(() => import('./pages/DevViewer.jsx')) : null

const Loading = () => <div className="page-center muted">Loading…</div>

export default function App() {
  return (
    <AuthProvider>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/login" element={<Login />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/s/:token" element={<SharedView />} />
          <Route
            path="/app"
            element={
              <ProtectedRoute>
                <Dashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/app/new"
            element={
              <ProtectedRoute>
                <NewDataset />
              </ProtectedRoute>
            }
          />
          <Route
            path="/app/d/:id"
            element={
              <ProtectedRoute>
                <Viewer />
              </ProtectedRoute>
            }
          />
          {DevViewer && <Route path="/dev/viewer" element={<DevViewer />} />}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </AuthProvider>
  )
}
