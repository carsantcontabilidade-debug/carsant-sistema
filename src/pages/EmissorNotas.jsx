import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import EmissorNfse, { chamarEmissor } from '../components/EmissorNfse'
import EmissorNfe from '../components/EmissorNfe'
import { FileText, Settings2, Send, Loader2, CheckCircle2, AlertTriangle, Package } from 'lucide-react'

// Emissor de Notas dos clientes (escritório). NFS-e e NF-e avulsa aqui; NFC-e/NF-e de vendas em lote na Emissão em Lote.
const so = (v) => String(v ?? '').replace(/\D/g, '')

export default function EmissorNotas() {
  const [clientes, setClientes] = useState([])
  const [clienteId, setClienteId] = useState('')
  const [aba, setAba] = useState('nfse')
  const [cfg, setCfg] = useState(null)
  const [info, setInfo] = useState(null)
  const [salvando, setSalvando] = useState(false)
  const [msg, setMsg] = useState(null)
  const [versao, setVersao] = useState(0)

  useEffect(() => {
    supabase.from('clientes').select('id, nome, cnpj').order('nome').then(({ data }) => setClientes((data || []).filter((c) => so(c.cnpj).length === 14)))
  }, [])

  useEffect(() => { if (clienteId) carregarConfig() }, [clienteId]) // eslint-disable-line react-hooks/exhaustive-deps

  async function carregarConfig() {
    setMsg(null)
    try {
      const r = await chamarEmissor({ tipo: 'emissor-info', cliente_id: clienteId })
      setInfo(r)
      const c = r.config || {}
      const regime = String(r.cliente?.regime || '').toLowerCase()
      setCfg({
        tipo_empresa: c.tipo_empresa || (regime.includes('mei') ? 'mei' : regime.includes('presum') || regime.includes('real') ? 'normal' : 'simples'),
        portal_liberado: !!c.portal_liberado,
        portal_modelos: c.portal_modelos || [],
        nfse_ambiente: c.nfse_ambiente || 'producao',
        nfse_serie: c.nfse_serie || 2,
        nfse_im: c.nfse_im || '',
        nfse_fone: c.nfse_fone || '',
        nfse_email: c.nfse_email || '',
        nfse_c_trib_nac: c.nfse_c_trib_nac || '',
        nfse_c_nbs: c.nfse_c_nbs || '',
        nfse_p_tot_trib_sn: c.nfse_p_tot_trib_sn ?? '',
        nfse_tp_ret: c.nfse_tp_ret || '1',
        nfse_descricao_padrao: c.nfse_descricao_padrao || '',
        nfse_c_mun: c.nfse_c_mun || c.emitente?.cMun || r.cliente?.codigo_municipio_ibge || '',
      })
      if (!r.config) setAba('config')
    } catch (e) { setMsg({ erro: e.message }) }
  }

  async function salvar() {
    setSalvando(true); setMsg(null)
    try {
      await chamarEmissor({ tipo: 'emissor-config-salvar', cliente_id: clienteId, config: { ...cfg, nfse_p_tot_trib_sn: cfg.nfse_p_tot_trib_sn === '' ? null : Number(String(cfg.nfse_p_tot_trib_sn).replace(',', '.')), nfse_serie: Number(cfg.nfse_serie) || 2 } })
      setMsg({ ok: 'Configuração salva.' })
      setVersao((v) => v + 1)
      await carregarConfig()
    } catch (e) { setMsg({ erro: e.message }) } finally { setSalvando(false) }
  }

  const campo = (rotulo, k, props = {}) => (
    <label className="text-sm min-w-0"><span className="block text-gray-600 mb-1">{rotulo}</span>
      <input value={cfg?.[k] ?? ''} onChange={(e) => setCfg({ ...cfg, [k]: e.target.value })} className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm" {...props} /></label>
  )
  const marcaModelo = (m, v) => setCfg({ ...cfg, portal_modelos: v ? [...new Set([...(cfg.portal_modelos || []), m])] : (cfg.portal_modelos || []).filter((x) => x !== m) })

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2"><FileText className="w-6 h-6" /> Emissor de Notas</h1>
          <p className="text-sm text-gray-500 mt-1">Emissão de NFS-e (Padrão Nacional) e NF-e avulsa (venda entre empresas) dos clientes, com o certificado do Cofre. Vendas em lote ficam na Emissão em Lote.</p>
        </div>
        <select value={clienteId} onChange={(e) => setClienteId(e.target.value)} className="border border-gray-200 rounded-lg px-3 py-2 text-sm max-w-full">
          <option value="">Escolha o cliente…</option>
          {clientes.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
        </select>
      </div>

      {msg && (
        <div className={`card p-3 text-sm flex items-start gap-2 ${msg.erro ? 'border-red-200 bg-red-50 text-red-700' : 'border-green-200 bg-green-50 text-green-700'}`}>
          {msg.erro ? <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> : <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />}<span className="min-w-0 break-words">{msg.erro || msg.ok}</span>
        </div>
      )}

      {!clienteId ? <div className="card p-6 text-sm text-gray-500">Escolha um cliente para começar.</div> : !cfg ? (
        <div className="card p-6 text-sm text-gray-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Carregando…</div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2 border-b border-gray-200">
            {[['nfse', 'NFS-e', FileText], ['nfe', 'NF-e', Package], ['config', 'Configuração', Settings2]].map(([id, rot, Icone]) => (
              <button key={id} onClick={() => setAba(id)} className={`px-3 py-2 text-sm flex items-center gap-1.5 border-b-2 -mb-px ${aba === id ? 'border-brand-600 text-brand-700 font-medium' : 'border-transparent text-gray-500'}`}><Icone className="w-4 h-4" /> {rot}</button>
            ))}
            <Link to="/emissao-lote" className="px-3 py-2 text-sm flex items-center gap-1.5 text-gray-500 hover:text-brand-700"><Send className="w-4 h-4" /> NF-e / NFC-e em lote</Link>
          </div>

          {aba === 'nfse' && <EmissorNfse key={`${clienteId}-${versao}`} clienteId={clienteId} />}
          {aba === 'nfe' && <EmissorNfe key={`nfe-${clienteId}-${versao}`} clienteId={clienteId} />}

          {aba === 'config' && (
            <div className="space-y-4">
              <div className="card p-4 space-y-3">
                <div className="font-medium text-gray-800">Tipo de empresa</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {Object.entries(info?.tipos || {}).map(([k, t]) => (
                    <label key={k} className={`border rounded-lg p-3 text-sm cursor-pointer ${cfg.tipo_empresa === k ? 'border-brand-500 bg-brand-50' : 'border-gray-200'}`}>
                      <input type="radio" name="tipo" className="mr-2" checked={cfg.tipo_empresa === k} onChange={() => setCfg({ ...cfg, tipo_empresa: k })} />
                      <b>{t.rotulo}</b>
                      <div className="text-xs text-gray-500 mt-1">
                        {k === 'mei' && 'NFS-e como MEI (opção 2); NF-e com CRT 4.'}
                        {k === 'simples' && 'NFS-e como ME/EPP, apuração pelo Simples; informa o % aproximado de tributos; NF-e com CRT 1.'}
                        {k === 'normal' && 'NFS-e como não optante; NF-e com CRT 3 (configurar CST e alíquotas na Emissão em Lote).'}
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              <div className="card p-4 space-y-3">
                <div className="font-medium text-gray-800">NFS-e (Emissor Nacional)</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <label className="text-sm"><span className="block text-gray-600 mb-1">Ambiente</span>
                    <select value={cfg.nfse_ambiente} onChange={(e) => setCfg({ ...cfg, nfse_ambiente: e.target.value })} className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm">
                      <option value="producao">Produção (valor fiscal)</option><option value="homologacao">Homologação (teste)</option>
                    </select></label>
                  {campo('Série da DPS', 'nfse_serie', { inputMode: 'numeric' })}
                  {campo('Município do prestador (IBGE)', 'nfse_c_mun', { inputMode: 'numeric' })}
                  {campo('Inscrição municipal (se exigida)', 'nfse_im')}
                  {campo('Código de tributação nacional padrão', 'nfse_c_trib_nac', { placeholder: '6 dígitos, ex.: 171901' })}
                  {campo('Código NBS (opcional)', 'nfse_c_nbs')}
                  {cfg.tipo_empresa === 'simples' && campo('% aproximado de tributos (Simples)', 'nfse_p_tot_trib_sn', { placeholder: 'ex.: 6,00' })}
                  <label className="text-sm"><span className="block text-gray-600 mb-1">Retenção do ISS</span>
                    <select value={cfg.nfse_tp_ret} onChange={(e) => setCfg({ ...cfg, nfse_tp_ret: e.target.value })} className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm">
                      <option value="1">Não retido</option><option value="2">Retido pelo tomador</option>
                    </select></label>
                  {campo('Telefone do prestador', 'nfse_fone')}
                  {campo('E-mail do prestador', 'nfse_email')}
                  <label className="text-sm min-w-0 sm:col-span-2"><span className="block text-gray-600 mb-1">Descrição padrão do serviço</span>
                    <input value={cfg.nfse_descricao_padrao} onChange={(e) => setCfg({ ...cfg, nfse_descricao_padrao: e.target.value })} className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm" /></label>
                </div>
                {!info?.certificado && <div className="text-xs text-amber-700">Sem certificado A1 do cliente no Cofre: a emissão usará o certificado da CARSANT como procuradora. O cliente precisa ter dado procuração eletrônica à CARSANT no serviço NFS-e (Portal da Receita) e você precisa tê-la confirmado na aba "Recebidas".</div>}
              </div>

              <div className="card p-4 space-y-3">
                <div className="font-medium text-gray-800">Portal do Cliente</div>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={cfg.portal_liberado} onChange={(e) => setCfg({ ...cfg, portal_liberado: e.target.checked })} /> Liberar o emissor no Portal do Cliente desta empresa</label>
                {cfg.portal_liberado && (
                  <div className="flex flex-wrap gap-4 text-sm pl-6">
                    {[['nfse', 'NFS-e'], ['65', 'NFC-e'], ['55', 'NF-e']].map(([m, r]) => (
                      <label key={m} className="flex items-center gap-2"><input type="checkbox" checked={(cfg.portal_modelos || []).includes(m)} onChange={(e) => marcaModelo(m, e.target.checked)} /> {r}</label>
                    ))}
                  </div>
                )}
                <div className="text-xs text-gray-500">O cliente só vê e emite notas da própria empresa. A configuração fiscal continua só com o escritório.</div>
              </div>

              <button onClick={salvar} disabled={salvando} className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50">
                {salvando ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Salvar configuração
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
