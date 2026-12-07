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

import { certificadoDoCofre } from './_cofre.js';
import https from 'https';
import tls from 'tls';
import http from 'http';
import crypto from 'crypto';
import zlib from 'zlib';
import { SignedXml } from 'xml-crypto';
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

// Ordem: 1) variáveis CERT_/KEY_<CNPJ>_PEM da Vercel (piloto); 2) cofre do sistema (banco, criptografado)
export async function carregarCertificado(cnpj) {
  const cert = lerPem(process.env[`CERT_${cnpj}_PEM`]);
  const key = lerPem(process.env[`KEY_${cnpj}_PEM`]);
  if (cert && key) return { cert, key };
  return certificadoDoCofre(cnpj);
}

function montarEnvelope({ tpAmb, cUFAutor, cnpj, ultNSU, nsuEspecifico, chave }) {
  const filtro = chave
    ? `<consChNFe><chNFe>${chave}</chNFe></consChNFe>`
    : nsuEspecifico
      ? `<consNSU><NSU>${nsuEspecifico}</NSU></consNSU>`
      : `<distNSU><ultNSU>${ultNSU}</ultNSU></distNSU>`;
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
    filtro +
    '</distDFeInt>' +
    '</nfeDadosMsg>' +
    '</nfeDistDFeInteresse>' +
    '</soap12:Body>' +
    '</soap12:Envelope>'
  );
}

function postSoap(url, envelope, agent, action) {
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
          'Content-Type': `application/soap+xml; charset=utf-8${action ? `; action="${action}"` : ''}`,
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

// POST SOAP com mTLS. Se a SEFAZ não enviar a cadeia completa, descobre a AC
// emissora pelo AIA, valida até uma raiz confiável e tenta de novo.
export async function postSoapSeguro(url, envelope, { cert, key }, action) {
  const novoAgent = () => new https.Agent({ cert, key, ca: [...CA_CONFIAVEIS, ...CA_EXTRAS], keepAlive: false });
  const errosCadeia = ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_GET_ISSUER_CERT', 'SELF_SIGNED_CERT_IN_CHAIN'];
  try {
    return { resp: await postSoap(url, envelope, novoAgent(), action) };
  } catch (err) {
    if (!errosCadeia.includes(err.code)) {
      const e = new Error(err.message);
      e.etapa = 'conexao_tls';
      e.code = err.code;
      throw e;
    }
    const host = new URL(url).hostname;
    const diagnostico = { cadeia_servidor: [], acs_baixadas: [] };
    try {
      diagnostico.cadeia_servidor = await lerCadeiaServidor(host, cert, key);
      const ultimo = diagnostico.cadeia_servidor[diagnostico.cadeia_servidor.length - 1];
      if (ultimo?.aia) diagnostico.acs_baixadas = await completarCadeia(ultimo.aia);
      return { resp: await postSoap(url, envelope, novoAgent(), action), diagnostico };
    } catch (err2) {
      const e = new Error(err2.message);
      e.etapa = 'conexao_tls_cadeia';
      e.code = err2.code;
      e.diagnostico = diagnostico;
      throw e;
    }
  }
}

// Consulta um lote de documentos por último NSU.
// NÃO grava nada: devolve só o resumo e os docZip (base64+gzip) do lote.
export async function consultarDistDFe({
  cnpj,
  ambiente = 'homologacao',
  ultNSU = '000000000000000',
  cUFAutor = '29',
  incluirDocumentos = false,
  nsuEspecifico = null,
  chave = null,
}) {
  const cnpjLimpo = String(cnpj || '').replace(/\D/g, '');
  if (chave && !/^\d{44}$/.test(String(chave))) throw new Error('Chave de acesso inválida (precisa ter 44 números)');
  const { cert, key } = await carregarCertificado(cnpjLimpo);
  if (!cert || !key) {
    const e = new Error(`Certificado do CNPJ ${cnpjLimpo} não encontrado (nem na Vercel nem no cofre do sistema)`);
    e.etapa = 'certificado';
    throw e;
  }

  const amb = ambiente === 'producao' ? 'producao' : 'homologacao';
  const envelope = montarEnvelope({
    tpAmb: amb === 'producao' ? '1' : '2',
    cUFAutor,
    cnpj: cnpjLimpo,
    ultNSU: String(ultNSU).padStart(15, '0'),
    nsuEspecifico: nsuEspecifico ? String(nsuEspecifico).padStart(15, '0') : null,
    chave: chave ? String(chave) : null,
  });

  const { resp, diagnostico: diagnosticoCadeia } = await postSoapSeguro(URLS_DISTDFE[amb], envelope, { cert, key });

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

// =====================================================================
// CAPTURA COMPLETA: consulta lotes, descompacta, grava no Supabase,
// atualiza o NSU e registra o log. Usa o cliente "admin" (service role).
// =====================================================================


const MAX_LOTES_POR_EXECUCAO = 10; // cada lote traz até 50 documentos
const LIMITE_TEMPO_MS = 35000;    // para antes do limite de 60s da Vercel e grava o log

function descompactar(base64) {
  return zlib.gunzipSync(Buffer.from(base64, 'base64')).toString('utf8');
}

function dadosDaChave(chave) {
  // cUF(2) AAMM(4) CNPJ(14) mod(2) serie(3) nNF(9) tpEmis(1) cNF(8) DV(1)
  return {
    modelo: chave.slice(20, 22),
    serie: String(Number(chave.slice(22, 25))),
    numero: String(Number(chave.slice(25, 34))),
    cnpjEmitente: chave.slice(6, 20),
  };
}

function competenciaDe(dataIso) {
  return dataIso ? String(dataIso).slice(0, 7) : null;
}

function numeroOuNull(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Converte um docZip em registro de documento ou de evento
export function interpretarDocumento({ nsu, schema, xml, cnpjCliente }) {
  const s = String(schema || '');
  if (s.startsWith('resNFe')) {
    const chave = tagXml(xml, 'chNFe');
    const k = dadosDaChave(chave);
    return {
      tipo: 'documento',
      registro: {
        tipo_documento: k.modelo === '65' ? 'NFCe' : 'NFe',
        chave_acesso: chave,
        numero: k.numero,
        serie: k.serie,
        cnpj_emitente: tagXml(xml, 'CNPJ') || tagXml(xml, 'CPF') || k.cnpjEmitente,
        nome_emitente: tagXml(xml, 'xNome'),
        cnpj_destinatario: cnpjCliente,
        data_emissao: tagXml(xml, 'dhEmi'),
        valor_total: numeroOuNull(tagXml(xml, 'vNF')),
        competencia: competenciaDe(tagXml(xml, 'dhEmi')),
        tipo_operacao: tagXml(xml, 'tpNF'),
        situacao_nfe: tagXml(xml, 'cSitNFe'),
        protocolo: tagXml(xml, 'nProt'),
        situacao_xml: 'resumo',
        nsu,
        schema_xml: s,
        xml,
      },
    };
  }
  if (s.startsWith('procNFe')) {
    const chave = (xml.match(/Id="NFe(\d{44})"/) || [])[1] || tagXml(xml, 'chNFe');
    const k = dadosDaChave(chave);
    const emit = tagXml(xml, 'emit') || '';
    const dest = tagXml(xml, 'dest') || '';
    const ide = tagXml(xml, 'ide') || '';
    const icmsTot = tagXml(xml, 'ICMSTot') || '';
    return {
      tipo: 'documento',
      registro: {
        tipo_documento: k.modelo === '65' ? 'NFCe' : 'NFe',
        chave_acesso: chave,
        numero: tagXml(ide, 'nNF') || k.numero,
        serie: tagXml(ide, 'serie') || k.serie,
        cnpj_emitente: tagXml(emit, 'CNPJ') || tagXml(emit, 'CPF') || k.cnpjEmitente,
        nome_emitente: tagXml(emit, 'xNome'),
        cnpj_destinatario: tagXml(dest, 'CNPJ') || tagXml(dest, 'CPF') || cnpjCliente,
        nome_destinatario: tagXml(dest, 'xNome'),
        data_emissao: tagXml(ide, 'dhEmi') || tagXml(ide, 'dEmi'),
        valor_total: numeroOuNull(tagXml(icmsTot, 'vNF')),
        competencia: competenciaDe(tagXml(ide, 'dhEmi') || tagXml(ide, 'dEmi')),
        tipo_operacao: tagXml(ide, 'tpNF'),
        situacao_nfe: '1',
        protocolo: tagXml(xml, 'nProt'),
        situacao_xml: 'completo',
        nsu,
        schema_xml: s,
        xml,
      },
    };
  }
  if (s.startsWith('resEvento') || s.startsWith('procEventoNFe')) {
    return {
      tipo: 'evento',
      registro: {
        chave_acesso: tagXml(xml, 'chNFe'),
        tipo_evento: tagXml(xml, 'tpEvento'),
        descricao: tagXml(xml, 'xEvento') || tagXml(xml, 'descEvento'),
        sequencia: tagXml(xml, 'nSeqEvento') || '1',
        data_evento: tagXml(xml, 'dhEvento') || tagXml(xml, 'dhRecbto'),
        nsu,
        xml,
      },
    };
  }
  return { tipo: 'ignorado', schema: s };
}

export async function gravarLote(admin, clienteId, docs, eventos, resumo, papel = 'destinatario') {
  const agora = new Date().toISOString();
  // Dedup dentro do lote (fica a versão mais completa)
  const porChave = new Map();
  for (const d of docs) {
    const atual = porChave.get(d.chave_acesso);
    if (!atual || d.situacao_xml === 'completo') porChave.set(d.chave_acesso, d);
  }
  let lista = [...porChave.values()];
  if (lista.length) {
    // Não rebaixa XML completo já gravado para resumo
    const { data: completos, error: e1 } = await admin
      .from('documentos_fiscais')
      .select('chave_acesso')
      .eq('cliente_id', clienteId)
      .eq('situacao_xml', 'completo')
      .in('chave_acesso', lista.map((d) => d.chave_acesso));
    if (e1) throw new Error('Erro ao consultar documentos: ' + e1.message);
    const jaCompletos = new Set((completos || []).map((c) => c.chave_acesso));
    const antes = lista.length;
    lista = lista.filter((d) => !(d.situacao_xml === 'resumo' && jaCompletos.has(d.chave_acesso)));
    resumo.mantidos += antes - lista.length;
    if (lista.length) {
      const { error } = await admin.from('documentos_fiscais').upsert(
        lista.map((d) => ({ ...d, cliente_id: clienteId, papel, status_captura: 'capturado', atualizado_em: agora })),
        { onConflict: 'cliente_id,chave_acesso' },
      );
      if (error) throw new Error('Erro ao gravar documentos: ' + error.message);
    }
    resumo.documentos += lista.length;
    resumo.completos += lista.filter((d) => d.situacao_xml === 'completo').length;
    resumo.resumos += lista.filter((d) => d.situacao_xml === 'resumo').length;
  }
  if (eventos.length) {
    const porId = new Map(eventos.map((e) => [`${e.chave_acesso}|${e.tipo_evento}|${e.sequencia}`, e]));
    const { error } = await admin.from('eventos_fiscais').upsert(
      [...porId.values()].map((e) => ({ ...e, cliente_id: clienteId })),
      { onConflict: 'cliente_id,chave_acesso,tipo_evento,sequencia' },
    );
    if (error) throw new Error('Erro ao gravar eventos: ' + error.message);
    resumo.eventos += porId.size;
    // Cancelamento (110111): marca as notas como canceladas
    const cancel = [...porId.values()].filter((e) => e.tipo_evento === '110111').map((e) => e.chave_acesso);
    if (cancel.length) {
      await admin.from('documentos_fiscais').update({ situacao_nfe: '3', atualizado_em: agora })
        .eq('cliente_id', clienteId).in('chave_acesso', cancel);
    }
  }
}

// Certificado do ESCRITÓRIO (CARSANT): recebe as notas em que o CNPJ do escritório foi
// autorizado (autXML) pelos clientes. Cada nota vai para o cliente emitente (SAÍDA) e,
// se o destinatário também for cliente, para ele (ENTRADA). Notas de quem não é cliente são ignoradas.
export async function gravarLoteEscritorio(admin, docs, eventos, resumo) {
  const pendentes = []; // notas de CNPJs que ainda não são clientes: ficam guardadas (fila de espera)
  const { data: clientes, error } = await admin.from('clientes').select('id, cnpj');
  if (error) throw new Error('Erro lendo clientes: ' + error.message);
  const porCnpj = new Map();
  for (const c of clientes || []) {
    const d = String(c.cnpj || '').replace(/\D/g, '');
    if (d) porCnpj.set(d, c.id);
  }
  const grupos = new Map(); // "clienteId|papel" -> docs
  const add = (clienteId, papel, d) => {
    const k = `${clienteId}|${papel}`;
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(d);
  };
  for (const d of docs) {
    const emit = porCnpj.get(String(d.cnpj_emitente || '').replace(/\D/g, ''));
    const dest = porCnpj.get(String(d.cnpj_destinatario || '').replace(/\D/g, ''));
    if (emit) add(emit, 'emitente', d);
    if (dest && dest !== emit) add(dest, 'destinatario', d);
    if (!emit && !dest) pendentes.push({ chave_acesso: d.chave_acesso, tipo: 'documento', cnpj_emitente: d.cnpj_emitente || null, cnpj_destinatario: d.cnpj_destinatario || null, registro: d });
  }
  // eventos (ex.: cancelamento) vão para o cliente emitente (CNPJ dentro da chave)
  const eventosPorCliente = new Map();
  for (const e of eventos) {
    const emit = porCnpj.get(String(e.chave_acesso || '').slice(6, 20));
    if (!emit) {
      pendentes.push({ chave_acesso: `${e.chave_acesso}|${e.tipo_evento || ''}|${e.sequencia || ''}`, tipo: 'evento', cnpj_emitente: String(e.chave_acesso || '').slice(6, 20), cnpj_destinatario: null, registro: e });
      continue;
    }
    if (!eventosPorCliente.has(emit)) eventosPorCliente.set(emit, []);
    eventosPorCliente.get(emit).push(e);
  }
  for (const [k, lista] of grupos) {
    const [clienteId, papel] = k.split('|');
    const evs = papel === 'emitente' ? (eventosPorCliente.get(clienteId) || []) : [];
    await gravarLote(admin, clienteId, lista, evs, resumo, papel);
    if (papel === 'emitente') eventosPorCliente.delete(clienteId);
  }
  for (const [clienteId, lista] of eventosPorCliente) await gravarLote(admin, clienteId, [], lista, resumo, 'emitente');
  if (pendentes.length) {
    const { error: errP } = await admin.from('documentos_fiscais_pendentes').upsert(pendentes, { onConflict: 'chave_acesso' });
    if (errP) throw new Error('Erro guardando na fila de espera: ' + errP.message);
    resumo.na_fila = (resumo.na_fila || 0) + pendentes.length;
  }
}

// Fila de espera: quando um CNPJ vira cliente, as notas guardadas são atribuídas a ele.
export async function atribuirPendentes(admin) {
  const { data: fila, error } = await admin.from('documentos_fiscais_pendentes').select('chave_acesso, tipo, cnpj_emitente, cnpj_destinatario, registro').limit(2000);
  if (error) throw new Error('Erro lendo a fila de espera: ' + error.message);
  if (!fila?.length) return { atribuidos: 0, na_fila: 0 };
  const { data: clientes } = await admin.from('clientes').select('cnpj');
  const cnpjs = new Set((clientes || []).map((c) => String(c.cnpj || '').replace(/\D/g, '')).filter(Boolean));
  const prontos = fila.filter((f) => cnpjs.has(f.cnpj_emitente) || cnpjs.has(f.cnpj_destinatario));
  if (!prontos.length) return { atribuidos: 0, na_fila: fila.length };
  const resumo = { documentos: 0, completos: 0, resumos: 0, eventos: 0, ignorados: 0, mantidos: 0 };
  await gravarLoteEscritorio(admin,
    prontos.filter((f) => f.tipo === 'documento').map((f) => f.registro),
    prontos.filter((f) => f.tipo === 'evento').map((f) => f.registro), resumo);
  await admin.from('documentos_fiscais_pendentes').delete().in('chave_acesso', prontos.map((f) => f.chave_acesso));
  return { atribuidos: prontos.length, na_fila: fila.length - prontos.length };
}

// Consulta notas pela CHAVE com o certificado do escritório (autXML). Não depende da fila de NSU.
export async function consultarChavesEscritorio(admin, { chaves }) {
  const lista = [...new Set((chaves || []).map((c) => String(c).replace(/\D/g, '')))].filter((c) => c.length === 44).slice(0, 20);
  if (!lista.length) throw new Error('Informe ao menos uma chave de acesso com 44 números');
  const { data: esc } = await admin.from('certificados_clientes').select('cnpj').eq('escritorio', true).eq('status', 'ativo').limit(1);
  if (!esc?.length) throw new Error('Certificado do escritório não cadastrado no Cofre');
  const cnpjEsc = esc[0].cnpj;
  const resultados = [];
  const resumo = { documentos: 0, completos: 0, resumos: 0, eventos: 0, ignorados: 0, mantidos: 0 };
  for (const chave of lista) {
    try {
      const r = await consultarDistDFe({ cnpj: cnpjEsc, ambiente: 'producao', chave, incluirDocumentos: true });
      const docs = []; const eventos = [];
      for (const d of r.documentos || []) {
        const it = interpretarDocumento({ nsu: d.nsu, schema: d.schema, xml: descompactar(d.conteudo), cnpjCliente: cnpjEsc });
        if (it.tipo === 'documento') docs.push(it.registro);
        else if (it.tipo === 'evento') eventos.push(it.registro);
      }
      if (docs.length || eventos.length) await gravarLoteEscritorio(admin, docs, eventos, resumo);
      resultados.push({ chave, cStat: r.cStat, xMotivo: r.xMotivo, documentos: docs.length, completos: docs.filter((d) => d.situacao_xml === 'completo').length, eventos: eventos.length });
    } catch (e) {
      resultados.push({ chave, erro: e.message });
    }
  }
  return { ok: true, cnpj_escritorio: cnpjEsc, resultados, ...resumo };
}

// Captura os documentos de UM certificado cadastrado em certificados_clientes.
// Em homologação não altera o NSU guardado (que é o de produção).
export async function capturarCliente(admin, { cnpj, ambiente = 'producao', limiteMs = LIMITE_TEMPO_MS }) {
  const cnpjLimpo = String(cnpj).replace(/\D/g, '');
  const amb = ambiente === 'homologacao' ? 'homologacao' : 'producao';

  const { data: certRow, error: errCert } = await admin
    .from('certificados_clientes')
    .select('id, cliente_id, cnpj, ult_nsu, status, escritorio')
    .eq('cnpj', cnpjLimpo)
    .maybeSingle();
  if (errCert) throw new Error('Erro lendo certificados_clientes: ' + errCert.message);
  if (!certRow) throw new Error(`CNPJ ${cnpjLimpo} não cadastrado em certificados_clientes`);
  if (certRow.status !== 'ativo') throw new Error(`Certificado do CNPJ ${cnpjLimpo} não está ativo`);

  // Regra da SEFAZ: depois de "nenhum documento" (137) esperar 1 hora
  if (amb === 'producao') {
    const umaHoraAtras = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    let qUlt = admin.from('captura_logs').select('executado_em, cstat');
    qUlt = certRow.escritorio ? qUlt.eq('cnpj', cnpjLimpo) : qUlt.eq('cliente_id', certRow.cliente_id);
    const { data: ult } = await qUlt
      .eq('ambiente', 'producao')
      .gte('executado_em', umaHoraAtras)
      .in('cstat', ['137', '656'])
      .order('executado_em', { ascending: false })
      .limit(1);
    if (ult && ult.length) {
      return {
        ok: true,
        aguardando: true,
        mensagem: 'A SEFAZ pede 1 hora de intervalo após "nenhum documento". Tente depois de ' +
          new Date(new Date(ult[0].executado_em).getTime() + 3600000).toLocaleTimeString('pt-BR', { timeZone: 'America/Bahia' }),
      };
    }
  }

  const inicio = Date.now();
  let ultNSU = amb === 'producao' ? (certRow.ult_nsu || '000000000000000') : '000000000000000';
  const resumo = { lotes: 0, documentos: 0, resumos: 0, completos: 0, eventos: 0, ignorados: 0, mantidos: 0 };
  let ultimo = null;

  try {
    for (let i = 0; i < MAX_LOTES_POR_EXECUCAO; i++) {
      const r = await consultarDistDFe({ cnpj: cnpjLimpo, ambiente: amb, ultNSU, incluirDocumentos: true });
      ultimo = r;
      resumo.lotes++;
      if (r.cStat !== '138') {
        // 137 = nada novo; 656 = consumo indevido. A SEFAZ informa o ultNSU a usar:
        // grava se for maior que o atual, para a próxima execução continuar dele.
        if (amb === 'producao' && r.ultNSU && Number(r.ultNSU) > Number(ultNSU)) {
          ultNSU = r.ultNSU;
          await admin.from('certificados_clientes').update({ ult_nsu: ultNSU }).eq('id', certRow.id);
        }
        break;
      }

      // Interpreta o lote inteiro e grava de uma vez (mais rápido)
      const docs = [];
      const eventos = [];
      for (const d of r.documentos) {
        const xml = descompactar(d.conteudo);
        const it = interpretarDocumento({ nsu: d.nsu, schema: d.schema, xml, cnpjCliente: cnpjLimpo });
        if (it.tipo === 'documento') docs.push(it.registro);
        else if (it.tipo === 'evento') eventos.push(it.registro);
        else resumo.ignorados++;
      }
      if (certRow.escritorio) await gravarLoteEscritorio(admin, docs, eventos, resumo);
      else await gravarLote(admin, certRow.cliente_id, docs, eventos, resumo);

      ultNSU = r.ultNSU || ultNSU;
      if (amb === 'producao') {
        await admin.from('certificados_clientes').update({ ult_nsu: ultNSU }).eq('id', certRow.id);
      }
      if (r.ultNSU && r.maxNSU && r.ultNSU === r.maxNSU) break; // fila esvaziada
      if (Date.now() - inicio > limiteMs) break;          // continua na próxima execução
    }

    await admin.from('captura_logs').insert({
      cliente_id: certRow.cliente_id,
      cnpj: cnpjLimpo,
      status: ultimo && ['137', '138'].includes(ultimo.cStat) ? 'sucesso' : 'erro',
      documentos_novos: resumo.documentos + resumo.eventos,
      ambiente: amb,
      cstat: ultimo?.cStat,
      xmotivo: ultimo?.xMotivo,
      ult_nsu: ultimo?.ultNSU,
      max_nsu: ultimo?.maxNSU,
      mensagem_erro: ultimo && !['137', '138'].includes(ultimo.cStat) ? ultimo.xMotivo : null,
    });

    return {
      ok: true,
      ambiente: amb,
      cnpj: cnpjLimpo,
      cStat: ultimo?.cStat,
      xMotivo: ultimo?.xMotivo,
      ultNSU: ultimo?.ultNSU,
      maxNSU: ultimo?.maxNSU,
      ...resumo,
      ha_mais: ultimo?.cStat === '138' && Number(ultimo?.maxNSU || 0) > Number(ultimo?.ultNSU || 0),
    };
  } catch (err) {
    await admin.from('captura_logs').insert({
      cliente_id: certRow.cliente_id,
      cnpj: cnpjLimpo,
      status: 'erro',
      documentos_novos: resumo.documentos + resumo.eventos,
      ambiente: amb,
      mensagem_erro: String(err.message || err).slice(0, 500),
    });
    throw err;
  }
}


// Recupera documentos de NSUs específicos (lacunas), um por consulta (consNSU).
// Para antes do limite de tempo e devolve o próximo NSU a consultar.
export async function recuperarLacuna(admin, { cnpj, de, ate }) {
  const cnpjLimpo = String(cnpj).replace(/\D/g, '');
  const { data: certRow, error } = await admin
    .from('certificados_clientes')
    .select('id, cliente_id, status, escritorio')
    .eq('cnpj', cnpjLimpo)
    .maybeSingle();
  if (error || !certRow) throw new Error('Certificado não encontrado para o CNPJ ' + cnpjLimpo);

  const inicio = Date.now();
  const resumo = { consultados: 0, documentos: 0, resumos: 0, completos: 0, eventos: 0, ignorados: 0, mantidos: 0, sem_documento: [] };
  let nsu = Number(de);
  const fim = Number(ate);
  let ultimoCStat = null;
  let ultimoMotivo = null;
  while (nsu <= fim && Date.now() - inicio < LIMITE_TEMPO_MS) {
    const r = await consultarDistDFe({ cnpj: cnpjLimpo, ambiente: 'producao', nsuEspecifico: nsu, incluirDocumentos: true });
    resumo.consultados++;
    ultimoCStat = r.cStat;
    ultimoMotivo = r.xMotivo;
    if (r.cStat === '138') {
      const docs = [];
      const eventos = [];
      for (const d of r.documentos) {
        const xml = descompactar(d.conteudo);
        const it = interpretarDocumento({ nsu: d.nsu, schema: d.schema, xml, cnpjCliente: cnpjLimpo });
        if (it.tipo === 'documento') docs.push(it.registro);
        else if (it.tipo === 'evento') eventos.push(it.registro);
        else resumo.ignorados++;
      }
      if (certRow.escritorio) await gravarLoteEscritorio(admin, docs, eventos, resumo);
      else await gravarLote(admin, certRow.cliente_id, docs, eventos, resumo);
    } else if (r.cStat === '137' || r.cStat === '632') {
      resumo.sem_documento.push(String(nsu));
    } else {
      break; // rejeição (ex.: 656) — para e informa
    }
    nsu++;
  }

  const concluida = nsu > fim;
  await admin.from('captura_logs').insert({
    cliente_id: certRow.cliente_id,
    status: ['137', '138', '632'].includes(ultimoCStat) ? 'sucesso' : 'erro',
    documentos_novos: resumo.documentos + resumo.eventos,
    ambiente: 'producao',
    cstat: concluida ? 'LACUNA_OK' : ultimoCStat,
    xmotivo: ultimoMotivo,
    ult_nsu: String(nsu - 1).padStart(15, '0'),
    mensagem_erro: concluida
      ? `Lacuna ${de}-${ate} recuperada`
      : `Lacuna ${de}-${ate}: continuar do NSU ${String(nsu).padStart(15, '0')}`,
  });

  return { ok: true, de, ate, concluida, proximo_nsu: concluida ? null : String(nsu).padStart(15, '0'), cStat: ultimoCStat, xMotivo: ultimoMotivo, ...resumo };
}


// =====================================================================
// MANIFESTAÇÃO DO DESTINATÁRIO — CIÊNCIA DA OPERAÇÃO (evento 210210)
// Registra na SEFAZ, em nome do cliente, que ele tomou ciência da nota.
// Libera o download do XML completo. NÃO pode ser cancelada.
// Só é enviada para as chaves informadas explicitamente (máx. 20 por lote).
// =====================================================================

export const URLS_EVENTO = {
  homologacao: 'https://hom1.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx',
  producao: 'https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx',
};

function dataHoraBahia() {
  // Bahia não tem horário de verão: UTC-03:00
  const d = new Date(Date.now() - 3 * 3600 * 1000);
  return d.toISOString().slice(0, 19) + '-03:00';
}

export const TIPOS_MANIFESTACAO = {
  ciencia: { tpEvento: '210210', desc: 'Ciencia da Operacao' },
  confirmacao: { tpEvento: '210200', desc: 'Confirmacao da Operacao' },
};

export function montarEventoCiencia({ chave, cnpj, tpAmb, dhEvento, tipo = 'ciencia' }) {
  const t = TIPOS_MANIFESTACAO[tipo] || TIPOS_MANIFESTACAO.ciencia;
  const id = `ID${t.tpEvento}${chave}01`;
  const xml =
    `<evento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">` +
    `<infEvento Id="${id}">` +
    `<cOrgao>91</cOrgao>` +
    `<tpAmb>${tpAmb}</tpAmb>` +
    `<CNPJ>${cnpj}</CNPJ>` +
    `<chNFe>${chave}</chNFe>` +
    `<dhEvento>${dhEvento}</dhEvento>` +
    `<tpEvento>${t.tpEvento}</tpEvento>` +
    `<nSeqEvento>1</nSeqEvento>` +
    `<verEvento>1.00</verEvento>` +
    `<detEvento versao="1.00"><descEvento>${t.desc}</descEvento></detEvento>` +
    `</infEvento>` +
    `</evento>`;
  return { id, xml };
}

// Só o certificado do titular (o 1º do PEM), em base64 sem quebras: o layout da NF-e/eventos
// aceita UM X509Certificate; certificados exportados com a cadeia da AC geravam rejeição 225.
export function certificadoTitular(cert) {
  const bloco = (String(cert).match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/) || [String(cert)])[0];
  const b64 = bloco.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '');
  return { pem: `-----BEGIN CERTIFICATE-----\n${b64.match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`, b64 };
}

export function assinarEvento(eventoXml, id, { cert, key }) {
  const titular = certificadoTitular(cert);
  const sig = new SignedXml({
    privateKey: key,
    publicCert: titular.pem,
    getKeyInfoContent: () => `<X509Data><X509Certificate>${titular.b64}</X509Certificate></X509Data>`,
    canonicalizationAlgorithm: 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
    signatureAlgorithm: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1',
  });
  sig.addReference({
    xpath: `//*[@Id='${id}']`,
    uri: `#${id}`,
    digestAlgorithm: 'http://www.w3.org/2000/09/xmldsig#sha1',
    transforms: [
      'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
      'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
    ],
  });
  sig.computeSignature(eventoXml, {
    location: { reference: `//*[@Id='${id}']`, action: 'after' },
  });
  return sig.getSignedXml();
}

export async function manifestarCiencia(admin, args) {
  return manifestar(admin, { ...args, tipo: 'ciencia' });
}

export async function manifestar(admin, { cnpj, chaves, ambiente = 'producao', tipo = 'ciencia' }) {
  if (!TIPOS_MANIFESTACAO[tipo]) throw new Error('Tipo de manifestação inválido: ' + tipo);
  const tpEvento = TIPOS_MANIFESTACAO[tipo].tpEvento;
  const cnpjLimpo = String(cnpj).replace(/\D/g, '');
  const lista = [...new Set((chaves || []).map((c) => String(c).replace(/\D/g, '')))].filter((c) => c.length === 44);
  if (!lista.length) throw new Error('Informe ao menos uma chave de acesso válida (44 dígitos).');
  if (lista.length > 20) throw new Error('Máximo de 20 chaves por envio.');

  const { data: certRow } = await admin
    .from('certificados_clientes').select('cliente_id').eq('cnpj', cnpjLimpo).maybeSingle();
  if (!certRow) throw new Error('Certificado não cadastrado para o CNPJ ' + cnpjLimpo);

  const { cert, key } = await carregarCertificado(cnpjLimpo);
  if (!cert || !key) throw new Error('Certificado não encontrado (Vercel/cofre) para ' + cnpjLimpo);

  const amb = ambiente === 'homologacao' ? 'homologacao' : 'producao';
  const tpAmb = amb === 'producao' ? '1' : '2';
  const dhEvento = dataHoraBahia();

  const eventosAssinados = lista.map((chave) => {
    const { id, xml } = montarEventoCiencia({ chave, cnpj: cnpjLimpo, tpAmb, dhEvento, tipo });
    return assinarEvento(xml, id, { cert, key });
  });

  const envEvento =
    `<envEvento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">` +
    `<idLote>${Date.now().toString().slice(-15)}</idLote>` +
    eventosAssinados.join('') +
    `</envEvento>`;

  const envelope =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">' +
    '<soap12:Body>' +
    '<nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4">' +
    envEvento +
    '</nfeDadosMsg>' +
    '</soap12:Body>' +
    '</soap12:Envelope>';

  const { resp } = await postSoapSeguro(URLS_EVENTO[amb], envelope, { cert, key });

  // Resultado por nota
  const resultados = [];
  const re = /<(?:\w+:)?retEvento[^>]*>([\s\S]*?)<\/(?:\w+:)?retEvento>/g;
  let m;
  while ((m = re.exec(resp.texto))) {
    const bloco = m[1];
    resultados.push({
      chave: tagXml(bloco, 'chNFe'),
      cStat: tagXml(bloco, 'cStat'),
      xMotivo: tagXml(bloco, 'xMotivo'),
      protocolo: tagXml(bloco, 'nProt'),
    });
  }

  // Registra as ciências aceitas (135/136) e as já existentes (573 = duplicidade)
  const aceitos = resultados.filter((r) => ['135', '136', '573'].includes(r.cStat) && r.chave);
  if (aceitos.length && amb === 'producao') {
    await admin.from('eventos_fiscais').upsert(
      aceitos.map((r) => ({
        cliente_id: certRow.cliente_id,
        chave_acesso: r.chave,
        tipo_evento: tpEvento,
        descricao: TIPOS_MANIFESTACAO[tipo].desc + ' (enviada pelo sistema CARSANT)',
        sequencia: '1',
        data_evento: dhEvento,
        nsu: null,
        xml: r.protocolo ? `protocolo ${r.protocolo}` : null,
      })),
      { onConflict: 'cliente_id,chave_acesso,tipo_evento,sequencia' },
    );
  }

  return {
    ok: resp.status === 200,
    tipo,
    ambiente: amb,
    http: resp.status,
    cStatLote: tagXml(resp.texto, 'cStat'),
    xMotivoLote: tagXml(resp.texto, 'xMotivo'),
    resultados,
    trecho_erro: resp.status === 200 ? undefined : resp.texto.slice(0, 600),
  };
}


// =====================================================================
// ROTINA AUTOMÁTICA (agendada 3x ao dia na Vercel)
// Para cada certificado ativo: captura e envia a Ciência da Operação para
// notas novas ainda dentro do prazo de 10 dias (a SEFAZ recusa depois).
// =====================================================================

export async function cienciaAutomatica(admin, { cnpj, diasLimite = 9 }) {
  const cnpjLimpo = String(cnpj).replace(/\D/g, '');
  const { data: certRow } = await admin
    .from('certificados_clientes').select('cliente_id').eq('cnpj', cnpjLimpo).maybeSingle();
  if (!certRow) return { enviadas: 0, motivo: 'sem certificado' };

  const desde = new Date(Date.now() - diasLimite * 24 * 3600 * 1000).toISOString();
  const { data: candidatos, error } = await admin
    .from('documentos_fiscais')
    .select('chave_acesso, situacao_nfe')
    .eq('cliente_id', certRow.cliente_id)
    .eq('situacao_xml', 'resumo')
    .gte('data_emissao', desde)
    .limit(200);
  if (error) throw new Error('Erro lendo notas: ' + error.message);
  const validos = (candidatos || []).filter((d) => d.situacao_nfe !== '3' && d.situacao_nfe !== '2');
  if (!validos.length) return { enviadas: 0 };

  const { data: jaManif } = await admin
    .from('eventos_fiscais')
    .select('chave_acesso')
    .eq('cliente_id', certRow.cliente_id)
    .in('tipo_evento', ['210210', '210200'])
    .in('chave_acesso', validos.map((d) => d.chave_acesso));
  const feitos = new Set((jaManif || []).map((e) => e.chave_acesso));
  const chaves = validos.map((d) => d.chave_acesso).filter((c) => !feitos.has(c)).slice(0, 20);
  if (!chaves.length) return { enviadas: 0 };

  const r = await manifestar(admin, { cnpj: cnpjLimpo, chaves, ambiente: 'producao', tipo: 'ciencia' });
  const resumo = {};
  for (const x of r.resultados) resumo[x.cStat] = (resumo[x.cStat] || 0) + 1;
  return { enviadas: chaves.length, resultado: resumo };
}

export async function rotinaFiscal(admin) {
  // Vários clientes numa execução de até 60s: quem foi capturado há mais tempo vai primeiro;
  // o que não couber fica para a próxima execução (3x ao dia).
  const inicioRotina = Date.now();
  const ORCAMENTO_MS = 48000;
  let fila = null;
  try { fila = await atribuirPendentes(admin); } catch (e) { fila = { erro: e.message }; }
  const { data: certs, error } = await admin
    .from('certificados_clientes').select('cnpj, ultima_captura_em, escritorio').eq('status', 'ativo')
    .order('ultima_captura_em', { ascending: true, nullsFirst: true });
  if (error) throw new Error('Erro lendo certificados: ' + error.message);
  const saida = [];
  for (const c of certs || []) {
    const restante = ORCAMENTO_MS - (Date.now() - inicioRotina);
    if (restante < 10000) { saida.push({ cnpj: c.cnpj, adiado: 'sem tempo nesta execução' }); continue; }
    const item = { cnpj: c.cnpj };
    try {
      const cap = await capturarCliente(admin, { cnpj: c.cnpj, ambiente: 'producao', limiteMs: Math.min(LIMITE_TEMPO_MS, restante - 8000) });
      item.captura = cap.aguardando ? cap.mensagem : { cStat: cap.cStat, documentos: cap.documentos, eventos: cap.eventos };
    } catch (e) {
      item.erroCaptura = e.message;
    }
    if (!c.escritorio && ORCAMENTO_MS - (Date.now() - inicioRotina) > 6000) {
      try {
        item.ciencia = await cienciaAutomatica(admin, { cnpj: c.cnpj });
      } catch (e) {
        item.erroCiencia = e.message;
      }
    }
    await admin.from('certificados_clientes').update({ ultima_captura_em: new Date().toISOString() }).eq('cnpj', c.cnpj);
    saida.push(item);
  }
  let caixaXml = null;
  if (ORCAMENTO_MS + 5000 - (Date.now() - inicioRotina) > 12000) {
    try {
      const { lerCaixaXml } = await import('./_email-xml.js');
      caixaXml = await lerCaixaXml(admin, { limiteMs: Math.min(25000, ORCAMENTO_MS + 5000 - (Date.now() - inicioRotina) - 5000) });
    } catch (e) {
      caixaXml = { erro: e.message };
    }
  }
  let tarefasPortal = null;
  try {
    tarefasPortal = await gerarTarefasPortal(admin);
  } catch (e) {
    tarefasPortal = { erro: e.message };
  }
  return { ok: true, executado_em: new Date().toISOString(), clientes: saida, tarefasPortal, fila, caixaXml };
}

// Dias 01 e 02 (horário da Bahia): cria, para cada cliente com certificado ativo, a tarefa
// de baixar no portal NFENC os relatórios do mês anterior (emitente e destinatário).
// O portal exige o código de verificação digitado por uma pessoa; o sistema prepara a tarefa
// e, depois da importação dos CSV, faz a conferência sozinho.
const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
export async function gerarTarefasPortal(admin, { forcar = false } = {}) {
  const agoraBA = new Date(Date.now() - 3 * 3600 * 1000);
  const dia = agoraBA.getUTCDate();
  if (!forcar && dia > 2) return { gerado: false, motivo: 'fora dos dias 01 e 02' };
  let ano = agoraBA.getUTCFullYear();
  let mes = agoraBA.getUTCMonth() - 1; // mês anterior (0-11)
  if (mes < 0) { mes = 11; ano -= 1; }
  const mesRef = `${mes}_${ano}`;
  const mm = String(mes + 1).padStart(2, '0');
  const ultimoDia = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate();
  const prazo = `${agoraBA.getUTCFullYear()}-${String(agoraBA.getUTCMonth() + 1).padStart(2, '0')}-02`;

  const { data: certs, error } = await admin.from('certificados_clientes').select('cliente_id, cnpj').eq('status', 'ativo').eq('escritorio', false);
  if (error) throw new Error('Erro lendo certificados: ' + error.message);
  const ids = [...new Set((certs || []).map((c) => c.cliente_id))];
  if (!ids.length) return { gerado: false, motivo: 'sem clientes' };
  const { data: clientes } = await admin.from('clientes').select('id, nome').in('id', ids);
  const { data: existentes } = await admin.from('tarefas').select('cliente_nome')
    .eq('obr_id', 'portal_nfenc').eq('mes_ref', mesRef);
  const ja = new Set((existentes || []).map((t) => t.cliente_nome));
  const novas = [];
  for (const c of clientes || []) {
    if (ja.has(c.nome)) continue;
    const cnpj = (certs.find((x) => x.cliente_id === c.id) || {}).cnpj || '';
    novas.push({
      descricao: `Portal SEFAZ-BA (NFENC) — baixar relatórios de notas DESTINADAS e EMITIDAS — ${c.nome} — ${MESES[mes]}/${ano}`,
      cliente_nome: c.nome,
      tipo: 'outro',
      prazo,
      prioridade: 'alta',
      status: 'pendente',
      gerada: true,
      obr_id: 'portal_nfenc',
      mes_ref: mesRef,
      obs: `CNPJ ${cnpj}. Período de autorização: 01/${mm}/${ano} 00:00 até ${ultimoDia}/${mm}/${ano} 23:59. ` +
        'Gerar Planilha nas duas consultas (primeiro destinatário, depois emitente) e importar os arquivos ' +
        'rpt_cons_dest.csv e rpt_cons_emit.csv em Documentos Fiscais > Conferência com o portal.',
    });
  }
  if (novas.length) {
    const { error: e2 } = await admin.from('tarefas').insert(novas);
    if (e2) throw new Error('Erro criando tarefas: ' + e2.message);
  }
  return { gerado: true, mesRef, criadas: novas.length };
}
