// =====================================================================
// Planilha de vendas (CSV da Leona) lida no servidor — mesma regra da tela
// Emissão em Lote (src/pages/EmissaoLote.jsx → converterVendas), para que a
// importação por e-mail dê exatamente o mesmo resultado da importação manual.
// =====================================================================

const so = (v) => String(v ?? '').replace(/\D/g, '');
export const MAX_LINHAS_PLANILHA = 20000;

// CSV (UTF-8 ou Windows-1252, separador ";" ou ",") → linhas (matriz de textos)
export function lerCsv(buf) {
  let texto = Buffer.from(buf).toString('utf8');
  if (texto.includes('�')) texto = Buffer.from(buf).toString('latin1');
  texto = texto.replace(/^﻿/, '');
  const primeira = texto.split(/\r?\n/)[0] || '';
  const sep = (primeira.match(/;/g) || []).length >= (primeira.match(/,/g) || []).length ? ';' : ',';
  return texto.split(/\r?\n/).filter((l) => l.trim()).slice(0, MAX_LINHAS_PLANILHA + 1).map((l) => {
    const out = [];
    let atual = '', aspas = false;
    for (let i = 0; i < l.length; i++) {
      const c = l[i];
      if (c === '"') { if (aspas && l[i + 1] === '"') { atual += '"'; i++; } else aspas = !aspas; }
      else if (c === sep && !aspas) { out.push(atual.trim()); atual = ''; }
      else atual += c;
    }
    out.push(atual.trim());
    return out;
  });
}

// "11/12/2026, 20:38:00" ou "11/12/2026" → "2026-12-11"; ISO fica como está
function dataIso(v) {
  const s = String(v ?? '').trim();
  const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  const iso = s.match(/^\d{4}-\d{2}-\d{2}/);
  return iso ? iso[0] : null;
}

export function converterVendas(linhas) {
  if (linhas.length < 2) throw new Error('Planilha sem vendas.');
  const cab = linhas[0].map((c) => String(c).trim().toLowerCase());
  const col = (...nomes) => cab.findIndex((c) => nomes.some((n) => c === n || c.includes(n)));
  const iId = col('id'), iNome = col('cliente', 'nome'), iValor = col('valor'), iData = col('data_venda', 'data'), iProd = col('produto'),
    iCpf = col('cpf', 'documento'), iCep = col('cep'), iLgr = col('logradouro', 'endereco', 'rua'), iNro = col('numero_endereco', 'número', 'nro'),
    iCpl = col('complemento'), iBairro = col('bairro'), iMun = col('cidade', 'municipio'), iUf = col('uf', 'estado'), iIbge = col('ibge', 'cod_municipio');
  if (iId < 0 || iValor < 0) throw new Error('A planilha precisa ter as colunas "id" e "valor".');
  const out = [];
  for (const l of linhas.slice(1)) {
    const valor = Number(String(l[iValor] ?? '').replace(/\s/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
    if (!l[iId] || !(valor > 0)) continue;
    const end = iLgr >= 0 && l[iLgr] ? {
      xLgr: l[iLgr], nro: iNro >= 0 ? l[iNro] : 'SN', xCpl: iCpl >= 0 ? l[iCpl] : '', xBairro: iBairro >= 0 ? l[iBairro] : '',
      xMun: iMun >= 0 ? l[iMun] : '', UF: iUf >= 0 ? String(l[iUf]).toUpperCase().slice(0, 2) : '', cMun: iIbge >= 0 ? so(l[iIbge]) : '', CEP: iCep >= 0 ? so(l[iCep]) : '',
    } : null;
    out.push({
      venda_id: String(l[iId]).trim(),
      data_venda: iData >= 0 && l[iData] ? dataIso(l[iData]) : null,
      produto: iProd >= 0 ? String(l[iProd]).trim() : null,
      valor: Math.round(valor * 100) / 100,
      comprador_nome: iNome >= 0 ? String(l[iNome]).trim() : null,
      comprador_cpf: iCpf >= 0 ? so(l[iCpf]) : null,
      comprador_endereco: end,
    });
  }
  return out;
}

// Grava as vendas (mesma regra da ação "emissao-importar"): venda repetida é ignorada.
export async function importarVendas(admin, clienteId, vendas, origem = 'leona') {
  const linhas = vendas.slice(0, MAX_LINHAS_PLANILHA).map((v) => ({
    cliente_id: clienteId, origem, venda_id: String(v.venda_id), data_venda: v.data_venda || null,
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
  return { recebidas: linhas.length, novas, ja_existiam: linhas.length - novas };
}
