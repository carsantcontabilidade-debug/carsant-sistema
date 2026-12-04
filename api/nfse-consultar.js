import { createClient } from '@supabase/supabase-js';
import { consultarNfseServicoPrestado, consultarNfsePorFaixa } from './_webiss-nfse.js';
import { buscarPerfil, ERRO_VERIFICAR_PERMISSAO } from './_perfil.js';
import { salvarCertificados, salvarSenhasPortal, verSenhaPortal } from './_cofre.js';
import { consultarDistDFe, capturarCliente, recuperarLacuna, manifestarCiencia, manifestar, rotinaFiscal, consultarChavesEscritorio, atribuirPendentes } from './_sefaz-dfe.js';

// Consulta NFS-e já emitidas pela CARSANT no WebISS. Só um gestor
// autenticado pode chamar. Mesmo padrão de auth de api/nfse-emitir.js.

const SUPABASE_URL = process.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

export default async function handler(req, res) {
  // Rotina fiscal agendada (Vercel Cron, 3x ao dia). A Vercel envia
  // "Authorization: Bearer <CRON_SECRET>" quando a variável CRON_SECRET existe.
  if (req.method === 'GET' && req.query?.rotina === 'fiscal') {
    const segredo = process.env.CRON_SECRET;
    if (!segredo || req.headers.authorization !== `Bearer ${segredo}`) {
      return res.status(401).json({ error: 'Não autorizado.' });
    }
    try {
      const adminCron = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
      return res.status(200).json(await rotinaFiscal(adminCron));
    } catch (e) {
      return res.status(500).json({ ok: false, erro: e.message });
    }
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Método não permitido' });
  }

  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) {
    return res.status(401).json({ error: 'Não autenticado.' });
  }

  const authClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const { data: userData, error: userError } = await authClient.auth.getUser(token);
  if (userError || !userData?.user) {
    return res.status(401).json({ error: 'Sessão inválida.' });
  }

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  const { perfil, falha } = await buscarPerfil(admin, userData.user.id);
  if (falha) return res.status(503).json({ error: ERRO_VERIFICAR_PERMISSAO });
  if (perfil?.role !== 'gestor') {
    return res.status(403).json({ error: 'Apenas o gestor pode consultar NFS-e.' });
  }

  // Teste da captura fiscal (Fase 1): consulta a Distribuição DF-e da SEFAZ
  // com o certificado A1 do cliente. Fica aqui (e não num arquivo novo) para
  // não ultrapassar o limite de funções da Vercel. Não grava nada no banco.
  if (req.body?.tipo === 'sefaz-dfe-teste') {
    try {
      const r = await consultarDistDFe({
        cnpj: req.body.cnpj || '09225961000250',
        ambiente: req.body.ambiente === 'producao' ? 'producao' : 'homologacao',
      });
      return res.status(200).json(r);
    } catch (e) {
      return res.status(502).json({ ok: false, etapa: e.etapa || 'geral', erro: e.message, code: e.code, diagnostico: e.diagnostico });
    }
  }

  // Manifestação genérica: ciencia (210210) ou confirmacao (210200)
  if (req.body?.tipo === 'sefaz-manifestar') {
    try {
      const r = await manifestar(admin, {
        cnpj: req.body.cnpj,
        chaves: req.body.chaves,
        ambiente: req.body.ambiente === 'homologacao' ? 'homologacao' : 'producao',
        tipo: req.body.evento,
      });
      return res.status(200).json(r);
    } catch (e) {
      return res.status(502).json({ ok: false, etapa: e.etapa || 'manifestacao', erro: e.message, code: e.code });
    }
  }

  // Manifestação: Ciência da Operação (somente para as chaves informadas)
  if (req.body?.tipo === 'sefaz-ciencia') {
    try {
      const r = await manifestarCiencia(admin, {
        cnpj: req.body.cnpj,
        chaves: req.body.chaves,
        ambiente: req.body.ambiente === 'homologacao' ? 'homologacao' : 'producao',
      });
      return res.status(200).json(r);
    } catch (e) {
      return res.status(502).json({ ok: false, etapa: e.etapa || 'ciencia', erro: e.message, code: e.code, diagnostico: e.diagnostico });
    }
  }

  // Recuperação de lacuna de NSU (consulta NSU a NSU)
  if (req.body?.tipo === 'sefaz-dfe-lacuna') {
    try {
      const r = await recuperarLacuna(admin, { cnpj: req.body.cnpj, de: req.body.de, ate: req.body.ate });
      return res.status(200).json(r);
    } catch (e) {
      return res.status(502).json({ ok: false, etapa: e.etapa || 'lacuna', erro: e.message, code: e.code });
    }
  }

  // Cofre fiscal: certificados A1 (PEMs lidos no navegador) e senhas de portais — só gestor
  if (req.body?.tipo === 'cofre-certificados') {
    try {
      return res.status(200).json(await salvarCertificados(admin, req.body.itens));
    } catch (e) {
      return res.status(400).json({ ok: false, erro: e.message });
    }
  }
  if (req.body?.tipo === 'cofre-senhas') {
    try {
      return res.status(200).json(await salvarSenhasPortal(admin, req.body.itens));
    } catch (e) {
      return res.status(400).json({ ok: false, erro: e.message });
    }
  }
  if (req.body?.tipo === 'cofre-ver-senha') {
    try {
      return res.status(200).json(await verSenhaPortal(admin, { clienteId: req.body.cliente_id, usuarioId: userData.user.id }));
    } catch (e) {
      return res.status(400).json({ ok: false, erro: e.message });
    }
  }

  // Captura completa (grava em documentos_fiscais / eventos_fiscais)
  if (req.body?.tipo === 'sefaz-chaves') {
    try {
      return res.status(200).json(await consultarChavesEscritorio(admin, { chaves: req.body.chaves }));
    } catch (e) {
      return res.status(502).json({ ok: false, erro: e.message });
    }
  }

  if (req.body?.tipo === 'email-xml-ler') {
    try {
      const { lerCaixaXml } = await import('./_email-xml.js');
      return res.status(200).json(await lerCaixaXml(admin, { limiteMs: 40000 }));
    } catch (e) {
      return res.status(502).json({ ok: false, erro: e.message });
    }
  }

  if (req.body?.tipo === 'fila-atribuir') {
    try {
      return res.status(200).json(await atribuirPendentes(admin));
    } catch (e) {
      return res.status(502).json({ ok: false, erro: e.message });
    }
  }

  if (req.body?.tipo === 'sefaz-dfe-capturar') {
    try {
      const r = await capturarCliente(admin, {
        cnpj: req.body.cnpj,
        ambiente: req.body.ambiente === 'homologacao' ? 'homologacao' : 'producao',
      });
      return res.status(200).json(r);
    } catch (e) {
      return res.status(502).json({ ok: false, etapa: e.etapa || 'captura', erro: e.message, code: e.code });
    }
  }

  const { tipo, filtros, ambiente } = req.body || {};
  if (!tipo || !filtros) {
    return res.status(400).json({ error: 'Campos "tipo" e "filtros" são obrigatórios.' });
  }
  const ambienteFinal = ambiente === 'producao' ? 'producao' : 'homologacao';

  try {
    const resultadoXml = tipo === 'porFaixa'
      ? await consultarNfsePorFaixa(filtros, ambienteFinal)
      : await consultarNfseServicoPrestado(filtros, ambienteFinal);
    return res.status(200).json({ success: true, ambiente: ambienteFinal, resultadoXml });
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
}
