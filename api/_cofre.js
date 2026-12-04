// Cofre fiscal: criptografia (AES-256-GCM) dos certificados A1 e das senhas de portais.
// A chave mestra fica SOMENTE na variável de ambiente CERT_MASTER_KEY da Vercel
// (64 caracteres hexadecimais). No banco ficam apenas os textos cifrados.
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';

function chaveMestra() {
  const hex = String(process.env.CERT_MASTER_KEY || '').trim();
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    const e = new Error('Chave mestra do cofre (CERT_MASTER_KEY) não configurada na Vercel.');
    e.etapa = 'cofre';
    throw e;
  }
  return Buffer.from(hex, 'hex');
}

export function cifrar(texto) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', chaveMestra(), iv);
  const enc = Buffer.concat([c.update(String(texto), 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}

export function decifrar(valor) {
  const v = String(valor || '');
  if (!v.startsWith('v1:')) throw new Error('Formato de cofre desconhecido.');
  const b = Buffer.from(v.slice(3), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', chaveMestra(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

let adminCache = null;
function admin() {
  if (!adminCache) adminCache = createClient(process.env.VITE_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  return adminCache;
}

// Certificado guardado no cofre (banco), para o CNPJ exato
export async function certificadoDoCofre(cnpj) {
  const { data } = await admin().from('certificados_clientes')
    .select('cert_cifrado, key_cifrado').eq('cnpj', cnpj).maybeSingle();
  if (!data?.cert_cifrado || !data?.key_cifrado) return { cert: undefined, key: undefined };
  return { cert: decifrar(data.cert_cifrado), key: decifrar(data.key_cifrado) };
}

const soDigitos = (s) => String(s || '').replace(/\D/g, '');

async function mapaClientes(adm) {
  const { data, error } = await adm.from('clientes').select('id, nome, cnpj');
  if (error) throw new Error('Erro lendo clientes: ' + error.message);
  const porCnpj = new Map();
  for (const c of data || []) {
    const d = soDigitos(c.cnpj);
    if (d) porCnpj.set(d, c);
  }
  return porCnpj;
}

// itens: [{ cnpj, certPem, keyPem, titular, emissor, validade_fim }]
export async function salvarCertificados(adm, itens) {
  if (!Array.isArray(itens) || !itens.length) throw new Error('Nenhum certificado enviado.');
  if (itens.length > 50) throw new Error('Envie no máximo 50 certificados por vez.');
  const clientes = await mapaClientes(adm);
  const resultado = [];
  for (const it of itens) {
    const cnpj = soDigitos(it.cnpj);
    const r = { cnpj, titular: it.titular };
    try {
      if (cnpj.length !== 14) throw new Error('certificado sem CNPJ (e-CPF ou formato não reconhecido)');
      if (!String(it.certPem).includes('BEGIN CERTIFICATE') || !/BEGIN (RSA )?PRIVATE KEY/.test(String(it.keyPem))) {
        throw new Error('conteúdo do certificado inválido');
      }
      const escritorio = it.escritorio === true;
      const cliente = clientes.get(cnpj);
      if (!cliente && !escritorio) throw new Error('nenhum cliente cadastrado com este CNPJ');
      const { data: atual } = await adm.from('certificados_clientes')
        .select('id, validade_fim, cert_cifrado').eq('cnpj', cnpj).maybeSingle();
      // não troca um certificado mais novo por um mais antigo
      if (atual?.validade_fim && it.validade_fim && new Date(atual.validade_fim) > new Date(it.validade_fim) && atual.cert_cifrado) {
        throw new Error('já existe um certificado com validade maior');
      }
      const dados = {
        cliente_id: escritorio ? null : cliente.id,
        escritorio,
        cnpj,
        nome_certificado: it.titular || cliente?.nome || 'Escritório',
        titular: it.titular || null,
        emissor: it.emissor || null,
        validade_fim: it.validade_fim ? String(it.validade_fim).slice(0, 10) : null,
        cert_cifrado: cifrar(it.certPem),
        key_cifrado: cifrar(it.keyPem),
        origem: 'cofre',
        status: 'ativo',
        atualizado_em: new Date().toISOString(),
      };
      if (atual) {
        const { error } = await adm.from('certificados_clientes').update(dados).eq('id', atual.id);
        if (error) throw new Error(error.message);
        r.acao = 'atualizado';
      } else {
        const { error } = await adm.from('certificados_clientes').insert({ ...dados, ult_nsu: '000000000000000' });
        if (error) throw new Error(error.message);
        r.acao = 'cadastrado';
      }
      r.cliente = escritorio ? 'ESCRITÓRIO (captura das saídas via autXML)' : cliente.nome;
      r.ok = true;
    } catch (e) {
      r.ok = false;
      r.erro = e.message;
    }
    resultado.push(r);
  }
  return { ok: true, resultado };
}

// itens: [{ cnpj, usuario, senha }]  — senhas do portal (SEFAZ-BA NFENC)
export async function salvarSenhasPortal(adm, itens, portal = 'sefaz-ba-nfenc') {
  if (!Array.isArray(itens) || !itens.length) throw new Error('Nenhuma linha enviada.');
  if (itens.length > 500) throw new Error('Máximo de 500 linhas por vez.');
  const clientes = await mapaClientes(adm);
  const resultado = { gravadas: 0, sem_cliente: [], invalidas: 0 };
  const linhas = [];
  for (const it of itens) {
    const cnpj = soDigitos(it.cnpj);
    if (cnpj.length !== 14 || !String(it.usuario || '').trim() || !String(it.senha || '')) { resultado.invalidas++; continue; }
    const cliente = clientes.get(cnpj);
    if (!cliente) { resultado.sem_cliente.push(cnpj); continue; }
    linhas.push({
      cliente_id: cliente.id, cnpj, portal,
      usuario: String(it.usuario).trim(),
      senha_cifrada: cifrar(String(it.senha)),
      atualizado_em: new Date().toISOString(),
    });
  }
  for (let i = 0; i < linhas.length; i += 200) {
    const { error } = await adm.from('credenciais_portal').upsert(linhas.slice(i, i + 200), { onConflict: 'cliente_id,portal' });
    if (error) throw new Error(error.message);
  }
  resultado.gravadas = linhas.length;
  return { ok: true, ...resultado };
}

export async function verSenhaPortal(adm, { clienteId, usuarioId, portal = 'sefaz-ba-nfenc' }) {
  const { data, error } = await adm.from('credenciais_portal')
    .select('usuario, senha_cifrada').eq('cliente_id', clienteId).eq('portal', portal).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error('Senha do portal não cadastrada para este cliente.');
  await adm.from('cofre_acessos').insert({ usuario_id: usuarioId, cliente_id: clienteId, acao: `ver-senha:${portal}` });
  return { ok: true, usuario: data.usuario, senha: decifrar(data.senha_cifrada) };
}
