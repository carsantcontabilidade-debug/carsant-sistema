// Módulo SEFAZ - Distribuição DF-e (Ambiente Nacional)
// Fase 1 do Sistema de Automação Fiscal CARSANT (captura de NF-e).
//
// Usa o certificado A1 do CLIENTE, guardado em variáveis de ambiente da
// Vercel com o padrão:
//   CERT_<CNPJ>_PEM  e  KEY_<CNPJ>_PEM
// O valor pode estar em PEM normal ou em base64 de uma linha só
// (gerado no PowerShell com [Convert]::ToBase64String).
//
// Mesmo padrão de mTLS com https.Agent usado em _inter.js e _webiss-nfse.js.
// Obs.: as Edge Functions do Supabase (Deno/rustls) não conseguem negociar
// TLS com o Ambiente Nacional — por isso esta parte roda em Node na Vercel.

import https from 'https';
import tls from 'tls';
import http from 'http';
import crypto from 'crypto';
import { ICP_BRASIL_CA } from './_icp-brasil-ca.js';

// Raízes padrão do Node + cadeia ICP-Brasil (a SEFAZ usa certificados ICP-Brasil)
const CA_CONFIAVEIS = [...tls.rootCertificates, ICP_BRASIL_CA];

// ACs intermediárias obtidas pelo endereço oficial (AIA) do próprio certificado
// do servidor, quando a SEFAZ não envia a cadeia completa. Ficam em memória.
// Segurança: só são aceitas se encadearem até uma raiz confiável (o Node valida).
const CA_EXTRAS = [];

function derParaPem(der) {
  const b64 = der.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----`;
}

function baixar(url) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, { timeout: 15000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return baixar(new URL(res.headers.location, url).toString()).then(resolve, reject);
      }
      const partes = [];
      res.on('data', (c) => partes.push(c));
      res.on('end', () => resolve(Buffer.concat(partes)));
    });
    req.on('timeout', () => req.destroy(new Error('timeout ao baixar ' + url)));
    req.on('error', reject);
  });
}

function aiaDe(textoInfoAccess) {
  const m = String(textoInfoAccess || '').match(/CA Issuers - URI:(\S+)/);
  return m ? m[1] : null;
}

// Conecta sem validar SÓ para ler a cadeia que o servidor apresenta
// (nenhum dado é enviado nesta conexão).
function lerCadeiaServidor(host, cert, key) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host, port: 443, servername: host, cert, key, rejectUnauthorized: false }, () => {
      const cadeia = [];
      let c = s.getPeerCertificate(true);
      const vistos = new Set();
      while (c && c.raw && !vistos.has(c.fingerprint256)) {
        vistos.add(c.fingerprint256);
        cadeia.push({
          titular: c.subject?.CN || null,
          emissor: c.issuer?.CN || null,
          validoAte: c.valid_to,
          aia: c.infoAccess?.['CA Issuers - URI']?.[0] || null,
        });
        c = c.issuerCertificate;
      }
      s.end();
      resolve(cadeia);
    });
    s.setTimeout(15000, () => s.destroy(new Error('timeout lendo cadeia')));
    s.on('error', reject);
  });
}

// Completa a cadeia baixando as ACs pelo AIA (até 4 níveis).
async function completarCadeia(urlInicial) {
  const baixadas = [];
  let url = urlInicial;
  for (let i = 0; i < 4 && url; i++) {
    const der = await baixar(url);
    let x;
    try {
      x = new crypto.X509Certificate(der);
    } catch {
      baixadas.push({ url, erro: 'arquivo não é um certificado DER' });
      break;
    }
    const pem = derParaPem(der);
    if (!CA_EXTRAS.includes(pem)) CA_EXTRAS.push(pem);
    baixadas.push({ url, titular: x.subject.split('\n').find((l) => l.startsWith('CN='))?.slice(3) || x.subject });
    if (x.subject === x.issuer) break; // chegou numa raiz
    url = aiaDe(x.infoAccess);
  }
  return baixadas;
}

export const URLS_DISTDFE = {
  homologacao: 'https://hom1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
  producao: 'https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
};

function lerPem(valor) {
  if (!valor) return undefined;
  const v = String(valor).trim();
  if (v.startsWith('-----BEGIN')) return v;
  try {
    return Buffer.from(v.replace(/\s/g, ''), 'base64').toString('utf8').trim();
  } catch {
    return v;
  }
}

// Lê o conteúdo de uma tag XML ignorando prefixo de namespace
export function tagXml(xml, nome) {
  const re = new RegExp(`<(?:\\w+:)?${nome}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${nome}>`);
  const m = String(xml).match(re);
  return m ? m[1] : null;
}

export function carregarCertificado(cnpj) {
  const cert = lerPem(process.env[`CERT_${cnpj}_PEM`]);
  const key = lerPem(process.env[`KEY_${cnpj}_PEM`]);
  return { cert, key };
}

function montarEnvelope({ tpAmb, cUFAutor, cnpj, ultNSU }) {
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">' +
    '<soap12:Body>' +
    '<nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">' +
    '<nfeDadosMsg>' +
    '<distDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">' +
    `<tpAmb>${tpAmb}</tpAmb>` +
    `<cUFAutor>${cUFAutor}</cUFAutor>` +
    `<CNPJ>${cnpj}</CNPJ>` +
    `<distNSU><ultNSU>${ultNSU}</ultNSU></distNSU>` +
    '</distDFeInt>' +
    '</nfeDadosMsg>' +
    '</nfeDistDFeInteresse>' +
    '</soap12:Body>' +
    '</soap12:Envelope>'
  );
}

function postSoap(url, envelope, agent) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request(
      {
        hostname: u.hostname,
        path: u.pathname,
        method: 'POST',
        agent,
        timeout: 30000,
        headers: {
          'Content-Type': 'application/soap+xml; charset=utf-8',
          'Content-Length': Buffer.byteLength(envelope),
        },
      },
      (res) => {
        let dados = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (dados += c));
        res.on('end', () => resolve({ status: res.statusCode, texto: dados }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('Tempo esgotado aguardando a SEFAZ')));
    req.on('error', reject);
    req.write(envelope);
    req.end();
  });
}

// Consulta um lote de documentos por último NSU.
// NÃO grava nada: devolve só o resumo e os docZip (base64+gzip) do lote.
export async function consultarDistDFe({
  cnpj,
  ambiente = 'homologacao',
  ultNSU = '000000000000000',
  cUFAutor = '29',
  incluirDocumentos = false,
}) {
  const cnpjLimpo = String(cnpj || '').replace(/\D/g, '');
  const { cert, key } = carregarCertificado(cnpjLimpo);
  if (!cert || !key) {
    const e = new Error(`Variáveis CERT_${cnpjLimpo}_PEM e/ou KEY_${cnpjLimpo}_PEM não configuradas na Vercel`);
    e.etapa = 'certificado';
    throw e;
  }

  const amb = ambiente === 'producao' ? 'producao' : 'homologacao';
  const novoAgent = () => new https.Agent({ cert, key, ca: [...CA_CONFIAVEIS, ...CA_EXTRAS], keepAlive: false });
  let agent = novoAgent();
  const envelope = montarEnvelope({
    tpAmb: amb === 'producao' ? '1' : '2',
    cUFAutor,
    cnpj: cnpjLimpo,
    ultNSU: String(ultNSU).padStart(15, '0'),
  });

  let resp;
  let diagnosticoCadeia;
  try {
    resp = await postSoap(URLS_DISTDFE[amb], envelope, agent);
  } catch (err) {
    const errosCadeia = ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_GET_ISSUER_CERT', 'SELF_SIGNED_CERT_IN_CHAIN'];
    if (!errosCadeia.includes(err.code)) {
      const e = new Error(err.message);
      e.etapa = 'conexao_tls';
      e.code = err.code;
      throw e;
    }
    // Cadeia incompleta: descobre o emissor pelo AIA e tenta de novo
    const host = new URL(URLS_DISTDFE[amb]).hostname;
    diagnosticoCadeia = { cadeia_servidor: [], acs_baixadas: [] };
    try {
      diagnosticoCadeia.cadeia_servidor = await lerCadeiaServidor(host, cert, key);
      const ultimo = diagnosticoCadeia.cadeia_servidor[diagnosticoCadeia.cadeia_servidor.length - 1];
      if (ultimo?.aia) diagnosticoCadeia.acs_baixadas = await completarCadeia(ultimo.aia);
      agent = novoAgent();
      resp = await postSoap(URLS_DISTDFE[amb], envelope, agent);
    } catch (err2) {
      const e = new Error(err2.message);
      e.etapa = 'conexao_tls_cadeia';
      e.code = err2.code;
      e.diagnostico = diagnosticoCadeia;
      throw e;
    }
  }

  const docs = [];
  const re = /<(?:\w+:)?docZip([^>]*)>([^<]*)<\/(?:\w+:)?docZip>/g;
  let m;
  while ((m = re.exec(resp.texto))) {
    const nsu = (m[1].match(/NSU="(\d+)"/) || [])[1] || null;
    const schema = (m[1].match(/schema="([^"]+)"/) || [])[1] || null;
    docs.push(incluirDocumentos ? { nsu, schema, conteudo: m[2] } : { nsu, schema });
  }

  return {
    ok: resp.status === 200,
    etapa: 'resposta_sefaz',
    ambiente: amb,
    http: resp.status,
    cStat: tagXml(resp.texto, 'cStat'),
    xMotivo: tagXml(resp.texto, 'xMotivo'),
    ultNSU: tagXml(resp.texto, 'ultNSU'),
    maxNSU: tagXml(resp.texto, 'maxNSU'),
    documentos_no_lote: docs.length,
    documentos: docs,
    trecho_erro: resp.status === 200 ? undefined : resp.texto.slice(0, 600),
    diagnostico_cadeia: diagnosticoCadeia,
  };
}
