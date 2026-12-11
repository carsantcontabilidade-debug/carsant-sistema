// Captura de XML por e-mail (Fase 1.5): lê a caixa exclusiva da CARSANT (IMAP do Gmail),
// importa anexos .xml/.zip de NF-e/NFC-e AUTORIZADAS e distribui para o cliente emitente
// (saída) e destinatário (entrada). Notas de CNPJs não cadastrados vão para a fila de espera.
// Credenciais só em variáveis de ambiente: XML_EMAIL_USER e XML_EMAIL_APP_PASSWORD (senha de app).
import { ImapFlow } from 'imapflow';
import JSZip from 'jszip';
import { interpretarDocumento, gravarLoteEscritorio } from './_sefaz-dfe.js';
import { lerCsv, converterVendas, importarVendas } from './_vendas-planilha.js';

const MAX_ANEXO = 5 * 1024 * 1024; // 5 MB por anexo
const MAX_XMLS_ZIP = 500;
const ROTULO = 'xml-importado'; // etiqueta do Gmail para e-mails já processados

function anexosDe(estrutura, saida = []) {
  if (!estrutura) return saida;
  if (estrutura.childNodes?.length) {
    for (const n of estrutura.childNodes) anexosDe(n, saida);
    return saida;
  }
  const nome = String(estrutura.dispositionParameters?.filename || estrutura.parameters?.name || '').toLowerCase();
  const tipo = String(estrutura.type || '').toLowerCase();
  if (/\.(xml|zip|csv)$/.test(nome) || /xml|zip/.test(tipo)) saida.push({ part: estrutura.part || '1', nome, tipo, tamanho: estrutura.size || 0 });
  return saida;
}

async function lerParte(client, uid, part) {
  const { content } = await client.download(String(uid), part, { uid: true, maxBytes: MAX_ANEXO });
  const pedacos = [];
  let total = 0;
  for await (const p of content) {
    total += p.length;
    if (total > MAX_ANEXO) throw new Error('anexo maior que 5 MB');
    pedacos.push(p);
  }
  return Buffer.concat(pedacos);
}

// Aceita só nota com protocolo de autorização (cStat 100 ou 150) e chave de 44 dígitos.
export function xmlParaRegistro(xml) {
  const texto = String(xml).replace(/^﻿/, '');
  if (/<(?:\w+:)?procEventoNFe/.test(texto)) {
    const it = interpretarDocumento({ nsu: null, schema: 'procEventoNFe_v1.00.xsd', xml: texto });
    return it.registro?.chave_acesso?.length === 44 ? it : { tipo: 'ignorado', motivo: 'evento sem chave' };
  }
  if (!/<(?:\w+:)?nfeProc/.test(texto)) return { tipo: 'ignorado', motivo: 'não é nfeProc (nota sem protocolo)' };
  const cStat = (texto.match(/<protNFe[\s\S]*?<cStat>(\d+)<\/cStat>/) || [])[1];
  if (!['100', '150'].includes(cStat)) return { tipo: 'ignorado', motivo: `nota não autorizada (cStat ${cStat || '-'})` };
  const it = interpretarDocumento({ nsu: null, schema: 'procNFe_v4.00.xsd', xml: texto });
  if (!/^\d{44}$/.test(String(it.registro?.chave_acesso || ''))) return { tipo: 'ignorado', motivo: 'chave inválida' };
  it.registro.origem_xml = 'email';
  return it;
}

// ---------- Planilha de vendas por e-mail (emissão automática) ----------
// Só aceita planilha de remetente cadastrado em emissao_config.email_remetentes e com o
// e-mail autenticado pelo Gmail (DMARC ou DKIM do próprio domínio do remetente).
function remetenteAutenticado(cabecalhos, de) {
  const dominio = String(de).split('@')[1] || '';
  const ar = String(cabecalhos || '').toLowerCase().replace(/\r?\n[ \t]+/g, ' ');
  const linhas = ar.split(/\r?\n/).filter((l) => l.startsWith('authentication-results:') && l.includes('mx.google.com'));
  return linhas.some((l) => /dmarc=pass/.test(l) || new RegExp(`dkim=pass[^;]*header\\.i=@${dominio.replace(/\./g, '\\.')}`).test(l));
}

async function processarPlanilha(admin, { mapa, de, autenticado, assunto, anexo, buf }) {
  const cfg = mapa.get(de);
  const reg = { cliente_id: cfg?.cliente_id || null, remetente: de, assunto: String(assunto || '').slice(0, 200), arquivo: anexo.nome.slice(0, 200) };
  if (!cfg) return { ...reg, status: 'ignorada', motivo: 'Remetente não autorizado para nenhum cliente' };
  if (!autenticado) return { ...reg, status: 'ignorada', motivo: 'E-mail sem autenticação válida do remetente (possível falsificação)' };
  let vendas;
  try { vendas = converterVendas(lerCsv(buf)); } catch (e) { return { ...reg, status: 'erro', motivo: `Planilha inválida: ${e.message}` }; }
  const valor = Math.round(vendas.reduce((a, v) => a + v.valor, 0) * 100) / 100;
  reg.vendas = vendas.length; reg.valor = valor;
  if (!vendas.length) return { ...reg, status: 'erro', motivo: 'Nenhuma venda válida na planilha' };
  if (cfg.email_limite_valor && valor > Number(cfg.email_limite_valor)) {
    return { ...reg, status: 'retida', motivo: `Valor total ${valor.toFixed(2)} acima do limite configurado (${Number(cfg.email_limite_valor).toFixed(2)}). Não importada: confira e importe manualmente.` };
  }
  const r = await importarVendas(admin, cfg.cliente_id, vendas, 'leona');
  return { ...reg, novas: r.novas, status: 'importada', motivo: `${r.novas} venda(s) nova(s), ${r.ja_existiam} já existia(m)${cfg.email_auto_emitir ? ' — emissão automática' : ' — aguardando emissão manual'}` };
}

export async function lerCaixaXml(admin, { limiteMs = 25000, maxMensagens = 40 } = {}) {
  const user = process.env.XML_EMAIL_USER;
  const pass = process.env.XML_EMAIL_APP_PASSWORD;
  if (!user || !pass) return { desativado: true, motivo: 'Caixa de XML ainda não configurada (XML_EMAIL_USER / XML_EMAIL_APP_PASSWORD).' };

  const inicio = Date.now();
  const resumo = { mensagens: 0, xmls: 0, documentos: 0, completos: 0, resumos: 0, eventos: 0, ignorados: 0, mantidos: 0, na_fila: 0, erros: [] };
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user, pass }, logger: false });
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  try {
    // Não depende de "lido/não lido" (alguém pode abrir a caixa): usa a etiqueta do Gmail
    // ROTULO para marcar o que já foi importado; olha os últimos 60 dias.
    let mapaPlanilhas = null;
    let uids = (await client.search({ gmraw: `-label:${ROTULO} newer_than:60d` }, { uid: true })) || [];
    uids = uids.sort((a, b) => a - b);
    for (const uid of uids.slice(0, maxMensagens)) {
      if (Date.now() - inicio > limiteMs) break;
      resumo.mensagens++;
      const docs = [];
      const eventos = [];
      try {
        const msg = await client.fetchOne(String(uid), { bodyStructure: true, envelope: true, headers: ['authentication-results'] }, { uid: true });
        const de = String(msg?.envelope?.from?.[0]?.address || '').trim().toLowerCase();
        for (const a of anexosDe(msg?.bodyStructure)) {
          if (a.tamanho > MAX_ANEXO * 1.4) { resumo.ignorados++; continue; }
          const buf = await lerParte(client, uid, a.part);
          if (a.nome.endsWith('.csv')) {
            if (!mapaPlanilhas) {
              const { data } = await admin.from('emissao_config').select('cliente_id, email_remetentes, email_auto_emitir, email_limite_valor').not('email_remetentes', 'is', null);
              mapaPlanilhas = new Map();
              for (const c of data || []) for (const e of c.email_remetentes || []) mapaPlanilhas.set(String(e).trim().toLowerCase(), c);
            }
            const reg = await processarPlanilha(admin, { mapa: mapaPlanilhas, de, autenticado: remetenteAutenticado(msg?.headers?.toString(), de), assunto: msg?.envelope?.subject, anexo: a, buf });
            await admin.from('emissao_planilhas_email').insert(reg);
            resumo.planilhas = (resumo.planilhas || 0) + 1;
            continue;
          }
          const textos = [];
          if (a.nome.endsWith('.zip') || /zip/.test(a.tipo)) {
            const z = await JSZip.loadAsync(buf);
            const arquivos = Object.values(z.files).filter((f) => !f.dir && /\.xml$/i.test(f.name)).slice(0, MAX_XMLS_ZIP);
            for (const f of arquivos) textos.push(await f.async('string'));
          } else {
            textos.push(buf.toString('utf8'));
          }
          for (const t of textos) {
            resumo.xmls++;
            const it = xmlParaRegistro(t);
            if (it.tipo === 'documento') docs.push(it.registro);
            else if (it.tipo === 'evento') eventos.push(it.registro);
            else resumo.ignorados++;
          }
        }
        if (docs.length || eventos.length) await gravarLoteEscritorio(admin, docs, eventos, resumo);
        await client.messageFlagsAdd(String(uid), [ROTULO], { uid: true, useLabels: true });
        await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
      } catch (e) {
        resumo.erros.push(`mensagem ${uid}: ${e.message}`.slice(0, 200));
      }
    }
    resumo.pendentes_na_caixa = Math.max(0, uids.length - resumo.mensagens);
  } finally {
    lock.release();
    await client.logout().catch(() => {});
  }
  await admin.from('captura_logs').insert({
    cliente_id: null,
    cnpj: null,
    status: resumo.erros.length ? 'erro' : 'sucesso',
    documentos_novos: resumo.documentos + resumo.eventos,
    ambiente: 'producao',
    cstat: 'EMAIL',
    xmotivo: `Caixa de XML: ${resumo.mensagens} e-mail(s), ${resumo.xmls} XML(s), ${resumo.documentos} nota(s) gravada(s), ${resumo.na_fila} na fila${resumo.planilhas ? `, ${resumo.planilhas} planilha(s) de vendas` : ''}`,
    mensagem_erro: resumo.erros.length ? resumo.erros.join(' | ').slice(0, 500) : null,
  });
  return { ok: true, ...resumo };
}
