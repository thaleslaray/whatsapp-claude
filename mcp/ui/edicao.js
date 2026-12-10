// Lógica do que o cartão do pareamento mostra e manda, sem tocar no DOM, para dar para testar no Node, e a decisão do
// lote, que o servidor usa. Adaptado do MCP do Instagram (ui/edicao.js).
// 0.27.0: o cartão ficou só no pareamento; o texto editável, o lote, o arquivo, a enquete e o bloco "De outra pessoa"
// saíram daqui com o cartão das mensagens (o formulário do app mostra tudo em texto).
import { sha256Hex } from "./sha256.js";

/**
 * 0.16.0: o código DE CONVERSA de um pedido: SHA-256("conversa\n" + código de tela), 32 primeiros caracteres. O código
 * que chega no `_meta` é o de tela (só o wa_confirmar_tela, do cartão, aceita); o wa_confirmar (o do modelo) só aceita
 * este, que o cartão calcula na hora do clique e manda no chat. Assim nada do resultado da ferramenta (`content`,
 * `structuredContent`, `_meta`) vale pelo wa_confirmar. O servidor faz a mesma conta (codigoDeConversa).
 */
export function codigoDeConversa(codigo) {
  return sha256Hex("conversa\n" + codigo).slice(0, 32);
}

/** Mensagem do caminho sem ferramenta da tela (aba Code). */
export function mensagemDeConfirmacao(id, codigo) {
  return "Confirmo o pedido " + id + ", código " + codigo + ".";
}

/**
 * A mensagem que o cartão do pareamento manda no chat quando o app não deixa o cartão chamar o servidor (aba Code).
 * `codigo` é o de tela (do `_meta`); pelo chat vai SEMPRE o código de conversa (0.16.0), nunca o de tela.
 */
export function confirmacaoPeloChat(id, codigo) {
  return mensagemDeConfirmacao(id, codigoDeConversa(codigo));
}

/** O que vai depois de "Para:" (o resumo do registro). Com o nome que a pessoa usa (de terceiros), "Nome (alvo)". */
export function destinatario(sc) {
  const t = sc && sc.conteudo_de_terceiros;
  const nome = t && typeof t.nome === "string" && t.nome.trim() !== "" ? t.nome.trim() : "";
  const alvo = (sc && sc.alvo) || "?";
  return nome ? nome + " (" + alvo + ")" : alvo;
}

/** Linhas que ficam sempre à vista: avisos e consequência sem volta. */
const LINHA_A_VISTA = /^(Aviso:|Ação sem volta)/;

/**
 * Separa as linhas do cartão: avisos e "ação sem volta" ficam à vista; o resto vai para "Ver detalhes".
 * Uma linha só não vale um botão: fica à vista. A ordem original é mantida dentro de cada grupo.
 */
export function separarDetalhes(linhas) {
  const validas = Array.isArray(linhas) ? linhas.filter((l) => typeof l === "string") : [];
  const aVista = validas.filter((l) => LINHA_A_VISTA.test(l));
  const recolhidas = validas.filter((l) => !LINHA_A_VISTA.test(l));
  if (recolhidas.length <= 1) return { aVista: [...validas], recolhidas: [] };
  return { aVista, recolhidas };
}

/** O dado que evita engano, bem à vista logo abaixo do título (no pareamento por código, o número). Vazio se não tem. */
export function destaqueParaMostrar(sc) {
  return sc && typeof sc.destaque === "string" ? sc.destaque.trim() : "";
}

// ---------- 0.17.0: a decisão do wa_responder_lote ----------
// O "texto" do pedido do lote é a DECISÃO do dono, em JSON canônico ({ enviar: [boolean por item], mensagens: [[texto,
// ...] por item] }). Desde a 0.27.0 o formulário do app a monta a partir das caixas e dos campos (ferramentas/lote.ts), e
// o `comTexto` do lote a confere com as mesmas regras de antes.

/** A decisão do lote como texto canônico. */
export function serializarLote(enviar, mensagens) {
  return JSON.stringify({ enviar, mensagens });
}

/** Lê o texto canônico. Devolve { enviar, mensagens } ou lança Error com a frase em português. */
export function lerLote(texto) {
  let o;
  try {
    o = JSON.parse(texto);
  } catch {
    throw new Error("A decisão do lote não é válida. Nada foi enviado.");
  }
  const ok =
    o &&
    typeof o === "object" &&
    Array.isArray(o.enviar) &&
    o.enviar.every((x) => typeof x === "boolean") &&
    Array.isArray(o.mensagens) &&
    o.mensagens.length === o.enviar.length &&
    o.mensagens.every((m) => Array.isArray(m) && m.every((t) => typeof t === "string"));
  if (!ok) throw new Error("A decisão do lote não é válida. Nada foi enviado.");
  return { enviar: o.enviar, mensagens: o.mensagens };
}
