import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { Mail, Loader2, CheckCircle2, AlertTriangle, PauseCircle, PlayCircle, RefreshCw } from 'lucide-react'

// Planilha de vendas enviada por e-mail → importação e emissão automáticas.
async function chamarApi(corpo) {
  const { data: { session } } = await supabase.auth.getSession()
  const resp = await fetch('/api/nfse-consultar', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` }, body: JSON.stringify(corpo) })
  const r = await resp.json().catch(() => ({}))
  if (!resp.ok || r.ok === false) throw new Error(r.erro || r.error || `Erro ${resp.status}`)
  return r
}
const moeda = (v) => (v == null ? '-' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))
const COR = { importada: 'bg-green-50 text-green-700', retida: 'bg-amber-50 text-amber-700', ignorada: 'bg-gray-100 text-gray-600', erro: 'bg-red-50 text-red-700' }

export default function PlanilhaEmail({ clienteId, aoMudar }) {
  const [d, setD] = useState(null)
  const [form, setForm] = useState({ remetentes: '', auto_emitir: false, limite_valor: '' })
  const [salvando, setSalvando] = useState(false)
  const [msg, setMsg] = useState(null)

  async function carregar() {
    try {
      const r = await chamarApi({ tipo: 'emissao-email-ler', cliente_id: clienteId })
      setD(r)
      setForm({ remetentes: (r.config.email_remetentes || []).join(', '), auto_emitir: !!r.config.email_auto_emitir, limite_valor: r.config.email_limite_valor ?? '' })
    } catch (e) { setMsg({ erro: e.message }) }
  }
  useEffect(() => { carregar() }, [clienteId]) // eslint-disable-line react-hooks/exhaustive-deps

  async function salvar(retomar = false) {
    setSalvando(true); setMsg(null)
    try {
      await chamarApi({ tipo: 'emissao-email-salvar', cliente_id: clienteId, remetentes: form.remetentes.split(/[,;\s]+/).filter(Boolean), auto_emitir: form.auto_emitir, limite_valor: String(form.limite_valor).replace(/\./g, '').replace(',', '.'), retomar })
      setMsg({ ok: retomar ? 'Emissão automática retomada.' : 'Configuração salva.' })
      await carregar(); aoMudar?.()
    } catch (e) { setMsg({ erro: e.message }) } finally { setSalvando(false) }
  }

  if (!d) return <div className="card p-4 text-sm text-gray-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Carregando…</div>
  const cfg = d.config || {}
  return (
    <div className="space-y-4">
      {msg && <div className={`card p-3 text-sm flex items-start gap-2 ${msg.erro ? 'border-red-200 bg-red-50 text-red-700' : 'border-green-200 bg-green-50 text-green-700'}`}>{msg.erro ? <AlertTriangle className="w-4 h-4 mt-0.5" /> : <CheckCircle2 className="w-4 h-4 mt-0.5" />}<span>{msg.erro || msg.ok}</span></div>}

      {cfg.email_auto_pausado && (
        <div className="card p-3 border-amber-200 bg-amber-50 text-sm text-amber-800 space-y-2">
          <div className="flex items-center gap-2 font-medium"><PauseCircle className="w-4 h-4" /> Emissão automática pausada por segurança</div>
          <div className="text-xs break-words">{cfg.email_pausa_motivo}</div>
          <div className="text-xs">Corrija o motivo (veja as vendas rejeitadas na aba "Vendas e emissão") e retome.</div>
          <button onClick={() => salvar(true)} disabled={salvando} className="inline-flex items-center gap-1.5 text-xs bg-amber-600 text-white px-3 py-1.5 rounded-lg"><PlayCircle className="w-4 h-4" /> Retomar emissão automática</button>
        </div>
      )}

      <div className="card p-4 space-y-3">
        <div className="font-medium text-gray-800 flex items-center gap-2"><Mail className="w-4 h-4" /> Planilha de vendas por e-mail</div>
        <div className="text-sm text-gray-600">
          O cliente envia a planilha de vendas (CSV exportado da Leona) para <b>{d.caixa || 'a caixa de XML da CARSANT'}</b>. A caixa é lida a cada 10 minutos.
          Só são aceitos e-mails dos remetentes abaixo, com autenticação válida (DMARC/DKIM). Vendas repetidas são ignoradas.
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="text-sm min-w-0 sm:col-span-2"><span className="block text-gray-600 mb-1">Remetentes autorizados (separe por vírgula)</span>
            <input value={form.remetentes} onChange={(e) => setForm({ ...form, remetentes: e.target.value })} placeholder="ex.: digitalempresa78@gmail.com" className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm" /></label>
          <label className="text-sm"><span className="block text-gray-600 mb-1">Limite de valor por planilha (opcional)</span>
            <input value={form.limite_valor} onChange={(e) => setForm({ ...form, limite_valor: e.target.value })} placeholder="ex.: 50.000,00" inputMode="decimal" className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm" />
            <span className="block text-xs text-gray-500 mt-1">Acima disso a planilha fica retida e não é importada.</span></label>
          <label className="flex items-start gap-2 text-sm pt-6"><input type="checkbox" checked={form.auto_emitir} onChange={(e) => setForm({ ...form, auto_emitir: e.target.checked })} className="mt-0.5" />
            <span><b>Emitir automaticamente</b> as vendas importadas (no ambiente e com a configuração fiscal desta tela). Para sozinha se houver 3 falhas seguidas sem nenhuma nota emitida.</span></label>
        </div>
        <button onClick={() => salvar(false)} disabled={salvando} className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm px-4 py-2 rounded-lg disabled:opacity-50">{salvando ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Salvar</button>
      </div>

      <div className="card p-4 space-y-3">
        <div className="flex items-center justify-between"><div className="font-medium text-gray-800">Planilhas recebidas</div>
          <button onClick={carregar} className="text-xs text-brand-700 inline-flex items-center gap-1"><RefreshCw className="w-3.5 h-3.5" /> Atualizar</button></div>
        {!d.planilhas.length ? <div className="text-sm text-gray-500">Nenhuma planilha recebida ainda.</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[720px]">
              <thead><tr className="text-left text-xs text-gray-500 border-b"><th className="p-2">Recebida</th><th className="p-2">Remetente / arquivo</th><th className="p-2 text-right">Vendas</th><th className="p-2 text-right">Novas</th><th className="p-2 text-right">Valor</th><th className="p-2">Situação</th></tr></thead>
              <tbody>
                {d.planilhas.map((p) => (
                  <tr key={p.id} className="border-b last:border-0 align-top">
                    <td className="p-2 whitespace-nowrap">{new Date(p.recebido_em).toLocaleString('pt-BR')}</td>
                    <td className="p-2">{p.remetente}<div className="text-xs text-gray-500 break-all">{p.arquivo}</div></td>
                    <td className="p-2 text-right">{p.vendas ?? '-'}</td>
                    <td className="p-2 text-right">{p.novas ?? '-'}</td>
                    <td className="p-2 text-right whitespace-nowrap">{moeda(p.valor)}</td>
                    <td className="p-2"><span className={`text-xs px-2 py-0.5 rounded-full ${COR[p.status] || 'bg-gray-100'}`}>{p.status}</span><div className="text-xs text-gray-500 mt-1">{p.motivo}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
