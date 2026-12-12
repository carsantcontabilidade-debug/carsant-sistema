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

  // Emissão automática (agendador do Supabase, a cada minuto). O token fica numa tabela
  // que só o servidor lê (rotina_tokens); o agendador do Supabase envia o mesmo token.
  if (req.method === 'GET' && req.query?.rotina === 'emissao') {
    try {
      const adminCron = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
      const recebido = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const { data: tk } = await adminCron.from('rotina_tokens').select('token').eq('nome', 'emissao').maybeSingle();
      if (!tk?.token || !recebido || recebido.length !== tk.token.length || recebido !== tk.token) return res.status(401).json({ error: 'Não autorizado.' });
      const em = await import('./_emissor-nfe.js');
      const { lerCaixaXml } = await import('./_email-xml.js');
      return res.status(200).json(await em.rotinaEmissao(adminCron, { lerCaixa: lerCaixaXml }));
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
  // ---------- Emissor de Notas dos clientes (escritório e Portal do Cliente) ----------
  if (String(req.body?.tipo || '').startsWith('emissor-')) {
    try {
      return res.status(200).json(await acaoEmissor(admin, req.body, perfil, userData.user.id));
    } catch (e) {
      return res.status(e.status || 502).json({ ok: false, erro: e.message });
    }
  }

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

  // ---------- Emissor próprio (NF-e / NFC-e em lote) ----------
  if (String(req.body?.tipo || '').startsWith('emissao-')) {
    try {
      const em = await import('./_emissor-nfe.js');
      const b = req.body;
      const clienteId = b.cliente_id;
      if (!clienteId) return res.status(400).json({ ok: false, erro: 'Informe o cliente.' });
      if (b.tipo === 'emissao-config-ler') {
        const [{ data: cfg }, { data: produtos }, { data: ult }, { data: cli }] = await Promise.all([
          admin.from('emissao_config').select('*').eq('cliente_id', clienteId).maybeSingle(),
          admin.from('emissao_produtos').select('*').eq('cliente_id', clienteId).order('nome_origem'),
          admin.from('documentos_fiscais').select('xml').eq('cliente_id', clienteId).eq('papel', 'emitente').eq('situacao_xml', 'completo').order('data_emissao', { ascending: false }).limit(1),
          admin.from('clientes').select('nome, cnpj, regime').eq('id', clienteId).maybeSingle(),
        ]);
        // Sugestão do emitente a partir da última nota emitida pelo cliente
        let sugestao = null;
        const x = ult?.[0]?.xml;
        if (x) {
          const t = (blk, n) => (String(blk || '').match(new RegExp(`<${n}>([^<]*)</${n}>`)) || [])[1] || '';
          const emit = (x.match(/<emit>[\s\S]*?<\/emit>/) || [])[0] || '';
          const det = (x.match(/<det [\s\S]*?<\/det>/) || [])[0] || '';
          sugestao = {
            emitente: { cnpj: t(emit, 'CNPJ'), xNome: t(emit, 'xNome'), xFant: t(emit, 'xFant'), xLgr: t(emit, 'xLgr'), nro: t(emit, 'nro'), xCpl: t(emit, 'xCpl'), xBairro: t(emit, 'xBairro'), cMun: t(emit, 'cMun'), xMun: t(emit, 'xMun'), uf: t(emit, 'UF'), cep: t(emit, 'CEP'), fone: t(emit, 'fone'), ie: t(emit, 'IE') },
            crt: t(emit, 'CRT'), ncm_padrao: t(det, 'NCM'), cfop_padrao: t(det, 'CFOP'), csosn: t(det, 'CSOSN'), prod_descricao: t(det, 'xProd'),
          };
        }
        const contagem = {};
        for (const st of ['pendente', 'emitindo', 'emitida', 'rejeitada', 'ignorada', 'cancelada']) {
          const { count } = await admin.from('vendas_importadas').select('id', { count: 'exact', head: true }).eq('cliente_id', clienteId).eq('status', st);
          contagem[st] = count || 0;
        }
        const cnpj = String(cfg?.emitente?.cnpj || cli?.cnpj || '').replace(/\D/g, '');
        return res.status(200).json({
          ok: true, config: cfg, produtos: produtos || [], sugestao, cliente: cli, contagem,
          segredos: { csc_producao: !!process.env[`NFCE_CSC_${cnpj}`], csc_homologacao: !!process.env[`NFCE_CSC_${cnpj}_HOMOLOG`], variavel: `NFCE_CSC_${cnpj}` },
        });
      }
      if (b.tipo === 'emissao-config-salvar') {
        const permitidos = ['modelo', 'modelo_com_cpf', 'ambiente', 'serie_nfce', 'serie_nfe', 'ind_pres', 'ind_pres_nfe', 'crt', 'nat_op', 'cfop_padrao', 'ncm_padrao', 'csosn', 'unidade', 'cst_pis', 'cst_cofins', 'icms_cst', 'icms_aliq', 'pis_aliq', 'cofins_aliq', 't_pag', 'x_pag', 'csc_id', 'intermediador_cnpj', 'intermediador_id', 'inf_cpl', 'emitente', 'prod_codigo', 'prod_descricao'];
        const linha = { cliente_id: clienteId, atualizado_em: new Date().toISOString() };
        for (const k of permitidos) if (b.config && k in b.config) linha[k] = b.config[k];
        const { error } = await admin.from('emissao_config').upsert(linha, { onConflict: 'cliente_id' });
        if (error) throw new Error(error.message);
        if (Array.isArray(b.produtos)) {
          const prods = b.produtos.filter((p) => p.nome_origem && p.descricao && p.ncm).map((p) => ({
            cliente_id: clienteId, nome_origem: String(p.nome_origem), codigo: String(p.codigo || '1'), descricao: String(p.descricao), ncm: String(p.ncm).replace(/\D/g, ''), cfop: p.cfop ? String(p.cfop) : null, unidade: p.unidade || 'UN',
          }));
          if (prods.length) {
            const { error: e2 } = await admin.from('emissao_produtos').upsert(prods, { onConflict: 'cliente_id,nome_origem' });
            if (e2) throw new Error(e2.message);
          }
        }
        return res.status(200).json({ ok: true });
      }
      if (b.tipo === 'emissao-importar') {
        const linhas = (b.vendas || []).slice(0, 5000).map((v) => ({
          cliente_id: clienteId, origem: String(b.origem || 'leona'), venda_id: String(v.venda_id), data_venda: v.data_venda || null,
          produto: v.produto ? String(v.produto).slice(0, 200) : null, valor: Number(v.valor),
          comprador_nome: v.comprador_nome ? String(v.comprador_nome).slice(0, 120) : null,
          comprador_cpf: v.comprador_cpf ? String(v.comprador_cpf).replace(/\D/g, '') : null,
          comprador_endereco: v.comprador_endereco || null,
        })).filter((v) => v.venda_id && v.valor > 0);
        let novas = 0;
        for (let i = 0; i < linhas.length; i += 500) {
          const { data, error } = await admin.from('vendas_importadas').upsert(linhas.slice(i, i + 500), { onConflict: 'cliente_id,origem,venda_id', ignoreDuplicates: true }).select('id');
          if (error) throw new Error(error.message);
          novas += data?.length || 0;
        }
        return res.status(200).json({ ok: true, recebidas: linhas.length, novas, ja_existiam: linhas.length - novas });
      }
      if (b.tipo === 'emissao-avulsa-emitir') {
        // NF-e avulsa (empresa para empresa): grava a nota e emite na hora. Uma nota rejeitada é
        // corrigida e reenviada com o MESMO número (sem pular numeração).
        const d = b.dados || {};
        const erros = em.validarAvulsa(d);
        if (erros.length) return res.status(400).json({ ok: false, erro: 'Confira: ' + erros.join('; ') });
        const itens = d.itens.map((it) => ({
          codigo: String(it.codigo || '').slice(0, 60), descricao: String(it.descricao).trim().slice(0, 120), ncm: String(it.ncm).replace(/\D/g, ''),
          cfop: String(it.cfop).replace(/\D/g, ''), unidade: String(it.unidade || 'UN').trim().slice(0, 6).toUpperCase(),
          qtd: Number(it.qtd), v_unit: Number(it.v_unit), csosn: it.csosn ? String(it.csosn).replace(/\D/g, '') : null,
        }));
        const dest = d.dest;
        const dados = {
          avulsa: true, ambiente: d.ambiente === 'producao' ? 'producao' : 'homologacao', serie: Math.max(1, Math.min(889, Number(d.serie) || 2)),
          nat_op: String(d.nat_op || 'VENDA DE MERCADORIA').slice(0, 60), ind_pres: String(d.ind_pres || '9'), ind_final: d.ind_final != null ? String(d.ind_final) : null,
          mod_frete: String(d.mod_frete ?? '9'), ind_pag: String(d.ind_pag ?? '1'), t_pag: String(d.t_pag || '15'),
          x_ped: d.x_ped ? String(d.x_ped).trim().slice(0, 15) : null, inf_cpl: d.inf_cpl ? String(d.inf_cpl).slice(0, 4000) : null,
          dest: {
            doc: String(dest.doc).replace(/\D/g, ''), nome: String(dest.nome).trim().slice(0, 60), ie: String(dest.ie || '').replace(/\D/g, ''),
            ind_ie_dest: String(dest.ind_ie_dest || (String(dest.ie || '').replace(/\D/g, '') ? '1' : '9')), email: dest.email ? String(dest.email).trim().slice(0, 60) : null,
            fone: String(dest.fone || '').replace(/\D/g, ''), end: { ...dest.end, UF: String(dest.end.UF).toUpperCase() },
          },
          itens,
        };
        if (dados.dest.end.UF.length !== 2) return res.status(400).json({ ok: false, erro: 'UF do destinatário inválida.' });
        const valor = itens.reduce((acc, it) => Math.round((acc + Math.round(it.qtd * it.v_unit * 100) / 100) * 100) / 100, 0);
        const linha = {
          produto: (itens[0].descricao + (itens.length > 1 ? ` (+${itens.length - 1} itens)` : '')).slice(0, 200), valor,
          comprador_nome: dados.dest.nome, comprador_cpf: dados.dest.doc, comprador_endereco: dados.dest.end, dados,
        };
        let id = b.id || null;
        if (id) {
          const { data: atual } = await admin.from('vendas_importadas').select('id, status, origem, ambiente, serie').eq('id', id).eq('cliente_id', clienteId).maybeSingle();
          if (!atual || atual.origem !== 'avulsa') return res.status(404).json({ ok: false, erro: 'Nota avulsa não encontrada.' });
          if (!['pendente', 'rejeitada'].includes(atual.status)) return res.status(409).json({ ok: false, erro: 'Só dá para corrigir e reenviar nota pendente ou rejeitada.' });
          const { error } = await admin.from('vendas_importadas').update({ ...linha, status: 'pendente' }).eq('id', id);
          if (error) throw new Error(error.message);
        } else {
          const { data: nova, error } = await admin.from('vendas_importadas').insert({
            ...linha, cliente_id: clienteId, origem: 'avulsa', venda_id: `AV-${Date.now()}`, data_venda: new Date().toISOString().slice(0, 10), status: 'pendente',
          }).select('id').single();
          if (error) throw new Error(error.message);
          id = nova.id;
        }
        const r = await em.emitirLote(admin, { clienteId, ids: [id], max: 1 });
        const { data: v } = await admin.from('vendas_importadas').select('id, status, modelo, serie, numero, ambiente, chave_acesso, protocolo, motivo, valor').eq('id', id).maybeSingle();
        return res.status(200).json({ ok: true, nota: v, resultado: r.detalhes?.[0] || null });
      }
      if (b.tipo === 'emissao-status') {
        const { data: cfg } = await admin.from('emissao_config').select('emitente, modelo, ambiente').eq('cliente_id', clienteId).maybeSingle();
        return res.status(200).json({ ok: true, ...(await em.statusServico({ cnpj: cfg?.emitente?.cnpj, modelo: b.modelo || cfg?.modelo || '65', ambiente: b.ambiente || cfg?.ambiente })) });
      }
      if (b.tipo === 'emissao-emitir') {
        if (!(await em.pegarTrava(admin, clienteId))) return res.status(409).json({ ok: false, erro: 'A emissão automática deste cliente está rodando agora. Aguarde um minuto e tente de novo.' });
        try {
          return res.status(200).json({ ok: true, ...(await em.emitirLote(admin, { clienteId, ids: b.ids, max: Math.min(Number(b.max) || 20, 40) })) });
        } finally { await em.soltarTrava(admin, clienteId); }
      }
      if (b.tipo === 'emissao-email-ler') {
        const [{ data: cfg }, { data: lista }] = await Promise.all([
          admin.from('emissao_config').select('email_remetentes, email_auto_emitir, email_limite_valor, email_auto_pausado, email_pausa_motivo').eq('cliente_id', clienteId).maybeSingle(),
          admin.from('emissao_planilhas_email').select('*').eq('cliente_id', clienteId).order('recebido_em', { ascending: false }).limit(30),
        ]);
        return res.status(200).json({ ok: true, config: cfg || {}, planilhas: lista || [], caixa: process.env.XML_EMAIL_USER || null });
      }
      if (b.tipo === 'emissao-email-salvar') {
        const remetentes = [...new Set((b.remetentes || []).map((e) => String(e).trim().toLowerCase()).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)))].slice(0, 5);
        const linha = {
          cliente_id: clienteId, email_remetentes: remetentes.length ? remetentes : null, email_auto_emitir: !!b.auto_emitir && remetentes.length > 0,
          email_limite_valor: Number(b.limite_valor) > 0 ? Number(b.limite_valor) : null, atualizado_em: new Date().toISOString(),
        };
        if (b.retomar) { linha.email_auto_pausado = false; linha.email_pausa_motivo = null; }
        const { error } = await admin.from('emissao_config').upsert(linha, { onConflict: 'cliente_id' });
        if (error) throw new Error(error.message);
        return res.status(200).json({ ok: true });
      }
      if (b.tipo === 'emissao-cancelar') {
        return res.status(200).json({ ok: true, ...(await em.cancelarNota(admin, { clienteId, vendaId: b.venda_id, justificativa: b.justificativa })) });
      }
      if (b.tipo === 'emissao-cnpj-analisar') {
        // Lista de empresas (Empresa, CNPJ, Valor, Observação) → acha a venda, consulta situação e IE.
        const cc = await import('./_consulta-cadastro.js');
        const { data: cfg } = await admin.from('emissao_config').select('emitente').eq('cliente_id', clienteId).maybeSingle();
        const certCnpj = String(cfg?.emitente?.cnpj || '').replace(/\D/g, '');
        const desde = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10);
        const vendas = [];
        for (let de = 0; de < 20000; de += 1000) {
          const { data } = await admin.from('vendas_importadas').select('id, venda_id, comprador_nome, valor, status, numero, modelo, data_venda')
            .eq('cliente_id', clienteId).or('origem.is.null,origem.neq.avulsa').in('status', ['pendente', 'ignorada', 'emitida', 'rejeitada']).gte('data_venda', desde).range(de, de + 999);
          vendas.push(...(data || []));
          if (!data || data.length < 1000) break;
        }
        const usadas = new Set((b.usadas || []).map(String));
        const out = [];
        for (const it of (b.itens || []).slice(0, 4)) {
          const cnpj = String(it.cnpj || '').replace(/\D/g, '');
          const r = { empresa: String(it.empresa || '').slice(0, 150), cnpj, valor: Number(it.valor), obs: String(it.obs || '').slice(0, 300) };
          const m = cc.casarVenda(r.empresa, r.valor, vendas, usadas);
          if (m) { usadas.add(m.venda.id); r.venda = { id: m.venda.id, venda_id: m.venda.venda_id, nome: m.venda.comprador_nome, status: m.venda.status, numero: m.venda.numero, modelo: m.venda.modelo }; }
          if (cnpj.length !== 14) { r.sugestao = 'manual'; r.motivo = 'CNPJ não definido'; out.push(r); continue; }
          const pub = await cc.dadosCnpj(cnpj);
          r.situacao = pub?.situacao || null;
          r.uf = (String(r.obs).match(/\/\s*([A-Z]{2})\b/) || [])[1] || pub?.uf || null;
          r.razao = pub?.razao || r.empresa;
          r.ender = pub?.ender || null;
          if (pub && pub.situacao && pub.situacao !== 'ATIVA') { r.sugestao = 'nfce'; r.motivo = `CNPJ ${pub.situacao.toLowerCase()}`; out.push(r); continue; }
          try {
            let c;
            try { c = await cc.consultarCadastro({ certCnpj, uf: r.uf, cnpj }); }
            catch (e1) { await new Promise((ok) => setTimeout(ok, 1500)); c = await cc.consultarCadastro({ certCnpj, uf: r.uf, cnpj }); }
            if (!c.suportado) { r.sugestao = 'manual'; r.motivo = `${r.uf || 'UF ?'} não oferece consulta de cadastro — conferir IE no SINTEGRA`; }
            else {
              r.cstat = c.cStat; r.xmotivo = c.xMotivo;
              const ativa = c.cadastros.find((x) => x.ativa && x.ie);
              if (ativa) {
                r.ie = ativa.ie; r.sugestao = 'nfe'; r.motivo = `IE ${ativa.ie} ativa (${r.uf})`;
                if (ativa.ender?.xLgr && ativa.ender?.cMun) r.ender = ativa.ender;
                if (!r.ender?.cMun) { r.sugestao = 'manual'; r.motivo += ' — endereço não encontrado (consulte de novo ou informe)'; }
                if (ativa.xNome) r.razao = ativa.xNome;
              } else if (c.cadastros.length) { r.sugestao = 'nfce'; r.motivo = `IE ${c.cadastros[0].ie || ''} não habilitada (${r.uf})`; }
              else if (['259', '264'].includes(String(c.cStat)) || /n[aã]o cadastrad|n[aã]o encontrad|nenhum/i.test(c.xMotivo || '')) { r.sugestao = 'nfce'; r.motivo = `Sem IE em ${r.uf} (${c.cStat} ${c.xMotivo})`; }
              else { r.sugestao = 'manual'; r.motivo = `Resposta da SEFAZ-${r.uf}: ${c.cStat || c.http} ${c.xMotivo || c.bruto || ''}`.slice(0, 200); }
            }
          } catch (e) { r.sugestao = 'manual'; r.motivo = `Falha na consulta (${r.uf}): ${e.message}`.slice(0, 200); }
          if (!r.venda) { r.sugestao = 'manual'; r.motivo = `Venda não encontrada na importação. ${r.motivo || ''}`.trim(); }
          out.push(r);
        }
        return res.status(200).json({ ok: true, itens: out });
      }
      if (b.tipo === 'emissao-cnpj-aplicar') {
        // nfe → a venda volta para a fila com CNPJ, razão, endereço e IE (sai NF-e modelo 55 pelo lote)
        // nfce → a venda volta para a fila sem identificar o comprador (sai NFC-e)
        const feitos = { nfe: 0, nfce: 0, ignorados: 0 };
        for (const d of (b.decisoes || []).slice(0, 200)) {
          const { data: v } = await admin.from('vendas_importadas').select('id, status').eq('id', d.venda_uuid).eq('cliente_id', clienteId).maybeSingle();
          if (!v || !['ignorada', 'pendente', 'rejeitada'].includes(v.status)) { feitos.ignorados++; continue; }
          if (d.acao === 'nfe') {
            const e = d.ender || {};
            const cnpj = String(d.cnpj || '').replace(/\D/g, '');
            if (cnpj.length !== 14 || !e.xLgr || String(e.cMun || '').replace(/\D/g, '').length !== 7 || !String(d.ie || '').replace(/\D/g, '')) { feitos.ignorados++; continue; }
            await admin.from('vendas_importadas').update({
              status: 'pendente', motivo: null,
              comprador_cpf: cnpj, comprador_nome: String(d.razao || '').trim().slice(0, 60),
              comprador_endereco: { ...e, IE: String(d.ie).replace(/\D/g, '') },
            }).eq('id', v.id);
            feitos.nfe++;
          } else if (d.acao === 'nfce') {
            await admin.from('vendas_importadas').update({ status: 'pendente', motivo: null, comprador_cpf: null, comprador_endereco: null }).eq('id', v.id);
            feitos.nfce++;
          } else if (d.acao === 'nao_emitir') {
            await admin.from('vendas_importadas').update({ status: 'ignorada', motivo: String(d.motivo || 'Não emitir (decisão do escritório)').slice(0, 300) }).eq('id', v.id);
            feitos.ignorados++;
          }
        }
        return res.status(200).json({ ok: true, ...feitos });
      }
      if (b.tipo === 'emissao-ignorar') {
        const { error } = await admin.from('vendas_importadas').update({ status: b.desfazer ? 'pendente' : 'ignorada' })
          .eq('cliente_id', clienteId).in('id', (b.ids || []).slice(0, 1000)).in('status', b.desfazer ? ['ignorada'] : ['pendente', 'rejeitada']);
        if (error) throw new Error(error.message);
        return res.status(200).json({ ok: true });
      }
      return res.status(400).json({ ok: false, erro: 'Ação de emissão desconhecida.' });
    } catch (e) {
      return res.status(502).json({ ok: false, erro: e.message, etapa: e.etapa, code: e.code });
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


// Ações do Emissor de Notas. Gestor: qualquer cliente. Usuário do Portal: só a
// própria empresa (clientes.auth_user_id), se o escritório liberou o emissor e
// o tipo de nota para ela.
const ACOES_SO_GESTOR = new Set(['emissor-config-salvar']);
async function acaoEmissor(admin, b, perfil, userId) {
  const negar = (msg, status = 403) => { const e = new Error(msg); e.status = status; throw e; };
  const ehGestor = perfil?.role === 'gestor';
  let clienteId = b.cliente_id;
  let origem = 'escritorio';
  let modelosPermitidos = ['nfse', '55', '65'];
  if (!ehGestor) {
    const { data: cli } = await admin.from('clientes').select('id').eq('auth_user_id', userId).maybeSingle();
    if (!cli) negar('Acesso não permitido.');
    clienteId = cli.id;
    origem = 'portal';
    const { data: c } = await admin.from('emissao_config').select('portal_liberado, portal_modelos').eq('cliente_id', clienteId).maybeSingle();
    if (b.tipo === 'emissor-status') return { ok: true, liberado: !!c?.portal_liberado, modelos: c?.portal_liberado ? (c.portal_modelos || []) : [] };
    if (!c?.portal_liberado) negar('O emissor de notas ainda não foi liberado para a sua empresa. Fale com a CARSANT.');
    modelosPermitidos = c.portal_modelos || [];
    if (ACOES_SO_GESTOR.has(b.tipo)) negar('Somente o escritório pode alterar a configuração fiscal.');
  }
  if (!clienteId) negar('Informe o cliente.', 400);
  const nf = await import('./_emissor-nfse.js');
  const exigeNfse = () => { if (!modelosPermitidos.includes('nfse')) negar('Emissão de NFS-e não liberada para a sua empresa.'); };

  if (b.tipo === 'emissor-info') {
    const [{ data: cfg }, { data: cli }, { data: servicos }, { data: tomadores }, { data: notas }] = await Promise.all([
      admin.from('emissao_config').select('tipo_empresa, portal_liberado, portal_modelos, nfse_ambiente, nfse_serie, nfse_im, nfse_fone, nfse_email, nfse_c_trib_nac, nfse_c_nbs, nfse_p_tot_trib_sn, nfse_tp_ret, nfse_descricao_padrao, nfse_c_mun, emitente, modelo, ambiente').eq('cliente_id', clienteId).maybeSingle(),
      admin.from('clientes').select('nome, cnpj, regime, codigo_municipio_ibge').eq('id', clienteId).maybeSingle(),
      admin.from('emissao_servicos').select('*').eq('cliente_id', clienteId).eq('ativo', true).order('descricao'),
      admin.from('emissao_tomadores').select('*').eq('cliente_id', clienteId).order('nome').limit(1000),
      admin.from('nfse_emitidas').select('id, ambiente, serie, n_dps, chave, numero, competencia, valor, tomador_documento, tomador_nome, descricao, status, motivo, origem, criado_em, emitido_em').eq('cliente_id', clienteId).order('criado_em', { ascending: false }).limit(300),
    ]);
    const { data: cert } = await admin.from('certificados_clientes').select('validade_fim, status').eq('cliente_id', clienteId).maybeSingle();
    return { ok: true, ehGestor, config: cfg, cliente: cli, servicos: servicos || [], tomadores: tomadores || [], notas: notas || [], modelos: modelosPermitidos, certificado: cert || null, tipos: nf.TIPOS_EMPRESA };
  }
  if (b.tipo === 'emissor-config-salvar') {
    const permitidos = ['tipo_empresa', 'portal_liberado', 'portal_modelos', 'nfse_ambiente', 'nfse_serie', 'nfse_im', 'nfse_fone', 'nfse_email', 'nfse_c_trib_nac', 'nfse_c_nbs', 'nfse_p_tot_trib_sn', 'nfse_tp_ret', 'nfse_descricao_padrao', 'nfse_c_mun'];
    const linha = { cliente_id: clienteId, atualizado_em: new Date().toISOString() };
    for (const k of permitidos) if (b.config && k in b.config) linha[k] = b.config[k] === '' ? null : b.config[k];
    // tipo de empresa também ajusta o regime das NF-e/NFC-e (CRT)
    if (linha.tipo_empresa && nf.TIPOS_EMPRESA[linha.tipo_empresa]) linha.crt = nf.TIPOS_EMPRESA[linha.tipo_empresa].crt;
    if (linha.nfse_ambiente && !['producao', 'homologacao'].includes(linha.nfse_ambiente)) negar('Ambiente inválido.', 400);
    const { error } = await admin.from('emissao_config').upsert(linha, { onConflict: 'cliente_id' });
    if (error) throw new Error(error.message);
    return { ok: true };
  }
  if (b.tipo === 'emissor-servico-salvar') {
    const s = b.servico || {};
    if (!String(s.descricao || '').trim() || String(s.c_trib_nac || '').replace(/\D/g, '').length !== 6) negar('Informe a descrição e o código de tributação nacional (6 dígitos).', 400);
    const linha = { cliente_id: clienteId, descricao: String(s.descricao).trim().slice(0, 1000), c_trib_nac: String(s.c_trib_nac).replace(/\D/g, ''), c_nbs: String(s.c_nbs || '').replace(/\D/g, '') || null, valor_padrao: Number(s.valor_padrao) > 0 ? Number(s.valor_padrao) : null };
    const q = s.id ? admin.from('emissao_servicos').update(linha).eq('id', s.id).eq('cliente_id', clienteId) : admin.from('emissao_servicos').insert(linha);
    const { error } = await q;
    if (error) throw new Error(error.message);
    return { ok: true };
  }
  if (b.tipo === 'emissor-servico-excluir') {
    const { error } = await admin.from('emissao_servicos').update({ ativo: false }).eq('id', b.id).eq('cliente_id', clienteId);
    if (error) throw new Error(error.message);
    return { ok: true };
  }
  if (b.tipo === 'emissor-nfse-emitir') {
    exigeNfse();
    return await nf.emitirNfseCliente(admin, { clienteId, dados: b.dados || {}, origem, userId });
  }
  if (b.tipo === 'emissor-nfse-cancelar') {
    exigeNfse();
    return await nf.cancelarNfseCliente(admin, { clienteId, notaId: b.nota_id, codigoMotivo: b.codigo_motivo, motivo: b.motivo });
  }
  if (b.tipo === 'emissor-nfse-danfse') {
    return { ok: true, ...(await nf.danfseCliente(admin, { clienteId, notaId: b.nota_id })) };
  }
  negar('Ação desconhecida.', 400);
}
