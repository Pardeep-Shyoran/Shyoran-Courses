import { lazy, Suspense } from 'react'
import { Routes, Route } from 'react-router-dom'
import ProtectedRoute from '../components/ProtectedRoute'
import PublicRoute from '../components/PublicRoute'

const Home = lazy(() => import('../pages/Home/Home'))
const About = lazy(() => import('../pages/About/About'))
const Contact = lazy(() => import('../pages/Contact/Contact'))
const Login = lazy(() => import('../pages/Auth/Login'))
const Register = lazy(() => import('../pages/Auth/Register'))
const Dashboard = lazy(() => import('../pages/Dashboard/Dashboard'))
const Courses = lazy(() => import('../pages/Courses/Courses'))
const CoursePlayer = lazy(() => import('../pages/Courses/CoursePlayer'))

const RouteFallback = () => (
  <div
    role="status"
    aria-label="Loading page"
    style={{
      display: 'flex',
      justifyContent: 'center',
      alignItems: 'center',
      minHeight: '60vh',
    }}
  >
    <style>{'@keyframes routeSpin { to { transform: rotate(360deg); } }'}</style>
    <div
      style={{
        width: '36px',
        height: '36px',
        border: '3px solid var(--border-color, rgba(255,255,255,0.12))',
        borderTopColor: 'var(--primary-color, #e2583e)',
        borderRadius: '50%',
        animation: 'routeSpin 0.8s linear infinite',
      }}
    />
  </div>
)

const MainRoutes = () => {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/about" element={<About />} />
        <Route path="/contact" element={<Contact />} />
        <Route
          path="/login"
          element={
            <PublicRoute>
              <Login />
            </PublicRoute>
          }
        />
        <Route
          path="/register"
          element={
            <PublicRoute>
              <Register />
            </PublicRoute>
          }
        />
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <Dashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/courses"
          element={
            <ProtectedRoute>
              <Courses />
            </ProtectedRoute>
          }
        />
        <Route
          path="/courses/:id"
          element={
            <ProtectedRoute>
              <CoursePlayer />
            </ProtectedRoute>
          }
        />
      </Routes>
    </Suspense>
  )
}

export default MainRoutes
