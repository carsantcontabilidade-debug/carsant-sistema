import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useIdleLogout, registrarLoginComoAtividade } from '../hooks/useIdleLogout'

const PortalAuthContext = createContext({})

const SECOES = ['honorarios', 'documentos', 'comunicacao', 'certidoes']
const MINUTOS_INATIVIDADE = 60

export function PortalAuthProvider({ children }) {
  const navigate = useNavigate()
  const [user, setUser] = useState(null)
  const [cliente, setCliente] = useState(null)
  const [loading, setLoading] = useState(true)
  const [contadores, setContadores] = useState({ honorarios: 0, documentos: 0, comunicacao: 0, certidoes: 0 })

  // Mesmo motivo do AuthContext: o Supabase reenvia SIGNED_IN com a mesma
  // sessão sempre que a aba volta a ficar visível — não pode virar um
  // "login novo" que remonta a página inteira.
  const usuarioAtualRef = useRef(null)

  useEffect(() => {
    function aplicarSessao(session) {
      const novoId = session?.user?.id ?? null
      if (novoId === usuarioAtualRef.current) return
      usuarioAtualRef.current = novoId
      setUser(session?.user ?? null)
      if (novoId) {
        setLoading(true)
        fetchCliente(novoId)
      } else {
        setCliente(null)
        setLoading(false)
      }
    }

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) aplicarSessao(session)
      else setLoading(false)
    })

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      aplicarSessao(session)
    })

    return () => subscription.unsubscribe()
  }, [])

  async function fetchCliente(userId) {
    const { data, error } = await supabase.from('clientes').select('*').eq('auth_user_id', userId).maybeSingle()
    // Cliente inativo (ou sem vínculo) não usa o Portal: o banco já não
    // devolve a ficha dele (RLS), então encerra a sessão e avisa na tela de
    // login. Erro de rede não derruba ninguém.
    // Funcionário do escritório (tem linha em profiles) abrindo o Portal
    // não é derrubado: a sessão é a mesma do sistema interno.
    let ehEquipe = false
    if (!error && !data) {
      const { data: perfil } = await supabase.from('profiles').select('id').eq('id', userId).maybeSingle()
      ehEquipe = !!perfil
    }
    if (!error && !ehEquipe && (!data || data.ativo === false)) {
      try { sessionStorage.setItem('carsant_portal_bloqueado', '1') } catch {}
      // 'local': encerra só NESTE navegador. O padrão ('global') derruba a
      // sessão do usuário em todos os aparelhos — e as rotas da api/ passam
      // a responder "Sessão inválida" (aconteceu em 08/12/2026 no lote).
      await supabase.auth.signOut({ scope: 'local' })
      setCliente(null)
      setLoading(false)
      return
    }
    setCliente(data)
    setLoading(false)
    if (data?.id) fetchContadores(data.id)
  }

  // "Novo" = criado depois da última visita registrada naquela seção (ou
  // qualquer item, se o cliente nunca visitou a seção ainda).
  async function fetchContadores(clienteId) {
    const { data: leituras } = await supabase.from('portal_leituras').select('secao, visitado_em').eq('cliente_id', clienteId)
    const visitadoEm = Object.fromEntries((leituras || []).map(l => [l.secao, l.visitado_em]))

    const [cobrancasRes, notasRes, documentosRes, comunicacoesRes, chatRes, certidoesRes] = await Promise.all([
      contarNovos('cobrancas', clienteId, visitadoEm.honorarios),
      contarNovos('notas_fiscais', clienteId, visitadoEm.honorarios, { status: 'emitida' }),
      contarNovos('documentos_cliente', clienteId, visitadoEm.documentos, { origem: 'escritorio' }),
      contarNovos('comunicacoes', clienteId, visitadoEm.comunicacao),
      contarMensagensChatNovas(clienteId, visitadoEm.comunicacao),
      contarNovos('certidoes', clienteId, visitadoEm.certidoes),
    ])

    setContadores({
      honorarios: cobrancasRes + notasRes,
      documentos: documentosRes,
      comunicacao: comunicacoesRes + chatRes,
      certidoes: certidoesRes,
    })
  }

  // Mensagens de chat do escritório não têm cliente_id direto (ficam
  // dentro de chat_conversas) — busca as conversas do cliente primeiro.
  async function contarMensagensChatNovas(clienteId, desde) {
    const { data: conversas } = await supabase.from('chat_conversas').select('id').eq('cliente_id', clienteId)
    const ids = (conversas || []).map((c) => c.id)
    if (ids.length === 0) return 0
    let query = supabase.from('chat_mensagens').select('id', { count: 'exact', head: true }).eq('origem', 'escritorio').in('conversa_id', ids)
    if (desde) query = query.gt('created_at', desde)
    const { count } = await query
    return count || 0
  }

  async function contarNovos(tabela, clienteId, desde, filtrosExtras = {}) {
    let query = supabase.from(tabela).select('id', { count: 'exact', head: true }).eq('cliente_id', clienteId)
    Object.entries(filtrosExtras).forEach(([campo, valor]) => { query = query.eq(campo, valor) })
    if (desde) query = query.gt('created_at', desde)
    const { count } = await query
    return count || 0
  }

  async function marcarSecaoVisitada(secao) {
    if (!cliente?.id || !SECOES.includes(secao)) return
    setContadores(c => ({ ...c, [secao]: 0 }))
    await supabase.from('portal_leituras').upsert({ cliente_id: cliente.id, secao, visitado_em: new Date().toISOString() })
  }

  async function signIn(email, password) {
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    // Sem isto, um "última atividade" antigo (de horas atrás, mesma aba)
    // podia fazer o login recém-feito ser deslogado na hora pelo
    // useIdleLogout, sem nenhuma mensagem de erro visível.
    if (!error) registrarLoginComoAtividade()
    return { error }
  }

  // 'local': sai só NESTE navegador. O padrão do Supabase ('global')
  // encerra a sessão do usuário em todos os aparelhos — uma aba parada
  // deslogando por inatividade derrubava o Chrome em uso, e as rotas da
  // api/ respondiam "Sessão inválida" (envio de cobranças, 08/12/2026).
  async function signOut() {
    await supabase.auth.signOut({ scope: 'local' })
  }

  async function signOutPorInatividade() {
    await signOut()
    navigate('/portal/login')
  }

  useIdleLogout(!!user, MINUTOS_INATIVIDADE, signOutPorInatividade)

  return (
    <PortalAuthContext.Provider value={{ user, cliente, loading, signIn, signOut, contadores, marcarSecaoVisitada }}>
      {children}
    </PortalAuthContext.Provider>
  )
}

export const usePortalAuth = () => useContext(PortalAuthContext)
