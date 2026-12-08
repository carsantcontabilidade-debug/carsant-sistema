-- Cliente inativo perde o acesso ao Portal (08/12/2026)
-- Rodar DEPOIS de clientes-inativos.sql.
-- 1) A função usada por todas as regras (RLS) do Portal passa a ignorar
--    cliente inativo: ele não enxerga mais cobranças, notas, documentos,
--    comunicações nem certidões, mesmo que ainda tenha uma sessão aberta.
create or replace function cliente_id_do_usuario()
returns uuid as $$
  select id from clientes where auth_user_id = auth.uid() and ativo is not false;
$$ language sql security definer stable;

-- 2) O cliente inativo também deixa de ver a própria ficha.
drop policy if exists "clientes_select_proprio" on clientes;
create policy "clientes_select_proprio"
  on clientes for select
  using (auth_user_id = auth.uid() and ativo is not false);
