import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { Loader2, Search, Download, RefreshCw, FileCode2, FileSpreadsheet } from 'lucide-react'
import PortalSefaz from '../components/fiscal/PortalSefaz'

// Documentos Fiscais (Fase 1 da automação fiscal): notas capturadas da SEFAZ
// pela Distribuição DF-e, com filtros, resumo por competência, relatório por
// CFOP e download do XML.

const brl = (v) => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const dataBR = (d) => (d ? new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Bahia' }) : '')
const fmtCnpj = (c) => (c && c.length === 14 ? c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : c || '')
const fmtComp = (c) => (c ? `${c.slice(5, 7)}/${c.slice(0, 4)}` : '')

const SITUACAO = {
  '1': { label: 'Autorizada', cor: 'bg-green-50 text-green-700 border-green-200' },
  '2': { label: 'Denegada', cor: 'bg-gray-100 text-gray-600 border-gray-200' },
  '3': { label: 'Cancelada', cor: 'bg-red-50 text-red-700 border-red-200' },
}

function baixarArquivo(nome, conteudo, tipo) {
  const blob = new Blob([conteudo], { type: tipo })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = nome
  a.click()
  URL.revokeObjectURL(url)
}

export default function DocumentosFiscais() {
  const [clientes, setClientes] = useState([]) // clientes com certificado cadastrado
  const [clienteId, setClienteId] = useState('')
  const [competencia, setCompetencia] = useState('')
  const [situacao, setSituacao] = useState('validas')
  const [busca, setBusca] = useState('')
  const [aba, setAba] = useState('notas')
  const [docs, setDocs] = useState([])
  const [resumo, setResumo] = useState([])
  const [cfops, setCfops] = useState([])
  const [loading, setLoading] = useState(true)
  const [capturando, setCapturando] = useState(false)

  useEffect(() => { carregarClientes() }, [])
  useEffect(() => { if (clienteId) carregarDados() }, [clienteId, competencia])

  async function carregarClientes() {
    const { data: certs } = await supabase.from('certificados_clientes').select('cliente_id, cnpj, status, ult_nsu')
    const ids = [...new Set((certs || []).map((c) => c.cliente_id))]
    if (!ids.length) { setLoading(false); return }
    const { data: cli } = await supabase.from('clientes').select('id, nome, cnpj').in('id', ids).order('nome')
    const lista = (cli || []).map((c) => ({ ...c, cert: (certs || []).find((x) => x.cliente_id === c.id) }))
    setClientes(lista)
    if (lista.length) setClienteId(lista[0].id)
    else setLoading(false)
  }

  async function carregarDados() {
    setLoading(true)
    let q = supabase
      .from('documentos_fiscais')
      .select('id, chave_acesso, numero, serie, tipo_documento, cnpj_emitente, nome_emitente, data_emissao, valor_total, competencia, situacao_xml, situacao_nfe')
      .eq('cliente_id', clienteId)
      .order('data_emissao', { ascending: false })
      .limit(2000)
    if (competencia) q = q.eq('competencia', competencia)
    let qc = supabase.from('relatorio_entradas_cfop').select('*').eq('cliente_id', clienteId).order('competencia', { ascending: false })
    if (competencia) qc = qc.eq('competencia', competencia)
    const [d, r, c] = await Promise.all([
      q,
      supabase.from('relatorio_entradas_competencia').select('*').eq('cliente_id', clienteId).order('competencia', { ascending: false }),
      qc,
    ])
    setDocs(d.data || [])
    setResumo(r.data || [])
    setCfops(c.data || [])
    setLoading(false)
  }

  const filtrados = useMemo(() => {
    const t = busca.trim().toLowerCase()
    return docs.filter((d) => {
      if (situacao === 'validas' && ['2', '3'].includes(d.situacao_nfe)) return false
      if (situacao === 'canceladas' && d.situacao_nfe !== '3') return false
      if (situacao === 'resumo' && (d.situacao_xml !== 'resumo' || ['2', '3'].includes(d.situacao_nfe))) return false
      if (situacao === 'completo' && d.situacao_xml !== 'completo') return false
      if (!t) return true
      return (d.nome_emitente || '').toLowerCase().includes(t) || (d.cnpj_emitente || '').includes(t.replace(/\D/g, '') || '§') ||
        String(d.numero || '').includes(t) || (d.chave_acesso || '').includes(t)
    })
  }, [docs, situacao, busca])

  const totalFiltrado = filtrados.filter((d) => !['2', '3'].includes(d.situacao_nfe)).reduce((s, d) => s + Number(d.valor_total || 0), 0)
  const competencias = resumo.map((r) => r.competencia).filter(Boolean)
  const clienteAtual = clientes.find((c) => c.id === clienteId)

  async function baixarXml(doc) {
    const { data, error } = await supabase.from('documentos_fiscais').select('xml').eq('id', doc.id).single()
    if (error || !data?.xml) { alert('XML não disponível.'); return }
    const prefixo = doc.situacao_xml === 'completo' ? 'NFe' : 'resumo-NFe'
    baixarArquivo(`${prefixo}${doc.chave_acesso}.xml`, data.xml, 'application/xml')
  }

  function exportarCsv() {
    const linhas = [['Emissão', 'Número', 'Série', 'Emitente', 'CNPJ emitente', 'Valor', 'Situação', 'XML', 'Chave de acesso']]
    for (const d of filtrados) {
      linhas.push([
        dataBR(d.data_emissao), d.numero, d.serie, d.nome_emitente, fmtCnpj(d.cnpj_emitente),
        String(Number(d.valor_total || 0).toFixed(2)).replace('.', ','),
        SITUACAO[d.situacao_nfe]?.label || d.situacao_nfe || '', d.situacao_xml === 'completo' ? 'Completo' : 'Resumo', `'${d.chave_acesso}`,
      ])
    }
    const csv = linhas.map((l) => l.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n')
    baixarArquivo(`notas-entrada-${clienteAtual?.nome || 'cliente'}-${competencia || 'todas'}.csv`, '﻿' + csv, 'text/csv;charset=utf-8')
  }

  async function capturarAgora() {
    if (!clienteAtual?.cert?.cnpj) return
    setCapturando(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const resp = await fetch('/api/nfse-consultar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` },
        body: JSON.stringify({ tipo: 'sefaz-dfe-capturar', ambiente: 'producao', cnpj: clienteAtual.cert.cnpj }),
      })
      const r = await resp.json()
      if (!resp.ok) throw new Error(r.erro || 'Falha na captura.')
      if (r.aguardando) alert(r.mensagem)
      else alert(`SEFAZ: ${r.xMotivo}\nDocumentos gravados: ${r.documentos} (XML completo: ${r.completos}) · Eventos: ${r.eventos}`)
      carregarDados()
    } catch (e) {
      alert(`Erro na captura: ${e.message}`)
    } finally {
      setCapturando(false)
    }
  }

  if (!loading && !clientes.length) {
    return (
      <div className="p-6 max-w-7xl mx-auto">
        <h1 className="text-2xl font-bold text-gray-800">🧾 Documentos Fiscais</h1>
        <p className="text-sm text-gray-500 mt-2">Nenhum cliente com certificado cadastrado para captura.</p>
      </div>
    )
  }

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-800">🧾 Documentos Fiscais</h1>
          <p className="text-sm text-gray-500 mt-1">NF-e de entrada capturadas da SEFAZ (Ambiente Nacional) — captura automática 3x ao dia — e relatórios do portal NFENC (SEFAZ-BA).</p>
        </div>
        <button onClick={capturarAgora} disabled={capturando || !clienteAtual}
          className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50">
          {capturando ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
          Capturar agora
        </button>
      </div>

      <div className="flex flex-wrap gap-3 items-end">
        <label className="text-sm">
          <span className="block text-gray-600 mb-1">Cliente</span>
          <select value={clienteId} onChange={(e) => { setClienteId(e.target.value); setCompetencia('') }}
            className="border border-gray-200 rounded-lg px-3 py-2 text-sm min-w-[260px]">
            {clientes.map((c) => <option key={c.id} value={c.id}>{c.nome} — {fmtCnpj(c.cert?.cnpj)}</option>)}
          </select>
        </label>
        <label className="text-sm">
          <span className="block text-gray-600 mb-1">Competência</span>
          <select value={competencia} onChange={(e) => setCompetencia(e.target.value)} className="border border-gray-200 rounded-lg px-3 py-2 text-sm">
            <option value="">Todas</option>
            {competencias.map((c) => <option key={c} value={c}>{fmtComp(c)}</option>)}
          </select>
        </label>
        <label className="text-sm">
          <span className="block text-gray-600 mb-1">Situação</span>
          <select value={situacao} onChange={(e) => setSituacao(e.target.value)} className="border border-gray-200 rounded-lg px-3 py-2 text-sm">
            <option value="validas">Válidas (sem canceladas)</option>
            <option value="todas">Todas</option>
            <option value="completo">Com XML completo</option>
            <option value="resumo">Só resumo</option>
            <option value="canceladas">Canceladas</option>
          </select>
        </label>
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input type="text" placeholder="Emitente, CNPJ, número ou chave..." value={busca} onChange={(e) => setBusca(e.target.value)}
            className="w-full border border-gray-200 rounded-lg pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
        </div>
      </div>

      {/* Resumo por competência */}
      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-100 text-gray-700">
              <th className="text-left px-4 py-2.5 font-semibold">Competência</th>
              <th className="text-right px-3 py-2.5 font-semibold">Notas válidas</th>
              <th className="text-right px-3 py-2.5 font-semibold">Canceladas</th>
              <th className="text-right px-3 py-2.5 font-semibold">XML completo</th>
              <th className="text-right px-3 py-2.5 font-semibold">Só resumo</th>
              <th className="text-right px-4 py-2.5 font-semibold">Valor das válidas</th>
            </tr>
          </thead>
          <tbody>
            {resumo.map((r) => (
              <tr key={r.competencia} onClick={() => setCompetencia(r.competencia)}
                className={`border-b border-gray-50 hover:bg-gray-50 cursor-pointer ${competencia === r.competencia ? 'bg-blue-50' : ''}`}>
                <td className="px-4 py-2 font-medium text-gray-800">{fmtComp(r.competencia)}</td>
                <td className="px-3 py-2 text-right">{r.notas_validas}</td>
                <td className="px-3 py-2 text-right text-red-600">{r.notas_canceladas || ''}</td>
                <td className="px-3 py-2 text-right text-green-700">{r.com_xml_completo}</td>
                <td className="px-3 py-2 text-right text-amber-700">{r.so_resumo || ''}</td>
                <td className="px-4 py-2 text-right font-medium">{brl(r.valor_notas_validas)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex items-center gap-2 border-b border-gray-200">
        {[['notas', `Notas de entrada (${filtrados.length})`], ['cfop', 'Relatório por CFOP'], ['saidas', 'Notas emitidas (portal)'], ['conferencia', 'Conferência com o portal']].map(([id, label]) => (
          <button key={id} onClick={() => setAba(id)}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px ${aba === id ? 'border-brand-600 text-brand-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
            {label}
          </button>
        ))}
        <div className="flex-1" />
        {aba === 'notas' && (
          <button onClick={exportarCsv} className="inline-flex items-center gap-1.5 text-sm text-gray-600 hover:text-gray-800 px-3 py-1.5">
            <FileSpreadsheet className="w-4 h-4" /> Exportar planilha
          </button>
        )}
      </div>

      {(aba === 'saidas' || aba === 'conferencia') ? (
        <PortalSefaz cliente={clienteAtual} competencia={competencia} modo={aba} onImportado={carregarDados} />
      ) : loading ? (
        <div className="flex items-center justify-center h-40"><Loader2 className="w-8 h-8 animate-spin text-brand-600" /></div>
      ) : aba === 'notas' ? (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-gray-700">
                <th className="text-left px-4 py-2.5 font-semibold">Emissão</th>
                <th className="text-left px-3 py-2.5 font-semibold">Número</th>
                <th className="text-left px-3 py-2.5 font-semibold">Emitente</th>
                <th className="text-right px-3 py-2.5 font-semibold">Valor</th>
                <th className="text-center px-3 py-2.5 font-semibold">Situação</th>
                <th className="text-center px-3 py-2.5 font-semibold">XML</th>
              </tr>
            </thead>
            <tbody>
              {filtrados.map((d) => {
                const s = SITUACAO[d.situacao_nfe] || SITUACAO['1']
                return (
                  <tr key={d.id} className="border-b border-gray-50 hover:bg-gray-50">
                    <td className="px-4 py-2 whitespace-nowrap">{dataBR(d.data_emissao)}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{d.numero}{d.serie ? `/${d.serie}` : ''}</td>
                    <td className="px-3 py-2">
                      <div className="font-medium text-gray-800">{d.nome_emitente}</div>
                      <div className="text-xs text-gray-500">{fmtCnpj(d.cnpj_emitente)}</div>
                    </td>
                    <td className={`px-3 py-2 text-right whitespace-nowrap ${d.situacao_nfe === '3' ? 'line-through text-gray-400' : ''}`}>{brl(d.valor_total)}</td>
                    <td className="px-3 py-2 text-center">
                      <span className={`text-xs px-2 py-0.5 rounded-full border ${s.cor}`}>{s.label}</span>
                    </td>
                    <td className="px-3 py-2 text-center">
                      <button onClick={() => baixarXml(d)} title={d.situacao_xml === 'completo' ? 'Baixar XML completo' : 'Baixar resumo (XML completo ainda não disponível)'}
                        className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border ${d.situacao_xml === 'completo' ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
                        {d.situacao_xml === 'completo' ? <FileCode2 className="w-3 h-3" /> : <Download className="w-3 h-3" />}
                        {d.situacao_xml === 'completo' ? 'Completo' : 'Resumo'}
                      </button>
                    </td>
                  </tr>
                )
              })}
              {!filtrados.length && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-gray-500">Nenhuma nota com esses filtros.</td></tr>
              )}
            </tbody>
            {filtrados.length > 0 && (
              <tfoot>
                <tr className="border-t border-gray-200 font-semibold">
                  <td colSpan={3} className="px-4 py-2.5 text-gray-700">Total (sem canceladas)</td>
                  <td className="px-3 py-2.5 text-right">{brl(totalFiltrado)}</td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      ) : (
        <div className="card overflow-x-auto">
          <p className="text-xs text-gray-500 px-4 pt-3">
            Considera somente notas com XML completo (itens, CFOP e impostos). ICMS destacado nas notas — o crédito efetivo depende do regime e da operação.
          </p>
          <table className="w-full text-sm mt-2">
            <thead>
              <tr className="border-b border-gray-100 text-gray-700">
                <th className="text-left px-4 py-2.5 font-semibold">Competência</th>
                <th className="text-left px-3 py-2.5 font-semibold">CFOP</th>
                <th className="text-right px-3 py-2.5 font-semibold">Notas</th>
                <th className="text-right px-3 py-2.5 font-semibold">Mercadorias</th>
                <th className="text-right px-3 py-2.5 font-semibold">BC ICMS</th>
                <th className="text-right px-3 py-2.5 font-semibold">ICMS destacado</th>
                <th className="text-right px-3 py-2.5 font-semibold">ICMS-ST</th>
                <th className="text-right px-3 py-2.5 font-semibold">IPI</th>
                <th className="text-right px-3 py-2.5 font-semibold">PIS</th>
                <th className="text-right px-4 py-2.5 font-semibold">COFINS</th>
              </tr>
            </thead>
            <tbody>
              {cfops.map((c) => (
                <tr key={`${c.competencia}-${c.cfop}`} className="border-b border-gray-50 hover:bg-gray-50">
                  <td className="px-4 py-2">{fmtComp(c.competencia)}</td>
                  <td className="px-3 py-2 font-medium">{c.cfop}</td>
                  <td className="px-3 py-2 text-right">{c.notas}</td>
                  <td className="px-3 py-2 text-right">{brl(c.valor_mercadorias)}</td>
                  <td className="px-3 py-2 text-right">{brl(c.bc_icms)}</td>
                  <td className="px-3 py-2 text-right font-medium">{brl(c.icms_destacado)}</td>
                  <td className="px-3 py-2 text-right">{brl(c.icms_st)}</td>
                  <td className="px-3 py-2 text-right">{brl(c.ipi)}</td>
                  <td className="px-3 py-2 text-right">{brl(c.pis)}</td>
                  <td className="px-4 py-2 text-right">{brl(c.cofins)}</td>
                </tr>
              ))}
              {!cfops.length && (
                <tr><td colSpan={10} className="px-4 py-8 text-center text-gray-500">Ainda não há notas com XML completo nesta competência.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
