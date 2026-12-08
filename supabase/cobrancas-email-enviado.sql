-- Registro do envio do e-mail da cobrança (08/12/2026)
-- Mostra na tela "Enviar" x "Reenviar" e o "Enviar todos" pula quem já recebeu.
alter table cobrancas add column if not exists email_enviado_em timestamptz;
alter table cobrancas add column if not exists email_enviado_via text;   -- 'uol' | 'gmail' | 'manual'
alter table cobrancas add column if not exists email_enviado_para text;
