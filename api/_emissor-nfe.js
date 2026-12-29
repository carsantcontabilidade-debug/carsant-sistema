// =====================================================================
// EMISSOR PRÓPRIO DE NF-e (modelo 55) e NFC-e (modelo 65) — layout 4.00
// Uso interno da CARSANT. Emite a partir das vendas importadas (vendas_importadas),
// com a configuração fiscal do cliente (emissao_config). O modelo é configuração:
// a mesma venda pode sair como NFC-e (sem CPF) ou NF-e (com CPF e endereço).
//
// Segredos: certificado A1 vem do Cofre (carregarCertificado). O CSC da NFC-e vem
// das variáveis de ambiente NFCE_CSC_<CNPJ> (produção) e NFCE_CSC_<CNPJ>_HOMOLOG.
// =====================================================================
import crypto from 'crypto';
import { SignedXml } from 'xml-crypto';
import { carregarCertificado, postSoapSeguro, tagXml, interpretarDocumento, gravarLote, assinarEvento, certificadoTitular } from './_sefaz-dfe.js';

const NS = 'http://www.portalfiscal.inf.br/nfe';
// SEFAZ-BA exige o escritório de contabilidade no autXML da NF-e (rejeição 486). CNPJ da CARSANT.
// Se o cliente não tem a CARSANT vinculada no cadastro da SEFAZ-BA (rejeição 487), usa o CNPJ da
// própria SEFAZ-BA, como ela orienta; a escolha fica gravada em emissao_config.emitente.aut_xml.
const AUTXML_ESCRITORIO = '28613532000113';
export const AUTXML_SEFAZ_BA = '13937073000156';
// Padrão: CNPJ da CARSANT e da SEFAZ-BA no autXML. emitente.aut_xml = CNPJ da SEFAZ → só ele.
const autXmlDoc = (cfg) => so(cfg?.emitente?.aut_xml) || 'padrao';
const autXmlEscritorio = (cfg) => {
  const docs = autXmlDoc(cfg) === 'padrao' ? [AUTXML_ESCRITORIO, AUTXML_SEFAZ_BA] : [autXmlDoc(cfg)];
  return docs.map((d) => `<autXML>${d.length === 11 ? `<CPF>${d}</CPF>` : `<CNPJ>${d}</CNPJ>`}</autXML>`).join('');
};
const VER_PROC = 'CARSANT-EMISSOR 1.0';
const LIMITE_TEMPO_MS = 45000;

// Bahia: NF-e na própria SEFAZ-BA; NFC-e autorizada pela SVRS. QR Code e consulta na SEFAZ-BA.
export const SERVICOS = {
  '55': {
    homologacao: {
      autorizacao: 'https://hnfe.sefaz.ba.gov.br/webservices/NFeAutorizacao4/NFeAutorizacao4.asmx',
      status: 'https://hnfe.sefaz.ba.gov.br/webservices/NFeStatusServico4/NFeStatusServico4.asmx',
      consulta: 'https://hnfe.sefaz.ba.gov.br/webservices/NFeConsultaProtocolo4/NFeConsultaProtocolo4.asmx',
      evento: 'https://hnfe.sefaz.ba.gov.br/webservices/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx',
    },
    producao: {
      autorizacao: 'https://nfe.sefaz.ba.gov.br/webservices/NFeAutorizacao4/NFeAutorizacao4.asmx',
      status: 'https://nfe.sefaz.ba.gov.br/webservices/NFeStatusServico4/NFeStatusServico4.asmx',
      consulta: 'https://nfe.sefaz.ba.gov.br/webservices/NFeConsultaProtocolo4/NFeConsultaProtocolo4.asmx',
      evento: 'https://nfe.sefaz.ba.gov.br/webservices/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx',
    },
  },
  '65': {
    homologacao: {
      autorizacao: 'https://nfce-homologacao.svrs.rs.gov.br/ws/NfeAutorizacao/NFeAutorizacao4.asmx',
      status: 'https://nfce-homologacao.svrs.rs.gov.br/ws/NfeStatusServico/NfeStatusServico4.asmx',
      consulta: 'https://nfce-homologacao.svrs.rs.gov.br/ws/NfeConsulta/NfeConsulta4.asmx',
      evento: 'https://nfce-homologacao.svrs.rs.gov.br/ws/recepcaoevento/recepcaoevento4.asmx',
      qrCode: 'http://hnfe.sefaz.ba.gov.br/servicos/nfce/qrcode.aspx',
      urlChave: 'http://hinternet.sefaz.ba.gov.br/nfce/consulta',
    },
    producao: {
      autorizacao: 'https://nfce.svrs.rs.gov.br/ws/NfeAutorizacao/NFeAutorizacao4.asmx',
      status: 'https://nfce.svrs.rs.gov.br/ws/NfeStatusServico/NfeStatusServico4.asmx',
      consulta: 'https://nfce.svrs.rs.gov.br/ws/NfeConsulta/NfeConsulta4.asmx',
      evento: 'https://nfce.svrs.rs.gov.br/ws/recepcaoevento/recepcaoevento4.asmx',
      qrCode: 'http://nfe.sefaz.ba.gov.br/servicos/nfce/qrcode.aspx',
      urlChave: 'http://www.sefaz.ba.gov.br/nfce/consulta',
    },
  },
};

const TEXTO_HOMOLOG = 'NOTA FISCAL EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL';
const TEXTO_HOMOLOG_NFE = 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL';

// ---------------- utilitários ----------------
const so = (v) => String(v ?? '').replace(/\D/g, '');
function esc(v) {
  return String(v ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
    .replace(/\s+/g, ' ').trim();
}
const dec = (v, n = 2) => Number(v || 0).toFixed(n);
const tag = (nome, valor) => (valor === undefined || valor === null || valor === '' ? '' : `<${nome}>${valor}</${nome}>`);

// Data/hora da Bahia (UTC-03:00, sem horário de verão)
export function dhBahia(d = new Date()) {
  const b = new Date(d.getTime() - 3 * 3600 * 1000);
  return b.toISOString().slice(0, 19) + '-03:00';
}

export function digitoChave(chave43) {
  let soma = 0;
  let peso = 2;
  for (let i = chave43.length - 1; i >= 0; i--) {
    soma += Number(chave43[i]) * peso;
    peso = peso === 9 ? 2 : peso + 1;
  }
  const resto = soma % 11;
  return resto < 2 ? 0 : 11 - resto;
}

export function montarChave({ cUF = '29', dhEmi, cnpj, modelo, serie, numero, tpEmis = '1', cNF }) {
  const aamm = dhEmi.slice(2, 4) + dhEmi.slice(5, 7);
  const base = `${cUF}${aamm}${so(cnpj).padStart(14, '0')}${modelo}${String(serie).padStart(3, '0')}${String(numero).padStart(9, '0')}${tpEmis}${cNF}`;
  if (base.length !== 43) throw new Error('Chave com tamanho inválido');
  const dv = digitoChave(base);
  return { chave: base + dv, cDV: String(dv) };
}

function cnfAleatorio(numero) {
  let c;
  do c = String(crypto.randomInt(10000000, 99999999)); while (c === String(numero).padStart(8, '0').slice(-8));
  return c;
}

// QR Code NFC-e versão 2 (emissão on-line): p = chave|2|tpAmb|idCSC|hash(SHA-1 de chave|2|tpAmb|idCSC + CSC)
export function qrCodeNfce({ urlBase, chave, tpAmb, cscId, csc }) {
  const id = String(Number(so(cscId)));
  const base = `${chave}|2|${tpAmb}|${id}`;
  const hash = crypto.createHash('sha1').update(base + csc).digest('hex').toUpperCase();
  return `${urlBase}?p=${base}|${hash}`;
}

// ---------------- montagem do XML ----------------
// venda: { valor, produto, comprador_nome, comprador_cpf, comprador_endereco }
// cfg: linha de emissao_config (+ emitente jsonb) ; prod: { codigo, descricao, ncm, cfop, unidade }
export function montarXml({ cfg, venda, prod, numero, serie, modelo, ambiente, dhEmi = dhBahia(), cNF }) {
  if (venda?.dados?.avulsa) return montarXmlAvulsa({ cfg, venda, numero, serie, ambiente, dhEmi, cNF });
  const emit = cfg.emitente || {};
  const tpAmb = ambiente === 'producao' ? '1' : '2';
  const ehNfce = modelo === '65';
  const cnpj = so(emit.cnpj);
  if (cnpj.length !== 14) throw new Error('CNPJ do emitente não configurado');
  if (!emit.ie) throw new Error('Inscrição estadual do emitente não configurada');
  const cpf = so(venda.comprador_cpf);
  const end = venda.comprador_endereco || null;
  if (!ehNfce) {
    if (cpf.length !== 11 && cpf.length !== 14) throw new Error('NF-e exige CPF/CNPJ do comprador');
    if (!end?.xLgr || !end?.cMun || !end?.UF) throw new Error('NF-e exige endereço completo do comprador (logradouro, município IBGE e UF)');
  }
  const codNF = cNF || cnfAleatorio(numero);
  const { chave, cDV } = montarChave({ dhEmi, cnpj, modelo, serie, numero, cNF: codNF });
  const valor = Number(venda.valor);
  if (!(valor > 0)) throw new Error('Venda com valor inválido');

  const indPres = ehNfce ? String(cfg.ind_pres || '1') : String(cfg.ind_pres_nfe || '2');
  const comIntermed = ['2', '3', '4', '9'].includes(indPres);
  const idDest = !ehNfce && end?.UF && end.UF !== (emit.uf || 'BA') ? '2' : '1';
  const cfop = (prod.cfop || cfg.cfop_padrao || '5102').replace(/^5/, idDest === '2' ? '6' : '5');

  const ide =
    `<ide><cUF>29</cUF><cNF>${codNF}</cNF><natOp>${esc(cfg.nat_op || 'VENDA DE MERCADORIA')}</natOp>` +
    `<mod>${modelo}</mod><serie>${serie}</serie><nNF>${numero}</nNF><dhEmi>${dhEmi}</dhEmi>` +
    (ehNfce ? '' : `<dhSaiEnt>${dhEmi}</dhSaiEnt>`) +
    `<tpNF>1</tpNF><idDest>${idDest}</idDest><cMunFG>${so(emit.cMun) || '2910800'}</cMunFG>` +
    `<tpImp>${ehNfce ? '4' : '1'}</tpImp><tpEmis>1</tpEmis><cDV>${cDV}</cDV><tpAmb>${tpAmb}</tpAmb>` +
    `<finNFe>1</finNFe><indFinal>1</indFinal><indPres>${indPres}</indPres>` +
    (comIntermed ? `<indIntermed>${cfg.intermediador_cnpj ? '1' : '0'}</indIntermed>` : '') +
    `<procEmi>0</procEmi><verProc>${VER_PROC}</verProc></ide>`;

  const emitXml =
    `<emit><CNPJ>${cnpj}</CNPJ><xNome>${esc(emit.xNome)}</xNome>${emit.xFant ? `<xFant>${esc(emit.xFant)}</xFant>` : ''}` +
    `<enderEmit><xLgr>${esc(emit.xLgr)}</xLgr><nro>${esc(emit.nro || 'SN')}</nro>${emit.xCpl ? `<xCpl>${esc(emit.xCpl)}</xCpl>` : ''}` +
    `<xBairro>${esc(emit.xBairro)}</xBairro><cMun>${so(emit.cMun)}</cMun><xMun>${esc(emit.xMun)}</xMun><UF>${emit.uf || 'BA'}</UF>` +
    `<CEP>${so(emit.cep)}</CEP><cPais>1058</cPais><xPais>Brasil</xPais>${so(emit.fone) ? `<fone>${so(emit.fone)}</fone>` : ''}</enderEmit>` +
    `<IE>${so(emit.ie)}</IE><CRT>${cfg.crt || '1'}</CRT></emit>`;

  let destXml = '';
  if (cpf.length === 11 || cpf.length === 14) {
    const nome = tpAmb === '2' ? TEXTO_HOMOLOG_NFE : esc(venda.comprador_nome || '');
    const enderDest = end?.xLgr
      ? `<enderDest><xLgr>${esc(end.xLgr)}</xLgr><nro>${esc(end.nro || 'SN')}</nro>${end.xCpl ? `<xCpl>${esc(end.xCpl)}</xCpl>` : ''}` +
        `<xBairro>${esc(end.xBairro || 'NAO INFORMADO')}</xBairro><cMun>${so(end.cMun)}</cMun><xMun>${esc(end.xMun)}</xMun><UF>${end.UF}</UF>` +
        `${so(end.CEP) ? `<CEP>${so(end.CEP)}</CEP>` : ''}<cPais>1058</cPais><xPais>Brasil</xPais></enderDest>`
      : '';
    // destinatário contribuinte (IE ativa conferida na SEFAZ) → indIEDest 1 + IE; demais → 9 (não contribuinte)
    const ieDest = cpf.length === 14 && !ehNfce ? so(end?.IE) : '';
    destXml = `<dest>${cpf.length === 11 ? `<CPF>${cpf}</CPF>` : `<CNPJ>${cpf}</CNPJ>`}${nome ? `<xNome>${nome}</xNome>` : ''}${enderDest}` +
      `${ieDest ? `<indIEDest>1</indIEDest><IE>${ieDest}</IE>` : '<indIEDest>9</indIEDest>'}</dest>`;
  }

  const xProd = ehNfce && tpAmb === '2' ? TEXTO_HOMOLOG : esc(prod.descricao || venda.produto || 'PRODUTO');
  const un = esc(prod.unidade || cfg.unidade || 'UN');
  const prodXml =
    `<prod><cProd>${esc(prod.codigo || '1')}</cProd><cEAN>SEM GTIN</cEAN><xProd>${xProd}</xProd>` +
    `<NCM>${so(prod.ncm || cfg.ncm_padrao)}</NCM><CFOP>${cfop}</CFOP><uCom>${un}</uCom><qCom>1.0000</qCom>` +
    `<vUnCom>${dec(valor, 10)}</vUnCom><vProd>${dec(valor)}</vProd><cEANTrib>SEM GTIN</cEANTrib><uTrib>${un}</uTrib>` +
    `<qTrib>1.0000</qTrib><vUnTrib>${dec(valor, 10)}</vUnTrib><indTot>1</indTot></prod>`;
  if (so(prod.ncm || cfg.ncm_padrao).length !== 8) throw new Error('NCM do produto não configurado (8 dígitos)');

  // Tributação — Simples Nacional (CRT 1/4) ou Regime Normal (CRT 3), conforme configuração
  const t = tributos({ cfg, valor });
  const impostoXml = `<imposto>${t.icms}${t.pis}${t.cofins}</imposto>`;
  const det = `<det nItem="1">${prodXml}${impostoXml}</det>`;

  const total =
    `<total><ICMSTot><vBC>${dec(t.vBC)}</vBC><vICMS>${dec(t.vICMS)}</vICMS><vICMSDeson>0.00</vICMSDeson><vFCP>0.00</vFCP>` +
    `<vBCST>0.00</vBCST><vST>0.00</vST><vFCPST>0.00</vFCPST><vFCPSTRet>0.00</vFCPSTRet><vProd>${dec(valor)}</vProd>` +
    `<vFrete>0.00</vFrete><vSeg>0.00</vSeg><vDesc>0.00</vDesc><vII>0.00</vII><vIPI>0.00</vIPI><vIPIDevol>0.00</vIPIDevol>` +
    `<vPIS>${dec(t.vPIS)}</vPIS><vCOFINS>${dec(t.vCOFINS)}</vCOFINS><vOutro>0.00</vOutro><vNF>${dec(valor)}</vNF></ICMSTot></total>`;

  const tPag = cfg.t_pag || '17';
  const pag =
    `<pag><detPag><indPag>0</indPag><tPag>${tPag}</tPag>${tPag === '99' ? `<xPag>${esc(cfg.x_pag || 'OUTROS')}</xPag>` : ''}` +
    `<vPag>${dec(valor)}</vPag></detPag></pag>`;
  const intermed = comIntermed && cfg.intermediador_cnpj
    ? `<infIntermed><CNPJ>${so(cfg.intermediador_cnpj)}</CNPJ><idCadIntTran>${esc(cfg.intermediador_id || so(cfg.intermediador_cnpj))}</idCadIntTran></infIntermed>`
    : '';
  const infAdic = cfg.inf_cpl ? `<infAdic><infCpl>${esc(cfg.inf_cpl)}</infCpl></infAdic>` : '';
  const respTec = process.env.RESP_TEC_FONE && process.env.RESP_TEC_EMAIL
    ? `<infRespTec><CNPJ>28613532000113</CNPJ><xContato>CARSANT CONTABILIDADE</xContato><email>${esc(process.env.RESP_TEC_EMAIL)}</email><fone>${so(process.env.RESP_TEC_FONE)}</fone></infRespTec>`
    : '';

  const infNFe =
    `<infNFe versao="4.00" Id="NFe${chave}">${ide}${emitXml}${destXml}${ehNfce ? '' : autXmlEscritorio(cfg)}${det}${total}` +
    `<transp><modFrete>9</modFrete></transp>${pag}${intermed}${infAdic}${respTec}</infNFe>`;

  let supl = '';
  if (ehNfce) {
    const amb = ambiente === 'producao' ? 'producao' : 'homologacao';
    const csc = ambiente === 'producao' ? process.env[`NFCE_CSC_${cnpj}`] : process.env[`NFCE_CSC_${cnpj}_HOMOLOG`];
    if (!csc || !cfg.csc_id) throw new Error(`CSC da NFC-e não configurado (${ambiente}): cadastre NFCE_CSC_${cnpj}${ambiente === 'producao' ? '' : '_HOMOLOG'} na Vercel e o ID do CSC na configuração`);
    const qr = qrCodeNfce({ urlBase: SERVICOS['65'][amb].qrCode, chave, tpAmb, cscId: cfg.csc_id, csc });
    supl = `<infNFeSupl><qrCode><![CDATA[${qr}]]></qrCode><urlChave>${SERVICOS['65'][amb].urlChave}</urlChave></infNFeSupl>`;
  }
  return { chave, cNF: codNF, dhEmi, xml: `<NFe xmlns="${NS}">${infNFe}${supl}</NFe>` };
}

// ---------------- NF-e avulsa (empresa para empresa, vários itens) ----------------
// venda.dados = { avulsa: true, ambiente, serie, nat_op, ind_pres, ind_final, mod_frete, ind_pag, t_pag, x_ped, inf_cpl,
//   dest: { doc, nome, ie, ind_ie_dest, email, fone, end: { xLgr, nro, xCpl, xBairro, cMun, xMun, UF, CEP } },
//   itens: [{ codigo, descricao, ncm, cfop, unidade, qtd, v_unit, csosn }] }
const r2 = (v) => Math.round(Number(v) * 100) / 100;
export function validarAvulsa(d) {
  const erros = [];
  const dest = d?.dest || {};
  const doc = so(dest.doc);
  if (![11, 14].includes(doc.length)) erros.push('CPF/CNPJ do destinatário inválido');
  if (!String(dest.nome || '').trim()) erros.push('Nome do destinatário');
  const e = dest.end || {};
  if (!String(e.xLgr || '').trim() || !String(e.xBairro || '').trim() || so(e.cMun).length !== 7 || !/^[A-Z]{2}$/.test(String(e.UF || '')) || so(e.CEP).length !== 8) erros.push('Endereço completo do destinatário (logradouro, bairro, CEP, município IBGE e UF)');
  if (String(dest.ind_ie_dest) === '1' && !so(dest.ie)) erros.push('IE do destinatário contribuinte');
  if (!Array.isArray(d?.itens) || !d.itens.length) erros.push('Ao menos um item');
  (d?.itens || []).forEach((it, i) => {
    if (!String(it.descricao || '').trim()) erros.push(`Item ${i + 1}: descrição`);
    if (so(it.ncm).length !== 8) erros.push(`Item ${i + 1}: NCM com 8 dígitos`);
    if (so(it.cfop).length !== 4) erros.push(`Item ${i + 1}: CFOP`);
    if (!(Number(it.qtd) > 0)) erros.push(`Item ${i + 1}: quantidade`);
    if (!(Number(it.v_unit) > 0)) erros.push(`Item ${i + 1}: valor unitário`);
    const st = String(it.csosn || '') === '500' || ['5405', '6404'].includes(so(it.cfop));
    if (it.cest && so(it.cest).length !== 7) erros.push(`Item ${i + 1}: CEST com 7 dígitos`);
    if (st && so(it.cest).length !== 7) erros.push(`Item ${i + 1}: mercadoria com substituição tributária exige o CEST (7 dígitos)`);
  });
  if (d?.x_ped && String(d.x_ped).length > 15) erros.push('Pedido de compra com no máximo 15 caracteres');
  return erros;
}

function montarXmlAvulsa({ cfg, venda, numero, serie, ambiente, dhEmi, cNF }) {
  const d = venda.dados;
  const erros = validarAvulsa(d);
  if (erros.length) throw new Error('NF-e incompleta: ' + erros.join('; '));
  const emit = cfg.emitente || {};
  const tpAmb = ambiente === 'producao' ? '1' : '2';
  const cnpj = so(emit.cnpj);
  if (cnpj.length !== 14) throw new Error('CNPJ do emitente não configurado');
  if (!emit.ie) throw new Error('Inscrição estadual do emitente não configurada');
  if (!emit.xLgr || so(emit.cMun).length !== 7) throw new Error('Endereço do emitente não configurado');
  const codNF = cNF || cnfAleatorio(numero);
  const { chave, cDV } = montarChave({ dhEmi, cnpj, modelo: '55', serie, numero, cNF: codNF });
  const dest = d.dest; const end = dest.end; const doc = so(dest.doc);
  const idDest = end.UF !== (emit.uf || 'BA') ? '2' : '1';
  const indIEDest = String(dest.ind_ie_dest || (so(dest.ie) ? '1' : '9'));
  const indFinal = String(d.ind_final ?? (indIEDest === '1' ? '0' : '1'));
  const indPres = String(d.ind_pres || '9');
  const comIntermed = ['2', '3', '4', '9'].includes(indPres);

  const ide =
    `<ide><cUF>29</cUF><cNF>${codNF}</cNF><natOp>${esc(d.nat_op || cfg.nat_op || 'VENDA DE MERCADORIA')}</natOp>` +
    `<mod>55</mod><serie>${serie}</serie><nNF>${numero}</nNF><dhEmi>${dhEmi}</dhEmi><dhSaiEnt>${dhEmi}</dhSaiEnt>` +
    `<tpNF>1</tpNF><idDest>${idDest}</idDest><cMunFG>${so(emit.cMun)}</cMunFG>` +
    `<tpImp>1</tpImp><tpEmis>1</tpEmis><cDV>${cDV}</cDV><tpAmb>${tpAmb}</tpAmb>` +
    `<finNFe>1</finNFe><indFinal>${indFinal}</indFinal><indPres>${indPres}</indPres>` +
    (comIntermed ? '<indIntermed>0</indIntermed>' : '') +
    `<procEmi>0</procEmi><verProc>${VER_PROC}</verProc></ide>`;

  const emitXml =
    `<emit><CNPJ>${cnpj}</CNPJ><xNome>${esc(emit.xNome)}</xNome>${emit.xFant ? `<xFant>${esc(emit.xFant)}</xFant>` : ''}` +
    `<enderEmit><xLgr>${esc(emit.xLgr)}</xLgr><nro>${esc(emit.nro || 'SN')}</nro>${emit.xCpl ? `<xCpl>${esc(emit.xCpl)}</xCpl>` : ''}` +
    `<xBairro>${esc(emit.xBairro)}</xBairro><cMun>${so(emit.cMun)}</cMun><xMun>${esc(emit.xMun)}</xMun><UF>${emit.uf || 'BA'}</UF>` +
    `<CEP>${so(emit.cep)}</CEP><cPais>1058</cPais><xPais>Brasil</xPais>${so(emit.fone) ? `<fone>${so(emit.fone)}</fone>` : ''}</enderEmit>` +
    `<IE>${so(emit.ie)}</IE><CRT>${cfg.crt || '1'}</CRT></emit>`;

  const nomeDest = tpAmb === '2' ? TEXTO_HOMOLOG_NFE : esc(dest.nome);
  const foneDest = so(dest.fone);
  const destXml =
    `<dest>${doc.length === 11 ? `<CPF>${doc}</CPF>` : `<CNPJ>${doc}</CNPJ>`}<xNome>${nomeDest}</xNome>` +
    `<enderDest><xLgr>${esc(end.xLgr)}</xLgr><nro>${esc(end.nro || 'SN')}</nro>${end.xCpl ? `<xCpl>${esc(end.xCpl)}</xCpl>` : ''}` +
    `<xBairro>${esc(end.xBairro)}</xBairro><cMun>${so(end.cMun)}</cMun><xMun>${esc(end.xMun)}</xMun><UF>${end.UF}</UF>` +
    `<CEP>${so(end.CEP)}</CEP><cPais>1058</cPais><xPais>Brasil</xPais>${foneDest.length >= 6 && foneDest.length <= 14 ? `<fone>${foneDest}</fone>` : ''}</enderDest>` +
    `<indIEDest>${indIEDest}</indIEDest>${indIEDest === '1' ? `<IE>${so(dest.ie)}</IE>` : ''}` +
    `${dest.email ? `<email>${esc(dest.email)}</email>` : ''}</dest>`;

  const tot = { vProd: 0, vBC: 0, vICMS: 0, vPIS: 0, vCOFINS: 0 };
  const dets = d.itens.map((it, i) => {
    const qtd = Number(it.qtd); const vUnit = Number(it.v_unit);
    const vProd = r2(qtd * vUnit);
    tot.vProd = r2(tot.vProd + vProd);
    const cfop = so(it.cfop).replace(/^[56]/, idDest === '2' ? '6' : '5');
    const un = esc(it.unidade || 'UN');
    const xPed = d.x_ped ? `<xPed>${esc(d.x_ped)}</xPed>` : '';
    const prodXml =
      `<prod><cProd>${esc(it.codigo || String(i + 1))}</cProd><cEAN>SEM GTIN</cEAN><xProd>${esc(it.descricao)}</xProd>` +
      `<NCM>${so(it.ncm)}</NCM>${so(it.cest).length === 7 ? `<CEST>${so(it.cest)}</CEST>` : ''}<CFOP>${cfop}</CFOP><uCom>${un}</uCom><qCom>${dec(qtd, 4)}</qCom>` +
      `<vUnCom>${dec(vUnit, 10)}</vUnCom><vProd>${dec(vProd)}</vProd><cEANTrib>SEM GTIN</cEANTrib><uTrib>${un}</uTrib>` +
      `<qTrib>${dec(qtd, 4)}</qTrib><vUnTrib>${dec(vUnit, 10)}</vUnTrib><indTot>1</indTot>${xPed}</prod>`;
    const t = tributos({ cfg: { ...cfg, csosn: it.csosn || cfg.csosn }, valor: vProd });
    tot.vBC = r2(tot.vBC + t.vBC); tot.vICMS = r2(tot.vICMS + t.vICMS); tot.vPIS = r2(tot.vPIS + t.vPIS); tot.vCOFINS = r2(tot.vCOFINS + t.vCOFINS);
    return `<det nItem="${i + 1}">${prodXml}<imposto>${t.icms}${t.pis}${t.cofins}</imposto></det>`;
  }).join('');

  const total =
    `<total><ICMSTot><vBC>${dec(tot.vBC)}</vBC><vICMS>${dec(tot.vICMS)}</vICMS><vICMSDeson>0.00</vICMSDeson><vFCP>0.00</vFCP>` +
    `<vBCST>0.00</vBCST><vST>0.00</vST><vFCPST>0.00</vFCPST><vFCPSTRet>0.00</vFCPSTRet><vProd>${dec(tot.vProd)}</vProd>` +
    `<vFrete>0.00</vFrete><vSeg>0.00</vSeg><vDesc>0.00</vDesc><vII>0.00</vII><vIPI>0.00</vIPI><vIPIDevol>0.00</vIPIDevol>` +
    `<vPIS>${dec(tot.vPIS)}</vPIS><vCOFINS>${dec(tot.vCOFINS)}</vCOFINS><vOutro>0.00</vOutro><vNF>${dec(tot.vProd)}</vNF></ICMSTot></total>`;

  const modFrete = ['0', '1', '2', '3', '4', '9'].includes(String(d.mod_frete)) ? String(d.mod_frete) : '9';
  const tPag = String(d.t_pag || '15');
  const vPag = tPag === '90' ? 0 : tot.vProd;
  const pag =
    `<pag><detPag><indPag>${d.ind_pag === '0' ? '0' : '1'}</indPag><tPag>${tPag}</tPag>${tPag === '99' ? `<xPag>${esc(d.x_pag || 'OUTROS')}</xPag>` : ''}` +
    `<vPag>${dec(vPag)}</vPag></detPag></pag>`;
  const infCpl = [d.x_ped ? `PEDIDO ${d.x_ped}` : '', d.inf_cpl || ''].filter(Boolean).join(' ').trim();
  const infAdic = infCpl ? `<infAdic><infCpl>${esc(infCpl).slice(0, 5000)}</infCpl></infAdic>` : '';
  const respTec = process.env.RESP_TEC_FONE && process.env.RESP_TEC_EMAIL
    ? `<infRespTec><CNPJ>28613532000113</CNPJ><xContato>CARSANT CONTABILIDADE</xContato><email>${esc(process.env.RESP_TEC_EMAIL)}</email><fone>${so(process.env.RESP_TEC_FONE)}</fone></infRespTec>`
    : '';
  const infNFe =
    `<infNFe versao="4.00" Id="NFe${chave}">${ide}${emitXml}${destXml}${autXmlEscritorio(cfg)}${dets}${total}` +
    `<transp><modFrete>${modFrete}</modFrete></transp>${pag}${infAdic}${respTec}</infNFe>`;
  return { chave, cNF: codNF, dhEmi, xml: `<NFe xmlns="${NS}">${infNFe}</NFe>`, total: tot.vProd };
}

function tributos({ cfg, valor }) {
  const crt = String(cfg.crt || '1');
  const r = { vBC: 0, vICMS: 0, vPIS: 0, vCOFINS: 0 };
  // ICMS
  if (crt === '1' || crt === '4') {
    const csosn = String(cfg.csosn || '102');
    if (csosn === '500') {
      // ICMS cobrado anteriormente por substituição tributária (revenda de mercadoria com ST já retida).
      r.icms = `<ICMS><ICMSSN500><orig>0</orig><CSOSN>500</CSOSN></ICMSSN500></ICMS>`;
    } else {
      if (!['102', '103', '300', '400'].includes(csosn)) throw new Error(`CSOSN ${csosn} ainda não suportado pelo emissor (use 102, 103, 300, 400 ou 500)`);
      r.icms = `<ICMS><ICMSSN102><orig>0</orig><CSOSN>${csosn}</CSOSN></ICMSSN102></ICMS>`;
    }
  } else {
    const cst = String(cfg.icms_cst || '00');
    if (cst === '00') {
      const aliq = Number(cfg.icms_aliq || 0);
      r.vBC = valor; r.vICMS = Math.round(valor * aliq) / 100;
      r.icms = `<ICMS><ICMS00><orig>0</orig><CST>00</CST><modBC>3</modBC><vBC>${dec(valor)}</vBC><pICMS>${dec(aliq, 4)}</pICMS><vICMS>${dec(r.vICMS)}</vICMS></ICMS00></ICMS>`;
    } else if (['40', '41', '50'].includes(cst)) {
      r.icms = `<ICMS><ICMS40><orig>0</orig><CST>${cst}</CST></ICMS40></ICMS>`;
    } else throw new Error(`CST de ICMS ${cst} ainda não suportado pelo emissor (use 00, 40, 41 ou 50)`);
  }
  // PIS / COFINS
  const pc = (grupo, cst, aliq) => {
    if (['01', '02'].includes(cst)) {
      const v = Math.round(valor * aliq * 100) / 10000;
      return { xml: `<${grupo}><${grupo}Aliq><CST>${cst}</CST><vBC>${dec(valor)}</vBC><p${grupo}>${dec(aliq, 4)}</p${grupo}><v${grupo}>${dec(v)}</v${grupo}></${grupo}Aliq></${grupo}>`, v };
    }
    if (['04', '05', '06', '07', '08', '09'].includes(cst)) return { xml: `<${grupo}><${grupo}NT><CST>${cst}</CST></${grupo}NT></${grupo}>`, v: 0 };
    const v = Math.round(valor * aliq * 100) / 10000;
    return { xml: `<${grupo}><${grupo}Outr><CST>${cst}</CST><vBC>${dec(aliq ? valor : 0)}</vBC><p${grupo}>${dec(aliq, 4)}</p${grupo}><v${grupo}>${dec(v)}</v${grupo}></${grupo}Outr></${grupo}>`, v };
  };
  const pis = pc('PIS', String(cfg.cst_pis || '49'), Number(cfg.pis_aliq || 0));
  const cof = pc('COFINS', String(cfg.cst_cofins || '49'), Number(cfg.cofins_aliq || 0));
  r.pis = pis.xml; r.vPIS = pis.v; r.cofins = cof.xml; r.vCOFINS = cof.v;
  return r;
}

export function assinarNFe(xmlNFe, chave, { cert, key }) {
  const titular = certificadoTitular(cert);
  const sig = new SignedXml({
    privateKey: key,
    publicCert: titular.pem,
    getKeyInfoContent: () => `<X509Data><X509Certificate>${titular.b64}</X509Certificate></X509Data>`,
    canonicalizationAlgorithm: 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
    signatureAlgorithm: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1',
  });
  sig.addReference({
    xpath: `//*[@Id='NFe${chave}']`,
    uri: `#NFe${chave}`,
    digestAlgorithm: 'http://www.w3.org/2000/09/xmldsig#sha1',
    transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315'],
  });
  sig.computeSignature(xmlNFe, { location: { reference: "//*[local-name(.)='NFe']", action: 'append' } });
  return sig.getSignedXml();
}

// ---------------- comunicação com a SEFAZ ----------------
function envelope(servico, corpo) {
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body>' +
    `<nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/${servico}">${corpo}</nfeDadosMsg>` +
    '</soap12:Body></soap12:Envelope>'
  );
}

export async function statusServico({ cnpj, modelo = '65', ambiente = 'homologacao' }) {
  const { cert, key } = await carregarCertificado(so(cnpj));
  if (!cert || !key) throw new Error('Certificado do emitente não encontrado no Cofre');
  const amb = ambiente === 'producao' ? 'producao' : 'homologacao';
  const corpo = `<consStatServ xmlns="${NS}" versao="4.00"><tpAmb>${amb === 'producao' ? '1' : '2'}</tpAmb><cUF>29</cUF><xServ>STATUS</xServ></consStatServ>`;
  const { resp } = await postSoapSeguro(SERVICOS[modelo][amb].status, envelope('NFeStatusServico4', corpo), { cert, key },
    'http://www.portalfiscal.inf.br/nfe/wsdl/NFeStatusServico4/nfeStatusServicoNF');
  return { http: resp.status, cStat: tagXml(resp.texto, 'cStat'), xMotivo: tagXml(resp.texto, 'xMotivo'), url: SERVICOS[modelo][amb].status, bruto: resp.status !== 200 ? String(resp.texto).slice(0, 400) : undefined };
}

async function consultarProtocolo({ chave, modelo, ambiente, cert, key }) {
  const amb = ambiente === 'producao' ? 'producao' : 'homologacao';
  const corpo = `<consSitNFe xmlns="${NS}" versao="4.00"><tpAmb>${amb === 'producao' ? '1' : '2'}</tpAmb><xServ>CONSULTAR</xServ><chNFe>${chave}</chNFe></consSitNFe>`;
  const { resp } = await postSoapSeguro(SERVICOS[modelo][amb].consulta, envelope('NFeConsultaProtocolo4', corpo), { cert, key },
    'http://www.portalfiscal.inf.br/nfe/wsdl/NFeConsultaProtocolo4/nfeConsultaNF');
  const prot = (resp.texto.match(/<protNFe[\s\S]*?<\/protNFe>/) || [])[0] || null;
  return { cStat: tagXml(resp.texto, 'cStat'), xMotivo: tagXml(resp.texto, 'xMotivo'), protNFe: prot };
}

async function autorizar({ xmlAssinado, modelo, ambiente, cert, key }) {
  const amb = ambiente === 'producao' ? 'producao' : 'homologacao';
  const semDecl = xmlAssinado.replace(/^<\?xml[^>]*>\s*/, '');
  const corpo = `<enviNFe xmlns="${NS}" versao="4.00"><idLote>${Date.now().toString().slice(-15)}</idLote><indSinc>1</indSinc>${semDecl}</enviNFe>`;
  const { resp } = await postSoapSeguro(SERVICOS[modelo][amb].autorizacao, envelope('NFeAutorizacao4', corpo), { cert, key },
    'http://www.portalfiscal.inf.br/nfe/wsdl/NFeAutorizacao4/nfeAutorizacaoLote');
  const prot = (resp.texto.match(/<protNFe[\s\S]*?<\/protNFe>/) || [])[0] || null;
  const infProt = prot ? tagXml(prot, 'infProt') : null;
  return {
    http: resp.status,
    cStatLote: tagXml(resp.texto, 'cStat'),
    xMotivoLote: tagXml(resp.texto, 'xMotivo'),
    cStat: infProt ? tagXml(infProt, 'cStat') : null,
    xMotivo: infProt ? tagXml(infProt, 'xMotivo') : null,
    nProt: infProt ? tagXml(infProt, 'nProt') : null,
    protNFe: prot,
    bruto: !prot ? String(resp.texto).slice(0, 600) : undefined,
  };
}

const montarProc = (nfe, prot) =>
  `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="${NS}" versao="4.00">${nfe.replace(/^<\?xml[^>]*>\s*/, '')}${prot.replace(/^<\?xml[^>]*>\s*/, '')}</nfeProc>`;

// ---------------- emissão em lote ----------------
// Emite as vendas indicadas (ou as próximas pendentes) do cliente, até o limite de tempo.
export async function emitirLote(admin, { clienteId, ids = null, max = 25, limiteMs = LIMITE_TEMPO_MS, status = ['pendente', 'rejeitada', 'emitindo'] }) {
  const inicio = Date.now();
  const { data: cfg, error: eCfg } = await admin.from('emissao_config').select('*').eq('cliente_id', clienteId).maybeSingle();
  if (eCfg || !cfg) throw new Error('Configuração de emissão não encontrada para este cliente');
  const cnpj = so(cfg.emitente?.cnpj);
  const { cert, key } = await carregarCertificado(cnpj);
  if (!cert || !key) throw new Error('Certificado A1 do emitente não está no Cofre Fiscal');

  const { data: produtos } = await admin.from('emissao_produtos').select('*').eq('cliente_id', clienteId);
  const mapa = new Map((produtos || []).map((p) => [p.nome_origem, p]));
  const padrao = { codigo: cfg.prod_codigo || '1', descricao: cfg.prod_descricao, ncm: cfg.ncm_padrao, cfop: cfg.cfop_padrao, unidade: cfg.unidade };

  let q = admin.from('vendas_importadas').select('*').eq('cliente_id', clienteId).in('status', status)
    .order('tentativas', { ascending: true, nullsFirst: true }).order('data_venda', { ascending: true }).limit(max);
  if (ids?.length) q = q.in('id', ids.slice(0, 200));
  else q = q.or('origem.is.null,origem.neq.avulsa'); // NF-e avulsa só é emitida quando pedida pelo id
  const { data: vendas, error: eV } = await q;
  if (eV) throw new Error('Erro lendo vendas: ' + eV.message);

  const res = { emitidas: 0, rejeitadas: 0, erros: 0, processadas: 0, detalhes: [] };
  for (const v of vendas || []) {
    if (Date.now() - inicio > limiteMs) break;
    res.processadas++;
    let enviando = false;
    const av = v.dados?.avulsa ? v.dados : null;
    const modelo = av ? '55' : v.modelo && v.status !== 'pendente' ? v.modelo : (so(v.comprador_cpf) && v.comprador_endereco?.xLgr && cfg.modelo_com_cpf === '55' ? '55' : cfg.modelo);
    const ambiente = av ? (av.ambiente === 'producao' ? 'producao' : 'homologacao') : cfg.ambiente;
    const serie = av ? Number(av.serie) || cfg.serie_nfe || 2 : modelo === '65' ? cfg.serie_nfce : cfg.serie_nfe;
    try {
      // 1) Se já foi enviada antes (emitindo, ou rejeitada com XML guardado), verifica na SEFAZ se foi autorizada
      if (['emitindo', 'rejeitada'].includes(v.status) && v.chave_acesso && v.xml_assinado && v.modelo) {
        const c = await consultarProtocolo({ chave: v.chave_acesso, modelo: v.modelo, ambiente: v.ambiente, cert, key });
        if (['100', '150'].includes(c.cStat) && c.protNFe) {
          await concluir(admin, { v, cfg, xmlAssinado: v.xml_assinado, protNFe: c.protNFe, nProt: tagXml(c.protNFe, 'nProt') });
          res.emitidas++; res.detalhes.push({ id: v.id, ok: true, recuperada: true });
          continue;
        }
      }
      // 2) Número: reaproveita o da tentativa anterior que NÃO foi autorizada (mesmo modelo/série/ambiente)
      let numero = v.numero && v.modelo === modelo && v.serie === serie && v.ambiente === ambiente ? v.numero : null;
      if (!numero) {
        const { data: n, error: eN } = await admin.rpc('emissao_proximo_numero', { p_cliente: clienteId, p_modelo: modelo, p_serie: serie, p_ambiente: ambiente });
        if (eN) throw new Error('Numeração: ' + eN.message);
        numero = n;
      }
      const prod = { ...padrao, ...(mapa.get(v.produto) || {}) };
      const m = montarXml({ cfg, venda: v, prod, numero, serie, modelo, ambiente });
      const assinado = assinarNFe(m.xml, m.chave, { cert, key });
      // grava ANTES de enviar: se a resposta se perder, a próxima rodada consulta pela chave
      await admin.from('vendas_importadas').update({
        status: 'emitindo', modelo, serie, numero, ambiente, chave_acesso: m.chave, xml_assinado: assinado,
        tentativas: (v.tentativas || 0) + 1, motivo: null,
      }).eq('id', v.id);
      enviando = true; // a partir daqui, falha de rede pode ter deixado a nota autorizada: fica "emitindo" para consultar
      let r = await autorizar({ xmlAssinado: assinado, modelo, ambiente, cert, key });
      let m2 = m, assinado2 = assinado;
      if (r.cStat === '487' && modelo === '55' && autXmlDoc(cfg) !== AUTXML_SEFAZ_BA) {
        // escritório não vinculado ao cliente na SEFAZ-BA: grava o CNPJ da SEFAZ no autXML e reenvia (mesmo número)
        cfg.emitente = { ...(cfg.emitente || {}), aut_xml: AUTXML_SEFAZ_BA };
        await admin.from('emissao_config').update({ emitente: cfg.emitente }).eq('cliente_id', clienteId);
        m2 = montarXml({ cfg, venda: v, prod, numero, serie, modelo, ambiente });
        assinado2 = assinarNFe(m2.xml, m2.chave, { cert, key });
        await admin.from('vendas_importadas').update({ chave_acesso: m2.chave, xml_assinado: assinado2 }).eq('id', v.id);
        r = await autorizar({ xmlAssinado: assinado2, modelo, ambiente, cert, key });
      }
      if (['100', '150'].includes(r.cStat) && r.protNFe) {
        await concluir(admin, { v: { ...v, modelo, serie, numero, ambiente, chave_acesso: m2.chave }, cfg, xmlAssinado: assinado2, protNFe: r.protNFe, nProt: r.nProt });
        res.emitidas++; res.detalhes.push({ id: v.id, ok: true, numero, chave: m2.chave });
      } else if (r.cStat === '204' || r.cStat === '539') {
        // duplicidade: o mesmo número já foi autorizado numa tentativa anterior (resposta perdida).
        // Busca a nota autorizada pela chave que a SEFAZ informa e conclui a venda.
        const chaveAut = (String(r.xMotivo || '').match(/(\d{44})/) || [])[1];
        const c = chaveAut ? await consultarProtocolo({ chave: chaveAut, modelo, ambiente, cert, key }) : null;
        if (c && ['100', '150'].includes(c.cStat) && c.protNFe) {
          await admin.from('vendas_importadas').update({
            status: 'emitida', chave_acesso: chaveAut, protocolo: tagXml(c.protNFe, 'nProt'), emitido_em: new Date().toISOString(),
            xml_assinado: null, motivo: 'Autorizada numa tentativa anterior (resposta da SEFAZ se perdeu); XML original não recuperado',
          }).eq('id', v.id);
          res.emitidas++; res.detalhes.push({ id: v.id, ok: true, recuperada: true, numero, chave: chaveAut });
        } else {
          await admin.from('vendas_importadas').update({ motivo: `${r.cStat} - ${r.xMotivo}` }).eq('id', v.id);
          res.erros++; res.detalhes.push({ id: v.id, ok: false, motivo: `${r.cStat} - ${r.xMotivo}` });
        }
      } else {
        const motivo = r.cStat ? `${r.cStat} - ${r.xMotivo}` : `Lote ${r.cStatLote || r.http} - ${r.xMotivoLote || r.bruto || 'sem resposta'}`;
        await admin.from('vendas_importadas').update({ status: 'rejeitada', motivo: motivo.slice(0, 500) }).eq('id', v.id);
        res.rejeitadas++; res.detalhes.push({ id: v.id, ok: false, motivo });
        if (r.cStat && /^(2|4|5|6|7)\d\d$/.test(r.cStat) && res.rejeitadas >= 3 && res.emitidas === 0) break; // erro de configuração: não insiste
      }
    } catch (e) {
      // falha depois de gravar o XML (tempo esgotado, conexão): fica "emitindo" — a próxima rodada consulta a chave antes de reenviar
      const st = enviando || v.status === 'emitindo' ? 'emitindo' : 'rejeitada';
      await admin.from('vendas_importadas').update({ status: st, motivo: String(e.message).slice(0, 500) }).eq('id', v.id);
      res.erros++; res.detalhes.push({ id: v.id, ok: false, motivo: e.message });
      if (/não configurad|Certificado|CSC|NCM|exige/.test(e.message)) break; // configuração: para o lote
    }
  }
  const { count } = await admin.from('vendas_importadas').select('id', { count: 'exact', head: true }).eq('cliente_id', clienteId).in('status', ['pendente', 'emitindo']);
  res.restantes = count || 0;
  return res;
}

async function concluir(admin, { v, cfg, xmlAssinado, protNFe, nProt }) {
  const proc = montarProc(xmlAssinado, protNFe);
  await admin.from('vendas_importadas').update({
    status: 'emitida', protocolo: nProt, emitido_em: new Date().toISOString(), motivo: null, xml_assinado: null,
  }).eq('id', v.id);
  if (v.ambiente !== 'producao') return; // homologação não vai para Documentos Fiscais
  const it = interpretarDocumento({ nsu: null, schema: 'procNFe_v4.00.xsd', xml: proc });
  it.registro.origem_xml = 'emissao';
  const resumo = { documentos: 0, completos: 0, resumos: 0, eventos: 0, mantidos: 0 };
  await gravarLote(admin, v.cliente_id, [it.registro], [], resumo, 'emitente');
}

// ---------------- cancelamento (evento 110111) ----------------
export async function cancelarNota(admin, { clienteId, vendaId, justificativa }) {
  const just = String(justificativa || '').replace(/\s+/g, ' ').trim();
  if (just.length < 15 || just.length > 255) throw new Error('A justificativa precisa ter entre 15 e 255 caracteres.');
  const { data: v } = await admin.from('vendas_importadas').select('*').eq('id', vendaId).eq('cliente_id', clienteId).maybeSingle();
  if (!v) throw new Error('Venda não encontrada.');
  if (v.status !== 'emitida' || !v.chave_acesso || !v.protocolo) throw new Error('Só é possível cancelar nota autorizada.');
  const { data: cfg } = await admin.from('emissao_config').select('emitente').eq('cliente_id', clienteId).maybeSingle();
  const cnpj = so(cfg?.emitente?.cnpj);
  const { cert, key } = await carregarCertificado(cnpj);
  if (!cert || !key) throw new Error('Certificado A1 do emitente não está no Cofre Fiscal');
  const amb = v.ambiente === 'producao' ? 'producao' : 'homologacao';
  const id = `ID110111${v.chave_acesso}01`;
  const evento =
    `<evento xmlns="${NS}" versao="1.00"><infEvento Id="${id}"><cOrgao>29</cOrgao><tpAmb>${amb === 'producao' ? '1' : '2'}</tpAmb>` +
    `<CNPJ>${cnpj}</CNPJ><chNFe>${v.chave_acesso}</chNFe><dhEvento>${dhBahia()}</dhEvento><tpEvento>110111</tpEvento>` +
    `<nSeqEvento>1</nSeqEvento><verEvento>1.00</verEvento><detEvento versao="1.00"><descEvento>Cancelamento</descEvento>` +
    `<nProt>${v.protocolo}</nProt><xJust>${esc(just)}</xJust></detEvento></infEvento></evento>`;
  const assinado = assinarEvento(evento, id, { cert, key }).replace(/^<\?xml[^>]*>\s*/, '');
  const corpo = `<envEvento xmlns="${NS}" versao="1.00"><idLote>${Date.now().toString().slice(-15)}</idLote>${assinado}</envEvento>`;
  const { resp } = await postSoapSeguro(SERVICOS[v.modelo][amb].evento, envelope('NFeRecepcaoEvento4', corpo), { cert, key },
    'http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEvento');
  const ret = (resp.texto.match(/<retEvento[\s\S]*?<\/retEvento>/) || [])[0] || '';
  const cStat = tagXml(ret, 'cStat') || tagXml(resp.texto, 'cStat');
  const xMotivo = tagXml(ret, 'xMotivo') || tagXml(resp.texto, 'xMotivo');
  if (!['135', '136', '155'].includes(cStat)) throw new Error(`SEFAZ não cancelou: ${cStat || resp.status} - ${xMotivo || String(resp.texto).slice(0, 200)}`);
  const nProtCanc = tagXml(ret, 'nProt');
  await admin.from('vendas_importadas').update({ status: 'cancelada', motivo: `Cancelada (prot. ${nProtCanc}): ${just}`.slice(0, 500) }).eq('id', v.id);
  await admin.from('documentos_fiscais').update({ situacao_nfe: '3' }).eq('chave_acesso', v.chave_acesso);
  return { cStat, xMotivo, protocolo: nProtCanc };
}

// ---------------- trava de emissão (uma de cada vez por cliente) ----------------
// Evita que a rotina automática e a tela emitam a mesma venda ao mesmo tempo.
export async function pegarTrava(admin, clienteId, segundos = 58) {
  const agora = new Date();
  const ate = new Date(agora.getTime() + segundos * 1000).toISOString();
  const { data } = await admin.from('emissao_config').update({ email_trava_ate: ate })
    .eq('cliente_id', clienteId).or(`email_trava_ate.is.null,email_trava_ate.lt.${agora.toISOString()}`).select('cliente_id');
  if (data?.length) return true;
  // sem configuração ainda: não há o que travar (a emissão vai avisar que falta configurar)
  const { data: existe } = await admin.from('emissao_config').select('cliente_id').eq('cliente_id', clienteId).maybeSingle();
  return !existe;
}
export async function soltarTrava(admin, clienteId) {
  await admin.from('emissao_config').update({ email_trava_ate: null }).eq('cliente_id', clienteId);
}

// ---------------- rotina automática (chamada a cada minuto pelo agendador do Supabase) ----------------
// 1) a cada 10 minutos lê a caixa de e-mail (XML + planilhas de vendas);
// 2) emite as vendas pendentes dos clientes com emissão automática ligada (até ~40 s por chamada).
export async function rotinaEmissao(admin, { lerCaixa }) {
  const inicio = Date.now();
  const res = { caixa: null, clientes: [] };
  if (new Date().getUTCMinutes() % 10 === 0) {
    try { res.caixa = await lerCaixa(admin, { limiteMs: 20000 }); } catch (e) { res.caixa = { erro: e.message }; }
  }
  const { data: cfgs } = await admin.from('emissao_config').select('cliente_id').eq('email_auto_emitir', true).eq('email_auto_pausado', false);
  for (const c of cfgs || []) {
    const resta = 48000 - (Date.now() - inicio);
    if (resta < 8000) break;
    const { count } = await admin.from('vendas_importadas').select('id', { count: 'exact', head: true })
      .eq('cliente_id', c.cliente_id).in('status', ['pendente', 'emitindo']).or('origem.is.null,origem.neq.avulsa');
    if (!count) continue;
    if (!(await pegarTrava(admin, c.cliente_id))) { res.clientes.push({ cliente_id: c.cliente_id, ocupado: true }); continue; }
    try {
      const r = await emitirLote(admin, { clienteId: c.cliente_id, max: 60, limiteMs: resta - 6000, status: ['pendente', 'emitindo'] });
      res.clientes.push({ cliente_id: c.cliente_id, emitidas: r.emitidas, rejeitadas: r.rejeitadas, erros: r.erros, restantes: r.restantes });
      // trava de segurança: muitas falhas e nenhuma nota → pausa a emissão automática e registra o motivo
      // (falha de conexão/tempo esgotado não pausa: a venda fica "emitindo" e é consultada/reenviada sozinha)
      const erroConfig = (r.detalhes || []).some((d) => !d.ok && /não configurad|Certificado|CSC|NCM|exige/.test(String(d.motivo)));
      if (r.emitidas === 0 && (r.rejeitadas >= 3 || erroConfig)) {
        const motivo = (r.detalhes || []).find((d) => !d.ok)?.motivo || 'falhas seguidas na emissão';
        await admin.from('emissao_config').update({ email_auto_pausado: true, email_pausa_motivo: `${new Date().toISOString().slice(0, 16)} — ${String(motivo).slice(0, 300)}` }).eq('cliente_id', c.cliente_id);
      }
    } catch (e) {
      res.clientes.push({ cliente_id: c.cliente_id, erro: e.message });
      await admin.from('emissao_config').update({ email_auto_pausado: true, email_pausa_motivo: `${new Date().toISOString().slice(0, 16)} — ${String(e.message).slice(0, 300)}` }).eq('cliente_id', c.cliente_id);
    } finally {
      await soltarTrava(admin, c.cliente_id);
    }
  }
  // vendas para empresas separadas pela lista de CNPJ: consulta a IE e aplica a regra (algumas por minuto)
  res.cnpj = { analisadas: 0, nfe: 0, nfce: 0, decidir: 0 };
  // NF-e de empresa rejeitada por endereço incompleto (ex.: cidade vazia): volta para nova checagem do CNPJ
  await admin.from('vendas_importadas').update({ status: 'ignorada', motivo: 'CNPJ: aguardando checagem de IE' })
    .eq('status', 'rejeitada').eq('modelo', '55').ilike('motivo', '%xMun%').not('dados->cnpj_lista', 'is', null);
  // análises que pararam por falta de resposta das bases públicas (UF desconhecida): voltam para a fila
  await admin.from('vendas_importadas').update({ motivo: 'CNPJ: aguardando checagem de IE' })
    .eq('status', 'ignorada').like('motivo', 'CNPJ: decidir — UF ? %');
  const { data: aguardando } = await admin.from('vendas_importadas').select('id, cliente_id, dados, tentativas')
    .eq('status', 'ignorada').eq('motivo', 'CNPJ: aguardando checagem de IE')
    .order('tentativas', { ascending: true, nullsFirst: true }).order('data_venda', { ascending: true }).limit(4);
  if (aguardando?.length) {
    const cc = await import('./_consulta-cadastro.js');
    const certs = new Map();
    for (const v of aguardando) {
      if (48000 - (Date.now() - inicio) < 22000) break;
      if (!certs.has(v.cliente_id)) {
        const { data: c } = await admin.from('emissao_config').select('emitente').eq('cliente_id', v.cliente_id).maybeSingle();
        certs.set(v.cliente_id, String(c?.emitente?.cnpj || '').replace(/\D/g, ''));
      }
      const it = v.dados?.cnpj_lista || {};
      let a;
      try { a = await cc.analisarCnpj({ certCnpj: certs.get(v.cliente_id), empresa: it.empresa, cnpj: it.cnpj, obs: it.obs }); }
      catch (e) { a = { sugestao: 'manual', motivo: `Falha na análise: ${e.message}` }; }
      res.cnpj.analisadas++;
      if (a.sugestao === 'repetir' && (v.tentativas || 0) < 6) {
        // bases públicas fora do ar/limite: continua na fila, vai para o fim e tenta de novo nas próximas rodadas
        await admin.from('vendas_importadas').update({ tentativas: (v.tentativas || 0) + 1 }).eq('id', v.id);
        res.cnpj.repetir = (res.cnpj.repetir || 0) + 1;
        continue;
      }
      const dados = { ...(v.dados || {}), cnpj_analise: { ...a, em: new Date().toISOString() } };
      const ok = ['nfe', 'nfce'].includes(a.sugestao) && (await cc.aplicarDecisao(admin, v.id, { acao: a.sugestao, cnpj: a.cnpj, ie: a.ie, razao: a.razao, ender: a.ender }));
      if (ok) { res.cnpj[a.sugestao]++; await admin.from('vendas_importadas').update({ dados }).eq('id', v.id); }
      else { res.cnpj.decidir++; await admin.from('vendas_importadas').update({ dados, motivo: `CNPJ: decidir — ${String(a.motivo || '').slice(0, 250)}` }).eq('id', v.id); }
    }
  }
  return { ok: true, ...res };
}
