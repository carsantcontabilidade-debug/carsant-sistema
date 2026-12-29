import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { chamarEmissor } from './EmissorNfse'
import { Plus, Trash2, Loader2, Send, Search, CheckCircle2, AlertTriangle, Building2, Copy, RotateCcw, XCircle, FileText } from 'lucide-react'

// NF-e avulsa (modelo 55) — venda entre empresas, com vários itens, destinatário contribuinte (IE),
// frete e pedido de compra. Usa o mesmo motor da Emissão em Lote (certificado do Cofre, numeração própria).
const so = (v) => String(v ?? '').replace(/\D/g, '')
const num = (v) => { const s = String(v ?? '').trim(); return s.includes(',') ? Number(s.replace(/\./g, '').replace(',', '.')) : Number(s) }
const moeda = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const TEXTO_SN = 'DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL. NAO GERA DIREITO A CREDITO FISCAL DE ICMS, ISS E IPI.'
const ITEM = { codigo: '', descricao: '', ncm: '', cest: '', cfop: '5102', unidade: 'UN', qtd: '1', v_unit: '', csosn: '' }
const DEST = { doc: '', nome: '', ie: '', ind_ie_dest: '1', email: '', fone: '', end: { xLgr: '', nro: '', xCpl: '', xBairro: '', cMun: '', xMun: '', UF: 'BA', CEP: '' } }
const STATUS = { emitida: ['Autorizada', 'bg-green-100 text-green-700'], rejeitada: ['Rejeitada', 'bg-red-100 text-red-700'], emitindo: ['Enviando', 'bg-amber-100 text-amber-700'], pendente: ['Pendente', 'bg-gray-100 text-gray-600'], cancelada: ['Cancelada', 'bg-gray-200 text-gray-600'], ignorada: ['Descartada', 'bg-gray-100 text-gray-500'] }

async function buscarCnpj(cnpj) {
  const r = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${so(cnpj)}`)
  if (!r.ok) throw new Error('CNPJ não encontrado na consulta pública.')
  return r.json()
}

export default function EmissorNfe({ clienteId }) {
  const [carregando, setCarregando] = useState(true)
  const [cfg, setCfg] = useState(null)
  const [emit, setEmit] = useState(null)
  const [editarEmit, setEditarEmit] = useState(false)
  const [nota, setNota] = useState(null)
  const [editId, setEditId] = useState(null)
  const [conferindo, setConferindo] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [msg, setMsg] = useState(null)
  const [lista, setLista] = useState([])
  const [cancelando, setCancelando] = useState(null)

  const notaPadrao = (c) => ({
    ambiente: 'homologacao', serie: c?.serie_nfe || 2, nat_op: 'VENDA DE MERCADORIA', ind_pres: '9', mod_frete: '9', ind_pag: '1', t_pag: '15',
    x_ped: '', inf_cpl: ['1', '4'].includes(String(c?.crt || '1')) ? TEXTO_SN : '', dest: JSON.parse(JSON.stringify(DEST)), itens: [{ ...ITEM, csosn: c?.csosn || '102' }],
  })

  useEffect(() => { carregar() }, [clienteId]) // eslint-disable-line react-hooks/exhaustive-deps

  async function carregar() {
    setCarregando(true); setMsg(null)
    try {
      const r = await chamarEmissor({ tipo: 'emissao-config-ler', cliente_id: clienteId })
      const c = r.config || {}
      const e = c.emitente?.cnpj ? c.emitente : { ...(r.sugestao?.emitente || {}), cnpj: r.sugestao?.emitente?.cnpj || so(r.cliente?.cnpj), xNome: r.sugestao?.emitente?.xNome || r.cliente?.nome || '' }
      const crt = c.crt || r.sugestao?.crt || (String(r.cliente?.regime || '').toLowerCase().match(/presum|real/) ? '3' : '1')
      setCfg({ ...c, crt, csosn: c.csosn || r.sugestao?.csosn || '102' })
      setEmit({ uf: 'BA', ...e })
      setEditarEmit(!(c.emitente?.cnpj && c.emitente?.ie && c.emitente?.xLgr))
      setNota(notaPadrao({ ...c, crt, csosn: c.csosn || r.sugestao?.csosn }))
      await carregarLista()
    } catch (e) { setMsg({ erro: e.message }) } finally { setCarregando(false) }
  }

  async function carregarLista() {
    const { data } = await supabase.from('vendas_importadas').select('id, venda_id, data_venda, valor, comprador_nome, comprador_cpf, status, serie, numero, ambiente, chave_acesso, protocolo, motivo, dados')
      .eq('cliente_id', clienteId).eq('origem', 'avulsa').order('venda_id', { ascending: false }).limit(100)
    setLista(data || [])
  }

  async function preencherEmitente() {
    try {
      const d = await buscarCnpj(emit.cnpj)
      setEmit((x) => ({ ...x, xNome: d.razao_social || x.xNome, xFant: d.nome_fantasia || '', xLgr: [d.descricao_tipo_de_logradouro, d.logradouro].filter(Boolean).join(' ') || x.xLgr, nro: d.numero || 'SN', xCpl: d.complemento || '', xBairro: d.bairro || '', cMun: String(d.codigo_municipio_ibge || ''), xMun: d.municipio || '', uf: d.uf || 'BA', cep: so(d.cep), fone: so(d.ddd_telefone_1) }))
    } catch (e) { setMsg({ erro: e.message }) }
  }

  async function salvarEmitente() {
    setMsg(null)
    if (so(emit.cnpj).length !== 14 || !so(emit.ie) || !emit.xLgr || so(emit.cMun).length !== 7 || so(emit.cep).length !== 8) { setMsg({ erro: 'Emitente: informe CNPJ, IE, endereço, CEP e código IBGE do município (7 dígitos).' }); return }
    try {
      await chamarEmissor({ tipo: 'emissao-config-salvar', cliente_id: clienteId, config: { emitente: { ...emit, cnpj: so(emit.cnpj), ie: so(emit.ie), cep: so(emit.cep), cMun: so(emit.cMun) }, crt: String(cfg.crt), csosn: cfg.csosn, serie_nfe: Number(nota.serie) || 2 } })
      setEditarEmit(false); setMsg({ ok: 'Dados do emitente salvos.' })
    } catch (e) { setMsg({ erro: e.message }) }
  }

  const setD = (k, v) => setNota((n) => ({ ...n, dest: { ...n.dest, [k]: v } }))
  const setE = (k, v) => setNota((n) => ({ ...n, dest: { ...n.dest, end: { ...n.dest.end, [k]: v } } }))
  const setI = (i, k, v) => setNota((n) => ({ ...n, itens: n.itens.map((it, j) => (j === i ? { ...it, [k]: v } : it)) }))

  async function preencherDestinatario() {
    try {
      const d = await buscarCnpj(nota.dest.doc)
      setNota((n) => ({ ...n, dest: { ...n.dest, nome: d.razao_social || n.dest.nome, fone: so(d.ddd_telefone_1) || n.dest.fone, end: { xLgr: [d.descricao_tipo_de_logradouro, d.logradouro].filter(Boolean).join(' '), nro: d.numero || 'SN', xCpl: d.complemento || '', xBairro: d.bairro || '', cMun: String(d.codigo_municipio_ibge || ''), xMun: d.municipio || '', UF: d.uf || 'BA', CEP: so(d.cep) } } }))
    } catch (e) { setMsg({ erro: e.message }) }
  }

  async function buscarCepDest() {
    const cep = so(nota.dest.end.CEP)
    if (cep.length !== 8) return
    try {
      const r = await (await fetch(`https://viacep.com.br/ws/${cep}/json/`)).json()
      if (!r.erro) setNota((n) => ({ ...n, dest: { ...n.dest, end: { ...n.dest.end, xLgr: n.dest.end.xLgr || r.logradouro || '', xBairro: n.dest.end.xBairro || r.bairro || '', cMun: r.ibge || n.dest.end.cMun, xMun: r.localidade || n.dest.end.xMun, UF: r.uf || n.dest.end.UF } } }))
    } catch { /* digitação manual continua possível */ }
  }

  const total = useMemo(() => (nota?.itens || []).reduce((s, it) => s + Math.round(num(it.qtd) * num(it.v_unit) * 100) / 100, 0), [nota])

  const erro = useMemo(() => {
    if (!nota) return null
    if (editarEmit) return 'Salve os dados do emitente antes de emitir.'
    const d = nota.dest
    if (![11, 14].includes(so(d.doc).length)) return 'Informe o CPF/CNPJ do destinatário.'
    if (!d.nome.trim()) return 'Informe o nome do destinatário.'
    if (d.ind_ie_dest === '1' && !so(d.ie)) return 'Destinatário contribuinte: informe a inscrição estadual.'
    const e = d.end
    if (!e.xLgr.trim() || !e.xBairro.trim() || so(e.CEP).length !== 8 || so(e.cMun).length !== 7 || e.UF.length !== 2) return 'Endereço do destinatário incompleto (logradouro, bairro, CEP, município IBGE e UF).'
    for (const [i, it] of nota.itens.entries()) {
      if (!it.descricao.trim()) return `Item ${i + 1}: descrição.`
      if (so(it.ncm).length !== 8) return `Item ${i + 1}: NCM com 8 dígitos.`
      if (so(it.cfop).length !== 4) return `Item ${i + 1}: CFOP.`
      if ((String(it.csosn) === '500' || ['5405', '6404'].includes(so(it.cfop))) && so(it.cest).length !== 7) return `Item ${i + 1}: mercadoria com substituição tributária exige o CEST (7 dígitos).`
      if (!(num(it.qtd) > 0)) return `Item ${i + 1}: quantidade.`
      if (!(num(it.v_unit) > 0)) return `Item ${i + 1}: valor unitário.`
    }
    if (String(nota.x_ped).length > 15) return 'Pedido de compra: no máximo 15 caracteres.'
    return null
  }, [nota, editarEmit])

  async function emitir() {
    setEnviando(true); setMsg(null)
    try {
      const dados = { ...nota, serie: Number(nota.serie) || 2, itens: nota.itens.map((it) => ({ ...it, qtd: num(it.qtd), v_unit: num(it.v_unit), ncm: so(it.ncm), cest: so(it.cest || ''), cfop: so(it.cfop) })), dest: { ...nota.dest, doc: so(nota.dest.doc), ie: so(nota.dest.ie), end: { ...nota.dest.end, CEP: so(nota.dest.end.CEP), cMun: so(nota.dest.end.cMun) } } }
      const r = await chamarEmissor({ tipo: 'emissao-avulsa-emitir', cliente_id: clienteId, id: editId, dados })
      const v = r.nota || {}
      if (v.status === 'emitida') {
        setMsg({ ok: `NF-e ${v.numero}/${v.serie} autorizada${v.ambiente !== 'producao' ? ' em HOMOLOGAÇÃO (sem valor fiscal)' : ''}. Protocolo ${v.protocolo}. Chave ${v.chave_acesso}.` })
        setEditId(null); setConferindo(false); setNota(notaPadrao(cfg))
      } else {
        setMsg({ erro: `NF-e ${v.numero || ''}/${v.serie || ''} não autorizada: ${v.motivo || r.resultado?.motivo || 'sem resposta da SEFAZ'}. Corrija e reenvie — o número é mantido.` })
        setEditId(v.id); setConferindo(false)
      }
      await carregarLista()
    } catch (e) { setMsg({ erro: e.message }) } finally { setEnviando(false) }
  }

  function usarComoModelo(v, manterId = false) {
    const d = v.dados || {}
    setNota({ ...notaPadrao(cfg), ...d, dest: { ...DEST, ...d.dest, end: { ...DEST.end, ...(d.dest?.end || {}) } }, itens: (d.itens || []).map((it) => ({ ...ITEM, ...it, qtd: String(it.qtd).replace('.', ','), v_unit: String(it.v_unit).replace('.', ','), csosn: it.csosn || '' })), x_ped: d.x_ped || '', inf_cpl: d.inf_cpl || '' })
    setEditId(manterId ? v.id : null); setConferindo(false); setMsg(null)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  async function confirmarCancelamento() {
    setMsg(null)
    try {
      const r = await chamarEmissor({ tipo: 'emissao-cancelar', cliente_id: clienteId, venda_id: cancelando.id, justificativa: cancelando.just })
      setMsg({ ok: `NF-e ${cancelando.numero}/${cancelando.serie} cancelada. Protocolo ${r.protocolo}.` }); setCancelando(null); await carregarLista()
    } catch (e) { setMsg({ erro: e.message }) }
  }

  if (carregando || !nota) return <div className="card p-6 text-sm text-gray-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Carregando…</div>

  const inp = 'w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm'
  const campoE = (rot, k, props = {}) => <label className="text-sm min-w-0"><span className="block text-gray-600 mb-1">{rot}</span><input value={emit?.[k] ?? ''} onChange={(e) => setEmit({ ...emit, [k]: e.target.value })} className={inp} {...props} /></label>
  const sel = (rot, valor, onChange, opcoes) => (
    <label className="text-sm min-w-0"><span className="block text-gray-600 mb-1">{rot}</span>
      <select value={valor} onChange={(e) => onChange(e.target.value)} className={inp}>{opcoes.map(([v, r]) => <option key={v} value={v}>{r}</option>)}</select></label>
  )

  return (
    <div className="space-y-4">
      {msg && (
        <div className={`card p-3 text-sm flex items-start gap-2 ${msg.erro ? 'border-red-200 bg-red-50 text-red-700' : 'border-green-200 bg-green-50 text-green-700'}`}>
          {msg.erro ? <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> : <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />}<span className="min-w-0 break-all">{msg.erro || msg.ok}</span>
        </div>
      )}

      {/* Emitente */}
      <div className="card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-medium text-gray-800 flex items-center gap-2"><Building2 className="w-4 h-4" /> Emitente</div>
          {!editarEmit && <button onClick={() => setEditarEmit(true)} className="text-xs text-brand-700 hover:underline">Alterar dados do emitente</button>}
        </div>
        {!editarEmit ? (
          <div className="text-sm text-gray-700">
            <b>{emit.xNome}</b> · CNPJ {emit.cnpj} · IE {emit.ie} · {cfg.crt === '3' ? 'Regime normal' : 'Simples Nacional'}<br />
            <span className="text-gray-500">{emit.xLgr}, {emit.nro} – {emit.xBairro} – {emit.xMun}/{emit.uf} – CEP {emit.cep}</span>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="text-sm min-w-0"><span className="block text-gray-600 mb-1">CNPJ</span>
                <div className="flex gap-1"><input value={emit.cnpj || ''} onChange={(e) => setEmit({ ...emit, cnpj: e.target.value })} className={inp} />
                  <button onClick={preencherEmitente} title="Buscar endereço pelo CNPJ" className="px-2 border border-gray-200 rounded-lg hover:bg-gray-50"><Search className="w-4 h-4" /></button></div></label>
              {campoE('Razão social', 'xNome')}
              {campoE('Inscrição estadual', 'ie', { inputMode: 'numeric' })}
              {sel('Regime (CRT)', cfg.crt, (v) => setCfg({ ...cfg, crt: v }), [['1', '1 - Simples Nacional'], ['4', '4 - MEI'], ['3', '3 - Regime normal']])}
              {campoE('Logradouro', 'xLgr')}
              {campoE('Número', 'nro')}
              {campoE('Bairro', 'xBairro')}
              {campoE('CEP', 'cep', { inputMode: 'numeric' })}
              {campoE('Município', 'xMun')}
              {campoE('Código IBGE do município', 'cMun', { inputMode: 'numeric' })}
              {campoE('UF', 'uf')}
              {campoE('Telefone', 'fone')}
            </div>
            <button onClick={salvarEmitente} className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm px-3 py-1.5 rounded-lg"><CheckCircle2 className="w-4 h-4" /> Salvar emitente</button>
          </>
        )}
      </div>

      {/* Nota */}
      <div className="card p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-medium text-gray-800">{editId ? 'Corrigir e reenviar NF-e (mesmo número)' : 'Nova NF-e'}</div>
          {editId && <button onClick={() => { setEditId(null); setNota(notaPadrao(cfg)) }} className="text-xs text-gray-500 hover:underline">Descartar correção e começar nova</button>}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {sel('Ambiente', nota.ambiente, (v) => setNota({ ...nota, ambiente: v }), [['homologacao', 'Homologação (teste, sem valor fiscal)'], ['producao', 'Produção (valor fiscal)']])}
          <label className="text-sm"><span className="block text-gray-600 mb-1">Série</span><input value={nota.serie} onChange={(e) => setNota({ ...nota, serie: so(e.target.value) })} className={inp} inputMode="numeric" disabled={!!editId} /></label>
          <label className="text-sm min-w-0 sm:col-span-2"><span className="block text-gray-600 mb-1">Natureza da operação</span><input value={nota.nat_op} onChange={(e) => setNota({ ...nota, nat_op: e.target.value })} className={inp} /></label>
        </div>
        {nota.ambiente === 'producao' && <div className="text-xs text-amber-700">Use uma série que o cliente NÃO usa em outro emissor (ex.: o Emissor Sebrae usa a série 1). O número é controlado pelo sistema, por série.</div>}

        <div className="font-medium text-gray-700 text-sm pt-2">Destinatário</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <label className="text-sm min-w-0"><span className="block text-gray-600 mb-1">CNPJ / CPF</span>
            <div className="flex gap-1"><input value={nota.dest.doc} onChange={(e) => setD('doc', e.target.value)} className={inp} />
              <button onClick={preencherDestinatario} disabled={so(nota.dest.doc).length !== 14} title="Buscar dados pelo CNPJ" className="px-2 border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-40"><Search className="w-4 h-4" /></button></div></label>
          <label className="text-sm min-w-0 sm:col-span-2"><span className="block text-gray-600 mb-1">Nome / razão social</span><input value={nota.dest.nome} onChange={(e) => setD('nome', e.target.value)} className={inp} /></label>
          {sel('Contribuinte do ICMS?', nota.dest.ind_ie_dest, (v) => setD('ind_ie_dest', v), [['1', '1 - Contribuinte (com IE)'], ['2', '2 - Isento de IE'], ['9', '9 - Não contribuinte']])}
          {nota.dest.ind_ie_dest === '1' && <label className="text-sm"><span className="block text-gray-600 mb-1">Inscrição estadual</span><input value={nota.dest.ie} onChange={(e) => setD('ie', e.target.value)} className={inp} inputMode="numeric" /></label>}
          <label className="text-sm"><span className="block text-gray-600 mb-1">CEP</span><input value={nota.dest.end.CEP} onChange={(e) => setE('CEP', e.target.value)} onBlur={buscarCepDest} className={inp} inputMode="numeric" /></label>
          <label className="text-sm min-w-0 sm:col-span-2"><span className="block text-gray-600 mb-1">Logradouro</span><input value={nota.dest.end.xLgr} onChange={(e) => setE('xLgr', e.target.value)} className={inp} /></label>
          <label className="text-sm"><span className="block text-gray-600 mb-1">Número</span><input value={nota.dest.end.nro} onChange={(e) => setE('nro', e.target.value)} className={inp} /></label>
          <label className="text-sm"><span className="block text-gray-600 mb-1">Complemento</span><input value={nota.dest.end.xCpl} onChange={(e) => setE('xCpl', e.target.value)} className={inp} /></label>
          <label className="text-sm"><span className="block text-gray-600 mb-1">Bairro</span><input value={nota.dest.end.xBairro} onChange={(e) => setE('xBairro', e.target.value)} className={inp} /></label>
          <label className="text-sm"><span className="block text-gray-600 mb-1">Município</span><input value={nota.dest.end.xMun} onChange={(e) => setE('xMun', e.target.value)} className={inp} /></label>
          <label className="text-sm"><span className="block text-gray-600 mb-1">Código IBGE / UF</span>
            <div className="flex gap-1"><input value={nota.dest.end.cMun} onChange={(e) => setE('cMun', e.target.value)} className={inp} inputMode="numeric" /><input value={nota.dest.end.UF} onChange={(e) => setE('UF', e.target.value.toUpperCase().slice(0, 2))} className={`${inp} w-14`} /></div></label>
          <label className="text-sm"><span className="block text-gray-600 mb-1">Telefone</span><input value={nota.dest.fone} onChange={(e) => setD('fone', e.target.value)} className={inp} /></label>
          <label className="text-sm min-w-0"><span className="block text-gray-600 mb-1">E-mail (opcional)</span><input value={nota.dest.email} onChange={(e) => setD('email', e.target.value)} className={inp} /></label>
        </div>

        <div className="font-medium text-gray-700 text-sm pt-2">Produtos</div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[1000px]">
            <thead><tr className="text-left text-xs text-gray-500"><th className="p-1">Código</th><th className="p-1">Descrição</th><th className="p-1">NCM</th><th className="p-1">CEST</th><th className="p-1">CFOP</th><th className="p-1">CSOSN/CST</th><th className="p-1">Un.</th><th className="p-1">Qtd.</th><th className="p-1">Vlr. unit.</th><th className="p-1 text-right">Total</th><th /></tr></thead>
            <tbody>
              {nota.itens.map((it, i) => (
                <tr key={i} className="align-top">
                  <td className="p-1 w-28"><input value={it.codigo} onChange={(e) => setI(i, 'codigo', e.target.value)} className={inp} /></td>
                  <td className="p-1"><input value={it.descricao} onChange={(e) => setI(i, 'descricao', e.target.value)} className={inp} /></td>
                  <td className="p-1 w-28"><input value={it.ncm} onChange={(e) => setI(i, 'ncm', e.target.value)} className={inp} inputMode="numeric" /></td>
                  <td className="p-1 w-24"><input value={it.cest || ''} onChange={(e) => setI(i, 'cest', e.target.value)} placeholder="se ST" className={inp} inputMode="numeric" /></td>
                  <td className="p-1 w-20"><input value={it.cfop} onChange={(e) => setI(i, 'cfop', e.target.value)} className={inp} inputMode="numeric" /></td>
                  <td className="p-1 w-20"><input value={it.csosn} onChange={(e) => setI(i, 'csosn', e.target.value)} placeholder={cfg.csosn} className={inp} inputMode="numeric" disabled={cfg.crt === '3'} /></td>
                  <td className="p-1 w-16"><input value={it.unidade} onChange={(e) => setI(i, 'unidade', e.target.value)} className={inp} /></td>
                  <td className="p-1 w-24"><input value={it.qtd} onChange={(e) => setI(i, 'qtd', e.target.value)} className={inp} inputMode="decimal" /></td>
                  <td className="p-1 w-28"><input value={it.v_unit} onChange={(e) => setI(i, 'v_unit', e.target.value)} className={inp} inputMode="decimal" /></td>
                  <td className="p-1 w-28 text-right pt-2.5">{moeda(Math.round(num(it.qtd) * num(it.v_unit) * 100) / 100)}</td>
                  <td className="p-1 w-8 pt-2">{nota.itens.length > 1 && <button onClick={() => setNota({ ...nota, itens: nota.itens.filter((_, j) => j !== i) })} className="text-gray-400 hover:text-red-600"><Trash2 className="w-4 h-4" /></button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button onClick={() => setNota({ ...nota, itens: [...nota.itens, { ...ITEM, csosn: cfg.csosn || '' }] })} className="inline-flex items-center gap-1 text-sm text-brand-700 hover:underline"><Plus className="w-4 h-4" /> Adicionar item</button>
          <div className="text-sm">Total da nota: <b>{moeda(total)}</b></div>
        </div>
        {cfg.crt === '3' && <div className="text-xs text-gray-500">Regime normal: CST e alíquotas de ICMS/PIS/COFINS seguem a configuração da Emissão em Lote.</div>}

        <div className="font-medium text-gray-700 text-sm pt-2">Transporte, pagamento e informações</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {sel('Frete por conta', nota.mod_frete, (v) => setNota({ ...nota, mod_frete: v }), [['9', '9 - Sem frete'], ['0', '0 - Emitente (CIF)'], ['1', '1 - Destinatário (FOB)'], ['2', '2 - Terceiros'], ['3', '3 - Próprio do emitente'], ['4', '4 - Próprio do destinatário']])}
          {sel('Pagamento', nota.ind_pag, (v) => setNota({ ...nota, ind_pag: v }), [['0', 'À vista'], ['1', 'A prazo']])}
          {sel('Forma de pagamento', nota.t_pag, (v) => setNota({ ...nota, t_pag: v }), [['15', 'Boleto'], ['01', 'Dinheiro'], ['17', 'PIX'], ['03', 'Cartão de crédito'], ['04', 'Cartão de débito'], ['05', 'Crédito loja'], ['16', 'Depósito bancário'], ['18', 'Transferência'], ['90', 'Sem pagamento'], ['99', 'Outros']])}
          {sel('Presença do comprador', nota.ind_pres, (v) => setNota({ ...nota, ind_pres: v }), [['9', '9 - Não presencial, outros'], ['1', '1 - Presencial'], ['2', '2 - Internet'], ['3', '3 - Telefone']])}
          <label className="text-sm"><span className="block text-gray-600 mb-1">Pedido de compra (xPed)</span><input value={nota.x_ped} onChange={(e) => setNota({ ...nota, x_ped: e.target.value })} className={inp} maxLength={15} /></label>
          <label className="text-sm min-w-0 sm:col-span-3"><span className="block text-gray-600 mb-1">Informações complementares</span><textarea value={nota.inf_cpl} onChange={(e) => setNota({ ...nota, inf_cpl: e.target.value })} rows={2} className={inp} /></label>
        </div>
        {nota.x_ped && <div className="text-xs text-gray-500">O número do pedido vai em cada item (xPed) e no início das informações complementares ("PEDIDO {nota.x_ped}").</div>}

        {!conferindo ? (
          <div className="flex flex-wrap items-center gap-3">
            <button onClick={() => setConferindo(true)} disabled={!!erro} className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50"><FileText className="w-4 h-4" /> Conferir nota</button>
            {erro && <span className="text-xs text-amber-700">{erro}</span>}
          </div>
        ) : (
          <div className={`rounded-lg border p-3 space-y-2 text-sm ${nota.ambiente === 'producao' ? 'border-red-200 bg-red-50' : 'border-amber-200 bg-amber-50'}`}>
            <div className="font-medium">{nota.ambiente === 'producao' ? 'Emitir em PRODUÇÃO (com valor fiscal)?' : 'Emitir em HOMOLOGAÇÃO (teste, sem valor fiscal)?'}</div>
            <div>NF-e série {nota.serie}{editId ? ' (mesmo número da tentativa anterior)' : ''} · {emit.xNome} → <b>{nota.dest.nome}</b> ({nota.dest.doc}{nota.dest.ind_ie_dest === '1' ? `, IE ${nota.dest.ie}` : ''})</div>
            <div>{nota.itens.length} item(ns) · Total <b>{moeda(total)}</b> · Frete {nota.mod_frete === '1' ? 'FOB (destinatário)' : nota.mod_frete === '0' ? 'CIF (emitente)' : `modalidade ${nota.mod_frete}`}{nota.x_ped ? ` · Pedido ${nota.x_ped}` : ''}</div>
            {nota.ambiente === 'producao' && <div className="text-xs text-red-700">Nota autorizada só pode ser cancelada em até 24 horas. Confira se a mesma venda não foi emitida em outro emissor.</div>}
            <div className="flex flex-wrap gap-2 pt-1">
              <button onClick={emitir} disabled={enviando} className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50">{enviando ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Confirmar e emitir</button>
              <button onClick={() => setConferindo(false)} disabled={enviando} className="text-sm px-3 py-2 rounded-lg border border-gray-200 bg-white">Voltar e editar</button>
            </div>
          </div>
        )}
      </div>

      {/* Lista */}
      <div className="card p-4 space-y-3">
        <div className="font-medium text-gray-800">NF-e avulsas deste cliente</div>
        {!lista.length ? <div className="text-sm text-gray-500">Nenhuma NF-e avulsa ainda.</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[760px]">
              <thead><tr className="text-left text-xs text-gray-500 border-b"><th className="p-2">Data</th><th className="p-2">Número</th><th className="p-2">Destinatário</th><th className="p-2 text-right">Valor</th><th className="p-2">Situação</th><th className="p-2">Ações</th></tr></thead>
              <tbody>
                {lista.map((v) => {
                  const [rot, cor] = STATUS[v.status] || [v.status, 'bg-gray-100']
                  return (
                    <tr key={v.id} className="border-b last:border-0 align-top">
                      <td className="p-2 whitespace-nowrap">{v.data_venda ? new Date(String(v.data_venda).slice(0, 10) + 'T12:00').toLocaleDateString('pt-BR') : '-'}</td>
                      <td className="p-2 whitespace-nowrap">{v.numero ? `${v.numero}/${v.serie}` : '-'}{v.ambiente !== 'producao' && <span className="ml-1 text-xs text-amber-700">(homolog.)</span>}</td>
                      <td className="p-2">{v.comprador_nome}<div className="text-xs text-gray-500 break-all">{v.chave_acesso && v.status === 'emitida' ? v.chave_acesso : v.motivo}</div></td>
                      <td className="p-2 text-right whitespace-nowrap">{moeda(v.valor)}</td>
                      <td className="p-2"><span className={`text-xs px-2 py-0.5 rounded-full ${cor}`}>{rot}</span></td>
                      <td className="p-2">
                        <div className="flex flex-wrap gap-2 text-xs">
                          <button onClick={() => usarComoModelo(v)} className="inline-flex items-center gap-1 text-brand-700 hover:underline"><Copy className="w-3.5 h-3.5" /> Usar como modelo</button>
                          {['rejeitada', 'pendente'].includes(v.status) && <button onClick={() => usarComoModelo(v, true)} className="inline-flex items-center gap-1 text-brand-700 hover:underline"><RotateCcw className="w-3.5 h-3.5" /> Corrigir e reenviar</button>}
                          {v.status === 'emitida' && v.ambiente === 'producao' && <Link to="/documentos-fiscais" className="inline-flex items-center gap-1 text-brand-700 hover:underline"><FileText className="w-3.5 h-3.5" /> DANFE em Documentos Fiscais</Link>}
                          {v.status === 'emitida' && <button onClick={() => setCancelando({ ...v, just: '' })} className="inline-flex items-center gap-1 text-red-600 hover:underline"><XCircle className="w-3.5 h-3.5" /> Cancelar</button>}
                        </div>
                        {cancelando?.id === v.id && (
                          <div className="mt-2 space-y-1">
                            <input value={cancelando.just} onChange={(e) => setCancelando({ ...cancelando, just: e.target.value })} placeholder="Justificativa (mínimo 15 caracteres)" className={inp} />
                            <div className="flex gap-2">
                              <button onClick={confirmarCancelamento} disabled={cancelando.just.trim().length < 15} className="text-xs bg-red-600 text-white px-2 py-1 rounded disabled:opacity-50">Confirmar cancelamento</button>
                              <button onClick={() => setCancelando(null)} className="text-xs px-2 py-1 rounded border">Voltar</button>
                            </div>
                          </div>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
