import { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react'
import { getUserProfile, logoutUser } from '../services/api'

const AuthContext = createContext(null)

const hasStoredToken = () => {
  try {
    return Boolean(localStorage.getItem('token'))
  } catch {
    return false
  }
}

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(hasStoredToken)

  useEffect(() => {
    let isMounted = true

    const checkAuth = async () => {
      if (!hasStoredToken()) {
        if (isMounted) {
          setLoading(false)
        }
        return
      }

      try {
        const data = await getUserProfile()
        if (isMounted && data?.user) {
          setUser(data.user)
        }
      } catch {
        if (isMounted) {
          setUser(null)
        }
      } finally {
        if (isMounted) {
          setLoading(false)
        }
      }
    }

    checkAuth()

    const handleAuthLogout = () => {
      localStorage.removeItem('token')
      setUser(null)
    }

    window.addEventListener('auth:logout', handleAuthLogout)

    return () => {
      isMounted = false
      window.removeEventListener('auth:logout', handleAuthLogout)
    }
  }, [])

  const login = useCallback((param1, param2) => {
    let userObj = param1
    if (typeof param1 === 'string' && param2 && typeof param2 === 'object') {
      userObj = param2
    }
    setUser(userObj)
  }, [])

  const logout = useCallback(async () => {
    try {
      await logoutUser()
    } catch (err) {
      console.error('Logout error:', err)
    } finally {
      localStorage.removeItem('token')
      setUser(null)
      window.dispatchEvent(new Event('auth:logout'))
    }
  }, [])

  const updateUser = useCallback((updatedUser) => {
    setUser(updatedUser)
  }, [])

  const value = useMemo(
    () => ({
      user,
      token: user ? 'cookie-authenticated' : null,
      loading,
      isAuthenticated: Boolean(user),
      login,
      logout,
      updateUser,
    }),
    [user, loading, login, logout, updateUser]
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}

export default AuthContext
