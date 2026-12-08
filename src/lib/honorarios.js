// Situação do honorário de um cliente num mês — mesma regra da tela de
// Honorários, para o Dashboard não divergir dela.
// mes: 0-11 (como Date). pagamentos: linhas de pagamentos_honorarios do mês.
// cobrancasPagasIds: Set de cliente_id com cobrança de honorário paga no mês.
// Cliente inativo: honorário conta até o mês da saída (inclusive); depois
// disso o mês não se aplica a ele. Cliente sem a coluna (antes do SQL
// clientes-inativos.sql) ou ativo continua valendo como sempre.
export function clienteAtivo(c) {
  return c.ativo !== false;
}

export function depoisDaSaida(c, ano, mes) {
  if (clienteAtivo(c) || !c.inativado_em) return false;
  const saida = new Date(`${c.inativado_em}T00:00:00`);
  return ano * 12 + mes > saida.getFullYear() * 12 + saida.getMonth();
}

export function situacaoHonorario(c, { pagamentos, cobrancasPagasIds, ano, mes, hoje }) {
  // Inativo fica fora de Honorários e do Dashboard (a dívida segue em
  // Inadimplência Total, até o mês da saída).
  if (!clienteAtivo(c)) return 'fora_periodo';
  if (c.honorario_inicio) {
    const inicio = new Date(`${c.honorario_inicio}T00:00:00`);
    if (ano * 12 + mes < inicio.getFullYear() * 12 + inicio.getMonth()) return 'fora_periodo';
  }
  const registro = pagamentos.find((p) => p.cliente_id === c.id);
  if (registro?.oculto) return 'oculto';
  if (registro?.isento) return 'isento';
  if (registro?.pago) return 'pago';
  if (cobrancasPagasIds.has(c.id)) return 'pago';
  const venc = new Date(ano, mes, c.dia_vencimento || 10);
  return hoje > venc ? 'atraso' : 'pendente';
}
