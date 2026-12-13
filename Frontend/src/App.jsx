import React, { useEffect } from 'react'
import Layout from './components/Layout/Layout'
import MainRoutes from './routes/MainRoutes'
import ScrollToTop from './components/ScrollToTop'
import { AuthProvider } from './context/AuthContext'

const getSavedTheme = () => {
  try {
    const saved = localStorage.getItem('theme')
    return saved === 'light' || saved === 'dark' ? saved : 'dark'
  } catch {
    return 'dark'
  }
}

// Synchronously ensure data-theme is present before first render (backup to blocking head script)
if (typeof document !== 'undefined' && !document.documentElement.getAttribute('data-theme')) {
  document.documentElement.setAttribute('data-theme', getSavedTheme())
}

const App = () => {
  useEffect(() => {
    const savedTheme = getSavedTheme()
    if (document.documentElement.getAttribute('data-theme') !== savedTheme) {
      document.documentElement.setAttribute('data-theme', savedTheme)
    }

    const handleStorageChange = (e) => {
      if (e.key === 'theme') {
        const nextTheme = e.newValue === 'light' || e.newValue === 'dark' ? e.newValue : 'dark'
        document.documentElement.setAttribute('data-theme', nextTheme)
      }
    }

    window.addEventListener('storage', handleStorageChange)
    return () => window.removeEventListener('storage', handleStorageChange)
  }, [])

  return (
    <AuthProvider>
      <ScrollToTop />
      <Layout>
        <MainRoutes />
      </Layout>
    </AuthProvider>
  )
}

export default App
