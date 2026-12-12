// =====================================================================
// Consulta Cadastro de contribuintes do ICMS (NfeConsultaCadastro 4.00 / ConsCad 2.00)
// Serviço oficial da SEFAZ de cada estado, com certificado A1 (sem CAPTCHA).
// URLs do Portal Nacional da NF-e (Relação de Serviços Web, produção, 12/12/2026).
// Estados sem o serviço: conferência manual (SINTEGRA do estado).
// =====================================================================
import { carregarCertificado, postSoapSeguro, tagXml } from './_sefaz-dfe.js';

const SVRS = 'https://cad.svrs.rs.gov.br/ws/cadconsultacadastro/cadconsultacadastro4.asmx';
export const CAD_URLS = {
  AM: 'https://nfe.sefaz.am.gov.br/services2/services/CadConsultaCadastro4',
  BA: 'https://nfe.sefaz.ba.gov.br/webservices/CadConsultaCadastro4/CadConsultaCadastro4.asmx',
  GO: 'https://nfe.sefaz.go.gov.br/nfe/services/CadConsultaCadastro4',
  MG: 'https://nfe.fazenda.mg.gov.br/nfe2/services/CadConsultaCadastro4',
  MS: 'https://nfe.sefaz.ms.gov.br/ws/CadConsultaCadastro4',
  MT: 'https://nfe.sefaz.mt.gov.br/nfews/v2/services/CadConsultaCadastro4',
  PE: 'https://nfe.sefaz.pe.gov.br/nfe-service/services/CadConsultaCadastro4',
  PR: 'https://nfe.sefa.pr.gov.br/nfe/CadConsultaCadastro4',
  RS: SVRS, SP: 'https://nfe.fazenda.sp.gov.br/ws/cadconsultacadastro4.asmx',
  AC: SVRS, ES: SVRS, PB: SVRS, RN: SVRS, SC: SVRS,
};
const so = (v) => String(v ?? '').replace(/\D/g, '');
const NS = 'http://www.portalfiscal.inf.br/nfe';

function envelope(corpo) {
  return '<?xml version="1.0" encoding="utf-8"?>' +
    '<soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body>' +
    `<nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/CadConsultaCadastro4">${corpo}</nfeDadosMsg>` +
    '</soap12:Body></soap12:Envelope>';
}

// Consulta um CNPJ numa UF. Retorna { suportado, cStat, xMotivo, cadastros: [{ ie, ativa, xNome, ender }] }
export async function consultarCadastro({ certCnpj, uf, cnpj }) {
  const UF = String(uf || '').toUpperCase();
  const url = CAD_URLS[UF];
  if (!url) return { suportado: false, cadastros: [] };
  const { cert, key } = await carregarCertificado(so(certCnpj));
  if (!cert || !key) throw new Error('Certificado A1 não encontrado no Cofre para a consulta de cadastro');
  const corpo = `<ConsCad xmlns="${NS}" versao="2.00"><infCons><xServ>CONS-CAD</xServ><UF>${UF}</UF><CNPJ>${so(cnpj)}</CNPJ></infCons></ConsCad>`;
  const { resp } = await postSoapSeguro(url, envelope(corpo), { cert, key }, 'http://www.portalfiscal.inf.br/nfe/wsdl/CadConsultaCadastro4/consultaCadastro');
  const texto = String(resp.texto || '');
  const infCons = tagXml(texto, 'infCons') || texto;
  const cadastros = (texto.match(/<infCad>[\s\S]*?<\/infCad>/g) || []).map((c) => {
    const e = tagXml(c, 'ender') || '';
    return {
      ie: so(tagXml(c, 'IE')), ativa: tagXml(c, 'cSit') === '1', xNome: tagXml(c, 'xNome'),
      ender: e ? { xLgr: tagXml(e, 'xLgr'), nro: tagXml(e, 'nro') || 'SN', xCpl: tagXml(e, 'xCpl') || '', xBairro: tagXml(e, 'xBairro'),
        cMun: so(tagXml(e, 'cMun')), xMun: tagXml(e, 'xMun'), UF, CEP: so(tagXml(e, 'CEP')) } : null,
    };
  });
  return { suportado: true, http: resp.status, cStat: tagXml(infCons, 'cStat'), xMotivo: tagXml(infCons, 'xMotivo'), cadastros, bruto: resp.status !== 200 ? texto.slice(0, 300) : undefined };
}

// Dados públicos do CNPJ (situação cadastral, UF e endereço). BrasilAPI com novas tentativas;
// se falhar (limite de consultas), CNPJ.ws público como segunda fonte.
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
async function brasilApi(cnpj) {
  for (let t = 0; t < 3; t++) {
    try {
      const r = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`, { signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        const d = await r.json();
        return {
          razao: d.razao_social, situacao: String(d.descricao_situacao_cadastral || '').toUpperCase(), uf: d.uf,
          ender: { xLgr: [d.descricao_tipo_de_logradouro, d.logradouro].filter(Boolean).join(' '), nro: d.numero || 'SN', xCpl: d.complemento || '',
            xBairro: d.bairro || '', cMun: String(d.codigo_municipio_ibge || ''), xMun: d.municipio || '', UF: d.uf, CEP: so(d.cep) },
        };
      }
      if (r.status === 404) return null;
    } catch { /* tenta de novo */ }
    await espera(1500 * (t + 1));
  }
  return null;
}
async function cnpjWs(cnpj) {
  try {
    const r = await fetch(`https://publica.cnpj.ws/cnpj/${cnpj}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const d = await r.json();
    const e = d.estabelecimento || {};
    const uf = e.estado?.sigla;
    return {
      razao: d.razao_social, situacao: String(e.situacao_cadastral || '').toUpperCase(), uf,
      ender: { xLgr: [e.tipo_logradouro, e.logradouro].filter(Boolean).join(' '), nro: e.numero || 'SN', xCpl: e.complemento || '',
        xBairro: e.bairro || '', cMun: String(e.cidade?.ibge_id || ''), xMun: e.cidade?.nome || '', UF: uf, CEP: so(e.cep) },
    };
  } catch { return null; }
}
export async function dadosCnpj(cnpj) {
  const c = so(cnpj);
  return (await brasilApi(c)) || (await cnpjWs(c));
}

// ---------- casamento "empresa da lista" × "venda importada" (nome + valor) ----------
const PARADAS = new Set(['ltda', 'me', 'mei', 'eireli', 'epp', 'sa', 'cia', 'e', 'de', 'da', 'do', 'dos', 'das']);
export function tokens(s) {
  return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\(.*?\)/g, ' ').replace(/[^a-z ]/g, ' ').split(/\s+/).filter((t) => t && !PARADAS.has(t));
}
function dice(a, b) {
  const big = (s) => { const o = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); o.set(g, (o.get(g) || 0) + 1); } return o; };
  if (!a || !b) return 0;
  const A = big(a), B = big(b); let inter = 0, tot = 0;
  for (const [g, n] of A) { inter += Math.min(n, B.get(g) || 0); tot += n; }
  for (const n of B.values()) tot += n;
  return tot ? (2 * inter) / tot : 0;
}
export function casarVenda(empresa, valor, vendas, usadas) {
  // compara com o nome fora dos parênteses e com cada trecho entre parênteses (ex.: "(Ciber)")
  const variantes = [tokens(empresa), ...(String(empresa).match(/\(([^)]*)\)/g) || []).map((p) => tokens(p.slice(1, -1)))].filter((t) => t.length);
  let melhor = null;
  for (const v of vendas) {
    if (usadas.has(v.id) || Math.abs(Number(v.valor) - Number(valor)) > 0.001) continue;
    const tv = tokens(v.comprador_nome);
    if (!tv.length) continue;
    for (const te of variantes) {
      const comuns = te.filter((t) => tv.includes(t)).length;
      const sim = dice(te.join(' '), tv.join(' '));
      if (!(comuns >= 2 || sim >= 0.85)) continue;
      const score = comuns * 2 + sim;
      if (!melhor || score > melhor.score) melhor = { venda: v, score, comuns, sim };
    }
  }
  return melhor;
}
