// Ajudantes comuns a todas as ferramentas (adaptado do MCP do Instagram, src/respostas.ts):
// - registrarLeitura / registrarEscritaDireta / registrarEscrita (0.27.0: com o formulário do app; só o pareamento com
//   cartão) / registrarApoioDeConfirmacao, que já põem as anotações, o prefixo wa_ e, nas de cartão, o endereço do cartão;
// - respostaJson: structuredContent + o mesmo JSON em texto;
// - todo erro vira resultado `isError` com texto limpo de segredos, e TAMBÉM em structuredContent:
//   na aba Code o modelo só lê o structuredContent (lição do Instagram).
//
// 0.6.0: todo registrar* também põe a ferramenta no registro do processo (`ctx.ferramentas`, nome -> {schema,
// manipulador}), que é o que o canal do dono pode executar, validado pelo MESMO schema zod. E o envoltório decide:
// num leitor, a chamada vai inteira ao dono pelo canal e o resultado dele volta como veio; se o canal não responde, a
// leitura é respondida localmente e o resto recusa com FRASE_DO_LEITOR, sem executar nada (nem criar pedido).
// O contexto do pedido MCP (`ServerContext`) só servia para saber se o cliente mostra cartões (`clienteTemTela`); os
// manipuladores agora recebem `Chamada` ({temTela, viaCanal}), igual para quem chamou direto e para quem veio pelo canal.
//
// 0.7.3: este é o ponto único por onde passa toda ferramenta: a caixa-preta anota o NOME de cada uma do começo ao fim
// (quem chamou direto, quem veio pelo canal e o leitor que espera o dono), sem tocar no resultado nem nos erros.

import {
  CLIENT_CAPABILITIES_META_KEY,
  type CallToolResult,
  type ClientCapabilities,
  type McpServer,
  type RegisteredTool,
  type ServerContext,
  type StandardSchemaV1,
  type StandardSchemaWithJSON,
  type ToolAnnotations,
  type ToolCallback,
} from "@modelcontextprotocol/server";
import { getUiCapability } from "@modelcontextprotocol/ext-apps/server";
import { createHash } from "node:crypto";
import type { RetornoDoFormulario } from "./canal.ts";
import type { Pedidos } from "./confirmacao.ts";
import { leituraLocal, tokenDoTurno } from "./config.ts";
import { FRASE_DO_LEITOR, type Chamada, type Contexto } from "./contexto.ts";
import { executarEscrita, FERRAMENTA_DO_CARTAO, FERRAMENTAS_COM_FORMULARIO, pedirNoFormulario, responderFormulario, URI_TELA, type Escrever } from "./escrita.ts";
import { limpar } from "./segredos.ts";
import { clientePedeTarefa, FERRAMENTAS_COM_TAREFA, respostaDeTarefaCriada, tarefaDaResposta } from "./tarefas.ts";

/** Teto de caracteres do texto de cada resposta. */
export const LIMITE_CARACTERES = 25_000;

export const ANOTACOES_LEITURA: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  // Só lê o banco local (e, em wa_listar_grupos, os metadados do WhatsApp).
  openWorldHint: false,
};

export interface TipoEscrita {
  destrutiva: boolean;
  idempotente: boolean;
}

export function anotacoesEscrita(tipo: TipoEscrita): ToolAnnotations {
  return { readOnlyHint: false, destructiveHint: tipo.destrutiva, idempotentHint: tipo.idempotente, openWorldHint: false };
}

export interface DefinicaoFerramenta<Entrada extends StandardSchemaWithJSON> {
  title: string;
  description: string;
  inputSchema: Entrada;
}

type Manipulador<Entrada extends StandardSchemaWithJSON> = (args: StandardSchemaWithJSON.InferOutput<Entrada>, chamada: Chamada) => Promise<CallToolResult>;

/** O Contexto de cada McpServer (um por sessão MCP), posto pela fabricaDeServidor. Sem ele (testes de unidade), não há registro nem repasse. */
const contextos = new WeakMap<McpServer, Contexto>();
export function vincularContexto(server: McpServer, ctx: Contexto): void {
  contextos.set(server, ctx);
}

export function textoDoErro(erro: unknown): string {
  const mensagem = erro instanceof Error ? erro.message : String(erro);
  return limpar(mensagem);
}

export function respostaErro(erro: unknown): CallToolResult {
  const texto = textoDoErro(erro);
  return { isError: true, content: [{ type: "text", text: texto }], structuredContent: { erro: texto } };
}

/** structuredContent + o mesmo JSON em texto (a spec do MCP pede os dois). */
export function respostaJson(dados: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(dados, null, 2) }], structuredContent: dados };
}

/** 0.14.0: o mesmo, com o texto em JSON compacto (a visão geral do wa_meu_jeito, medida assim contra o teto). */
export function respostaJsonCompacta(dados: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(dados) }], structuredContent: dados };
}

/** Visibilidade de uma ferramenta para o app do Claude (MCP Apps): `["app"]` esconde do modelo. */
export type Visibilidade = Array<"model" | "app">;

/** As duas chaves do endereço do cartão: `_meta.ui.resourceUri` e a antiga `ui/resourceUri` (clientes mais velhos). */
export function metaDaTela(visibilidade?: Visibilidade): Record<string, unknown> {
  return { ui: { resourceUri: URI_TELA, ...(visibilidade ? { visibility: visibilidade } : {}) }, "ui/resourceUri": URI_TELA };
}

/** O app do Claude declarou MCP Apps? (clientes de 2025: capacidades da conexão; de 2026: no pedido.) */
export function clienteTemTela(server: McpServer, mcp: ServerContext): boolean {
  try {
    return temTelaDe(server, mcp);
  } catch {
    return false;
  }
}

function temTelaDe(server: McpServer, mcp: ServerContext): boolean {
  const doPedido = (mcp.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY];
  const capacidades = (doPedido as ClientCapabilities | undefined) ?? server.server.getClientCapabilities();
  const ui = getUiCapability(capacidades);
  return ui !== undefined && (ui.mimeTypes === undefined || ui.mimeTypes.includes("text/html;profile=mcp-app"));
}

/**
 * 0.27.0: o app do Claude declarou formulário (elicitation, modo form)? Mesmas fontes do `clienteTemTela`. Um
 * `elicitation: {}` sem modos vale como formulário (a regra de antes dos modos, a mesma do SDK).
 */
export function clienteTemFormulario(server: McpServer, mcp: ServerContext): boolean {
  try {
    const doPedido = (mcp.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY];
    const capacidades = (doPedido as ClientCapabilities | undefined) ?? server.server.getClientCapabilities();
    const el = capacidades?.elicitation as { form?: unknown; url?: unknown } | undefined;
    return el !== undefined && el !== null && (el.form !== undefined || el.url === undefined);
  } catch {
    return false;
  }
}

/** O handler de `tools/list` que o McpServer do SDK guardou (o método é protegido no SDK 2.4.0; ver `esconderSemFormulario`). */
type HandlerDaLista = (pedido: unknown, mcp: ServerContext) => Promise<{ tools: Array<{ name: string }> } & Record<string, unknown>>;

/**
 * 0.28.1: num app que não oferece formulário, as 18 ações de FERRAMENTAS_COM_FORMULARIO não aparecem em `tools/list` (só
 * responderiam "Bloqueado"). Assim, na aba Code, que enxerga a cópia aberta pelo Claude Desktop (sem formulário) e a aberta
 * pelo Claude Code (com formulário), o Claude só vê as ações na cópia que consegue confirmar. O pareamento (cartão) e o resto
 * aparecem sempre. Chamar uma ação escondida continua respondendo "Bloqueado" (o `tools/call` não muda).
 *
 * Onde filtra: no handler de `tools/list`, por pedido, com a mesma leitura de capacidades do `clienteTemFormulario` (era de
 * 2025: as do `initialize` da conexão; era de 2026: as que vêm em cada pedido, no envelope). Registrar as ferramentas
 * depois de conhecer o cliente não serviria: na era de 2025 a fábrica cria o servidor antes do `initialize`, e na de 2026 as
 * capacidades podem mudar de um pedido para outro. Na cópia leitora, quem responde a lista é o servidor dela, então vale a
 * capacidade do cliente dela (como no formulário e nas tarefas). Nada é ligado ou desligado no registro, então o SDK não manda
 * `notifications/tools/list_changed`.
 *
 * Mecanismo: o SDK não tem filtro de lista; o handler que ele montou é pego pelo `_getRequestHandler` (protegido) e embrulhado.
 * Se o SDK mudar e o método sumir, o servidor não sobe (o autoteste e a suíte pegam).
 */
export function esconderSemFormulario(server: McpServer): void {
  const protocolo = server.server as unknown as { _getRequestHandler?: (metodo: string) => HandlerDaLista | undefined };
  const original = protocolo._getRequestHandler?.call(server.server, "tools/list");
  if (typeof original !== "function") throw new Error("O SDK do MCP não expôs o handler de tools/list: não dá para esconder as ações num app sem formulário.");
  server.server.setRequestHandler("tools/list", async (pedido, mcp) => {
    const lista = await original(pedido, mcp);
    if (clienteTemFormulario(server, mcp)) return lista as never;
    return { ...lista, tools: lista.tools.filter((t) => !FERRAMENTAS_COM_FORMULARIO.has(t.name)) } as never;
  });
}

/** 0.27.0: a volta de um formulário nesta chamada (`requestState` e `inputResponses`), se houver. Vem do protocolo, nunca dos argumentos. */
export function retornoDoFormulario(mcp: ServerContext): RetornoDoFormulario | undefined {
  let estado: unknown;
  try {
    estado = mcp.mcpReq.requestState?.();
  } catch {
    estado = undefined;
  }
  const respostas = mcp.mcpReq.inputResponses;
  if (typeof estado !== "string" && respostas === undefined) return undefined;
  return { ...(typeof estado === "string" ? { estado } : {}), ...(respostas !== undefined ? { respostas } : {}) };
}

/** Valida pelo schema da ferramenta (Standard Schema do zod). Usado no que chega pelo canal; o SDK já valida o resto. */
async function validar<Entrada extends StandardSchemaWithJSON>(schema: Entrada, argumentos: unknown): Promise<StandardSchemaWithJSON.InferOutput<Entrada>> {
  const r = (await schema["~standard"].validate(argumentos)) as StandardSchemaV1.Result<StandardSchemaWithJSON.InferOutput<Entrada>>;
  if (r.issues) {
    const onde = r.issues.map((i) => (i.path ?? []).map((p) => (typeof p === "object" ? String(p.key) : String(p))).join(".") || "(raiz)");
    throw new Error(`Argumentos inválidos: ${[...new Set(onde)].join(", ")}.`);
  }
  return r.value;
}

function registrar<Entrada extends StandardSchemaWithJSON>(
  server: McpServer,
  nome: string,
  definicao: DefinicaoFerramenta<Entrada>,
  annotations: ToolAnnotations,
  manipulador: Manipulador<Entrada>,
  meta?: Record<string, unknown>,
  leitura = false,
  comDiagnostico = false,
): RegisteredTool {
  if (!nome.startsWith("wa_")) throw new Error(`Ferramenta ${nome} sem o prefixo wa_.`);
  const executar = async (args: StandardSchemaWithJSON.InferOutput<Entrada>, chamada: Chamada): Promise<CallToolResult> => {
    try {
      return await manipulador(args, chamada);
    } catch (erro) {
      return respostaErro(erro);
    }
  };
  const ctx = contextos.get(server);
  // 0.27.0, ticket 05: num app que pediu tarefa, as ferramentas de espera longa podem virar tarefa no ponto em que
  // esperariam (`chamada.tarefa`). Uma segunda chamada igual enquanto a primeira anda devolve a MESMA tarefa, sem rodar
  // a ferramenta de novo (nada de cota gasta de novo). Erro do trabalho vira resultado `isError`, como na chamada direta.
  const executarOuVirarTarefa = async (args: StandardSchemaWithJSON.InferOutput<Entrada>, chamada: Chamada): Promise<CallToolResult> => {
    if (!ctx || !chamada.pedeTarefa || !FERRAMENTAS_COM_TAREFA.has(nome)) return executar(args, chamada);
    const chave = hashDaChamada(nome, args);
    const andando = ctx.tarefas.emAndamento(chave);
    if (andando) return respostaDeTarefaCriada(andando);
    return executar(args, {
      ...chamada,
      tarefa: (trabalho, opcoes) => respostaDeTarefaCriada(ctx.tarefas.criar({ chave, ferramenta: nome, ...opcoes, trabalho: () => trabalho().catch(respostaErro) })),
    });
  };
  // 0.11.0: ferramenta cujo resultado o cliente desenha como cartão (anuncia `_meta.ui` e o modelo a vê; as `["app"]`
  // são chamadas pelo próprio cartão). Cada resposta dela deixa um diagnóstico sem conteúdo na caixa-preta.
  const ui = meta?.ui as { visibility?: Visibilidade } | undefined;
  // 0.27.0: as 18 ações do formulário não anunciam o cartão, mas continuam deixando o diagnóstico (forma "formulario").
  const deCartao = comDiagnostico || (ui !== undefined && !(ui.visibility?.length === 1 && ui.visibility[0] === "app"));
  // Registro do processo: cada sessão MCP registra de novo, com o mesmo comportamento (o manipulador não depende do server).
  if (ctx) ctx.ferramentas.set(nome, {
    leitura,
    executar: (argumentos, chamada) =>
      ctx.caixaPreta.acompanharFerramenta(nome, async () => {
        if (ctx.negadaAoPrincipal(nome, chamada.tokenDoTurno)) return respostaErro(new Error("Esta ferramenta não existe neste turno: o robô principal não lê o WhatsApp. Pergunte ao leitor do dono (wa_perguntar_ao_leitor)."));
        // 0.26.0, ticket 02: o turno da ficha só tem a conversa dele e as de jeito (o servidor confere, além da lista do Claude Code).
        if (ctx.negadaNaFicha(nome, chamada.tokenDoTurno)) return respostaErro(new Error("Esta ferramenta não existe no turno da ficha: só wa_jeito_conversa e as de jeito, nesta conversa."));
        let args: StandardSchemaWithJSON.InferOutput<Entrada>;
        try {
          args = await validar(definicao.inputSchema, argumentos);
        } catch (erro) {
          return respostaErro(erro);
        }
        const r = await executarOuVirarTarefa(args, chamada);
        if (deCartao) ctx.diagnosticoDoCartao({ ferramenta: nome, resultado: r, temTela: chamada.temTela, viaCanal: chamada.viaCanal, repassado: false, server: undefined });
        return r;
      }),
  });
  const direto = async (args: StandardSchemaWithJSON.InferOutput<Entrada>, mcp: ServerContext): Promise<CallToolResult> => {
    const temTela = clienteTemTela(server, mcp);
    // 0.27.0: a capacidade de formulário e a volta de um formulário são do cliente desta cópia (leitora ou dona).
    const temFormulario = clienteTemFormulario(server, mcp);
    const formulario = retornoDoFormulario(mcp);
    // 0.27.0, ticket 05: a extensão de tarefas também é a do cliente desta cópia (leitora ou dona), declarada no pedido.
    const pedeTarefa = clientePedeTarefa(mcp);
    await ctx?.papelDecidido();
    if (ctx?.ehLeitor) {
      // Leitor: nunca cria pedido nem escreve enquanto houver dono. O dono executa e o resultado volta como veio.
      // Com a chave de teste `leituraLocal` (config.ts), a leitura roda NESTA cópia, com o código dela, em vez de ir ao
      // dono: serve para testar um servidor recém-construído contra os dados reais sem reinstalar.
      const doDono = leitura && leituraLocal() ? undefined : await ctx.repassar(nome, args, temTela, { temFormulario, ...(formulario ? { formulario } : {}), ...(pedeTarefa ? { pedeTarefa } : {}) });
      // 0.27.0, ticket 05: a tarefa vive no dono; esta cópia lembra dela para levar ao dono os tasks/get do seu app.
      const tarefaDoDono = tarefaDaResposta(doDono);
      if (tarefaDoDono) ctx.tarefas.lembrarRemota(tarefaDoDono);
      if (doDono) {
        if (deCartao) ctx.diagnosticoDoCartao({ ferramenta: nome, resultado: doDono, temTela, viaCanal: false, repassado: true, server });
        return doDono;
      }
      if (!leitura) return respostaErro(FRASE_DO_LEITOR);
    }
    // 0.28.1: a cópia aberta num turno do robô (token no ambiente: a do mcp.json do turno, ou a da configuração geral do dono, que
    // herda o token do ambiente do Claude Code) só fala com o WhatsApp pela cópia dona, que sabe qual turno está rodando e o que ele
    // pode. Sozinha (canal mudo, ou sem dono), ela não sabe, então não executa nada: nem leitura, nem formulário.
    if (tokenDoTurno() !== undefined) return respostaErro(new Error(FRASE_DA_COPIA_DO_TURNO));
    const r = await executarOuVirarTarefa(args, { temTela, viaCanal: false, temFormulario, ...(formulario ? { formulario } : {}), ...(pedeTarefa ? { pedeTarefa } : {}) });
    if (deCartao && ctx) ctx.diagnosticoDoCartao({ ferramenta: nome, resultado: r, temTela, viaCanal: false, repassado: false, server });
    return r;
  };
  const envolvido = (args: StandardSchemaWithJSON.InferOutput<Entrada>, mcp: ServerContext): Promise<CallToolResult> =>
    ctx ? ctx.caixaPreta.acompanharFerramenta(nome, () => direto(args, mcp)) : direto(args, mcp);
  return server.registerTool<StandardSchemaWithJSON, Entrada>(
    nome,
    { ...definicao, annotations: { title: definicao.title, ...annotations }, ...(meta ? { _meta: meta } : {}) },
    // O tipo condicional do SDK não se resolve com Entrada genérica; o formato é o mesmo.
    envolvido as ToolCallback<Entrada>,
  );
}

/** Ferramenta de leitura: livre, sem confirmação. */
export function registrarLeitura<Entrada extends StandardSchemaWithJSON>(
  server: McpServer,
  nome: string,
  definicao: DefinicaoFerramenta<Entrada>,
  manipulador: Manipulador<Entrada>,
): RegisteredTool {
  return registrar(server, nome, definicao, ANOTACOES_LEITURA, manipulador, undefined, true);
}

/** Escrita local que age direto, sem formulário (as listas do dono). Quem a usa grava a ação no registro. */
export function registrarEscritaDireta<Entrada extends StandardSchemaWithJSON>(
  server: McpServer,
  nome: string,
  tipo: TipoEscrita,
  definicao: DefinicaoFerramenta<Entrada>,
  manipulador: Manipulador<Entrada>,
): RegisteredTool {
  return registrar(server, nome, definicao, anotacoesEscrita(tipo), manipulador);
}

/** 0.28.1: a cópia de um turno do robô que não conseguiu passar a chamada pela cópia dona. */
export const FRASE_DA_COPIA_DO_TURNO =
  "Esta cópia do servidor é de um turno do robô e só fala com o WhatsApp pela cópia dona, que não respondeu agora. Nada foi feito.";

/** Revisão 06, M1: a volta de um formulário que chegou de um turno do robô. */
export const RESPOSTA_DO_FORMULARIO_PELO_TURNO =
  "Um turno do robô não responde formulário: só o dono, no formulário do app, confirma. Nada foi enviado e o pedido continua como estava.";

/** 0.27.0: o hash da chamada (ferramenta e argumentos já validados): a resposta de um formulário só vale para a mesma chamada. */
function hashDaChamada(nome: string, args: unknown): string {
  return createHash("sha256").update(JSON.stringify([nome, args])).digest("hex");
}

/**
 * Ferramenta que pede o "sim" do dono. O manipulador recebe `escrever(ferramenta, corpo, previa, enviar, edicao?, opcoes?)`:
 * ele cria o pedido e devolve o pedido de confirmação; NADA acontece antes do sim.
 *
 * 0.27.0: as 18 ações (FERRAMENTAS_COM_FORMULARIO) pedem o "sim" no formulário do app: um cliente que declara formulário
 * recebe o formulário, e a volta dele (com `requestState`) vai direto ao pedido, sem rodar a ferramenta de novo; um
 * cliente sem formulário recebe "Bloqueado". Elas não anunciam o cartão. Só o pareamento (FERRAMENTA_DO_CARTAO) continua
 * no cartão (`_meta.ui.resourceUri`), porque mostra o QR.
 */
export function registrarEscrita<Entrada extends StandardSchemaWithJSON>(
  server: McpServer,
  pedidos: Pedidos,
  nome: string,
  tipo: TipoEscrita,
  definicao: DefinicaoFerramenta<Entrada>,
  manipulador: (args: StandardSchemaWithJSON.InferOutput<Entrada>, chamada: Chamada, escrever: Escrever) => Promise<CallToolResult>,
): RegisteredTool {
  const deCartao = nome === FERRAMENTA_DO_CARTAO;
  // Toda ação nova que pede o "sim" entra na lista do formulário (ou é o pareamento): nada fica num caminho esquecido.
  if (!deCartao && !FERRAMENTAS_COM_FORMULARIO.has(nome)) throw new Error(`Ferramenta ${nome} pede confirmação e não está em FERRAMENTAS_COM_FORMULARIO.`);
  return registrar(
    server,
    nome,
    definicao,
    anotacoesEscrita(tipo),
    (args, chamada) => {
      const hash = deCartao ? undefined : { argumentos: hashDaChamada(nome, args) };
      // Revisão 06, M1: chamada de um turno do robô (o token vem pelo canal; na cópia do turno, também no ambiente) nunca
      // abre nem responde formulário, mesmo que o cliente do turno (o `claude -p`) declare formulário: só o dono, no app,
      // responde. O wa_modo_do_grupo do turno principal não passa pelo formulário (age direto no manipulador).
      const doTurno = chamada.tokenDoTurno !== undefined || tokenDoTurno() !== undefined;
      if (hash && chamada.formulario?.estado !== undefined) {
        if (doTurno) return Promise.resolve(respostaErro(new Error(RESPOSTA_DO_FORMULARIO_PELO_TURNO)));
        return responderFormulario(pedidos, nome, hash, chamada.formulario);
      }
      // Pedido criado pelo canal: o registro de ações diz `via: "canal"` (nunca o texto).
      const comVia = (opcoes: Parameters<Escrever>[5]) => (chamada.viaCanal ? { ...opcoes, registro: { ...opcoes?.registro, via: "canal" } } : opcoes);
      const escrever: Escrever = async (ferramenta, corpo, previa, enviar, edicao, opcoes) =>
        hash
          ? pedirNoFormulario(pedidos, chamada.temFormulario && !doTurno ? hash : undefined, ferramenta, corpo, previa, enviar, edicao, comVia(opcoes))
          : executarEscrita(pedidos, () => chamada.temTela, ferramenta, corpo, previa, enviar, comVia(opcoes));
      return manipulador(args, chamada, escrever);
    },
    deCartao ? metaDaTela() : undefined,
    false,
    true,
  );
}

/** Ferramenta que apoia a confirmação do pareamento (confirmar, cancelar, estado): não abre prévia. Com visibilidade, aponta para o cartão. */
export function registrarApoioDeConfirmacao<Entrada extends StandardSchemaWithJSON>(
  server: McpServer,
  nome: string,
  anotacoes: ToolAnnotations,
  visibilidade: Visibilidade | undefined,
  definicao: DefinicaoFerramenta<Entrada>,
  manipulador: Manipulador<Entrada>,
): RegisteredTool {
  return registrar(server, nome, definicao, anotacoes, manipulador, visibilidade ? metaDaTela(visibilidade) : undefined);
}

/**
 * Ferramenta que o modelo vê e cujo resultado desenha o cartão (`_meta.ui.resourceUri`, sem restringir a visibilidade):
 * wa_confirmar (no pareamento, o cartão com o QR) e wa_qr. Não abre prévia.
 */
export function registrarComCartao<Entrada extends StandardSchemaWithJSON>(
  server: McpServer,
  nome: string,
  anotacoes: ToolAnnotations,
  definicao: DefinicaoFerramenta<Entrada>,
  manipulador: Manipulador<Entrada>,
): RegisteredTool {
  return registrar(server, nome, definicao, anotacoes, manipulador, metaDaTela());
}

/**
 * Devolve o maior prefixo de `itens` cujo JSON cabe no teto, nunca cortando texto no meio.
 * `montar` recebe a fatia e devolve o objeto final.
 */
export function caberNoTeto<T>(itens: readonly T[], montar: (fatia: readonly T[], reduzida: boolean) => Record<string, unknown>, teto = LIMITE_CARACTERES): Record<string, unknown> {
  let n = itens.length;
  for (;;) {
    const dados = montar(itens.slice(0, n), n < itens.length);
    if (n <= 1 || JSON.stringify(dados, null, 2).length <= teto) return dados;
    n = Math.max(1, Math.floor(n / 2));
  }
}
