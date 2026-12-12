import { useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { lerPlanilha } from '../lib/fiscalArquivos'
import { Building2, Upload, Loader2, CheckCircle2, AlertTriangle } from 'lucide-react'

// Vendas para empresas: o cliente informa quais vendas foram para CNPJ. O sistema acha a venda,
// consulta situação cadastral e IE na SEFAZ e sugere: IE ativa → NF-e com CNPJ e IE;
// sem IE ou CNPJ inapto → NFC-e sem identificar o comprador.
async function chamarApi(corpo) {
  const { data: { session } } = await supabase.auth.getSession()
  const resp = await fetch('/api/nfse-consultar', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` }, body: JSON.stringify(corpo) })
  const r = await resp.json().catch(() => ({}))
  if (!resp.ok || r.ok === false) throw new Error(r.erro || r.error || `Erro ${resp.status}`)
  return r
}
const moeda = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const ROTULO = { nfe: 'NF-e com CNPJ e IE', nfce: 'NFC-e sem identificar', nao_emitir: 'Não emitir', manual: 'Decidir' }

export default function VendasEmpresas({ clienteId, aoMudar }) {
  const [itens, setItens] = useState([])
  const [decisao, setDecisao] = useState({})
  const [progresso, setProgresso] = useState(null)
  const [aplicando, setAplicando] = useState(false)
  const [msg, setMsg] = useState(null)
  const ref = useRef(null)

  async function importar(arquivo) {
    setMsg(null); setItens([]); setDecisao({})
    try {
      const linhas = await lerPlanilha(arquivo)
      const cab = linhas[0].map((c) => String(c).toLowerCase())
      const col = (n) => cab.findIndex((c) => c.includes(n))
      const iE = col('empresa'), iC = col('cnpj'), iV = col('valor'), iO = col('observ')
      if (iE < 0 || iC < 0 || iV < 0) throw new Error('A planilha precisa das colunas Empresa, CNPJ e Valor.')
      const lista = linhas.slice(1).filter((l) => l[iE]).map((l) => ({ empresa: l[iE], cnpj: l[iC], valor: Number(String(l[iV]).replace(/\./g, '').replace(',', '.')), obs: iO >= 0 ? l[iO] : '' }))
      const res = []
      const usadas = []
      for (let i = 0; i < lista.length; i++) {
        setProgresso(`Consultando ${i + 1} de ${lista.length}…`)
        let r = null
        for (let tentativa = 0; tentativa < 2 && !r; tentativa++) {
          try { r = await chamarApi({ tipo: 'emissao-cnpj-analisar', cliente_id: clienteId, itens: [lista[i]], usadas }) } catch { /* tenta de novo */ }
        }
        const it = r?.itens?.[0] || { ...lista[i], cnpj: String(lista[i].cnpj || '').replace(/\D/g, ''), sugestao: 'manual', motivo: 'Consulta não respondeu — envie a planilha de novo mais tarde' }
        if (it.venda) usadas.push(it.venda.id)
        res.push(it)
        setItens([...res])
      }
      const d = {}
      res.forEach((it, i) => { d[i] = it.venda?.status === 'emitida' ? 'ja' : it.sugestao })
      setDecisao(d)
    } catch (e) { setMsg({ erro: e.message }) } finally { setProgresso(null); if (ref.current) ref.current.value = '' }
  }

  async function aplicar() {
    setAplicando(true); setMsg(null)
    try {
      const decisoes = itens.map((it, i) => ({ it, acao: decisao[i] })).filter(({ it, acao }) => it.venda && ['nfe', 'nfce', 'nao_emitir'].includes(acao))
        .map(({ it, acao }) => ({ venda_uuid: it.venda.id, acao, cnpj: it.cnpj, ie: it.ie, razao: it.razao, ender: it.ender, motivo: `Não emitir: ${it.obs || it.empresa}` }))
      const r = await chamarApi({ tipo: 'emissao-cnpj-aplicar', cliente_id: clienteId, decisoes })
      setMsg({ ok: `Aplicado: ${r.nfe} venda(s) para NF-e, ${r.nfce} para NFC-e sem identificação, ${r.ignorados} mantida(s) fora. Com a emissão automática ligada, elas saem nos próximos minutos.` })
      aoMudar?.()
    } catch (e) { setMsg({ erro: e.message }) } finally { setAplicando(false) }
  }

  const resumo = Object.values(decisao).reduce((a, k) => ({ ...a, [k]: (a[k] || 0) + 1 }), {})
  return (
    <div className="space-y-4">
      {msg && <div className={`card p-3 text-sm flex items-start gap-2 ${msg.erro ? 'border-red-200 bg-red-50 text-red-700' : 'border-green-200 bg-green-50 text-green-700'}`}>{msg.erro ? <AlertTriangle className="w-4 h-4 mt-0.5" /> : <CheckCircle2 className="w-4 h-4 mt-0.5" />}<span>{msg.erro || msg.ok}</span></div>}
      <div className="card p-4 space-y-3">
        <div className="font-medium text-gray-800 flex items-center gap-2"><Building2 className="w-4 h-4" /> Vendas para empresas (CNPJ)</div>
        <div className="text-sm text-gray-600">
          Envie a planilha do cliente com as colunas <b>Empresa, CNPJ, Valor</b> e <b>Observação</b> (cidade/UF). O sistema acha a venda importada (nome + valor),
          consulta a situação do CNPJ e a <b>IE na SEFAZ</b> do estado e sugere: <b>IE ativa → NF-e</b> com CNPJ e IE (sem DIFAL, por conta do comprador);
          <b> sem IE ou CNPJ inapto → NFC-e</b> sem identificar o comprador. Nada é emitido antes de você clicar em Aplicar.
        </div>
        <input ref={ref} type="file" accept=".csv,.xlsx" className="hidden" onChange={(e) => e.target.files?.[0] && importar(e.target.files[0])} />
        <button onClick={() => ref.current?.click()} disabled={!!progresso} className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm px-4 py-2 rounded-lg disabled:opacity-50">
          {progresso ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />} {progresso || 'Enviar planilha de CNPJs'}
        </button>
      </div>

      {itens.length > 0 && (
        <div className="card p-4 space-y-3">
          <div className="text-sm text-gray-700">
            {itens.length} empresa(s) · NF-e: <b>{resumo.nfe || 0}</b> · NFC-e: <b>{resumo.nfce || 0}</b> · decidir: <b>{resumo.manual || 0}</b> · já emitidas: <b>{resumo.ja || 0}</b> · não emitir: <b>{resumo.nao_emitir || 0}</b>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[980px]">
              <thead><tr className="text-left text-xs text-gray-500 border-b"><th className="p-2">Empresa / CNPJ</th><th className="p-2 text-right">Valor</th><th className="p-2">Venda encontrada</th><th className="p-2">Consulta</th><th className="p-2">Decisão</th></tr></thead>
              <tbody>
                {itens.map((it, i) => (
                  <tr key={i} className="border-b last:border-0 align-top">
                    <td className="p-2">{it.empresa}<div className="text-xs text-gray-500">{it.cnpj || '(sem CNPJ)'} · {it.uf || '?'}{it.situacao ? ` · ${it.situacao}` : ''}</div>{it.obs && <div className="text-xs text-amber-700">{it.obs}</div>}</td>
                    <td className="p-2 text-right whitespace-nowrap">{moeda(it.valor)}</td>
                    <td className="p-2">{it.venda ? <>{it.venda.nome}<div className="text-xs text-gray-500">venda {it.venda.venda_id} · {it.venda.status}{it.venda.numero ? ` · nº ${it.venda.numero}` : ''}</div></> : <span className="text-xs text-red-600">não encontrada</span>}</td>
                    <td className="p-2 text-xs text-gray-600 max-w-xs">{it.motivo}{it.ender?.xMun ? <div className="text-gray-400">{it.ender.xLgr}, {it.ender.nro} – {it.ender.xMun}/{it.ender.UF}</div> : null}</td>
                    <td className="p-2">
                      {decisao[i] === 'ja' ? <span className="text-xs text-gray-500">Já emitida (NFC-e)</span> : !it.venda ? <span className="text-xs text-gray-400">—</span> : (
                        <select value={decisao[i]} onChange={(e) => setDecisao({ ...decisao, [i]: e.target.value })} className="border border-gray-200 rounded-lg px-2 py-1 text-xs">
                          {['manual', 'nfe', 'nfce', 'nao_emitir'].filter((k) => k !== 'nfe' || (it.ie && it.ender?.cMun)).map((k) => <option key={k} value={k}>{ROTULO[k]}</option>)}
                        </select>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button onClick={aplicar} disabled={aplicando} className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm px-4 py-2 rounded-lg disabled:opacity-50">{aplicando ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Aplicar decisões</button>
          <div className="text-xs text-gray-500">"Decidir" fica de fora até você escolher. Vendas sem decisão continuam separadas (Ignorada).</div>
        </div>
      )}
    </div>
  )
}
