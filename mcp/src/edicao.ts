// O resumo do destinatário (registro de ações) e a decisão canônica do lote (wa_responder_lote).
// 0.31.0, ticket 01: vieram de `ui/edicao.js`, a pasta da tela, que saiu do produto com a última tela (o QR do
// pareamento). O servidor sempre usou estas três; o resto daquele arquivo só servia ao cartão.

/** O alvo e o que veio de outra pessoa numa prévia (só o que o resumo do destinatário lê). */
export interface AlvoETerceiros {
  alvo?: string;
  conteudo_de_terceiros?: { nome?: string; [campo: string]: unknown };
}

/** O que vai depois de "Para:" (o resumo do registro). Com o nome que a pessoa usa (de terceiros), "Nome (alvo)". */
export function destinatario(sc: AlvoETerceiros): string {
  const t = sc?.conteudo_de_terceiros;
  const nome = t && typeof t.nome === "string" && t.nome.trim() !== "" ? t.nome.trim() : "";
  const alvo = sc?.alvo || "?";
  return nome ? `${nome} (${alvo})` : alvo;
}

// ---------- 0.17.0: a decisão do wa_responder_lote ----------
// O "texto" do pedido do lote é a DECISÃO do dono, em JSON canônico ({ enviar: [boolean por item], mensagens: [[texto,
// ...] por item] }). Desde a 0.27.0 o formulário do app a monta a partir das caixas e dos campos (ferramentas/lote.ts), e
// o `comTexto` do lote a confere com as mesmas regras de antes.

/** A decisão do lote como texto canônico. */
export function serializarLote(enviar: boolean[], mensagens: string[][]): string {
  return JSON.stringify({ enviar, mensagens });
}

/** Lê o texto canônico. Devolve { enviar, mensagens } ou lança Error com a frase em português. */
export function lerLote(texto: string): { enviar: boolean[]; mensagens: string[][] } {
  let o: unknown;
  try {
    o = JSON.parse(texto);
  } catch {
    throw new Error("A decisão do lote não é válida. Nada foi enviado.");
  }
  const d = o as { enviar?: unknown; mensagens?: unknown } | null;
  const ok =
    d !== null &&
    typeof d === "object" &&
    Array.isArray(d.enviar) &&
    d.enviar.every((x) => typeof x === "boolean") &&
    Array.isArray(d.mensagens) &&
    d.mensagens.length === d.enviar.length &&
    d.mensagens.every((m) => Array.isArray(m) && m.every((t) => typeof t === "string"));
  if (!ok) throw new Error("A decisão do lote não é válida. Nada foi enviado.");
  return { enviar: d.enviar as boolean[], mensagens: d.mensagens as string[][] };
}
