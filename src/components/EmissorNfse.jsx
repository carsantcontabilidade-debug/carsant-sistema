import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { Loader2, FileText, Send, XCircle, Download, Plus, Trash2, AlertTriangle, CheckCircle2, Search } from 'lucide-react'

// Emissor de NFS-e (Padrão Nacional) de UM cliente. Usado no sistema do escritório
// (com clienteId) e no Portal do Cliente (sem clienteId: o servidor usa a empresa do usuário).

export async function chamarEmissor(corpo) {
  const { data: { session } } = await supabase.auth.getSession()
  const resp = await fetch('/api/nfse-consultar', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` },
    body: JSON.stringify(corpo),
  })
  const r = await resp.json().catch(() => ({}))
  if (!resp.ok || r.ok === false) throw new Error(r.erro || r.error || `Erro ${resp.status}`)
  return r
}

const moeda = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const so = (v) => String(v ?? '').replace(/\D/g, '')
const hoje = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10)
const fmtDoc = (d) => {
  const x = so(d)
  if (x.length === 14) return x.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
  if (x.length === 11) return x.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')
  return d || ''
}
const STATUS = {
  emitindo: ['Enviando', 'bg-blue-50 text-blue-700'],
  emitida: ['Emitida', 'bg-green-50 text-green-700'],
  rejeitada: ['Recusada', 'bg-red-50 text-red-700'],
  cancelada: ['Cancelada', 'bg-gray-200 text-gray-600'],
}
const NOVA = { servicoId: '', descricao: '', cTribNac: '', valor: '', competencia: hoje(), tomador: { documento: '', nome: '', email: '', fone: '', endereco: { cep: '', codigoMunicipioIbge: '', logradouro: '', numero: '', complemento: '', bairro: '', municipio: '' } } }

export default function EmissorNfse({ clienteId = null, modoPortal = false, aoAtualizar }) {
  const [info, setInfo] = useState(null)
  const [carregando, setCarregando] = useState(true)
  const [msg, setMsg] = useState(null)
  const [nova, setNova] = useState(NOVA)
  const [conferir, setConferir] = useState(false)
  const [emitindo, setEmitindo] = useState(false)
  const [cancelando, setCancelando] = useState(null)
  const [servicoNovo, setServicoNovo] = useState(null)
  const [busca, setBusca] = useState('')
  const [comEndereco, setComEndereco] = useState(false)

  async function carregar() {
    setCarregando(true)
    try {
      const r = await chamarEmissor({ tipo: 'emissor-info', cliente_id: clienteId || undefined })
      setInfo(r)
      setNova((n) => ({ ...n, descricao: n.descricao || r.config?.nfse_descricao_padrao || '', cTribNac: n.cTribNac || r.config?.nfse_c_trib_nac || '' }))
    } catch (e) { setMsg({ erro: e.message }); setInfo(null) } finally { setCarregando(false) }
  }
  useEffect(() => { setNova(NOVA); setMsg(null); carregar() }, [clienteId]) // eslint-disable-line react-hooks/exhaustive-deps

  const t = nova.tomador
  const setT = (k, v) => setNova((n) => ({ ...n, tomador: { ...n.tomador, [k]: v } }))
  const setEnd = (k, v) => setNova((n) => ({ ...n, tomador: { ...n.tomador, endereco: { ...n.tomador.endereco, [k]: v } } }))

  function escolherServico(id) {
    const s = info?.servicos?.find((x) => x.id === id)
    setNova((n) => ({ ...n, servicoId: id, descricao: s ? s.descricao : n.descricao, cTribNac: s ? s.c_trib_nac : n.cTribNac, valor: s?.valor_padrao ? String(s.valor_padrao) : n.valor }))
  }

  // Ao digitar um documento já usado, preenche o tomador salvo
  function aoDocumento(v) {
    setT('documento', v)
    const d = so(v)
    const salvo = info?.tomadores?.find((x) => x.documento === d)
    if (salvo) setNova((n) => ({ ...n, tomador: { documento: v, nome: salvo.nome || '', email: salvo.email || '', fone: salvo.fone || '', endereco: { ...NOVA.tomador.endereco, ...(salvo.endereco || {}) } } }))
  }

  async function buscarCep() {
    const cep = so(t.endereco.cep)
    if (cep.length !== 8) return
    try {
      const r = await (await fetch(`https://viacep.com.br/ws/${cep}/json/`)).json()
      if (!r.erro) setNova((n) => ({ ...n, tomador: { ...n.tomador, endereco: { ...n.tomador.endereco, logradouro: r.logradouro || n.tomador.endereco.logradouro, bairro: r.bairro || n.tomador.endereco.bairro, codigoMunicipioIbge: r.ibge || '', municipio: `${r.localidade}-${r.uf}` } } }))
    } catch { /* digitação manual continua possível */ }
  }

  const docT = so(t.documento)
  const precisaEndereco = docT.length === 14
  const erroForm = useMemo(() => {
    if (!(Number(String(nova.valor).replace(',', '.')) > 0)) return 'Informe o valor do serviço.'
    if (nova.descricao.trim().length < 5) return 'Descreva o serviço prestado.'
    if (so(nova.cTribNac).length !== 6) return 'Informe o código de tributação nacional (6 dígitos).'
    if (docT && ![11, 14].includes(docT.length)) return 'CPF/CNPJ do tomador inválido.'
    if (docT && !t.nome.trim()) return 'Informe o nome do tomador.'
    if ((precisaEndereco || t.endereco.logradouro.trim()) && (!t.endereco.logradouro.trim() || so(t.endereco.cep).length !== 8 || so(t.endereco.codigoMunicipioIbge).length !== 7 || !t.endereco.bairro)) return 'Tomador com CNPJ precisa de endereço completo (CEP, logradouro, bairro e município).'
    return null
  }, [nova, docT, precisaEndereco, t])

  async function emitir() {
    setEmitindo(true); setMsg(null)
    try {
      const endereco = t.endereco.logradouro.trim() ? { cep: so(t.endereco.cep), codigoMunicipioIbge: so(t.endereco.codigoMunicipioIbge), logradouro: t.endereco.logradouro, numero: t.endereco.numero || 'S/N', complemento: t.endereco.complemento, bairro: t.endereco.bairro } : null
      const r = await chamarEmissor({
        tipo: 'emissor-nfse-emitir', cliente_id: clienteId || undefined,
        dados: { valor: Number(String(nova.valor).replace(',', '.')), competencia: nova.competencia, servico: { descricao: nova.descricao, cTribNac: so(nova.cTribNac) }, tomador: docT ? { documento: docT, nome: t.nome, email: t.email, fone: t.fone, endereco } : null },
      })
      setMsg({ ok: `NFS-e nº ${r.numero} emitida${r.ambiente === 'homologacao' ? ' (homologação, sem valor fiscal)' : ''}. Chave ${r.chave}.` })
      setNova({ ...NOVA, descricao: info?.config?.nfse_descricao_padrao || '', cTribNac: info?.config?.nfse_c_trib_nac || '' })
      setConferir(false); setComEndereco(false)
      await carregar(); aoAtualizar?.()
    } catch (e) { setMsg({ erro: e.message }); setConferir(false); await carregar() } finally { setEmitindo(false) }
  }

  async function baixarDanfse(nota) {
    try {
      const r = await chamarEmissor({ tipo: 'emissor-nfse-danfse', cliente_id: clienteId || undefined, nota_id: nota.id })
      const bin = Uint8Array.from(atob(r.pdfBase64), (c) => c.charCodeAt(0))
      const url = URL.createObjectURL(new Blob([bin], { type: 'application/pdf' }))
      const a = document.createElement('a'); a.href = url; a.download = r.nomeArquivo || `NFSe-${nota.numero}.pdf`; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
    } catch (e) { setMsg({ erro: e.message }) }
  }

  async function cancelar() {
    setCancelando((c) => ({ ...c, rodando: true, erro: null }))
    try {
      await chamarEmissor({ tipo: 'emissor-nfse-cancelar', cliente_id: clienteId || undefined, nota_id: cancelando.nota.id, codigo_motivo: cancelando.codigo, motivo: cancelando.motivo })
      setMsg({ ok: `NFS-e nº ${cancelando.nota.numero} cancelada.` }); setCancelando(null); await carregar(); aoAtualizar?.()
    } catch (e) { setCancelando((c) => ({ ...c, rodando: false, erro: e.message })) }
  }

  async function salvarServico() {
    try {
      await chamarEmissor({ tipo: 'emissor-servico-salvar', cliente_id: clienteId || undefined, servico: servicoNovo })
      setServicoNovo(null); await carregar()
    } catch (e) { setServicoNovo((s) => ({ ...s, erro: e.message })) }
  }
  async function excluirServico(id) {
    try { await chamarEmissor({ tipo: 'emissor-servico-excluir', cliente_id: clienteId || undefined, id }); await carregar() } catch (e) { setMsg({ erro: e.message }) }
  }

  const notas = useMemo(() => {
    const q = busca.trim().toLowerCase()
    return (info?.notas || []).filter((n) => !q || `${n.numero} ${n.tomador_nome} ${n.tomador_documento} ${n.descricao}`.toLowerCase().includes(q))
  }, [info, busca])
  const totalEmitidas = useMemo(() => notas.filter((n) => n.status === 'emitida').reduce((s, n) => s + Number(n.valor), 0), [notas])

  if (carregando && !info) return <div className="card p-6 text-sm text-gray-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Carregando…</div>
  if (!info) return <div className="card p-4 text-sm text-red-700 bg-red-50 border-red-200">{msg?.erro || 'Não foi possível abrir o emissor.'}</div>

  const cfg = info.config
  const pronto = cfg && cfg.nfse_c_trib_nac && (cfg.tipo_empresa !== 'simples' || Number(cfg.nfse_p_tot_trib_sn) > 0)
  const campo = (rotulo, valor, onChange, props = {}) => (
    <label className="text-sm min-w-0"><span className="block text-gray-600 mb-1">{rotulo}</span>
      <input value={valor ?? ''} onChange={(e) => onChange(e.target.value)} className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm" {...props} /></label>
  )

  return (
    <div className="space-y-4">
      {msg && (
        <div className={`card p-3 text-sm flex items-start gap-2 ${msg.erro ? 'border-red-200 bg-red-50 text-red-700' : 'border-green-200 bg-green-50 text-green-700'}`}>
          {msg.erro ? <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> : <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />}<span className="min-w-0 break-words">{msg.erro || msg.ok}</span>
        </div>
      )}

      <div className="card p-4 text-sm flex flex-wrap gap-x-6 gap-y-1 text-gray-600">
        <span><b className="text-gray-800">{info.cliente?.nome}</b> · {fmtDoc(info.cliente?.cnpj)}</span>
        <span>{info.tipos?.[cfg?.tipo_empresa]?.rotulo || 'Tipo de empresa não definido'}</span>
        <span>Ambiente: <b className={cfg?.nfse_ambiente === 'homologacao' ? 'text-amber-700' : 'text-gray-800'}>{cfg?.nfse_ambiente === 'homologacao' ? 'homologação (teste)' : 'produção'}</b></span>
        <span>Certificado: {info.certificado?.validade_fim ? `válido até ${new Date(info.certificado.validade_fim + 'T12:00').toLocaleDateString('pt-BR')}` : <b className="text-amber-700">via procuração (certificado da CARSANT)</b>}</span>
      </div>

      {!pronto ? (
        <div className="card p-4 text-sm text-amber-800 bg-amber-50 border-amber-200">
          {modoPortal ? 'O emissor da sua empresa ainda está sendo configurado pela CARSANT.' : 'Complete a configuração da NFS-e deste cliente (aba Configuração): tipo de empresa, código de tributação nacional e, no Simples, o percentual aproximado de tributos.'}
        </div>
      ) : (
        <div className="card p-4 space-y-3">
          <div className="font-medium text-gray-800 flex items-center gap-2"><FileText className="w-4 h-4" /> Nova NFS-e</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="text-sm min-w-0 lg:col-span-2"><span className="block text-gray-600 mb-1">Serviço</span>
              <div className="flex gap-2">
                <select value={nova.servicoId} onChange={(e) => escolherServico(e.target.value)} className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm">
                  <option value="">Serviço padrão</option>
                  {info.servicos.map((s) => <option key={s.id} value={s.id}>{s.descricao.slice(0, 80)}</option>)}
                </select>
                <button onClick={() => setServicoNovo({ descricao: nova.descricao, c_trib_nac: nova.cTribNac, c_nbs: '', valor_padrao: nova.valor })} title="Salvar como serviço" className="border border-gray-200 rounded-lg px-2 hover:bg-gray-50"><Plus className="w-4 h-4" /></button>
              </div></label>
            {campo('Valor (R$)', nova.valor, (v) => setNova({ ...nova, valor: v.replace(/[^\d,.]/g, '') }), { inputMode: 'decimal', placeholder: '0,00' })}
            {campo('Competência', nova.competencia, (v) => setNova({ ...nova, competencia: v }), { type: 'date' })}
            <label className="text-sm min-w-0 sm:col-span-2 lg:col-span-3"><span className="block text-gray-600 mb-1">Descrição do serviço (sai na nota)</span>
              <textarea value={nova.descricao} onChange={(e) => setNova({ ...nova, descricao: e.target.value })} rows={2} className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm" /></label>
            {campo('Código tributação nacional', nova.cTribNac, (v) => setNova({ ...nova, cTribNac: so(v).slice(0, 6) }), { placeholder: 'ex.: 171901' })}
          </div>
          <div className="text-sm font-medium text-gray-700 pt-1">Tomador (cliente do serviço) — deixe o documento em branco para não identificar</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="text-sm min-w-0"><span className="block text-gray-600 mb-1">CPF ou CNPJ</span>
              <input value={t.documento} onChange={(e) => aoDocumento(e.target.value)} list="lista-tomadores" className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm" />
              <datalist id="lista-tomadores">{info.tomadores.map((x) => <option key={x.id} value={x.documento}>{x.nome}</option>)}</datalist></label>
            {campo('Nome / razão social', t.nome, (v) => setT('nome', v))}
            {campo('E-mail', t.email, (v) => setT('email', v))}
            {campo('Telefone', t.fone, (v) => setT('fone', so(v)))}
            {(precisaEndereco || comEndereco || t.endereco.logradouro.trim()) && (
              <>
                {campo('CEP', t.endereco.cep, (v) => setEnd('cep', so(v).slice(0, 8)), { onBlur: buscarCep })}
                {campo('Logradouro', t.endereco.logradouro, (v) => setEnd('logradouro', v))}
                {campo('Número', t.endereco.numero, (v) => setEnd('numero', v))}
                {campo('Bairro', t.endereco.bairro, (v) => setEnd('bairro', v))}
                {campo('Complemento', t.endereco.complemento, (v) => setEnd('complemento', v))}
                {campo('Município (IBGE)', t.endereco.codigoMunicipioIbge, (v) => setEnd('codigoMunicipioIbge', so(v).slice(0, 7)), { placeholder: t.endereco.municipio || 'preenchido pelo CEP' })}
              </>
            )}
            {!precisaEndereco && !comEndereco && !t.endereco.logradouro.trim() && docT.length === 11 && (
              <button onClick={() => setComEndereco(true)} className="text-sm text-brand-700 hover:underline text-left self-end pb-2">+ informar endereço do tomador</button>
            )}
          </div>
          {erroForm && nova.valor && <div className="text-xs text-amber-700">{erroForm}</div>}
          <div>
            <button onClick={() => setConferir(true)} disabled={!!erroForm || emitindo} className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50">
              <Send className="w-4 h-4" /> Conferir e emitir
            </button>
          </div>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 p-3 border-b border-gray-100">
          <div className="font-medium text-gray-800">Notas emitidas</div>
          <div className="flex items-center gap-3">
            <span className="text-sm text-gray-600">{notas.filter((n) => n.status === 'emitida').length} válida(s) · {moeda(totalEmitidas)}</span>
            <div className="relative"><Search className="w-4 h-4 text-gray-400 absolute left-2 top-2" /><input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Número, tomador…" className="pl-7 border border-gray-200 rounded-lg px-2 py-1.5 text-sm" /></div>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-500 text-left"><tr><th className="p-2">Nº</th><th className="p-2">Emissão</th><th className="p-2">Tomador</th><th className="p-2">Serviço</th><th className="p-2 text-right">Valor</th><th className="p-2">Situação</th><th className="p-2"></th></tr></thead>
            <tbody>
              {notas.map((n) => {
                const [rot, cor] = STATUS[n.status] || [n.status, '']
                return (
                  <tr key={n.id} className="border-t border-gray-100 align-top">
                    <td className="p-2 whitespace-nowrap">{n.numero || `DPS ${n.n_dps}`}{n.ambiente === 'homologacao' && <div className="text-xs text-amber-700">teste</div>}</td>
                    <td className="p-2 whitespace-nowrap">{new Date(n.emitido_em || n.criado_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}{n.origem === 'portal' && <div className="text-xs text-gray-500">pelo Portal</div>}</td>
                    <td className="p-2 min-w-[10rem]">{n.tomador_nome || 'Não identificado'}{n.tomador_documento && <div className="text-xs text-gray-500">{fmtDoc(n.tomador_documento)}</div>}</td>
                    <td className="p-2 max-w-xs truncate" title={n.descricao}>{n.descricao}</td>
                    <td className="p-2 text-right whitespace-nowrap">{moeda(n.valor)}</td>
                    <td className="p-2"><span className={`text-xs px-2 py-0.5 rounded-full ${cor}`}>{rot}</span>{n.status !== 'emitida' && n.motivo && <div className="text-xs text-red-700 mt-1 max-w-xs break-words">{n.motivo}</div>}</td>
                    <td className="p-2 whitespace-nowrap text-xs">
                      {n.chave && <button onClick={() => baixarDanfse(n)} className="inline-flex items-center gap-1 text-brand-700 hover:underline mr-3"><Download className="w-3.5 h-3.5" /> DANFSe</button>}
                      {n.status === 'emitida' && <button onClick={() => setCancelando({ nota: n, codigo: '1', motivo: '' })} className="inline-flex items-center gap-1 text-red-600 hover:underline"><XCircle className="w-3.5 h-3.5" /> Cancelar</button>}
                    </td>
                  </tr>
                )
              })}
              {!notas.length && <tr><td colSpan={7} className="p-6 text-center text-gray-500">Nenhuma NFS-e emitida por aqui ainda.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {info.servicos.length > 0 && (
        <div className="card p-4 space-y-2">
          <div className="font-medium text-gray-800">Serviços cadastrados</div>
          {info.servicos.map((s) => (
            <div key={s.id} className="flex items-start justify-between gap-3 text-sm border-t border-gray-100 pt-2">
              <div className="min-w-0"><div className="text-gray-800 break-words">{s.descricao}</div><div className="text-xs text-gray-500">cTribNac {s.c_trib_nac}{s.c_nbs ? ` · NBS ${s.c_nbs}` : ''}{s.valor_padrao ? ` · ${moeda(s.valor_padrao)}` : ''}</div></div>
              <button onClick={() => excluirServico(s.id)} className="text-gray-400 hover:text-red-600" title="Remover"><Trash2 className="w-4 h-4" /></button>
            </div>
          ))}
        </div>
      )}

      {conferir && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => !emitindo && setConferir(false)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="font-semibold text-gray-800">Conferir antes de emitir</div>
            <div className="text-sm text-gray-700 space-y-1">
              <div><b>Prestador:</b> {info.cliente?.nome}</div>
              <div><b>Tomador:</b> {docT ? `${t.nome} (${fmtDoc(docT)})` : 'não identificado'}</div>
              <div><b>Serviço:</b> {nova.descricao}</div>
              <div><b>Código:</b> {nova.cTribNac} · <b>Competência:</b> {new Date(nova.competencia + 'T12:00').toLocaleDateString('pt-BR')}</div>
              <div className="text-lg"><b>Valor:</b> {moeda(String(nova.valor).replace(',', '.'))}</div>
              {cfg?.nfse_ambiente !== 'homologacao' && <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded p-2">Nota com valor fiscal. Depois de emitida, só pode ser cancelada dentro do prazo do município.</div>}
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setConferir(false)} disabled={emitindo} className="border border-gray-200 hover:bg-gray-50 text-sm px-3 py-2 rounded-lg">Voltar</button>
              <button onClick={emitir} disabled={emitindo} className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50">
                {emitindo ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Emitir NFS-e
              </button>
            </div>
          </div>
        </div>
      )}

      {cancelando && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => !cancelando.rodando && setCancelando(null)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="font-semibold text-gray-800">Cancelar NFS-e nº {cancelando.nota.numero}</div>
            <p className="text-sm text-gray-600">O cancelamento é enviado ao Emissor Nacional e não pode ser desfeito. Valor: {moeda(cancelando.nota.valor)}.</p>
            <select value={cancelando.codigo} onChange={(e) => setCancelando((c) => ({ ...c, codigo: e.target.value }))} className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm">
              <option value="1">1 - Erro na emissão</option><option value="2">2 - Serviço não prestado</option><option value="9">9 - Outros</option>
            </select>
            <textarea value={cancelando.motivo} onChange={(e) => setCancelando((c) => ({ ...c, motivo: e.target.value }))} rows={3} placeholder="Justificativa (mínimo 15 caracteres)" className="w-full border border-gray-200 rounded-lg p-2 text-sm" />
            {cancelando.erro && <div className="text-sm text-red-600">{cancelando.erro}</div>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setCancelando(null)} disabled={cancelando.rodando} className="border border-gray-200 hover:bg-gray-50 text-sm px-3 py-2 rounded-lg">Voltar</button>
              <button onClick={cancelar} disabled={cancelando.rodando || cancelando.motivo.trim().length < 15} className="inline-flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50">
                {cancelando.rodando ? <Loader2 className="w-4 h-4 animate-spin" /> : <XCircle className="w-4 h-4" />} Cancelar nota
              </button>
            </div>
          </div>
        </div>
      )}

      {servicoNovo && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setServicoNovo(null)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="font-semibold text-gray-800">Salvar serviço para usar de novo</div>
            <textarea value={servicoNovo.descricao} onChange={(e) => setServicoNovo((s) => ({ ...s, descricao: e.target.value }))} rows={2} placeholder="Descrição" className="w-full border border-gray-200 rounded-lg p-2 text-sm" />
            <div className="grid grid-cols-3 gap-2">
              <input value={servicoNovo.c_trib_nac} onChange={(e) => setServicoNovo((s) => ({ ...s, c_trib_nac: so(e.target.value).slice(0, 6) }))} placeholder="cTribNac" className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm" />
              <input value={servicoNovo.c_nbs} onChange={(e) => setServicoNovo((s) => ({ ...s, c_nbs: so(e.target.value) }))} placeholder="NBS (opcional)" className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm" />
              <input value={servicoNovo.valor_padrao} onChange={(e) => setServicoNovo((s) => ({ ...s, valor_padrao: e.target.value.replace(/[^\d.,]/g, '').replace(',', '.') }))} placeholder="Valor padrão" className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm" />
            </div>
            {servicoNovo.erro && <div className="text-sm text-red-600">{servicoNovo.erro}</div>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setServicoNovo(null)} className="border border-gray-200 hover:bg-gray-50 text-sm px-3 py-2 rounded-lg">Voltar</button>
              <button onClick={salvarServico} className="bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 rounded-lg">Salvar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
