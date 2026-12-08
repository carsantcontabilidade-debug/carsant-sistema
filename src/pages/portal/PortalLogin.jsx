import { useState } from 'react'
import { Navigate } from 'react-router-dom'
import { usePortalAuth } from '../../contexts/PortalAuthContext'
import { Building2, Eye, EyeOff, Loader2 } from 'lucide-react'

export default function PortalLogin() {
  const { user, signIn } = usePortalAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPass, setShowPass] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(() => {
    try {
      if (sessionStorage.getItem('carsant_portal_bloqueado')) {
        sessionStorage.removeItem('carsant_portal_bloqueado')
        return 'Seu acesso ao Portal está desativado. Em caso de dúvida, fale com a CARSANT Contabilidade.'
      }
    } catch {}
    return ''
  })

  if (user) return <Navigate to="/portal" />

  async function handleSubmit(e) {
    e.preventDefault()
    setLoading(true)
    setError('')
    const { error } = await signIn(email, password)
    if (error) setError('E-mail ou senha inválidos. Tente novamente.')
    setLoading(false)
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-brand-900 via-brand-700 to-brand-500 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="mx-auto mb-4 w-48">
            <img src="/logo.png" alt="CARSANT Contabilidade" className="w-full rounded-2xl shadow-2xl" />
          </div>
          <p className="text-blue-200 text-sm mt-2">Portal do Cliente</p>
        </div>

        <div className="bg-white rounded-2xl shadow-2xl p-8">
          <h2 className="text-lg font-semibold text-gray-900 mb-6">Entrar no portal</h2>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="form-group">
              <label className="form-label">E-mail</label>
              <input
                type="email"
                className="input"
                placeholder="seu@email.com"
                value={email}
                onChange={e => setEmail(e.target.value)}
                required
                autoFocus
              />
            </div>

            <div className="form-group">
              <label className="form-label">Senha</label>
              <div className="relative">
                <input
                  type={showPass ? 'text' : 'password'}
                  className="input pr-10"
                  placeholder="••••••••"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPass(!showPass)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                >
                  {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-700">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="btn-primary w-full justify-center py-2.5 mt-2"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              {loading ? 'Entrando...' : 'Entrar'}
            </button>
          </form>
        </div>

        <p className="text-center text-blue-200 text-xs mt-6">
          CARSANT Contabilidade — Feira de Santana, BA
        </p>
      </div>
    </div>
  )
}
