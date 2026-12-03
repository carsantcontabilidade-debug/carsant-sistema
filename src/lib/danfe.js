// DANFE a partir do XML da NF-e (procNFe), gerado no navegador para visualizar e imprimir/salvar em PDF.
// Representação para consulta interna — o documento fiscal válido é o XML autorizado.

const C128 = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412', '211214', '211232', '2331112']

// Código de barras Code 128 (conjunto C, só dígitos em pares) em SVG
export function codigoBarrasSvg(digitos, altura = 44) {
  const d = String(digitos).replace(/\D/g, '')
  if (!d || d.length % 2) return ''
  const valores = [105]
  for (let i = 0; i < d.length; i += 2) valores.push(Number(d.slice(i, i + 2)))
  let soma = 105
  for (let i = 1; i < valores.length; i++) soma += valores[i] * i
  valores.push(soma % 103, 106)
  let x = 10
  const barras = []
  for (const v of valores) {
    const p = C128[v]
    for (let k = 0; k < p.length; k++) {
      const w = Number(p[k])
      if (k % 2 === 0) barras.push(`<rect x="${x}" y="0" width="${w}" height="${altura}"/>`)
      x += w
    }
  }
  const largura = x + 10
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${largura} ${altura}" preserveAspectRatio="none" style="width:100%;height:${altura}px">${barras.join('')}</svg>`
}

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const n = (v, casas = 2) => (v === undefined || v === null || v === '' ? '' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas }))
const qtd = (v) => (v === undefined || v === '' ? '' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 4 }))
const doc = (c) => {
  const s = String(c || '')
  if (s.length === 14) return s.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
  if (s.length === 11) return s.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')
  return s
}
const dt = (s) => (s ? new Date(s).toLocaleDateString('pt-BR', { timeZone: 'America/Bahia' }) : '')
const hr = (s) => (s ? new Date(s).toLocaleTimeString('pt-BR', { timeZone: 'America/Bahia' }) : '')
const chaveFmt = (c) => String(c || '').replace(/(\d{4})(?=\d)/g, '$1 ')
const MOD_FRETE = { '0': '0 - Por conta do emitente', '1': '1 - Por conta do destinatário', '2': '2 - Por conta de terceiros', '3': '3 - Próprio remetente', '4': '4 - Próprio destinatário', '9': '9 - Sem frete' }

const primeiroFilho = (el) => (el ? [...el.childNodes].find((c) => c.nodeType === 1) || null : null)

export function montarDanfeHtml(xml) {
  const d = new DOMParser().parseFromString(xml, 'application/xml')
  if (d.getElementsByTagName('parsererror').length) throw new Error('XML inválido.')
  const um = (pai, tag) => (pai ? pai.getElementsByTagName(tag)[0] : null)
  const t = (pai, tag) => um(pai, tag)?.textContent?.trim() ?? ''
  const infNFe = um(d, 'infNFe')
  if (!infNFe) throw new Error('Este arquivo não contém a NF-e completa (apenas o resumo).')
  const chave = (infNFe.getAttribute('Id') || '').replace(/^NFe/, '')
  const ide = um(infNFe, 'ide'), emit = um(infNFe, 'emit'), dest = um(infNFe, 'dest')
  const ee = um(emit, 'enderEmit'), ed = um(dest, 'enderDest')
  const tot = um(infNFe, 'ICMSTot'), transp = um(infNFe, 'transp'), transporta = um(transp, 'transporta')
  const vol = um(transp, 'vol'), prot = um(d, 'infProt'), infAdic = um(infNFe, 'infAdic')
  const cancelada = [...d.getElementsByTagName('tpEvento')].some((e) => e.textContent === '110111')
  const entradaSaida = t(ide, 'tpNF') === '0' ? '0 - ENTRADA' : '1 - SAÍDA'
  const numero = String(t(ide, 'nNF')).padStart(9, '0').replace(/(\d{3})(\d{3})(\d{3})/, '$1.$2.$3')

  const itens = [...infNFe.getElementsByTagName('det')].map((det) => {
    const prod = um(det, 'prod'), imp = um(det, 'imposto')
    const icms = primeiroFilho(um(imp, 'ICMS'))
    const ipi = um(imp, 'IPITrib')
    const cst = icms ? (t(icms, 'orig') + (t(icms, 'CST') || t(icms, 'CSOSN'))) : ''
    return `<tr><td>${esc(t(prod, 'cProd'))}</td><td class="l">${esc(t(prod, 'xProd'))}</td><td>${esc(t(prod, 'NCM'))}</td><td>${esc(cst)}</td>
      <td>${esc(t(prod, 'CFOP'))}</td><td>${esc(t(prod, 'uCom'))}</td><td class="r">${qtd(t(prod, 'qCom'))}</td><td class="r">${n(t(prod, 'vUnCom'), 4)}</td>
      <td class="r">${n(t(prod, 'vProd'))}</td><td class="r">${n(t(icms, 'vBC'))}</td><td class="r">${n(t(icms, 'vICMS'))}</td><td class="r">${n(t(ipi, 'vIPI'))}</td>
      <td class="r">${n(t(icms, 'pICMS'))}</td><td class="r">${n(t(ipi, 'pIPI'))}</td></tr>`
  }).join('')

  const dups = [...infNFe.getElementsByTagName('dup')].map((u) =>
    `<div class="dup"><span>${esc(t(u, 'nDup'))}</span><span>${dt(t(u, 'dVenc') + 'T12:00:00')}</span><b>${n(t(u, 'vDup'))}</b></div>`).join('')

  const caixa = (rotulo, valor, cls = '') => `<div class="cx ${cls}"><div class="rot">${rotulo}</div><div class="val">${valor || '&nbsp;'}</div></div>`
  const end = (e) => [t(e, 'xLgr'), t(e, 'nro'), t(e, 'xCpl')].filter(Boolean).join(', ')

  return `<!doctype html><html><head><meta charset="utf-8"><title>DANFE ${esc(numero)} - ${esc(t(emit, 'xNome'))}</title><style>
  *{box-sizing:border-box}body{font-family:Arial,Helvetica,sans-serif;font-size:8px;color:#000;margin:0;padding:8mm;background:#f2f2f2}
  .pag{background:#fff;width:194mm;margin:0 auto;padding:4mm;position:relative}
  .lin{display:flex;border:1px solid #000;border-top:none}.lin:first-child{border-top:1px solid #000}
  .cx{border-right:1px solid #000;padding:1px 3px;flex:1;min-height:22px;overflow:hidden}.cx:last-child{border-right:none}
  .rot{font-size:6px;text-transform:uppercase}.val{font-size:9px;font-weight:bold;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sec{font-size:7px;font-weight:bold;margin:5px 0 1px;text-transform:uppercase}
  table{width:100%;border-collapse:collapse}th{font-size:6px;border:1px solid #000;padding:1px;text-transform:uppercase}
  td{font-size:7px;border-left:1px solid #000;border-right:1px solid #000;padding:1px 2px;text-align:center;vertical-align:top}
  tbody tr:last-child td{border-bottom:1px solid #000}td.l{text-align:left}td.r{text-align:right}
  .dup{display:inline-flex;gap:6px;border:1px solid #000;padding:1px 4px;margin:1px 2px 1px 0}
  .cab{display:flex;border:1px solid #000}.cab>div{border-right:1px solid #000;padding:3px}.cab>div:last-child{border-right:none}
  .marca{position:absolute;top:90mm;left:0;right:0;text-align:center;font-size:60px;color:rgba(200,0,0,.25);font-weight:bold;transform:rotate(-25deg);pointer-events:none}
  .aviso{font-size:7px;color:#555;margin-top:4px}
  .barra{position:sticky;top:0;text-align:center;padding:6px;background:#1F3B57;margin:-8mm -8mm 6mm}
  .barra button{font-size:13px;padding:6px 16px;border:0;border-radius:4px;background:#fff;color:#1F3B57;font-weight:bold;cursor:pointer}
  @media print{body{background:#fff;padding:0}.pag{width:auto;padding:0}.barra{display:none}@page{size:A4;margin:8mm}}
  </style></head><body>
  <div class="barra"><button onclick="window.print()">Imprimir / Salvar em PDF</button></div>
  <div class="pag">
  ${cancelada ? '<div class="marca">CANCELADA</div>' : ''}
  <div class="lin" style="border:1px solid #000">
    ${caixa('Recebemos de ' + esc(t(emit, 'xNome')) + ' os produtos/serviços constantes da nota fiscal indicada ao lado', '', '')}
    ${caixa('NF-e', `Nº ${esc(numero)} · Série ${esc(t(ide, 'serie'))}`, '')}
  </div>
  <div class="cab" style="margin-top:4px">
    <div style="flex:1.6"><div style="font-size:11px;font-weight:bold">${esc(t(emit, 'xNome'))}</div>
      <div>${esc(end(ee))}</div><div>${esc(t(ee, 'xBairro'))} - ${esc(t(ee, 'xMun'))}/${esc(t(ee, 'UF'))} - CEP ${esc(t(ee, 'CEP'))}</div><div>Fone: ${esc(t(ee, 'fone'))}</div></div>
    <div style="flex:.8;text-align:center"><div style="font-size:13px;font-weight:bold">DANFE</div><div>Documento Auxiliar da Nota Fiscal Eletrônica</div>
      <div style="margin-top:3px;font-size:9px"><b>${entradaSaida}</b></div><div style="font-size:10px;font-weight:bold;margin-top:3px">Nº ${esc(numero)}<br>SÉRIE ${esc(t(ide, 'serie'))}</div></div>
    <div style="flex:1.6">${codigoBarrasSvg(chave)}<div class="rot" style="margin-top:2px">Chave de acesso</div><div style="font-size:9px;font-weight:bold">${chaveFmt(chave)}</div>
      <div style="margin-top:2px">Consulta de autenticidade no portal nacional da NF-e www.nfe.fazenda.gov.br/portal ou no site da Sefaz autorizadora</div></div>
  </div>
  <div class="lin">${caixa('Natureza da operação', esc(t(ide, 'natOp')))}${caixa('Protocolo de autorização de uso', prot ? `${esc(t(prot, 'nProt'))} - ${dt(t(prot, 'dhRecbto'))} ${hr(t(prot, 'dhRecbto'))}` : '')}</div>
  <div class="lin">${caixa('Inscrição estadual', esc(t(emit, 'IE')))}${caixa('Insc. estadual do subst. trib.', esc(t(emit, 'IEST')))}${caixa('CNPJ/CPF', doc(t(emit, 'CNPJ') || t(emit, 'CPF')))}</div>

  <div class="sec">Destinatário / Remetente</div>
  <div class="lin" style="border-top:1px solid #000">${caixa('Nome / Razão social', esc(t(dest, 'xNome')), '')}${caixa('CNPJ/CPF', doc(t(dest, 'CNPJ') || t(dest, 'CPF')))}${caixa('Data da emissão', dt(t(ide, 'dhEmi')))}</div>
  <div class="lin">${caixa('Endereço', esc(end(ed)))}${caixa('Bairro / Distrito', esc(t(ed, 'xBairro')))}${caixa('CEP', esc(t(ed, 'CEP')))}${caixa('Data da saída/entrada', dt(t(ide, 'dhSaiEnt')))}</div>
  <div class="lin">${caixa('Município', esc(t(ed, 'xMun')))}${caixa('UF', esc(t(ed, 'UF')))}${caixa('Fone/Fax', esc(t(ed, 'fone')))}${caixa('Inscrição estadual', esc(t(dest, 'IE')))}${caixa('Hora da saída/entrada', hr(t(ide, 'dhSaiEnt')))}</div>

  ${dups ? `<div class="sec">Fatura / Duplicatas</div><div>${dups}</div>` : ''}

  <div class="sec">Cálculo do imposto</div>
  <div class="lin" style="border-top:1px solid #000">${caixa('Base de cálc. do ICMS', n(t(tot, 'vBC')))}${caixa('Valor do ICMS', n(t(tot, 'vICMS')))}${caixa('Base de cálc. ICMS S.T.', n(t(tot, 'vBCST')))}${caixa('Valor do ICMS subst.', n(t(tot, 'vST')))}${caixa('V. aprox. tributos', n(t(tot, 'vTotTrib')))}${caixa('Valor total dos produtos', n(t(tot, 'vProd')))}</div>
  <div class="lin">${caixa('Valor do frete', n(t(tot, 'vFrete')))}${caixa('Valor do seguro', n(t(tot, 'vSeg')))}${caixa('Desconto', n(t(tot, 'vDesc')))}${caixa('Outras desp. acessórias', n(t(tot, 'vOutro')))}${caixa('Valor do IPI', n(t(tot, 'vIPI')))}${caixa('Valor total da nota', n(t(tot, 'vNF')))}</div>

  <div class="sec">Transportador / Volumes transportados</div>
  <div class="lin" style="border-top:1px solid #000">${caixa('Nome / Razão social', esc(t(transporta, 'xNome')))}${caixa('Frete por conta', MOD_FRETE[t(transp, 'modFrete')] || '')}${caixa('CNPJ/CPF', doc(t(transporta, 'CNPJ') || t(transporta, 'CPF')))}${caixa('UF', esc(t(transporta, 'UF')))}</div>
  <div class="lin">${caixa('Quantidade', qtd(t(vol, 'qVol')))}${caixa('Espécie', esc(t(vol, 'esp')))}${caixa('Marca', esc(t(vol, 'marca')))}${caixa('Peso bruto', qtd(t(vol, 'pesoB')))}${caixa('Peso líquido', qtd(t(vol, 'pesoL')))}</div>

  <div class="sec">Dados do produto / serviço</div>
  <table><thead><tr><th>Código</th><th>Descrição do produto/serviço</th><th>NCM/SH</th><th>CST</th><th>CFOP</th><th>Un</th><th>Quant.</th><th>Valor unit.</th><th>Valor total</th><th>BC ICMS</th><th>Valor ICMS</th><th>Valor IPI</th><th>Alíq. ICMS</th><th>Alíq. IPI</th></tr></thead>
  <tbody>${itens}</tbody></table>

  <div class="sec">Dados adicionais</div>
  <div class="lin" style="border-top:1px solid #000;min-height:40px">${caixa('Informações complementares', `<span style="font-weight:normal;white-space:normal">${esc(t(infAdic, 'infCpl'))}</span>`)}${caixa('Reservado ao fisco', `<span style="font-weight:normal;white-space:normal">${esc(t(infAdic, 'infAdFisco'))}</span>`)}</div>
  <div class="aviso">Representação gerada pelo sistema CARSANT a partir do XML autorizado, para consulta. O documento fiscal válido é o arquivo XML.</div>
  </div></body></html>`
}

export function abrirDanfe(xml, janela) {
  const html = montarDanfeHtml(xml)
  const w = janela || window.open('', '_blank')
  if (!w) throw new Error('Permita pop-ups para visualizar a nota.')
  w.document.write(html)
  w.document.close()
}
