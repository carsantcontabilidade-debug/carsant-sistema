import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { lerCsvPortal, gerarXlsx, salvarComEscolha, lerXmlNfe, lerArquivosXml } from '../lib/fiscalArquivos'
import { abrirDanfe } from '../lib/danfe'
import {
  Loader2, Search, Download, RefreshCw, FileCode2, FileSpreadsheet, Upload, PackageOpen, Printer,
  ArrowDownToLine, ArrowUpFromLine, ShieldCheck, AlertTriangle, CheckCircle2, Eye,
  KeySquare,
} from 'lucide-react'

// Documentos Fiscais: notas de entrada capturadas da SEFAZ (Distribuição DF-e), notas emitidas
// e conferência pelos relatórios do portal NFENC (SEFAZ-BA), impostos por CFOP e pacote do mês
// (XMLs + relatório em Excel) para importação no Domínio.

const brl = (v) => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const num2 = (v) => Math.round((Number(v) || 0) * 100) / 100
const dataBR = (d) => (d ? new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Bahia' }) : '')
const fmtDoc = (c) => {
  if (!c) return ''
  if (c.length === 14) return c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
  if (c.length === 11) return c.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')
  return c
}
const fmtComp = (c) => (c ? `${c.slice(5, 7)}/${c.slice(0, 4)}` : '')
const soDigitos = (s) => String(s || '').replace(/\D/g, '')
const nomeArquivo = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w\s.-]/g, '').replace(/\s+/g, ' ').trim()

const SITUACAO = {
  '1': { label: 'Autorizada', cor: 'bg-green-50 text-green-700 border-green-200' },
  '2': { label: 'Denegada', cor: 'bg-gray-100 text-gray-600 border-gray-200' },
  '3': { label: 'Cancelada', cor: 'bg-red-50 text-red-700 border-red-200' },
}
const CONF = {
  ok: { label: 'Confere', cor: 'bg-green-50 text-green-700 border-green-200' },
  falta_no_sistema: { label: 'Falta no sistema', cor: 'bg-red-50 text-red-700 border-red-200' },
  falta_no_portal: { label: 'Não está no portal', cor: 'bg-amber-50 text-amber-700 border-amber-200' },
  valor_divergente: { label: 'Valor divergente', cor: 'bg-red-50 text-red-700 border-red-200' },
  situacao_divergente: { label: 'Situação divergente', cor: 'bg-amber-50 text-amber-700 border-amber-200' },
}
const ehCancelada = (s) => /cancel/i.test(s || '')

function TabelaCfop({ titulo, linhas, vazio }) {
  const tot = linhas.reduce((a, c) => {
    for (const k of ['valor_mercadorias', 'bc_icms', 'icms_destacado', 'icms_st', 'ipi', 'pis', 'cofins']) a[k] = (a[k] || 0) + Number(c[k] || 0)
    a.notas = (a.notas || 0) + Number(c.notas || 0)
    return a
  }, {})
  return (
    <div className="card overflow-x-auto">
      <div className="px-4 pt-3 text-sm font-semibold text-gray-700">{titulo}</div>
      <table className="w-full text-sm mt-2">
        <thead>
          <tr className="border-b border-gray-100 text-gray-700">
            <th className="text-left px-4 py-2.5 font-semibold">Competência</th>
            <th className="text-left px-3 py-2.5 font-semibold">CFOP</th>
            <th className="text-right px-3 py-2.5 font-semibold">Notas</th>
            <th className="text-right px-3 py-2.5 font-semibold">Mercadorias</th>
            <th className="text-right px-3 py-2.5 font-semibold">BC ICMS</th>
            <th className="text-right px-3 py-2.5 font-semibold">ICMS</th>
            <th className="text-right px-3 py-2.5 font-semibold">ICMS-ST</th>
            <th className="text-right px-3 py-2.5 font-semibold">IPI</th>
            <th className="text-right px-3 py-2.5 font-semibold">PIS</th>
            <th className="text-right px-4 py-2.5 font-semibold">COFINS</th>
          </tr>
        </thead>
        <tbody>
          {linhas.map((c) => (
            <tr key={`${c.competencia}-${c.cfop}`} className="border-b border-gray-50 hover:bg-gray-50">
              <td className="px-4 py-2">{fmtComp(c.competencia)}</td>
              <td className="px-3 py-2 font-medium">{c.cfop}</td>
              <td className="px-3 py-2 text-right">{c.notas}</td>
              <td className="px-3 py-2 text-right whitespace-nowrap">{brl(c.valor_mercadorias)}</td>
              <td className="px-3 py-2 text-right whitespace-nowrap">{brl(c.bc_icms)}</td>
              <td className="px-3 py-2 text-right font-medium whitespace-nowrap">{brl(c.icms_destacado)}</td>
              <td className="px-3 py-2 text-right whitespace-nowrap">{brl(c.icms_st)}</td>
              <td className="px-3 py-2 text-right whitespace-nowrap">{brl(c.ipi)}</td>
              <td className="px-3 py-2 text-right whitespace-nowrap">{brl(c.pis)}</td>
              <td className="px-4 py-2 text-right whitespace-nowrap">{brl(c.cofins)}</td>
            </tr>
          ))}
          {!linhas.length && <tr><td colSpan={10} className="px-4 py-6 text-center text-gray-500">{vazio}</td></tr>}
        </tbody>
        {linhas.length > 1 && (
          <tfoot>
            <tr className="border-t border-gray-200 font-semibold">
              <td className="px-4 py-2.5" colSpan={2}>Total</td>
              <td className="px-3 py-2.5 text-right">{tot.notas}</td>
              <td className="px-3 py-2.5 text-right whitespace-nowrap">{brl(tot.valor_mercadorias)}</td>
              <td className="px-3 py-2.5 text-right whitespace-nowrap">{brl(tot.bc_icms)}</td>
              <td className="px-3 py-2.5 text-right whitespace-nowrap">{brl(tot.icms_destacado)}</td>
              <td className="px-3 py-2.5 text-right whitespace-nowrap">{brl(tot.icms_st)}</td>
              <td className="px-3 py-2.5 text-right whitespace-nowrap">{brl(tot.ipi)}</td>
              <td className="px-3 py-2.5 text-right whitespace-nowrap">{brl(tot.pis)}</td>
              <td className="px-4 py-2.5 text-right whitespace-nowrap">{brl(tot.cofins)}</td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}

function Card({ icone: Icone, titulo, cor, children, onClick, ativo }) {
  return (
    <button type="button" onClick={onClick}
      className={`card text-left p-4 flex-1 min-w-[240px] transition border-2 ${ativo ? 'border-brand-500' : 'border-transparent hover:border-gray-200'}`}>
      <div className={`flex items-center gap-2 text-sm font-semibold ${cor}`}><Icone className="w-4 h-4" /> {titulo}</div>
      <div className="mt-2 text-sm text-gray-600 space-y-0.5">{children}</div>
    </button>
  )
}

export default function DocumentosFiscais() {
  const [clientes, setClientes] = useState([])
  const [clienteId, setClienteId] = useState('')
  const [competencia, setCompetencia] = useState('')
  const [aba, setAba] = useState('entradas')
  const [situacao, setSituacao] = useState('validas')
  const [busca, setBusca] = useState('')
  const [mostrarOk, setMostrarOk] = useState(false)

  const [resumoEnt, setResumoEnt] = useState([])
  const [resumoSai, setResumoSai] = useState([])
  const [entradas, setEntradas] = useState([])
  const [emitidasPortal, setEmitidasPortal] = useState([])
  const [saidasXml, setSaidasXml] = useState([])
  const [cfopsSaida, setCfopsSaida] = useState([])
  const [conferencia, setConferencia] = useState([])
  const [cfops, setCfops] = useState([])
  const [importacoes, setImportacoes] = useState([])

  const [loading, setLoading] = useState(true)
  const [capturando, setCapturando] = useState(false)
  const [buscaChave, setBuscaChave] = useState(null) // { texto, rodando, resultado }
  const [importando, setImportando] = useState(false)
  const [gerando, setGerando] = useState(false)
  const [arrastando, setArrastando] = useState(false)
  const inputRef = useRef(null)

  useEffect(() => { carregarClientes() }, [])
  useEffect(() => { if (clienteId) carregarDados() }, [clienteId, competencia])

  const clienteAtual = clientes.find((c) => c.id === clienteId)

  async function carregarClientes() {
    // clientes com certificado próprio ou com notas no sistema (inclusive as captadas pelo certificado do escritório)
    const { data: cli } = await supabase.from('clientes_fiscais').select('*').order('nome')
    const lista = (cli || []).map((c) => ({
      id: c.id, nome: c.nome, cnpj: c.cnpj,
      temCertificado: !!c.cnpj_certificado,
      cert: { cnpj: c.cnpj_certificado || String(c.cnpj || '').replace(/\D/g, ''), status: c.status, ult_nsu: c.ult_nsu },
    }))
    setClientes(lista)
    if (lista.length) setClienteId(lista[0].id)
    else setLoading(false)
  }

  // O Supabase entrega no máximo 1.000 linhas por consulta: busca em páginas até trazer tudo.
  async function todas(montar) {
    const out = []
    for (let de = 0; de < 100000; de += 1000) {
      const { data, error } = await montar().range(de, de + 999)
      if (error) return { data: out, error }
      out.push(...(data || []))
      if (!data || data.length < 1000) break
    }
    return { data: out }
  }

  async function carregarDados() {
    setLoading(true)
    const porComp = (q) => (competencia ? q.eq('competencia', competencia) : q)
    const [re, rs, en, em, co, cf, im, sx, cs] = await Promise.all([
      supabase.from('relatorio_entradas_competencia').select('*').eq('cliente_id', clienteId).order('competencia', { ascending: false }),
      supabase.from('relatorio_saidas_competencia').select('*').eq('cliente_id', clienteId).order('competencia', { ascending: false }),
      todas(() => porComp(supabase.from('documentos_fiscais')
        .select('id, chave_acesso, numero, serie, cnpj_emitente, nome_emitente, data_emissao, valor_total, competencia, situacao_xml, situacao_nfe')
        .eq('cliente_id', clienteId).eq('papel', 'destinatario')).order('data_emissao', { ascending: false }).order('id')),
      todas(() => porComp(supabase.from('portal_notas_sefaz').select('*').eq('cliente_id', clienteId).eq('tipo', 'emitidas'))
        .order('data_emissao', { ascending: false }).order('chave_acesso')),
      todas(() => porComp(supabase.from('conferencia_portal_destinadas').select('*').eq('cliente_id', clienteId)).order('data_emissao', { ascending: false }).order('chave_acesso')),
      porComp(supabase.from('relatorio_entradas_cfop').select('*').eq('cliente_id', clienteId)).order('competencia', { ascending: false }),
      supabase.from('portal_importacoes').select('*').eq('cliente_id', clienteId).order('importado_em', { ascending: false }).limit(20),
      todas(() => porComp(supabase.from('documentos_fiscais')
        .select('id, chave_acesso, numero, serie, cnpj_destinatario, nome_destinatario, data_emissao, valor_total, competencia, situacao_xml, situacao_nfe, tipo_operacao')
        .eq('cliente_id', clienteId).eq('papel', 'emitente')).order('data_emissao', { ascending: false }).order('id')),
      porComp(supabase.from('relatorio_saidas_cfop').select('*').eq('cliente_id', clienteId)).order('competencia', { ascending: false }),
    ])
    setResumoEnt(re.data || [])
    setResumoSai(rs.data || [])
    setEntradas(en.data || [])
    setEmitidasPortal(em.data || [])
    setSaidasXml(sx.data || [])
    setCfopsSaida(cs.data || [])
    setConferencia(co.data || [])
    setCfops(cf.data || [])
    setImportacoes(im.data || [])
    setLoading(false)
  }

  // Saídas: relatório do portal + XMLs importados, unidos pela chave de acesso
  const emitidas = useMemo(() => {
    const porChave = new Map()
    for (const p of emitidasPortal) porChave.set(p.chave_acesso, { ...p, temXml: false, docId: null })
    for (const x of saidasXml) {
      const atual = porChave.get(x.chave_acesso)
      const base = {
        id: x.id, chave_acesso: x.chave_acesso, numero: x.numero, data_emissao: x.data_emissao,
        nome_contraparte: x.nome_destinatario, cnpj_contraparte: x.cnpj_destinatario, uf: null,
        valor: x.valor_total, situacao: x.situacao_nfe === '3' ? 'Cancelada' : 'Autorizada',
        tipo_operacao: x.tipo_operacao === '0' ? 'Entrada' : 'Saída', competencia: x.competencia,
      }
      porChave.set(x.chave_acesso, { ...(atual || base), temXml: x.situacao_xml === 'completo', docId: x.id, situacao_xml: x.situacao_xml })
    }
    return [...porChave.values()].sort((a, b) => String(b.data_emissao).localeCompare(String(a.data_emissao)))
  }, [emitidasPortal, saidasXml])

  // ---------- Números do painel ----------
  const competencias = useMemo(() => {
    const s = new Set([...resumoEnt.map((r) => r.competencia), ...resumoSai.map((r) => r.competencia)].filter(Boolean))
    return [...s].sort().reverse()
  }, [resumoEnt, resumoSai])

  const painel = useMemo(() => {
    const ent = { validas: 0, canceladas: 0, completo: 0, resumo: 0, valor: 0 }
    for (const d of entradas) {
      if (d.situacao_nfe === '3') { ent.canceladas++; continue }
      if (d.situacao_nfe === '2') continue
      ent.validas++
      ent.valor += Number(d.valor_total || 0)
      if (d.situacao_xml === 'completo') ent.completo++
      else ent.resumo++
    }
    const sai = { validas: 0, canceladas: 0, valor: 0, entradasProprias: 0, valorEntradasProprias: 0, comXml: 0 }
    for (const d of emitidas) {
      if (ehCancelada(d.situacao)) { sai.canceladas++; continue }
      if (/^entrada/i.test(d.tipo_operacao || '')) { sai.entradasProprias++; sai.valorEntradasProprias += Number(d.valor || 0); continue }
      sai.validas++
      sai.valor += Number(d.valor || 0)
      if (d.temXml) sai.comXml++
    }
    const conf = {}
    for (const r of conferencia) conf[r.status] = (conf[r.status] || 0) + 1
    const totalConf = conferencia.length
    const divergencias = totalConf - (conf.ok || 0)
    return { ent, sai, conf, totalConf, divergencias }
  }, [entradas, emitidas, conferencia])

  const historico = useMemo(() => competencias.map((c) => {
    const e = resumoEnt.find((r) => r.competencia === c) || {}
    const s = resumoSai.find((r) => r.competencia === c) || {}
    return {
      competencia: c,
      entNotas: e.notas_validas || 0, entValor: e.valor_notas_validas || 0, entResumo: e.so_resumo || 0,
      saiNotas: s.notas_validas, saiValor: s.valor_saidas, saiImportado: !!s.competencia,
    }
  }), [competencias, resumoEnt, resumoSai])

  const entradasFiltradas = useMemo(() => {
    const t = busca.trim().toLowerCase()
    return entradas.filter((d) => {
      if (situacao === 'validas' && ['2', '3'].includes(d.situacao_nfe)) return false
      if (situacao === 'canceladas' && d.situacao_nfe !== '3') return false
      if (situacao === 'resumo' && (d.situacao_xml !== 'resumo' || ['2', '3'].includes(d.situacao_nfe))) return false
      if (!t) return true
      return (d.nome_emitente || '').toLowerCase().includes(t) || (d.cnpj_emitente || '').includes(soDigitos(t) || '§') ||
        String(d.numero || '').includes(t) || (d.chave_acesso || '').includes(t)
    })
  }, [entradas, situacao, busca])

  const emitidasFiltradas = useMemo(() => {
    const t = busca.trim().toLowerCase()
    if (!t) return emitidas
    return emitidas.filter((d) => (d.nome_contraparte || '').toLowerCase().includes(t) || (d.cnpj_contraparte || '').includes(soDigitos(t) || '§') ||
      String(d.numero || '').includes(t) || (d.chave_acesso || '').includes(t))
  }, [emitidas, busca])

  const conferenciaVisivel = conferencia.filter((r) => mostrarOk || r.status !== 'ok')

  // ---------- Ações ----------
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

  // Busca notas pela chave de acesso com o certificado do escritório (autXML)
  async function buscarPorChave() {
    const chaves = [...new Set((buscaChave?.texto || '').replace(/[^\d\n,; ]/g, '').split(/[\n,;]+/).map((c) => c.replace(/\D/g, '')).filter((c) => c.length === 44))]
    if (!chaves.length) { alert('Cole ao menos uma chave de acesso com 44 números (uma por linha).'); return }
    setBuscaChave((b) => ({ ...b, rodando: true, resultado: null }))
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const resp = await fetch('/api/nfse-consultar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` },
        body: JSON.stringify({ tipo: 'sefaz-chaves', chaves }),
      })
      const r = await resp.json()
      if (!resp.ok) throw new Error(r.erro || 'Falha na consulta.')
      setBuscaChave((b) => ({ ...b, rodando: false, resultado: r }))
      carregarClientes()
      carregarDados()
    } catch (e) {
      setBuscaChave((b) => ({ ...b, rodando: false, resultado: { erro: e.message } }))
    }
  }

  async function importar(todos) {
    todos = [...(todos || [])]
    const xmlsZip = todos.filter((f) => /\.(xml|zip)$/i.test(f.name))
    if (xmlsZip.length) await importarXmls(xmlsZip)
    const files = todos.filter((f) => /\.csv$/i.test(f.name))
    if (!files.length || !clienteAtual) {
      if (!xmlsZip.length) alert('Selecione os relatórios do portal (.csv) ou os XMLs das notas (.xml ou .zip).')
      return
    }
    setImportando(true)
    const msgs = []
    const comps = new Set()
    try {
      const { data: { user } } = await supabase.auth.getUser()
      const cnpjCliente = soDigitos(clienteAtual.cert?.cnpj || clienteAtual.cnpj)
      for (const f of files) {
        try {
          const texto = new TextDecoder('windows-1252').decode(await f.arrayBuffer())
          const { tipo, linhas } = lerCsvPortal(texto)
          if (tipo === 'emitidas' && cnpjCliente && !linhas.some((l) => l.chave_acesso.slice(6, 20) === cnpjCliente)) {
            throw new Error(`as notas não foram emitidas pelo CNPJ ${fmtDoc(cnpjCliente)}. Confira o cliente selecionado.`)
          }
          const datas = linhas.map((l) => l.data_autorizacao || l.data_emissao).filter(Boolean).sort()
          const { data: imp, error: e1 } = await supabase.from('portal_importacoes').insert({
            cliente_id: clienteAtual.id, tipo, arquivo_nome: f.name, total_linhas: linhas.length,
            periodo_de: datas[0]?.slice(0, 10) || null, periodo_ate: datas[datas.length - 1]?.slice(0, 10) || null,
            importado_por: user?.id || null,
          }).select('id').single()
          if (e1) throw new Error(e1.message)
          const agora = new Date().toISOString()
          for (let i = 0; i < linhas.length; i += 500) {
            const lote = linhas.slice(i, i + 500).map((l) => ({ ...l, cliente_id: clienteAtual.id, tipo, importacao_id: imp.id, atualizado_em: agora }))
            const { error } = await supabase.from('portal_notas_sefaz').upsert(lote, { onConflict: 'cliente_id,tipo,chave_acesso' })
            if (error) throw new Error(error.message)
          }
          linhas.forEach((l) => l.competencia && comps.add(l.competencia))
          msgs.push(`✅ ${f.name}: ${linhas.length} notas ${tipo === 'emitidas' ? 'EMITIDAS (saídas)' : 'DESTINADAS (entradas)'}`)
        } catch (e) {
          msgs.push(`❌ ${f.name}: ${e.message}`)
        }
      }
    } finally {
      setImportando(false)
      if (inputRef.current) inputRef.current.value = ''
    }
    alert(msgs.join('\n'))
    if (comps.size === 1) {
      const c = [...comps][0]
      if (c !== competencia) { setCompetencia(c); return }
    }
    carregarDados()
  }

  // XMLs de NF-e (soltos ou em ZIP): saídas do cliente e entradas que estavam só com resumo
  async function importarXmls(arquivos) {
    if (!clienteAtual) return
    setImportando(true)
    const cnpjCliente = soDigitos(clienteAtual.cert?.cnpj || clienteAtual.cnpj)
    const res = { saidas: 0, entradas: 0, jaTinha: 0, outros: 0, invalidos: 0, semProtocolo: 0, erros: [] }
    const comps = new Set()
    try {
      const lidos = await lerArquivosXml(arquivos)
      const notas = new Map()
      for (const a of lidos) {
        try {
          const n = lerXmlNfe(a.texto)
          if (!n.temProtocolo) { res.semProtocolo++; continue }
          let papel = null
          if (soDigitos(n.cnpjEmitente) === cnpjCliente) papel = 'emitente'
          else if (soDigitos(n.cnpjDestinatario) === cnpjCliente) papel = 'destinatario'
          if (!papel) { res.outros++; continue }
          notas.set(n.chave, { ...n, papel })
        } catch {
          res.invalidos++
        }
      }
      const chaves = [...notas.keys()]
      const existentes = new Map()
      for (let i = 0; i < chaves.length; i += 200) {
        const { data, error } = await supabase.from('documentos_fiscais').select('id, chave_acesso, cliente_id, situacao_xml')
          .in('chave_acesso', chaves.slice(i, i + 200))
        if (error) throw new Error(error.message)
        for (const d of data || []) existentes.set(d.chave_acesso, d)
      }
      const agora = new Date().toISOString()
      const novos = []
      for (const n of notas.values()) {
        const ex = existentes.get(n.chave)
        if (ex) {
          if (ex.cliente_id !== clienteAtual.id || ex.situacao_xml === 'completo') { res.jaTinha++; continue }
          // nota que estava só com resumo: completa com o XML (sem mexer em situação/cancelamento)
          const { error } = await supabase.from('documentos_fiscais').update({
            xml: n.xml, situacao_xml: 'completo', schema_xml: 'procNFe', protocolo: n.protocolo,
            nome_destinatario: n.nomeDestinatario || null, origem_xml: 'importado', atualizado_em: agora,
          }).eq('id', ex.id)
          if (error) throw new Error(error.message)
          n.papel === 'emitente' ? res.saidas++ : res.entradas++
          continue
        }
        novos.push({
          cliente_id: clienteAtual.id, papel: n.papel, tipo_documento: n.modelo === '65' ? 'NFCe' : 'NFe',
          chave_acesso: n.chave, numero: n.numero, serie: n.serie,
          cnpj_emitente: soDigitos(n.cnpjEmitente), nome_emitente: n.nomeEmitente,
          cnpj_destinatario: soDigitos(n.cnpjDestinatario) || null, nome_destinatario: n.nomeDestinatario || null,
          data_emissao: n.dhEmi || null, competencia: n.competencia, valor_total: n.valor,
          tipo_operacao: n.tpNF, situacao_nfe: '1', situacao_xml: 'completo', schema_xml: 'procNFe',
          protocolo: n.protocolo, xml: n.xml, status_captura: 'capturado', origem_xml: 'importado', atualizado_em: agora,
        })
        if (n.competencia) comps.add(n.competencia)
      }
      for (let i = 0; i < novos.length; i += 100) {
        const lote = novos.slice(i, i + 100)
        const { error } = await supabase.from('documentos_fiscais').insert(lote)
        if (error) throw new Error(error.message)
        for (const l of lote) l.papel === 'emitente' ? res.saidas++ : res.entradas++
      }
      const linhas = [`XMLs lidos: ${lidos.length}`]
      if (res.saidas) linhas.push(`✅ ${res.saidas} nota(s) de SAÍDA com XML`)
      if (res.entradas) linhas.push(`✅ ${res.entradas} nota(s) de ENTRADA com XML`)
      if (res.jaTinha) linhas.push(`• ${res.jaTinha} já estavam completas no sistema`)
      if (res.outros) linhas.push(`• ${res.outros} não são deste cliente (CNPJ diferente) — ignoradas`)
      if (res.semProtocolo) linhas.push(`• ${res.semProtocolo} sem protocolo de autorização — ignoradas`)
      if (res.invalidos) linhas.push(`• ${res.invalidos} arquivo(s) que não são NF-e (eventos ou inválidos) — ignorados`)
      alert(linhas.join('\n'))
      if (comps.size === 1 && [...comps][0] !== competencia) setCompetencia([...comps][0])
      else carregarDados()
    } catch (e) {
      alert(`Erro ao importar XMLs: ${e.message}`)
    } finally {
      setImportando(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  async function lerXmls(papel = 'destinatario') {
    const out = []
    for (let de = 0; ; de += 200) {
      const { data, error } = await supabase.from('documentos_fiscais').select('chave_acesso, xml')
        .eq('cliente_id', clienteId).eq('competencia', competencia).eq('situacao_xml', 'completo').eq('papel', papel)
        .order('data_emissao').range(de, de + 199)
      if (error) throw new Error(error.message)
      out.push(...(data || []))
      if (!data || data.length < 200) break
    }
    return out
  }

  function abasRelatorio() {
    const ent = [['Emissão', 'Número', 'Série', 'Emitente', 'CNPJ emitente', 'Valor', 'Situação', 'XML', 'Chave de acesso']]
    for (const d of entradas) {
      ent.push([dataBR(d.data_emissao), d.numero, d.serie, d.nome_emitente, fmtDoc(d.cnpj_emitente), num2(d.valor_total),
        SITUACAO[d.situacao_nfe]?.label || 'Autorizada', d.situacao_xml === 'completo' ? 'Completo' : 'Só resumo', d.chave_acesso])
    }
    const sai = [['Emissão', 'Número', 'Destinatário', 'CNPJ/CPF', 'UF', 'Valor', 'Situação', 'Operação', 'XML', 'Chave de acesso']]
    for (const d of emitidas) {
      sai.push([dataBR(d.data_emissao), d.numero, d.nome_contraparte, fmtDoc(d.cnpj_contraparte), d.uf, num2(d.valor), d.situacao, d.tipo_operacao, d.temXml ? 'Sim' : 'Não', d.chave_acesso])
    }
    const conf = [['Emissão', 'Número', 'Emitente', 'Valor portal', 'Valor sistema', 'Situação portal', 'Situação sistema', 'Resultado', 'Chave de acesso']]
    for (const r of conferencia) {
      conf.push([dataBR(r.data_emissao), r.numero, r.emitente, r.valor_portal != null ? num2(r.valor_portal) : '', r.valor_sistema != null ? num2(r.valor_sistema) : '',
        r.situacao_portal, r.situacao_sistema, CONF[r.status]?.label || r.status, r.chave_acesso])
    }
    const imp = [['Tipo', 'Competência', 'CFOP', 'Notas', 'Mercadorias', 'BC ICMS', 'ICMS destacado', 'ICMS-ST', 'IPI', 'PIS', 'COFINS']]
    for (const [tipo, lista] of [['Entrada (crédito)', cfops], ['Saída (débito)', cfopsSaida]]) {
      for (const c of lista) {
        imp.push([tipo, fmtComp(c.competencia), c.cfop, Number(c.notas) || 0, num2(c.valor_mercadorias), num2(c.bc_icms), num2(c.icms_destacado), num2(c.icms_st), num2(c.ipi), num2(c.pis), num2(c.cofins)])
      }
    }
    const { ent: e, sai: s, divergencias, totalConf } = painel
    const resumo = [
      ['Item', 'Valor'],
      ['Cliente', `${clienteAtual?.nome || ''} — ${fmtDoc(clienteAtual?.cert?.cnpj)}`],
      ['Competência', competencia ? fmtComp(competencia) : 'Todas'],
      ['Entradas — notas válidas', e.validas],
      ['Entradas — valor', num2(e.valor)],
      ['Entradas — canceladas', e.canceladas],
      ['Entradas — com XML completo', e.completo],
      ['Entradas — só resumo (sem XML)', e.resumo],
      ['Saídas — notas válidas', emitidas.length ? s.validas : 'não importado'],
      ['Saídas — valor', emitidas.length ? num2(s.valor) : ''],
      ['Saídas — canceladas', emitidas.length ? s.canceladas : ''],
      ['Saídas — com XML', emitidas.length ? s.comXml : ''],
      ['Notas de entrada própria (emitidas pelo cliente)', emitidas.length ? `${s.entradasProprias} — ${num2(s.valorEntradasProprias)}` : ''],
      ['Conferência com o portal', totalConf ? (divergencias ? `${divergencias} ocorrência(s)` : 'Tudo confere') : 'relatório não importado'],
      ['Gerado em', new Date().toLocaleString('pt-BR', { timeZone: 'America/Bahia' })],
    ]
    return [
      { nome: 'Resumo', linhas: resumo },
      { nome: 'Entradas', linhas: ent },
      { nome: 'Saídas', linhas: sai },
      { nome: 'Conferência', linhas: conf },
      { nome: 'Impostos por CFOP', linhas: imp },
    ]
  }

  async function baixarPacote() {
    if (!competencia) { alert('Escolha uma competência para gerar o pacote do mês.'); return }
    setGerando(true)
    try {
      const { default: JSZip } = await import('jszip')
      const base = nomeArquivo(`${clienteAtual?.nome || 'Cliente'} - ${competencia.slice(5, 7)}-${competencia.slice(0, 4)}`)
      const zip = new JSZip()
      const xmls = await lerXmls('destinatario')
      const pasta = zip.folder('XML Entradas')
      for (const x of xmls) if (x.xml) pasta.file(`NFe${x.chave_acesso}-procNFe.xml`, x.xml)
      const xmlsSaida = await lerXmls('emitente')
      if (xmlsSaida.length) {
        const ps = zip.folder('XML Saidas')
        for (const x of xmlsSaida) if (x.xml) ps.file(`NFe${x.chave_acesso}-procNFe.xml`, x.xml)
      }
      zip.file(`Relatorio ${base}.xlsx`, await gerarXlsx(abasRelatorio()))
      const blob = await zip.generateAsync({ type: 'blob' })
      const ok = await salvarComEscolha(blob, `${base}.zip`, { descricao: 'Pacote ZIP', mime: 'application/zip', extensao: '.zip' })
      if (ok) {
        const falta = painel.ent.resumo
        alert(`Pacote gerado: ${xmls.length} XML(s) de entrada, ${xmlsSaida.length} de saída + relatório em Excel.` +
          (falta ? `\n\nAtenção: ${falta} nota(s) válida(s) estão só com resumo (sem XML) — estão listadas no relatório.` : ''))
      }
    } catch (e) {
      alert(`Erro ao gerar o pacote: ${e.message}`)
    } finally {
      setGerando(false)
    }
  }

  async function baixarPlanilha() {
    const base = nomeArquivo(`${clienteAtual?.nome || 'Cliente'} - ${competencia ? `${competencia.slice(5, 7)}-${competencia.slice(0, 4)}` : 'todas'}`)
    await salvarComEscolha(await gerarXlsx(abasRelatorio()), `Relatorio ${base}.xlsx`,
      { descricao: 'Planilha Excel', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', extensao: '.xlsx' })
  }

  function imprimir() {
    const { ent: e, sai: s, divergencias, totalConf } = painel
    const h = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    const linhas = (cab, rows) => `<table><thead><tr>${cab.map((c) => `<th>${h(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((v) => `<td>${h(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Relatório fiscal</title><style>
      body{font-family:Calibri,Arial,sans-serif;font-size:11px;color:#222;margin:24px}
      h1{font-size:18px;color:#1F3B57;margin:0}h2{font-size:13px;color:#9C7A29;margin:18px 0 6px}
      .sub{color:#595959;margin:2px 0 12px}.cards{display:flex;gap:10px}.c{border:1px solid #ccd;border-radius:6px;padding:8px 10px;flex:1}
      table{border-collapse:collapse;width:100%}th{background:#1F3B57;color:#fff;text-align:left;padding:4px}td{border-bottom:1px solid #e4e8ee;padding:3px 4px}
      td:nth-child(n+4){white-space:nowrap}@page{size:A4 landscape;margin:12mm}</style></head><body>
      <h1>CARSANT Contabilidade — Relatório Fiscal</h1>
      <div class="sub">${h(clienteAtual?.nome || '')} — ${h(fmtDoc(clienteAtual?.cert?.cnpj))} · Competência ${competencia ? fmtComp(competencia) : 'todas'} · gerado em ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Bahia' })}</div>
      <div class="cards">
        <div class="c"><b>Entradas</b><br>${e.validas} notas · ${brl(e.valor)}<br>${e.canceladas} canceladas · ${e.completo} com XML · ${e.resumo} só resumo</div>
        <div class="c"><b>Saídas</b><br>${emitidas.length ? `${s.validas} notas · ${brl(s.valor)}<br>${s.canceladas} canceladas` : 'relatório não importado'}</div>
        <div class="c"><b>Conferência com o portal</b><br>${totalConf ? (divergencias ? `${divergencias} ocorrência(s) para conferir` : 'Tudo confere') : 'relatório não importado'}</div>
      </div>
      <h2>Notas de entrada</h2>${linhas(['Emissão', 'Número', 'Emitente', 'CNPJ', 'Valor', 'Situação', 'XML'], entradas.map((d) => [dataBR(d.data_emissao), d.numero, d.nome_emitente, fmtDoc(d.cnpj_emitente), brl(d.valor_total), SITUACAO[d.situacao_nfe]?.label || 'Autorizada', d.situacao_xml === 'completo' ? 'Completo' : 'Resumo']))}
      ${emitidas.length ? `<h2>Notas emitidas (saídas)</h2>${linhas(['Emissão', 'Número', 'Destinatário', 'CNPJ/CPF', 'Valor', 'Situação', 'Operação'], emitidas.map((d) => [dataBR(d.data_emissao), d.numero, d.nome_contraparte, fmtDoc(d.cnpj_contraparte), brl(d.valor), d.situacao, d.tipo_operacao]))}` : ''}
      ${cfops.length ? `<h2>Impostos por CFOP (entradas com XML)</h2>${linhas(['Competência', 'CFOP', 'Notas', 'Mercadorias', 'BC ICMS', 'ICMS', 'ICMS-ST', 'IPI', 'PIS', 'COFINS'], cfops.map((c) => [fmtComp(c.competencia), c.cfop, c.notas, brl(c.valor_mercadorias), brl(c.bc_icms), brl(c.icms_destacado), brl(c.icms_st), brl(c.ipi), brl(c.pis), brl(c.cofins)]))}` : ''}
      <script>window.onload=()=>setTimeout(()=>window.print(),300)</script></body></html>`
    const w = window.open('', '_blank')
    if (!w) { alert('Permita pop-ups para imprimir o relatório.'); return }
    w.document.write(html)
    w.document.close()
  }

  async function verNota(doc) {
    if (!doc?.id) { alert('XML desta nota ainda não está no sistema. Importe o XML (ou o ZIP de XMLs) para visualizar.'); return }
    // abre a janela já (evita bloqueio de pop-up) e preenche quando o XML chegar
    const janela = window.open('', '_blank')
    if (janela) janela.document.write('<p style="font-family:Arial;padding:20px">Carregando a nota...</p>')
    const { data, error } = await supabase.from('documentos_fiscais').select('xml').eq('id', doc.id).single()
    if (error || !data?.xml) { janela?.close(); alert('XML não disponível.'); return }
    try { janela?.document.open(); abrirDanfe(data.xml, janela) } catch (e) { janela?.close(); alert(e.message) }
  }

  async function baixarXml(doc) {
    const { data, error } = await supabase.from('documentos_fiscais').select('xml').eq('id', doc.id).single()
    if (error || !data?.xml) { alert('XML não disponível.'); return }
    const prefixo = doc.situacao_xml === 'completo' ? 'NFe' : 'resumo-NFe'
    await salvarComEscolha(new Blob([data.xml], { type: 'application/xml' }), `${prefixo}${doc.chave_acesso}.xml`)
  }

  // ---------- Tela ----------
  if (!loading && !clientes.length) {
    return (
      <div className="p-6 max-w-7xl mx-auto">
        <h1 className="text-2xl font-bold text-gray-800">🧾 Documentos Fiscais</h1>
        <p className="text-sm text-gray-500 mt-2">Nenhum cliente com certificado cadastrado para captura.</p>
      </div>
    )
  }

  const { ent, sai, conf, totalConf, divergencias } = painel
  const ultImpEmit = importacoes.find((i) => i.tipo === 'emitidas')
  const ultImpDest = importacoes.find((i) => i.tipo === 'destinadas')

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-5 relative"
      onDragOver={(e) => { e.preventDefault(); setArrastando(true) }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setArrastando(false) }}
      onDrop={(e) => { e.preventDefault(); setArrastando(false); importar(e.dataTransfer.files) }}>
      {buscaChave && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => !buscaChave.rodando && setBuscaChave(null)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-xl max-h-[90vh] overflow-y-auto p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="font-semibold text-gray-800">Buscar nota pela chave de acesso</div>
            <p className="text-sm text-gray-600">Usa o certificado da CARSANT. Atenção: a SEFAZ só entrega por chave para emitente ou destinatário — notas em que a CARSANT aparece apenas como autorizada (autXML) chegam pela captura automática (3x ao dia, 1 a 2 horas após a emissão), não por aqui. Só NF-e modelo 55. Até 20 chaves por vez.</p>
            <textarea value={buscaChave.texto} onChange={(e) => setBuscaChave((b) => ({ ...b, texto: e.target.value }))} rows={4}
              placeholder="Uma chave por linha (44 números; espaços são ignorados)" className="w-full border border-gray-200 rounded-lg p-2 text-sm font-mono" />
            {buscaChave.resultado?.erro && <div className="text-sm text-red-600">{buscaChave.resultado.erro}</div>}
            {buscaChave.resultado?.resultados && (
              <div className="text-sm space-y-1">
                {buscaChave.resultado.resultados.map((r) => (
                  <div key={r.chave} className={r.completos ? 'text-green-700' : r.erro ? 'text-red-600' : 'text-amber-700'}>
                    …{r.chave.slice(-12)}: {r.erro ? r.erro : r.completos ? `XML completo recebido (${r.completos})` : `${r.xMotivo || 'sem documento'} (${r.cStat || '-'})`}
                  </div>
                ))}
                {buscaChave.resultado.na_fila > 0 && <div className="text-gray-600">{buscaChave.resultado.na_fila} nota(s) de CNPJ ainda não cadastrado ficaram na fila de espera.</div>}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button onClick={() => setBuscaChave(null)} disabled={buscaChave.rodando} className="border border-gray-200 hover:bg-gray-50 text-sm px-3 py-2 rounded-lg">Fechar</button>
              <button onClick={buscarPorChave} disabled={buscaChave.rodando} className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50">
                {buscaChave.rodando ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />} Buscar na SEFAZ
              </button>
            </div>
          </div>
        </div>
      )}

      {arrastando && (
        <div className="absolute inset-0 z-20 bg-brand-50/90 border-4 border-dashed border-brand-400 rounded-xl flex items-center justify-center pointer-events-none">
          <div className="text-center text-brand-700">
            <Upload className="w-10 h-10 mx-auto" />
            <div className="font-semibold mt-2">Solte aqui os relatórios do portal (.csv) ou os XMLs das notas (.xml ou .zip)</div>
          </div>
        </div>
      )}

      {/* Cabeçalho */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-800">🧾 Documentos Fiscais</h1>
          <p className="text-sm text-gray-500 mt-1">Entradas capturadas da SEFAZ 3x ao dia · saídas e conferência pelos relatórios do portal SEFAZ-BA.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={capturarAgora} disabled={capturando || !clienteAtual?.temCertificado}
            title={clienteAtual?.temCertificado ? 'Buscar agora as notas na SEFAZ com o certificado deste cliente' : 'Cliente sem certificado próprio — as notas chegam pela captura do escritório (autXML)'}
            className="inline-flex items-center gap-2 border border-gray-200 hover:bg-gray-50 text-gray-700 text-sm font-medium px-3 py-2 rounded-lg disabled:opacity-50">
            {capturando ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />} Capturar agora
          </button>
          <button onClick={() => setBuscaChave({ texto: '' })}
            title="Baixar o XML pela chave de acesso com o certificado do escritório (notas com o CNPJ da CARSANT no autXML)"
            className="inline-flex items-center gap-2 border border-gray-200 hover:bg-gray-50 text-gray-700 text-sm font-medium px-3 py-2 rounded-lg">
            <KeySquare className="w-4 h-4" /> Buscar por chave
          </button>
          <input ref={inputRef} type="file" accept=".csv,.xml,.zip,text/csv,text/xml,application/zip" multiple className="hidden" onChange={(e) => importar(e.target.files)} />
          <button onClick={() => inputRef.current?.click()} disabled={importando || !clienteAtual}
            className="inline-flex items-center gap-2 border border-gray-200 hover:bg-gray-50 text-gray-700 text-sm font-medium px-3 py-2 rounded-lg disabled:opacity-50">
            {importando ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />} Importar relatórios ou XMLs
          </button>
          <button onClick={baixarPacote} disabled={gerando || !competencia}
            title={competencia ? 'XMLs das entradas + relatório em Excel, em um arquivo ZIP' : 'Escolha uma competência'}
            className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50">
            {gerando ? <Loader2 className="w-4 h-4 animate-spin" /> : <PackageOpen className="w-4 h-4" />} Pacote do mês (ZIP)
          </button>
        </div>
      </div>

      {/* Filtros principais */}
      <div className="flex flex-wrap gap-3 items-end">
        <label className="text-sm">
          <span className="block text-gray-600 mb-1">Cliente</span>
          <select value={clienteId} onChange={(e) => { setClienteId(e.target.value); setCompetencia('') }}
            className="border border-gray-200 rounded-lg px-3 py-2 text-sm min-w-[280px]">
            {clientes.map((c) => <option key={c.id} value={c.id}>{c.nome} — {fmtDoc(c.cert?.cnpj)}</option>)}
          </select>
        </label>
        <label className="text-sm">
          <span className="block text-gray-600 mb-1">Competência</span>
          <select value={competencia} onChange={(e) => setCompetencia(e.target.value)} className="border border-gray-200 rounded-lg px-3 py-2 text-sm">
            <option value="">Todas</option>
            {competencias.map((c) => <option key={c} value={c}>{fmtComp(c)}</option>)}
          </select>
        </label>
        <div className="flex-1" />
        <button onClick={baixarPlanilha} className="inline-flex items-center gap-1.5 text-sm text-gray-600 hover:text-gray-800 px-2 py-2">
          <FileSpreadsheet className="w-4 h-4" /> Planilha Excel
        </button>
        <button onClick={imprimir} className="inline-flex items-center gap-1.5 text-sm text-gray-600 hover:text-gray-800 px-2 py-2">
          <Printer className="w-4 h-4" /> Imprimir / PDF
        </button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center h-40"><Loader2 className="w-8 h-8 animate-spin text-brand-600" /></div>
      ) : (
        <>
          {/* Painel do mês */}
          <div className="flex flex-wrap gap-3">
            <Card icone={ArrowDownToLine} titulo="Entradas (SEFAZ)" cor="text-blue-700" onClick={() => setAba('entradas')} ativo={aba === 'entradas'}>
              <div className="text-lg font-semibold text-gray-800">{brl(ent.valor)}</div>
              <div>{ent.validas} notas válidas{ent.canceladas ? ` · ${ent.canceladas} canceladas` : ''}</div>
              <div className={ent.resumo ? 'text-amber-700' : 'text-green-700'}>XML completo: {ent.completo} de {ent.validas}</div>
            </Card>
            <Card icone={ArrowUpFromLine} titulo="Saídas" cor="text-purple-700" onClick={() => setAba('saidas')} ativo={aba === 'saidas'}>
              {emitidas.length ? (
                <>
                  <div className="text-lg font-semibold text-gray-800">{brl(sai.valor)}</div>
                  <div>{sai.validas} notas válidas{sai.canceladas ? ` · ${sai.canceladas} canceladas` : ''}</div>
                  {sai.entradasProprias > 0 && <div className="text-xs text-gray-500">+ {sai.entradasProprias} nota(s) de entrada própria ({brl(sai.valorEntradasProprias)})</div>}
                  <div className={sai.comXml < sai.validas ? 'text-amber-700' : 'text-green-700'}>XML: {sai.comXml} de {sai.validas}</div>
                </>
              ) : (
                <div className="text-amber-700">Falta importar o relatório de <b>emitidas</b> (rpt_cons_emit.csv) ou os XMLs de saída.</div>
              )}
              {ultImpEmit && <div className="text-xs text-gray-500">relatório importado em {dataBR(ultImpEmit.importado_em)}</div>}
            </Card>
            <Card icone={ShieldCheck} titulo="Conferência com o portal" cor={totalConf && !divergencias ? 'text-green-700' : 'text-amber-700'}
              onClick={() => setAba('conferencia')} ativo={aba === 'conferencia'}>
              {totalConf ? (
                divergencias ? (
                  <>
                    <div className="text-lg font-semibold text-amber-700">{divergencias} ocorrência(s)</div>
                    <div>{conf.ok || 0} de {totalConf} notas conferem</div>
                  </>
                ) : (
                  <>
                    <div className="text-lg font-semibold text-green-700 flex items-center gap-1"><CheckCircle2 className="w-5 h-5" /> Tudo confere</div>
                    <div>{totalConf} notas do portal = sistema</div>
                  </>
                )
              ) : (
                <div className="text-amber-700">Falta importar o relatório de <b>destinadas</b> (rpt_cons_dest.csv).</div>
              )}
              {ultImpDest && <div className="text-xs text-gray-500">importado em {dataBR(ultImpDest.importado_em)}</div>}
            </Card>
          </div>

          {/* Histórico mensal (quando "Todas") */}
          {!competencia && historico.length > 0 && (
            <div className="card overflow-x-auto">
              <div className="px-4 pt-3 text-sm font-medium text-gray-700">Mês a mês — clique para abrir a competência</div>
              <table className="w-full text-sm mt-1">
                <thead>
                  <tr className="border-b border-gray-100 text-gray-700">
                    <th className="text-left px-4 py-2 font-semibold">Competência</th>
                    <th className="text-right px-3 py-2 font-semibold">Entradas</th>
                    <th className="text-right px-3 py-2 font-semibold">Valor entradas</th>
                    <th className="text-right px-3 py-2 font-semibold">Sem XML</th>
                    <th className="text-right px-3 py-2 font-semibold">Saídas</th>
                    <th className="text-right px-4 py-2 font-semibold">Valor saídas</th>
                  </tr>
                </thead>
                <tbody>
                  {historico.map((h) => (
                    <tr key={h.competencia} onClick={() => setCompetencia(h.competencia)} className="border-b border-gray-50 hover:bg-gray-50 cursor-pointer">
                      <td className="px-4 py-2 font-medium text-gray-800">{fmtComp(h.competencia)}</td>
                      <td className="px-3 py-2 text-right">{h.entNotas}</td>
                      <td className="px-3 py-2 text-right">{brl(h.entValor)}</td>
                      <td className="px-3 py-2 text-right text-amber-700">{h.entResumo || ''}</td>
                      <td className="px-3 py-2 text-right">{h.saiImportado ? h.saiNotas : <span className="text-xs text-gray-400">não importado</span>}</td>
                      <td className="px-4 py-2 text-right">{h.saiImportado ? brl(h.saiValor) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Abas */}
          <div className="flex flex-wrap items-center gap-2 border-b border-gray-200">
            {[
              ['entradas', `Entradas (${entradasFiltradas.length})`],
              ['saidas', `Saídas (${emitidasFiltradas.length})`],
              ['conferencia', `Conferência${totalConf ? (divergencias ? ` (${divergencias})` : ' ✓') : ''}`],
              ['impostos', 'Impostos por CFOP'],
            ].map(([id, label]) => (
              <button key={id} onClick={() => setAba(id)}
                className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px ${aba === id ? 'border-brand-600 text-brand-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
                {label}
              </button>
            ))}
            <div className="flex-1" />
            {(aba === 'entradas' || aba === 'saidas') && (
              <div className="flex gap-2 pb-1">
                {aba === 'entradas' && (
                  <select value={situacao} onChange={(e) => setSituacao(e.target.value)} className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm">
                    <option value="validas">Válidas</option>
                    <option value="todas">Todas</option>
                    <option value="resumo">Sem XML (só resumo)</option>
                    <option value="canceladas">Canceladas</option>
                  </select>
                )}
                <div className="relative">
                  <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input type="text" placeholder="Nome, CNPJ, número ou chave" value={busca} onChange={(e) => setBusca(e.target.value)}
                    className="border border-gray-200 rounded-lg pl-8 pr-3 py-1.5 text-sm w-60 focus:outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
              </div>
            )}
            {aba === 'conferencia' && totalConf > 0 && (
              <label className="text-sm text-gray-600 inline-flex items-center gap-2 pb-1">
                <input type="checkbox" checked={mostrarOk} onChange={(e) => setMostrarOk(e.target.checked)} /> mostrar as que conferem
              </label>
            )}
          </div>

          {aba === 'entradas' && (
            <div className="card overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-100 text-gray-700">
                    <th className="text-left px-4 py-2.5 font-semibold">Emissão</th>
                    <th className="text-left px-3 py-2.5 font-semibold">Número</th>
                    <th className="text-left px-3 py-2.5 font-semibold">Emitente</th>
                    <th className="text-right px-3 py-2.5 font-semibold">Valor</th>
                    <th className="text-center px-3 py-2.5 font-semibold">Situação</th>
                    <th className="text-center px-3 py-2.5 font-semibold">Nota</th>
                  </tr>
                </thead>
                <tbody>
                  {entradasFiltradas.map((d) => {
                    const s = SITUACAO[d.situacao_nfe] || SITUACAO['1']
                    return (
                      <tr key={d.id} className="border-b border-gray-50 hover:bg-gray-50">
                        <td className="px-4 py-2 whitespace-nowrap">{dataBR(d.data_emissao)}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{d.numero}{d.serie ? `/${d.serie}` : ''}</td>
                        <td className="px-3 py-2">
                          <div className="font-medium text-gray-800">{d.nome_emitente}</div>
                          <div className="text-xs text-gray-500">{fmtDoc(d.cnpj_emitente)}</div>
                        </td>
                        <td className={`px-3 py-2 text-right whitespace-nowrap ${d.situacao_nfe === '3' ? 'line-through text-gray-400' : ''}`}>{brl(d.valor_total)}</td>
                        <td className="px-3 py-2 text-center"><span className={`text-xs px-2 py-0.5 rounded-full border ${s.cor}`}>{s.label}</span></td>
                        <td className="px-3 py-2 text-center whitespace-nowrap">
                          {d.situacao_xml === 'completo' && (
                            <button onClick={() => verNota(d)} title="Visualizar a nota (DANFE) — imprimir ou salvar em PDF"
                              className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100 mr-1">
                              <Eye className="w-3 h-3" /> Ver
                            </button>
                          )}
                          <button onClick={() => baixarXml(d)} title={d.situacao_xml === 'completo' ? 'Baixar XML completo' : 'Baixar resumo (XML completo ainda não disponível)'}
                            className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border ${d.situacao_xml === 'completo' ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
                            {d.situacao_xml === 'completo' ? <FileCode2 className="w-3 h-3" /> : <Download className="w-3 h-3" />}
                            {d.situacao_xml === 'completo' ? 'Completo' : 'Resumo'}
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                  {!entradasFiltradas.length && <tr><td colSpan={6} className="px-4 py-8 text-center text-gray-500">Nenhuma nota com esses filtros.</td></tr>}
                </tbody>
              </table>
            </div>
          )}

          {aba === 'saidas' && (
            <div className="card overflow-x-auto">
              {!emitidas.length ? (
                <div className="p-8 text-center text-sm text-gray-500">
                  No portal NFENC, faça a <b>Consulta de Emitente</b> do período, clique em <b>Gerar Planilha</b> e importe o arquivo
                  <b> rpt_cons_emit.csv</b> — ou importe os <b>XMLs de saída</b> (soltos ou em .zip) enviados pelo cliente/sistema emissor.
                  Use o botão “Importar relatórios ou XMLs” ou arraste os arquivos para esta tela.
                </div>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-100 text-gray-700">
                      <th className="text-left px-4 py-2.5 font-semibold">Emissão</th>
                      <th className="text-left px-3 py-2.5 font-semibold">Número</th>
                      <th className="text-left px-3 py-2.5 font-semibold">Destinatário</th>
                      <th className="text-center px-3 py-2.5 font-semibold">UF</th>
                      <th className="text-right px-3 py-2.5 font-semibold">Valor</th>
                      <th className="text-center px-3 py-2.5 font-semibold">Situação</th>
                      <th className="text-center px-3 py-2.5 font-semibold">Operação</th>
                      <th className="text-center px-4 py-2.5 font-semibold">Nota</th>
                    </tr>
                  </thead>
                  <tbody>
                    {emitidasFiltradas.map((d) => {
                      const canc = ehCancelada(d.situacao)
                      return (
                        <tr key={d.id} className="border-b border-gray-50 hover:bg-gray-50">
                          <td className="px-4 py-2 whitespace-nowrap">{dataBR(d.data_emissao)}</td>
                          <td className="px-3 py-2">{d.numero}</td>
                          <td className="px-3 py-2">
                            <div className="font-medium text-gray-800">{d.nome_contraparte}</div>
                            <div className="text-xs text-gray-500">{fmtDoc(d.cnpj_contraparte)}</div>
                          </td>
                          <td className="px-3 py-2 text-center">{d.uf}</td>
                          <td className={`px-3 py-2 text-right whitespace-nowrap ${canc ? 'line-through text-gray-400' : ''}`}>{brl(d.valor)}</td>
                          <td className="px-3 py-2 text-center">
                            <span className={`text-xs px-2 py-0.5 rounded-full border ${canc ? 'bg-red-50 text-red-700 border-red-200' : 'bg-green-50 text-green-700 border-green-200'}`}>{d.situacao}</span>
                          </td>
                          <td className="px-3 py-2 text-center text-xs text-gray-600">{d.tipo_operacao}</td>
                          <td className="px-4 py-2 text-center whitespace-nowrap">
                            {d.temXml ? (
                              <>
                                <button onClick={() => verNota({ id: d.docId })} title="Visualizar a nota (DANFE) — imprimir ou salvar em PDF"
                                  className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100 mr-1">
                                  <Eye className="w-3 h-3" /> Ver
                                </button>
                                <button onClick={() => baixarXml({ id: d.docId, chave_acesso: d.chave_acesso, situacao_xml: 'completo' })} title="Baixar o XML"
                                  className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border bg-blue-50 text-blue-700 border-blue-200">
                                  <FileCode2 className="w-3 h-3" /> XML
                                </button>
                              </>
                            ) : (
                              <span className="text-xs text-gray-400" title="Importe o XML desta nota para visualizar">sem XML</span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {aba === 'conferencia' && (
            !totalConf ? (
              <div className="card p-8 text-center text-sm text-gray-500">
                No portal NFENC, faça a <b>Consulta Destinatário</b> do período, clique em <b>Gerar Planilha</b> e importe o arquivo
                <b> rpt_cons_dest.csv</b>. O sistema confere sozinho com as notas capturadas da SEFAZ.
              </div>
            ) : (
              <div className="space-y-2">
                <div className={`card p-4 flex items-center gap-3 ${divergencias ? '' : 'bg-green-50'}`}>
                  {divergencias ? <AlertTriangle className="w-6 h-6 text-amber-600" /> : <CheckCircle2 className="w-6 h-6 text-green-600" />}
                  <div className="text-sm">
                    <div className="font-medium text-gray-800">
                      {divergencias ? `${divergencias} ocorrência(s) para conferir` : 'Tudo confere: todas as notas do portal estão no sistema, com o mesmo valor e situação.'}
                    </div>
                    <div className="text-gray-600 flex flex-wrap gap-x-4">
                      {Object.entries(conf).map(([k, v]) => <span key={k}>{CONF[k]?.label || k}: <b>{v}</b></span>)}
                    </div>
                  </div>
                </div>
                {conferenciaVisivel.length > 0 && (
                  <div className="card overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-gray-100 text-gray-700">
                          <th className="text-left px-4 py-2.5 font-semibold">Emissão</th>
                          <th className="text-left px-3 py-2.5 font-semibold">Número</th>
                          <th className="text-left px-3 py-2.5 font-semibold">Emitente</th>
                          <th className="text-right px-3 py-2.5 font-semibold">Valor portal</th>
                          <th className="text-right px-3 py-2.5 font-semibold">Valor sistema</th>
                          <th className="text-center px-3 py-2.5 font-semibold">Portal / Sistema</th>
                          <th className="text-center px-4 py-2.5 font-semibold">Resultado</th>
                        </tr>
                      </thead>
                      <tbody>
                        {conferenciaVisivel.map((r) => {
                          const s = CONF[r.status] || CONF.ok
                          return (
                            <tr key={r.chave_acesso} className="border-b border-gray-50 hover:bg-gray-50">
                              <td className="px-4 py-2 whitespace-nowrap">{dataBR(r.data_emissao)}</td>
                              <td className="px-3 py-2">{r.numero}</td>
                              <td className="px-3 py-2"><div className="font-medium text-gray-800">{r.emitente}</div></td>
                              <td className="px-3 py-2 text-right whitespace-nowrap">{r.valor_portal != null ? brl(r.valor_portal) : '—'}</td>
                              <td className="px-3 py-2 text-right whitespace-nowrap">{r.valor_sistema != null ? brl(r.valor_sistema) : '—'}</td>
                              <td className="px-3 py-2 text-center text-xs text-gray-600">{r.situacao_portal || '—'} / {r.situacao_sistema || '—'}</td>
                              <td className="px-4 py-2 text-center"><span className={`text-xs px-2 py-0.5 rounded-full border ${s.cor}`}>{s.label}</span></td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                <p className="text-xs text-gray-500">“Não está no portal” pode ocorrer quando o período consultado no portal (por data de autorização) não cobre o mês inteiro de emissão.</p>
              </div>
            )
          )}

          {aba === 'impostos' && (
            <div className="space-y-4">
              <TabelaCfop titulo="Entradas — créditos (ICMS destacado nas notas recebidas)" linhas={cfops}
                vazio="Ainda não há notas de entrada com XML completo nesta competência." />
              <TabelaCfop titulo="Saídas — débitos (ICMS destacado nas notas emitidas)" linhas={cfopsSaida}
                vazio="Importe os XMLs de saída para ver os débitos por CFOP." />
              <p className="text-xs text-gray-500">Valores destacados nos XMLs. O crédito e o débito efetivos dependem do regime tributário e da operação.</p>
            </div>
          )}
        </>
      )}
    </div>
  )
}
