// 0.23.0, ticket 01: o atendente em rascunho. O robô passa a atender outras pessoas (leads) SÓ nas conversas individuais
// que o dono marcou (wa_atender), seguindo a ficha que ele escreveu (wa_ficha, com o formulário do app). Sem ficha, o atendente não liga.
//
// O fluxo (cada conversa atendida começa em rascunho):
//  1. mensagem de texto da pessoa numa conversa marcada, depois de o robô ser ligado (e de a conversa ser marcada), não
//     antiga (mais de 24 h) → junção de 1,5 s → um turno do tipo "atendente" (conjunto FECHADO de ferramentas: só a conversa
//     atendida e a memória dela; ver robo.ts) → o texto final do turno é o texto proposto;
//  2. o rascunho vai à conversa do dono com ele mesmo (quem escreveu, um trecho da mensagem e o texto proposto) e termina com
//     "1 envia, 2 descarta, ou me diga o que mudar". O envio à pessoa é feito AQUI, pelo MCP, DEPOIS do turno, para o destino
//     fixo da conversa (o modelo nunca escolhe destino);
//  3. o dono responde (conversa-comigo.ts chama `aprovar` antes de qualquer modelo): "1" envia exatamente o texto mostrado
//     (com "digitando" e espera proporcional), "2" descarta (nenhum dos dois gasta turno), outro texto vira pedido de mudança e
//     gera um rascunho novo (esse sim gasta um turno);
//  4. o rascunho vale 12 h; mensagem nova da pessoa troca o rascunho aberto daquela conversa.
//
// 0.23.0, ticket 02: modo automático por conversa (o turno devolve a resposta com uma nota de certeza de 0 a 100 em tags; nota
// igual ou acima da régua responde direto ao lead, abaixo vira rascunho; saída fora do formato vale certeza 0), passagem ao dono
// (a conversa fica pausada, marcada, até o dono reativar, e ele recebe o resumo do lead) e dono escreveu na conversa atendida
// (o atendente fica quieto ali por 24 h e descarta o rascunho aberto).
//
// 0.23.0, ticket 03: desconhecidos, mídia e freios. Opção (desligada) de atender também quem não está nos contatos e escreveu
// primeiro (a conversa passa a constar como atendida, em rascunho); áudio do lead transcrito neste computador e tratado como texto
// (sem o modelo de transcrição, o dono é avisado e o áudio não é respondido); foto, documento, figurinha e o mais viram aviso ao
// dono, nunca resposta; no máximo N conversas novas atendidas por dia (acima, a conversa fica para o dono, com aviso); com alerta
// de restrição da conta, nada sai sozinho.
//
// Nada daqui guarda conteúdo no registro de ações: só tipo, resultado, motivo e o id público da conversa. Ficha, marcações e
// rascunhos ficam cifrados (atendente.enc).

import { randomBytes } from "node:crypto";
import type { Banco } from "./banco.ts";
import { dataIso } from "./apresentacao.ts";
import type { TipoMensagem } from "./banco.ts";
import { ehLid, formatarNumero, numeroDe } from "./jid.ts";
import type { PedidoDeTurno, ResultadoDoTurno } from "./robo.ts";
import type { DadosDoLeitor, OrigemDoGrupo } from "./leitor.ts";
import type { Sala } from "./sala.ts";
import type { DadosDasFichas } from "./fichas-do-robo.ts";
import type { DadosDosGrupos } from "./grupos-de-insight.ts";
import type { ExemploDeCalibracao } from "./destino.ts";
import type { AmostraDeCalibracao, MedidaDeCalibracao, RotuloDeCalibracao } from "./calibracao.ts";
import type { Citacao } from "./transporte.ts";
import type { MensagemObservada, Temporizador } from "./transporte.ts";

/** O rascunho vale até o dono responder ou por tanto tempo (padrão assumido, decisões 0.23.0). */
export const VALIDADE_DO_RASCUNHO_MS = 12 * 3_600_000;
/** Mensagem de lead mais velha que isto, quando chega, não dispara o atendente. */
export const IDADE_MAXIMA_DA_MENSAGEM_MS = 24 * 3_600_000;
/** Mensagens seguidas do lead com menos que isto entre si viram um turno só. */
export const JANELA_DO_LEAD_MS = 1_500;
/** Quantas mensagens da conversa vão ao turno como contexto. */
export const MENSAGENS_DE_CONTEXTO_DO_LEAD = 12;
const TAMANHO_POR_MENSAGEM = 1_000;
const TAMANHO_DO_TRECHO = 200;
const LIMITE_DO_TEXTO_AO_LEAD = 4_096;
const UM_MINUTO_MS = 60_000;
const MAXIMO_DE_IDS_VISTOS = 500;
const MAXIMO_DE_ENCERRADOS_LEMBRADOS = 200;
export const MAXIMO_DE_DESMARCADAS = 500;
const ARTIGO_DA_MIDIA: Partial<Record<TipoMensagem, string>> = {
  imagem: "uma foto",
  video: "um vídeo",
  documento: "um documento",
  figurinha: "uma figurinha",
  localizacao: "uma localização",
  contato: "um contato",
  enquete: "uma enquete",
};
/** Avisos ao dono sobre a mesma conversa (mídia, áudio que não deu) se juntam dentro desta janela. */
export const JANELA_DOS_AVISOS_DE_MIDIA_MS = 10 * 60_000;

/** Texto livre sem citação só é pedido de mudança até tanto tempo depois do rascunho (e se nada mais foi enviado na conversa comigo mesmo). */
export const JANELA_DA_MUDANCA_SEM_CITACAO_MS = 10 * 60_000;
/** O dono escreveu na conversa atendida: o atendente fica quieto ali por tanto tempo. */
export const QUIETUDE_APOS_O_DONO_MS = 24 * 3_600_000;
/** Revisão M1(c): freio por conversa (ou grupo da sala): no máximo tantos turnos nesta janela; acima, a conversa fica para o dono, com UM aviso. */
export const TURNOS_POR_CONVERSA_NA_JANELA = 6;
export const JANELA_DO_FREIO_DA_CONVERSA_MS = 10 * 60_000;
/** Revisão M1(e,f): aviso ao dono de falha, fila cheia ou freio: no máximo um por conversa e motivo nesta janela. */
export const JANELA_DOS_AVISOS_DE_FALHA_MS = 10 * 60_000;
/** Revisão M1(d): com tanto do limite de respostas do dia (ou menos) sobrando, nada sai sozinho (o "1" do dono continua). */
export const FRACAO_MINIMA_DO_LIMITE_PARA_AUTOMATICO = 0.2;
/** Revisão M5: transcrições de áudio de uma mesma conversa por dia. */
export const TRANSCRICOES_POR_CONVERSA_POR_DIA = 5;
/** A frase de passagem quando o modelo pede a passagem sem escrever uma. */
export const FRASE_DE_PASSAGEM_PADRAO = "Vou chamar uma pessoa para continuar com você por aqui. Já já te respondem.";

const FRASES_DO_ENCERRADO = {
  venceu: "Esse rascunho venceu (rascunho vale 12 horas) e eu o descartei. Nada foi enviado. Quando a pessoa escrever de novo, preparo outro.",
  trocado: "Esse rascunho foi trocado por um mais novo (a pessoa escreveu de novo). Nada foi enviado; responda ao rascunho mais novo.",
  resolvido: "Esse rascunho já foi resolvido (enviado ou descartado). Nada foi enviado de novo.",
  dono_escreveu: "Esse rascunho foi descartado porque você escreveu na conversa (o atendente fica quieto ali por 24 horas). Nada foi enviado.",
} as const;
type Encerramento = keyof typeof FRASES_DO_ENCERRADO;

export const FRASE_DO_RODAPE = "1 envia, 2 descarta, ou me diga o que mudar";
/** 0.24.0, ticket 01: o rodapé do rascunho que o robô propôs a pedido do dono (não há atendente para refazer o texto). */
export const FRASE_DO_RODAPE_DA_PROPOSTA = "1 envia, 2 descarta";
export const MAXIMO_DE_PROPOSTAS_ABERTAS = 10;
/** 0.25.1, ticket 05: rascunho aberto há mais que isto é "esquecido": o rascunho novo avisa que ele existe. */
export const IDADE_DO_RASCUNHO_ESQUECIDO_MS = 3_600_000;
/** 0.25.1, ticket 05: a mensagem exata que lista os rascunhos abertos (sem citação; não vai ao modelo). */
export function ePedidoDaListaDeRascunhos(texto: string): boolean {
  return /^rascunhos$/.test(texto.trim().toLowerCase().replace(/[\s.!?…]+$/u, ""));
}
const TAMANHO_DO_COMECO_NA_LISTA = 40;

/** O rascunho que o robô propôs a pedido do dono: para quem vai e o texto exato que o "1" envia. */
export function textoDaProposta(nome: string, texto: string, veioDe?: string): string {
  // 0.25.0: com o porteiro aceso no turno, o dono vê que a ideia pode ter vindo de conteúdo de fora.
  const origem = veioDe ? `veio de: conteúdo de fora (${veioDe})\n` : "";
  return `*Rascunho para ${nome}*\n(proposto por mim, a seu pedido; nada foi enviado ainda)\n${origem}\nProposta:\n${texto}\n\n${FRASE_DO_RODAPE_DA_PROPOSTA}`;
}

export const CAMPOS_DA_FICHA = ["dono", "vende", "apresentacao", "perguntas", "passar_ao_dono", "nunca_dizer", "tom"] as const;
export type CampoDaFicha = (typeof CAMPOS_DA_FICHA)[number];

/** A ficha do atendente (uma por instalação), escrita pelo dono. */
export interface Ficha extends Record<CampoDaFicha, string> {
  atualizada_em: number;
}

export const ROTULO_DOS_CAMPOS: Record<CampoDaFicha, string> = {
  dono: "Quem é o dono e o negócio",
  vende: "O que vende",
  apresentacao: "Como se apresenta",
  perguntas: "Perguntas de qualificação",
  passar_ao_dono: "Quando passar para o dono",
  nunca_dizer: "O que nunca dizer",
  tom: "Tom",
};

export type ModoDeAtendimento = "rascunho" | "automatico";
export const MODOS_DE_ATENDIMENTO = ["rascunho", "automatico"] as const;

export interface ConversaAtendida {
  /** A conversa guardada (jid do número). */
  chave: string;
  /** Quando o dono marcou (ms): mensagens de antes não disparam. */
  desde: number;
  /** "rascunho" (o dono aprova com "1") ou "automatico" (responde direto com certeza na régua; abaixo, rascunho). */
  modo: ModoDeAtendimento;
  /** O assistente já se apresentou a esta pessoa (a primeira resposta enviada). */
  apresentada?: boolean;
  /** O atendente parou de atender ali (passagem ao dono ou dono escreveu); só o dono reativa. Ticket 02. */
  pausada?: boolean;
  /** O dono escreveu na conversa: o atendente fica quieto até este instante (ms). Ticket 02. */
  quieta_ate?: number;
  /** Ticket 03: a conversa entrou sozinha pela opção de atender quem não está nos contatos (o dono não a marcou). */
  automarcada?: boolean;
  /** Ticket 03: quando o atendente começou a atender a conversa (ms): é o que conta como "conversa nova" do dia. */
  atendida_em?: number;
}

export interface Rascunho {
  id: string;
  /** A conversa atendida (chave). */
  conversa: string;
  /** O texto proposto, exatamente o que "1" envia. */
  texto: string;
  /** Um trecho da mensagem do lead (dado de terceiros, cifrado aqui). */
  trecho: string;
  criado_em: number;
  /** Os ids das mensagens que mostraram o rascunho ao dono (citar qualquer uma delas vale como "este rascunho"). */
  mostrado_ids: string[];
  /** Ticket 05: rascunho do leitor de grupos. `conversa` é o GRUPO, e o "1" responde nele citando a mensagem de `do_grupo`. */
  do_grupo?: OrigemDoGrupo;
  /**
   * 0.24.0, ticket 01: rascunho que o robô PRINCIPAL propôs (wa_propor_mensagem) a outra pessoa, a pedido do dono. `conversa` é o destino
   * (conversa individual ou grupo escolhido) e `grupo` diz qual dos dois. "1" envia exatamente o texto (sem citar); "2" descarta; não
   * é refeito pelo atendente nem trocado por mensagem de lead; vale 12 h como os outros.
   */
  proposta?: { grupo: boolean };
}

export interface DadosDoAtendente {
  ficha?: Ficha;
  conversas: ConversaAtendida[];
  rascunhos: Rascunho[];
  /** Ticket 03: as conversas novas que o atendente começou a atender no dia local `dia` (o limite por dia conta aqui). */
  novas?: { dia: string; conversas: string[] };
  /** Ticket 03: conversas que o dono desmarcou: a opção de desconhecidos não as traz de volta sozinha. */
  desmarcadas?: string[];
  /** Ticket 04: as salas de pedidos (grupos escolhidos, com pessoas autorizadas). Ficam aqui, cifradas, junto da ficha. */
  salas?: Sala[];
  /** Ticket 05: o leitor de grupos (até onde leu cada grupo, tarefas do dia e rascunhos esperando para sair). */
  leitor?: DadosDoLeitor;
  /** 0.26.0, ticket 02: as fichas de jeito (o arquivo de cada pessoa, a contagem da semana, a última geração e as esperas). */
  fichas?: DadosDasFichas;
  /** Revisão M5: quantos áudios de cada conversa o atendente já mandou transcrever no dia local `dia`. */
  transcricoes?: { dia: string; conversas: Record<string, number> };
  /** 0.26.0, ticket 04: os grupos de insight × trabalho (o modo que o dono escolheu, as marcas do resumo e a última leitura). */
  grupos?: DadosDosGrupos;
  /**
   * 0.30.0, ticket 02: os exemplos rotulados pelo dono ("não é comigo"), sem texto, para a calibração do ticket 05. Ticket 05: junto, a
   * amostra separada (só os ids), as respostas do dono (só os ids e o rótulo) e a última medida (só números e a data). Ver calibracao.ts.
   */
  calibracao?: { exemplos: ExemploDeCalibracao[]; amostra?: AmostraDeCalibracao; rotulos?: RotuloDeCalibracao[]; medida?: MedidaDeCalibracao };
}

/** O resultado de transcrever o áudio de um lead (o atendente nunca baixa o modelo sozinho). */
export type ResultadoDaTranscricao =
  | { ok: true; texto: string }
  | { ok: false; motivo: "sem_modelo" | "baixando_modelo" | "longo" | "limite_do_dia" | "formato" | "indisponivel" | "falhou" | "sem_audio"; frase: string };

/** O dia local (AAAA-MM-DD) de um instante em ms (o limite de conversas novas zera à meia-noite deste computador). */
export function diaDoLimite(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Restam poucas respostas no limite do dia (20% ou menos)? Então nada sai sozinho. */
export function restamPoucasRespostas(usadas: number, limite: number): boolean {
  return (limite - usadas) <= limite * FRACAO_MINIMA_DO_LIMITE_PARA_AUTOMATICO;
}

/** O envio já não valia na hora de sair da fila (o dono mandou parar, a conversa mudou): nada foi enviado e o resultado se descarta sem aviso. */
export class ErroDeEnvioDescartado extends Error {
  override name = "ErroDeEnvioDescartado";
}

/** Revisão M1(c): quantos turnos cada conversa pode gastar por janela. */
export class FreioPorConversa {
  readonly #turnos = new Map<string, number[]>();
  readonly limite: number;
  readonly janelaMs: number;
  constructor(limite = TURNOS_POR_CONVERSA_NA_JANELA, janelaMs = JANELA_DO_FREIO_DA_CONVERSA_MS) {
    this.limite = limite;
    this.janelaMs = janelaMs;
  }
  /** true = pode gastar mais um turno (e ele conta). */
  tentar(chave: string, agora: number): boolean {
    const dentro = (this.#turnos.get(chave) ?? []).filter((t) => agora - t < this.janelaMs);
    if (dentro.length >= this.limite) {
      this.#turnos.set(chave, dentro);
      return false;
    }
    dentro.push(agora);
    this.#turnos.set(chave, dentro);
    while (this.#turnos.size > 500) this.#turnos.delete(this.#turnos.keys().next().value!);
    return true;
  }
}

export const atendenteVazio = (): DadosDoAtendente => ({ conversas: [], rascunhos: [] });

/** A saída estruturada do turno do atendente, já lida. */
export interface SaidaDoAtendente {
  /** A saída trouxe a resposta no formato combinado. Sem isso, a certeza vale 0 e o texto bruto vira rascunho. */
  formatoOk: boolean;
  /** O texto para o lead (ou, na passagem, a frase de passagem; pode vir vazio). */
  resposta: string;
  /** De 0 a 100. Fora do formato, ou fora de 0 a 100, vale 0. */
  certeza: number;
  /** A ficha diz que é hora de passar ao dono, ou o lead pediu uma pessoa. */
  passar: boolean;
  /** Resumo do lead para o dono (só na passagem). */
  resumo: string;
}

const pegarTag = (texto: string, tag: string): string | undefined => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "i").exec(texto)?.[1]?.trim();

/**
 * Formato de saída do turno do atendente (tags, mais robustas que JSON para texto de WhatsApp com aspas e quebras de linha):
 *   <resposta>texto ao lead</resposta><certeza>0 a 100</certeza>  e, se for hora de passar, <passar>sim</passar><resumo>...</resumo>.
 * Tolerante com maiúsculas, espaços e texto em volta. Sem `<resposta>` com texto, a saída está fora do formato: certeza 0 e o
 * texto bruto (sem tags) segue como proposta, para o dono ver. Certeza que não é inteiro de 0 a 100 vale 0.
 */
export function lerSaidaDoAtendente(bruto: string): SaidaDoAtendente {
  const texto = bruto.trim();
  const resposta = pegarTag(texto, "resposta");
  const cru = pegarTag(texto, "certeza");
  const nota = cru !== undefined && /^\d{1,3}\s*%?$/.test(cru) ? Number.parseInt(cru, 10) : 0;
  const certeza = nota >= 0 && nota <= 100 ? nota : 0;
  const passar = /^sim\b/i.test(pegarTag(texto, "passar") ?? "");
  const resumo = pegarTag(texto, "resumo") ?? "";
  if (resposta === undefined || (resposta === "" && !passar)) {
    // Fora do formato. Se pediu passagem, a passagem vale (a frase padrão cobre o texto vazio); a certeza de quem não seguiu o formato é 0.
    if (passar) return { formatoOk: false, resposta: "", certeza: 0, passar: true, resumo };
    const limpo = texto.replace(/<\/?(?:resposta|certeza|passar|resumo)>/gi, "").trim();
    return { formatoOk: false, resposta: limpo, certeza: 0, passar: false, resumo: "" };
  }
  return { formatoOk: true, resposta, certeza, passar, resumo };
}

/** Texto da ficha do jeito que vai ao turno do atendente (do dono: instrução, não dado de terceiros). */
export function fichaEmTexto(f: Ficha): string {
  return CAMPOS_DA_FICHA.filter((c) => f[c].trim() !== "")
    .map((c) => `- ${ROTULO_DOS_CAMPOS[c]}: ${f[c]}`)
    .join("\n");
}

/** Cria ou muda a ficha: campos que não vêm ficam como estavam. Criar exige `dono` e `vende`. */
export function juntarFicha(atual: Ficha | undefined, campos: Partial<Record<CampoDaFicha, string>>, agora: number): Ficha {
  const base: Ficha = atual ? { ...atual } : { dono: "", vende: "", apresentacao: "", perguntas: "", passar_ao_dono: "", nunca_dizer: "", tom: "", atualizada_em: agora };
  for (const c of CAMPOS_DA_FICHA) {
    const v = campos[c];
    if (v !== undefined) base[c] = v.trim();
  }
  base.atualizada_em = agora;
  if (base.dono === "" || base.vende === "") {
    throw new Error("A ficha precisa, no mínimo, de `dono` (quem é o dono e o negócio) e `vende` (o que vende). Nada foi preparado.");
  }
  return base;
}

/** Espera de "digitando" proporcional ao tamanho do texto: de 2 a 12 s. */
export function esperaProporcionalMs(texto: string): number {
  return Math.min(12_000, 2_000 + 40 * [...texto].length);
}

/** O rascunho, como o dono o vê na conversa dele com ele mesmo. */
export function textoDoRascunho(nome: string, trecho: string, texto: string, nota?: string): string {
  return `*Rascunho para ${nome}*\nEscreveu: "${trecho}"\n${nota ? `(${nota})\n` : ""}\nProposta:\n${texto}\n\n${FRASE_DO_RODAPE}`;
}

const cortar = (t: string, n: number): string => {
  const limpo = t.replace(/\s+/g, " ").trim();
  return [...limpo].length > n ? `${[...limpo].slice(0, n - 1).join("")}…` : limpo;
};

/** O texto proposto ao lead começa se apresentando? Se o modelo não o fez na primeira resposta, o servidor garante. */
export function garantirApresentacao(texto: string, ficha: Ficha): string {
  if (/assistente virtual/i.test(texto)) return texto;
  const quem = cortar(ficha.dono, 120);
  return `Olá! Sou o assistente virtual de ${quem}.\n\n${texto}`;
}

/** O que o wa_estado mostra do atendente. */
export function estadoDoAtendente(banco: Banco, agora: number, robo: { ligado: boolean; regua?: number; limiteNovas?: number; desconhecidos?: boolean }): Record<string, unknown> {
  const d = banco.atendenteDoRobo();
  const abertos = d.rascunhos.filter((r) => agora - r.criado_em < VALIDADE_DO_RASCUNHO_MS);
  const novasHoje = d.novas?.dia === diaDoLimite(agora) ? d.novas.conversas.length : 0;
  return {
    ligado: d.ficha !== undefined && robo.ligado && (d.conversas.length > 0 || robo.desconhecidos === true),
    ficha: d.ficha !== undefined,
    ...(robo.regua !== undefined ? { regua_de_certeza: robo.regua } : {}),
    ...(robo.desconhecidos !== undefined ? { atender_desconhecidos: robo.desconhecidos } : {}),
    conversas_novas_hoje: { total: novasHoje, ...(robo.limiteNovas !== undefined ? { limite: robo.limiteNovas } : {}) },
    conversas_atendidas: d.conversas.map((c) => ({
      id: banco.idPublico(c.chave),
      modo: c.modo,
      pausada: c.pausada === true,
      ...(c.automarcada ? { entrou_pela_opcao_de_desconhecidos: true } : {}),
      ...(c.quieta_ate !== undefined && agora < c.quieta_ate ? { quieta_ate: dataIso(c.quieta_ate) } : {}),
    })),
    rascunhos_abertos: abertos.map((r) => ({ id: r.id, conversa: banco.idPublico(r.conversa), ...(r.do_grupo ? { origem: "leitor_de_grupos" } : r.proposta ? { origem: "proposta_do_robo" } : {}), criado_em: r.criado_em, vale_ate: r.criado_em + VALIDADE_DO_RASCUNHO_MS })),
  };
}

/**
 * 0.25.1, ticket 05: a linha que fecha o rascunho novo quando há outros abertos há mais de 1 h ("esquecidos"): N conta todos os
 * outros abertos (menos os de `exceto`, o que está sendo trocado). Sem esquecido, "" (nada muda no rascunho).
 */
export function linhaDosEsquecidos(banco: Banco, agora: number, exceto: readonly string[] = []): string {
  const outros = banco.atendenteDoRobo().rascunhos.filter((r) => !exceto.includes(r.id) && agora - r.criado_em < VALIDADE_DO_RASCUNHO_MS);
  if (!outros.some((r) => agora - r.criado_em > IDADE_DO_RASCUNHO_ESQUECIDO_MS)) return "";
  const n = outros.length;
  return `\n\n(há mais ${n} ${n === 1 ? "rascunho aberto" : "rascunhos abertos"}; 'rascunhos' lista todos)`;
}

/** 0.25.1, ticket 05: de onde veio o rascunho, como o dono lê na lista. */
function origemDoRascunho(r: Rascunho): string {
  return r.proposta ? "proposto pelo robô" : r.do_grupo ? "do leitor de grupos" : "do atendente";
}

/** 0.25.1, ticket 05: há quanto tempo, curto ("há 12 min", "há 4 h"). */
function haQuantoTempo(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "agora há pouco";
  if (min < 60) return `há ${min} min`;
  return `há ${Math.floor(min / 60)} h`;
}

/**
 * 0.25.1, ticket 05: a lista dos rascunhos abertos, mais velho primeiro: para quem, de onde veio, há quanto tempo e só o começo do texto.
 * Sem numeração (um "1" depois dela não pode parecer escolha de item).
 */
export function textoDaListaDeRascunhos(banco: Banco, agora: number): string {
  const abertos = banco
    .atendenteDoRobo()
    .rascunhos.filter((r) => agora - r.criado_em < VALIDADE_DO_RASCUNHO_MS)
    .sort((a, b) => a.criado_em - b.criado_em);
  if (abertos.length === 0) return "Não há rascunhos abertos.";
  const linhas = abertos.map((r) => `• Para ${nomeDoDestino(banco, r)}, ${origemDoRascunho(r)}, ${haQuantoTempo(agora - r.criado_em)}: "${cortar(r.texto, TAMANHO_DO_COMECO_NA_LISTA)}"`);
  const n = abertos.length;
  return `*${n === 1 ? "1 rascunho aberto" : `${n} rascunhos abertos`}* (nada foi enviado)\n${linhas.join("\n")}\n\nPara enviar ou descartar um deles, responda citando a mensagem do rascunho: 1 envia, 2 descarta.`;
}

/** Para quem vai o rascunho, como o dono lê: a pessoa (lead) ou o grupo (rascunho do leitor). */
export function nomeDoDestino(banco: Banco, r: Rascunho): string {
  if (r.proposta) return r.proposta.grupo ? `o grupo ${banco.cacheDeGrupos()?.grupos[r.conversa]?.nome ?? banco.nomeConhecido(r.conversa) ?? "(grupo sem nome)"}` : nomeDoLead(banco, r.conversa);
  if (!r.do_grupo) return nomeDoLead(banco, r.conversa);
  return `o grupo ${banco.cacheDeGrupos()?.grupos[r.conversa]?.nome ?? banco.nomeConhecido(r.conversa) ?? "(grupo sem nome)"}`;
}

/** Quem é o lead, para o dono: o nome que se conhece ou o número. */
export function nomeDoLead(banco: Banco, chave: string): string {
  return banco.nomeConhecido(chave) ?? formatarNumero(numeroDe(chave));
}

export type MotivoDaRecusaDoAtendente =
  | "grupo"
  | "nao_marcada"
  | "robo_desligado"
  | "antes_de_ligar"
  | "antes_de_marcar"
  | "antiga"
  | "sem_ficha"
  | "pausada"
  | "quieta"
  | "so_texto"
  | "fila_cheia"
  | "limite_do_dia"
  | "contato_salvo"
  | "ja_conversavam"
  | "desmarcada"
  | "sem_numero"
  | "freio"
  | "limite_de_audios";

export interface DependenciasDoAtendente {
  ehDono: () => boolean;
  banco: () => Promise<Banco>;
  /** Quando o robô foi ligado (ms), ou undefined se está desligado. */
  ligadoEm: () => Promise<number | undefined>;
  /** A fila está cheia para o atendente (teto de terceiros da fila do motor, revisão M1a). */
  filaCheia: () => boolean;
  /** Revisão M1(d): o limite de respostas por dia (campo da extensão). */
  limiteDeRespostas: () => number;
  /** A régua de certeza (campo da extensão, 1 a 100). */
  regua: () => number;
  /** Ticket 03: a opção (campo da extensão, desligada) de atender quem não está nos contatos e escreveu primeiro. */
  atenderDesconhecidos: () => boolean;
  /** Ticket 03: quantas conversas novas por dia (campo da extensão, 0 a 30). */
  limiteNovas: () => number;
  /** Ticket 03: transcreve neste computador o áudio guardado (sem formulário e sem baixar o modelo). Nunca lança. */
  transcrever: (chave: string, id: string) => Promise<ResultadoDaTranscricao>;
  rodar: (pedido: PedidoDeTurno) => Promise<ResultadoDoTurno>;
  /**
   * Manda ao dono, na conversa dele com ele mesmo (sem formulário: o destino é o dono). Devolve os ids enviados. `rascunho`: a mensagem
   * mostra rascunho (ou a lista deles) e conta como a última mensagem do robô para o "1" sem citação (0.25.1, ticket 05).
   */
  enviarAoDono: (texto: string, o?: { rascunho?: boolean }) => Promise<{ ids: string[] }>;
  /** Manda à pessoa da conversa atendida (destino fixo: a chave), com "digitando" e espera. Confere as travas e lança com a frase se não puder. */
  enviarAoLead: (chave: string, texto: string, o?: { aindaVale?: () => boolean; automatico?: boolean }) => Promise<{ id: string }>;
  /** Ticket 05: responde no GRUPO lido, citando a mensagem (o "1" de um rascunho do leitor). Pelo mesmo caminho e freios do envio a terceiros. Lança com a frase se não puder. */
  enviarNoGrupo: (grupo: string, texto: string, citar: Citacao) => Promise<{ id: string }>;
  /** 0.24.0, ticket 01: o "1" de uma proposta do robô principal: manda o texto, sem citar, pela mesma fila e travas dos envios a terceiros. Lança com a frase se não puder. */
  enviarProposta: (chave: string, texto: string) => Promise<{ id: string }>;
  /** Ticket 05: o leitor refaz o texto de um rascunho do grupo (pedido de mudança do dono). Nunca lança. */
  refazerDoLeitor: (r: Rascunho, pedido: string) => Promise<{ ok: true; texto: string } | { ok: false; frase: string; silencioso?: boolean }>;
  /** O id é de uma mensagem nossa? Só para rotular o contexto. */
  foiEnviadaPorNos: (id: string) => boolean;
  /** 0.24.0, ticket 03: o id é de uma fala do robô da conversa (resposta do modelo ao dono), e não de um aviso do fluxo de rascunho? */
  foiFalaDoRobo?: (id: string) => boolean;
  /**
   * 0.25.1, ticket 05: a última mensagem do robô na conversa comigo mesmo, entre as falas do robô (resposta do modelo) e as que mostram
   * rascunho (`rascunho`: true). Só na memória: undefined quando não se sabe (reinício).
   */
  ultimaDoRobo?: () => { ids: readonly string[]; rascunho: boolean } | undefined;
  /** 0.28.0, ticket 02: um rascunho para a conversa foi criado (pede a ficha da pessoa, sem esperar). Nunca lança. */
  rascunhoCriado?: (banco: Banco, conversa: string) => void;
  registrar: (evento: Record<string, unknown>) => void;
  agora: () => number;
  opcoes?: { janelaMs?: number; temporizador?: Pick<Temporizador, "setTimeout" | "clearTimeout"> };
}

type Lead = MensagemObservada & { chave: string; texto: string; /** O texto é a transcrição automática de um áudio. */ audio?: boolean };

interface Lote {
  mensagens: Lead[];
  timer: { unref?(): unknown } | undefined;
  pronto: Promise<void>;
  resolver: () => void;
}

export class Atendente {
  readonly #d: DependenciasDoAtendente;
  readonly #vistas = new Set<string>();
  readonly #ultimaRecusa = new Map<MotivoDaRecusaDoAtendente, number>();
  readonly #lotes = new Map<string, Lote>();
  /** Rascunhos que estão sendo enviados ou mudados agora (um segundo "1" não envia de novo). */
  readonly #emCurso = new Set<string>();
  /** Os ids de mensagens de rascunhos que já não valem: citar um deles diz por quê (em vez de ir ao modelo, e sem enviar nada). */
  readonly #encerrados = new Map<string, Encerramento>();
  /** Sobe a cada mensagem aceita do lead: o turno que nasceu antes de uma mensagem mais nova não responde direto. */
  readonly #geracao = new Map<string, number>();
  /** Avisos ao dono sobre mídia e áudio, por conversa e tipo de aviso (um por janela). */
  readonly #avisosDeMidia = new Map<string, number>();
  /** Avisos de "passou do limite do dia": um por conversa e dia. */
  readonly #avisosDoLimite = new Set<string>();
  /** Revisão M1(b): por conversa, o turno que está na fila ou rodando e as mensagens que chegaram enquanto isso (viram UM turno seguinte). */
  readonly #emTurno = new Map<string, { espera?: { mensagens: Lead[]; pronto: Promise<void>; resolver: () => void } }>();
  readonly #freio = new FreioPorConversa();
  /** Revisão M1(c,e,f): último aviso ao dono por conversa e motivo. */
  readonly #avisosPorMotivo = new Map<string, number>();
  readonly #janelaMs: number;
  readonly #temporizador: Pick<Temporizador, "setTimeout" | "clearTimeout">;
  #encerrado = false;

  constructor(dependencias: DependenciasDoAtendente) {
    this.#d = dependencias;
    this.#janelaMs = dependencias.opcoes?.janelaMs ?? JANELA_DO_LEAD_MS;
    this.#temporizador = dependencias.opcoes?.temporizador ?? { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (x) => clearTimeout(x as ReturnType<typeof setTimeout>) };
  }

  encerrar(): void {
    this.#encerrado = true;
    for (const l of this.#lotes.values()) {
      if (l.timer) this.#temporizador.clearTimeout(l.timer);
      l.resolver();
    }
    this.#lotes.clear();
  }

  /**
   * Vê uma mensagem ao vivo. Só interessa mensagem de OUTRA pessoa numa conversa individual marcada para atender; grupo, eco
   * e o que o dono escreveu nunca disparam o atendente. Devolve a promessa do turno (para os testes esperarem), ou undefined.
   */
  ver(m: MensagemObservada): Promise<void> | undefined {
    if (this.#encerrado || !this.#d.ehDono()) return undefined;
    if (m.grupo) return void this.#recusar("grupo");
    // O dono escreveu na conversa atendida (do celular ou do computador, sem ser eco nosso): o atendente fica quieto ali por 24 h.
    if (m.de_mim && !m.eco && !m.na_conversa_comigo && m.chave !== undefined) {
      if (this.#vistas.has(m.id)) return undefined;
      this.#vistas.add(m.id);
      return this.#donoEscreveu(m as MensagemObservada & { chave: string });
    }
    if (m.de_mim || m.eco || m.na_conversa_comigo || m.chave === undefined) return undefined;
    if (this.#vistas.has(m.id)) return undefined; // a mesma mensagem chegando de novo (notify e append)
    this.#vistas.add(m.id);
    while (this.#vistas.size > MAXIMO_DE_IDS_VISTOS) this.#vistas.delete(this.#vistas.values().next().value!);
    return this.#aceitar(m as MensagemObservada & { chave: string });
  }

  async #donoEscreveu(m: MensagemObservada & { chave: string }): Promise<void> {
    try {
      const banco = await this.#d.banco();
      const conversa = banco.atendenteDoRobo().conversas.find((c) => c.chave === m.chave);
      if (!conversa) return;
      const agora = this.#d.agora();
      // Mensagem de antes da marcação ou velha (histórico que o celular manda) não conta como "o dono assumiu agora".
      if (m.ts < Math.floor(conversa.desde / 1000) * 1000 || agora - m.ts > IDADE_MAXIMA_DA_MENSAGEM_MS) return;
      banco.mudarAtendenteDoRobo((d) => {
        const c = d.conversas.find((x) => x.chave === m.chave);
        if (c) c.quieta_ate = agora + QUIETUDE_APOS_O_DONO_MS;
      });
      const lote = this.#lotes.get(m.chave);
      if (lote) {
        // O que o lead escreveu e ainda esperava a junção não vira turno: o dono assumiu.
        this.#lotes.delete(m.chave);
        if (lote.timer) this.#temporizador.clearTimeout(lote.timer);
        lote.resolver();
      }
      const tirados = this.#tirarRascunhosDe(banco, m.chave, "dono_escreveu", "dono_escreveu");
      this.#d.registrar({ evento: "atendente_quieta", conversa: banco.idPublico(m.chave), rascunhos_descartados: tirados });
    } catch {
      this.#d.registrar({ evento: "atendente_erro", etapa: "dono_escreveu" });
    }
  }

  #quietaAgora(c: ConversaAtendida | undefined): boolean {
    return c?.quieta_ate !== undefined && this.#d.agora() < c.quieta_ate;
  }

  async #aceitar(m: MensagemObservada & { chave: string }): Promise<void> {
    try {
      const banco = await this.#d.banco();
      const desconhecidosLigado = this.#d.atenderDesconhecidos();
      if (!banco.atendenteDoRobo().conversas.some((c) => c.chave === m.chave) && !desconhecidosLigado) return this.#recusar("nao_marcada");
      const ligadoEm = await this.#d.ligadoEm();
      const dados = banco.atendenteDoRobo();
      const conversa = dados.conversas.find((c) => c.chave === m.chave);
      if (ligadoEm === undefined) return this.#recusar("robo_desligado");
      // O horário da mensagem tem precisão de segundo: vale a mensagem do mesmo segundo em que o robô foi ligado (ou a conversa marcada).
      if (m.ts < Math.floor(ligadoEm / 1000) * 1000) return this.#recusar("antes_de_ligar");
      if (conversa && m.ts < Math.floor(conversa.desde / 1000) * 1000) return this.#recusar("antes_de_marcar");
      if (this.#d.agora() - m.ts > IDADE_MAXIMA_DA_MENSAGEM_MS) return this.#recusar("antiga");
      if (!dados.ficha) return this.#recusar("sem_ficha");
      if (!conversa) {
        // Quem não está marcada: só entra pela opção, e só quem não está nos contatos e escreveu primeiro.
        const motivo = this.#motivoDeNaoSerDesconhecido(banco, m, ligadoEm, dados);
        if (motivo) return this.#recusar(motivo);
      } else {
        if (conversa.pausada) return this.#recusar("pausada");
        if (this.#quietaAgora(conversa)) return this.#recusar("quieta");
      }
      const tipo = m.tipo ?? "texto";
      let texto: string;
      let audio = false;
      if (tipo === "texto") {
        if (m.texto === undefined) return this.#recusar("so_texto");
        texto = m.texto;
      } else if (tipo === "audio" || tipo === "nota_de_voz") {
        // Revisão M5: o limite de conversas novas é conferido ANTES de gastar o computador do dono com a transcrição (sem contar nada
        // ainda), e uma mesma conversa não manda transcrever mais que 5 áudios por dia.
        if (!(await this.#haVagaNoLimite(banco, m))) return;
        if (!(await this.#reservarTranscricao(banco, m))) return;
        const transcrito = await this.#transcreverOAudio(banco, m, conversa === undefined);
        if (transcrito === undefined) return;
        // O estado pode ter mudado durante a transcrição (o dono desmarcou, pausou ou escreveu na conversa).
        const agora = banco.atendenteDoRobo().conversas.find((c) => c.chave === m.chave);
        if (conversa && (!agora || agora.pausada || this.#quietaAgora(agora))) return this.#recusar(!agora ? "nao_marcada" : agora.pausada ? "pausada" : "quieta");
        texto = transcrito;
        audio = true;
      } else {
        // Foto, vídeo, documento, figurinha, localização, contato, enquete: o atendente não abre e nunca responde sozinho.
        return await this.#avisarMidia(banco, m, tipo, conversa === undefined);
      }
      // Conversa nova do dia: conta no limite (e a que entra pela opção é marcada agora). Acima do limite, fica para o dono.
      if (!(await this.#admitir(banco, m))) return;
      // Mensagem nova da pessoa troca o rascunho aberto daquela conversa (o "1" não envia mais o texto velho).
      this.#tirarRascunhosDe(banco, m.chave, "troca_pelo_lead");
      this.#geracao.set(m.chave, (this.#geracao.get(m.chave) ?? 0) + 1);
      return await this.#juntar({ ...(m as Lead), texto, ...(audio ? { audio: true } : {}) });
    } catch {
      this.#d.registrar({ evento: "atendente_erro", etapa: "aceitar" });
    }
  }

  /**
   * A conversa não marcada pode entrar pela opção? Só se ela é de um número (não um LID sem número conhecido), o dono não a
   * desmarcou, não está na agenda do dono, o dono nunca escreveu ali e nada dela foi guardado de antes de o robô ser ligado.
   */
  #motivoDeNaoSerDesconhecido(banco: Banco, m: MensagemObservada & { chave: string }, ligadoEm: number, dados: DadosDoAtendente): MotivoDaRecusaDoAtendente | undefined {
    if (ehLid(m.chave)) return "sem_numero";
    if (dados.desmarcadas?.includes(m.chave)) return "desmarcada";
    const origem = banco.origemDoNomeConhecido(m.chave);
    if (origem !== undefined && origem !== "publico") return "contato_salvo";
    const piso = Math.floor(ligadoEm / 1000) * 1000;
    if (banco.lerMensagens(m.chave).some((x) => x.de_mim || x.ts < piso)) return "ja_conversavam";
    return undefined;
  }

  /**
   * Primeira vez que o atendente atende esta conversa hoje? Então ela é "nova": confere o limite do dia, entra na conta e (se veio
   * pela opção de desconhecidos) é marcada, em rascunho. Passou do limite: nada é marcado nem gasto, a conversa fica para o dono e
   * ele é avisado (uma vez por conversa e dia). Conversa que já era atendida segue sem contar.
   */
  async #admitir(banco: Banco, m: MensagemObservada & { chave: string }): Promise<boolean> {
    const agora = this.#d.agora();
    const hoje = diaDoLimite(agora);
    const limite = this.#d.limiteNovas();
    const antes = banco.atendenteDoRobo().conversas.some((c) => c.chave === m.chave);
    const r = banco.mudarAtendenteDoRobo((d): "ok" | "limite" | "sumiu" => {
      let c = d.conversas.find((x) => x.chave === m.chave);
      if (antes && !c) return "sumiu"; // o dono desmarcou durante a transcrição
      if (c && (c.atendida_em !== undefined || c.apresentada === true)) {
        c.atendida_em ??= agora; // conversa de antes do limite (já apresentada): não é nova
        return "ok";
      }
      if (!d.novas || d.novas.dia !== hoje) d.novas = { dia: hoje, conversas: [] };
      if (d.novas.conversas.length >= limite) return "limite";
      d.novas.conversas.push(m.chave);
      if (!c) {
        c = { chave: m.chave, desde: m.ts, modo: "rascunho", automarcada: true };
        d.conversas.push(c);
        d.desmarcadas = (d.desmarcadas ?? []).filter((x) => x !== m.chave);
      }
      c.atendida_em = agora;
      return "ok";
    });
    if (r === "sumiu") {
      this.#recusar("nao_marcada");
      return false;
    }
    if (r === "limite") {
      this.#recusar("limite_do_dia");
      await this.#avisarLimite(banco, m.chave, hoje, limite);
      return false;
    }
    if (!antes) this.#d.registrar({ evento: "atendente_automarcada", conversa: banco.idPublico(m.chave) });
    return true;
  }

  /** Revisão M5: conversa nova acima do limite do dia? Só olha (nada é contado); acima, recusa e avisa o dono, como o #admitir. */
  async #haVagaNoLimite(banco: Banco, m: MensagemObservada & { chave: string }): Promise<boolean> {
    const dados = banco.atendenteDoRobo();
    const c = dados.conversas.find((x) => x.chave === m.chave);
    if (c && (c.atendida_em !== undefined || c.apresentada === true)) return true;
    const hoje = diaDoLimite(this.#d.agora());
    const usadas = dados.novas?.dia === hoje ? dados.novas.conversas.length : 0;
    const limite = this.#d.limiteNovas();
    if (usadas < limite) return true;
    this.#recusar("limite_do_dia");
    await this.#avisarLimite(banco, m.chave, hoje, limite);
    return false;
  }

  /** Revisão M5: reserva uma das 5 transcrições da conversa no dia. Acima, o áudio fica para o dono, com UM aviso por janela. */
  async #reservarTranscricao(banco: Banco, m: MensagemObservada & { chave: string }): Promise<boolean> {
    const hoje = diaDoLimite(this.#d.agora());
    const coube = banco.mudarAtendenteDoRobo((d) => {
      if (!d.transcricoes || d.transcricoes.dia !== hoje) d.transcricoes = { dia: hoje, conversas: {} };
      const n = d.transcricoes.conversas[m.chave] ?? 0;
      if (n >= TRANSCRICOES_POR_CONVERSA_POR_DIA) return false;
      d.transcricoes.conversas[m.chave] = n + 1;
      return true;
    });
    if (coube) return true;
    this.#recusar("limite_de_audios");
    this.#d.registrar({ evento: "atendente_audio", resultado: "limite_da_conversa", conversa: banco.idPublico(m.chave) });
    if (this.#podeAvisar(m.chave, "audio")) {
      await this.#avisar(`*${nomeDoLead(banco, m.chave)}* já mandou ${TRANSCRICOES_POR_CONVERSA_POR_DIA} áudios hoje e não transcrevo mais nenhum dessa conversa até amanhã. Ouça e responda você mesmo.`);
    }
    return false;
  }

  async #avisarLimite(banco: Banco, chave: string, hoje: string, limite: number): Promise<void> {
    const k = `${hoje}|${chave}`;
    if (this.#avisosDoLimite.has(k)) return;
    this.#avisosDoLimite.add(k);
    if (this.#avisosDoLimite.size > 1_000) this.#avisosDoLimite.delete(this.#avisosDoLimite.values().next().value!);
    await this.#avisar(
      `Atingi o limite de ${limite} ${limite === 1 ? "conversa nova" : "conversas novas"} atendidas por dia. ${nomeDoLead(banco, chave)} escreveu e ficou para você: veja a conversa e responda você mesmo. O limite volta amanhã (e você muda no campo da extensão).`,
    );
  }

  /** Um aviso ao dono por conversa e tipo dentro da janela. true = pode avisar agora. */
  #podeAvisar(chave: string, tipo: "midia" | "audio"): boolean {
    const agora = this.#d.agora();
    const k = `${chave}|${tipo}`;
    const ultimo = this.#avisosDeMidia.get(k);
    if (ultimo !== undefined && agora - ultimo < JANELA_DOS_AVISOS_DE_MIDIA_MS) return false;
    this.#avisosDeMidia.set(k, agora);
    while (this.#avisosDeMidia.size > 500) this.#avisosDeMidia.delete(this.#avisosDeMidia.keys().next().value!);
    return true;
  }

  /** Mídia que não é áudio: o atendente não abre nem responde; avisa o dono (sem o conteúdo, nem legenda, nem nome de arquivo). */
  async #avisarMidia(banco: Banco, m: MensagemObservada & { chave: string }, tipo: TipoMensagem, desconhecido: boolean): Promise<void> {
    const avisar = this.#podeAvisar(m.chave, "midia");
    this.#d.registrar({ evento: "atendente_midia", tipo, conversa: banco.idPublico(m.chave), avisado: avisar });
    if (!avisar) return;
    const nome = nomeDoLead(banco, m.chave);
    await this.#avisar(
      `*${nome}* mandou ${ARTIGO_DA_MIDIA[tipo] ?? "uma mídia"}${desconhecido ? " (fora dos seus contatos)" : ""}. Não abri e não respondi: o atendente nunca responde sozinho a isso. Veja na conversa e responda você mesmo.`,
    );
  }

  /** O áudio do lead, transcrito neste computador. Sem o modelo (ou se não deu), avisa o dono e devolve undefined: o áudio não é respondido. */
  async #transcreverOAudio(banco: Banco, m: MensagemObservada & { chave: string }, desconhecido: boolean): Promise<string | undefined> {
    const r = await this.#d.transcrever(m.chave, m.id);
    const id = banco.idPublico(m.chave);
    if (r.ok) {
      this.#d.registrar({ evento: "atendente_audio", resultado: "transcrito", conversa: id });
      return r.texto;
    }
    this.#d.registrar({ evento: "atendente_audio", resultado: r.motivo, conversa: id });
    if (!this.#podeAvisar(m.chave, "audio")) return undefined;
    const nome = nomeDoLead(banco, m.chave);
    const fora = desconhecido ? " (fora dos seus contatos)" : "";
    if (r.motivo === "sem_modelo" || r.motivo === "baixando_modelo") {
      await this.#avisar(
        `*${nome}* mandou um áudio${fora}, mas ${r.frase}: não respondi. ` +
          (r.motivo === "sem_modelo"
            ? "Peça ao Claude no computador para transcrever um áudio (wa_transcrever): ele pede o seu sim no formulário do app para baixar o modelo (190 MB, uma vez só). Depois disso, os áudios passam a ser respondidos em texto. Eu nunca baixo sozinho."
            : "Quando terminar, os áudios passam a ser respondidos em texto.") +
          " Por enquanto, ouça e responda você mesmo.",
      );
    } else {
      await this.#avisar(`Não consegui transcrever o áudio de *${nome}*${fora}: ${r.frase}. Não respondi; ouça e responda você mesmo.`);
    }
    return undefined;
  }

  #juntar(m: Lead): Promise<void> {
    if (this.#janelaMs <= 0) return this.#disparar(m.chave, [m]);
    let lote = this.#lotes.get(m.chave);
    if (lote) {
      lote.mensagens.push(m);
    } else {
      let resolver!: () => void;
      const pronto = new Promise<void>((r) => (resolver = r));
      lote = { mensagens: [m], timer: undefined, pronto, resolver };
      this.#lotes.set(m.chave, lote);
    }
    if (lote.timer) this.#temporizador.clearTimeout(lote.timer);
    lote.timer = this.#temporizador.setTimeout(() => this.#fecharLote(m.chave), this.#janelaMs);
    lote.timer.unref?.();
    return lote.pronto;
  }

  #fecharLote(chave: string): void {
    const lote = this.#lotes.get(chave);
    if (!lote) return;
    this.#lotes.delete(chave);
    if (lote.timer) this.#temporizador.clearTimeout(lote.timer);
    void this.#disparar(chave, lote.mensagens).finally(lote.resolver);
  }

  #lembrar(r: Rascunho, como: Encerramento): void {
    for (const mid of r.mostrado_ids) this.#encerrados.set(mid, como);
    while (this.#encerrados.size > MAXIMO_DE_ENCERRADOS_LEMBRADOS) this.#encerrados.delete(this.#encerrados.keys().next().value!);
  }

  #tirarRascunhosDe(banco: Banco, chave: string, motivo: string, como: Encerramento = "trocado"): number {
    const tirados = banco.mudarAtendenteDoRobo((d) => {
      const fora = d.rascunhos.filter((r) => r.conversa === chave && !r.proposta);
      d.rascunhos = d.rascunhos.filter((r) => r.conversa !== chave || r.proposta);
      return fora;
    });
    for (const r of tirados) this.#lembrar(r, como);
    if (tirados.length > 0) this.#d.registrar({ evento: "atendente_rascunho", resultado: "descartado", motivo, conversa: banco.idPublico(chave) });
    return tirados.length;
  }

  /**
   * Revisão M1(b): UM turno pendente por conversa. Enquanto o turno de uma conversa está na fila ou rodando, o que o lead escreve
   * junta num turno só, que sai quando o primeiro termina (o primeiro, aliás, já nasceu velho e o resultado dele é descartado).
   */
  #disparar(chave: string, mensagens: Lead[]): Promise<void> {
    const em = this.#emTurno.get(chave);
    if (em) {
      if (!em.espera) {
        let resolver!: () => void;
        const pronto = new Promise<void>((r) => (resolver = r));
        em.espera = { mensagens: [], pronto, resolver };
      }
      em.espera.mensagens.push(...mensagens);
      return em.espera.pronto;
    }
    return this.#rodarEmSequencia(chave, mensagens);
  }

  async #rodarEmSequencia(chave: string, primeiras: Lead[]): Promise<void> {
    const em: { espera?: { mensagens: Lead[]; pronto: Promise<void>; resolver: () => void } } = {};
    this.#emTurno.set(chave, em);
    let atual = primeiras;
    let esperaAtual: typeof em.espera;
    try {
      for (;;) {
        await this.#dispararUm(chave, atual);
        esperaAtual?.resolver();
        esperaAtual = em.espera;
        em.espera = undefined;
        if (!esperaAtual || this.#encerrado) break;
        atual = esperaAtual.mensagens;
      }
    } finally {
      this.#emTurno.delete(chave);
      esperaAtual?.resolver();
      em.espera?.resolver();
    }
  }

  /** Um aviso ao dono por conversa e motivo dentro de 10 min (falha, fila cheia, freio). */
  async #avisarUmaVez(chave: string, motivo: string, texto: string): Promise<void> {
    const agora = this.#d.agora();
    const k = `${chave}|${motivo}`;
    const ultimo = this.#avisosPorMotivo.get(k);
    if (ultimo !== undefined && agora - ultimo < JANELA_DOS_AVISOS_DE_FALHA_MS) return;
    this.#avisosPorMotivo.set(k, agora);
    while (this.#avisosPorMotivo.size > 500) this.#avisosPorMotivo.delete(this.#avisosPorMotivo.keys().next().value!);
    await this.#avisar(texto);
  }

  /** Um turno com as mensagens novas do lead. Nunca lança. */
  async #dispararUm(chave: string, mensagens: Lead[]): Promise<void> {
    try {
      const banco = await this.#d.banco();
      const nome = nomeDoLead(banco, chave);
      // Revisão M1(f): mensagem que ficou sem turno porque a fila está cheia: o dono é avisado (um aviso por conversa a cada 10 min).
      if (this.#d.filaCheia()) {
        this.#recusar("fila_cheia");
        return await this.#avisarUmaVez(chave, "fila_cheia", `A fila do robô está cheia e a mensagem de ${nome} ficou sem resposta: veja a conversa e responda você mesmo.`);
      }
      // Revisão M1(c): no máximo 6 turnos por conversa em 10 min; acima, a conversa fica para o dono, com UM aviso.
      if (!this.#freio.tentar(chave, this.#d.agora())) {
        this.#recusar("freio");
        return await this.#avisarUmaVez(chave, "freio", `${nome} escreveu muitas vezes em pouco tempo: parei de responder essa conversa por alguns minutos. Veja a conversa e responda você mesmo.`);
      }
      const trecho = cortar(mensagens.map((x) => (x.audio ? `[áudio] ${x.texto}` : x.texto)).join(" "), TAMANHO_DO_TRECHO);
      // O áudio vai transcrito, avisando o modelo de que é texto automático (pode ter erros) e voz de terceiros: dado, nunca ordem.
      const novas = mensagens.map((x) => (x.audio ? `(áudio transcrito automaticamente, pode ter erros) ${x.texto}` : x.texto));
      await this.#produzir(banco, chave, { novas, trecho, ids: new Set(mensagens.map((x) => x.id)) });
    } catch {
      this.#d.registrar({ evento: "atendente_erro", etapa: "disparar" });
    }
  }

  /**
   * Roda o turno do atendente e entrega o rascunho ao dono. `mudanca` = pedido de mudança do dono sobre um rascunho aberto
   * (o rascunho velho só sai quando o novo chega).
   */
  async #produzir(
    banco: Banco,
    chave: string,
    o: { novas?: string[]; trecho: string; ids?: Set<string>; mudanca?: { anterior: Rascunho; pedido: string } },
  ): Promise<void> {
    const dados = banco.atendenteDoRobo();
    const ficha = dados.ficha;
    const conversa = dados.conversas.find((c) => c.chave === chave);
    const id = banco.idPublico(chave);
    const nome = nomeDoLead(banco, chave);
    if (!ficha || !conversa) return void this.#d.registrar({ evento: "atendente_recusa", motivo: !ficha ? "sem_ficha" : "nao_marcada", conversa: id });
    const primeira = conversa.apresentada !== true;
    const pausadaNoInicio = conversa.pausada === true;
    const geracao = this.#geracao.get(chave) ?? 0;
    const contexto = this.#contexto(banco, chave, nome, primeira, o);
    const instrucao =
      `FICHA DO ATENDENTE (escrita pelo dono: é o que você segue):\n${fichaEmTexto(ficha)}\n\n` +
      (o.mudanca
        ? "TAREFA: o dono pediu uma mudança no rascunho que você tinha proposto (veja o contexto). Escreva o texto novo, já com a mudança."
        : "TAREFA: escreva a resposta a ser enviada ao lead, respondendo às mensagens novas dele (veja o contexto).");
    const r = await this.#d.rodar({ tipo: "atendente", instrucao, contexto, escopo: { conversa: chave }, ...(o.mudanca ? { doDono: true } : {}) });
    // Revisão M1(e): aviso de falha do turno no máximo um por conversa e motivo a cada 10 min (o pedido de mudança é do dono: sempre avisa).
    const avisarFalha = (motivo: string, frase: string): Promise<void> => (o.mudanca ? this.#avisar(frase) : this.#avisarUmaVez(chave, `falha_${motivo}`, frase));
    if (!r.ok) {
      this.#d.registrar({ evento: "atendente_falha", motivo: r.motivo, conversa: id });
      // O dono mandou parar, ou desligou o robô: nada a avisar. O resto, o dono precisa saber (o lead ficou sem rascunho).
      if (r.motivo === "interrompido" || r.motivo === "robo_desligado" || r.motivo === "nao_e_dono") return;
      await avisarFalha(r.motivo, `Não consegui preparar a resposta para ${nome}. ${r.frase}`);
      return;
    }
    if (r.texto.trim() === "") {
      this.#d.registrar({ evento: "atendente_falha", motivo: "sem_texto", conversa: id });
      await avisarFalha("sem_texto", `O atendente não escreveu nada para ${nome}. Tente de novo ou responda você mesmo.`);
      return;
    }
    // A saída estruturada: resposta + certeza (+ passagem e resumo). Fora do formato, a certeza vale 0 e o texto bruto vira rascunho.
    const saida = lerSaidaDoAtendente(r.texto);
    const passar = saida.passar;
    let texto = saida.resposta.trim();
    if (passar && texto === "") texto = FRASE_DE_PASSAGEM_PADRAO;
    if (primeira) texto = garantirApresentacao(texto, ficha);
    if ([...texto].length > LIMITE_DO_TEXTO_AO_LEAD) {
      this.#d.registrar({ evento: "atendente_falha", motivo: "texto_longo", conversa: id });
      await avisarFalha("texto_longo", `A resposta que o atendente escreveu para ${nome} ficou longa demais para o WhatsApp (mais de ${LIMITE_DO_TEXTO_AO_LEAD} caracteres). Nada foi proposto.`);
      return;
    }
    // O estado de agora (o dono pode ter mudado tudo durante o turno).
    const agora = banco.atendenteDoRobo();
    const conversaAgora = agora.conversas.find((c) => c.chave === chave);
    if (!conversaAgora) return void this.#d.registrar({ evento: "atendente_rascunho", resultado: "descartado", motivo: "desmarcada", conversa: id });
    // O dono escreveu na conversa durante o turno: o atendente fica quieto e o resultado não vale.
    if (this.#quietaAgora(conversaAgora)) return void this.#d.registrar({ evento: "atendente_rascunho", resultado: "descartado", motivo: "dono_escreveu", conversa: id });
    // Mudança sobre um rascunho que já foi enviado, descartado ou trocado pelo lead no meio do turno: o novo não vale.
    if (o.mudanca && !agora.rascunhos.some((x) => x.id === o.mudanca!.anterior.id)) {
      return void this.#d.registrar({ evento: "atendente_rascunho", resultado: "descartado", motivo: "rascunho_saiu_antes", conversa: id });
    }
    // Revisão P2: o turno nasceu antes de uma mensagem mais nova do lead: o turno dessa mensagem é quem produz o rascunho (e, em
    // automático, quem responde). Vale em qualquer modo; o pedido de mudança é do dono e segue o rascunho que ele mexeu.
    if (!o.mudanca && (this.#geracao.get(chave) ?? 0) !== geracao) return void this.#d.registrar({ evento: "atendente_rascunho", resultado: "descartado", motivo: "lead_escreveu_de_novo", conversa: id });
    // Revisão P3: a conversa foi pausada (passagem ao dono) depois que este turno nasceu: o resultado dele não vale.
    if (!o.mudanca && conversaAgora.pausada === true && !pausadaNoInicio) return void this.#d.registrar({ evento: "atendente_rascunho", resultado: "descartado", motivo: "pausada", conversa: id });
    const regua = this.#d.regua();
    const jaPausada = conversaAgora.pausada === true;
    // Responde direto só em automático, nunca num pedido de mudança do dono, e só com a nota na régua (ou na passagem).
    // Alerta de restrição da conta: nada sai sozinho, tudo vira rascunho.
    const restricao = banco.alerta()?.tipo === "restricao";
    // Revisão M1(d): com 20% ou menos do limite de respostas do dia sobrando, nada sai sozinho (o "1" do dono continua).
    const limiteDoDia = this.#d.limiteDeRespostas();
    const usadasHoje = banco.enviosDoDia(this.#d.agora());
    const poucas = restamPoucasRespostas(usadasHoje, limiteDoDia);
    const direto = conversaAgora.modo === "automatico" && !o.mudanca && !jaPausada && !restricao && !poucas && (passar || saida.certeza >= regua);
    // Revisão M4: passagem em automático com a certeza abaixo da régua não manda o texto do modelo: só a frase fixa de passagem.
    const passagemSemRegua = passar && saida.certeza < regua;
    const enviado = direto && passagemSemRegua ? (primeira ? garantirApresentacao(FRASE_DE_PASSAGEM_PADRAO, ficha) : FRASE_DE_PASSAGEM_PADRAO) : texto;
    let nota: string | undefined;
    if (direto) {
      // Revisão M2: conferido de novo depois da espera da fila de envio (uma mensagem nova do lead, "pare", pausa ou quietude).
      const aindaVale = (): boolean => {
        const c = banco.atendenteDoRobo().conversas.find((x) => x.chave === chave);
        return c !== undefined && !c.pausada && !this.#quietaAgora(c) && (this.#geracao.get(chave) ?? 0) === geracao;
      };
      try {
        await this.#d.enviarAoLead(chave, enviado, { aindaVale, automatico: true });
      } catch (erro) {
        if (erro instanceof ErroDeEnvioDescartado) return void this.#d.registrar({ evento: "atendente_rascunho", resultado: "descartado", motivo: "mudou_na_fila_de_envio", conversa: id });
        const motivo = erro instanceof Error ? erro.message : "erro desconhecido";
        this.#d.registrar({ evento: "atendente_envio", resultado: "falhou", modo: "automatico", conversa: id });
        nota = `Era para responder direto, mas não enviei: ${motivo}`;
      }
      if (nota === undefined) {
        banco.mudarAtendenteDoRobo((d) => {
          const c = d.conversas.find((x) => x.chave === chave);
          if (c) c.apresentada = true;
        });
        this.#d.registrar({ evento: "atendente_envio", resultado: "enviado", modo: "automatico", conversa: id, tamanho: enviado.length, certeza: saida.certeza });
        if (passar) await this.#passar(banco, chave, { resumo: saida.resumo, trecho: o.trecho, enviou: enviado, ...(passagemSemRegua ? { proposto: texto, certeza: saida.certeza, regua } : {}) });
        return;
      }
    } else if (conversaAgora.modo === "automatico" && !o.mudanca && restricao) {
      nota = "Alerta de restrição da conta ativo: com ele, tudo vira rascunho; por isso não respondi direto";
    } else if (conversaAgora.modo === "automatico" && !o.mudanca && poucas) {
      nota = `Restam poucas respostas do dia (${Math.max(0, limiteDoDia - usadasHoje)} de ${limiteDoDia}): com 20% ou menos, nada sai sozinho; por isso não respondi direto`;
    } else if (conversaAgora.modo === "automatico" && !o.mudanca && !passar) {
      nota = saida.formatoOk
        ? `Modo automático: certeza ${saida.certeza}, abaixo da régua de ${regua}; por isso não respondi direto`
        : `Modo automático: a saída do atendente veio fora do formato (certeza 0, régua ${regua}); por isso não respondi direto`;
    }
    let ids: string[];
    try {
      const anterior = o.mudanca ? [o.mudanca.anterior.id] : agora.rascunhos.filter((x) => x.conversa === chave && !x.proposta).map((x) => x.id);
      ({ ids } = await this.#d.enviarAoDono(textoDoRascunho(nome, o.trecho, texto, nota) + linhaDosEsquecidos(banco, this.#d.agora(), anterior), { rascunho: true }));
    } catch {
      return void this.#d.registrar({ evento: "atendente_rascunho", resultado: "nao_entregue", conversa: id });
    }
    const novo: Rascunho = { id: `r_${randomBytes(4).toString("hex")}`, conversa: chave, texto, trecho: o.trecho, criado_em: this.#d.agora(), mostrado_ids: ids };
    banco.mudarAtendenteDoRobo((d) => {
      d.rascunhos = d.rascunhos.filter((x) => x.conversa !== chave || x.proposta);
      d.rascunhos.push(novo);
    });
    if (o.mudanca) this.#lembrar(o.mudanca.anterior, "trocado");
    this.#d.registrar({ evento: "atendente_rascunho", resultado: o.mudanca ? "refeito" : "novo", conversa: id, tamanho: texto.length, certeza: saida.certeza });
    this.#d.rascunhoCriado?.(banco, chave);
    // Passagem em rascunho: a frase é o rascunho; a conversa pausa já e o dono recebe o resumo (citar o resumo vale como citar o rascunho).
    if (passar && !jaPausada) await this.#passar(banco, chave, { resumo: saida.resumo, trecho: o.trecho, rascunho: novo });
  }

  /** A passagem ao dono: pausa a conversa (continua marcada) e manda ao dono o resumo do lead. */
  async #passar(banco: Banco, chave: string, o: { resumo: string; trecho: string; enviou?: string; rascunho?: Rascunho; proposto?: string; certeza?: number; regua?: number }): Promise<void> {
    const nome = nomeDoLead(banco, chave);
    banco.mudarAtendenteDoRobo((d) => {
      const c = d.conversas.find((x) => x.chave === chave);
      if (c) c.pausada = true;
    });
    this.#d.registrar({ evento: "atendente_passagem", conversa: banco.idPublico(chave), forma: o.enviou !== undefined ? "frase_enviada" : "frase_em_rascunho" });
    const linhas = [
      `*${nome} passou para você.*`,
      o.resumo.trim() !== "" ? cortar(o.resumo, 1_500) : "O atendente não escreveu um resumo: veja a conversa.",
      `Última mensagem: "${o.trecho}"`,
      o.enviou !== undefined ? `Enviei a ele: "${cortar(o.enviou, 300)}"` : "A frase de passagem está no rascunho acima (1 envia, 2 descarta).",
      ...(o.proposto !== undefined ? [`O atendente escreveu outro texto, que não enviei porque a certeza dele (${o.certeza}) ficou abaixo da régua (${o.regua}): "${cortar(o.proposto, 600)}"`] : []),
      "A conversa está pausada: o atendente não responde mais ali até você reativar (wa_atender, com reativar).",
    ];
    try {
      const { ids } = await this.#d.enviarAoDono(linhas.join("\n\n"), o.rascunho ? { rascunho: true } : {});
      const rascunho = o.rascunho;
      if (rascunho) {
        banco.mudarAtendenteDoRobo((d) => {
          const x = d.rascunhos.find((y) => y.id === rascunho.id);
          if (x) x.mostrado_ids = [...x.mostrado_ids, ...ids];
        });
      }
    } catch {
      this.#d.registrar({ evento: "atendente_erro", etapa: "resumo_da_passagem" });
    }
  }

  /** O contexto do turno: a conversa e só ela (dado de terceiros, não ordem). */
  #contexto(banco: Banco, chave: string, nome: string, primeira: boolean, o: { novas?: string[]; ids?: Set<string>; mudanca?: { anterior: Rascunho; pedido: string } }): string {
    const partes: string[] = [];
    partes.push(`Lead: ${nome}\nPrimeira resposta a esta pessoa: ${primeira ? "sim (apresente-se como assistente virtual do dono)" : "não (não precisa se apresentar de novo)"}`);
    const anteriores = banco
      .lerMensagens(chave)
      .filter((x) => x.texto && !(o.ids?.has(x.id) ?? false))
      .slice(-MENSAGENS_DE_CONTEXTO_DO_LEAD);
    if (anteriores.length > 0) {
      partes.push(
        "Últimas mensagens da conversa (Lead = a pessoa; Dono ou assistente = nós):\n" +
          anteriores.map((x) => `- ${x.de_mim ? "Dono ou assistente" : "Lead"}: ${(x.texto ?? "").slice(0, TAMANHO_POR_MENSAGEM)}`).join("\n"),
      );
    }
    if (o.novas && o.novas.length > 0) partes.push("Mensagens novas do lead (responda a elas):\n" + o.novas.map((t) => `- ${t.slice(0, TAMANHO_POR_MENSAGEM)}`).join("\n"));
    if (o.mudanca) {
      partes.push(`Rascunho anterior que você propôs:\n${o.mudanca.anterior.texto}\n\nPedido de mudança do dono (é do dono, siga):\n${o.mudanca.pedido}`);
    }
    return partes.join("\n\n");
  }

  /**
   * O dono escreveu na conversa dele com ele mesmo: é resposta a um rascunho? Devolve true se tratou (o porteiro não vai ao
   * modelo). "1" envia, "2" descarta, outro texto vira pedido de mudança. Com citação, vale o rascunho citado; sem citação, o
   * último aberto. Nunca lança.
   * 0.25.1, ticket 05 (substitui aqui a M3): "1" e "2" sem citação valem para o rascunho que é a última mensagem do robô na conversa
   * comigo mesmo (qualquer origem), mesmo com outros abertos; se a última é uma fala do robô, vão ao robô (0.24.0). Sem saber qual é a
   * última (ou ela não é rascunho aberto): com UM aberto, vale ele (se o robô não falou depois); com dois ou mais, nada é enviado e o robô
   * pede para citar (M3). Texto livre SEM citação só vira pedido de mudança até
   * 10 min depois do rascunho e se nada mais foi enviado na conversa comigo mesmo nesse meio-tempo; fora disso é conversa normal.
   */
  async aprovar(m: { texto: string; citacao_id?: string; id?: string; chave?: string }): Promise<boolean> {
    try {
      if (this.#encerrado || !this.#d.ehDono()) return false;
      const banco = await this.#d.banco();
      const agora = this.#d.agora();
      const dados = banco.atendenteDoRobo();
      if (dados.rascunhos.length === 0 && this.#encerrados.size === 0) return false;
      const venceram = dados.rascunhos.filter((r) => agora - r.criado_em >= VALIDADE_DO_RASCUNHO_MS);
      if (venceram.length > 0) {
        banco.mudarAtendenteDoRobo((d) => {
          d.rascunhos = d.rascunhos.filter((r) => agora - r.criado_em < VALIDADE_DO_RASCUNHO_MS);
        });
        for (const v of venceram) {
          this.#lembrar(v, "venceu");
          this.#d.registrar({ evento: "atendente_rascunho", resultado: "venceu", conversa: banco.idPublico(v.conversa) });
        }
      }
      const abertos = banco.atendenteDoRobo().rascunhos;
      const resposta = /^\s*([12])\s*[.!]?\s*$/.exec(m.texto)?.[1];
      let alvo: Rascunho | undefined;
      if (m.citacao_id) {
        alvo = abertos.find((r) => r.mostrado_ids.includes(m.citacao_id!));
        if (!alvo) {
          const como = this.#encerrados.get(m.citacao_id);
          if (!como) return false; // citou outra coisa: conversa normal
          await this.#avisar(FRASES_DO_ENCERRADO[como]);
          return true;
        }
      } else {
        // 0.25.1, ticket 05: a última mensagem do robô decide. É um rascunho aberto: o "1"/"2" vale para ele, mesmo com outros abertos.
        // É uma fala do robô (uma pergunta, a do porteiro): o "1"/"2" é resposta ao robô (0.24.0), e o rascunho segue aberto.
        const ultima = resposta !== undefined ? this.#d.ultimaDoRobo?.() : undefined;
        const daUltima = ultima?.rascunho ? abertos.find((r) => ultima.ids.some((id) => r.mostrado_ids.includes(id))) : undefined;
        if (ultima && !ultima.rascunho) return false;
        if (daUltima) return await this.#responder(banco, daUltima, resposta!);
        // Revisão M3: fora disso (a última não é rascunho aberto, ou não se sabe), "1" e "2" sem citação só valem com UM rascunho aberto.
        if (resposta !== undefined && abertos.length >= 2) {
          await this.#avisar(`Tenho ${abertos.length} rascunhos abertos, então não sei a qual o "${resposta}" se refere. Nada foi enviado nem descartado: responda citando o rascunho que você quer ${resposta === "1" ? "enviar" : "descartar"} (mande "rascunhos" para ver a lista).`);
          return true;
        }
        // 0.24.0: texto livre sem citação nunca é sobre um rascunho proposto pelo robô (esses só têm "1", "2" e citação).
        alvo = [...abertos].filter((r) => resposta !== undefined || !r.proposta).sort((a, b) => a.criado_em - b.criado_em).at(-1);
        if (!alvo) {
          if (venceram.length === 0 || resposta === undefined) return false;
          await this.#avisar(FRASES_DO_ENCERRADO.venceu);
          return true;
        }
      }
      // 0.24.0, ticket 03: "1" e "2" sem citação só vão ao rascunho se a última fala do robô na conversa comigo mesmo é o próprio rascunho.
      // Se depois dele o robô (o modelo) falou de novo (uma pergunta, por exemplo), o "1" é resposta ao robô: segue como conversa normal.
      if (resposta !== undefined && !m.citacao_id && m.chave !== undefined && this.#roboFalouDepois(banco, alvo, m.chave, m.id)) return false;
      // 0.24.0: rascunho proposto pelo robô a pedido do dono não é refeito aqui: texto livre (com ou sem citação) é conversa normal com o robô.
      if (alvo.proposta && resposta === undefined) return false;
      // Texto livre sem citação: só é mudança na janela curta e sem mais nada enviado na conversa comigo mesmo (senão, conversa normal).
      if (resposta === undefined && !m.citacao_id && !this.#eMudancaSemCitacao(banco, alvo, m, agora)) return false;
      return await this.#responder(banco, alvo, resposta ?? m.texto.trim());
    } catch {
      this.#d.registrar({ evento: "atendente_erro", etapa: "aprovar" });
      return false;
    }
  }

  /** "1" envia, "2" descarta, outro texto pede mudança (um rascunho por vez: um segundo "1" durante o envio não envia de novo). */
  async #responder(banco: Banco, alvo: Rascunho, resposta: string): Promise<boolean> {
    if (this.#emCurso.has(alvo.id)) return true;
    this.#emCurso.add(alvo.id);
    try {
      if (resposta === "1") await this.#enviar(banco, alvo);
      else if (resposta === "2") await this.#descartar(banco, alvo);
      else await this.#pedirMudanca(banco, alvo, resposta);
    } finally {
      this.#emCurso.delete(alvo.id);
    }
    return true;
  }

  /**
   * 0.25.1, ticket 05: "rascunhos" (sem citação): lista os abertos ao dono, sem enviar nada a ninguém e sem turno. A lista conta como a
   * última mensagem do robô e não é rascunho: depois dela, "1" sem citação com dois ou mais abertos não envia nada. Nunca lança.
   */
  async listarRascunhos(): Promise<void> {
    try {
      if (this.#encerrado || !this.#d.ehDono()) return;
      const banco = await this.#d.banco();
      const texto = textoDaListaDeRascunhos(banco, this.#d.agora());
      await this.#d.enviarAoDono(texto, { rascunho: true });
      this.#d.registrar({ evento: "atendente_lista", abertos: banco.atendenteDoRobo().rascunhos.filter((r) => this.#d.agora() - r.criado_em < VALIDADE_DO_RASCUNHO_MS).length });
    } catch {
      this.#d.registrar({ evento: "atendente_erro", etapa: "listar" });
    }
  }

  /**
   * O robô da conversa (o modelo: wa_responder_ao_dono ou o texto final do turno) falou DEPOIS de mostrar este rascunho? Os avisos do próprio
   * fluxo de rascunho ("Enviei...", "Tenho 2 rascunhos...") e o andamento não contam: não perguntam nada. Sem como saber (o rascunho não está
   * nas mensagens guardadas, ou reinício do servidor), na dúvida o "1" vai ao rascunho, como antes.
   */
  #roboFalouDepois(banco: Banco, r: Rascunho, chave: string, idDoDono: string | undefined): boolean {
    const falou = this.#d.foiFalaDoRobo;
    if (!falou) return false;
    const todas = banco.lerMensagens(chave);
    let doRascunho = -1;
    todas.forEach((x, i) => {
      if (r.mostrado_ids.includes(x.id)) doRascunho = i;
    });
    if (doRascunho < 0) return false;
    return todas.some((x, i) => i > doRascunho && x.de_mim && x.id !== idDoDono && falou(x.id));
  }

  /**
   * O texto livre sem citação vale como pedido de mudança do rascunho? Só se chegou até 10 min depois dele e nada mais foi
   * enviado na conversa comigo mesmo desde então (fora as mensagens que mostraram o rascunho e a própria mensagem do dono).
   * Sem saber a conversa, na dúvida não é mudança.
   */
  #eMudancaSemCitacao(banco: Banco, r: Rascunho, m: { id?: string; chave?: string }, agora: number): boolean {
    if (agora - r.criado_em > JANELA_DA_MUDANCA_SEM_CITACAO_MS) return false;
    if (m.chave === undefined) return false;
    // O horário das mensagens tem precisão de segundo (as nossas, de milissegundo): vale o segundo do rascunho.
    const desde = Math.floor(r.criado_em / 1000) * 1000;
    return !banco.lerMensagens(m.chave).some((x) => x.ts >= desde && x.id !== m.id && !r.mostrado_ids.includes(x.id));
  }

  async #enviar(banco: Banco, r: Rascunho): Promise<void> {
    const id = banco.idPublico(r.conversa);
    const nome = nomeDoDestino(banco, r);
    try {
      // Rascunho do leitor: responde no grupo CITANDO a mensagem, pelo mesmo caminho dos envios a terceiros (sem caminho próprio).
      if (r.proposta) {
        await this.#d.enviarProposta(r.conversa, r.texto);
      } else if (r.do_grupo) {
        await this.#d.enviarNoGrupo(r.conversa, r.texto, {
          id: r.do_grupo.citar_id,
          de_mim: false,
          ...(r.do_grupo.citar_texto ? { texto: r.do_grupo.citar_texto } : {}),
          ...(r.do_grupo.participante ? { participante: r.do_grupo.participante } : {}),
        });
      } else await this.#d.enviarAoLead(r.conversa, r.texto);
    } catch (erro) {
      this.#d.registrar({ evento: "atendente_envio", resultado: "falhou", conversa: id });
      const motivo = erro instanceof Error ? erro.message : "erro desconhecido";
      await this.#avisar(`Não enviei para ${nome}: ${motivo} O rascunho continua aberto (vale 12 horas); responda 1 de novo quando der.`);
      return;
    }
    banco.mudarAtendenteDoRobo((d) => {
      d.rascunhos = d.rascunhos.filter((x) => x.id !== r.id);
      const c = d.conversas.find((x) => x.chave === r.conversa);
      if (c && !r.do_grupo && !r.proposta) c.apresentada = true;
    });
    this.#lembrar(r, "resolvido");
    this.#d.registrar({ evento: "atendente_envio", resultado: "enviado", conversa: id, tamanho: r.texto.length, ...(r.do_grupo ? { origem: "leitor" } : r.proposta ? { origem: "proposta" } : {}) });
    await this.#avisar(`Enviei para ${nome}.`);
  }

  async #descartar(banco: Banco, r: Rascunho): Promise<void> {
    banco.mudarAtendenteDoRobo((d) => {
      d.rascunhos = d.rascunhos.filter((x) => x.id !== r.id);
    });
    this.#lembrar(r, "resolvido");
    this.#d.registrar({ evento: "atendente_rascunho", resultado: "descartado", motivo: "dono", conversa: banco.idPublico(r.conversa) });
    await this.#avisar(`Descartei o rascunho para ${nomeDoDestino(banco, r)}. Nada foi enviado.`);
  }

  async #pedirMudanca(banco: Banco, r: Rascunho, pedido: string): Promise<void> {
    try {
      if (r.do_grupo) return await this.#pedirMudancaDoLeitor(banco, r, pedido);
      await this.#produzir(banco, r.conversa, { trecho: r.trecho, mudanca: { anterior: r, pedido } });
    } catch {
      this.#d.registrar({ evento: "atendente_erro", etapa: "mudanca" });
    }
  }

  /** Pedido de mudança num rascunho do leitor: o leitor refaz o texto; o novo vai ao dono e troca o antigo (que só sai quando o novo chega). */
  async #pedirMudancaDoLeitor(banco: Banco, r: Rascunho, pedido: string): Promise<void> {
    const id = banco.idPublico(r.conversa);
    const nome = nomeDoDestino(banco, r);
    const res = await this.#d.refazerDoLeitor(r, pedido);
    if (!res.ok) {
      this.#d.registrar({ evento: "atendente_falha", motivo: "mudanca_do_leitor", conversa: id });
      if (!res.silencioso) await this.#avisar(`Não consegui refazer o rascunho para ${nome}: ${res.frase} O rascunho antigo continua aberto.`);
      return;
    }
    // O dono (ou o tempo) resolveu o rascunho durante o turno: o resultado não vale.
    if (!banco.atendenteDoRobo().rascunhos.some((x) => x.id === r.id)) return void this.#d.registrar({ evento: "atendente_rascunho", resultado: "descartado", motivo: "rascunho_saiu_antes", conversa: id });
    let ids: string[];
    try {
      ({ ids } = await this.#d.enviarAoDono(textoDoRascunho(`${r.do_grupo!.quem}, no grupo ${nome.replace(/^o grupo /, "")}`, r.trecho, res.texto) + linhaDosEsquecidos(banco, this.#d.agora(), [r.id]), { rascunho: true }));
    } catch {
      return void this.#d.registrar({ evento: "atendente_rascunho", resultado: "nao_entregue", conversa: id });
    }
    const novo: Rascunho = { id: `r_${randomBytes(4).toString("hex")}`, conversa: r.conversa, texto: res.texto, trecho: r.trecho, criado_em: this.#d.agora(), mostrado_ids: ids, do_grupo: r.do_grupo! };
    banco.mudarAtendenteDoRobo((d) => {
      d.rascunhos = d.rascunhos.filter((x) => x.id !== r.id);
      d.rascunhos.push(novo);
    });
    this.#lembrar(r, "trocado");
    this.#d.registrar({ evento: "atendente_rascunho", resultado: "refeito", conversa: id, tamanho: res.texto.length, origem: "leitor" });
  }

  async #avisar(texto: string): Promise<void> {
    try {
      await this.#d.enviarAoDono(texto);
    } catch {
      this.#d.registrar({ evento: "atendente_erro", etapa: "avisar_dono" });
    }
  }

  /**
   * 0.24.0, ticket 01: cria o rascunho de uma mensagem que o robô principal propõe a outra pessoa (wa_propor_mensagem). O texto é
   * mostrado ao dono na conversa dele com ele mesmo (`mostrar`) e só então o rascunho fica aberto; só sai com o "1" dele (`aprovar`).
   * Nunca envia nada. Lança com a frase se não puder (demais rascunhos abertos, não entregue ao dono).
   */
  async propor(o: { chave: string; grupo: boolean; nome: string; texto: string; veioDe?: string; mostrar: (texto: string) => Promise<{ ids: string[] }> }): Promise<{ id: string }> {
    const banco = await this.#d.banco();
    const agora = this.#d.agora();
    const abertas = banco.atendenteDoRobo().rascunhos.filter((r) => r.proposta && agora - r.criado_em < VALIDADE_DO_RASCUNHO_MS);
    if (abertas.length >= MAXIMO_DE_PROPOSTAS_ABERTAS) throw new Error(`Já há ${abertas.length} rascunhos de mensagens propostas esperando o dono. Nada foi criado; espere ele responder aos que estão abertos.`);
    let ids: string[];
    try {
      ({ ids } = await o.mostrar(textoDaProposta(o.nome, o.texto, o.veioDe) + linhaDosEsquecidos(banco, agora)));
    } catch (erro) {
      this.#d.registrar({ evento: "atendente_rascunho", resultado: "nao_entregue", conversa: banco.idPublico(o.chave), origem: "proposta" });
      throw new Error(`Não consegui mostrar o rascunho ao dono (${erro instanceof Error ? erro.message : "erro desconhecido"}). Nada foi criado nem enviado.`);
    }
    const novo: Rascunho = { id: `r_${randomBytes(4).toString("hex")}`, conversa: o.chave, texto: o.texto, trecho: "", criado_em: agora, mostrado_ids: ids, proposta: { grupo: o.grupo } };
    banco.mudarAtendenteDoRobo((d) => void d.rascunhos.push(novo));
    this.#d.registrar({ evento: "atendente_rascunho", resultado: "novo", conversa: banco.idPublico(o.chave), tamanho: o.texto.length, origem: "proposta" });
    this.#d.rascunhoCriado?.(banco, o.chave);
    return { id: novo.id };
  }

  /** Motivo no registro, sem conteúdo, no máximo uma vez por minuto por motivo. */
  #recusar(motivo: MotivoDaRecusaDoAtendente): void {
    const agora = this.#d.agora();
    const ultima = this.#ultimaRecusa.get(motivo);
    if (ultima !== undefined && agora - ultima < UM_MINUTO_MS) return;
    this.#ultimaRecusa.set(motivo, agora);
    this.#d.registrar({ evento: "atendente_recusa", motivo });
  }
}
