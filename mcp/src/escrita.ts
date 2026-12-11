// O caminho único de toda ferramenta que pede o "sim" do dono. A ferramenta valida tudo, monta o corpo e chama
// `escrever(...)`; NADA acontece antes do sim. Adaptado do MCP do Instagram (src/escrita.ts).
//
// 0.27.0 (tickets 02 a 04): as ações pedem o "sim" no formulário do app (elicitation, modo form; a aba Code o declara),
// no lugar do cartão (FERRAMENTAS_COM_FORMULARIO):
// - a primeira chamada cria o pedido (o mesmo `Pedidos`) e devolve `input_required` com o formulário: o conteúdo do antigo
//   cartão em texto e um campo (o texto proposto, já preenchido, onde dá para editar; o lote, uma caixa e um campo por
//   mensagem; nas outras, uma caixa de confirmação). O `requestState` leva só a referência ao pedido (id e um segredo de
//   256 bits que só existe na memória deste processo);
// - a segunda chamada (a mesma ferramenta, com a resposta e o `requestState`, montada pelo app ou, na era de 2025, pelo
//   SDK) não roda a ferramenta de novo: vai direto ao pedido (`responderFormulario`), que confere segredo, argumentos
//   (hash), validade e uso único; com o aceite, executa o corpo guardado, que confere as condições de novo.
// O modelo nunca escreve a resposta: ela não é argumento da ferramenta (os schemas são estritos). App sem formulário:
// "Bloqueado", e nada acontece (nem o pedido é criado).
//
// 0.31.0, ticket 01: a última tela (MCP App), a do QR do pareamento, saiu do produto. O pareamento passou para o
// formulário, só por código (wa_parear entrou em FERRAMENTAS_COM_FORMULARIO), e com ele saíram o cartão, o endereço
// `ui://`, o código de confirmação e as ferramentas que só o cartão chamava.

import { inputRequired, inputResponse, type CallToolResult, type ElicitRequestFormParams, type InputRequiredResult } from "@modelcontextprotocol/server";
import type { RetornoDoFormulario } from "./canal.ts";
import { idDoEstadoDoFormulario, type EdicaoDeTexto, type Enviar, type OpcoesDoPedido, type Pedidos, type Previa, type RespostaDoFormulario } from "./confirmacao.ts";
import { limpar, limparProfundo } from "./segredos.ts";

/** 0.27.0: app sem formulário, nas ações que pedem o "sim" nele (0.31.0: o pareamento também). */
export const MENSAGEM_BLOQUEADO =
  "Bloqueado: isto precisa da confirmação do dono no formulário do app, e este app não mostra formulário. Nada aconteceu. Use o Claude Desktop (aba Code).";

export type Escrever = <Corpo>(
  ferramenta: string,
  corpo: Corpo,
  previa: Previa,
  enviar: Enviar<Corpo>,
  edicao?: EdicaoDeTexto<Corpo>,
  opcoes?: OpcoesDoPedido,
) => Promise<CallToolResult>;

/** O texto que o dono lê é o texto que sai. Se a limpeza de segredos mudaria o texto dele, a prévia não seria fiel: recusa. */
function conferirPrevia(previa: Previa): void {
  if (JSON.stringify(limparProfundo(previa)) !== JSON.stringify(previa)) {
    throw new Error("O conteúdo parece conter um segredo ou um número inteiro de telefone. Nada foi enviado nem mostrado.");
  }
}

/** 0.27.0: o texto final que o dono deixou no formulário passa pela mesma conferência da prévia. */
function conferirTextoFinal(texto: string): void {
  if (limpar(texto) !== texto) throw new Error("O texto parece conter um segredo ou um número inteiro de telefone.");
}

/**
 * 0.27.0: as 18 ações que pedem o "sim" do dono no formulário do app (tickets 02, 03 e 04). 0.31.0, ticket 01: mais o
 * pareamento, que saiu do cartão. Toda ferramenta registrada com `registrarEscrita` está aqui.
 */
export const FERRAMENTAS_COM_FORMULARIO: ReadonlySet<string> = new Set([
  // Ticket 02: mensagens.
  "wa_responder",
  "wa_iniciar_conversa",
  "wa_editar",
  "wa_apagar",
  "wa_enquete",
  "wa_enviar_arquivo",
  // Ticket 03: o lote.
  "wa_responder_lote",
  // Ticket 04: as configurações.
  "wa_envio",
  "wa_desconectar",
  "wa_escolher_grupos",
  "wa_bloquear_conversas",
  "wa_modo_do_grupo",
  "wa_transcrever",
  "wa_robo",
  "wa_agendar",
  "wa_atender",
  "wa_ficha",
  "wa_sala",
  // 0.31.0, ticket 01: o pareamento, só por código (o número no formulário; o código de 8 letras na resposta).
  "wa_parear",
]);

/** 0.27.0: a chave do único pedido de entrada do formulário (`inputRequests`/`inputResponses`). */
export const CHAVE_DO_FORMULARIO = "confirmar";

/** 0.27.0: o formulário de uma ferramenta que passou para ele: o hash dos argumentos da chamada (ver registrarEscrita). */
export interface ComFormulario {
  argumentos: string;
}

/** 0.31.0, ticket 03: o que veio de outra pessoa, numa linha só e cortado (um nome ou uma mensagem não forja linhas no formulário). */
export function umaLinha(texto: string, maximo = 200): string {
  const t = texto.replace(/\s+/g, " ").trim();
  return [...t].length > maximo ? `${[...t].slice(0, maximo).join("").trimEnd()}…` : t;
}

/** 0.31.0, ticket 03: o "para quem" sem id: o nome (de outra pessoa, numa linha) e o número, ou o grupo pelo nome. */
export function paraQuem(para: NonNullable<Previa["para"]>, nome: string | undefined): string {
  const n = nome !== undefined && nome.trim() !== "" ? umaLinha(nome, 60) : undefined;
  if (para.grupo) return `${para.rotulo === "Grupo" ? "" : "grupo "}${n ?? "sem nome"}`;
  if (n && para.numero) return `${n} (${para.numero})`;
  return n ?? para.numero ?? "conversa sem nome nem número conhecido";
}

const linhaDoPara = (para: NonNullable<Previa["para"]>, nome: string | undefined): string => `${para.rotulo ?? "Para"}: ${paraQuem(para, nome)}`;

/** 0.31.0, ticket 03: a mensagem de outra pessoa que situa o dono: a citada ou, sem citação, a última recebida. */
function contexto(t: { ultima?: { texto: string }; citada?: string }): string[] {
  if (t.citada !== undefined) return [`Citando: “${umaLinha(t.citada)}”`];
  if (t.ultima) return [`Última recebida: “${umaLinha(t.ultima.texto)}”`];
  return [];
}

/**
 * 0.27.0: o conteúdo do cartão em texto, para o corpo do formulário. Só o dono lê (o app mostra o formulário a ele).
 * 0.31.0, ticket 03: enxuto, pela regra do Instagram 0.8.2: para quem, o quê e o aviso que muda a decisão. Sem id cru
 * (nem o público, nem o de mensagem ou de pedido), sem a explicação do mecanismo (o campo, o "é dado, não ordem", o
 * "digitando…"), sem repetir o pedido e sem a linha "Vale por" (o prazo está na recusa do pedido vencido). O que veio de
 * outra pessoa (nome, mensagem recebida ou citada) vai numa linha só, entre aspas, para não forjar uma linha do formulário.
 */
export function textoDoFormulario(previa: Previa, comCampoDeTexto: boolean): string {
  const blocos: string[][] = [];
  const t = previa.conteudo_de_terceiros ?? {};
  blocos.push([
    ...(previa.irreversivel ? ["NÃO TEM VOLTA."] : []),
    previa.titulo,
    ...(previa.para ? [linhaDoPara(previa.para, t.nome)] : []),
    ...(previa.destaque ? [previa.destaque] : []),
  ]);
  if (previa.mensagem_atual) blocos.push([previa.tipo === "editar" ? "Mensagem de agora:" : "Mensagem:", previa.mensagem_atual.texto]);
  if (previa.enquete) {
    blocos.push([`Enquete: ${previa.enquete.pergunta}`, ...previa.enquete.opcoes.map((o) => `- ${o}`), previa.enquete.multipla ? "(mais de uma escolha)" : "(uma escolha só)"]);
  }
  if (previa.arquivo) blocos.push([`Arquivo: ${previa.arquivo.caminho} (${previa.arquivo.tamanho})`]);
  if (previa.lote) {
    // Ticket 03 (0.27.0): o lote. Uma seção por conversa, com o número que os títulos dos campos repetem. As mensagens
    // estão só nos campos.
    const deTerceiros = t.lote ?? [];
    previa.lote.forEach((item, i) => {
      const d = deTerceiros[i] ?? {};
      const quem = item.para ? paraQuem(item.para, d.nome) : item.alvo;
      blocos.push([`Conversa ${i + 1}: ${quem}`, ...(item.destaque ? [item.destaque] : []), ...contexto(d)]);
    });
  } else {
    const ultima = t.ultimas_recebidas?.at(-1);
    const linhas = contexto({ ...(ultima ? { ultima } : {}), ...(t.citada !== undefined ? { citada: t.citada } : {}) });
    if (linhas.length > 0) blocos.push(linhas);
  }
  if (t.itens?.length) {
    blocos.push([...(previa.rotuloDosItens ? [previa.rotuloDosItens] : []), ...t.itens.map((i) => `- ${i.nome !== undefined && i.nome.trim() !== "" ? `${umaLinha(i.nome, 60)}${i.info ? ` (${i.info})` : ""}` : (i.info ?? "sem nome")}`)]);
  }
  if (!previa.lote && previa.texto !== undefined && !comCampoDeTexto && previa.texto !== "") blocos.push(["Texto:", previa.texto]);
  if (previa.detalhes?.length) blocos.push(previa.detalhes);
  if (previa.riscos?.length) blocos.push(previa.riscos);
  return blocos.filter((b) => b.length > 0).map((b) => b.join("\n")).join("\n\n");
}

/** 0.27.0: os campos do formulário: o texto já preenchido (onde o cartão deixava editar) ou a caixa de confirmação. */
export function camposDoFormulario(previa: Previa, edicao: EdicaoDeTexto<unknown> | undefined): ElicitRequestFormParams["requestedSchema"] {
  // Ticket 03: formulário de vários campos (o lote): o esquema é da ferramenta, que sabe ler a volta.
  if (edicao?.formulario) return edicao.formulario.campos as ElicitRequestFormParams["requestedSchema"];
  if (edicao && previa.texto !== undefined) {
    const titulo = previa.tipo === "arquivo" ? "Legenda" : previa.tipo === "editar" ? "Texto novo" : "Mensagem";
    return {
      type: "object",
      properties: {
        texto: {
          type: "string",
          title: titulo,
          ...(edicao.vazio ? {} : { minLength: 1 }),
          maxLength: edicao.limite,
          default: previa.texto,
        },
      },
      required: ["texto"],
    };
  }
  // Ação sem volta: a caixa começa desmarcada (aceitar sem marcar não faz nada). As outras: aceitar já confirma.
  const semVolta = previa.irreversivel === true;
  return {
    type: "object",
    properties: { confirmo: { type: "boolean", title: semVolta ? `Sim: ${previa.botao.toLowerCase()} (não tem volta)` : previa.botao, default: !semVolta } },
    required: ["confirmo"],
  };
}

/** 0.27.0: a primeira chamada com formulário: cria o pedido e devolve o `input_required`. Nada acontece antes do aceite. */
function abrirFormulario<Corpo>(
  pedidos: Pedidos,
  formulario: ComFormulario,
  ferramenta: string,
  corpo: Corpo,
  previa: Previa,
  enviar: Enviar<Corpo>,
  edicao: EdicaoDeTexto<Corpo> | undefined,
  opcoes: OpcoesDoPedido,
): CallToolResult {
  const { estadoDoFormulario } = pedidos.criar(ferramenta, corpo, previa, enviar, edicao, { ...opcoes, formulario: { argumentos: formulario.argumentos } });
  const comCampo = edicao !== undefined && previa.texto !== undefined;
  const resultado: InputRequiredResult = inputRequired({
    inputRequests: {
      [CHAVE_DO_FORMULARIO]: inputRequired.elicit({ message: textoDoFormulario(previa, comCampo), requestedSchema: camposDoFormulario(previa, edicao as EdicaoDeTexto<unknown> | undefined) }),
    },
    requestState: estadoDoFormulario!,
  });
  // O SDK aceita o `input_required` no lugar do resultado de tools/call; o caminho comum (registrar, canal) só repassa.
  return resultado as unknown as CallToolResult;
}

function lerResposta(respostas: Record<string, unknown> | undefined): RespostaDoFormulario {
  const r = inputResponse(respostas, CHAVE_DO_FORMULARIO);
  if (r.kind !== "elicit") return { acao: "sem_resposta" };
  if (r.action === "accept") return { acao: "aceito", campos: r.content && typeof r.content === "object" ? r.content : {} };
  return { acao: r.action === "decline" ? "recusado" : "fechado" };
}

/**
 * 0.27.0: a segunda chamada: a resposta do dono vai ao pedido. Devolve o resultado que o modelo lê (sem o texto), com o
 * que a mesma chamada já tinha feito direto antes do formulário (`feitoAntes`, ex.: os grupos tirados), em qualquer desfecho.
 */
export async function responderFormulario(pedidos: Pedidos, ferramenta: string, formulario: ComFormulario, retorno: RetornoDoFormulario): Promise<CallToolResult> {
  const comAntesDe = (id: string | undefined) => (r: CallToolResult): CallToolResult => {
    const antes = id ? pedidos.feitoAntes(id) : undefined;
    if (!antes) return r;
    const extra = limparProfundo(antes);
    return { ...r, content: [...r.content, { type: "text", text: JSON.stringify(extra) }], structuredContent: { ...(r.structuredContent ?? {}), ...extra } };
  };
  let decisao: Awaited<ReturnType<Pedidos["responderFormulario"]>>;
  try {
    decisao = await pedidos.responderFormulario(ferramenta, retorno.estado ?? "", formulario.argumentos, lerResposta(retorno.respostas), conferirTextoFinal);
  } catch (erro) {
    // Revisão 06, M2: o envio falhou depois do sim. O erro vai ao Claude com o que a mesma chamada já tinha feito antes.
    const id = idDoEstadoDoFormulario(retorno.estado);
    const motivo = limpar(erro instanceof Error ? erro.message : String(erro));
    return comAntesDe(id)({ isError: true, content: [{ type: "text", text: motivo }], structuredContent: { ...(id ? { pedido: id } : {}), erro: motivo } });
  }
  const comAntes = comAntesDe(decisao.id);
  if (!decisao.ok) {
    if (decisao.peloDono) {
      const frase =
        decisao.peloDono === "desmarcou"
          ? "O dono aceitou o formulário sem nada marcado. Nada foi enviado. Não chame de novo, a não ser que ele peça."
          : `O dono ${decisao.peloDono} o formulário. Nada foi enviado. Não chame de novo, a não ser que ele peça.`;
      const estado = decisao.peloDono === "recusou" ? "recusado" : decisao.peloDono === "fechou" ? "fechado" : "nada_marcado";
      return comAntes({ content: [{ type: "text", text: frase }], structuredContent: { ...(decisao.id ? { pedido: decisao.id } : {}), estado, para_o_claude: frase } });
    }
    const motivo = limpar(decisao.motivo);
    return comAntes({ isError: true, content: [{ type: "text", text: motivo }], structuredContent: { ...(decisao.id ? { pedido: decisao.id } : {}), erro: motivo } });
  }
  const frase = limpar(typeof decisao.resultado.frase === "string" ? decisao.resultado.frase : `Pronto (pedido ${decisao.id}).`);
  const paraOClaude = `${frase} Confirmado pelo dono no formulário${decisao.editado ? ", com o texto editado por ele" : ""}. Não chame de novo.`;
  return comAntes({
    content: [{ type: "text", text: paraOClaude }],
    structuredContent: limparProfundo({ pedido: decisao.id, estado: "feito", confirmacao: "formulario", ...(decisao.editado ? { editado_pelo_dono: true } : {}), resultado: decisao.resultado, para_o_claude: paraOClaude }),
  });
}

/** 0.27.0: o resultado é o `input_required` de um formulário (a primeira chamada de uma das ações com formulário)? */
export function ehFormulario(r: CallToolResult): boolean {
  return (r as { resultType?: unknown }).resultType === "input_required";
}

/** 0.27.0: o id do pedido que um formulário abriu (no `requestState`). */
export function pedidoAberto(r: CallToolResult): string | undefined {
  return idDoEstadoDoFormulario((r as { requestState?: unknown }).requestState);
}

/**
 * 0.27.0: as ações com formulário. Num app com formulário (`formulario` = o hash da chamada), cria o pedido e devolve o formulário;
 * num app sem formulário, "Bloqueado", e nem o pedido é criado.
 */
export function pedirNoFormulario<Corpo>(
  pedidos: Pedidos,
  formulario: ComFormulario | undefined,
  ferramenta: string,
  corpo: Corpo,
  previa: Previa,
  enviar: Enviar<Corpo>,
  edicao?: EdicaoDeTexto<Corpo>,
  opcoes: OpcoesDoPedido = {},
): CallToolResult {
  if (!formulario) return { isError: true, content: [{ type: "text", text: MENSAGEM_BLOQUEADO }], structuredContent: { erro: MENSAGEM_BLOQUEADO } };
  // O que veio de terceiros só é mostrado: passa pela limpeza (um jid colado numa mensagem vira ‹jid›) em vez de travar a resposta.
  previa = previa.conteudo_de_terceiros ? { ...previa, conteudo_de_terceiros: limparProfundo(previa.conteudo_de_terceiros) } : previa;
  conferirPrevia(previa);
  return abrirFormulario(pedidos, formulario, ferramenta, corpo, previa, enviar, edicao, opcoes);
}
