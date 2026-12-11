-- NF-e avulsa (empresa para empresa) no Emissor de Notas.
-- Os dados completos da nota (destinatário com IE, vários itens, frete, pedido) ficam em "dados".
alter table public.vendas_importadas add column if not exists dados jsonb;
