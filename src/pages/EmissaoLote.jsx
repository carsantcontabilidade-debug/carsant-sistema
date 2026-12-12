import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { lerPlanilha } from '../lib/fiscalArquivos'
import PlanilhaEmail from '../components/PlanilhaEmail'
import VendasEmpresas from '../components/VendasEmpresas'
import { Loader2, Upload, Send, Square, Settings2, ListChecks, PlugZap, AlertTriangle, CheckCircle2, Wand2, EyeOff, Undo2, XCircle, Mail, Building2 } from 'lucide-react'

// Emissão de NFC-e / NF-e em lote a partir das vendas (planilha da plataforma ou, depois, API).
// Tudo que fala com a SEFAZ roda no servidor; aqui só a tela e a leitura da planilha.

async function chamarApi(corpo) {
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
const STATUS = {
  pendente: ['Pendente', 'bg-gray-100 text-gray-700'],
  emitindo: ['Enviando', 'bg-blue-50 text-blue-700'],
  emitida: ['Emitida', 'bg-green-50 text-green-700'],
  rejeitada: ['Rejeitada', 'bg-red-50 text-red-700'],
  ignorada: ['Ignorada', 'bg-amber-50 text-amber-700'],
  cancelada: ['Cancelada', 'bg-gray-200 text-gray-600'],
}

const CONFIG_PADRAO = {
  modelo: '65', modelo_com_cpf: '55', ambiente: 'homologacao', serie_nfce: 2, serie_nfe: 2, ind_pres: '1', ind_pres_nfe: '2',
  crt: '1', nat_op: 'VENDA DE MERCADORIA', cfop_padrao: '5102', ncm_padrao: '', csosn: '102', unidade: 'UN',
  cst_pis: '49', cst_cofins: '49', icms_cst: '00', icms_aliq: 0, pis_aliq: 0, cofins_aliq: 0,
  t_pag: '99', x_pag: 'PIX', csc_id: '', intermediador_cnpj: '', intermediador_id: '', inf_cpl: '',
  prod_codigo: '1', prod_descricao: '', emitente: {},
}

// Converte as linhas da planilha de vendas (Leona ou similar) para o formato do sistema
function converterVendas(linhas) {
  if (linhas.length < 2) throw new Error('Planilha sem vendas.')
  const cab = linhas[0].map((c) => String(c).trim().toLowerCase())
  const col = (...nomes) => cab.findIndex((c) => nomes.some((n) => c === n || c.includes(n)))
  const iId = col('id'), iNome = col('cliente', 'nome'), iValor = col('valor'), iData = col('data_venda', 'data'), iProd = col('produto'),
    iCpf = col('cpf', 'documento'), iCep = col('cep'), iLgr = col('logradouro', 'endereco', 'rua'), iNro = col('numero_endereco', 'número', 'nro'),
    iCpl = col('complemento'), iBairro = col('bairro'), iMun = col('cidade', 'municipio'), iUf = col('uf', 'estado'), iIbge = col('ibge', 'cod_municipio')
  if (iId < 0 || iValor < 0) throw new Error('A planilha precisa ter as colunas "id" e "valor".')
  const out = []
  for (const l of linhas.slice(1)) {
    const valor = Number(String(l[iValor] ?? '').replace(/\s/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'))
    if (!l[iId] || !(valor > 0)) continue
    const end = iLgr >= 0 && l[iLgr] ? {
      xLgr: l[iLgr], nro: iNro >= 0 ? l[iNro] : 'SN', xCpl: iCpl >= 0 ? l[iCpl] : '', xBairro: iBairro >= 0 ? l[iBairro] : '',
      xMun: iMun >= 0 ? l[iMun] : '', UF: iUf >= 0 ? String(l[iUf]).toUpperCase().slice(0, 2) : '', cMun: iIbge >= 0 ? so(l[iIbge]) : '', CEP: iCep >= 0 ? so(l[iCep]) : '',
    } : null
    out.push({
      venda_id: String(l[iId]).trim(),
      data_venda: iData >= 0 && l[iData] ? l[iData] : null,
      produto: iProd >= 0 ? String(l[iProd]).trim() : null,
      valor: Math.round(valor * 100) / 100,
      comprador_nome: iNome >= 0 ? String(l[iNome]).trim() : null,
      comprador_cpf: iCpf >= 0 ? so(l[iCpf]) : null,
      comprador_endereco: end,
    })
  }
  return out
}

export default function EmissaoLote() {
  const [clientes, setClientes] = useState([])
  const [clienteId, setClienteId] = useState('')
  const [aba, setAba] = useState('vendas')
  const [dados, setDados] = useState(null) // retorno de emissao-config-ler
  const [cfg, setCfg] = useState(CONFIG_PADRAO)
  const [produtos, setProdutos] = useState([])
  const [vendas, setVendas] = useState([])
  const [filtro, setFiltro] = useState('pendente')
  const [carregando, setCarregando] = useState(false)
  const [salvando, setSalvando] = useState(false)
  const [msg, setMsg] = useState(null)
  const [previa, setPrevia] = useState(null)
  const [emitindo, setEmitindo] = useState(false)
  const [progresso, setProgresso] = useState(null)
  const [selecionadas, setSelecionadas] = useState(new Set())
  const [cancelando, setCancelando] = useState(null) // { venda, justificativa, rodando }
  const parar = useRef(false)
  const arquivoRef = useRef(null)

  useEffect(() => {
    supabase.from('clientes').select('id, nome, cnpj').order('nome').then(({ data }) => setClientes((data || []).filter((c) => so(c.cnpj).length === 14)))
  }, [])

  useEffect(() => { if (clienteId) carregar() }, [clienteId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (clienteId) carregarVendas() }, [clienteId, filtro]) // eslint-disable-line react-hooks/exhaustive-deps

  async function carregar() {
    setCarregando(true); setMsg(null)
    try {
      const r = await chamarApi({ tipo: 'emissao-config-ler', cliente_id: clienteId })
      setDados(r)
      setCfg({ ...CONFIG_PADRAO, ...(r.config || {}), emitente: { ...(r.config?.emitente || {}) } })
      setProdutos(r.produtos || [])
      if (!r.config) setAba('config')
    } catch (e) { setMsg({ erro: e.message }) } finally { setCarregando(false) }
  }

  async function carregarVendas() {
    let q = supabase.from('vendas_importadas').select('id, venda_id, data_venda, produto, valor, comprador_nome, comprador_cpf, status, modelo, serie, numero, ambiente, chave_acesso, motivo')
      .eq('cliente_id', clienteId).or('origem.is.null,origem.neq.avulsa').order('data_venda', { ascending: true }).limit(500)
    if (filtro !== 'todas') q = q.eq('status', filtro)
    const { data } = await q
    setVendas(data || [])
    setSelecionadas(new Set())
  }

  async function atualizarContagem() {
    try { const r = await chamarApi({ tipo: 'emissao-config-ler', cliente_id: clienteId }); setDados(r) } catch { /* mantém */ }
  }

  function usarSugestao() {
    const s = dados?.sugestao
    if (!s) return
    setCfg((c) => ({
      ...c, emitente: { ...s.emitente, ...Object.fromEntries(Object.entries(c.emitente || {}).filter(([, v]) => v)) },
      crt: s.crt || c.crt, ncm_padrao: c.ncm_padrao || s.ncm_padrao, csosn: s.csosn || c.csosn,
      prod_descricao: c.prod_descricao || s.prod_descricao,
    }))
  }

  async function salvar() {
    setSalvando(true); setMsg(null)
    try {
      await chamarApi({ tipo: 'emissao-config-salvar', cliente_id: clienteId, config: cfg, produtos })
      setMsg({ ok: 'Configuração salva.' })
      await carregar()
    } catch (e) { setMsg({ erro: e.message }) } finally { setSalvando(false) }
  }

  async function testarConexao() {
    setMsg(null)
    try {
      const r = await chamarApi({ tipo: 'emissao-status', cliente_id: clienteId, modelo: cfg.modelo, ambiente: cfg.ambiente })
      setMsg(r.cStat === '107' ? { ok: `SEFAZ em operação (${r.cStat} - ${r.xMotivo})` } : { erro: `SEFAZ respondeu ${r.cStat || r.http}: ${r.xMotivo || r.bruto || ''}` })
    } catch (e) { setMsg({ erro: e.message }) }
  }

  async function lerArquivo(f) {
    if (!f) return
    setMsg(null)
    try {
      const linhas = await lerPlanilha(f)
      const lista = converterVendas(linhas)
      const total = lista.reduce((s, v) => s + v.valor, 0)
      const comCpf = lista.filter((v) => [11, 14].includes(so(v.comprador_cpf).length)).length
      const porProduto = {}
      for (const v of lista) porProduto[v.produto || '(sem produto)'] = (porProduto[v.produto || '(sem produto)'] || 0) + 1
      setPrevia({ nome: f.name, lista, total, comCpf, porProduto })
    } catch (e) { setMsg({ erro: e.message }) } finally { if (arquivoRef.current) arquivoRef.current.value = '' }
  }

  async function confirmarImportacao() {
    if (!previa) return
    setCarregando(true); setMsg(null)
    try {
      let novas = 0, existiam = 0
      for (let i = 0; i < previa.lista.length; i += 1000) {
        const r = await chamarApi({ tipo: 'emissao-importar', cliente_id: clienteId, origem: 'leona', vendas: previa.lista.slice(i, i + 1000) })
        novas += r.novas; existiam += r.ja_existiam
      }
      setMsg({ ok: `${novas} venda(s) importada(s). ${existiam ? `${existiam} já estavam no sistema e foram ignoradas.` : ''}` })
      // garante uma linha de produto para cada nome novo (preenchida com o produto padrão)
      const nomes = Object.keys(previa.porProduto).filter((n) => !produtos.some((p) => p.nome_origem === n))
      if (nomes.length) setProdutos((ps) => [...ps, ...nomes.map((n) => ({ nome_origem: n, codigo: cfg.prod_codigo || '1', descricao: cfg.prod_descricao || '', ncm: cfg.ncm_padrao || '', cfop: '', unidade: 'UN', novo: true }))])
      setPrevia(null); setFiltro('pendente')
      await atualizarContagem(); await carregarVendas()
    } catch (e) { setMsg({ erro: e.message }) } finally { setCarregando(false) }
  }

  async function emitir(ids = null) {
    if (cfg.ambiente === 'producao' && !window.confirm(`Emitir em PRODUÇÃO (com valor fiscal)?\n\n${ids ? ids.length : dados?.contagem?.pendente || 0} venda(s) serão transformadas em ${cfg.modelo === '65' ? 'NFC-e' : 'NF-e'}. Notas autorizadas só podem ser canceladas dentro do prazo da SEFAZ.`)) return
    parar.current = false
    setEmitindo(true); setMsg(null)
    const acum = { emitidas: 0, rejeitadas: 0, erros: 0, ultimos: [] }
    setProgresso({ ...acum, restantes: dados?.contagem?.pendente || 0 })
    try {
      for (let rodada = 0; rodada < 500; rodada++) {
        if (parar.current) break
        const r = await chamarApi({ tipo: 'emissao-emitir', cliente_id: clienteId, ids: ids || undefined, max: 20 })
        acum.emitidas += r.emitidas; acum.rejeitadas += r.rejeitadas; acum.erros += r.erros
        acum.ultimos = [...r.detalhes.filter((d) => !d.ok), ...acum.ultimos].slice(0, 5)
        setProgresso({ ...acum, restantes: r.restantes })
        if (ids || !r.processadas || r.restantes === 0) break
        if (r.emitidas === 0 && (r.rejeitadas + r.erros) >= r.processadas) break // tudo falhando: para e mostra o motivo
      }
    } catch (e) { setMsg({ erro: e.message }) } finally {
      setEmitindo(false)
      await atualizarContagem(); await carregarVendas()
    }
  }

  async function cancelar() {
    if (!cancelando) return
    setCancelando((x) => ({ ...x, rodando: true }))
    try {
      const r = await chamarApi({ tipo: 'emissao-cancelar', cliente_id: clienteId, venda_id: cancelando.venda.id, justificativa: cancelando.justificativa })
      setMsg({ ok: `Nota cancelada na SEFAZ (${r.cStat} - ${r.xMotivo}). Protocolo ${r.protocolo}.` })
      setCancelando(null)
      await atualizarContagem(); await carregarVendas()
    } catch (e) {
      setCancelando((x) => ({ ...x, rodando: false, erro: e.message }))
    }
  }

  async function ignorar(desfazer = false) {
    const ids = [...selecionadas]
    if (!ids.length) return
    try {
      await chamarApi({ tipo: 'emissao-ignorar', cliente_id: clienteId, ids, desfazer })
      await atualizarContagem(); await carregarVendas()
    } catch (e) { setMsg({ erro: e.message }) }
  }

  const c = dados?.contagem || {}
  const totalVendas = useMemo(() => vendas.reduce((s, v) => s + Number(v.valor || 0), 0), [vendas])
  const emit = cfg.emitente || {}
  const setEmit = (k, v) => setCfg((x) => ({ ...x, emitente: { ...x.emitente, [k]: v } }))
  const campo = (rotulo, valor, onChange, props = {}) => (
    <label className="text-sm min-w-0"><span className="block text-gray-600 mb-1">{rotulo}</span>
      <input value={valor ?? ''} onChange={(e) => onChange(e.target.value)} className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm" {...props} /></label>
  )
  const opcoes = (rotulo, valor, onChange, lista) => (
    <label className="text-sm min-w-0"><span className="block text-gray-600 mb-1">{rotulo}</span>
      <select value={valor ?? ''} onChange={(e) => onChange(e.target.value)} className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm">
        {lista.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
      </select></label>
  )

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2"><Send className="w-6 h-6" /> Emissão em Lote</h1>
          <p className="text-sm text-gray-500 mt-1">Importa as vendas do cliente e emite NFC-e ou NF-e automaticamente, com controle de cada venda.</p>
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

      {cancelando && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => !cancelando.rodando && setCancelando(null)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="font-semibold text-gray-800">Cancelar {cancelando.venda.modelo === '65' ? 'NFC-e' : 'NF-e'} {cancelando.venda.numero}/{cancelando.venda.serie}</div>
            <p className="text-sm text-gray-600">O cancelamento é enviado à SEFAZ e não pode ser desfeito. O prazo é curto (em geral 30 minutos para NFC-e e 24 horas para NF-e); depois disso a SEFAZ recusa. Valor: {moeda(cancelando.venda.valor)}.</p>
            <textarea value={cancelando.justificativa} onChange={(e) => setCancelando((x) => ({ ...x, justificativa: e.target.value }))} rows={3}
              placeholder="Justificativa (mínimo 15 caracteres), ex.: Nota emitida em teste de configuração do emissor" className="w-full border border-gray-200 rounded-lg p-2 text-sm" />
            {cancelando.erro && <div className="text-sm text-red-600">{cancelando.erro}</div>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setCancelando(null)} disabled={cancelando.rodando} className="border border-gray-200 hover:bg-gray-50 text-sm px-3 py-2 rounded-lg">Voltar</button>
              <button onClick={cancelar} disabled={cancelando.rodando || cancelando.justificativa.trim().length < 15} className="inline-flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50">
                {cancelando.rodando ? <Loader2 className="w-4 h-4 animate-spin" /> : <XCircle className="w-4 h-4" />} Cancelar na SEFAZ
              </button>
            </div>
          </div>
        </div>
      )}

      {!clienteId ? <div className="card p-6 text-sm text-gray-500">Escolha um cliente para começar.</div> : carregando && !dados ? (
        <div className="card p-6 text-sm text-gray-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Carregando…</div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {Object.entries(STATUS).map(([k, [rot, cor]]) => (
              <button key={k} onClick={() => { setAba('vendas'); setFiltro(k) }} className={`card p-3 text-left ${filtro === k && aba === 'vendas' ? 'ring-2 ring-brand-500' : ''}`}>
                <div className={`inline-block text-xs px-2 py-0.5 rounded-full ${cor}`}>{rot}</div>
                <div className="text-xl font-semibold text-gray-800 mt-1">{c[k] ?? 0}</div>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-2 border-b border-gray-200">
            {[['vendas', 'Vendas e emissão', ListChecks], ['email', 'Planilha por e-mail', Mail], ['empresas', 'Vendas para empresas', Building2], ['config', 'Configuração fiscal', Settings2]].map(([id, rot, Icone]) => (
              <button key={id} onClick={() => setAba(id)} className={`px-3 py-2 text-sm flex items-center gap-1.5 border-b-2 -mb-px ${aba === id ? 'border-brand-600 text-brand-700 font-medium' : 'border-transparent text-gray-500'}`}>
                <Icone className="w-4 h-4" /> {rot}
              </button>
            ))}
          </div>

          {aba === 'empresas' && <VendasEmpresas key={clienteId} clienteId={clienteId} aoMudar={carregarVendas} />}
          {aba === 'email' && <PlanilhaEmail key={clienteId} clienteId={clienteId} aoMudar={carregarVendas} />}

          {aba === 'config' && (
            <div className="space-y-4">
              <div className="card p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-medium text-gray-800">Emitente</div>
                  {dados?.sugestao && <button onClick={usarSugestao} className="inline-flex items-center gap-1.5 text-sm border border-gray-200 hover:bg-gray-50 px-3 py-1.5 rounded-lg"><Wand2 className="w-4 h-4" /> Preencher com a última nota do cliente</button>}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {campo('CNPJ', emit.cnpj, (v) => setEmit('cnpj', so(v)))}
                  {campo('Razão social', emit.xNome, (v) => setEmit('xNome', v))}
                  {campo('Inscrição estadual', emit.ie, (v) => setEmit('ie', so(v)))}
                  {campo('Telefone', emit.fone, (v) => setEmit('fone', so(v)))}
                  {campo('Logradouro', emit.xLgr, (v) => setEmit('xLgr', v))}
                  {campo('Número', emit.nro, (v) => setEmit('nro', v))}
                  {campo('Complemento', emit.xCpl, (v) => setEmit('xCpl', v))}
                  {campo('Bairro', emit.xBairro, (v) => setEmit('xBairro', v))}
                  {campo('Município', emit.xMun, (v) => setEmit('xMun', v))}
                  {campo('Código IBGE', emit.cMun, (v) => setEmit('cMun', so(v)))}
                  {campo('UF', emit.uf, (v) => setEmit('uf', v.toUpperCase().slice(0, 2)))}
                  {campo('CEP', emit.cep, (v) => setEmit('cep', so(v)))}
                </div>
              </div>

              <div className="card p-4 space-y-3">
                <div className="font-medium text-gray-800">Documento e ambiente</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {opcoes('Vendas SEM CPF/endereço', cfg.modelo, (v) => setCfg({ ...cfg, modelo: v }), [['65', 'NFC-e (modelo 65)'], ['55', 'NF-e (modelo 55)']])}
                  {opcoes('Vendas COM CPF e endereço', cfg.modelo_com_cpf, (v) => setCfg({ ...cfg, modelo_com_cpf: v }), [['55', 'NF-e (modelo 55)'], ['65', 'NFC-e (modelo 65)']])}
                  {opcoes('Ambiente', cfg.ambiente, (v) => setCfg({ ...cfg, ambiente: v }), [['homologacao', 'Homologação (teste, sem valor fiscal)'], ['producao', 'PRODUÇÃO (valor fiscal)']])}
                  {campo('Série NFC-e', cfg.serie_nfce, (v) => setCfg({ ...cfg, serie_nfce: Number(so(v)) || 1 }))}
                  {campo('Série NF-e', cfg.serie_nfe, (v) => setCfg({ ...cfg, serie_nfe: Number(so(v)) || 1 }))}
                  {opcoes('Presença do comprador (NFC-e)', cfg.ind_pres, (v) => setCfg({ ...cfg, ind_pres: v }), [['1', '1 - Operação presencial'], ['4', '4 - Entrega em domicílio']])}
                  {opcoes('Presença do comprador (NF-e)', cfg.ind_pres_nfe, (v) => setCfg({ ...cfg, ind_pres_nfe: v }), [['2', '2 - Não presencial, internet'], ['9', '9 - Não presencial, outros'], ['1', '1 - Presencial']])}
                  {campo('Natureza da operação', cfg.nat_op, (v) => setCfg({ ...cfg, nat_op: v }))}
                </div>
                {cfg.modelo === '65' && (
                  <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2">
                    A NFC-e só é aceita pela SEFAZ como venda presencial (1) ou com entrega em domicílio (4). Para vendas pela internet o documento adequado é a NF-e (modelo 55), que o sistema usa automaticamente quando a venda vier com CPF e endereço.
                  </div>
                )}
                {cfg.ambiente === 'producao' && <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-2">Produção: as notas terão valor fiscal. Faça antes os testes em homologação.</div>}
              </div>

              <div className="card p-4 space-y-3">
                <div className="font-medium text-gray-800">Tributação e produto padrão</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {opcoes('Regime (CRT)', cfg.crt, (v) => setCfg({ ...cfg, crt: v }), [['1', '1 - Simples Nacional'], ['4', '4 - MEI'], ['3', '3 - Regime normal (Presumido/Real)']])}
                  {cfg.crt === '3'
                    ? <>{campo('CST ICMS (00, 40, 41, 50)', cfg.icms_cst, (v) => setCfg({ ...cfg, icms_cst: so(v) }))}{campo('Alíquota ICMS %', cfg.icms_aliq, (v) => setCfg({ ...cfg, icms_aliq: v.replace(',', '.') }))}</>
                    : campo('CSOSN (102, 103, 300, 400)', cfg.csosn, (v) => setCfg({ ...cfg, csosn: so(v) }))}
                  {campo('CFOP padrão', cfg.cfop_padrao, (v) => setCfg({ ...cfg, cfop_padrao: so(v) }))}
                  {campo('NCM padrão', cfg.ncm_padrao, (v) => setCfg({ ...cfg, ncm_padrao: so(v) }))}
                  {campo('Descrição padrão do produto', cfg.prod_descricao, (v) => setCfg({ ...cfg, prod_descricao: v }))}
                  {campo('CST PIS', cfg.cst_pis, (v) => setCfg({ ...cfg, cst_pis: so(v) }))}
                  {campo('Alíquota PIS %', cfg.pis_aliq, (v) => setCfg({ ...cfg, pis_aliq: v.replace(',', '.') }))}
                  {campo('CST COFINS', cfg.cst_cofins, (v) => setCfg({ ...cfg, cst_cofins: so(v) }))}
                  {campo('Alíquota COFINS %', cfg.cofins_aliq, (v) => setCfg({ ...cfg, cofins_aliq: v.replace(',', '.') }))}
                  {opcoes('Forma de pagamento', cfg.t_pag, (v) => setCfg({ ...cfg, t_pag: v }), [['99', '99 - Outros (informar)'], ['17', '17 - PIX'], ['03', '03 - Cartão de crédito'], ['04', '04 - Cartão de débito'], ['15', '15 - Boleto']])}
                  {cfg.t_pag === '99' && campo('Descrição do pagamento', cfg.x_pag, (v) => setCfg({ ...cfg, x_pag: v }))}
                  {campo('Informações complementares', cfg.inf_cpl, (v) => setCfg({ ...cfg, inf_cpl: v }))}
                </div>
              </div>

              <div className="card p-4 space-y-3">
                <div className="font-medium text-gray-800">NFC-e (CSC) e intermediador</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {campo('ID do CSC (ex.: 000001)', cfg.csc_id, (v) => setCfg({ ...cfg, csc_id: so(v) }))}
                  {campo('CNPJ do intermediador (plataforma)', cfg.intermediador_cnpj, (v) => setCfg({ ...cfg, intermediador_cnpj: so(v) }))}
                  {campo('Identificação no intermediador', cfg.intermediador_id, (v) => setCfg({ ...cfg, intermediador_id: v }))}
                </div>
                <div className="text-xs text-gray-600">
                  O código CSC é secreto e fica só na Vercel: {dados?.segredos?.variavel}_HOMOLOG {dados?.segredos?.csc_homologacao ? '✅' : '❌ não cadastrado'} · {dados?.segredos?.variavel} {dados?.segredos?.csc_producao ? '✅' : '❌ não cadastrado'}
                </div>
              </div>

              {produtos.length > 0 && (
                <div className="card p-4 space-y-2">
                  <div className="font-medium text-gray-800">Produtos da plataforma → produto na nota</div>
                  <div className="text-xs text-gray-500">Deixe em branco para usar o produto padrão. Cada nome que vem na planilha pode ter descrição, NCM e CFOP próprios.</div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead><tr className="text-left text-gray-500"><th className="py-1 pr-2">Na plataforma</th><th className="pr-2">Descrição na nota</th><th className="pr-2">NCM</th><th className="pr-2">CFOP</th></tr></thead>
                      <tbody>
                        {produtos.map((p, i) => (
                          <tr key={p.nome_origem} className="border-t border-gray-100">
                            <td className="py-1 pr-2 text-gray-700">{p.nome_origem}</td>
                            {['descricao', 'ncm', 'cfop'].map((k) => (
                              <td key={k} className="pr-2"><input value={p[k] || ''} onChange={(e) => setProdutos((ps) => ps.map((x, j) => (j === i ? { ...x, [k]: k === 'descricao' ? e.target.value : so(e.target.value) } : x)))} className="w-full border border-gray-200 rounded px-2 py-1 text-sm" /></td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <button onClick={salvar} disabled={salvando} className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50">
                  {salvando ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Salvar configuração
                </button>
                <button onClick={testarConexao} disabled={!dados?.config} className="inline-flex items-center gap-2 border border-gray-200 hover:bg-gray-50 text-sm px-3 py-2 rounded-lg disabled:opacity-50">
                  <PlugZap className="w-4 h-4" /> Testar conexão com a SEFAZ
                </button>
              </div>
            </div>
          )}

          {aba === 'vendas' && (
            <div className="space-y-4">
              <div className="card p-4 space-y-3">
                <div className="flex flex-wrap gap-2 items-center">
                  <input ref={arquivoRef} type="file" accept=".csv,.xlsx" className="hidden" onChange={(e) => lerArquivo(e.target.files[0])} />
                  <button onClick={() => arquivoRef.current?.click()} disabled={emitindo} className="inline-flex items-center gap-2 border border-gray-200 hover:bg-gray-50 text-sm px-3 py-2 rounded-lg disabled:opacity-50">
                    <Upload className="w-4 h-4" /> Importar planilha de vendas
                  </button>
                  {!emitindo ? (
                    <button onClick={() => emitir()} disabled={!dados?.config || !(c.pendente || c.rejeitada || c.emitindo)} className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50">
                      <Send className="w-4 h-4" /> Emitir pendentes ({(c.pendente || 0) + (c.rejeitada || 0) + (c.emitindo || 0)}) · {cfg.ambiente === 'producao' ? 'PRODUÇÃO' : 'homologação'}
                    </button>
                  ) : (
                    <button onClick={() => { parar.current = true }} className="inline-flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white text-sm font-medium px-4 py-2 rounded-lg">
                      <Square className="w-4 h-4" /> Parar
                    </button>
                  )}
                  {selecionadas.size > 0 && (
                    <>
                      <button onClick={() => emitir([...selecionadas])} disabled={emitindo} className="inline-flex items-center gap-2 border border-gray-200 hover:bg-gray-50 text-sm px-3 py-2 rounded-lg"><Send className="w-4 h-4" /> Emitir selecionadas ({selecionadas.size})</button>
                      {filtro === 'ignorada'
                        ? <button onClick={() => ignorar(true)} className="inline-flex items-center gap-2 border border-gray-200 hover:bg-gray-50 text-sm px-3 py-2 rounded-lg"><Undo2 className="w-4 h-4" /> Voltar para pendentes</button>
                        : <button onClick={() => ignorar(false)} className="inline-flex items-center gap-2 border border-gray-200 hover:bg-gray-50 text-sm px-3 py-2 rounded-lg"><EyeOff className="w-4 h-4" /> Não emitir (ignorar)</button>}
                    </>
                  )}
                </div>
                <div className="text-xs text-gray-500">Planilha com as colunas id, cliente, valor, data_venda e produto (formato da Leona). Se trouxer cpf e endereço (logradouro, numero, bairro, cidade, uf, cep, ibge), a venda sai como NF-e. Vendas já importadas são ignoradas, então pode reenviar a mesma planilha sem duplicar.</div>

                {previa && (
                  <div className="border border-blue-200 bg-blue-50 rounded-lg p-3 text-sm space-y-2">
                    <div className="font-medium text-gray-800">Prévia — {previa.nome}</div>
                    <div className="text-gray-700">{previa.lista.length} venda(s) · {moeda(previa.total)} · com CPF: {previa.comCpf}</div>
                    <div className="text-xs text-gray-600">{Object.entries(previa.porProduto).sort((a, b) => b[1] - a[1]).map(([p, n]) => `${p}: ${n}`).join(' · ')}</div>
                    <div className="flex gap-2">
                      <button onClick={confirmarImportacao} disabled={carregando} className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm px-3 py-1.5 rounded-lg disabled:opacity-50">{carregando ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Importar</button>
                      <button onClick={() => setPrevia(null)} className="border border-gray-200 bg-white text-sm px-3 py-1.5 rounded-lg">Cancelar</button>
                    </div>
                  </div>
                )}

                {progresso && (
                  <div className="border border-gray-200 rounded-lg p-3 text-sm space-y-1">
                    <div className="flex items-center gap-2 text-gray-800">{emitindo && <Loader2 className="w-4 h-4 animate-spin" />} Emitidas: <b>{progresso.emitidas}</b> · Rejeitadas: <b>{progresso.rejeitadas}</b> · Erros: <b>{progresso.erros}</b> · Restantes: <b>{progresso.restantes}</b></div>
                    {progresso.ultimos?.length > 0 && <div className="text-xs text-red-700 break-words">Último motivo: {progresso.ultimos[0].motivo}</div>}
                  </div>
                )}
              </div>

              <div className="card overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 p-3 border-b border-gray-100">
                  <select value={filtro} onChange={(e) => setFiltro(e.target.value)} className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm">
                    {[['todas', 'Todas'], ...Object.entries(STATUS).map(([k, [r]]) => [k, r])].map(([k, r]) => <option key={k} value={k}>{r}</option>)}
                  </select>
                  <div className="text-sm text-gray-600">{vendas.length === 500 ? `Mostrando as primeiras 500 de ${filtro === 'todas' ? Object.values(c).reduce((x, y) => x + y, 0) : (c[filtro] ?? '')} venda(s) · soma das 500 exibidas: ${moeda(totalVendas)}` : `${vendas.length} venda(s) · ${moeda(totalVendas)}`}</div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 text-gray-500 text-left">
                      <tr>
                        <th className="p-2 w-8"><input type="checkbox" checked={vendas.length > 0 && selecionadas.size === vendas.length} onChange={(e) => setSelecionadas(e.target.checked ? new Set(vendas.map((v) => v.id)) : new Set())} /></th>
                        <th className="p-2">Data</th><th className="p-2">Comprador</th><th className="p-2">Produto</th><th className="p-2 text-right">Valor</th><th className="p-2">Situação</th><th className="p-2">Nota</th>
                      </tr>
                    </thead>
                    <tbody>
                      {vendas.map((v) => {
                        const [rot, cor] = STATUS[v.status] || [v.status, '']
                        return (
                          <tr key={v.id} className="border-t border-gray-100 align-top">
                            <td className="p-2"><input type="checkbox" checked={selecionadas.has(v.id)} onChange={(e) => setSelecionadas((s) => { const n = new Set(s); e.target.checked ? n.add(v.id) : n.delete(v.id); return n })} /></td>
                            <td className="p-2 whitespace-nowrap">{v.data_venda ? String(v.data_venda).slice(0, 10).split('-').reverse().join('/') : '-'}</td>
                            <td className="p-2 min-w-[10rem]">{v.comprador_nome || '-'}{v.comprador_cpf ? <div className="text-xs text-gray-500">CPF {v.comprador_cpf}</div> : null}</td>
                            <td className="p-2">{v.produto || '-'}</td>
                            <td className="p-2 text-right whitespace-nowrap">{moeda(v.valor)}</td>
                            <td className="p-2"><span className={`text-xs px-2 py-0.5 rounded-full ${cor}`}>{rot}</span>{v.motivo && <div className="text-xs text-red-700 mt-1 max-w-xs break-words">{v.motivo}</div>}</td>
                            <td className="p-2 text-xs text-gray-600 whitespace-nowrap">{v.numero ? `${v.modelo === '65' ? 'NFC-e' : 'NF-e'} ${v.numero}/${v.serie}${v.ambiente !== 'producao' ? ' (homolog.)' : ''}` : '-'}
                              {v.status === 'emitida' && (
                                <button onClick={() => setCancelando({ venda: v, justificativa: '' })} className="ml-2 inline-flex items-center gap-1 text-red-600 hover:underline"><XCircle className="w-3.5 h-3.5" /> Cancelar</button>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                      {!vendas.length && <tr><td colSpan={7} className="p-6 text-center text-gray-500">Nenhuma venda nesta situação.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
