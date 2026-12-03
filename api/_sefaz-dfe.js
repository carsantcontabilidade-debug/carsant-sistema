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
import { ICP_BRASIL_CA } from './_icp-brasil-ca.js';

// Raízes padrão do Node + cadeia ICP-Brasil (a SEFAZ usa certificados ICP-Brasil)
const CA_CONFIAVEIS = [...tls.rootCertificates, ICP_BRASIL_CA];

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
  const agent = new https.Agent({ cert, key, ca: CA_CONFIAVEIS, keepAlive: false });
  const envelope = montarEnvelope({
    tpAmb: amb === 'producao' ? '1' : '2',
    cUFAutor,
    cnpj: cnpjLimpo,
    ultNSU: String(ultNSU).padStart(15, '0'),
  });

  let resp;
  try {
    resp = await postSoap(URLS_DISTDFE[amb], envelope, agent);
  } catch (err) {
    const e = new Error(err.message);
    e.etapa = 'conexao_tls';
    e.code = err.code;
    throw e;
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
  };
}
