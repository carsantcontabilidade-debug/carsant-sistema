-- =====================================================================
-- Emissão automática a partir da planilha enviada por e-mail (11/12/2026)
-- Rodar no SQL Editor do Supabase (uma vez). Pode rodar de novo sem problema.
-- =====================================================================

-- 1) Configuração por cliente
alter table public.emissao_config add column if not exists email_remetentes text[];          -- e-mails autorizados a enviar a planilha
alter table public.emissao_config add column if not exists email_auto_emitir boolean not null default false;
alter table public.emissao_config add column if not exists email_limite_valor numeric;        -- acima disso a planilha fica retida
alter table public.emissao_config add column if not exists email_auto_pausado boolean not null default false;
alter table public.emissao_config add column if not exists email_pausa_motivo text;
alter table public.emissao_config add column if not exists email_trava_ate timestamptz;      -- uma emissão por vez

-- 2) Registro de cada planilha recebida
create table if not exists public.emissao_planilhas_email (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid references public.clientes(id) on delete set null,
  recebido_em timestamptz not null default now(),
  remetente text,
  assunto text,
  arquivo text,
  vendas integer,
  novas integer,
  valor numeric,
  status text,   -- importada | retida | ignorada | erro
  motivo text
);
create index if not exists emissao_planilhas_email_cliente on public.emissao_planilhas_email (cliente_id, recebido_em desc);
alter table public.emissao_planilhas_email enable row level security;
drop policy if exists "gestor_le_planilhas_email" on public.emissao_planilhas_email;
create policy "gestor_le_planilhas_email" on public.emissao_planilhas_email for select using (is_gestor());

-- 3) Token da rotina (só o servidor lê: RLS ligado e nenhuma política)
create table if not exists public.rotina_tokens (nome text primary key, token text not null, criado_em timestamptz not null default now());
alter table public.rotina_tokens enable row level security;
insert into public.rotina_tokens (nome, token)
values ('emissao', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (nome) do nothing;

-- 4) Agendador: chama o sistema a cada minuto (só faz algo se houver planilha/vendas pendentes)
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule(jobid) from cron.job where jobname = 'carsant-emissao-automatica';
select cron.schedule(
  'carsant-emissao-automatica',
  '* * * * *',
  $$
  select net.http_get(
    url := 'https://carsant-sistema.vercel.app/api/nfse-consultar?rotina=emissao',
    headers := jsonb_build_object('Authorization', 'Bearer ' || (select token from public.rotina_tokens where nome = 'emissao')),
    timeout_milliseconds := 60000
  );
  $$
);
