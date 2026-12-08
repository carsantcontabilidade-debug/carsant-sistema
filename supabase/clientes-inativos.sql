-- Clientes inativos (08/12/2026)
-- Cliente que deixou o escritório não é excluído: fica inativo, com a data
-- de saída e o motivo. O histórico (cobranças, notas, tarefas) é mantido e
-- os honorários contam até o mês da saída; os meses seguintes não.
alter table clientes add column if not exists ativo boolean not null default true;
alter table clientes add column if not exists inativado_em date;
alter table clientes add column if not exists motivo_inativacao text;
