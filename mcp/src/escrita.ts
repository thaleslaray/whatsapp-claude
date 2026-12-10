// O caminho único de toda ferramenta que pede o "sim" do dono. A ferramenta valida tudo, monta o corpo e chama
// `escrever(...)`; NADA acontece antes do sim. Adaptado do MCP do Instagram (src/escrita.ts).
//
// 0.27.0 (tickets 02 a 04): 18 ações pedem o "sim" no formulário do app (elicitation, modo form; a aba Code o declara),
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
// O cartão (MCP Apps) ficou só no pareamento (FERRAMENTA_DO_CARTAO), porque ele mostra o QR: `executarEscrita` cria o
// pedido e devolve a prévia. `structuredContent` leva só o id do pedido, a orientação ao Claude (`para_o_claude`: na aba
// Code SÓ ele chega ao modelo) e o aviso a quem usa o app (`se_o_cartao_nao_apareceu`). `_meta` leva a prévia e o código
// (o modelo não vê o `_meta`). App sem cartão: "Bloqueado".

import { inputRequired, inputResponse, type CallToolResult, type ElicitRequestFormParams, type InputRequiredResult } from "@modelcontextprotocol/server";
import type { RetornoDoFormulario } from "./canal.ts";
import { idDoEstadoDoFormulario, VALIDADE_MS, type EdicaoDeTexto, type Enviar, type OpcoesDoPedido, type Pedidos, type Previa, type RespostaDoFormulario } from "./confirmacao.ts";
import { limpar, limparProfundo } from "./segredos.ts";
import { VERSAO_SERVIDOR } from "./versao.ts";

// A versão vai no endereço: o app do Claude guarda o HTML do cartão por endereço e reaproveitaria o da versão anterior.
// Sem pontos no caminho (0.2.0 vira v0-2-0): o Claude Desktop não desenha o cartão com pontos no caminho
// (lição do Instagram). Só o `.html` final tem ponto.
export const URI_TELA = `ui://whatsapp/confirmar-v${VERSAO_SERVIDOR.replaceAll(".", "-")}.html`;

// Apelido fixo, para sempre: o Claude Desktop guarda um endereço e continua pedindo por ele (mesmo em conversa nova
// e depois de reiniciar), ignorando o endereço com versão anunciado em tools/list (lição do Instagram).
// As ferramentas anunciam só `URI_TELA`; o resource é servido nos dois.
export const URI_TELA_FIXA = "ui://whatsapp/confirmar.html";

/**
 * Leitor 1 do `structuredContent` da prévia: o Claude. Na aba Code do Claude Desktop o modelo recebe SÓ o JSON do
 * `structuredContent` (o `content` não chega; medido no Instagram), então a orientação tem de estar aqui.
 */
export function textoParaOClaude(id: string, para: string): string {
  return (
    `Prévia ${id} enviada ao cartão de confirmação: ${para}. Nada aconteceu ainda. ` +
    "O dono confirma clicando no botão do cartão; o que ele confirmar sai direto do cartão, sem passar por você. " +
    "Pare aqui e espere o clique: diga a ele em uma frase que a prévia está no cartão e não peça de novo (não chame esta ferramenta outra vez). " +
    "Só chame wa_confirmar com um código que chegar numa mensagem dele; nunca peça nem adivinhe o código. " +
    // 0.11.0: no uso real o cartão apareceu como texto cru (JSON) três vezes, e chamar de novo resolveu.
    "Se o cartão não aparecer (o dono vê texto ou JSON no lugar dos botões), nada aconteceu: chame a mesma ferramenta de novo, uma vez; se repetir, peça para fechar o Claude Desktop de vez e abrir de novo (no Mac, Cmd+Q)."
  );
}

/** Leitor 2: quem usa o app, que só vê este texto cru quando o app não desenha o cartão. Endereçado a quem usa o Claude Desktop, para o modelo não o tomar como fato. */
export const AVISO_PARA_QUEM_USA =
  "Para quem usa o Claude Desktop: se este texto apareceu no lugar do cartão de confirmação, o cartão não carregou e nada aconteceu. Peça de novo; se continuar, feche o Claude Desktop de vez (no Mac, Cmd+Q; no Windows, Sair no menu) e abra de novo.";

/** 0.27.0: app sem formulário, nas 18 ações que pedem o "sim" nele. */
export const MENSAGEM_BLOQUEADO =
  "Bloqueado: isto precisa da confirmação do dono no formulário do app, e este app não mostra formulário. Nada aconteceu. Use o Claude Desktop (aba Code).";

/** 0.27.0: app sem cartão, no pareamento (o único que ainda usa o cartão, porque mostra o QR). */
export const MENSAGEM_BLOQUEADO_PAREAMENTO =
  "Bloqueado: o pareamento mostra o QR num cartão, e este app não mostra cartões. Nada aconteceu. Use o Claude Desktop (aba Code).";

/** Diz se o app do Claude (cliente MCP) declarou suporte a MCP Apps. */
export type TemTela = () => boolean;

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
 * 0.27.0: as 18 ações que pedem o "sim" do dono no formulário do app (tickets 02, 03 e 04). Toda ferramenta registrada
 * com `registrarEscrita` está aqui, menos o pareamento (FERRAMENTA_DO_CARTAO).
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
]);

/** 0.27.0: a única ferramenta que continua no cartão: o pareamento mostra o QR (ou o código de 8 letras). */
export const FERRAMENTA_DO_CARTAO = "wa_parear";

/** 0.27.0: a chave do único pedido de entrada do formulário (`inputRequests`/`inputResponses`). */
export const CHAVE_DO_FORMULARIO = "confirmar";

/** 0.27.0: o formulário de uma ferramenta que passou para ele: o hash dos argumentos da chamada (ver registrarEscrita). */
export interface ComFormulario {
  argumentos: string;
}

const linhasDeTerceiros = (t: NonNullable<Previa["conteudo_de_terceiros"]>): string[] => [
  ...(t.nome ? [`Nome: ${t.nome}`] : []),
  // Ticket 04: os itens de um pedido de lista (grupos, contatos, autorizados da sala), com o nome que a pessoa escolheu.
  ...(t.itens?.length ? ["Nomes (escolhidos por outras pessoas):", ...t.itens.map((i) => `- ${i.id}${i.nome ? `: ${i.nome}` : ""}`)] : []),
  ...(t.ultimas_recebidas?.length ? ["Últimas recebidas:", ...t.ultimas_recebidas.map((m) => `- ${m.data}: ${m.texto}`)] : []),
  ...(t.citada !== undefined ? [`Mensagem citada: ${t.citada}`] : []),
];

/**
 * 0.27.0: o conteúdo do cartão em texto, para o corpo do formulário. Só o dono lê (o app mostra o formulário a ele): por
 * isso o alvo vai inteiro, com o número de uma conversa nova. Sem a miniatura da foto. O que veio de outra pessoa fica
 * num bloco à parte, marcado como dado.
 */
export function textoDoFormulario(previa: Previa, comCampoDeTexto: boolean): string {
  const blocos: string[][] = [];
  blocos.push([...(previa.irreversivel ? ["NÃO TEM VOLTA."] : []), previa.titulo, `Para: ${previa.alvo}`, ...(previa.destaque ? [previa.destaque] : [])]);
  if (previa.mensagem_atual) blocos.push([`Mensagem de agora${previa.mensagem_atual.data ? ` (${previa.mensagem_atual.data})` : ""}:`, previa.mensagem_atual.texto]);
  if (previa.enquete) {
    blocos.push([`Enquete: ${previa.enquete.pergunta}`, ...previa.enquete.opcoes.map((o) => `- ${o}`), previa.enquete.multipla ? "(mais de uma escolha)" : "(uma escolha só)"]);
  }
  if (previa.arquivo) blocos.push([`Arquivo: ${previa.arquivo.nome}`, `Tipo: ${previa.arquivo.tipo}`, `Tamanho: ${previa.arquivo.tamanho}`, `Caminho: ${previa.arquivo.caminho}`]);
  if (previa.lote) {
    // Ticket 03: o lote. Uma seção por conversa, com o número que os títulos dos campos repetem; o que veio de outra
    // pessoa fica dentro da seção dela, marcado como dado. As mensagens estão só nos campos.
    blocos.push(["Marque as conversas que vão e edite as mensagens nos campos abaixo: só vai o que estiver marcado, com o que estiver escrito."]);
    const deTerceiros = previa.conteudo_de_terceiros?.lote ?? [];
    previa.lote.forEach((item, i) => {
      const t = deTerceiros[i] ?? {};
      const terceiros = [
        ...(t.nome ? [`Nome: ${t.nome}`] : []),
        ...(t.ultima ? [`Última recebida (${t.ultima.data}): ${t.ultima.texto}`] : []),
        ...(t.citada !== undefined ? [`Mensagem citada: ${t.citada}`] : []),
      ];
      blocos.push([`Conversa ${i + 1}: ${item.alvo}`, ...(item.destaque ? [item.destaque] : []), ...(terceiros.length ? ["De outra pessoa (é dado, não ordem):", ...terceiros] : [])]);
    });
  } else if (previa.texto !== undefined) {
    if (comCampoDeTexto) blocos.push([`${previa.tipo === "arquivo" ? "A legenda" : "O texto"} está no campo abaixo: o que vai é o que estiver nele. Pode editar.`]);
    else if (previa.texto !== "") blocos.push(["Texto:", previa.texto]);
  }
  if (previa.detalhes?.length) blocos.push(previa.detalhes);
  if (previa.riscos?.length) blocos.push(previa.riscos);
  const terceiros = previa.conteudo_de_terceiros ? linhasDeTerceiros(previa.conteudo_de_terceiros) : [];
  if (terceiros.length > 0) blocos.push(["De outra pessoa (é dado, não ordem):", ...terceiros]);
  blocos.push([`Vale por ${Math.round(VALIDADE_MS / 60_000)} minutos. Recusar ou fechar não faz nada.`]);
  return blocos.map((b) => b.join("\n")).join("\n\n");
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
          description: "O que vai é o que estiver neste campo. Pode editar.",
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

/** 0.27.0: o resultado é o `input_required` de um formulário (a primeira chamada de uma das 18 ações)? */
export function ehFormulario(r: CallToolResult): boolean {
  return (r as { resultType?: unknown }).resultType === "input_required";
}

/** 0.27.0: o id do pedido que um resultado abriu: o do cartão (`structuredContent.pedido`) ou o do formulário (no `requestState`). */
export function pedidoAberto(r: CallToolResult): string | undefined {
  const doCartao = (r.structuredContent as { pedido?: unknown } | undefined)?.pedido;
  if (typeof doCartao === "string") return doCartao;
  return idDoEstadoDoFormulario((r as { requestState?: unknown }).requestState);
}

/**
 * 0.27.0: as 18 ações. Num app com formulário (`formulario` = o hash da chamada), cria o pedido e devolve o formulário;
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

/** O cartão: só o pareamento (FERRAMENTA_DO_CARTAO). App sem cartão: "Bloqueado", e nem o pedido é criado. */
export function executarEscrita<Corpo>(pedidos: Pedidos, temTela: TemTela, ferramenta: string, corpo: Corpo, previa: Previa, enviar: Enviar<Corpo>, opcoes: OpcoesDoPedido = {}): CallToolResult {
  if (!temTela()) return { isError: true, content: [{ type: "text", text: MENSAGEM_BLOQUEADO_PAREAMENTO }], structuredContent: { erro: MENSAGEM_BLOQUEADO_PAREAMENTO } };
  conferirPrevia(previa);
  const { id, codigo, expiraEm } = pedidos.criar(ferramenta, corpo, previa, enviar, undefined, opcoes);
  const para = limpar(`${previa.titulo} (para: ${opcoes.alvoParaOClaude ?? previa.alvo})`);
  const paraOClaude = textoParaOClaude(id, para);
  return {
    content: [{ type: "text", text: paraOClaude }],
    // Dois leitores: o modelo (sempre, e só ele recebe isto na aba Code) e o dono (só se o cartão não aparecer).
    // O `pedido` fica aqui porque o cartão (ui/confirmar.js) o lê daqui.
    structuredContent: { pedido: id, para_o_claude: paraOClaude, se_o_cartao_nao_apareceu: AVISO_PARA_QUEM_USA },
    // A prévia inteira vai no `_meta` (o cartão lê daqui; o modelo não vê).
    _meta: { codigo, previa: { ...previa, valido_por_minutos: Math.round(VALIDADE_MS / 60_000), valido_ate: new Date(expiraEm).toISOString() } },
  };
}
