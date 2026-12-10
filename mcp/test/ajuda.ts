// Montagem comum dos testes: pasta temporária, cofre em memória, socket falso e cliente MCP em memória.
// Nada aqui toca a pasta de dados de verdade, o cofre de verdade ou a rede.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, type McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { BufferJSON, initAuthCreds } from "@whiskeysockets/baileys";
import { CofreEmMemoria, type Cofre } from "../src/cofre.ts";
import type { Config } from "../src/config.ts";
import type { ModeloEsperado } from "../src/modelo.ts";
import type { CarregarMotor, DecodificarAudio } from "../src/transcricao.ts";
import type { CaixaPreta } from "../src/caixa-preta.ts";
import type { CarregarSqlite } from "../src/busca.ts";
import { Contexto } from "../src/contexto.ts";
import { RegistroAcoes } from "../src/registro-acoes.ts";
import type { Sessao } from "../src/sessao.ts";
import { fabricaDeServidor, type RegistroExtra } from "../src/servidor.ts";
import type { Temporizador } from "../src/transporte.ts";
import { fabricaFalsa, type SocketFalso } from "./socket-falso.ts";
import { chaveDaMensagem } from "../src/ferramentas/lote.ts";
import { codigoDeConversa, confirmacaoPeloChat, lerLote } from "../ui/edicao.js";

export const DONO = "5511988887777";
export const ANA = "5511912345678";
export const BETO = "5521987654321";
export const GRUPO = "120363000000000001@g.us";
export const OUTRO_GRUPO = "120363000000000002@g.us";
export const pn = (n: string) => `${n}@s.whatsapp.net`;

export interface Montagem {
  dir: string;
  config: Config;
  ctx: Contexto;
  fabrica: ReturnType<typeof fabricaFalsa>;
  caminhoRegistro: string;
  socket(): SocketFalso;
  fechar(): Promise<void>;
}

export interface OpcoesMontagem {
  /** Grava credenciais pareadas antes da partida (padrão true). */
  pareada?: boolean;
  /** Reaproveita a pasta (segundo processo). */
  dir?: string;
  pid?: number;
  cofre?: Cofre;
  chaveHex?: string;
  temporizador?: Temporizador;
  intervaloDoLockMs?: number;
  limiteDiario?: number;
  /** Relógio dos pedidos (validade de 10 min). */
  agora?: () => number;
  /** "Digitando…" antes de enviar (padrão nos testes: 5 ms). */
  esperaDigitandoMs?: () => number;
  /** Quanto o wa_confirmar do pareamento espera o primeiro QR (padrão do servidor: 20 s). */
  esperaDoQrMs?: number;
  /** Teto de mensagens por conversa (padrão 500 nos testes, de propósito: o do servidor é 5.000 desde a 0.9.2). */
  maxMensagens?: number;
  /** Conversas novas por dia (wa_iniciar_conversa; padrão 5). */
  limiteNovasConversas?: number;
  /** 0.13.0: pedidos de histórico por dia (padrão 30). */
  pedidosDeHistoricoPorDia?: number;
  /** Quanto o wa_buscar_historico espera a resposta do celular (padrão do servidor: 20 s). */
  esperaDoHistoricoMs?: number;
  /** O `fetch` do download de mídia (0.7.0, parte 2). Padrão nos testes: um que recusa tudo (nada de rede). */
  buscarMidia?: typeof fetch;
  /** 0.7.0, parte 3: idioma da transcrição (padrão pt). */
  idiomaTranscricao?: string;
  /** 0.7.0, parte 3: motor, decodificador, download do modelo e espera da transcrição (padrão nos testes: nada de rede nem motor de verdade). */
  carregarMotor?: CarregarMotor;
  decodificarAudio?: DecodificarAudio;
  buscarModelo?: typeof fetch;
  modeloEsperado?: ModeloEsperado;
  esperaDaTranscricaoMs?: number;
  /** 0.7.3: a caixa-preta do processo (padrão: a do Contexto, só na memória). */
  caixaPreta?: CaixaPreta;
  /** 0.8.0: carrega o `node:sqlite` da busca (padrão: o do Node). */
  carregarSqlite?: CarregarSqlite;
  /** 0.15.0: quanto o pedido da agenda espera os contatos (padrão nos testes: 300 ms). */
  esperaDosContatosMs?: number;
  /** 0.22.0: o motor do turno do robô (prazo curto, fila, e o comando que o Claude Code simulado recebe). */
  robo?: NonNullable<import("../src/contexto.ts").OpcoesContexto["robo"]>;
  /** 0.22.0, ticket 05: os campos dos avisos (silêncio, limite por dia, horas para cobrar). */
  avisos?: Partial<Pick<Config, "horasDeSilencio" | "limiteDeAvisos" | "horasParaCobrar">>;
  /** 0.22.0: caminho do Claude Code (o campo da extensão): nos testes, um executável falso. */
  caminhoDoClaude?: string;
  /** 0.23.0, ticket 02: a régua de certeza do atendente (campo da extensão; padrão 85). */
  reguaDeCerteza?: number;
  /** 0.23.0, ticket 03: atender quem não está nos contatos e escreveu primeiro (campo da extensão; padrão desligado). */
  atenderDesconhecidos?: boolean;
  /** 0.23.0, ticket 03: conversas novas atendidas por dia (campo da extensão; padrão 30). */
  limiteNovasAtendidas?: number;
  /** 0.24.0, ticket 02: o campo "Pasta do robô" da extensão (padrão: vazio). */
  pastaDoRobo?: string;
  /** 0.23.0, ticket 03: o espaçamento dos envios a terceiros (padrão nos testes: sem espera, para os testes antigos não esperarem). */
  envioALeads?: { intervaloMs?: number; esperar?: (ms: number) => Promise<void> };
  /** 0.27.0, ticket 05: os prazos e as esperas das tarefas (padrão: os do servidor). */
  tarefas?: import("../src/tarefas.ts").OpcoesDasTarefas;
  /** 0.29.0: as skills da cópia (padrão: as do pacote; `null`: nenhuma). */
  skills?: import("../src/contexto.ts").OpcoesContexto["skills"];
}

/** `fetch` de mídia que recusa: teste que não injeta um servidor falso não baixa nada. */
const semMidia: typeof fetch = async () => {
  throw new Error("Teste tentou baixar mídia sem servidor falso.");
};

/** Motor e download do modelo que recusam: teste que não injeta os seus nunca carrega o motor de verdade nem baixa nada. */
const semMotor: CarregarMotor = async () => {
  throw new Error("Teste tentou carregar o motor de transcrição sem um motor falso.");
};
const semModelo: typeof fetch = async () => {
  throw new Error("Teste tentou baixar o modelo sem servidor falso.");
};

export const CHAVE_TESTE = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";

/** Credenciais de uma sessão já pareada (o `me` é o que o pair-success grava). */
export async function gravarSessaoPareada(sessao: Sessao): Promise<void> {
  const creds = { ...initAuthCreds(), me: { id: `${DONO}:7@s.whatsapp.net`, name: "Dono Teste" } };
  await sessao.set({ creds: JSON.stringify(creds, BufferJSON.replacer) });
}

export async function montar(opcoes: OpcoesMontagem = {}): Promise<Montagem> {
  const dir = opcoes.dir ?? mkdtempSync(join(tmpdir(), "wa-teste-"));
  const config: Config = { dirDados: join(dir, "dados"), dirLogs: join(dir, "logs"), maxMensagens: opcoes.maxMensagens ?? 500, limiteDiario: opcoes.limiteDiario ?? 30, limiteNovasConversas: opcoes.limiteNovasConversas ?? 5, pedidosDeHistoricoPorDia: opcoes.pedidosDeHistoricoPorDia ?? 30, avisos: [], socketDeTeste: false, idiomaTranscricao: opcoes.idiomaTranscricao ?? "pt", horasDeSilencio: opcoes.avisos && "horasDeSilencio" in opcoes.avisos ? opcoes.avisos.horasDeSilencio! : { inicio: 22, fim: 8 }, limiteDeAvisos: opcoes.avisos?.limiteDeAvisos ?? 5, horasParaCobrar: opcoes.avisos?.horasParaCobrar ?? 24, reguaDeCerteza: opcoes.reguaDeCerteza ?? 85, atenderDesconhecidos: opcoes.atenderDesconhecidos ?? false, limiteNovasAtendidas: opcoes.limiteNovasAtendidas ?? 30 };
  if (opcoes.caminhoDoClaude) config.caminhoDoClaude = opcoes.caminhoDoClaude;
  if (opcoes.pastaDoRobo !== undefined) config.pastaDoRobo = opcoes.pastaDoRobo;
  const caminhoRegistro = join(config.dirLogs, "acoes.jsonl");
  const fabrica = fabricaFalsa();
  const ctx = new Contexto({
    config,
    cofre: opcoes.cofre ?? new CofreEmMemoria(opcoes.chaveHex ?? CHAVE_TESTE),
    criarSocket: fabrica.criar,
    registro: new RegistroAcoes(caminhoRegistro, () => {}),
    ...(opcoes.pid !== undefined ? { pid: opcoes.pid } : {}),
    ...(opcoes.temporizador ? { temporizador: opcoes.temporizador } : {}),
    ...(opcoes.intervaloDoLockMs ? { intervaloDoLockMs: opcoes.intervaloDoLockMs } : {}),
    ...(opcoes.agora ? { agora: opcoes.agora } : {}),
    esperaDigitandoMs: opcoes.esperaDigitandoMs ?? (() => 5),
    ...(opcoes.esperaDoQrMs !== undefined ? { esperaDoQrMs: opcoes.esperaDoQrMs } : {}),
    ...(opcoes.esperaDoHistoricoMs !== undefined ? { esperaDoHistoricoMs: opcoes.esperaDoHistoricoMs } : {}),
    // Nunca a pasta Downloads de verdade: a da montagem, na pasta temporária.
    pastaDeDownloads: join(dir, "Downloads", "WhatsApp Claude"),
    // 0.16.0: a casa é a pasta temporária: o wa_enviar_arquivo só envia de dir/Documents, dir/Downloads...
    casa: dir,
    buscarMidia: opcoes.buscarMidia ?? semMidia,
    carregarMotor: opcoes.carregarMotor ?? semMotor,
    ...(opcoes.decodificarAudio ? { decodificarAudio: opcoes.decodificarAudio } : {}),
    buscarModelo: opcoes.buscarModelo ?? semModelo,
    ...(opcoes.modeloEsperado ? { modeloEsperado: opcoes.modeloEsperado } : {}),
    ...(opcoes.esperaDaTranscricaoMs !== undefined ? { esperaDaTranscricaoMs: opcoes.esperaDaTranscricaoMs } : {}),
    ...(opcoes.caixaPreta ? { caixaPreta: opcoes.caixaPreta } : {}),
    ...(opcoes.carregarSqlite ? { carregarSqlite: opcoes.carregarSqlite } : {}),
    esperaDosContatosMs: opcoes.esperaDosContatosMs ?? 300,
    // 0.22.0: sem janela de junção por padrão (cada mensagem vira um turno na hora); o v0220-reforco liga a janela.
    robo: { ...opcoes.robo, conversa: { janelaMs: 0, ...opcoes.robo?.conversa } },
    envioALeads: { intervaloMs: 0, ...opcoes.envioALeads },
    ...(opcoes.tarefas ? { tarefas: opcoes.tarefas } : {}),
    ...(opcoes.skills !== undefined ? { skills: opcoes.skills } : {}),
  });
  // Como o stdio.ts: a fábrica nasce na partida e enche o registro de ferramentas (o canal do dono executa por ele).
  fabricaDeServidor(ctx);
  if (opcoes.pareada ?? true) await gravarSessaoPareada((await ctx.nucleo()).sessao);
  return {
    dir,
    config,
    ctx,
    fabrica,
    caminhoRegistro,
    socket: () => fabrica.ultimo(),
    async fechar() {
      await ctx.encerrar();
      if (!opcoes.dir) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Parte e abre a conexão no socket falso. `grupos`: os grupos que o WhatsApp devolve (buscados ao conectar). */
export async function conectar(m: Montagem, opcoes: { grupos?: SocketFalso["grupos"] } = {}): Promise<SocketFalso> {
  await m.ctx.partida();
  const s = m.socket();
  if (opcoes.grupos) s.grupos = opcoes.grupos;
  s.user = { id: `${DONO}:7@s.whatsapp.net`, name: "Dono Teste" };
  s.abrir();
  return s;
}

/** Espera o transporte processar o que já foi disparado. */
export async function assentar(m: Montagem): Promise<void> {
  await m.ctx.transporte?.esperar();
}

/** 0.27.0: o formulário que o servidor pediu ao cliente (elicitation, modo form), como o app o recebe. */
export interface FormularioPedido {
  message: string;
  requestedSchema: { type: "object"; properties: Record<string, Record<string, unknown>>; required?: string[] };
}

/**
 * 0.27.0: o que o dono faz no formulário. `aceitar` com o conteúdo (sem conteúdo: os valores que já vieram preenchidos,
 * como quem só clica em aceitar), `recusar`, `fechar` (o app manda "cancel") ou `sem_resposta` (o app nunca responde:
 * foi o que a aba Code fez ao fechar, na prova do ticket 01).
 */
export type RespostaDoDono = { acao: "aceitar"; conteudo?: Record<string, unknown> } | { acao: "recusar" } | { acao: "fechar" } | { acao: "sem_resposta" };

export interface OpcoesCliente {
  /** O cliente declara MCP Apps (como o app do Claude; o cartão do pareamento). Padrão: true. */
  comTela?: boolean;
  /** 0.27.0: o cliente declara formulário (elicitation, modo form), como a aba Code. Padrão: true (ticket 04). */
  comFormulario?: boolean;
  /**
   * 0.27.0: como o dono responde a cada formulário, pelo handler do SDK (padrão: aceitar como veio). Pode mexer no mundo
   * antes de responder. Com ele, o padrão passa a ser a era de 2025 (o SDK pede o formulário no meio da chamada).
   */
  aoFormulario?: (f: FormularioPedido) => RespostaDoDono | Promise<RespostaDoDono>;
  /**
   * 0.27.0: protocolo de 2026 (como a aba Code fala com um servidor que serve as duas eras). Padrão (ticket 04): a de 2026,
   * menos com `aoFormulario`, que fica na de 2025.
   */
  moderno?: boolean;
  /**
   * 0.27.0, ticket 03: como o servidor é servido. Padrão: as duas eras (`serveStdio`, o padrão da extensão desde o ticket
   * 03); `so2025`: só a de 2025, um servidor ligado direto ao transporte (`WA_PROTOCOLO=2025`, o padrão até a 0.26).
   */
  so2025?: boolean;
  /**
   * 0.27.0: no protocolo de 2026, o cliente não responde ao formulário sozinho: o teste faz o papel do app (a primeira
   * chamada devolve o formulário; `clicar`, `recusar` e `fechar` montam a volta). Padrão (ticket 04): ligado quando nem
   * `moderno`, nem `aoFormulario`, nem `so2025` foram ditos.
   */
  manual?: boolean;
  extras?: readonly RegistroExtra[];
}

/** Capacidade de MCP Apps que o app do Claude declara. */
export const CAPACIDADE_DE_TELA = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } };

/** 0.27.0: capacidade de formulário que a aba Code declarou na prova (`elicitation: {form: {}, url: {}}`; aqui só o form). */
export const CAPACIDADE_DE_FORMULARIO = { elicitation: { form: {} } };

/** Os valores que o formulário já traz preenchidos (o `default` de cada campo). */
export function valoresPreenchidos(f: FormularioPedido): Record<string, unknown> {
  return Object.fromEntries(Object.entries(f.requestedSchema.properties).filter(([, p]) => "default" in p).map(([k, p]) => [k, p.default]));
}

/**
 * Um cliente MCP do teste, como o app do Claude. Padrão (0.27.0, ticket 04): a aba Code, que declara cartão e
 * formulário, na era de 2026, com o teste no papel do app (ver OpcoesCliente).
 */
export async function conectarCliente(
  ctx: Contexto,
  opcoes: OpcoesCliente = {},
): Promise<{ cliente: Client; formularios: FormularioPedido[]; fechar(): Promise<void> }> {
  const fabrica = fabricaDeServidor(ctx, opcoes.extras);
  const [doCliente, doServidor] = InMemoryTransport.createLinkedPair();
  let server: McpServer | undefined;
  let alca: { close(): Promise<void> } | undefined;
  if (!opcoes.so2025) alca = serveStdio(fabrica, { transport: doServidor });
  else {
    server = fabrica();
    await server.connect(doServidor);
  }
  const comFormulario = opcoes.comFormulario ?? true;
  // Sem nada dito: a aba Code na era de 2026, com o teste no papel do app. Com `aoFormulario`, a era de 2025 (o SDK
  // responde pelo handler). Com a era escolhida, o SDK responde sozinho, salvo `manual`.
  const padrao = opcoes.moderno === undefined && opcoes.aoFormulario === undefined && !opcoes.so2025;
  const moderno = opcoes.moderno ?? padrao;
  const manual = opcoes.manual ?? padrao;
  const capacidades = { ...((opcoes.comTela ?? true) ? CAPACIDADE_DE_TELA : {}), ...(comFormulario ? CAPACIDADE_DE_FORMULARIO : {}) };
  const cliente = new Client(
    { name: "teste", version: "0.0.0" },
    {
      ...(Object.keys(capacidades).length > 0 ? { capabilities: capacidades } : {}),
      ...(moderno ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {}),
      ...(manual ? { inputRequired: { autoFulfill: false } } : {}),
    },
  );
  if (manual) clientesManuais.add(cliente);
  const formularios: FormularioPedido[] = [];
  if (comFormulario) {
    cliente.setRequestHandler("elicitation/create", async (pedido) => {
      const f = pedido.params as unknown as FormularioPedido;
      formularios.push(f);
      const r = opcoes.aoFormulario ? await opcoes.aoFormulario(f) : ({ acao: "aceitar" } as RespostaDoDono);
      if (r.acao === "aceitar") return { action: "accept", content: (r.conteudo ?? valoresPreenchidos(f)) as Record<string, string | number | boolean | string[]> };
      if (r.acao === "recusar") return { action: "decline" };
      if (r.acao === "fechar") return { action: "cancel" };
      return new Promise<never>(() => {});
    });
  }
  await cliente.connect(doCliente);
  return {
    cliente,
    formularios,
    fechar: async () => {
      await cliente.close();
      await server?.close();
      await alca?.close();
    },
  };
}

/** Chama uma ferramenta e devolve o structuredContent (falha o teste se vier erro e `erro` não for esperado). */
export async function chamar(cliente: Client, nome: string, args: Record<string, unknown> = {}, esperaErro = false): Promise<Record<string, unknown>> {
  const r = await chamarCru(cliente, nome, args);
  if (Boolean(r.isError) !== esperaErro) throw new Error(`${nome}: isError=${String(r.isError)} ${JSON.stringify(r.content)}`);
  return (r.structuredContent ?? {}) as Record<string, unknown>;
}

/** Temporizador manual: o teste avança o relógio. */
export class RelogioFalso implements Temporizador {
  agoraMs = Date.now();
  #fila: Array<{ quando: number; f: () => void; id: number }> = [];
  #seq = 0;
  setTimeout(f: () => void, ms: number) {
    const id = ++this.#seq;
    this.#fila.push({ quando: this.agoraMs + ms, f, id });
    return { id, unref() {} };
  }
  clearTimeout(t: unknown) {
    const id = (t as { id?: number } | undefined)?.id;
    this.#fila = this.#fila.filter((x) => x.id !== id);
  }
  agora() {
    return this.agoraMs;
  }
  get pendentes(): number[] {
    return this.#fila.map((x) => x.quando - this.agoraMs);
  }
  avancar(ms: number): void {
    this.agoraMs += ms;
    const vencidos = this.#fila.filter((x) => x.quando <= this.agoraMs).sort((a, b) => a.quando - b.quando);
    this.#fila = this.#fila.filter((x) => x.quando > this.agoraMs);
    for (const v of vencidos) v.f();
  }
}

export type Resultado = {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
  /** 0.27.0: o formulário (`input_required`) que uma das 18 ações devolve na era de 2026, com o teste no papel do app. */
  resultType?: string;
  inputRequests?: Record<string, { method?: string; params?: FormularioPedido }>;
  requestState?: string;
};

/** 0.27.0: de que chamada veio cada formulário (o `clicar` repete a mesma ferramenta, com os mesmos argumentos). */
const chamadaDoFormulario = new WeakMap<object, { cliente: Client; nome: string; args: Record<string, unknown> }>();

/** Na era de 2026 todo resultado traz o `serverInfo` no `_meta`: o teste olha só o que a ferramenta pôs lá. */
function semServerInfo(r: Resultado): Resultado {
  const meta = r._meta;
  if (!meta || !("io.modelcontextprotocol/serverInfo" in meta)) return r;
  const { ["io.modelcontextprotocol/serverInfo"]: _, ...resto } = meta;
  const { _meta: __, ...semMeta } = r;
  return Object.keys(resto).length > 0 ? { ...semMeta, _meta: resto } : semMeta;
}

/** Os clientes em que o teste faz o papel do app (era de 2026, sem o SDK responder ao formulário sozinho). */
const clientesManuais = new WeakSet<Client>();

/**
 * tools/call. No cliente manual, cru, com o `input_required` permitido (o teste faz o papel do app); nos outros, o
 * `callTool` de sempre (na era de 2026, o SDK responde ao formulário pelo handler e repete a chamada sozinho).
 */
async function chamadaCrua(cliente: Client, params: Record<string, unknown>): Promise<Resultado> {
  if (!clientesManuais.has(cliente)) return semServerInfo((await cliente.callTool(params as { name: string; arguments?: Record<string, unknown> })) as unknown as Resultado);
  const r = (await (cliente as unknown as { request(r: unknown, o?: unknown): Promise<unknown> }).request({ method: "tools/call", params }, { allowInputRequired: true })) as Resultado;
  return semServerInfo(r);
}

/** Chama uma ferramenta e devolve o resultado cru (com `_meta`; numa das 18 ações, o formulário que o app mostraria). */
export async function chamarCru(cliente: Client, nome: string, args: Record<string, unknown> = {}): Promise<Resultado> {
  const r = await chamadaCrua(cliente, { name: nome, arguments: args });
  if (ehFormularioDoApp(r)) chamadaDoFormulario.set(r, { cliente, nome, args });
  return r;
}

/** 0.27.0: o resultado é o formulário do app (a primeira chamada de uma das 18 ações)? */
export function ehFormularioDoApp(r: Resultado): boolean {
  return r.resultType === "input_required";
}

/** 0.27.0: o formulário que a ferramenta pediu (o corpo, `message`, e os campos, `requestedSchema`). */
export function formularioDe(r: Resultado): FormularioPedido {
  const f = r.inputRequests?.confirmar?.params;
  if (!ehFormularioDoApp(r) || !f) throw new Error(`sem formulário: ${JSON.stringify(r)}`);
  return f;
}

/** 0.27.0: a volta do formulário, como o app a monta: a mesma ferramenta, os mesmos argumentos, a resposta e o `requestState`. */
export async function responderAoFormulario(previa: Resultado, resposta: { action: "accept"; content: Record<string, unknown> } | { action: "decline" | "cancel" }): Promise<Resultado> {
  const chamada = chamadaDoFormulario.get(previa);
  if (!chamada) throw new Error(`formulário que não veio de chamarCru: ${JSON.stringify(previa)}`);
  return chamadaCrua(chamada.cliente, { name: chamada.nome, arguments: chamada.args, requestState: previa.requestState, inputResponses: { confirmar: resposta } });
}

/**
 * 0.27.0: o que o dono deixa no formulário ao aceitar: o que já veio preenchido, a caixa de confirmação marcada e, se o
 * teste passar `texto`, o texto editado (no lote, a decisão canônica, que vira as caixas e os campos de cada conversa).
 */
export function aceiteDe(f: FormularioPedido, texto?: string): Record<string, unknown> {
  const campos = valoresPreenchidos(f);
  if ("confirmo" in f.requestedSchema.properties) campos.confirmo = true;
  if (texto === undefined) return campos;
  if ("texto" in f.requestedSchema.properties) return { ...campos, texto };
  const { enviar, mensagens } = lerLote(texto);
  enviar.forEach((marca, i) => {
    campos[`enviar_${i + 1}`] = marca;
    mensagens[i]!.forEach((m, k) => (campos[chaveDaMensagem(i, k, mensagens[i]!.length)] = m));
  });
  return campos;
}

/** O id do pedido de uma prévia do cartão (no structuredContent) ou de um formulário (no `requestState`), e o código do cartão (só no `_meta`). */
export function pedidoDa(previa: Resultado): { id: string; codigo: string } {
  if (ehFormularioDoApp(previa)) {
    const id = /^wa1\.([0-9a-f]{8})\./.exec(String(previa.requestState))?.[1];
    if (!id) throw new Error(`formulário sem pedido: ${JSON.stringify(previa)}`);
    return { id, codigo: "" };
  }
  const id = previa.structuredContent?.pedido;
  const codigo = previa._meta?.codigo;
  if (typeof id !== "string" || typeof codigo !== "string") throw new Error(`sem prévia: ${JSON.stringify(previa)}`);
  return { id, codigo };
}

/**
 * O "sim" do dono. 0.27.0: num formulário (as 18 ações), aceitar com o que veio (ou com `texto` editado); no cartão (só o
 * pareamento), o clique que o cartão faz quando o app tem serverTools.
 */
export async function clicar(cliente: Client, previa: Resultado, texto?: string): Promise<Resultado> {
  if (ehFormularioDoApp(previa)) return responderAoFormulario(previa, { action: "accept", content: aceiteDe(formularioDe(previa), texto) });
  const { id, codigo } = pedidoDa(previa);
  if (texto !== undefined) throw new Error("o cartão (só o pareamento) não tem texto");
  return chamarCru(cliente, "wa_confirmar_tela", { id, codigo });
}

/** 0.27.0: o dono recusa o formulário (nada acontece). */
export const recusar = (previa: Resultado): Promise<Resultado> => responderAoFormulario(previa, { action: "decline" });

/** 0.27.0: o dono fecha o formulário (o app manda "cancel"; nada acontece). */
export const fechar = (previa: Resultado): Promise<Resultado> => responderAoFormulario(previa, { action: "cancel" });

/**
 * 0.16.0: o caminho do chat (aba Code, cartão sem serverTools), que desde a 0.27.0 só existe no pareamento: a mensagem
 * que o cartão manda (confirmacaoPeloChat, com o código DE CONVERSA) e a chamada do wa_confirmar que o modelo faz com ela.
 * Num formulário, é o aceite (o caminho da aba Code para as 18 ações).
 */
export async function confirmarPeloChat(cliente: Client, previa: Resultado, texto?: string): Promise<Resultado> {
  if (ehFormularioDoApp(previa)) return clicar(cliente, previa, texto);
  const { id, codigo } = pedidoDa(previa);
  const mensagem = confirmacaoPeloChat(id, codigo);
  const doChat = /código ([0-9a-f]+)/.exec(mensagem)![1]!;
  return chamarCru(cliente, "wa_confirmar", { id, codigo: doChat });
}

/** 0.16.0: o id e o código DE CONVERSA de uma prévia do cartão (o que chega ao modelo na mensagem do cartão do pareamento). */
export async function pedidoPeloChat(previa: Resultado): Promise<{ id: string; codigo: string }> {
  const { id, codigo } = pedidoDa(previa);
  return { id, codigo: codigoDeConversa(codigo) };
}

/** Liga o envio com o "sim" do dono no formulário do wa_envio. */
export async function ligarEnvio(cliente: Client): Promise<void> {
  const r = await clicar(cliente, await chamarCru(cliente, "wa_envio", { ligar: true }));
  if (r.isError) throw new Error(`não ligou o envio: ${JSON.stringify(r)}`);
}

export const textoDe = (r: Resultado): string => (r.content ?? []).map((b) => b.text ?? "").join("\n");

// ---- 0.27.0, ticket 05: cliente cru da era de 2026, que declara tarefas no pedido (como a aba Code na prova) ----

/** A capacidade de tarefas que a aba Code declarou em cada pedido, na prova do ticket 01. */
export const CAPACIDADE_DE_TAREFAS = { extensions: { "io.modelcontextprotocol/tasks": {} } };

/** Um cliente JSON-RPC cru: o SDK do cliente não conhece tarefas, então o teste fala o fio, como a aba Code falou. */
export interface ClienteCru {
  /** Manda um pedido com o envelope de 2026 e devolve o `result` (rejeita com o `error`). */
  pedir(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Tudo o que chegou do servidor, como chegou no fio. */
  recebidas: Array<Record<string, unknown>>;
  fechar(): Promise<void>;
}

export interface OpcoesClienteCru {
  /** Declara a extensão de tarefas no pedido (padrão: true). */
  tarefas?: boolean;
  /** Declara MCP Apps (padrão: true). */
  comTela?: boolean;
  /** Declara formulário (padrão: true, como a aba Code). */
  comFormulario?: boolean;
}

/** Liga um cliente cru ao servidor servido como na extensão (as duas eras, com o transporte que ajusta as tarefas). */
export async function conectarClienteCru(ctx: Contexto, opcoes: OpcoesClienteCru = {}): Promise<ClienteCru> {
  const { TransporteComTarefas } = await import("../src/tarefas.ts");
  const fabrica = fabricaDeServidor(ctx);
  const [doCliente, doServidor] = InMemoryTransport.createLinkedPair();
  const alca = serveStdio(fabrica, { transport: new TransporteComTarefas(doServidor) });
  const capacidades = {
    ...((opcoes.comFormulario ?? true) ? CAPACIDADE_DE_FORMULARIO : {}),
    extensions: {
      ...((opcoes.comTela ?? true) ? CAPACIDADE_DE_TELA.extensions : {}),
      ...((opcoes.tarefas ?? true) ? CAPACIDADE_DE_TAREFAS.extensions : {}),
    },
  };
  const envelope = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "teste-cru", version: "0.0.0" },
    "io.modelcontextprotocol/clientCapabilities": capacidades,
  };
  const recebidas: Array<Record<string, unknown>> = [];
  const pendentes = new Map<number, { ok: (r: Record<string, unknown>) => void; falha: (e: Error) => void }>();
  doCliente.onmessage = (m) => {
    const x = m as Record<string, unknown>;
    recebidas.push(x);
    const p = typeof x.id === "number" ? pendentes.get(x.id) : undefined;
    if (!p) return;
    pendentes.delete(x.id as number);
    if (x.error) p.falha(Object.assign(new Error(String((x.error as { message?: unknown }).message)), { erro: x.error }));
    else p.ok(x.result as Record<string, unknown>);
  };
  await doCliente.start();
  let id = 0;
  return {
    recebidas,
    pedir(method, params = {}) {
      const n = ++id;
      return new Promise((ok, falha) => {
        pendentes.set(n, { ok, falha });
        void doCliente.send({ jsonrpc: "2.0", id: n, method, params: { ...params, _meta: { ...envelope, ...(params._meta as Record<string, unknown> | undefined) } } } as never);
      });
    },
    async fechar() {
      await doCliente.close();
      await alca.close();
    },
  };
}

/** Consulta a tarefa (tasks/get) até ela terminar; devolve todas as consultas, a última com o `result`. */
export async function acompanharTarefa(c: ClienteCru, taskId: string, opcoes: { intervaloMs?: number; maximoMs?: number } = {}): Promise<Array<Record<string, unknown>>> {
  const consultas: Array<Record<string, unknown>> = [];
  const fim = Date.now() + (opcoes.maximoMs ?? 10_000);
  for (;;) {
    const r = await c.pedir("tasks/get", { taskId });
    consultas.push(r);
    if (r.status !== "working") return consultas;
    if (Date.now() > fim) throw new Error(`a tarefa não terminou: ${JSON.stringify(r)}`);
    await new Promise((pronto) => setTimeout(pronto, opcoes.intervaloMs ?? 10));
  }
}
