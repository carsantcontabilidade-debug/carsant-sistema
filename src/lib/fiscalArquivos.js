// Utilitários de arquivos da automação fiscal: leitura dos CSV do portal NFENC (SEFAZ-BA),
// geração de planilha Excel (.xlsx) sem biblioteca extra e gravação com escolha de pasta.

const soDigitos = (s) => String(s || '').replace(/\D/g, '')

// "03/11/2026 14:35:00" -> ISO com fuso da Bahia
function dataPortal(s) {
  const m = String(s || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/)
  if (!m) return null
  return `${m[3]}-${m[2]}-${m[1]}T${m[4] || '00'}:${m[5] || '00'}:${m[6] || '00'}-03:00`
}
const valorPortal = (s) => Number(String(s || '').trim().replace(/\./g, '').replace(',', '.')) || 0

// Lê o CSV do portal (consulta de emitente ou de destinatário) e devolve { tipo, linhas }
export function lerCsvPortal(texto) {
  const linhas = texto.split(/\r?\n/).filter((l) => l.trim())
  if (!linhas.length) throw new Error('Arquivo vazio.')
  const cab = linhas[0].split(';').map((c) => c.trim().toLowerCase())
  let tipo
  if (cab.some((c) => c.includes('destinatario'))) tipo = 'emitidas'
  else if (cab.some((c) => c.includes('emitente'))) tipo = 'destinadas'
  else throw new Error('não parece um relatório do portal NFENC (consulta de emitente ou de destinatário).')
  const idx = (t) => cab.findIndex((c) => c.includes(t))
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
  if (!out.length) throw new Error('nenhuma nota encontrada no arquivo.')
  return { tipo, linhas: out }
}

// ---------- Planilha .xlsx mínima (várias abas, cabeçalho em negrito, números de verdade) ----------
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // remove caracteres de controle inválidos em XML
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
function colLetra(i) {
  let s = ''
  i += 1
  while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26) }
  return s
}
function folhaXml(linhas) {
  const larguras = (linhas[0] || []).map((_, ci) => Math.min(60, Math.max(10, ...linhas.slice(0, 300).map((l) => String(l[ci] ?? '').length + 2))))
  const cols = `<cols>${larguras.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
  const rows = linhas.map((l, ri) => `<row r="${ri + 1}">${l.map((v, ci) => {
    const ref = `${colLetra(ci)}${ri + 1}`
    const estilo = ri === 0 ? ' s="1"' : (typeof v === 'number' ? ' s="2"' : '')
    if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${estilo}><v>${v}</v></c>`
    if (v === null || v === undefined || v === '') return ''
    return `<c r="${ref}" t="inlineStr"${estilo}><is><t xml:space="preserve">${esc(v)}</t></is></c>`
  }).join('')}</row>`).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols}<sheetData>${rows}</sheetData></worksheet>`
}

// abas: [{ nome, linhas: [[cabeçalho...], [valores...]] }]  -> Blob .xlsx
export async function gerarXlsx(abas) {
  const { default: JSZip } = await import('jszip')
  const z = new JSZip()
  const nomes = abas.map((a, i) => (a.nome || `Aba${i + 1}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31))
  z.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${abas.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`)
  z.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')
  z.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${nomes.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`)
  z.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${abas.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${abas.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`)
  z.file('xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F3B57"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>')
  abas.forEach((a, i) => z.file(`xl/worksheets/sheet${i + 1}.xml`, folhaXml(a.linhas)))
  return z.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

// Grava o arquivo deixando o usuário escolher a pasta (Chrome/Edge); nos demais navegadores, baixa normalmente.
export async function salvarComEscolha(blob, nome, { descricao = 'Arquivo', mime, extensao } = {}) {
  if (window.showSaveFilePicker) {
    try {
      const h = await window.showSaveFilePicker({
        suggestedName: nome,
        types: mime && extensao ? [{ description: descricao, accept: { [mime]: [extensao] } }] : undefined,
      })
      const w = await h.createWritable()
      await w.write(blob)
      await w.close()
      return true
    } catch (e) {
      if (e?.name === 'AbortError') return false
      // se o navegador bloquear, cai para o download comum
    }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = nome
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
  return true
}

// ---------- Leitura de planilha (.xlsx ou .csv) como matriz de textos ----------
function letraParaIndice(ref) {
  const m = String(ref).match(/^([A-Z]+)/)
  if (!m) return 0
  let n = 0
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

// Lê .xlsx/.csv. Com { todasAbas: true } devolve [{ nome, linhas }] de todas as abas do .xlsx.
export async function lerPlanilha(arquivo, opcoes = {}) {
  const nome = arquivo.name.toLowerCase()
  const buf = await arquivo.arrayBuffer()
  if (nome.endsWith('.csv') || nome.endsWith('.txt')) {
    let texto = new TextDecoder('utf-8').decode(buf)
    if (texto.includes('�')) texto = new TextDecoder('windows-1252').decode(buf)
    texto = texto.replace(/^﻿/, '')
    const primeira = texto.split(/\r?\n/)[0] || ''
    const sep = (primeira.match(/;/g) || []).length >= (primeira.match(/,/g) || []).length ? ';' : ','
    return texto.split(/\r?\n/).filter((l) => l.trim()).map((l) => {
      const out = []
      let atual = '', aspas = false
      for (let i = 0; i < l.length; i++) {
        const c = l[i]
        if (c === '"') { if (aspas && l[i + 1] === '"') { atual += '"'; i++ } else aspas = !aspas }
        else if (c === sep && !aspas) { out.push(atual.trim()); atual = '' }
        else atual += c
      }
      out.push(atual.trim())
      return out
    })
  }
  if (!nome.endsWith('.xlsx')) throw new Error('Use uma planilha .xlsx ou .csv (se for .xls antigo, salve como .xlsx no Excel).')
  const { default: JSZip } = await import('jszip')
  const z = await JSZip.loadAsync(buf)
  const parser = new DOMParser()
  const xml = async (p) => { const f = z.file(p); return f ? parser.parseFromString(await f.async('string'), 'application/xml') : null }
  const wb = await xml('xl/workbook.xml')
  const rels = await xml('xl/_rels/workbook.xml.rels')
  const ss = await xml('xl/sharedStrings.xml')
  const compartilhadas = ss ? Array.from(ss.getElementsByTagName('si')).map((si) => Array.from(si.getElementsByTagName('t')).map((t) => t.textContent).join('')) : []
  const alvos = new Map()
  for (const r of rels ? Array.from(rels.getElementsByTagName('Relationship')) : []) alvos.set(r.getAttribute('Id'), r.getAttribute('Target'))
  const abas = []
  for (const [i, sh] of Array.from(wb?.getElementsByTagName('sheet') || []).entries()) {
    const alvo = alvos.get(sh.getAttribute('r:id')) || `worksheets/sheet${i + 1}.xml`
    const caminho = alvo.startsWith('/') ? alvo.slice(1) : `xl/${alvo.replace(/^\.\//, '')}`
    const folha = await xml(caminho)
    if (!folha) continue
    const linhas = []
    for (const row of Array.from(folha.getElementsByTagName('row'))) {
      const l = []
      for (const c of Array.from(row.getElementsByTagName('c'))) {
        const idx = letraParaIndice(c.getAttribute('r') || '')
        const t = c.getAttribute('t')
        let v = ''
        if (t === 's') v = compartilhadas[Number(c.getElementsByTagName('v')[0]?.textContent)] ?? ''
        else if (t === 'inlineStr') v = Array.from(c.getElementsByTagName('t')).map((x) => x.textContent).join('')
        else v = c.getElementsByTagName('v')[0]?.textContent ?? ''
        l[idx] = String(v).trim()
      }
      linhas.push(Array.from(l, (x) => x ?? ''))
    }
    abas.push({ nome: sh.getAttribute('name') || `Aba ${i + 1}`, linhas: linhas.filter((l) => l.some((x) => x)) })
  }
  if (!abas.length) throw new Error('Não encontrei nenhuma aba na planilha.')
  if (opcoes.todasAbas) return abas
  return abas[0].linhas
}

// CNPJ guardado como número no Excel perde o zero à esquerda: completa para 14 dígitos
export function normalizarCnpj(v) {
  let d = String(v || '').replace(/\D/g, '')
  if (/e\+?\d+/i.test(String(v))) d = String(Math.round(Number(v)))
  if (d.length >= 12 && d.length < 14) d = d.padStart(14, '0')
  return d
}

// ---------- XML de NF-e/NFC-e (procNFe) para importação ----------
// Devolve os dados principais da nota, ou lança erro com o motivo.
export function lerXmlNfe(texto) {
  const d = new DOMParser().parseFromString(String(texto).replace(/^﻿/, ''), 'application/xml')
  if (d.getElementsByTagName('parsererror').length) throw new Error('XML inválido')
  const um = (pai, tag) => (pai ? pai.getElementsByTagName(tag)[0] : null)
  const t = (pai, tag) => um(pai, tag)?.textContent?.trim() ?? ''
  const infNFe = um(d, 'infNFe')
  if (!infNFe) {
    if (um(d, 'procEventoNFe') || um(d, 'evento')) throw new Error('arquivo de evento (não é nota)')
    throw new Error('não é XML de NF-e')
  }
  const chave = String(infNFe.getAttribute('Id') || '').replace(/^NFe/, '')
  if (!/^\d{44}$/.test(chave)) throw new Error('chave de acesso inválida')
  const ide = um(infNFe, 'ide'), emit = um(infNFe, 'emit'), dest = um(infNFe, 'dest'), tot = um(infNFe, 'ICMSTot')
  const prot = um(d, 'infProt')
  const cStat = t(prot, 'cStat')
  const dhEmi = t(ide, 'dhEmi') || (t(ide, 'dEmi') ? `${t(ide, 'dEmi')}T12:00:00-03:00` : '')
  return {
    chave,
    modelo: t(ide, 'mod'),
    numero: t(ide, 'nNF'),
    serie: t(ide, 'serie'),
    tpNF: t(ide, 'tpNF'),
    dhEmi,
    competencia: dhEmi ? dhEmi.slice(0, 7) : null,
    cnpjEmitente: t(emit, 'CNPJ') || t(emit, 'CPF'),
    nomeEmitente: t(emit, 'xNome'),
    cnpjDestinatario: t(dest, 'CNPJ') || t(dest, 'CPF'),
    nomeDestinatario: t(dest, 'xNome'),
    valor: Number(t(tot, 'vNF')) || 0,
    protocolo: t(prot, 'nProt') || null,
    autorizada: ['100', '150'].includes(cStat),
    temProtocolo: !!prot,
    xml: String(texto).replace(/^﻿/, ''),
  }
}

// Lê arquivos .xml soltos e .zip (com subpastas) e devolve [{ nome, texto }]
export async function lerArquivosXml(arquivos, limite = 5000) {
  const out = []
  for (const f of arquivos) {
    if (/\.xml$/i.test(f.name)) {
      out.push({ nome: f.name, texto: await f.text() })
    } else if (/\.zip$/i.test(f.name)) {
      const { default: JSZip } = await import('jszip')
      const z = await JSZip.loadAsync(await f.arrayBuffer())
      for (const [caminho, item] of Object.entries(z.files)) {
        if (item.dir || !/\.xml$/i.test(caminho)) continue
        out.push({ nome: `${f.name}/${caminho}`, texto: await item.async('string') })
        if (out.length >= limite) break
      }
    }
    if (out.length >= limite) break
  }
  return out
}
