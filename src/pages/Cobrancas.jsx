import { useState, useEffect, useRef } from "react";
import QRCode from "qrcode";
import { supabase } from "../lib/supabase";
import { useAuth } from "../contexts/AuthContext";
import { buscarNomeMunicipio } from "../lib/geoBrasil";
import { usePersistedState } from "../hooks/usePersistedState";
import { gerarComprovantePdfBase64, textoParaBase64Utf8 } from "../lib/nfsePdf";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;

const STATUS_INFO = {
  pendente:  { label: "Pendente",   cor: "bg-gray-100 text-gray-600" },
  gerada:    { label: "Gerada",     cor: "bg-blue-100 text-blue-700" },
  paga:      { label: "Paga",       cor: "bg-green-100 text-green-700" },
  cancelada: { label: "Cancelada",  cor: "bg-red-100 text-red-700" },
  vencida:   { label: "Vencida",    cor: "bg-orange-100 text-orange-700" },
  erro:      { label: "Erro",       cor: "bg-red-100 text-red-600" },
};

// SituacaoCobrancaEnum real da API do Inter (confirmado na referência
// oficial developers.inter.co/references/cobranca-bolepix em 20/08/2026):
// "RECEBIDO" "A_RECEBER" "MARCADO_RECEBIDO" "ATRASADO" "CANCELADO"
// "EXPIRADO" "FALHA_EMISSAO" "EM_PROCESSAMENTO" "PROTESTO" — o código
// aqui checava "PAGO" e "VENCIDO", que não existem nesse enum (bug
// antigo: "Atualizar status" nunca marcava nada como pago de verdade,
// mesmo quando a cobrança já tinha sido paga no banco).
function mapearSituacaoInter(situacao) {
  if (situacao === "RECEBIDO" || situacao === "MARCADO_RECEBIDO") return "paga";
  if (situacao === "CANCELADO") return "cancelada";
  if (situacao === "ATRASADO") return "vencida";
  return "gerada";
}

// Cobranças com status "paga" via atualizarStatus() (confirmação real
// do Inter) sempre recebem forma_pagamento="inter" — qualquer outro
// valor aqui só pode ter vindo de uma baixa manual (darBaixaManual()).
const FORMA_PAGAMENTO_LABEL = {
  inter: "Boleto/Pix (Inter)",
  dinheiro: "Dinheiro",
  pix_direto: "Pix direto",
  transferencia: "Transferência",
  outro: "Outro",
};

// O Inter só avisa "ATRASADO" quando sincronizamos; enquanto isso a cobrança
// ficava "Gerada" mesmo vencida. Status efetivo: "gerada" com vencimento
// anterior a hoje (data de Brasília) conta como "vencida".
function hojeBrasilIso() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}
function statusEfetivo(c) {
  if (c.status === "gerada" && c.vencimento && String(c.vencimento).slice(0, 10) < hojeBrasilIso()) return "vencida";
  return c.status;
}

const STATUS_PENDENTES_DE_BAIXA = ["pendente", "gerada", "vencida", "erro"];

function formatarValor(v) {
  return Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatarData(d) {
  if (!d) return "—";
  return new Date(d + "T12:00:00").toLocaleDateString("pt-BR");
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// A NFS-e do Emissor Nacional não tem "código de verificação" — o que o
// cliente usa pra validar a nota é a chave de acesso (50 dígitos), que o
// sistema guarda no mesmo campo (codigo_verificacao). As notas antigas do
// WebISS continuam com o código curto de sempre.
function rotuloVerificacao(codigo, maiuscula = false) {
  const rotulo = /^\d{50}$/.test(codigo || "") ? "chave de acesso" : "código de verificação";
  return maiuscula ? rotulo.charAt(0).toUpperCase() + rotulo.slice(1) : rotulo;
}

// Quebra o texto em vários <span> separados, sem adicionar nem remover nenhum
// caractere — só muda como o texto fica agrupado no HTML. Isso impede que o
// Gmail reconheça um trecho como "pix.bcb.gov.br" (comum em Pix dinâmico do
// Inter) como URL e sublinhe o código Pix inteiro como link, já que o
// autolink do Gmail não junta texto de elementos separados para casar o
// padrão. Selecionar/copiar o texto continua reproduzindo o código exato.
function htmlSemLinkAutomatico(texto) {
  const partes = String(texto).match(/.{1,3}/g) || [];
  return partes.map((p) => `<span>${escapeHtml(p)}</span>`).join("");
}

async function chamarEdgeFunction(action, payload) {
  const { data: { session } } = await supabase.auth.getSession();
  const resp = await fetch(`/api/inter-cobranca`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session?.access_token}`,
    },
    body: JSON.stringify({ action, payload }),
  });
  const data = await resp.json();
  if (data.error) throw new Error(data.error);
  return data;
}

export default function Cobrancas() {
  const { profile } = useAuth();
  // Listas também ficam em cache (sessionStorage): ao voltar pra esta
  // página, mostra os dados já conhecidos na hora, sem tela de carregamento
  // em branco, enquanto atualiza em segundo plano.
  const [clientes, setClientes] = usePersistedState("carsant_cobrancas_clientesLista", []);
  const [cobrancas, setCobrancas] = usePersistedState("carsant_cobrancas_lista", []);
  const [clienteSelecionado, setClienteSelecionado] = useState(null);
  const [busca, setBusca] = useState("");
  // Também persistido: garante que o filtro restaurado bate com a lista em
  // cache (senão poderia mostrar rapidamente resultados de outro filtro).
  const [filtroStatus, setFiltroStatus] = usePersistedState("carsant_cobrancas_filtroStatus", "todos");
  // Período: todo o período ou um mês (YYYY-MM), por competência (mes_referencia,
  // caindo no vencimento quando a cobrança não tem competência) ou por vencimento.
  const mesAtual = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }).slice(0, 7);
  const [filtroMes, setFiltroMes] = usePersistedState("carsant_cobrancas_filtroMes", mesAtual);
  const [filtroPeriodoTodos, setFiltroPeriodoTodos] = usePersistedState("carsant_cobrancas_periodoTodos", false);
  const [filtroBaseMes, setFiltroBaseMes] = usePersistedState("carsant_cobrancas_baseMes", "competencia");
  const [sincronizando, setSincronizando] = useState(null); // { atual, total } | null
  const [loadingClientes, setLoadingClientes] = useState(clientes.length === 0);
  const [loadingCobrancas, setLoadingCobrancas] = useState(false);
  const primeiraCargaCobrancas = useRef(true);
  // Também persistidos: sem isso, o rascunho do formulário (form/clienteForm,
  // já persistidos abaixo) sobrevivia a sair-e-voltar da página, mas o modal
  // que o mostrava fechava sozinho — na prática o cadastro em andamento
  // "sumia" (o usuário via só a lista, sem sinal nenhum do rascunho salvo),
  // e reabrir "+ Nova cobrança" ainda por cima zerava esse rascunho de novo.
  // Relatado pelo Ronaldo em 2026-09-26 (trocou de tela só pra ver um
  // telefone e o cadastro em andamento tinha "voltado" pra tela anterior).
  const [modalAberto, setModalAberto] = usePersistedState("carsant_cobrancas_modalAberto", false);
  const [modalTipo, setModalTipo] = usePersistedState("carsant_cobrancas_modalTipo", "nova"); // nova | detalhe
  const [cobrancaAtual, setCobrancaAtual] = usePersistedState("carsant_cobrancas_cobrancaAtual", null);
  const [processando, setProcessando] = useState(false);
  const [erro, setErro] = useState("");
  const [sucesso, setSucesso] = useState("");

  // Persistidos (sessionStorage): se o usuário sair da página pra conferir
  // algo em outra tela e voltar, a cobrança que estava sendo criada continua ali.
  const [form, setForm] = usePersistedState("carsant_cobrancas_form", {
    cliente_id: "",
    descricao: "",
    valor: "",
    vencimento: "",
    tipo: "honorario",
    mes_referencia: "",
    enviar_email: false,
    enviar_whatsapp: false,
    emitir_nota: false,
  });
  const [clienteForm, setClienteForm] = usePersistedState("carsant_cobrancas_clienteForm", null);
  const [baixaForm, setBaixaForm] = useState({ dataPagamento: "", formaPagamento: "dinheiro" });

  // Cadastro rápido de cliente novo, direto do formulário de cobrança —
  // grava na mesma tabela `clientes` usada em Clientes.jsx (não é um
  // registro à parte). Inclui endereço porque tanto a cobrança no Banco
  // Inter quanto a NFS-e (Emitir NFS-e junto) precisam dele — sem isso o
  // pagador ia sempre com o endereço genérico da CARSANT (bug corrigido
  // em 25/08/2026). Obrigações fiscais etc. continuam só em Clientes.jsx.
  const [mostrarNovoCliente, setMostrarNovoCliente] = useState(false);
  const [novoClienteForm, setNovoClienteForm] = useState({
    nome: "", cnpj: "", valor_honorario: "", dia_vencimento: "10", telefone: "", email: "",
    logradouro: "", numero_endereco: "", complemento: "", bairro: "", cep: "", uf: "BA", codigo_municipio_ibge: "2910800",
  });
  const [criandoCliente, setCriandoCliente] = useState(false);

  // Lote
  const [loteSelecionados, setLoteSelecionados] = useState([]);
  const [loteBusca, setLoteBusca] = useState("");
  const [loteVencimento, setLoteVencimento] = useState("");
  const [loteMesReferencia, setLoteMesReferencia] = useState("");
  const [loteEmitirNota, setLoteEmitirNota] = useState(false);
  const [loteProcessando, setLoteProcessando] = useState(false);
  const [loteProgresso, setLoteProgresso] = useState({ atual: 0, total: 0 });
  const [loteResultados, setLoteResultados] = useState([]);
  const [loteEnviandoEmails, setLoteEnviandoEmails] = useState(false);

  // Envio em lote (e-mail/WhatsApp) para cobranças já existentes na lista —
  // diferente do "Lote" acima, que só gera cobrança nova. Este cobre o caso
  // de cobranças/notas geradas antes (em outra sessão, ou dias atrás) que
  // ainda precisam ser enviadas.
  const [envioSelecionados, setEnvioSelecionados] = useState([]);
  const [envioProcessando, setEnvioProcessando] = useState(null); // 'email' | 'whatsapp' | null

  useEffect(() => { carregarClientes(); }, []);
  useEffect(() => { carregarCobrancas(); setEnvioSelecionados([]); }, [clienteSelecionado, filtroStatus, filtroMes, filtroPeriodoTodos, filtroBaseMes]);

  async function carregarClientes() {
    setLoadingClientes(clientes.length === 0);
    const { data } = await supabase.from("clientes").select("*").order("nome");
    setClientes(data || []);
    setLoadingClientes(false);
  }

  async function carregarCobrancas() {
    // Só evita a tela de carregamento na primeira vez que a página monta (com
    // dados em cache) — ao trocar de cliente/filtro, mostra o carregamento
    // normal, pra não misturar resultados de um filtro com o de outro.
    const semSpinner = primeiraCargaCobrancas.current && cobrancas.length > 0;
    primeiraCargaCobrancas.current = false;
    setLoadingCobrancas(!semSpinner);
    let query = supabase
      .from("cobrancas")
      // Precisa dos campos de cnpj/endereço aqui (não só nome/telefone/email)
      // pra "Tentar novamente no Inter" conseguir remontar o payload do
      // pagador igual ao usado na criação original.
      .select("*, clientes(nome, telefone, email, cnpj, logradouro, numero_endereco, bairro, cep, uf, codigo_municipio_ibge), profiles(nome)")
      .order("created_at", { ascending: false })
      .limit(200);
    if (clienteSelecionado) query = query.eq("cliente_id", clienteSelecionado.id);
    // "Gerada" e "Vencida" dependem da data de vencimento: busca as duas e filtra depois.
    if (filtroStatus === "gerada" || filtroStatus === "vencida") query = query.in("status", ["gerada", "vencida"]);
    else if (filtroStatus !== "todos") query = query.eq("status", filtroStatus);
    if (!filtroPeriodoTodos && /^\d{4}-\d{2}$/.test(filtroMes)) {
      const [ano, mes] = filtroMes.split("-").map(Number);
      const inicio = `${filtroMes}-01`;
      const fim = `${filtroMes}-${String(new Date(ano, mes, 0).getDate()).padStart(2, "0")}`;
      if (filtroBaseMes === "vencimento") {
        query = query.gte("vencimento", inicio).lte("vencimento", fim);
      } else {
        query = query.or(`mes_referencia.eq.${filtroMes},and(mes_referencia.is.null,vencimento.gte.${inicio},vencimento.lte.${fim})`);
      }
    }
    const { data } = await query;
    const lista = (data || []).filter(c => (filtroStatus === "gerada" || filtroStatus === "vencida") ? statusEfetivo(c) === filtroStatus : true);
    setCobrancas(lista);
    setLoadingCobrancas(false);
  }

  function abrirNovaCobranca(clientePre = null) {
    const hoje = new Date();
    const vencimento = new Date(hoje.getFullYear(), hoje.getMonth(), clientePre?.dia_vencimento || 10);
    if (vencimento < hoje) vencimento.setMonth(vencimento.getMonth() + 1);
    const mesRef = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}`;

    setForm({
      cliente_id: clientePre?.id || "",
      descricao: clientePre ? `Honorários Contábeis — ${mesRef.replace("-", "/")}` : "",
      valor: clientePre?.["valor_honorario"] ? String(clientePre["valor_honorario"]) : "",
      vencimento: vencimento.toISOString().split("T")[0],
      tipo: "honorario",
      mes_referencia: mesRef,
      enviar_email: false,
      enviar_whatsapp: false,
      emitir_nota: false,
    });
    setClienteForm(clientePre);
    setMostrarNovoCliente(false);
    setErro("");
    setSucesso("");
    setModalTipo("nova");
    setModalAberto(true);
  }

  function onChangeCliente(clienteId) {
    const c = clientes.find(x => x.id === clienteId);
    setClienteForm(c || null);
    if (c) {
      const hoje = new Date();
      const vencimento = new Date(hoje.getFullYear(), hoje.getMonth(), c.dia_vencimento || 10);
      if (vencimento < hoje) vencimento.setMonth(vencimento.getMonth() + 1);
      const mesRef = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}`;
      setForm(f => ({
        ...f,
        cliente_id: clienteId,
        descricao: `Honorários Contábeis — ${mesRef.replace("-", "/")}`,
        valor: c["valor_honorario"] ? String(c["valor_honorario"]) : "",
        vencimento: vencimento.toISOString().split("T")[0],
        mes_referencia: mesRef,
      }));
    } else {
      setForm(f => ({ ...f, cliente_id: clienteId }));
    }
  }

  function abrirNovoClienteRapido() {
    setNovoClienteForm({
      nome: "", cnpj: "", valor_honorario: form.valor || "", dia_vencimento: "10", telefone: "", email: "",
      logradouro: "", numero_endereco: "", complemento: "", bairro: "", cep: "", uf: "BA", codigo_municipio_ibge: "2910800",
    });
    setMostrarNovoCliente(true);
  }

  async function criarClienteRapido() {
    if (!novoClienteForm.nome.trim()) {
      setErro("Informe o nome do cliente.");
      return;
    }
    setCriandoCliente(true);
    setErro("");
    try {
      const { data: novoCliente, error } = await supabase.from("clientes").insert({
        nome: novoClienteForm.nome.trim(),
        cnpj: novoClienteForm.cnpj.trim() || null,
        valor_honorario: parseFloat(String(novoClienteForm.valor_honorario).replace(",", ".")) || 0,
        dia_vencimento: parseInt(novoClienteForm.dia_vencimento) || 10,
        telefone: novoClienteForm.telefone.trim() || null,
        email: novoClienteForm.email.trim() || null,
        tipo: "recorrente",
        logradouro: novoClienteForm.logradouro.trim() || null,
        numero_endereco: novoClienteForm.numero_endereco.trim() || null,
        complemento: novoClienteForm.complemento.trim() || null,
        bairro: novoClienteForm.bairro.trim() || null,
        cep: novoClienteForm.cep.trim() || null,
        uf: novoClienteForm.uf.trim() || null,
        codigo_municipio_ibge: novoClienteForm.codigo_municipio_ibge.trim() || null,
      }).select().single();
      if (error) throw error;

      // Mesma tabela usada em Clientes.jsx — não é um cadastro à parte,
      // já aparece lá também.
      setClientes(atual => [...atual, novoCliente].sort((a, b) => a.nome.localeCompare(b.nome)));

      // Não usa onChangeCliente(novoCliente.id) aqui: ele procura o
      // cliente dentro do array `clientes` do estado, que ainda não foi
      // atualizado nesta mesma execução (setClientes é assíncrono) —
      // isso deixava clienteForm como null mesmo com o cliente
      // aparecendo selecionado no <select>, e quebrava a emissão da
      // cobrança ("Cannot read properties of null"). Preenche direto
      // com o objeto que acabou de voltar do insert.
      setClienteForm(novoCliente);
      const hoje = new Date();
      const vencimento = new Date(hoje.getFullYear(), hoje.getMonth(), novoCliente.dia_vencimento || 10);
      if (vencimento < hoje) vencimento.setMonth(vencimento.getMonth() + 1);
      const mesRef = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}`;
      setForm(f => ({
        ...f,
        cliente_id: novoCliente.id,
        descricao: f.descricao || `Honorários Contábeis — ${mesRef.replace("-", "/")}`,
        valor: f.valor || (novoCliente.valor_honorario ? String(novoCliente.valor_honorario) : ""),
        vencimento: f.vencimento || vencimento.toISOString().split("T")[0],
        mes_referencia: f.mes_referencia || mesRef,
      }));
      setMostrarNovoCliente(false);
      setSucesso(`Cliente "${novoCliente.nome}" cadastrado.`);
    } catch (err) {
      setErro(`Não foi possível cadastrar o cliente: ${err.message}`);
    } finally {
      setCriandoCliente(false);
    }
  }

  async function criarCobrancaParaCliente(cliente, { descricao, valor, vencimento, tipo, mesReferencia }) {
    // 1. Salvar no banco com status pendente
    const { data: cobSalva, error: errSalvar } = await supabase.from("cobrancas").insert({
      cliente_id: cliente.id,
      descricao,
      valor: parseFloat(String(valor).replace(",", ".")),
      vencimento,
      tipo,
      mes_referencia: tipo === "honorario" ? mesReferencia : null,
      status: "pendente",
      responsavel_id: profile?.id,
    }).select().single();

    if (errSalvar) throw new Error(errSalvar.message);

    return gerarNoInterParaCobrancaSalva(cliente, cobSalva, { descricao, valor, vencimento });
  }

  // Chama o Inter pra uma cobrança que JÁ está salva no banco (status
  // "pendente") — usada tanto logo após criar (criarCobrancaParaCliente)
  // quanto pra tentar de novo uma cobrança que ficou travada em "pendente"
  // porque a primeira tentativa falhou no Inter (ex.: "Invalid billing").
  // Nesse segundo caso NÃO cria uma linha nova, só reusa a existente —
  // senão duplicava o registro a cada tentativa.
  async function gerarNoInterParaCobrancaSalva(cliente, cobSalva, { descricao, valor, vencimento }) {
    const documentoLimpo = cliente?.cnpj?.replace(/\D/g, "") || "";
    const nomeMunicipioCliente = cliente?.codigo_municipio_ibge
      ? await buscarNomeMunicipio(cliente.codigo_municipio_ibge).catch(() => "Feira de Santana")
      : "Feira de Santana";
    const payloadInter = {
      pagador: {
        // O campo "cnpj" do cliente aceita CPF ou CNPJ (placeholder "CPF/CNPJ") —
        // o Inter valida o tamanho do documento contra o tipoPessoa informado,
        // então precisa detectar pelo número de dígitos (11 = CPF, 14 = CNPJ),
        // nunca assumir JURIDICA fixo (causava "Invalid billing" pra clientes
        // cadastrados com CPF).
        cpfCnpj: documentoLimpo || "00000000000000",
        tipoPessoa: documentoLimpo.length === 11 ? "FISICA" : "JURIDICA",
        // Limites de tamanho da API v3 do Inter (acima disso ele recusa a
        // cobrança inteira com "Verifique se os dados informados..."):
        // nome 100, email 50, endereco 100, numero 10, bairro 60, cidade 60.
        nome: (cliente?.nome || "").trim().slice(0, 100),
        email: (cliente?.["email"] || cliente?.email2 || "").split(/[;,\s]+/)[0].slice(0, 50),
        // Antes ia sempre um endereço fixo da CARSANT (Feira de Santana,
        // S/N, Centro) pra QUALQUER cliente — nunca usava o endereço real
        // cadastrado. Corrigido em 25/08/2026: usa o endereço do cliente
        // quando existe, só cai no padrão da CARSANT se o cliente ainda
        // não tiver endereço cadastrado (clientes antigos).
        endereco: (cliente?.logradouro || "Feira de Santana").slice(0, 100),
        cidade: String(nomeMunicipioCliente).slice(0, 60),
        uf: cliente?.uf || "BA",
        cep: cliente?.cep?.replace(/\D/g, "") || "44000000",
        numero: String(cliente?.numero_endereco || "S/N").slice(0, 10),
        bairro: (cliente?.bairro || "Centro").slice(0, 60),
      },
      mensagem: { linha1: String(descricao).slice(0, 78), linha2: "CARSANT Contabilidade", linha3: "Feira de Santana, BA" },
      dataVencimento: vencimento,
      valorNominal: parseFloat(String(valor).replace(",", ".")),
      numDiasAgenda: 60,
      seuNumero: cobSalva.id.substring(0, 8).toUpperCase(),
    };

    const resultado = await chamarEdgeFunction("criar_cobranca", payloadInter);

    // 3. Atualizar banco com dados do Inter
    const { error: errAtualizar } = await supabase.from("cobrancas").update({
      status: "gerada",
      codigo_solicitacao: resultado.codigoSolicitacao,
      nosso_numero: resultado.nossoNumero,
      codigo_barras: resultado.codigoBarras,
      linha_digitavel: resultado.linhaDigitavel,
      pix_copia_cola: resultado.pixCopiaECola,
    }).eq("id", cobSalva.id);
    if (errAtualizar) {
      // O boleto JÁ foi gerado de verdade no Inter (codigoSolicitacao existe) —
      // registra isso com destaque, para não gerar um segundo por engano.
      throw new Error(
        `Boleto gerado no Inter (código ${resultado.codigoSolicitacao}), mas falhou ao salvar no sistema: ${errAtualizar.message}. Não gere de novo — atualize o status manualmente ou contate o suporte.`
      );
    }

    return {
      ...cobSalva,
      status: "gerada",
      codigo_solicitacao: resultado.codigoSolicitacao,
      nosso_numero: resultado.nossoNumero,
      codigo_barras: resultado.codigoBarras,
      linha_digitavel: resultado.linhaDigitavel,
      pix_copia_cola: resultado.pixCopiaECola,
      clientes: cliente,
    };
  }

  // Emite a NFS-e do cliente vinculada a uma cobrança já criada, em produção
  // (Emissor Nacional). Homologação do nacional é inviável (E0037).
  async function emitirNotaFiscalParaCobranca(cliente, cobranca, { valor, discriminacao, competencia }) {
    const { data: { session } } = await supabase.auth.getSession();
    const resp = await fetch("/api/nfse-emitir", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session?.access_token}`,
      },
      body: JSON.stringify({
        ambiente: "producao",
        clienteId: cliente.id,
        cobrancaId: cobranca.id,
        dados: { valorServicos: valor, discriminacao, competencia },
      }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || "Falha ao emitir NFS-e");
    return data;
  }

  // Busca a nota fiscal já emitida e vinculada a uma cobrança (se houver),
  // para incluir número/código de verificação no e-mail e no WhatsApp.
  async function buscarNotaFiscalDaCobranca(cobrancaId) {
    const { data } = await supabase
      .from("notas_fiscais")
      // Todos os campos: o e-mail da cobrança precisa do XML e da chave de
      // acesso pra gerar o DANFSe e anexar junto com o boleto.
      .select("*")
      .eq("cobranca_id", cobrancaId)
      .eq("status", "emitida")
      .maybeSingle();
    return data || null;
  }

  function abrirLote() {
    const hoje = new Date();
    const vencimentoPadrao = new Date(hoje.getFullYear(), hoje.getMonth(), 10);
    if (vencimentoPadrao < hoje) vencimentoPadrao.setMonth(vencimentoPadrao.getMonth() + 1);
    const mesRef = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}`;

    setLoteSelecionados([]);
    setLoteBusca("");
    setLoteVencimento(vencimentoPadrao.toISOString().split("T")[0]);
    setLoteMesReferencia(mesRef);
    setLoteResultados([]);
    setLoteProgresso({ atual: 0, total: 0 });
    setErro("");
    setSucesso("");
    setModalTipo("lote");
    setModalAberto(true);
  }

  function alternarClienteLote(clienteId) {
    setLoteSelecionados(sel =>
      sel.includes(clienteId) ? sel.filter(id => id !== clienteId) : [...sel, clienteId]
    );
  }

  async function gerarCobrancasEmLote() {
    const clientesParaGerar = clientes.filter(c => loteSelecionados.includes(c.id));
    if (clientesParaGerar.length === 0) {
      setErro("Selecione ao menos um cliente.");
      return;
    }
    setLoteProcessando(true);
    setErro("");
    setLoteResultados([]);
    setLoteProgresso({ atual: 0, total: clientesParaGerar.length });

    const resultados = [];
    let notasEmitidas = 0;
    for (let i = 0; i < clientesParaGerar.length; i++) {
      const cliente = clientesParaGerar[i];
      setLoteProgresso({ atual: i + 1, total: clientesParaGerar.length });
      if (!cliente["valor_honorario"]) {
        resultados.push({ cliente, status: "erro", mensagem: "Sem valor de honorário cadastrado." });
        continue;
      }
      try {
        const mesRefFormatado = loteMesReferencia.replace("-", "/");
        const descricao = `Honorários Contábeis — ${mesRefFormatado}`;
        const cobrancaCriada = await criarCobrancaParaCliente(cliente, {
          descricao,
          valor: cliente["valor_honorario"],
          vencimento: loteVencimento,
          tipo: "honorario",
          mesReferencia: loteMesReferencia,
        });
        let nota;
        if (loteEmitirNota) {
          // O WebISS exige pelo menos 5s entre chamadas (rate limit) — espera
          // antes de cada emissão além da primeira desta rodada de lote.
          if (notasEmitidas > 0) await new Promise(r => setTimeout(r, 5500));
          try {
            nota = await emitirNotaFiscalParaCobranca(cliente, cobrancaCriada, {
              valor: cliente["valor_honorario"],
              discriminacao: descricao,
              competencia: `${loteMesReferencia}-01`,
            });
            notasEmitidas++;
          } catch (e) {
            nota = { erro: e.message };
          }
        }
        resultados.push({ cliente, status: "ok", cobranca: cobrancaCriada, notaFiscal: nota });
      } catch (e) {
        resultados.push({ cliente, status: "erro", mensagem: e.message });
      }
    }

    setLoteResultados(resultados);
    setLoteProcessando(false);
    carregarCobrancas();
  }

  async function enviarTodosEmailsLote() {
    const alvos = loteResultados.filter(r => r.status === "ok" && r.cobranca.clientes?.["email"] && !r.cobranca.email_enviado_em && r.emailEnviado !== true);
    if (alvos.length === 0) return;
    setLoteEnviandoEmails(true);
    const atualizados = [...loteResultados];
    for (const alvo of alvos) {
      const idx = atualizados.findIndex(r => r.cobranca?.id === alvo.cobranca.id);
      try {
        await enviarEmailCobrancaSilencioso(alvo.cobranca);
        atualizados[idx] = { ...atualizados[idx], emailEnviado: true };
      } catch (e) {
        atualizados[idx] = { ...atualizados[idx], emailEnviado: false, emailErro: e.message };
      }
      setLoteResultados([...atualizados]);
    }
    setLoteEnviandoEmails(false);
  }

  async function gerarCobranca() {
    if (!form.cliente_id || !form.valor || !form.vencimento || !form.descricao) {
      setErro("Preencha todos os campos obrigatórios.");
      return;
    }
    setProcessando(true);
    setErro("");
    setSucesso("");

    try {
      const cobrancaCriada = await criarCobrancaParaCliente(clienteForm, {
        descricao: form.descricao,
        valor: form.valor,
        vencimento: form.vencimento,
        tipo: form.tipo,
        mesReferencia: form.mes_referencia,
      });

      let avisoNota = "";
      if (form.emitir_nota) {
        try {
          const nota = await emitirNotaFiscalParaCobranca(clienteForm, cobrancaCriada, {
            valor: parseFloat(String(form.valor).replace(",", ".")),
            discriminacao: form.descricao,
            competencia: form.tipo === "honorario" && form.mes_referencia ? `${form.mes_referencia}-01` : undefined,
          });
          avisoNota = ` NFS-e nº ${nota.numero} emitida.`;
        } catch (e) {
          avisoNota = ` Cobrança gerada, mas a NFS-e falhou: ${e.message}`;
        }
      }

      setSucesso(`Cobrança gerada com sucesso!${avisoNota}`);
      setModalAberto(false);
      carregarCobrancas();

      // 4. Abrir detalhes automaticamente
      setTimeout(() => {
        setCobrancaAtual(cobrancaCriada);
        setModalTipo("detalhe");
        setModalAberto(true);
      }, 300);

    } catch (e) {
      console.error(e);
      setErro(`Erro: ${e.message}`);
    }
    setProcessando(false);
  }

  async function atualizarStatus(cobranca) {
    if (!cobranca.codigo_solicitacao) return;
    setProcessando(true);
    try {
      const resultado = await chamarEdgeFunction("consultar_cobranca", {
        codigoSolicitacao: cobranca.codigo_solicitacao,
      });
      const novoStatus = mapearSituacaoInter(resultado.situacao);
      const payloadAtualizacao = {
        status: novoStatus,
        paga_em: novoStatus === "paga" ? new Date().toISOString() : null,
        codigo_barras: resultado.codigoBarras || cobranca.codigo_barras,
        linha_digitavel: resultado.linhaDigitavel || cobranca.linha_digitavel,
        pix_copia_cola: resultado.pixCopiaECola || cobranca.pix_copia_cola,
      };
      if (novoStatus === "paga") payloadAtualizacao.forma_pagamento = "inter";
      const { error: errAtualizar } = await supabase.from("cobrancas").update(payloadAtualizacao).eq("id", cobranca.id);
      if (errAtualizar) throw new Error(errAtualizar.message);
      carregarCobrancas();
      setSucesso("Status atualizado!");
    } catch (e) {
      setErro(`Erro ao atualizar: ${e.message}`);
    }
    setProcessando(false);
  }

  // Reconsulta no Inter TODAS as cobranças em aberto (não só as da tela) e
  // corrige o status — rede de segurança para quando o aviso (webhook) do
  // Inter não chegou e a cobrança paga continuava "gerada/vencida".
  async function sincronizarComInter() {
    setErro("");
    setSucesso("");
    setSincronizando({ atual: 0, total: 0 });
    try {
      const { data: abertas, error: errBusca } = await supabase
        .from("cobrancas")
        .select("id, status, codigo_solicitacao, codigo_barras, linha_digitavel, pix_copia_cola, clientes(nome)")
        .in("status", ["gerada", "vencida"])
        .not("codigo_solicitacao", "is", null)
        .order("vencimento", { ascending: true });
      if (errBusca) throw new Error(errBusca.message);
      const lista = abertas || [];
      let pagas = 0, canceladas = 0, outras = 0;
      const falhas = [];
      for (let i = 0; i < lista.length; i++) {
        const cob = lista[i];
        setSincronizando({ atual: i + 1, total: lista.length });
        try {
          const resultado = await chamarEdgeFunction("consultar_cobranca", { codigoSolicitacao: cob.codigo_solicitacao });
          const novoStatus = mapearSituacaoInter(resultado.situacao);
          if (novoStatus === cob.status) continue;
          const payload = {
            status: novoStatus,
            paga_em: novoStatus === "paga" ? new Date().toISOString() : null,
            codigo_barras: resultado.codigoBarras || cob.codigo_barras,
            linha_digitavel: resultado.linhaDigitavel || cob.linha_digitavel,
            pix_copia_cola: resultado.pixCopiaECola || cob.pix_copia_cola,
          };
          if (novoStatus === "paga") payload.forma_pagamento = "inter";
          const { error: errUp } = await supabase.from("cobrancas").update(payload).eq("id", cob.id);
          if (errUp) throw new Error(errUp.message);
          if (novoStatus === "paga") pagas++;
          else if (novoStatus === "cancelada") canceladas++;
          else outras++;
        } catch (e) {
          falhas.push(`${cob.clientes?.nome || cob.id}: ${e.message}`);
        }
        await new Promise(r => setTimeout(r, 250));
      }
      carregarCobrancas();
      setSucesso(`Sincronizado com o Inter: ${lista.length} em aberto conferidas — ${pagas} paga(s), ${canceladas} cancelada(s), ${outras} outra(s) atualizada(s).`);
      if (falhas.length) setErro(`Falha em ${falhas.length}: ${falhas.slice(0, 5).join(" | ")}${falhas.length > 5 ? " ..." : ""}`);
    } catch (e) {
      setErro(`Erro ao sincronizar: ${e.message}`);
    }
    setSincronizando(null);
  }

  // Cobrança que ficou travada em "pendente" (sem codigo_solicitacao)
  // porque a tentativa de gerar no Inter falhou (ex.: "Invalid billing").
  // Reusa o mesmo registro em vez de criar outro.
  async function tentarNovamenteCobranca(cobranca) {
    setProcessando(true);
    setErro("");
    setSucesso("");
    try {
      const cobrancaAtualizada = await gerarNoInterParaCobrancaSalva(cobranca.clientes, cobranca, {
        descricao: cobranca.descricao,
        valor: cobranca.valor,
        vencimento: cobranca.vencimento,
      });
      setSucesso("Cobrança gerada no Banco Inter!");
      carregarCobrancas();
      setCobrancaAtual(cobrancaAtualizada);
    } catch (e) {
      setErro(`Erro ao gerar no Inter: ${e.message}`);
    }
    setProcessando(false);
  }

  // Avisa o cliente por e-mail que a cobrança foi cancelada (boleto/Pix deixam de valer).
  async function enviarEmailCancelamento(cob) {
    const email = cob.clientes?.["email"] || "";
    if (!email) throw new Error("Cliente sem e-mail cadastrado.");
    const assunto = `CARSANT Contabilidade — Cobrança cancelada: ${cob.descricao}`;
    const corpo = `Prezado(a) ${cob.clientes?.nome},\n\nInformamos que a cobrança referente a ${cob.descricao}, no valor de ${formatarValor(cob.valor)} e vencimento em ${formatarData(cob.vencimento)}, foi CANCELADA.\n\nO boleto e o Pix dessa cobrança deixaram de valer — não é necessário efetuar o pagamento. Caso já tenha pago, ou em caso de dúvidas, entre em contato conosco.\n\nAtenciosamente,\nEquipe CARSANT Contabilidade\nFeira de Santana, BA`;
    const corpoHtml = `<div style="font-family: Arial, sans-serif; font-size: 14px; color: #333;">` +
      `<p>Prezado(a) ${escapeHtml(cob.clientes?.nome)},</p>` +
      `<p>Informamos que a cobrança referente a ${escapeHtml(cob.descricao)}, no valor de <strong>${escapeHtml(formatarValor(cob.valor))}</strong> e vencimento em ${escapeHtml(formatarData(cob.vencimento))}, foi <strong>cancelada</strong>.</p>` +
      `<p>O boleto e o Pix dessa cobrança deixaram de valer — não é necessário efetuar o pagamento. Caso já tenha pago, ou em caso de dúvidas, entre em contato conosco.</p>` +
      `<p>Atenciosamente,<br>Equipe CARSANT Contabilidade<br>Feira de Santana, BA</p>` +
    `</div>`;
    const { data: { session } } = await supabase.auth.getSession();
    const resp = await fetch("/api/send-email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token}` },
      body: JSON.stringify({ to: email, subject: assunto, text: corpo, html: corpoHtml }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.detail || data.error || "Falha ao enviar e-mail");
    return { email, via: data.via };
  }

  async function cancelarCobranca(cobranca) {
    if (!confirm("Confirmar cancelamento desta cobrança?")) return;
    const emailCliente = cobranca.clientes?.["email"];
    const avisarCliente = !!emailCliente && confirm(`Avisar o cliente por e-mail (${emailCliente}) que a cobrança foi cancelada?\n\nOK = cancelar e enviar o aviso · Cancelar = cancelar sem avisar`);
    setProcessando(true);
    try {
      await chamarEdgeFunction("cancelar_cobranca", {
        codigoSolicitacao: cobranca.codigo_solicitacao,
        motivo: "ACERTOS",
      });
      const { error: errAtualizar } = await supabase.from("cobrancas").update({
        status: "cancelada",
        cancelada_em: new Date().toISOString(),
        motivo_cancelamento: "Cancelado pelo escritório",
      }).eq("id", cobranca.id);
      if (errAtualizar) {
        throw new Error(`Cancelado no Inter, mas falhou ao atualizar o sistema: ${errAtualizar.message}`);
      }
      setModalAberto(false);
      carregarCobrancas();
      let aviso = "";
      if (avisarCliente) {
        try {
          const { email } = await enviarEmailCancelamento(cobranca);
          aviso = ` Aviso enviado para ${email}.`;
        } catch (eEmail) {
          aviso = ` Mas o aviso por e-mail falhou: ${eEmail.message}`;
        }
      }
      setSucesso(`Cobrança cancelada.${aviso}`);
    } catch (e) {
      setErro(`Erro ao cancelar: ${e.message}`);
    }
    setProcessando(false);
  }

  function abrirBaixaManual(cob) {
    setCobrancaAtual(cob);
    setBaixaForm({ dataPagamento: new Date().toISOString().slice(0, 10), formaPagamento: "dinheiro" });
    setModalTipo("baixa");
    setErro("");
    setSucesso("");
    setModalAberto(true);
  }

  // Dá baixa numa cobrança recebida por fora do fluxo Inter (dinheiro,
  // Pix direto, transferência) — em vez do fluxo antigo de cancelar e
  // gerar outra, que fazia o valor sumir do total de "Recebido". Se
  // havia um boleto/Pix real gerado, cancela ele no banco também, pra
  // não continuar aparecendo como vencido no DDA do cliente; se esse
  // cancelamento falhar, a baixa local segue em frente do mesmo jeito
  // (o dinheiro já foi recebido) e só avisa pra cancelar manualmente.
  async function darBaixaManual(cobranca, { dataPagamento, formaPagamento }) {
    setProcessando(true);
    setErro("");
    setSucesso("");
    let avisoBanco = "";
    try {
      if (cobranca.codigo_solicitacao) {
        try {
          await chamarEdgeFunction("cancelar_cobranca", {
            codigoSolicitacao: cobranca.codigo_solicitacao,
            motivo: "ACERTOS",
          });
        } catch (e) {
          avisoBanco = `Baixa registrada, mas não consegui cancelar automaticamente no banco (${e.message}). Cancele manualmente pelo app do Inter para o boleto não continuar aparecendo como vencido no DDA do cliente.`;
        }
      }
      const { error: errAtualizar } = await supabase.from("cobrancas").update({
        status: "paga",
        paga_em: new Date(`${dataPagamento}T12:00:00`).toISOString(),
        forma_pagamento: formaPagamento,
      }).eq("id", cobranca.id);
      if (errAtualizar) throw new Error(errAtualizar.message);

      setModalAberto(false);
      carregarCobrancas();
      if (avisoBanco) setErro(avisoBanco);
      else setSucesso("Baixa registrada com sucesso.");
    } catch (e) {
      setErro(`Erro ao registrar baixa: ${e.message}`);
    }
    setProcessando(false);
  }

  function abrirDetalhe(cob) {
    setCobrancaAtual(cob);
    setModalTipo("detalhe");
    setErro("");
    setSucesso("");
    setModalAberto(true);
  }

  function copiarTexto(texto) {
    navigator.clipboard.writeText(texto);
    setSucesso("Copiado!");
    setTimeout(() => setSucesso(""), 2000);
  }

  async function buscarPdfBase64(cob) {
    if (!cob.codigo_solicitacao) return null;
    const resultado = await chamarEdgeFunction("obter_pdf_cobranca", {
      codigoSolicitacao: cob.codigo_solicitacao,
    });
    if (resultado.error) throw new Error(resultado.error);
    return resultado.pdfBase64 || null;
  }

  function base64ParaBytes(base64) {
    const binario = atob(base64);
    const bytes = new Uint8Array(binario.length);
    for (let i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
    return bytes;
  }

  // Link curto pelo nosso próprio domínio (alias fixo, não muda a cada
  // deploy) em vez da URL crua do Supabase Storage — o endereço
  // "ngdqevczhfotzwdcxfrm.supabase.co" que ia antes pro cliente no
  // WhatsApp parecia estranho/suspeito. `/boleto/:path*` é um rewrite em
  // vercel.json que aponta pro mesmo arquivo no Storage, sem gastar uma
  // function nova (o plano Vercel Hobby já está no limite de 12).
  function linkCurtoBoleto(caminho) {
    return `https://carsant-sistema.vercel.app/boleto/${caminho}`;
  }

  async function garantirLinkBoleto(cob) {
    const caminho = `${cob.codigo_solicitacao}.pdf`;
    // Se já foi enviado antes, o PDF já está no Storage — só recalcula o
    // link no formato novo (cobre também cobranças enviadas antes desta
    // mudança, cujo link_boleto salvo ainda é a URL crua antiga).
    if (cob.link_boleto) return linkCurtoBoleto(caminho);

    const pdfBase64 = await buscarPdfBase64(cob);
    if (!pdfBase64) return null;

    const bytes = base64ParaBytes(pdfBase64);
    const { error: erroUpload } = await supabase.storage
      .from("boletos")
      .upload(caminho, bytes, { contentType: "application/pdf", upsert: true });
    if (erroUpload) throw new Error(erroUpload.message);

    const url = linkCurtoBoleto(caminho);
    const { error: errSalvarLink } = await supabase.from("cobrancas").update({ link_boleto: url }).eq("id", cob.id);
    if (errSalvarLink) {
      // Não bloqueia o envio (a URL já foi gerada e é válida) — só não fica
      // em cache para a próxima vez, gerando novo upload então.
      console.warn("Não foi possível salvar o link do boleto em cache:", errSalvarLink.message);
    }
    return url;
  }

  async function verBoleto(cob) {
    setErro("");
    setProcessando(true);
    try {
      const pdfBase64 = await buscarPdfBase64(cob);
      if (!pdfBase64) throw new Error("PDF não disponível para esta cobrança.");
      // Navegadores recentes (Chrome) bloqueiam abrir uma data: URL direto
      // em nova aba ("Não é possível acessar esse site") — precisa virar
      // Blob + URL de objeto, que não tem essa restrição.
      const blob = new Blob([base64ParaBytes(pdfBase64)], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      // Nunca era revogado — cada clique em "Ver boleto" vazava um Blob de
      // ~150-300KB na memória da aba, que só some fechando/recarregando a
      // página. Numa sessão longa clicando em várias cobranças isso
      // acumula até a aba estourar com ERR_BLOB_OUT_OF_MEMORY (relatado
      // pelo Ronaldo). Revoga depois de um tempo pra dar chance da aba
      // nova terminar de carregar o PDF antes da URL virar inválida.
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) {
      setErro(`Erro ao abrir boleto: ${e.message}`);
    }
    setProcessando(false);
  }

  async function montarMensagemWhatsApp(cob) {
    setErro("");
    setProcessando(true);
    let linkBoleto = cob.link_boleto;
    try {
      linkBoleto = await garantirLinkBoleto(cob);
    } catch (e) {
      console.warn("Não foi possível gerar o link do boleto para o WhatsApp:", e.message);
    }
    const notaFiscal = await buscarNotaFiscalDaCobranca(cob.id);
    setProcessando(false);

    // Pix Copia e Cola costuma ter um trecho parecido com URL (ex: pix.bcb.gov.br)
    // embutido — sem formatação, o WhatsApp sublinha o código inteiro como link.
    // Bloco de código (```) evita isso, sem alterar um caractere do conteúdo.
    return `Olá! Segue a cobrança referente a ${cob.descricao}.\n\nValor: ${formatarValor(cob.valor)}\nVencimento: ${formatarData(cob.vencimento)}\n\n${cob.pix_copia_cola ? `Pix Copia e Cola:\n\`\`\`${cob.pix_copia_cola}\`\`\`\n\n` : ""}${linkBoleto ? `Boleto (PDF): ${linkBoleto}\n\n` : ""}${notaFiscal ? `NFS-e nº ${notaFiscal.numero_nfse} (${rotuloVerificacao(notaFiscal.codigo_verificacao)} ${notaFiscal.codigo_verificacao})` : ""}`;
  }

  // Envio individual: copia a mensagem pronta pra área de transferência, sem
  // abrir nenhuma aba — o WhatsApp Web não deixa uma página focar uma aba que
  // ela mesma não abriu, então abrir/reaproveitar aba sempre acabava criando
  // uma nova quando o usuário já tinha o WhatsApp aberto por conta própria.
  // Basta colar a mensagem na conversa já aberta.
  async function copiarMensagemWhatsApp(cob) {
    // Não exige telefone cadastrado — útil também pra colar em algum canal
    // por fora do sistema quando o cliente não tem contato no cadastro
    // (pedido do Ronaldo em 2026-09-26).
    const tel = cob.clientes?.telefone;
    const msg = await montarMensagemWhatsApp(cob);
    await navigator.clipboard.writeText(msg);
    setSucesso(tel
      ? `Mensagem copiada! Cole no WhatsApp de ${cob.clientes?.nome || "cliente"} (${tel}).`
      : `Mensagem copiada! Cole onde for enviar pra ${cob.clientes?.nome || "o cliente"} (sem telefone cadastrado).`);
    setTimeout(() => setSucesso(""), 6000);
  }

  // Disparo em lote: aqui cada cobrança é um contato diferente, então não há
  // como reaproveitar uma única aba — mantém o comportamento de abrir uma aba
  // por cobrança.
  async function abrirWhatsApp(cob) {
    const tel = cob.clientes?.telefone?.replace(/\D/g, "");
    if (!tel) return;
    const janela = window.open("", "_blank");
    const msg = await montarMensagemWhatsApp(cob);
    // web.whatsapp.com/send (em vez de wa.me) pula a página intermediária
    // "Abrir app / Continuar para o WhatsApp Web" e usa a sessão já logada
    // do navegador, indo direto para a conversa com a mensagem preenchida.
    const url = `https://web.whatsapp.com/send?phone=55${tel}&text=${encodeURIComponent(msg)}`;
    if (janela) {
      janela.location.href = url;
    } else {
      window.open(url, "_blank");
    }
  }

  async function enviarEmailCobrancaSilencioso(cob) {
    const email = cob.clientes?.["email"] || "";
    if (!email) throw new Error("Cliente sem e-mail cadastrado.");
    const notaFiscal = await buscarNotaFiscalDaCobranca(cob.id);
    // Igual ao WhatsApp: garante o link (curto, pelo nosso domínio) em vez
    // de só ler cob.link_boleto direto — que tanto podia estar vazio
    // (nunca enviado por WhatsApp antes) quanto, em cobranças antigas,
    // guardar a URL crua do Supabase Storage.
    let linkBoleto = cob.link_boleto;
    try {
      linkBoleto = await garantirLinkBoleto(cob);
    } catch (e) {
      console.warn("Não foi possível gerar o link do boleto para o e-mail:", e.message);
    }
    // O UOL (atendimento@) recusa e-mails com link *.vercel.app (554 5.7.1,
    // confirmado em teste de 2026-11-16); HTML, PDF anexo e link de domínio próprio
    // passam. Com o boleto em PDF anexado o link é redundante, então só entra
    // no corpo quando não há PDF (nesse caso o envio cai no Gmail se o UOL recusar).
    let attachmentBase64 = null;
    try {
      attachmentBase64 = await buscarPdfBase64(cob);
    } catch (pdfErr) {
      console.warn("Não foi possível anexar o boleto em PDF:", pdfErr.message);
    }

    // NFS-e ligada à cobrança vai no MESMO e-mail do boleto: DANFSe em PDF
    // (gerado a partir do XML, igual à tela de NFS-e) + XML. Se o PDF falhar,
    // o e-mail sai mesmo assim só com número e chave no corpo.
    const anexosNota = [];
    if (notaFiscal) {
      const nomeBase = `NFSe-${notaFiscal.numero_nfse || notaFiscal.id}`;
      try {
        const pdfNota = await gerarComprovantePdfBase64(notaFiscal, cob.clientes);
        if (pdfNota) anexosNota.push({ filename: `${nomeBase}.pdf`, contentBase64: pdfNota });
      } catch (notaErr) {
        console.warn("Não foi possível gerar o PDF da NFS-e para o e-mail:", notaErr.message);
      }
      if (notaFiscal.xml_resposta) {
        try {
          anexosNota.push({ filename: `${nomeBase}.xml`, contentBase64: textoParaBase64Utf8(notaFiscal.xml_resposta) });
        } catch (xmlErr) {
          console.warn("Não foi possível anexar o XML da NFS-e:", xmlErr.message);
        }
      }
    }
    const notaAnexada = anexosNota.some(a => a.filename.endsWith(".pdf"));
    const textoAnexos = attachmentBase64 && notaAnexada
      ? "O boleto e a nota fiscal seguem em anexo (PDF)."
      : attachmentBase64 ? "O boleto segue em anexo (PDF)."
      : notaAnexada ? "A nota fiscal segue em anexo (PDF)." : "";

    const linkNoCorpo = attachmentBase64 ? "" : linkBoleto;
    const assunto = `CARSANT Contabilidade — ${cob.descricao}`;
    const corpo = `Prezado(a) ${cob.clientes?.nome},\n\nSegue a cobrança referente a ${cob.descricao}.\n\nValor: ${formatarValor(cob.valor)}\nVencimento: ${formatarData(cob.vencimento)}\n\n${cob.pix_copia_cola ? `Pix Copia e Cola:\n${cob.pix_copia_cola}\n\n` : ""}${linkNoCorpo ? `Boleto para visualização/impressão:\n${linkNoCorpo}\n\n` : ""}${textoAnexos ? `${textoAnexos}\n\n` : ""}${notaFiscal ? `NFS-e nº ${notaFiscal.numero_nfse}\n${rotuloVerificacao(notaFiscal.codigo_verificacao, true)}: ${notaFiscal.codigo_verificacao}\n\n` : ""}Em caso de dúvidas, entre em contato.\n\nAtenciosamente,\nEquipe CARSANT Contabilidade\nFeira de Santana, BA`;

    // QR Code gerado a partir do próprio texto do Pix (o Inter só devolve o
    // copia-e-cola, não uma imagem pronta) — não altera nada no código, só
    // "desenha" o mesmo conteúdo.
    let qrCodeBase64 = null;
    if (cob.pix_copia_cola) {
      try {
        const dataUrl = await QRCode.toDataURL(cob.pix_copia_cola, { width: 240 });
        qrCodeBase64 = dataUrl.split(",")[1];
      } catch (qrErr) {
        console.warn("Não foi possível gerar o QR Code do Pix:", qrErr.message);
      }
    }

    // Versão HTML: o Pix vai num bloco <code>, não como texto solto — evita
    // que o Gmail reconheça o trecho "pix.bcb.gov.br" (comum em Pix dinâmico
    // do Inter) como link e sublinhe o código inteiro.
    const corpoHtml = `<div style="font-family: Arial, sans-serif; font-size: 14px; color: #333;">` +
      `<p>Prezado(a) ${escapeHtml(cob.clientes?.nome)},</p>` +
      `<p>Segue a cobrança referente a ${escapeHtml(cob.descricao)}.</p>` +
      `<p><strong>Valor:</strong> ${escapeHtml(formatarValor(cob.valor))}<br><strong>Vencimento:</strong> ${escapeHtml(formatarData(cob.vencimento))}</p>` +
      (qrCodeBase64 ? `<p><strong>Pague com Pix (aponte a câmera do banco):</strong><br><img src="cid:pixqrcode" alt="QR Code Pix" width="200" height="200" /></p>` : "") +
      (cob.pix_copia_cola ? `<p><strong>Ou Pix Copia e Cola:</strong><br><code style="display:block; background:#f5f5f5; padding:10px; border-radius:6px; word-break:break-all; font-size:12px;">${htmlSemLinkAutomatico(cob.pix_copia_cola)}</code></p>` : "") +
      (linkNoCorpo ? `<p><a href="${linkNoCorpo}">Boleto para visualização/impressão</a></p>` : "") +
      (textoAnexos ? `<p>${textoAnexos}</p>` : "") +
      (notaFiscal ? `<p><strong>NFS-e nº ${escapeHtml(notaFiscal.numero_nfse)}</strong><br>${rotuloVerificacao(notaFiscal.codigo_verificacao, true)}: ${escapeHtml(notaFiscal.codigo_verificacao)}</p>` : "") +
      `<p>Em caso de dúvidas, entre em contato.</p>` +
      `<p>Atenciosamente,<br>Equipe CARSANT Contabilidade<br>Feira de Santana, BA</p>` +
    `</div>`;

    const { data: { session } } = await supabase.auth.getSession();
    const resp = await fetch("/api/send-email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token}` },
      body: JSON.stringify({
        to: email,
        subject: assunto,
        text: corpo,
        html: corpoHtml,
        ...(attachmentBase64 ? { attachmentBase64, attachmentFilename: "boleto.pdf" } : {}),
        attachments: [
          ...(qrCodeBase64 ? [{ filename: "pix-qrcode.png", contentBase64: qrCodeBase64, cid: "pixqrcode" }] : []),
          ...anexosNota,
        ],
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.detail || data.error || "Falha ao enviar e-mail");
    }
    await registrarEmailEnviado(cob, { email, via: data.via });
    return { email, comAnexo: !!attachmentBase64, notaAnexada, via: data.via, motivoFallback: data.motivoFallback, copia: data.copia };
  }

  // Guarda na cobrança que o e-mail saiu (quando, por onde, para quem) e
  // atualiza a tela na hora — o botão vira "Reenviar" e o "Enviar todos"
  // passa a pular quem já recebeu. Falha aqui nunca desfaz o envio.
  async function registrarEmailEnviado(cob, { email, via }) {
    const marca = { email_enviado_em: new Date().toISOString(), email_enviado_via: via || null, email_enviado_para: email };
    const { error } = await supabase.from("cobrancas").update(marca).eq("id", cob.id);
    if (error) { console.warn("Não registrou o envio do e-mail:", error.message); return; }
    Object.assign(cob, marca);
    setCobrancas(lista => lista.map(c => c.id === cob.id ? { ...c, ...marca } : c));
    setCobrancaAtual(atual => atual?.id === cob.id ? { ...atual, ...marca } : atual);
  }

  async function abrirEmail(cob) {
    setErro("");
    setSucesso("");
    setProcessando(true);
    try {
      const { email, comAnexo, notaAnexada, via, motivoFallback, copia } = await enviarEmailCobrancaSilencioso(cob);
      const anexos = [comAnexo && "boleto", notaAnexada && "nota fiscal"].filter(Boolean).join(" + ");
      setSucesso(`E-mail enviado para ${email}${anexos ? ` (com ${anexos} em PDF anexado)` : ""} — saiu pelo ${via === "uol" ? "UOL (atendimento@)" : "Gmail"}${motivoFallback ? ` (UOL recusou: ${motivoFallback})` : ""}${via === "uol" ? (copia?.ok ? ` · cópia gravada em "${copia.pasta}"` : ` · cópia em Enviados NÃO gravada${copia?.erro ? ` (${copia.erro})` : ""}`) : ""}`);
      setTimeout(() => setSucesso(""), 10000);
    } catch (e) {
      setErro(`Erro ao enviar e-mail: ${e.message}`);
    }
    setProcessando(false);
  }

  function alternarEnvioSelecionado(id) {
    setEnvioSelecionados(sel => sel.includes(id) ? sel.filter(x => x !== id) : [...sel, id]);
  }

  async function enviarEmailsSelecionados() {
    const comEmail = cobrancas.filter(c => envioSelecionados.includes(c.id) && c.clientes?.["email"]);
    if (comEmail.length === 0) {
      setErro("Nenhuma das cobranças selecionadas tem e-mail cadastrado no cliente.");
      return;
    }
    const jaEnviadas = comEmail.filter(c => c.email_enviado_em);
    let alvos = comEmail;
    if (jaEnviadas.length > 0) {
      const reenviar = confirm(`${jaEnviadas.length} das ${comEmail.length} cobrança(s) selecionadas já tiveram o e-mail enviado.\n\nOK = reenviar também essas · Cancelar = enviar só as ${comEmail.length - jaEnviadas.length} que ainda não foram`);
      if (!reenviar) alvos = comEmail.filter(c => !c.email_enviado_em);
    }
    if (alvos.length === 0) {
      setSucesso("Todas as cobranças selecionadas já tiveram o e-mail enviado.");
      return;
    }
    setErro("");
    setSucesso("");
    setEnvioProcessando("email");
    let ok = 0;
    let pelaUol = 0;
    let motivoUol = "";
    const falhas = [];
    for (const cob of alvos) {
      try {
        const r = await enviarEmailCobrancaSilencioso(cob);
        if (r.via === "uol") pelaUol++;
        else if (r.motivoFallback) motivoUol = r.motivoFallback;
        ok++;
      } catch (e) {
        falhas.push(`${cob.clientes?.nome}: ${e.message}`);
      }
    }
    setEnvioProcessando(null);
    setEnvioSelecionados([]);
    setSucesso(`${ok} de ${alvos.length} e-mail(s) enviado(s) com sucesso (cobrança + nota fiscal, quando houver). ${pelaUol} pelo UOL (atendimento@), ${ok - pelaUol} pelo Gmail${motivoUol ? ` — UOL recusou: ${motivoUol}` : ""}.`);
    if (falhas.length) setErro(`Falha em ${falhas.length}: ${falhas.join(" | ")}`);
  }

  // wa.me não tem API de disparo em massa — cada conversa ainda precisa de
  // um clique em "Enviar" dentro do WhatsApp. Isto só poupa o trabalho de
  // abrir o detalhe de cada cobrança uma por uma. Chrome/Edge podem
  // bloquear a abertura de várias abas em sequência (popup blocker); se
  // isso acontecer, o aviso de pop-up bloqueado aparece na barra de
  // endereço — permitindo pop-ups deste site uma vez, os próximos cliques
  // em lote passam a abrir todas as abas normalmente.
  async function abrirWhatsAppSelecionados() {
    const alvos = cobrancas.filter(c => envioSelecionados.includes(c.id) && c.clientes?.telefone);
    if (alvos.length === 0) {
      setErro("Nenhuma das cobranças selecionadas tem telefone cadastrado no cliente.");
      return;
    }
    setErro("");
    setSucesso("");
    setEnvioProcessando("whatsapp");
    for (const cob of alvos) {
      await abrirWhatsApp(cob);
      await new Promise(r => setTimeout(r, 400));
    }
    setEnvioProcessando(null);
    setEnvioSelecionados([]);
    setSucesso(`${alvos.length} conversa(s) do WhatsApp aberta(s). Se alguma aba não abriu, permita pop-ups deste site (aviso na barra de endereço) e clique em enviar de novo.`);
  }

  async function cancelarSelecionadas() {
    const alvos = cobrancas.filter(c => envioSelecionados.includes(c.id) && c.codigo_solicitacao && c.status !== "cancelada" && c.status !== "paga");
    if (alvos.length === 0) {
      setErro("Nenhuma das cobranças selecionadas pode ser cancelada (já cancelada, já paga, ou sem cobrança gerada no Inter).");
      return;
    }
    if (!confirm(`Confirmar cancelamento de ${alvos.length} cobrança(s) no Banco Inter? Esta ação não pode ser desfeita.`)) return;
    const alvosComEmail = alvos.filter(c => c.clientes?.["email"]);
    const avisarClientes = alvosComEmail.length > 0 && confirm(`Avisar por e-mail os clientes que tiveram a cobrança cancelada?\n\n${alvosComEmail.length} de ${alvos.length} cobrança(s) têm e-mail cadastrado.\n\nOK = cancelar e enviar os avisos · Cancelar = cancelar sem avisar`);
    setErro("");
    setSucesso("");
    setEnvioProcessando("cancelar");
    let ok = 0;
    let avisosOk = 0;
    const falhas = [];
    const falhasAviso = [];
    for (const cob of alvos) {
      try {
        await chamarEdgeFunction("cancelar_cobranca", {
          codigoSolicitacao: cob.codigo_solicitacao,
          motivo: "ACERTOS",
        });
        const { error: errAtualizar } = await supabase.from("cobrancas").update({
          status: "cancelada",
          cancelada_em: new Date().toISOString(),
          motivo_cancelamento: "Cancelado pelo escritório (lote)",
        }).eq("id", cob.id);
        if (errAtualizar) throw new Error(errAtualizar.message);
        ok++;
      } catch (e) {
        falhas.push(`${cob.clientes?.nome}: ${e.message}`);
        continue;
      }
      if (avisarClientes && cob.clientes?.["email"]) {
        try {
          await enviarEmailCancelamento(cob);
          avisosOk++;
        } catch (eEmail) {
          falhasAviso.push(`${cob.clientes?.nome}: ${eEmail.message}`);
        }
      }
    }
    setEnvioProcessando(null);
    setEnvioSelecionados([]);
    carregarCobrancas();
    setSucesso(`${ok} de ${alvos.length} cobrança(s) cancelada(s) com sucesso.${avisarClientes ? ` ${avisosOk} aviso(s) enviado(s) por e-mail.` : ""}`);
    const problemas = [
      ...(falhas.length ? [`Falha em ${falhas.length}: ${falhas.join(" | ")}`] : []),
      ...(falhasAviso.length ? [`Aviso por e-mail não enviado a ${falhasAviso.length}: ${falhasAviso.join(" | ")}`] : []),
    ];
    if (problemas.length) setErro(problemas.join(" — "));
  }

  // Totais
  const totalGeradas = cobrancas.filter(c => statusEfetivo(c) === "gerada").reduce((s, c) => s + Number(c.valor), 0);
  const totalPagas = cobrancas.filter(c => c.status === "paga").reduce((s, c) => s + Number(c.valor), 0);
  const totalVencidas = cobrancas.filter(c => statusEfetivo(c) === "vencida").reduce((s, c) => s + Number(c.valor), 0);

  const clientesFiltrados = clientes.filter(c => c.nome.toLowerCase().includes(busca.toLowerCase()));

  return (
    <div className="flex h-full min-h-screen bg-gray-50">
      {/* Sidebar */}
      <div className="w-72 bg-white border-r border-gray-200 flex flex-col">
        <div className="p-4 border-b border-gray-200">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-bold text-gray-800 text-lg">🏦 Cobranças</h2>
            <div className="flex gap-1.5">
              <button onClick={abrirLote} className="bg-purple-600 text-white text-xs px-3 py-1.5 rounded-lg hover:bg-purple-700 font-medium">
                📦 Lote
              </button>
              <button onClick={() => abrirNovaCobranca()} className="bg-blue-600 text-white text-xs px-3 py-1.5 rounded-lg hover:bg-blue-700 font-medium">
                + Nova
              </button>
            </div>
          </div>
          <input
            type="text"
            placeholder="Buscar cliente..."
            value={busca}
            onChange={e => setBusca(e.target.value)}
            className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <button
          onClick={() => setClienteSelecionado(null)}
          className={`w-full text-left px-4 py-3 text-sm border-b border-gray-100 flex items-center gap-2 ${!clienteSelecionado ? "bg-blue-50 text-blue-700 font-medium" : "text-gray-600 hover:bg-gray-50"}`}
        >
          <span className="text-lg">📋</span> Todas as cobranças
        </button>

        <div className="flex-1 overflow-y-auto">
          {loadingClientes ? (
            <div className="p-4 text-sm text-gray-400 text-center">Carregando...</div>
          ) : clientesFiltrados.map(c => (
            <button
              key={c.id}
              onClick={() => setClienteSelecionado(c)}
              className={`w-full text-left px-4 py-3 border-b border-gray-50 transition-colors ${clienteSelecionado?.id === c.id ? "bg-blue-50 border-l-2 border-l-blue-500" : "hover:bg-gray-50"}`}
            >
              <div className="font-medium text-sm text-gray-800 truncate">{c.nome}</div>
              <div className="text-xs text-gray-400 mt-0.5">{c.regime}{c.ativo === false && <span className="ml-1 text-amber-600">· Inativo</span>}</div>
            </button>
          ))}
        </div>
      </div>

      {/* Área principal */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Header */}
        <div className="bg-white border-b border-gray-200 px-6 py-4">
          <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
            <div className="min-w-0">
              <h1 className="font-bold text-gray-800 text-xl">
                {clienteSelecionado ? clienteSelecionado.nome : "Todas as cobranças"}
              </h1>
              {clienteSelecionado && (
                <p className="text-sm text-gray-400 mt-0.5">
                  {clienteSelecionado.telefone && `📱 ${clienteSelecionado.telefone}`}
                  {clienteSelecionado["email"] && ` · ✉️ ${clienteSelecionado["email"]}`}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button onClick={sincronizarComInter} disabled={!!sincronizando} title="Reconsulta no Banco Inter todas as cobranças em aberto e corrige as que já foram pagas/canceladas" className="border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                {sincronizando ? `Sincronizando ${sincronizando.atual}/${sincronizando.total}...` : "🔄 Sincronizar com o Inter"}
              </button>
              <select value={filtroPeriodoTodos ? "todos" : "mes"} onChange={e => setFiltroPeriodoTodos(e.target.value === "todos")} className="border border-gray-200 rounded-lg px-3 py-2 text-sm">
                <option value="mes">Mês específico</option>
                <option value="todos">Todo o período</option>
              </select>
              {!filtroPeriodoTodos && (
                <>
                  <input type="month" value={filtroMes} onChange={e => e.target.value && setFiltroMes(e.target.value)} className="border border-gray-200 rounded-lg px-3 py-2 text-sm" />
                  <select value={filtroBaseMes} onChange={e => setFiltroBaseMes(e.target.value)} className="border border-gray-200 rounded-lg px-3 py-2 text-sm" title="Como encaixar a cobrança no mês">
                    <option value="competencia">Por competência</option>
                    <option value="vencimento">Por vencimento</option>
                  </select>
                </>
              )}
              <select value={filtroStatus} onChange={e => setFiltroStatus(e.target.value)} className="border border-gray-200 rounded-lg px-3 py-2 text-sm">
                <option value="todos">Todos os status</option>
                <option value="pendente">Pendente</option>
                <option value="gerada">Gerada</option>
                <option value="paga">Paga</option>
                <option value="vencida">Vencida</option>
                <option value="cancelada">Cancelada</option>
              </select>
              {clienteSelecionado && (
                <button onClick={() => abrirNovaCobranca(clienteSelecionado)} className="bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-blue-700">
                  + Nova cobrança
                </button>
              )}
            </div>
          </div>

          {/* Totalizadores */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-blue-50 rounded-xl p-3 border border-blue-100">
              <div className="text-xs text-blue-600 font-medium">Em aberto</div>
              <div className="text-lg font-bold text-blue-700">{formatarValor(totalGeradas)}</div>
            </div>
            <div className="bg-green-50 rounded-xl p-3 border border-green-100">
              <div className="text-xs text-green-600 font-medium">Recebido</div>
              <div className="text-lg font-bold text-green-700">{formatarValor(totalPagas)}</div>
            </div>
            <div className="bg-orange-50 rounded-xl p-3 border border-orange-100">
              <div className="text-xs text-orange-600 font-medium">Vencidas</div>
              <div className="text-lg font-bold text-orange-700">{formatarValor(totalVencidas)}</div>
            </div>
          </div>
        </div>

        {/* Alertas */}
        {sucesso && <div className="mx-6 mt-4 bg-green-50 border border-green-200 text-green-700 px-4 py-2 rounded-lg text-sm">{sucesso}</div>}
        {erro && <div className="mx-6 mt-4 bg-red-50 border border-red-200 text-red-700 px-4 py-2 rounded-lg text-sm">{erro}</div>}

        {/* Barra de envio em lote — aparece ao marcar cobranças na lista abaixo */}
        {envioSelecionados.length > 0 && (
          <div className="mx-6 mt-4 bg-purple-50 border border-purple-200 rounded-lg px-4 py-2 flex items-center justify-between flex-wrap gap-2">
            <span className="text-sm text-purple-700 font-medium">{envioSelecionados.length} selecionada(s)</span>
            <div className="flex items-center gap-2">
              <button onClick={enviarEmailsSelecionados} disabled={!!envioProcessando}
                className="bg-purple-600 text-white text-xs px-3 py-1.5 rounded-lg hover:bg-purple-700 font-medium disabled:opacity-50">
                {envioProcessando === "email" ? "Enviando e-mails..." : "✉️ Enviar e-mails"}
              </button>
              <button onClick={abrirWhatsAppSelecionados} disabled={!!envioProcessando}
                className="bg-green-600 text-white text-xs px-3 py-1.5 rounded-lg hover:bg-green-700 font-medium disabled:opacity-50">
                {envioProcessando === "whatsapp" ? "Abrindo..." : "📱 Abrir WhatsApp"}
              </button>
              <button onClick={cancelarSelecionadas} disabled={!!envioProcessando}
                className="bg-red-600 text-white text-xs px-3 py-1.5 rounded-lg hover:bg-red-700 font-medium disabled:opacity-50">
                {envioProcessando === "cancelar" ? "Cancelando..." : "❌ Cancelar"}
              </button>
              <button onClick={() => setEnvioSelecionados([])} disabled={!!envioProcessando} className="text-purple-600 text-xs hover:underline">Limpar seleção</button>
            </div>
          </div>
        )}

        {/* Lista */}
        <div className="flex-1 overflow-y-auto p-6">
          {loadingCobrancas ? (
            <div className="text-center py-10 text-gray-400">Carregando...</div>
          ) : cobrancas.length === 0 ? (
            <div className="text-center py-16">
              <div className="text-5xl mb-4">🏦</div>
              <p className="text-gray-500 font-medium">Nenhuma cobrança registrada</p>
              <p className="text-gray-400 text-sm mt-1">Clique em "+ Nova" para gerar a primeira cobrança</p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex justify-end">
                <button onClick={() => setEnvioSelecionados(cobrancas.map(c => c.id))} className="text-xs text-purple-600 hover:underline">
                  Selecionar todas ({cobrancas.length}) para envio
                </button>
              </div>
              {cobrancas.map(cob => (
                <div key={cob.id} onClick={() => abrirDetalhe(cob)} className="bg-white rounded-xl border border-gray-200 p-4 cursor-pointer hover:shadow-md transition-shadow">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3 flex-1 min-w-0">
                      <input
                        type="checkbox"
                        checked={envioSelecionados.includes(cob.id)}
                        onClick={e => e.stopPropagation()}
                        onChange={() => alternarEnvioSelecionado(cob.id)}
                        className="w-4 h-4 shrink-0"
                        title="Selecionar para envio em lote"
                      />
                      <div className="text-2xl">🧾</div>
                      <div className="flex-1 min-w-0">
                        {!clienteSelecionado && <div className="font-semibold text-gray-800 text-sm">{cob.clientes?.nome}</div>}
                        <div className="text-sm text-gray-700 font-medium">{cob.descricao}</div>
                        <div className="flex items-center gap-3 mt-1 text-xs text-gray-400">
                          <span>Venc: {formatarData(cob.vencimento)}</span>
                          {cob.codigo_solicitacao && <span>Inter: {cob.codigo_solicitacao.substring(0, 8)}...</span>}
                          {cob.profiles?.nome && <span>por {cob.profiles.nome}</span>}
                          {cob.clientes?.["email"] && (cob.email_enviado_em
                            ? <span className="text-indigo-600" title={`Enviado em ${new Date(cob.email_enviado_em).toLocaleString("pt-BR")}${cob.email_enviado_para ? ` para ${cob.email_enviado_para}` : ""}`}>✉️ e-mail enviado</span>
                            : ["gerada", "vencida"].includes(cob.status) && <span className="text-amber-600">✉️ e-mail não enviado</span>)}
                          {cob.status === "paga" && cob.paga_em && (
                            <span className="text-green-600">
                              Pago em {formatarData(cob.paga_em.slice(0, 10))} · {FORMA_PAGAMENTO_LABEL[cob.forma_pagamento] || FORMA_PAGAMENTO_LABEL.inter}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-2 shrink-0">
                      <div className="font-bold text-gray-800">{formatarValor(cob.valor)}</div>
                      <span className={`text-xs px-2 py-1 rounded-full font-medium ${STATUS_INFO[statusEfetivo(cob)]?.cor || "bg-gray-100 text-gray-600"}`}>
                        {STATUS_INFO[statusEfetivo(cob)]?.label || cob.status}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Modal */}
      {modalAberto && (
        <div className="fixed inset-0 bg-black bg-opacity-40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">

            {/* Modal Detalhe */}
            {modalTipo === "detalhe" && cobrancaAtual && (
              <div className="p-6">
                <div className="flex items-center justify-between mb-6">
                  <h2 className="text-xl font-bold text-gray-800">🧾 Detalhe da Cobrança</h2>
                  <button onClick={() => setModalAberto(false)} className="text-gray-400 hover:text-gray-600 text-2xl">×</button>
                </div>

                <div className="grid grid-cols-2 gap-4 mb-4">
                  <div><label className="text-xs text-gray-500 uppercase">Cliente</label><p className="font-medium mt-1">{cobrancaAtual.clientes?.nome}</p></div>
                  <div><label className="text-xs text-gray-500 uppercase">Status</label><p className="mt-1"><span className={`text-xs px-2 py-1 rounded-full font-medium ${STATUS_INFO[statusEfetivo(cobrancaAtual)]?.cor}`}>{STATUS_INFO[statusEfetivo(cobrancaAtual)]?.label}</span></p></div>
                  <div><label className="text-xs text-gray-500 uppercase">Valor</label><p className="font-bold text-lg text-gray-800 mt-1">{formatarValor(cobrancaAtual.valor)}</p></div>
                  <div><label className="text-xs text-gray-500 uppercase">Vencimento</label><p className="font-medium mt-1">{formatarData(cobrancaAtual.vencimento)}</p></div>
                  <div className="col-span-2"><label className="text-xs text-gray-500 uppercase">Descrição</label><p className="font-medium mt-1">{cobrancaAtual.descricao}</p></div>
                  {cobrancaAtual.status === "paga" && cobrancaAtual.paga_em && (
                    <>
                      <div><label className="text-xs text-gray-500 uppercase">Pago em</label><p className="font-medium mt-1 text-green-700">{formatarData(cobrancaAtual.paga_em.slice(0, 10))}</p></div>
                      <div><label className="text-xs text-gray-500 uppercase">Forma de pagamento</label><p className="font-medium mt-1">{FORMA_PAGAMENTO_LABEL[cobrancaAtual.forma_pagamento] || FORMA_PAGAMENTO_LABEL.inter}</p></div>
                    </>
                  )}
                </div>

                {/* Dados bancários */}
                {cobrancaAtual.codigo_solicitacao && (
                  <div className="space-y-3 border-t border-gray-100 pt-4">
                    {cobrancaAtual.pix_copia_cola && (
                      <div>
                        <label className="text-xs text-gray-500 uppercase">Pix Copia e Cola</label>
                        <div className="flex items-center gap-2 mt-1">
                          <input readOnly value={cobrancaAtual.pix_copia_cola} className="flex-1 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 text-xs font-mono" />
                          <button onClick={() => copiarTexto(cobrancaAtual.pix_copia_cola)} className="bg-green-500 text-white px-3 py-2 rounded-lg text-xs hover:bg-green-600">Copiar</button>
                        </div>
                      </div>
                    )}
                    {cobrancaAtual.linha_digitavel && (
                      <div>
                        <label className="text-xs text-gray-500 uppercase">Linha Digitável</label>
                        <div className="flex items-center gap-2 mt-1">
                          <input readOnly value={cobrancaAtual.linha_digitavel} className="flex-1 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 text-xs font-mono" />
                          <button onClick={() => copiarTexto(cobrancaAtual.linha_digitavel)} className="bg-blue-500 text-white px-3 py-2 rounded-lg text-xs hover:bg-blue-600">Copiar</button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Ações */}
                <div className="flex flex-wrap gap-2 mt-6 pt-4 border-t border-gray-100">
                  {cobrancaAtual.codigo_solicitacao && (
                    <button onClick={() => verBoleto(cobrancaAtual)} disabled={processando} className="bg-blue-600 text-white px-4 py-2 rounded-xl text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
                      🖨️ Ver boleto
                    </button>
                  )}
                  {["gerada", "vencida"].includes(cobrancaAtual.status) && (
                    <>
                      {/* "Copiar mensagem" não depende de telefone/e-mail
                          cadastrado — o Ronaldo pode colar em qualquer canal
                          por fora do sistema mesmo sem esses dados no
                          cadastro (pedido dele em 2026-09-26). */}
                      <button onClick={() => copiarMensagemWhatsApp(cobrancaAtual)} className="bg-green-500 text-white px-4 py-2 rounded-xl text-sm font-medium hover:bg-green-600">
                        📋 Copiar mensagem
                      </button>
                      {cobrancaAtual.clientes?.telefone ? (
                        <button onClick={() => abrirWhatsApp(cobrancaAtual)} className="bg-green-600 text-white px-4 py-2 rounded-xl text-sm font-medium hover:bg-green-700">
                          📱 Abrir WhatsApp
                        </button>
                      ) : (
                        // Antes o botão simplesmente sumia sem explicação
                        // quando o cliente não tinha telefone cadastrado —
                        // parecia um bug (reportado pelo Ronaldo em
                        // 2026-09-26: "esse boleto não apareceu pra eu
                        // copiar e enviar pelo WhatsApp"). Agora avisa o
                        // motivo real, com atalho direto pro cadastro.
                        <span className="text-xs text-gray-400 self-center" title="Cadastre o telefone deste cliente para abrir a conversa direto pelo sistema">
                          📱 Sem telefone cadastrado
                        </span>
                      )}
                      {cobrancaAtual.clientes?.["email"] ? (
                        <div className="flex flex-col items-start gap-0.5">
                          <button onClick={() => abrirEmail(cobrancaAtual)} disabled={processando}
                            className={cobrancaAtual.email_enviado_em
                              ? "border border-indigo-300 text-indigo-700 bg-indigo-50 px-4 py-2 rounded-xl text-sm font-medium hover:bg-indigo-100 disabled:opacity-50"
                              : "bg-indigo-600 text-white px-4 py-2 rounded-xl text-sm font-medium hover:bg-indigo-700 disabled:opacity-50"}>
                            {cobrancaAtual.email_enviado_em ? "🔁 Reenviar E-mail" : "✉️ Enviar E-mail"}
                          </button>
                          <span className={`text-[11px] ${cobrancaAtual.email_enviado_em ? "text-indigo-600" : "text-amber-600"}`}>
                            {cobrancaAtual.email_enviado_em
                              ? `Enviado em ${new Date(cobrancaAtual.email_enviado_em).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}${cobrancaAtual.email_enviado_via === "uol" ? " via UOL" : cobrancaAtual.email_enviado_via === "gmail" ? " via Gmail" : ""}${cobrancaAtual.email_enviado_para ? ` para ${cobrancaAtual.email_enviado_para}` : ""}`
                              : "E-mail ainda não enviado"}
                          </span>
                        </div>
                      ) : (
                        <span className="text-xs text-gray-400 self-center" title="Cadastre o e-mail deste cliente para enviar por e-mail">
                          ✉️ Sem e-mail cadastrado
                        </span>
                      )}
                    </>
                  )}
                  {cobrancaAtual.codigo_solicitacao && ["gerada", "vencida"].includes(cobrancaAtual.status) && (
                    <button onClick={() => atualizarStatus(cobrancaAtual)} disabled={processando} className="border border-gray-300 text-gray-600 px-4 py-2 rounded-xl text-sm hover:bg-gray-50 disabled:opacity-50">
                      🔄 Atualizar status
                    </button>
                  )}
                  {!cobrancaAtual.codigo_solicitacao && cobrancaAtual.status === "pendente" && (
                    <button onClick={() => tentarNovamenteCobranca(cobrancaAtual)} disabled={processando} className="bg-blue-600 text-white px-4 py-2 rounded-xl text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
                      🏦 {processando ? "Gerando..." : "Tentar novamente no Inter"}
                    </button>
                  )}
                  {STATUS_PENDENTES_DE_BAIXA.includes(cobrancaAtual.status) && (
                    <button onClick={() => abrirBaixaManual(cobrancaAtual)} disabled={processando} className="bg-green-600 text-white px-4 py-2 rounded-xl text-sm font-medium hover:bg-green-700 disabled:opacity-50">
                      💵 Dar baixa manual
                    </button>
                  )}
                  {cobrancaAtual.codigo_solicitacao && ["gerada", "vencida"].includes(cobrancaAtual.status) && (
                    <button onClick={() => cancelarCobranca(cobrancaAtual)} disabled={processando} className="border border-red-200 text-red-600 px-4 py-2 rounded-xl text-sm hover:bg-red-50 disabled:opacity-50">
                      ❌ Cancelar
                    </button>
                  )}
                  <button onClick={() => setModalAberto(false)} className="text-gray-400 px-4 py-2 rounded-xl text-sm hover:bg-gray-50">Fechar</button>
                </div>
                {erro && <p className="text-red-500 text-xs mt-3">{erro}</p>}
                {sucesso && <p className="text-green-600 text-xs mt-3">{sucesso}</p>}
              </div>
            )}

            {/* Modal Dar baixa manual */}
            {modalTipo === "baixa" && cobrancaAtual && (
              <div className="p-6">
                <div className="flex items-center justify-between mb-6">
                  <h2 className="text-xl font-bold text-gray-800">💵 Dar baixa manual</h2>
                  <button onClick={() => setModalAberto(false)} className="text-gray-400 hover:text-gray-600 text-2xl">×</button>
                </div>
                <p className="text-sm text-gray-500 mb-4">
                  {cobrancaAtual.clientes?.nome} — {formatarValor(cobrancaAtual.valor)}
                </p>
                <div className="space-y-4">
                  <div>
                    <label className="text-xs text-gray-500 uppercase">Data do pagamento</label>
                    <input
                      type="date"
                      value={baixaForm.dataPagamento}
                      onChange={e => setBaixaForm(f => ({ ...f, dataPagamento: e.target.value }))}
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm mt-1"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-gray-500 uppercase">Forma de pagamento</label>
                    <select
                      value={baixaForm.formaPagamento}
                      onChange={e => setBaixaForm(f => ({ ...f, formaPagamento: e.target.value }))}
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm mt-1"
                    >
                      <option value="dinheiro">Dinheiro</option>
                      <option value="pix_direto">Pix direto (fora do boleto)</option>
                      <option value="transferencia">Transferência</option>
                      <option value="outro">Outro</option>
                    </select>
                  </div>
                  {cobrancaAtual.codigo_solicitacao && (
                    <p className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-lg p-2">
                      Esta cobrança tem um boleto/Pix gerado no Inter — ao confirmar, ele será cancelado automaticamente no banco para não continuar aparecendo como vencido no DDA do cliente.
                    </p>
                  )}
                </div>
                <div className="flex gap-2 mt-6 pt-4 border-t border-gray-100">
                  <button
                    onClick={() => darBaixaManual(cobrancaAtual, baixaForm)}
                    disabled={processando || !baixaForm.dataPagamento}
                    className="bg-green-600 text-white px-4 py-2 rounded-xl text-sm font-medium hover:bg-green-700 disabled:opacity-50"
                  >
                    {processando ? "Processando..." : "Confirmar baixa"}
                  </button>
                  <button onClick={() => setModalAberto(false)} className="text-gray-400 px-4 py-2 rounded-xl text-sm hover:bg-gray-50">Cancelar</button>
                </div>
                {erro && <p className="text-red-500 text-xs mt-3">{erro}</p>}
              </div>
            )}

            {/* Modal Nova Cobrança */}
            {modalTipo === "nova" && (
              <div className="p-6">
                <div className="flex items-center justify-between mb-6">
                  <h2 className="text-xl font-bold text-gray-800">Nova Cobrança</h2>
                  <button onClick={() => setModalAberto(false)} className="text-gray-400 hover:text-gray-600 text-2xl">×</button>
                </div>

                <div className="space-y-4">
                  {/* Tipo */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Tipo</label>
                    <div className="grid grid-cols-2 gap-2">
                      {[["honorario","💰 Honorário Mensal"], ["avulsa","📄 Cobrança Avulsa"]].map(([val, label]) => (
                        <button key={val} onClick={() => setForm(f => ({ ...f, tipo: val }))}
                          className={`p-3 rounded-xl border-2 text-sm font-medium transition-all ${form.tipo === val ? "border-blue-500 bg-blue-50 text-blue-700" : "border-gray-200 text-gray-500 hover:border-gray-300"}`}>
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Cliente */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-sm font-medium text-gray-700">Cliente *</label>
                      {!mostrarNovoCliente && (
                        <button type="button" onClick={abrirNovoClienteRapido} className="text-xs text-blue-600 hover:text-blue-700 font-medium">
                          + Cadastrar novo cliente
                        </button>
                      )}
                    </div>
                    {!mostrarNovoCliente ? (
                      <>
                        <select value={form.cliente_id} onChange={e => onChangeCliente(e.target.value)}
                          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                          <option value="">Selecione o cliente...</option>
                          {clientes.map(c => <option key={c.id} value={c.id}>{c.nome}</option>)}
                        </select>
                        {clienteForm && (
                          <div className="mt-1 text-xs text-gray-400 flex gap-3">
                            {clienteForm.cnpj && <span>CNPJ: {clienteForm.cnpj}</span>}
                            {clienteForm["valor_honorario"] && <span>Honorário: {formatarValor(clienteForm["valor_honorario"])}</span>}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="border border-blue-200 bg-blue-50 rounded-xl p-3 space-y-2">
                        <input type="text" value={novoClienteForm.nome} onChange={e => setNovoClienteForm(f => ({ ...f, nome: e.target.value }))}
                          placeholder="Nome / Razão social *" autoFocus
                          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                        <div className="grid grid-cols-2 gap-2">
                          <input type="text" value={novoClienteForm.cnpj} onChange={e => setNovoClienteForm(f => ({ ...f, cnpj: e.target.value }))}
                            placeholder="CPF/CNPJ"
                            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                          <input type="text" value={novoClienteForm.telefone} onChange={e => setNovoClienteForm(f => ({ ...f, telefone: e.target.value }))}
                            placeholder="Telefone"
                            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <input type="number" step="0.01" value={novoClienteForm.valor_honorario} onChange={e => setNovoClienteForm(f => ({ ...f, valor_honorario: e.target.value }))}
                            placeholder="Honorário mensal (R$)"
                            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                          <input type="number" min="1" max="31" value={novoClienteForm.dia_vencimento} onChange={e => setNovoClienteForm(f => ({ ...f, dia_vencimento: e.target.value }))}
                            placeholder="Dia de vencimento"
                            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                        </div>
                        <input type="email" value={novoClienteForm.email} onChange={e => setNovoClienteForm(f => ({ ...f, email: e.target.value }))}
                          placeholder="E-mail"
                          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />

                        <p className="text-xs text-gray-500 font-medium pt-1">Endereço (usado na cobrança do Inter e na NFS-e)</p>
                        <input type="text" value={novoClienteForm.logradouro} onChange={e => setNovoClienteForm(f => ({ ...f, logradouro: e.target.value }))}
                          placeholder="Logradouro (rua/avenida)"
                          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                        <div className="grid grid-cols-3 gap-2">
                          <input type="text" value={novoClienteForm.numero_endereco} onChange={e => setNovoClienteForm(f => ({ ...f, numero_endereco: e.target.value }))}
                            placeholder="Número"
                            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                          <input type="text" value={novoClienteForm.complemento} onChange={e => setNovoClienteForm(f => ({ ...f, complemento: e.target.value }))}
                            placeholder="Complemento"
                            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                          <input type="text" value={novoClienteForm.bairro} onChange={e => setNovoClienteForm(f => ({ ...f, bairro: e.target.value }))}
                            placeholder="Bairro"
                            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <input type="text" value={novoClienteForm.cep} onChange={e => setNovoClienteForm(f => ({ ...f, cep: e.target.value }))}
                            placeholder="CEP"
                            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                          <input type="text" maxLength={2} value={novoClienteForm.uf} onChange={e => setNovoClienteForm(f => ({ ...f, uf: e.target.value.toUpperCase() }))}
                            placeholder="UF"
                            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                        </div>
                        <p className="text-xs text-gray-500">Cidade pré-marcada como Feira de Santana/BA. Se o cliente for de outra cidade, corrija depois em Clientes usando "Buscar automaticamente" (ou edite manualmente lá).</p>
                        <div className="flex gap-2 pt-1">
                          <button type="button" onClick={criarClienteRapido} disabled={criandoCliente}
                            className="bg-blue-600 text-white text-sm px-4 py-1.5 rounded-lg hover:bg-blue-700 font-medium disabled:opacity-50">
                            {criandoCliente ? "Salvando..." : "Salvar cliente"}
                          </button>
                          <button type="button" onClick={() => setMostrarNovoCliente(false)} className="text-sm text-gray-500 px-4 py-1.5 hover:text-gray-700">
                            Cancelar
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Descrição */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Descrição *</label>
                    <input type="text" value={form.descricao} onChange={e => setForm(f => ({ ...f, descricao: e.target.value }))}
                      placeholder="Ex: Honorários Contábeis — Junho/2026"
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>

                  {/* Valor e Vencimento */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Valor (R$) *</label>
                      <input type="number" step="0.01" value={form.valor} onChange={e => setForm(f => ({ ...f, valor: e.target.value }))}
                        placeholder="0,00"
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Vencimento *</label>
                      <input type="date" value={form.vencimento} onChange={e => setForm(f => ({ ...f, vencimento: e.target.value }))}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                  </div>

                  {/* Mês referência (honorário) */}
                  {form.tipo === "honorario" && (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Mês de referência</label>
                      <input type="month" value={form.mes_referencia} onChange={e => setForm(f => ({ ...f, mes_referencia: e.target.value }))}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                  )}

                  {/* Emitir NFS-e junto */}
                  <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                    <input type="checkbox" checked={form.emitir_nota} onChange={e => setForm(f => ({ ...f, emitir_nota: e.target.checked }))}
                      className="w-4 h-4 accent-blue-600" />
                    Emitir NFS-e junto (Emissor Nacional, produção — cliente precisa ter CNPJ e endereço cadastrados)
                  </label>

                  {erro && <p className="text-red-500 text-sm">{erro}</p>}
                </div>

                <div className="flex gap-3 mt-6 pt-4 border-t border-gray-100">
                  <button onClick={gerarCobranca} disabled={processando}
                    className="flex-1 bg-blue-600 text-white px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-blue-700 disabled:opacity-50 flex items-center justify-center gap-2">
                    {processando ? <><span className="animate-spin">⚙️</span> Gerando...</> : "🏦 Gerar no Banco Inter"}
                  </button>
                  <button onClick={() => setModalAberto(false)} className="text-gray-400 px-4 py-2.5 rounded-xl text-sm hover:bg-gray-50">Cancelar</button>
                </div>
              </div>
            )}
            {/* Modal Cobrança em Lote */}
            {modalTipo === "lote" && (
              <div className="p-6">
                <div className="flex items-center justify-between mb-6">
                  <h2 className="text-xl font-bold text-gray-800">📦 Cobranças em Lote</h2>
                  <button onClick={() => setModalAberto(false)} className="text-gray-400 hover:text-gray-600 text-2xl">×</button>
                </div>

                {loteResultados.length === 0 ? (
                  <>
                    <div className="grid grid-cols-2 gap-4 mb-4">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Vencimento</label>
                        <input type="date" value={loteVencimento} onChange={e => setLoteVencimento(e.target.value)}
                          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-500" />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Mês de referência</label>
                        <input type="month" value={loteMesReferencia} onChange={e => setLoteMesReferencia(e.target.value)}
                          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-500" />
                      </div>
                    </div>

                    <input
                      type="text"
                      placeholder="Buscar cliente..."
                      value={loteBusca}
                      onChange={e => setLoteBusca(e.target.value)}
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm mb-2 focus:outline-none focus:ring-2 focus:ring-purple-500"
                    />

                    <div className="flex items-center justify-between mb-2 text-xs text-gray-500">
                      <span>{loteSelecionados.length} cliente(s) selecionado(s)</span>
                      <div className="flex gap-3">
                        <button onClick={() => setLoteSelecionados(clientes.filter(c => c.ativo !== false && c["valor_honorario"] && c.nome.toLowerCase().includes(loteBusca.toLowerCase())).map(c => c.id))} className="text-purple-600 hover:underline">Selecionar todos</button>
                        <button onClick={() => setLoteSelecionados([])} className="text-gray-400 hover:underline">Limpar</button>
                      </div>
                    </div>

                    <div className="max-h-72 overflow-y-auto border border-gray-100 rounded-xl divide-y divide-gray-50">
                      {clientes
                        .filter(c => c.ativo !== false && c.nome.toLowerCase().includes(loteBusca.toLowerCase()))
                        .map(c => (
                          <label key={c.id} className={`flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-gray-50 ${!c["valor_honorario"] ? "opacity-50" : ""}`}>
                            <input
                              type="checkbox"
                              disabled={!c["valor_honorario"]}
                              checked={loteSelecionados.includes(c.id)}
                              onChange={() => alternarClienteLote(c.id)}
                              className="w-4 h-4"
                            />
                            <span className="flex-1 truncate">{c.nome}</span>
                            <span className="text-xs text-gray-400">
                              {c["valor_honorario"] ? formatarValor(c["valor_honorario"]) : "sem honorário"}
                            </span>
                          </label>
                        ))}
                    </div>

                    <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer mt-3">
                      <input type="checkbox" checked={loteEmitirNota} onChange={e => setLoteEmitirNota(e.target.checked)}
                        className="w-4 h-4 accent-purple-600" />
                      Emitir NFS-e junto (Emissor Nacional, produção — ~5s entre cada nota)
                    </label>

                    {erro && <p className="text-red-500 text-sm mt-3">{erro}</p>}

                    <div className="flex gap-3 mt-6 pt-4 border-t border-gray-100">
                      <button onClick={gerarCobrancasEmLote} disabled={loteProcessando || loteSelecionados.length === 0}
                        className="flex-1 bg-purple-600 text-white px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-purple-700 disabled:opacity-50 flex items-center justify-center gap-2">
                        {loteProcessando
                          ? <><span className="animate-spin">⚙️</span> Gerando {loteProgresso.atual}/{loteProgresso.total}...</>
                          : `🏦 Gerar ${loteSelecionados.length || ""} cobrança(s)`}
                      </button>
                      <button onClick={() => setModalAberto(false)} className="text-gray-400 px-4 py-2.5 rounded-xl text-sm hover:bg-gray-50">Cancelar</button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex items-center justify-between mb-4">
                      <p className="text-sm text-gray-600">
                        {loteResultados.filter(r => r.status === "ok").length} de {loteResultados.length} geradas com sucesso
                      </p>
                      <button onClick={enviarTodosEmailsLote} disabled={loteEnviandoEmails || !loteResultados.some(r => r.status === "ok" && r.cobranca.clientes?.["email"])}
                        className="bg-indigo-600 text-white px-3 py-1.5 rounded-lg text-xs font-medium hover:bg-indigo-700 disabled:opacity-50">
                        {loteEnviandoEmails ? "Enviando e-mails..." : "✉️ Enviar todos os e-mails"}
                      </button>
                    </div>

                    <div className="max-h-96 overflow-y-auto border border-gray-100 rounded-xl divide-y divide-gray-50">
                      {loteResultados.map((r, i) => (
                        <div key={i} className="flex items-center gap-2 px-3 py-2.5 text-sm">
                          <span className="flex-1 truncate">{r.cliente.nome}</span>
                          {r.status === "erro" ? (
                            <span className="text-xs text-red-500">❌ {r.mensagem}</span>
                          ) : (
                            <>
                              <span className="text-xs text-green-600 mr-1">✅ {formatarValor(r.cobranca.valor)}</span>
                              {r.notaFiscal?.numero && <span className="text-xs text-blue-600 mr-1" title={`Código de verificação: ${r.notaFiscal.codigoVerificacao}`}>📄 NFS-e {r.notaFiscal.numero}</span>}
                              {r.notaFiscal?.erro && <span className="text-xs text-red-500 mr-1" title={r.notaFiscal.erro}>📄 nota falhou</span>}
                              {r.emailEnviado === true && <span className="text-xs text-indigo-600">✉️ enviado</span>}
                              {r.emailEnviado === false && <span className="text-xs text-red-500" title={r.emailErro}>✉️ falhou</span>}
                              {r.cliente.telefone && (
                                <button onClick={() => abrirWhatsApp(r.cobranca)} className="bg-green-500 text-white px-2 py-1 rounded-lg text-xs hover:bg-green-600">📱</button>
                              )}
                              {r.cliente["email"] && (
                                <button onClick={() => abrirEmail(r.cobranca)} className="bg-indigo-600 text-white px-2 py-1 rounded-lg text-xs hover:bg-indigo-700 ml-1">✉️</button>
                              )}
                            </>
                          )}
                        </div>
                      ))}
                    </div>

                    <div className="flex gap-3 mt-6 pt-4 border-t border-gray-100">
                      <button onClick={() => setModalAberto(false)} className="flex-1 bg-gray-100 text-gray-700 px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-gray-200">Concluir</button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}





