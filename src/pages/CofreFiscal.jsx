import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { abrirPfx, senhasDoNome } from '../lib/certificadoA1'
import { lerPlanilha, normalizarCnpj } from '../lib/fiscalArquivos'
import { Loader2, KeyRound, FolderOpen, FileUp, ShieldCheck, Copy, AlertTriangle, CheckCircle2, Search, Upload } from 'lucide-react'

// Cofre fiscal: certificados A1 dos clientes e senhas do portal SEFAZ-BA, guardados
// criptografados. Os certificados são abertos NO NAVEGADOR (a senha do .pfx não é enviada
// nem guardada); o servidor recebe só o certificado já aberto e o guarda cifrado.

const fmtDoc = (c) => {
  const s = String(c || '').replace(/\D/g, '')
  if (s.length === 14) return s.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
  if (s.length === 11) return s.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')
  return c || ''
}
const dataBR = (d) => (d ? new Date(String(d).length === 10 ? `${d}T12:00:00` : d).toLocaleDateString('pt-BR') : '')
const diasAte = (d) => (d ? Math.floor((new Date(String(d).length === 10 ? `${d}T12:00:00` : d) - new Date()) / 86400000) : null)
const soDigitos = (s) => String(s || '').replace(/\D/g, '')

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

// percorre uma pasta arrastada (Chrome/Edge) e devolve os arquivos .pfx/.p12
async function arquivosDaEntrada(entrada, caminho = '') {
  if (entrada.isFile) {
    if (!/\.(pfx|p12)$/i.test(entrada.name)) return []
    const f = await new Promise((ok, erro) => entrada.file(ok, erro))
    return [{ arquivo: f, caminho: caminho + entrada.name }]
  }
  if (entrada.isDirectory) {
    const leitor = entrada.createReader()
    const todos = []
    for (;;) {
      const lote = await new Promise((ok, erro) => leitor.readEntries(ok, erro))
      if (!lote.length) break
      todos.push(...lote)
    }
    const out = []
    for (const e of todos) out.push(...await arquivosDaEntrada(e, `${caminho}${entrada.name}/`))
    return out
  }
  return []
}

function Selo({ cor, children }) {
  return <span className={`text-xs px-2 py-0.5 rounded-full border whitespace-nowrap ${cor}`}>{children}</span>
}

export default function CofreFiscal() {
  const [aba, setAba] = useState('situacao')
  const [situacao, setSituacao] = useState([])
  const [escritorio, setEscritorio] = useState([])
  const [carregando, setCarregando] = useState(true)
  const [busca, setBusca] = useState('')
  const [soPendencias, setSoPendencias] = useState(false)

  // certificados
  const [senhasPadrao, setSenhasPadrao] = useState('')
  const [lidos, setLidos] = useState([])
  const [processando, setProcessando] = useState(null)
  const [salvandoCert, setSalvandoCert] = useState(false)
  const [retornoCert, setRetornoCert] = useState(null)
  const [arrastando, setArrastando] = useState(false)
  const pastaRef = useRef(null)
  const arquivosRef = useRef(null)

  // senhas do portal
  const [planilha, setPlanilha] = useState(null)
  const [linhaCab, setLinhaCab] = useState(0)
  const [colCnpj, setColCnpj] = useState('')
  const [colUsuario, setColUsuario] = useState('')
  const [colSenha, setColSenha] = useState('')
  const [salvandoSenhas, setSalvandoSenhas] = useState(false)
  const [retornoSenhas, setRetornoSenhas] = useState(null)
  const planilhaRef = useRef(null)

  useEffect(() => { carregar() }, [])

  async function carregar() {
    setCarregando(true)
    const [{ data }, { data: esc }] = await Promise.all([
      supabase.from('cofre_situacao').select('*').order('nome'),
      supabase.from('certificados_clientes').select('cnpj, titular, emissor, validade_fim, ultima_captura_em, status').eq('escritorio', true),
    ])
    setSituacao(data || [])
    setEscritorio(esc || [])
    setCarregando(false)
  }

  const lista = useMemo(() => {
    const t = busca.trim().toLowerCase()
    return situacao.filter((s) => {
      if (soPendencias) {
        const d = diasAte(s.validade_fim)
        const ok = s.cnpj_certificado && d !== null && d > 30 && s.senha_portal_cadastrada
        if (ok) return false
      }
      if (!t) return true
      return (s.nome || '').toLowerCase().includes(t) || soDigitos(s.cnpj).includes(soDigitos(t) || '§')
    })
  }, [situacao, busca, soPendencias])

  const resumo = useMemo(() => {
    let comCert = 0, vencendo = 0, vencidos = 0, comSenha = 0
    for (const s of situacao) {
      if (s.cnpj_certificado) {
        comCert++
        const d = diasAte(s.validade_fim)
        if (d !== null && d < 0) vencidos++
        else if (d !== null && d <= 30) vencendo++
      }
      if (s.senha_portal_cadastrada) comSenha++
    }
    return { total: situacao.length, comCert, vencendo, vencidos, comSenha }
  }, [situacao])

  async function copiarSenha(s) {
    try {
      const r = await chamarApi({ tipo: 'cofre-ver-senha', cliente_id: s.cliente_id })
      await navigator.clipboard.writeText(r.senha)
      alert(`Senha do portal de ${s.nome} copiada.\nUsuário: ${r.usuario}\n\nCole no portal com Ctrl+V. (O acesso fica registrado.)`)
    } catch (e) {
      alert(`Não foi possível copiar: ${e.message}`)
    }
  }

  // ---------- Certificados ----------
  async function processarArquivos(itens) {
    if (!itens.length) { alert('Nenhum arquivo .pfx ou .p12 encontrado.'); return }
    const padroes = senhasPadrao.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    const res = []
    setRetornoCert(null)
    for (let i = 0; i < itens.length; i++) {
      const { arquivo, caminho } = itens[i]
      setProcessando({ atual: i + 1, total: itens.length, nome: arquivo.name })
      await new Promise((r) => setTimeout(r, 0)) // deixa a tela atualizar
      const linha = { id: `${caminho}-${i}`, arquivo, caminho, nome: arquivo.name }
      try {
        const buf = await arquivo.arrayBuffer()
        const info = abrirPfx(buf, [...senhasDoNome(arquivo.name), ...padroes])
        const dias = diasAte(info.validade_fim)
        Object.assign(linha, info, { senhaUsada: undefined, status: dias < 0 ? 'vencido' : (info.cnpj ? 'ok' : 'sem_cnpj'), dias })
      } catch (e) {
        linha.status = e.message === 'SENHA' ? 'senha' : 'invalido'
      }
      res.push(linha)
    }
    setProcessando(null)
    // por CNPJ, fica só o válido com maior validade
    const melhor = new Map()
    for (const l of res) {
      if (l.status !== 'ok') continue
      const atual = melhor.get(l.cnpj)
      if (!atual || new Date(l.validade_fim) > new Date(atual.validade_fim)) melhor.set(l.cnpj, l)
    }
    for (const l of res) if (l.status === 'ok' && melhor.get(l.cnpj) !== l) l.status = 'duplicado'
    setLidos(res)
  }

  async function tentarSenha(linha, senha) {
    try {
      const info = abrirPfx(await linha.arquivo.arrayBuffer(), [senha])
      const dias = diasAte(info.validade_fim)
      setLidos((ls) => {
        const novo = ls.map((l) => (l.id === linha.id ? { ...l, ...info, senhaUsada: undefined, status: dias < 0 ? 'vencido' : (info.cnpj ? 'ok' : 'sem_cnpj'), dias } : l))
        const outro = novo.find((l) => l.id !== linha.id && l.status === 'ok' && l.cnpj === info.cnpj)
        if (outro && dias >= 0) {
          const manter = new Date(outro.validade_fim) >= new Date(info.validade_fim) ? outro.id : linha.id
          return novo.map((l) => (l.cnpj === info.cnpj && l.status === 'ok' && l.id !== manter ? { ...l, status: 'duplicado' } : l))
        }
        return novo
      })
    } catch {
      alert('Senha não confere para este arquivo.')
    }
  }

  async function salvarCertificados() {
    const prontos = lidos.filter((l) => l.status === 'ok')
    if (!prontos.length) return
    setSalvandoCert(true)
    const todos = []
    try {
      for (let i = 0; i < prontos.length; i += 15) {
        const lote = prontos.slice(i, i + 15).map((l) => ({
          cnpj: l.cnpj, certPem: l.certPem, keyPem: l.keyPem, titular: l.titular, emissor: l.emissor, validade_fim: l.validade_fim,
          escritorio: !!l.escritorio,
        }))
        const r = await chamarApi({ tipo: 'cofre-certificados', itens: lote })
        todos.push(...r.resultado)
      }
      setRetornoCert(todos)
      // apaga da memória da tela os certificados abertos
      setLidos((ls) => ls.map((l) => ({ ...l, certPem: undefined, keyPem: undefined, status: l.status === 'ok' ? 'enviado' : l.status })))
      carregar()
    } catch (e) {
      alert(`Erro ao salvar: ${e.message}`)
    } finally {
      setSalvandoCert(false)
    }
  }

  async function aoSoltar(e) {
    e.preventDefault()
    setArrastando(false)
    const itens = [...(e.dataTransfer.items || [])]
    const out = []
    for (const it of itens) {
      const entrada = it.webkitGetAsEntry?.()
      if (entrada) out.push(...await arquivosDaEntrada(entrada))
      else if (it.kind === 'file') { const f = it.getAsFile(); if (f && /\.(pfx|p12)$/i.test(f.name)) out.push({ arquivo: f, caminho: f.name }) }
    }
    processarArquivos(out)
  }

  // ---------- Senhas do portal ----------
  async function abrirPlanilha(f) {
    if (!f) return
    try {
      let abas = await lerPlanilha(f, { todasAbas: true })
      if (abas.length && Array.isArray(abas[0])) abas = [{ nome: 'Planilha', linhas: abas }] // .csv
      abas = abas.filter((a) => a.linhas.length)
      if (!abas.length) throw new Error('Planilha vazia.')
      // sugere a aba com mais linhas que têm CNPJ, usuário e senha preenchidos
      const pontuar = (a) => { const c = acharCabecalho(a.linhas); return contarValidas(a.linhas, c) }
      const melhor = abas.reduce((m, a, i) => (pontuar(a) > pontuar(abas[m]) ? i : m), 0)
      setRetornoSenhas(null)
      escolherAba({ nome: f.name, abas }, melhor)
    } catch (e) {
      alert(e.message)
    } finally {
      if (planilhaRef.current) planilhaRef.current.value = ''
    }
  }

  function acharCabecalho(linhas) {
    const i = linhas.slice(0, 10).findIndex((l) => l.some((c) => /senha/i.test(String(c))))
    const cab = i >= 0 ? i : 0
    const l = linhas[cab] || []
    const acha = (re) => l.findIndex((c) => re.test(String(c).toLowerCase()))
    return { linha: cab, cnpj: acha(/cnpj|inscri..o federal/), usuario: acha(/usu.rio|login|usuario/), senha: acha(/senha/) }
  }
  function contarValidas(linhas, c) {
    if (c.cnpj < 0 || c.usuario < 0 || c.senha < 0) return 0
    return linhas.slice(c.linha + 1).filter((l) => normalizarCnpj(l[c.cnpj]).length === 14 && String(l[c.usuario] || '').trim() && String(l[c.senha] || '')).length
  }
  function escolherAba(arq, idx) {
    const aba = arq.abas[idx]
    const c = acharCabecalho(aba.linhas)
    setPlanilha({ nome: arq.nome, abas: arq.abas, abaIdx: idx, linhas: aba.linhas })
    setLinhaCab(c.linha)
    adivinharColunas(aba.linhas[c.linha] || [])
  }

  function adivinharColunas(cab) {
    const acha = (re) => { const i = cab.findIndex((c) => re.test(String(c).toLowerCase())); return i >= 0 ? String(i) : '' }
    setColCnpj(acha(/cnpj|inscri..o federal/))
    setColUsuario(acha(/usu.rio|login|usuario/))
    setColSenha(acha(/senha/))
  }

  const linhasSenha = useMemo(() => {
    if (!planilha || colCnpj === '' || colUsuario === '' || colSenha === '') return []
    return planilha.linhas.slice(linhaCab + 1).map((l) => ({
      cnpj: normalizarCnpj(l[Number(colCnpj)]),
      usuario: String(l[Number(colUsuario)] || '').trim(),
      senha: String(l[Number(colSenha)] || ''),
    })).filter((l) => l.cnpj.length === 14 && l.usuario && l.senha)
  }, [planilha, linhaCab, colCnpj, colUsuario, colSenha])

  async function salvarSenhas() {
    if (!linhasSenha.length) return
    setSalvandoSenhas(true)
    try {
      const r = await chamarApi({ tipo: 'cofre-senhas', itens: linhasSenha })
      setRetornoSenhas(r)
      setPlanilha(null) // tira a planilha da memória da tela
      carregar()
    } catch (e) {
      alert(`Erro ao salvar: ${e.message}`)
    } finally {
      setSalvandoSenhas(false)
    }
  }

  const cnpjsClientes = useMemo(() => new Set(situacao.map((s) => soDigitos(s.cnpj))), [situacao])
  const contagemLidos = lidos.reduce((a, l) => { a[l.status] = (a[l.status] || 0) + 1; return a }, {})
  const cab = planilha ? planilha.linhas[linhaCab] || [] : []
  const opcoesCol = cab.map((c, i) => <option key={i} value={i}>{`${String.fromCharCode(65 + (i % 26))} — ${c || '(sem título)'}`}</option>)

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2"><KeyRound className="w-6 h-6" /> Cofre Fiscal</h1>
        <p className="text-sm text-gray-500 mt-1">Certificados A1 dos clientes (usados na captura automática da SEFAZ) e senhas do portal SEFAZ-BA, guardados criptografados.</p>
      </div>

      <div className="flex flex-wrap gap-3">
        <div className="card p-4 flex-1 min-w-[180px]"><div className="text-xs text-gray-500">Clientes</div><div className="text-xl font-semibold">{resumo.total}</div></div>
        <div className="card p-4 flex-1 min-w-[180px]"><div className="text-xs text-gray-500">Com certificado no sistema</div><div className="text-xl font-semibold text-green-700">{resumo.comCert}</div></div>
        <div className="card p-4 flex-1 min-w-[180px]"><div className="text-xs text-gray-500">Vencendo em 30 dias / vencidos</div><div className="text-xl font-semibold text-amber-700">{resumo.vencendo} / <span className="text-red-600">{resumo.vencidos}</span></div></div>
        <div className="card p-4 flex-1 min-w-[180px]"><div className="text-xs text-gray-500">Com senha do portal</div><div className="text-xl font-semibold text-blue-700">{resumo.comSenha}</div></div>
      </div>

      <div className="flex gap-2 border-b border-gray-200">
        {[['situacao', 'Situação por cliente'], ['certificados', 'Importar certificados'], ['senhas', 'Importar senhas do portal']].map(([id, label]) => (
          <button key={id} onClick={() => setAba(id)}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px ${aba === id ? 'border-brand-600 text-brand-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>{label}</button>
        ))}
      </div>

      {aba === 'situacao' && (
        <div className="space-y-3">
          <div className={`card p-4 text-sm ${escritorio.length ? '' : 'border-amber-200 bg-amber-50'}`}>
            <div className="font-medium text-gray-800">Certificado do escritório (captura das notas de SAÍDA via autXML)</div>
            {escritorio.length ? escritorio.map((e) => (
              <div key={e.cnpj} className="text-gray-600 mt-1">
                {e.titular} — {fmtDoc(e.cnpj)} · válido até {dataBR(e.validade_fim)}
                {e.ultima_captura_em ? ` · última captura ${new Date(e.ultima_captura_em).toLocaleString('pt-BR')}` : ' · aguardando 1ª captura'}
              </div>
            )) : (
              <div className="text-amber-800 mt-1">
                Ainda não cadastrado. Importe o certificado A1 da CARSANT em “Importar certificados” e marque “é o certificado do escritório”.
                Depois, cada cliente deve informar o CNPJ da CARSANT no campo de autorizados a baixar o XML (autXML) do seu emissor.
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-3 items-center">
            <div className="relative flex-1 min-w-[240px]">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Cliente ou CNPJ"
                className="w-full border border-gray-200 rounded-lg pl-9 pr-3 py-2 text-sm" />
            </div>
            <label className="text-sm text-gray-600 inline-flex items-center gap-2">
              <input type="checkbox" checked={soPendencias} onChange={(e) => setSoPendencias(e.target.checked)} /> só pendências
            </label>
          </div>
          {carregando ? <div className="flex justify-center h-32 items-center"><Loader2 className="w-7 h-7 animate-spin text-brand-600" /></div> : (
            <div className="card overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-100 text-gray-700">
                    <th className="text-left px-4 py-2.5 font-semibold">Cliente</th>
                    <th className="text-left px-3 py-2.5 font-semibold">Certificado A1</th>
                    <th className="text-left px-3 py-2.5 font-semibold">Captura</th>
                    <th className="text-left px-4 py-2.5 font-semibold">Portal SEFAZ-BA</th>
                  </tr>
                </thead>
                <tbody>
                  {lista.map((s) => {
                    const d = diasAte(s.validade_fim)
                    return (
                      <tr key={`${s.cliente_id}-${s.cnpj_certificado || ''}`} className="border-b border-gray-50 hover:bg-gray-50">
                        <td className="px-4 py-2"><div className="font-medium text-gray-800">{s.nome}</div><div className="text-xs text-gray-500">{fmtDoc(s.cnpj)}</div></td>
                        <td className="px-3 py-2">
                          {!s.cnpj_certificado ? <Selo cor="bg-gray-50 text-gray-500 border-gray-200">sem certificado</Selo> : (
                            <div className="space-y-0.5">
                              <Selo cor={d < 0 ? 'bg-red-50 text-red-700 border-red-200' : d <= 30 ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-green-50 text-green-700 border-green-200'}>
                                {d < 0 ? `vencido em ${dataBR(s.validade_fim)}` : `válido até ${dataBR(s.validade_fim)}${d <= 30 ? ` (${d} dias)` : ''}`}
                              </Selo>
                              <div className="text-xs text-gray-400">{s.emissor}{s.origem !== 'cofre' ? ' · cadastrado na Vercel' : ''}</div>
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2 text-xs text-gray-500">{s.cnpj_certificado ? (s.ultima_captura_em ? `última: ${new Date(s.ultima_captura_em).toLocaleString('pt-BR')}` : 'aguardando 1ª captura') : ''}</td>
                        <td className="px-4 py-2">
                          {s.senha_portal_cadastrada ? (
                            <div className="flex items-center gap-2">
                              <span className="text-gray-700">{s.usuario_portal}</span>
                              <button onClick={() => copiarSenha(s)} className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100">
                                <Copy className="w-3 h-3" /> copiar senha
                              </button>
                            </div>
                          ) : <Selo cor="bg-gray-50 text-gray-500 border-gray-200">sem senha</Selo>}
                        </td>
                      </tr>
                    )
                  })}
                  {!lista.length && <tr><td colSpan={4} className="px-4 py-8 text-center text-gray-500">Nenhum cliente com esses filtros.</td></tr>}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {aba === 'certificados' && (
        <div className="space-y-4">
          <div className="card p-4 space-y-3">
            <div className="text-sm text-gray-600">
              <b>1.</b> Se costuma usar senhas padrão, digite-as abaixo (uma por linha). O sistema também tenta a senha escrita no nome do arquivo.
              As senhas são usadas só neste navegador para abrir os arquivos — <b>não são enviadas nem guardadas</b>.
            </div>
            <textarea value={senhasPadrao} onChange={(e) => setSenhasPadrao(e.target.value)} rows={3} autoComplete="off" spellCheck={false}
              placeholder="senha padrão 1&#10;senha padrão 2" style={{ WebkitTextSecurity: 'disc' }}
              className="w-full max-w-md border border-gray-200 rounded-lg px-3 py-2 text-sm font-mono" />
            <div className="text-sm text-gray-600"><b>2.</b> Arraste a pasta das empresas (ex.: “1 - EMPRESAS”) para o quadro abaixo, ou escolha uma pasta / arquivos.</div>
            <div onDragOver={(e) => { e.preventDefault(); setArrastando(true) }} onDragLeave={() => setArrastando(false)} onDrop={aoSoltar}
              className={`border-2 border-dashed rounded-xl p-8 text-center ${arrastando ? 'border-brand-500 bg-brand-50' : 'border-gray-300'}`}>
              {processando ? (
                <div className="text-sm text-gray-600"><Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-brand-600" />
                  Abrindo {processando.atual} de {processando.total}: {processando.nome}</div>
              ) : (
                <>
                  <Upload className="w-8 h-8 mx-auto text-gray-400" />
                  <div className="text-sm text-gray-600 mt-2">Solte aqui a pasta com os certificados (.pfx / .p12) — subpastas incluídas</div>
                  <div className="flex justify-center gap-2 mt-3">
                    <input ref={pastaRef} type="file" webkitdirectory="" directory="" multiple className="hidden"
                      onChange={(e) => { processarArquivos([...e.target.files].filter((f) => /\.(pfx|p12)$/i.test(f.name)).map((f) => ({ arquivo: f, caminho: f.webkitRelativePath || f.name }))); e.target.value = '' }} />
                    <input ref={arquivosRef} type="file" accept=".pfx,.p12" multiple className="hidden"
                      onChange={(e) => { processarArquivos([...e.target.files].map((f) => ({ arquivo: f, caminho: f.name }))); e.target.value = '' }} />
                    <button onClick={() => pastaRef.current?.click()} className="inline-flex items-center gap-2 border border-gray-200 hover:bg-gray-50 text-sm px-3 py-2 rounded-lg"><FolderOpen className="w-4 h-4" /> Escolher pasta</button>
                    <button onClick={() => arquivosRef.current?.click()} className="inline-flex items-center gap-2 border border-gray-200 hover:bg-gray-50 text-sm px-3 py-2 rounded-lg"><FileUp className="w-4 h-4" /> Escolher arquivos</button>
                  </div>
                </>
              )}
            </div>
          </div>

          {lidos.length > 0 && (
            <div className="card overflow-x-auto">
              <div className="flex flex-wrap items-center gap-3 px-4 pt-3">
                <div className="text-sm text-gray-700 flex flex-wrap gap-x-4">
                  <span>Arquivos: <b>{lidos.length}</b></span>
                  <span className="text-green-700">prontos: <b>{contagemLidos.ok || 0}</b></span>
                  <span className="text-gray-500">vencidos: {contagemLidos.vencido || 0}</span>
                  <span className="text-gray-500">versões antigas: {contagemLidos.duplicado || 0}</span>
                  <span className="text-amber-700">senha não encontrada: {contagemLidos.senha || 0}</span>
                  <span className="text-gray-500">e-CPF/sem CNPJ: {contagemLidos.sem_cnpj || 0}</span>
                  {contagemLidos.invalido ? <span className="text-red-600">inválidos: {contagemLidos.invalido}</span> : null}
                </div>
                <div className="flex-1" />
                <button onClick={salvarCertificados} disabled={salvandoCert || !contagemLidos.ok}
                  className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50">
                  {salvandoCert ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />} Guardar {contagemLidos.ok || 0} no cofre
                </button>
              </div>
              <table className="w-full text-sm mt-2">
                <thead>
                  <tr className="border-b border-gray-100 text-gray-700">
                    <th className="text-left px-4 py-2 font-semibold">Arquivo</th>
                    <th className="text-left px-3 py-2 font-semibold">Titular / CNPJ</th>
                    <th className="text-left px-3 py-2 font-semibold">Validade</th>
                    <th className="text-left px-4 py-2 font-semibold">Situação</th>
                  </tr>
                </thead>
                <tbody>
                  {[...lidos].sort((a, b) => ['senha', 'ok', 'enviado', 'sem_cnpj', 'duplicado', 'vencido', 'invalido'].indexOf(a.status) - ['senha', 'ok', 'enviado', 'sem_cnpj', 'duplicado', 'vencido', 'invalido'].indexOf(b.status)).map((l) => (
                    <tr key={l.id} className="border-b border-gray-50">
                      <td className="px-4 py-2"><div className="text-gray-800">{l.nome}</div><div className="text-xs text-gray-400 truncate max-w-[360px]">{l.caminho}</div></td>
                      <td className="px-3 py-2">{l.titular ? <><div>{l.titular}</div><div className="text-xs text-gray-500">{fmtDoc(l.cnpj)}</div></> : ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap">{l.validade_fim ? dataBR(l.validade_fim) : ''}</td>
                      <td className="px-4 py-2">
                        {l.status === 'ok' && <Selo cor="bg-green-50 text-green-700 border-green-200">pronto para guardar</Selo>}
                        {l.status === 'ok' && !cnpjsClientes.has(soDigitos(l.cnpj)) && (
                          <label className="flex items-center gap-1 text-xs text-gray-600 mt-1">
                            <input type="checkbox" checked={!!l.escritorio}
                              onChange={(e) => setLidos((ls) => ls.map((x) => (x.id === l.id ? { ...x, escritorio: e.target.checked } : x)))} />
                            sem cliente com este CNPJ — <b>é o certificado do escritório (CARSANT)</b>
                          </label>
                        )}
                        {l.status === 'enviado' && <Selo cor="bg-blue-50 text-blue-700 border-blue-200">enviado</Selo>}
                        {l.status === 'vencido' && <Selo cor="bg-gray-50 text-gray-500 border-gray-200">vencido — ignorado</Selo>}
                        {l.status === 'duplicado' && <Selo cor="bg-gray-50 text-gray-500 border-gray-200">há versão mais nova</Selo>}
                        {l.status === 'sem_cnpj' && <Selo cor="bg-gray-50 text-gray-500 border-gray-200">e-CPF / sem CNPJ</Selo>}
                        {l.status === 'invalido' && <Selo cor="bg-red-50 text-red-700 border-red-200">arquivo inválido</Selo>}
                        {l.status === 'senha' && (
                          <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); const v = e.target.elements.s.value; e.target.reset(); tentarSenha(l, v) }}>
                            <input name="s" type="password" autoComplete="off" placeholder="senha deste arquivo" className="border border-amber-300 rounded px-2 py-1 text-xs w-40" />
                            <button className="text-xs px-2 py-1 rounded bg-amber-100 text-amber-800">abrir</button>
                          </form>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {retornoCert && (
            <div className="card p-4 text-sm space-y-1">
              <div className="font-medium text-gray-800 flex items-center gap-2"><CheckCircle2 className="w-4 h-4 text-green-600" />
                {retornoCert.filter((r) => r.ok).length} certificado(s) guardados no cofre — entram na captura automática.</div>
              {retornoCert.filter((r) => !r.ok).map((r) => (
                <div key={r.cnpj} className="text-amber-700 flex items-center gap-2"><AlertTriangle className="w-4 h-4" /> {r.titular} ({fmtDoc(r.cnpj)}): {r.erro}</div>
              ))}
            </div>
          )}
        </div>
      )}

      {aba === 'senhas' && (
        <div className="space-y-4">
          <div className="card p-4 space-y-3">
            <div className="text-sm text-gray-600">
              Escolha a planilha com os acessos do portal (.xlsx ou .csv). Ela é lida aqui no navegador; o sistema envia só CNPJ, usuário e senha, e a senha é guardada <b>criptografada</b>.
            </div>
            <input ref={planilhaRef} type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => abrirPlanilha(e.target.files[0])} />
            <button onClick={() => planilhaRef.current?.click()} className="inline-flex items-center gap-2 border border-gray-200 hover:bg-gray-50 text-sm px-3 py-2 rounded-lg"><FileUp className="w-4 h-4" /> Escolher planilha</button>

            {planilha && (
              <div className="space-y-3">
                <div className="text-sm text-gray-700">Planilha: <b>{planilha.nome}</b> — {planilha.linhas.length} linhas</div>
                <div className="flex flex-wrap gap-3 items-end">
                  {planilha.abas?.length > 1 && (
                    <label className="text-sm"><span className="block text-gray-600 mb-1">Aba</span>
                      <select value={planilha.abaIdx} onChange={(e) => escolherAba(planilha, Number(e.target.value))} className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm">
                        {planilha.abas.map((a, i) => <option key={i} value={i}>{a.nome}</option>)}
                      </select></label>
                  )}
                  <label className="text-sm"><span className="block text-gray-600 mb-1">Linha dos títulos</span>
                    <select value={linhaCab} onChange={(e) => { setLinhaCab(Number(e.target.value)); adivinharColunas(planilha.linhas[Number(e.target.value)] || []) }} className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm">
                      {planilha.linhas.slice(0, 10).map((l, i) => <option key={i} value={i}>{i + 1}: {l.filter(Boolean).slice(0, 3).join(' | ').slice(0, 50)}</option>)}
                    </select></label>
                  <label className="text-sm"><span className="block text-gray-600 mb-1">Coluna do CNPJ</span>
                    <select value={colCnpj} onChange={(e) => setColCnpj(e.target.value)} className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm"><option value="">—</option>{opcoesCol}</select></label>
                  <label className="text-sm"><span className="block text-gray-600 mb-1">Coluna do usuário SEFAZ</span>
                    <select value={colUsuario} onChange={(e) => setColUsuario(e.target.value)} className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm"><option value="">—</option>{opcoesCol}</select></label>
                  <label className="text-sm"><span className="block text-gray-600 mb-1">Coluna da senha SEFAZ</span>
                    <select value={colSenha} onChange={(e) => setColSenha(e.target.value)} className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm"><option value="">—</option>{opcoesCol}</select></label>
                </div>
                {linhasSenha.length > 0 && (
                  <div className="text-sm text-gray-600">
                    {linhasSenha.length} linha(s) válidas. Exemplo: {fmtDoc(linhasSenha[0].cnpj)} · usuário {linhasSenha[0].usuario} · senha {'•'.repeat(8)}
                  </div>
                )}
                <button onClick={salvarSenhas} disabled={salvandoSenhas || !linhasSenha.length}
                  className="inline-flex items-center gap-2 bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50">
                  {salvandoSenhas ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />} Guardar {linhasSenha.length} senha(s) no cofre
                </button>
              </div>
            )}
          </div>
          {retornoSenhas && (
            <div className="card p-4 text-sm space-y-1">
              <div className="font-medium text-gray-800 flex items-center gap-2"><CheckCircle2 className="w-4 h-4 text-green-600" /> {retornoSenhas.gravadas} senha(s) guardadas.</div>
              {retornoSenhas.sem_cliente?.length > 0 && (
                <div className="text-amber-700">CNPJs da planilha sem cliente cadastrado no sistema ({retornoSenhas.sem_cliente.length}): {retornoSenhas.sem_cliente.map(fmtDoc).join(', ')}</div>
              )}
              {retornoSenhas.invalidas > 0 && <div className="text-gray-500">{retornoSenhas.invalidas} linha(s) ignoradas (CNPJ, usuário ou senha vazios).</div>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
