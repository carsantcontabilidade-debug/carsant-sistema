import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { Loader2, Upload, FileSpreadsheet, CheckCircle2, AlertTriangle } from 'lucide-react'

// Relatórios do portal NFENC (SEFAZ-BA): importação dos CSV "rpt_cons_emit" (notas emitidas)
// e "rpt_cons_dest" (notas destinadas), notas de saída por competência e conferência
// das destinadas com as notas capturadas pela Distribuição DF-e.

const brl = (v) => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const dataBR = (d) => (d ? new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Bahia' }) : '')
const fmtComp = (c) => (c ? `${c.slice(5, 7)}/${c.slice(0, 4)}` : '')
const fmtDoc = (c) => {
  if (!c) return ''
  if (c.length === 14) return c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
  if (c.length === 11) return c.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')
  return c
}

const STATUS = {
  ok: { label: 'Confere', cor: 'bg-green-50 text-green-700 border-green-200' },
  falta_no_sistema: { label: 'Falta no sistema', cor: 'bg-red-50 text-red-700 border-red-200' },
  falta_no_portal: { label: 'Não está no portal', cor: 'bg-amber-50 text-amber-700 border-amber-200' },
  valor_divergente: { label: 'Valor divergente', cor: 'bg-red-50 text-red-700 border-red-200' },
  situacao_divergente: { label: 'Situação divergente', cor: 'bg-amber-50 text-amber-700 border-amber-200' },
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

// "03/11/2026 14:35:00" -> ISO com fuso da Bahia
function dataPortal(s) {
  const m = String(s || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/)
  if (!m) return null
  return `${m[3]}-${m[2]}-${m[1]}T${m[4] || '00'}:${m[5] || '00'}:${m[6] || '00'}-03:00`
}
const valorPortal = (s) => Number(String(s || '').trim().replace(/\./g, '').replace(',', '.')) || 0
const soDigitos = (s) => String(s || '').replace(/\D/g, '')

// Lê o CSV do portal (latin1, separador ';') e devolve { tipo, linhas }
export function lerCsvPortal(texto) {
  const linhas = texto.split(/\r?\n/).filter((l) => l.trim())
  if (!linhas.length) throw new Error('Arquivo vazio.')
  const cab = linhas[0].split(';').map((c) => c.trim().toLowerCase())
  let tipo
  if (cab.some((c) => c.includes('destinatario'))) tipo = 'emitidas'
  else if (cab.some((c) => c.includes('emitente'))) tipo = 'destinadas'
  else throw new Error('Não parece um relatório do portal NFENC (consulta de emitente ou destinatário).')
  const idx = (trecho) => cab.findIndex((c) => c.includes(trecho))
  const iNum = idx('numero'), iDoc = idx('cnpj/cpf'), iNome = idx('razao'), iEmi = idx('emissao'), iAut = idx('autoriza'),
    iVal = idx('valor'), iChave = idx('chave'), iUf = idx('uf'), iSit = idx('situacao'), iOp = idx('tipo operacao')
  const out = []
  for (const l of linhas.slice(1)) {
    const c = l.split(';')
    const chave = soDigitos(c[iChave])
    if (chave.length !== 44) continue
    const emissao = dataPortal(c[iEmi])
    out.push({
      chave_acesso: chave,
      numero: String(c[iNum] || '').trim().replace(/\./g, '').replace(/^0+/, '') || null,
      cnpj_contraparte: soDigitos(c[iDoc]) || null,
      nome_contraparte: String(c[iNome] || '').trim() || null,
      data_emissao: emissao,
      data_autorizacao: dataPortal(c[iAut]),
      competencia: emissao ? emissao.slice(0, 7) : null,
      valor: valorPortal(c[iVal]),
      uf: String(c[iUf] || '').trim() || null,
      situacao: String(c[iSit] || '').trim() || null,
      tipo_operacao: String(c[iOp] || '').trim() || null,
    })
  }
  if (!out.length) throw new Error('Nenhuma nota encontrada no arquivo.')
  return { tipo, linhas: out }
}

export default function PortalSefaz({ cliente, competencia, modo, onImportado }) {
  const [emitidas, setEmitidas] = useState([])
  const [resumoSaidas, setResumoSaidas] = useState([])
  const [conferencia, setConferencia] = useState([])
  const [importacoes, setImportacoes] = useState([])
  const [loading, setLoading] = useState(true)
  const [importando, setImportando] = useState(false)
  const [mostrarOk, setMostrarOk] = useState(false)
  const inputRef = useRef(null)

  useEffect(() => { if (cliente?.id) carregar() }, [cliente?.id, competencia])

  async function carregar() {
    setLoading(true)
    let qe = supabase.from('portal_notas_sefaz').select('*').eq('cliente_id', cliente.id).eq('tipo', 'emitidas')
      .order('data_emissao', { ascending: false }).limit(5000)
    let qc = supabase.from('conferencia_portal_destinadas').select('*').eq('cliente_id', cliente.id).order('data_emissao', { ascending: false }).limit(5000)
    if (competencia) { qe = qe.eq('competencia', competencia); qc = qc.eq('competencia', competencia) }
    const [e, r, c, i] = await Promise.all([
      qe,
      supabase.from('relatorio_saidas_competencia').select('*').eq('cliente_id', cliente.id).order('competencia', { ascending: false }),
      qc,
      supabase.from('portal_importacoes').select('*').eq('cliente_id', cliente.id).order('importado_em', { ascending: false }).limit(10),
    ])
    setEmitidas(e.data || [])
    setResumoSaidas(r.data || [])
    setConferencia(c.data || [])
    setImportacoes(i.data || [])
    setLoading(false)
  }

  async function importar(files) {
    if (!files?.length || !cliente) return
    setImportando(true)
    const msgs = []
    try {
      const { data: { user } } = await supabase.auth.getUser()
      const cnpjCliente = soDigitos(cliente.cert?.cnpj || cliente.cnpj)
      for (const f of files) {
        try {
          const texto = new TextDecoder('windows-1252').decode(await f.arrayBuffer())
          const { tipo, linhas } = lerCsvPortal(texto)
          // Segurança: no relatório de emitidas, o CNPJ dentro da chave tem de ser o do cliente selecionado
          if (tipo === 'emitidas' && cnpjCliente) {
            const alheias = linhas.filter((l) => l.chave_acesso.slice(6, 20) !== cnpjCliente).length
            if (alheias === linhas.length) throw new Error(`as notas não foram emitidas pelo CNPJ ${fmtDoc(cnpjCliente)}. Confira o cliente selecionado.`)
          }
          const datas = linhas.map((l) => l.data_autorizacao || l.data_emissao).filter(Boolean).sort()
          const { data: imp, error: e1 } = await supabase.from('portal_importacoes').insert({
            cliente_id: cliente.id, tipo, arquivo_nome: f.name, total_linhas: linhas.length,
            periodo_de: datas[0]?.slice(0, 10) || null, periodo_ate: datas[datas.length - 1]?.slice(0, 10) || null,
            importado_por: user?.id || null,
          }).select('id').single()
          if (e1) throw new Error(e1.message)
          const agora = new Date().toISOString()
          for (let i = 0; i < linhas.length; i += 500) {
            const lote = linhas.slice(i, i + 500).map((l) => ({ ...l, cliente_id: cliente.id, tipo, importacao_id: imp.id, atualizado_em: agora }))
            const { error } = await supabase.from('portal_notas_sefaz').upsert(lote, { onConflict: 'cliente_id,tipo,chave_acesso' })
            if (error) throw new Error(error.message)
          }
          msgs.push(`✅ ${f.name}: ${linhas.length} notas ${tipo === 'emitidas' ? 'emitidas' : 'destinadas'} importadas.`)
        } catch (e) {
          msgs.push(`❌ ${f.name}: ${e.message}`)
        }
      }
    } finally {
      setImportando(false)
      if (inputRef.current) inputRef.current.value = ''
    }
    alert(msgs.join('\n'))
    carregar()
    onImportado?.()
  }

  const contagem = useMemo(() => {
    const c = {}
    for (const r of conferencia) c[r.status] = (c[r.status] || 0) + 1
    return c
  }, [conferencia])
  const divergencias = conferencia.filter((r) => mostrarOk || r.status !== 'ok')

  function exportarEmitidas() {
    const linhas = [['Emissão', 'Número', 'Destinatário', 'CNPJ/CPF', 'UF', 'Valor', 'Situação', 'Operação', 'Chave de acesso']]
    for (const d of emitidas) {
      linhas.push([dataBR(d.data_emissao), d.numero, d.nome_contraparte, fmtDoc(d.cnpj_contraparte), d.uf,
        String(Number(d.valor || 0).toFixed(2)).replace('.', ','), d.situacao, d.tipo_operacao, `'${d.chave_acesso}`])
    }
    const csv = linhas.map((l) => l.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n')
    baixarArquivo(`notas-emitidas-${cliente?.nome || 'cliente'}-${competencia || 'todas'}.csv`, '﻿' + csv, 'text/csv;charset=utf-8')
  }

  const barraImportar = (
    <div className="card p-4 flex flex-wrap items-center gap-3">
      <div className="flex-1 min-w-[260px] text-sm text-gray-600">
        <div className="font-medium text-gray-800">Relatórios do portal NFENC (SEFAZ-BA)</div>
        Importe os arquivos <b>rpt_cons_emit.csv</b> (notas emitidas) e <b>rpt_cons_dest.csv</b> (notas destinadas) gerados em
        “Gerar Planilha”. O sistema reconhece o tipo sozinho; reimportar o mesmo período apenas atualiza.
        {importacoes[0] && (
          <div className="text-xs text-gray-500 mt-1">
            Última importação: {importacoes[0].arquivo_nome} — {importacoes[0].total_linhas} notas em {new Date(importacoes[0].importado_em).toLocaleString('pt-BR', { timeZone: 'America/Bahia' })}
          </div>
        )}
      </div>
      <input ref={inputRef} type="file" accept=".csv,text/csv" multiple className="hidden" onChange={(e) => importar([...e.target.files])} />
      <button onClick={() => inputRef.current?.click()} disabled={importando}
        className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50">
        {importando ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
        Importar relatórios
      </button>
    </div>
  )

  if (loading) {
    return <div className="space-y-4">{barraImportar}<div className="flex items-center justify-center h-40"><Loader2 className="w-8 h-8 animate-spin text-brand-600" /></div></div>
  }

  if (modo === 'saidas') {
    const totalValidas = emitidas.filter((d) => !/cancel/i.test(d.situacao || '')).reduce((s, d) => s + Number(d.valor || 0), 0)
    return (
      <div className="space-y-4">
        {barraImportar}
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-gray-700">
                <th className="text-left px-4 py-2.5 font-semibold">Competência</th>
                <th className="text-right px-3 py-2.5 font-semibold">Notas válidas</th>
                <th className="text-right px-3 py-2.5 font-semibold">Canceladas</th>
                <th className="text-right px-3 py-2.5 font-semibold">Destinatários</th>
                <th className="text-right px-3 py-2.5 font-semibold">Valor das saídas</th>
                <th className="text-right px-4 py-2.5 font-semibold">Entradas próprias</th>
              </tr>
            </thead>
            <tbody>
              {resumoSaidas.map((r) => (
                <tr key={r.competencia} className={`border-b border-gray-50 ${competencia === r.competencia ? 'bg-blue-50' : ''}`}>
                  <td className="px-4 py-2 font-medium text-gray-800">{fmtComp(r.competencia)}</td>
                  <td className="px-3 py-2 text-right">{r.notas_validas}</td>
                  <td className="px-3 py-2 text-right text-red-600">{r.canceladas || ''}</td>
                  <td className="px-3 py-2 text-right">{r.destinatarios}</td>
                  <td className="px-3 py-2 text-right font-medium">{brl(r.valor_saidas)}</td>
                  <td className="px-4 py-2 text-right">{r.valor_entradas_proprias ? brl(r.valor_entradas_proprias) : ''}</td>
                </tr>
              ))}
              {!resumoSaidas.length && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-gray-500">Nenhum relatório de notas emitidas importado ainda.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {emitidas.length > 0 && (
          <div className="card overflow-x-auto">
            <div className="flex items-center justify-between px-4 pt-3">
              <span className="text-sm font-medium text-gray-700">Notas emitidas ({emitidas.length})</span>
              <button onClick={exportarEmitidas} className="inline-flex items-center gap-1.5 text-sm text-gray-600 hover:text-gray-800">
                <FileSpreadsheet className="w-4 h-4" /> Exportar planilha
              </button>
            </div>
            <table className="w-full text-sm mt-2">
              <thead>
                <tr className="border-b border-gray-100 text-gray-700">
                  <th className="text-left px-4 py-2.5 font-semibold">Emissão</th>
                  <th className="text-left px-3 py-2.5 font-semibold">Número</th>
                  <th className="text-left px-3 py-2.5 font-semibold">Destinatário</th>
                  <th className="text-center px-3 py-2.5 font-semibold">UF</th>
                  <th className="text-right px-3 py-2.5 font-semibold">Valor</th>
                  <th className="text-center px-3 py-2.5 font-semibold">Situação</th>
                  <th className="text-center px-4 py-2.5 font-semibold">Operação</th>
                </tr>
              </thead>
              <tbody>
                {emitidas.map((d) => {
                  const canc = /cancel/i.test(d.situacao || '')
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
                      <td className="px-4 py-2 text-center text-xs text-gray-600">{d.tipo_operacao}</td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot>
                <tr className="border-t border-gray-200 font-semibold">
                  <td colSpan={4} className="px-4 py-2.5 text-gray-700">Total (sem canceladas)</td>
                  <td className="px-3 py-2.5 text-right">{brl(totalValidas)}</td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
    )
  }

  // modo === 'conferencia'
  const totalDiverg = conferencia.length - (contagem.ok || 0)
  return (
    <div className="space-y-4">
      {barraImportar}
      {!conferencia.length ? (
        <div className="card p-8 text-center text-sm text-gray-500">
          Importe o relatório de notas destinadas (rpt_cons_dest.csv) para conferir com as notas capturadas da SEFAZ.
        </div>
      ) : (
        <>
          <div className={`card p-4 flex items-center gap-3 ${totalDiverg ? 'border-amber-200' : 'border-green-200'}`}>
            {totalDiverg ? <AlertTriangle className="w-6 h-6 text-amber-600" /> : <CheckCircle2 className="w-6 h-6 text-green-600" />}
            <div className="text-sm">
              <div className="font-medium text-gray-800">
                {totalDiverg ? `${totalDiverg} ocorrência(s) para conferir` : 'Tudo confere: todas as notas do portal estão no sistema, com o mesmo valor e situação.'}
              </div>
              <div className="text-gray-600 flex flex-wrap gap-x-4">
                {Object.entries(contagem).map(([k, v]) => <span key={k}>{STATUS[k]?.label || k}: <b>{v}</b></span>)}
              </div>
            </div>
            <div className="flex-1" />
            <label className="text-sm text-gray-600 inline-flex items-center gap-2">
              <input type="checkbox" checked={mostrarOk} onChange={(e) => setMostrarOk(e.target.checked)} /> mostrar as que conferem
            </label>
          </div>
          {divergencias.length > 0 && (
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
                  {divergencias.map((r) => {
                    const s = STATUS[r.status] || STATUS.ok
                    return (
                      <tr key={r.chave_acesso} className="border-b border-gray-50 hover:bg-gray-50">
                        <td className="px-4 py-2 whitespace-nowrap">{dataBR(r.data_emissao)}</td>
                        <td className="px-3 py-2">{r.numero}</td>
                        <td className="px-3 py-2">
                          <div className="font-medium text-gray-800">{r.emitente}</div>
                          <div className="text-xs text-gray-400 font-mono">{r.chave_acesso}</div>
                        </td>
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
          <p className="text-xs text-gray-500">
            “Não está no portal” pode ocorrer quando o período consultado no portal (por data de autorização) não cobre o mês inteiro de emissão.
          </p>
        </>
      )}
    </div>
  )
}
