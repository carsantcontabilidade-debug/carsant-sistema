// =====================================================================
// NFS-e (Padrão Nacional) emitida PELOS CLIENTES — Fase 2 do emissor próprio.
// Reaproveita o motor validado da CARSANT (_nfse-nacional.js) trocando o
// prestador e o certificado: dados do cliente em emissao_config, certificado A1
// do Cofre Fiscal. Usado pelo escritório (gestor) e pelo Portal do Cliente.
// =====================================================================
import { emitirNfseNacional, cancelarNfseNacional, baixarDanfseNacional } from './_nfse-nacional.js';
import { carregarCertificado } from './_sefaz-dfe.js';
import { credenciaisCarsant } from './_nfse-nacional.js';

const so = (v) => String(v ?? '').replace(/\D/g, '');

// Tipo de empresa → regime na DPS (opSimpNac 1 = não optante, 2 = MEI, 3 = ME/EPP)
export const TIPOS_EMPRESA = {
  mei: { opSimpNac: '2', regApTribSN: null, regEspTrib: '0', crt: '4', rotulo: 'MEI' },
  simples: { opSimpNac: '3', regApTribSN: '1', regEspTrib: '0', crt: '1', rotulo: 'Simples Nacional (ME/EPP)' },
  normal: { opSimpNac: '1', regApTribSN: null, regEspTrib: '0', crt: '3', rotulo: 'Regime normal (Presumido/Real)' },
};

export async function prestadorDoCliente(admin, clienteId) {
  const [{ data: cfg }, { data: cli }] = await Promise.all([
    admin.from('emissao_config').select('*').eq('cliente_id', clienteId).maybeSingle(),
    admin.from('clientes').select('id, nome, cnpj, codigo_municipio_ibge, email, telefone').eq('id', clienteId).maybeSingle(),
  ]);
  if (!cli) throw new Error('Cliente não encontrado.');
  if (!cfg) throw new Error('Emissor ainda não configurado para este cliente.');
  const cnpj = so(cfg.emitente?.cnpj || cli.cnpj);
  if (cnpj.length !== 14) throw new Error('CNPJ do prestador inválido no cadastro.');
  const tipo = TIPOS_EMPRESA[cfg.tipo_empresa] || TIPOS_EMPRESA.simples;
  const cMun = so(cfg.nfse_c_mun || cfg.emitente?.cMun || cli.codigo_municipio_ibge);
  if (cMun.length !== 7) throw new Error('Código IBGE do município do prestador não configurado.');
  if (!so(cfg.nfse_c_trib_nac)) throw new Error('Código de tributação nacional (cTribNac) padrão não configurado.');
  if (cfg.tipo_empresa === 'simples' && !(Number(cfg.nfse_p_tot_trib_sn) > 0)) {
    throw new Error('Informe o percentual aproximado de tributos do Simples (pTotTribSN) na configuração.');
  }
  const prest = {
    cnpj,
    inscricaoMunicipal: cfg.nfse_im || null,
    codigoMunicipioIbge: cMun,
    codigoTributacaoNacional: so(cfg.nfse_c_trib_nac),
    codigoNbs: so(cfg.nfse_c_nbs) || null,
    pTotTribSN: Number(cfg.nfse_p_tot_trib_sn) > 0 ? Number(cfg.nfse_p_tot_trib_sn).toFixed(2) : null,
    tpRetISSQN: cfg.nfse_tp_ret || '1',
    fone: cfg.nfse_fone || cfg.emitente?.fone || cli.telefone || '',
    email: cfg.nfse_email || cli.email || '',
    opSimpNac: tipo.opSimpNac,
    regApTribSN: tipo.regApTribSN,
    regEspTrib: tipo.regEspTrib,
  };
  // Sem A1 do cliente no Cofre (ex.: MEI só com gov.br): usa o certificado da CARSANT como procuradora.
  // Exige procuração eletrônica do cliente para a CARSANT no serviço NFS-e (Portal da Receita), já confirmada.
  const { cert, key } = await carregarCertificado(cnpj).catch(() => ({}));
  if (cert && key) return { cfg, cli, prest, cred: { certPem: cert, keyPem: key }, viaProcuracao: false };
  return { cfg, cli, prest, cred: credenciaisCarsant(), viaProcuracao: true };
}

// dados: { servico: { descricao, cTribNac?, cNbs?, cMunPrestacao? }, valor, competencia ('AAAA-MM-DD'),
//          tomador: { documento, nome, email, fone, endereco: { cep, codigoMunicipioIbge, logradouro, numero, complemento, bairro } } }
export async function emitirNfseCliente(admin, { clienteId, dados, origem = 'escritorio', userId = null }) {
  const valor = Math.round(Number(dados.valor) * 100) / 100;
  if (!(valor > 0)) throw new Error('Informe o valor do serviço.');
  const descricao = String(dados.servico?.descricao || '').trim();
  if (descricao.length < 5) throw new Error('Descreva o serviço prestado.');
  const { cfg, prest, cred } = await prestadorDoCliente(admin, clienteId);
  const ambiente = cfg.nfse_ambiente === 'homologacao' ? 'homologacao' : 'producao';
  const serie = Number(cfg.nfse_serie) || 2;

  const t = dados.tomador || null;
  const doc = so(t?.documento);
  const tomador = doc ? {
    cnpj: doc.length === 14 ? doc : undefined,
    cpf: doc.length === 11 ? doc : undefined,
    razaoSocial: t.nome,
    email: t.email,
    telefone: t.fone,
    endereco: t.endereco?.logradouro ? t.endereco : null,
  } : null;
  if (doc && ![11, 14].includes(doc.length)) throw new Error('CPF/CNPJ do tomador inválido.');
  if (doc && !String(t.nome || '').trim()) throw new Error('Informe o nome do tomador.');

  const { data: n, error: eN } = await admin.rpc('emissao_proximo_numero', { p_cliente: clienteId, p_modelo: 'nfse', p_serie: serie, p_ambiente: ambiente });
  if (eN) throw new Error('Numeração: ' + eN.message);
  const competencia = /^\d{4}-\d{2}-\d{2}$/.test(String(dados.competencia || '')) ? dados.competencia : new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
  const { data: linha, error: eI } = await admin.from('nfse_emitidas').insert({
    cliente_id: clienteId, ambiente, serie, n_dps: n, competencia, valor,
    tomador_documento: doc || null, tomador_nome: t?.nome || null, descricao,
    c_trib_nac: so(dados.servico?.cTribNac) || prest.codigoTributacaoNacional,
    status: 'emitindo', origem, criado_por: userId,
  }).select('id').single();
  if (eI) throw new Error('Registro da nota: ' + eI.message);

  try {
    const r = await emitirNfseNacional({
      ambiente, rpsSerie: String(serie), rpsNumero: n, competencia, valorServicos: valor, discriminacao: descricao, tomador,
      servico: {
        codigoTributacaoNacional: so(dados.servico?.cTribNac) || undefined,
        codigoNbs: so(dados.servico?.cNbs) || undefined,
        codigoMunicipioPrestacao: so(dados.servico?.cMunPrestacao) || undefined,
      },
    }, { prest, cred });
    await admin.from('nfse_emitidas').update({
      status: 'emitida', chave: r.chaveAcesso, numero: r.numero, xml: r.xml, emitido_em: new Date().toISOString(), motivo: r.alertas ? JSON.stringify(r.alertas).slice(0, 500) : null,
    }).eq('id', linha.id);
    if (doc) {
      await admin.from('emissao_tomadores').upsert({
        cliente_id: clienteId, documento: doc, nome: t.nome, email: t.email || null, fone: so(t.fone) || null,
        endereco: t.endereco?.logradouro ? t.endereco : null, atualizado_em: new Date().toISOString(),
      }, { onConflict: 'cliente_id,documento' });
    }
    return { ok: true, id: linha.id, numero: r.numero, chave: r.chaveAcesso, ambiente };
  } catch (e) {
    await admin.from('nfse_emitidas').update({ status: 'rejeitada', motivo: String(e.message).slice(0, 1000) }).eq('id', linha.id);
    throw e;
  }
}

async function notaDoCliente(admin, clienteId, notaId) {
  const { data: nota } = await admin.from('nfse_emitidas').select('*').eq('id', notaId).eq('cliente_id', clienteId).maybeSingle();
  if (!nota) throw new Error('Nota não encontrada.');
  return nota;
}

export async function cancelarNfseCliente(admin, { clienteId, notaId, codigoMotivo = '1', motivo }) {
  const nota = await notaDoCliente(admin, clienteId, notaId);
  if (nota.status !== 'emitida' || !nota.chave) throw new Error('Só é possível cancelar nota emitida.');
  const texto = String(motivo || '').trim();
  if (texto.length < 15) throw new Error('A justificativa precisa ter pelo menos 15 caracteres.');
  const { prest, cred } = await prestadorDoCliente(admin, clienteId);
  await cancelarNfseNacional({ chaveAcesso: nota.chave, codigoMotivo, motivo: texto, ambiente: nota.ambiente, prest, cred });
  await admin.from('nfse_emitidas').update({ status: 'cancelada', motivo: `Cancelada: ${texto}`.slice(0, 1000) }).eq('id', nota.id);
  return { ok: true };
}

export async function danfseCliente(admin, { clienteId, notaId }) {
  const nota = await notaDoCliente(admin, clienteId, notaId);
  if (!nota.chave) throw new Error('Nota sem chave de acesso.');
  const { cred } = await prestadorDoCliente(admin, clienteId);
  return baixarDanfseNacional({ chaveAcesso: nota.chave, ambiente: nota.ambiente, cred });
}
