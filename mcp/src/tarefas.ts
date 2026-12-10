// 0.27.0, ticket 05: as esperas longas como TAREFA (extensão `io.modelcontextprotocol/tasks`, era de 2026 do protocolo).
//
// Por quê: wa_transcrever, wa_buscar_historico (avulso e com `ate_total`) e wa_atualizar_contatos esperam até ~20 s e,
// passou disso, respondem "em andamento, chame de novo". Num app que declara tarefas no pedido (a aba Code declarou na
// prova do ticket 01), a ferramenta responde na hora com uma tarefa criada; o app consulta (`tasks/get`, a cada 2 s na
// prova) e recebe o resultado pronto dentro da consulta, quando a tarefa termina. Num app sem tarefas, nada muda.
//
// O SDK 2.4.0 não serve a parte do servidor das tarefas: segue o servidor de laboratório (teste-elicit/servidor2.mjs),
// que funcionou de verdade na aba Code (tarefa de 180 s em segundo plano, a conversa livre no meio):
// - a resposta do `tools/call` que vira tarefa: `{resultType: "task", task: <visão>, ...<visão>}`;
// - a do `tasks/get`: `{resultType: "complete", ...<visão>, task: <visão>}` e, terminada, `result` com o resultado da
//   ferramenta (o mesmo CallToolResult de sempre);
// - a visão traz os nomes de 2025 e os de 2026 (`ttl`/`ttlMs`, `pollInterval`/`pollIntervalMs`), como no laboratório.
// O `tasks/get` e o `tasks/cancel` são atendidos pelo SDK (forma de 3 argumentos, a das extensões). O `tools/call`
// passa pelo SDK como qualquer outro (validação, cópia leitora, caixa-preta): a ferramenta devolve a resposta de tarefa
// com `content: []`, que o SDK exige, e o transporte (`TransporteComTarefas`) tira esse `content` na saída, para o fio
// ficar igual ao do laboratório.
//
// Quem cria: a ferramenta decide no ponto em que esperaria (`chamada.tarefa`), então o que responde na hora continua na
// hora (transcrição já guardada, o formulário do modelo, recusas, freios). A tarefa nunca fica pendurada: cada uma tem um
// prazo máximo e termina com o resultado, com erro claro ou, no prazo, com a frase do prazo. Uma segunda chamada igual
// (mesma ferramenta e argumentos) enquanto a primeira anda devolve a MESMA tarefa, sem rodar a ferramenta de novo (nem
// gastar cota). Tudo só na memória: depois de terminada, a tarefa fica 5 min para a consulta e some.
//
// Cópia leitora: a capacidade que vale é a do cliente da leitora (como a do formulário). Ela repassa a chamada ao dono
// com `pedeTarefa`; a tarefa vive no dono; cada `tasks/get` que chega à leitora vai ao dono pelo canal (uma ida rápida
// por consulta, longe do teto de 90 s do canal). Se o dono some (fechou, ou a leitora virou dona), a leitora termina a
// tarefa com erro claro em vez de deixá-la "trabalhando" para sempre.

import { randomUUID } from "node:crypto";
import {
  CLIENT_CAPABILITIES_META_KEY,
  ProtocolError,
  ProtocolErrorCode,
  type CallToolResult,
  type ClientCapabilities,
  type JSONRPCMessage,
  type McpServer,
  type MessageExtraInfo,
  type ServerContext,
  type Transport,
  type TransportSendOptions,
} from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Contexto } from "./contexto.ts";
import { limpar } from "./segredos.ts";

/** O nome da extensão de tarefas (SEP-2663), como a aba Code declarou no pedido. */
export const EXTENSAO_DE_TAREFAS = "io.modelcontextprotocol/tasks";

/** As ferramentas que viram tarefa num app com tarefas. */
export const FERRAMENTAS_COM_TAREFA: ReadonlySet<string> = new Set(["wa_transcrever", "wa_buscar_historico", "wa_atualizar_contatos"]);

/** De quanto em quanto o app consulta (o laboratório disse 2 s, e a aba Code seguiu). */
export const INTERVALO_DE_CONSULTA_MS = 2_000;
/** Quanto a tarefa terminada fica guardada para a consulta (o do laboratório). */
export const VIDA_DEPOIS_DE_PRONTA_MS = 5 * 60_000;
/** No máximo tantas tarefas guardadas; passou, as terminadas mais antigas saem. */
const MAXIMO_DE_TAREFAS = 100;

/** (delegada) O prazo máximo de cada tipo de tarefa. Passou, a tarefa termina com a frase do prazo. */
export const PRAZOS_DAS_TAREFAS_MS = {
  /** Áudio de até 30 min, uma transcrição por vez: a fila e o motor podem levar minutos. */
  transcricao: 30 * 60_000,
  /** Um pedido avulso ao celular (a espera da tarefa, mais folga). */
  historico: 3 * 60_000,
  /** O `ate_total`: pedidos de 30 em 30 s até o alvo, o limite do dia ou o celular parar. */
  historicoEmLote: 60 * 60_000,
  /** A agenda do celular (a espera da tarefa, mais folga). */
  contatos: 4 * 60_000,
};

/** (delegada) Quanto a tarefa espera o celular (sem tarefa, a espera continua a de hoje, ~20 s). */
export const ESPERAS_EM_TAREFA_MS = {
  historico: 60_000,
  contatos: 120_000,
};

export type TipoDeTarefa = keyof typeof PRAZOS_DAS_TAREFAS_MS;

/** Os prazos e as esperas que o Contexto usa (os testes encurtam). */
export interface OpcoesDasTarefas {
  prazos?: Partial<Record<TipoDeTarefa, number>>;
  esperas?: Partial<typeof ESPERAS_EM_TAREFA_MS>;
  vidaDepoisDeProntaMs?: number;
  /** A leitora desiste do dono que não responde por tanto tempo (padrão 30 s). */
  semDonoMs?: number;
}

export type SituacaoDaTarefa = "working" | "completed" | "cancelled";

/** A tarefa como vai no fio (nomes de 2025 e de 2026, como no laboratório). */
export interface VisaoDaTarefa {
  taskId: string;
  status: SituacaoDaTarefa;
  statusMessage: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttl: number;
  pollInterval: number;
  ttlMs: number;
  pollIntervalMs: number;
}

/** O que a consulta devolve: a visão e, terminada, o resultado da ferramenta. */
export interface ConsultaDaTarefa {
  visao: VisaoDaTarefa;
  resultado?: CallToolResult;
}

/** O trabalho de uma tarefa: o resultado da ferramenta (erro também vira resultado, com `isError`). */
export type TrabalhoDaTarefa = () => Promise<CallToolResult>;

export interface OpcoesDaVirada {
  tipo: TipoDeTarefa;
  /** O andamento de agora, para o `statusMessage` (ex.: "transcrevendo: 40%"). */
  andamento?: () => string | undefined;
  /** A frase do prazo (sem ela, uma genérica). */
  fraseDoPrazo?: string;
}

/**
 * A ferramenta, num app com tarefas, troca a espera por isto: começa o trabalho em segundo plano e devolve na hora a
 * resposta de tarefa criada.
 */
export type VirarTarefa = (trabalho: TrabalhoDaTarefa, opcoes: OpcoesDaVirada) => CallToolResult;

interface Tarefa {
  taskId: string;
  chave: string;
  ferramenta: string;
  status: SituacaoDaTarefa;
  statusMessage: string;
  createdAt: string;
  lastUpdatedAt: string;
  resultado?: CallToolResult;
  andamento?: () => string | undefined;
  prazo?: ReturnType<typeof setTimeout>;
  limpeza?: ReturnType<typeof setTimeout>;
}

/** Uma tarefa que vive no dono, vista pela cópia leitora que a repassou. */
interface Remota {
  ultima: ConsultaDaTarefa;
  ultimoContato: number;
  final?: ConsultaDaTarefa;
  limpeza?: ReturnType<typeof setTimeout>;
}

/** O que o dono responde à consulta da leitora: a consulta, "desconhecida" (o dono não tem) ou null (o canal falhou). */
export type RespostaDoDono = ConsultaDaTarefa | "desconhecida" | null;

/** Resultado de erro, com o texto limpo de segredos (como o respostaErro das ferramentas). */
export function resultadoDeErro(erro: unknown): CallToolResult {
  const texto = limpar(erro instanceof Error ? erro.message : String(erro));
  return { isError: true, content: [{ type: "text", text: texto }], structuredContent: { erro: texto } };
}

const minutos = (ms: number): string => {
  const m = Math.round(ms / 60_000);
  return m >= 1 ? `${m} min` : `${Math.max(1, Math.round(ms / 1000))} s`;
};

/** As tarefas deste processo (no dono, as que ele executa; na leitora, as que ela repassou). */
export class Tarefas {
  readonly #tarefas = new Map<string, Tarefa>();
  readonly #remotas = new Map<string, Remota>();
  readonly #prazos: Record<TipoDeTarefa, number>;
  readonly esperas: typeof ESPERAS_EM_TAREFA_MS;
  readonly #vidaMs: number;
  readonly #semDonoMs: number;
  readonly #aoTerminar: ((t: { ferramenta: string; fim: "pronta" | "erro" | "prazo" | "cancelada" }) => void) | undefined;
  #encerrado = false;

  constructor(opcoes: OpcoesDasTarefas = {}, aoTerminar?: (t: { ferramenta: string; fim: "pronta" | "erro" | "prazo" | "cancelada" }) => void) {
    this.#prazos = { ...PRAZOS_DAS_TAREFAS_MS, ...opcoes.prazos };
    this.esperas = { ...ESPERAS_EM_TAREFA_MS, ...opcoes.esperas };
    this.#vidaMs = opcoes.vidaDepoisDeProntaMs ?? VIDA_DEPOIS_DE_PRONTA_MS;
    this.#semDonoMs = opcoes.semDonoMs ?? 30_000;
    this.#aoTerminar = aoTerminar;
  }

  /** Quantas tarefas andam agora. */
  get andando(): number {
    return [...this.#tarefas.values()].filter((t) => t.status === "working").length;
  }

  /** A tarefa que anda com esta chave (mesma ferramenta e argumentos), se houver. */
  emAndamento(chave: string): VisaoDaTarefa | undefined {
    for (const t of this.#tarefas.values()) if (t.chave === chave && t.status === "working") return this.#visao(t);
    return undefined;
  }

  /** Começa uma tarefa: o trabalho roda em segundo plano até o resultado ou o prazo. */
  criar(d: { chave: string; ferramenta: string; trabalho: TrabalhoDaTarefa } & OpcoesDaVirada): VisaoDaTarefa {
    if (this.#encerrado) throw new Error("O servidor está fechando.");
    const agora = new Date().toISOString();
    const t: Tarefa = {
      taskId: randomUUID(),
      chave: d.chave,
      ferramenta: d.ferramenta,
      status: "working",
      statusMessage: "trabalhando",
      createdAt: agora,
      lastUpdatedAt: agora,
      ...(d.andamento ? { andamento: d.andamento } : {}),
    };
    this.#tarefas.set(t.taskId, t);
    this.#podar();
    const prazoMs = this.#prazos[d.tipo];
    t.prazo = setTimeout(() => {
      const frase = d.fraseDoPrazo ?? `A tarefa passou do prazo de ${minutos(prazoMs)} sem terminar e foi encerrada. Pode pedir de novo.`;
      this.#terminar(t, resultadoDeErro(new Error(frase)), "prazo");
    }, prazoMs);
    t.prazo.unref?.();
    void Promise.resolve()
      .then(d.trabalho)
      .then(
        (r) => this.#terminar(t, r, r.isError ? "erro" : "pronta"),
        (erro: unknown) => this.#terminar(t, resultadoDeErro(erro), "erro"),
      );
    return this.#visao(t);
  }

  /** A consulta de uma tarefa deste processo (undefined: não é daqui). */
  consultar(taskId: string): ConsultaDaTarefa | undefined {
    const t = this.#tarefas.get(taskId);
    if (!t) return undefined;
    return { visao: this.#visao(t), ...(t.status === "completed" && t.resultado ? { resultado: t.resultado } : {}) };
  }

  /** O app cancelou: a tarefa para de andar (o trabalho de baixo, se já começou, segue e é ignorado). */
  cancelar(taskId: string): ConsultaDaTarefa | undefined {
    const t = this.#tarefas.get(taskId);
    if (!t) return undefined;
    if (t.status === "working") {
      t.status = "cancelled";
      t.statusMessage = "cancelada pelo app";
      t.lastUpdatedAt = new Date().toISOString();
      this.#fechar(t);
      this.#aoTerminar?.({ ferramenta: t.ferramenta, fim: "cancelada" });
    }
    return this.consultar(taskId);
  }

  /** Leitora: lembra uma tarefa que o dono criou para uma chamada repassada por ela. */
  lembrarRemota(visao: VisaoDaTarefa): void {
    if (this.#remotas.has(visao.taskId)) return;
    this.#remotas.set(visao.taskId, { ultima: { visao }, ultimoContato: Date.now() });
    if (this.#remotas.size > MAXIMO_DE_TAREFAS) {
      const velha = [...this.#remotas.entries()].find(([, r]) => r.final !== undefined) ?? [...this.#remotas.entries()][0];
      if (velha) this.#esquecerRemota(velha[0]);
    }
  }

  /** É uma tarefa que esta cópia repassou ao dono? */
  ehRemota(taskId: string): boolean {
    return this.#remotas.has(taskId);
  }

  /**
   * Leitora: a consulta de uma tarefa que vive no dono. `perguntar` vai ao dono pelo canal (null: não respondeu agora).
   * O dono que não sabe dela, ou que não responde por mais de 30 s, termina a tarefa aqui, com erro claro.
   */
  async consultarRemota(taskId: string, perguntar: (() => Promise<RespostaDoDono>) | undefined): Promise<ConsultaDaTarefa | undefined> {
    const r = this.#remotas.get(taskId);
    if (!r) return undefined;
    if (r.final) return r.final;
    const resposta = perguntar ? await perguntar() : null;
    if (resposta === "desconhecida") {
      return this.#finalRemota(taskId, r, "A outra sessão do Claude, que fazia este trabalho, não tem mais esta tarefa (ela pode ter fechado). Nada mais vai chegar: peça de novo.");
    }
    if (resposta === null) {
      if (!perguntar || Date.now() - r.ultimoContato > this.#semDonoMs) {
        return this.#finalRemota(taskId, r, "Perdi o contato com a outra sessão do Claude, que fazia este trabalho (ela pode ter fechado). Nada mais vai chegar por esta tarefa: peça de novo.");
      }
      return r.ultima;
    }
    r.ultima = resposta;
    r.ultimoContato = Date.now();
    if (resposta.visao.status !== "working") {
      r.final = resposta;
      this.#agendarLimpezaRemota(taskId, r);
    }
    return resposta;
  }

  /** Para tudo (o servidor fecha): as tarefas que andavam terminam com erro, e os relógios param. */
  encerrar(): void {
    this.#encerrado = true;
    for (const t of this.#tarefas.values()) {
      if (t.status === "working") this.#terminar(t, resultadoDeErro(new Error("O servidor fechou antes de a tarefa terminar. Pode pedir de novo.")), "erro");
      clearTimeout(t.limpeza);
    }
    for (const r of this.#remotas.values()) clearTimeout(r.limpeza);
    this.#tarefas.clear();
    this.#remotas.clear();
  }

  #finalRemota(taskId: string, r: Remota, frase: string): ConsultaDaTarefa {
    const agora = new Date().toISOString();
    const visao: VisaoDaTarefa = { ...r.ultima.visao, status: "completed", statusMessage: "terminou com erro", lastUpdatedAt: agora };
    r.final = { visao, resultado: resultadoDeErro(new Error(frase)) };
    this.#agendarLimpezaRemota(taskId, r);
    return r.final;
  }

  #agendarLimpezaRemota(taskId: string, r: Remota): void {
    clearTimeout(r.limpeza);
    r.limpeza = setTimeout(() => this.#esquecerRemota(taskId), this.#vidaMs);
    r.limpeza.unref?.();
  }

  #esquecerRemota(taskId: string): void {
    clearTimeout(this.#remotas.get(taskId)?.limpeza);
    this.#remotas.delete(taskId);
  }

  #terminar(t: Tarefa, resultado: CallToolResult, fim: "pronta" | "erro" | "prazo"): void {
    if (t.status !== "working") return;
    t.status = "completed";
    t.resultado = resultado;
    t.statusMessage = fim === "pronta" ? "pronta" : fim === "prazo" ? "passou do prazo" : "terminou com erro";
    t.lastUpdatedAt = new Date().toISOString();
    this.#fechar(t);
    this.#aoTerminar?.({ ferramenta: t.ferramenta, fim });
  }

  #fechar(t: Tarefa): void {
    clearTimeout(t.prazo);
    delete t.andamento;
    t.limpeza = setTimeout(() => this.#tarefas.delete(t.taskId), this.#vidaMs);
    t.limpeza.unref?.();
  }

  #podar(): void {
    if (this.#tarefas.size <= MAXIMO_DE_TAREFAS) return;
    for (const t of this.#tarefas.values()) {
      if (this.#tarefas.size <= MAXIMO_DE_TAREFAS) break;
      if (t.status === "working") continue;
      clearTimeout(t.limpeza);
      this.#tarefas.delete(t.taskId);
    }
  }

  #visao(t: Tarefa): VisaoDaTarefa {
    let mensagem = t.statusMessage;
    if (t.status === "working" && t.andamento) {
      try {
        mensagem = t.andamento() ?? mensagem;
      } catch {
        /* o andamento é só enfeite */
      }
    }
    return {
      taskId: t.taskId,
      status: t.status,
      statusMessage: mensagem,
      createdAt: t.createdAt,
      lastUpdatedAt: t.lastUpdatedAt,
      ttl: this.#vidaMs,
      pollInterval: INTERVALO_DE_CONSULTA_MS,
      ttlMs: this.#vidaMs,
      pollIntervalMs: INTERVALO_DE_CONSULTA_MS,
    };
  }
}

/**
 * A resposta do `tools/call` que virou tarefa. O `content: []` só existe para o SDK aceitar o resultado; o
 * TransporteComTarefas o tira na saída (o fio fica igual ao do laboratório).
 */
export function respostaDeTarefaCriada(visao: VisaoDaTarefa): CallToolResult {
  return { content: [], resultType: "task", task: visao, ...visao } as unknown as CallToolResult;
}

/** A visão de uma resposta de tarefa criada (a que volta do dono pelo canal), ou undefined. */
export function tarefaDaResposta(r: CallToolResult | null | undefined): VisaoDaTarefa | undefined {
  const x = r as (CallToolResult & { resultType?: unknown; task?: unknown }) | null | undefined;
  if (!x || x.resultType !== "task" || x.task === null || typeof x.task !== "object") return undefined;
  const t = x.task as Partial<VisaoDaTarefa>;
  return typeof t.taskId === "string" && typeof t.status === "string" ? (t as VisaoDaTarefa) : undefined;
}

/**
 * O cliente desta chamada declarou a extensão de tarefas NO PEDIDO? (Só a era de 2026 traz as capacidades no pedido; o
 * laboratório seguiu a mesma regra. Na de 2025, nunca: o comportamento de hoje.)
 */
export function clientePedeTarefa(mcp: ServerContext): boolean {
  try {
    const envelope = mcp.mcpReq.envelope as Record<string, unknown> | undefined;
    const capacidades = envelope?.[CLIENT_CAPABILITIES_META_KEY] as (ClientCapabilities & { extensions?: Record<string, unknown> }) | undefined;
    const ext = capacidades?.extensions;
    return ext !== null && typeof ext === "object" && ext[EXTENSAO_DE_TAREFAS] !== undefined && ext[EXTENSAO_DE_TAREFAS] !== null;
  } catch {
    return false;
  }
}

/** A resposta do `tasks/get` (e do `tasks/cancel`) no fio: a visão, a mesma dentro de `task` e, terminada, `result`. */
export function respostaDaConsulta(c: ConsultaDaTarefa): Record<string, unknown> {
  return { ...c.visao, task: c.visao, ...(c.resultado ? { result: c.resultado } : {}) };
}

const PARAMETROS_DA_CONSULTA = z.looseObject({ taskId: z.string().min(1).max(100) });

/** A consulta, no dono ou na leitora (que pergunta ao dono pelo canal). */
async function consultar(ctx: Contexto, metodo: "tasks/get" | "tasks/cancel", taskId: string): Promise<ConsultaDaTarefa> {
  const local = metodo === "tasks/get" ? ctx.tarefas.consultar(taskId) : ctx.tarefas.cancelar(taskId);
  if (local) return local;
  if (ctx.tarefas.ehRemota(taskId)) {
    const perguntar = ctx.ehLeitor ? () => ctx.consultarTarefaNoDono(metodo, taskId) : undefined;
    const remota = await ctx.tarefas.consultarRemota(taskId, perguntar);
    if (remota) return remota;
  }
  throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Tarefa desconhecida: ${taskId.slice(0, 100)}`);
}

/**
 * Cada McpServer atende `tasks/get` e `tasks/cancel` (forma de 3 argumentos do SDK, a das extensões). Na era de 2026,
 * declara também a extensão nas capacidades (o laboratório declarou); na de 2025, não há tarefa (nada muda).
 */
export function registrarTarefas(server: McpServer, ctx: Contexto, era: string | undefined): void {
  if (era === "modern") server.server.registerCapabilities({ extensions: { [EXTENSAO_DE_TAREFAS]: {} } } as Parameters<typeof server.server.registerCapabilities>[0]);
  for (const metodo of ["tasks/get", "tasks/cancel"] as const) {
    server.server.setRequestHandler(metodo, { params: PARAMETROS_DA_CONSULTA }, async (params) => respostaDaConsulta(await consultar(ctx, metodo, params.taskId)));
  }
}

/**
 * O transporte do servidor, com um ajuste na saída: a resposta de tarefa criada sai sem o `content: []` (e sem os outros
 * campos de resultado de ferramenta), como no laboratório. O resto passa como veio.
 */
export class TransporteComTarefas implements Transport {
  readonly interno: Transport;
  onclose?: (() => void) | undefined;
  onerror?: ((error: Error) => void) | undefined;
  onmessage?: (<T extends JSONRPCMessage>(message: T, extra?: MessageExtraInfo) => void) | undefined;
  setProtocolVersion?: ((version: string) => void) | undefined;

  constructor(interno: Transport) {
    this.interno = interno;
    interno.onmessage = (m, extra) => this.onmessage?.(m, extra);
    interno.onclose = () => this.onclose?.();
    interno.onerror = (e) => this.onerror?.(e);
    if (interno.setProtocolVersion) this.setProtocolVersion = (v) => interno.setProtocolVersion?.(v);
  }

  get sessionId(): string | undefined {
    return this.interno.sessionId;
  }

  start(): Promise<void> {
    return this.interno.start();
  }

  close(): Promise<void> {
    return this.interno.close();
  }

  send(message: JSONRPCMessage, options?: TransportSendOptions): Promise<void> {
    return this.interno.send(paraOFio(message), options);
  }
}

/** A resposta de tarefa criada sem os campos de resultado de ferramenta; qualquer outra mensagem, como veio. */
export function paraOFio(m: JSONRPCMessage): JSONRPCMessage {
  const r = (m as { result?: unknown }).result as Record<string, unknown> | undefined;
  if (!r || typeof r !== "object" || r.resultType !== "task") return m;
  const { content: _c, structuredContent: _s, isError: _e, ...resto } = r;
  return { ...m, result: resto } as JSONRPCMessage;
}
