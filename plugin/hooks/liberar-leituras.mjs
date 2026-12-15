// Gancho PreToolUse do plugin WhatsApp pessoal (0.32.0): libera, sem pedir a permissão do Claude Code, só as ferramentas de
// leitura do WhatsApp. Mandar, editar, apagar e as outras ações continuam pedindo a permissão (e o sim no formulário).
//
// Como decide: o nome da ferramenta tem de ser exatamente `mcp__<servidor>__<leitura>`, com o servidor e a leitura de
// leituras.json (ao lado deste arquivo; o build do servidor gera a lista das ferramentas marcadas como só leitura). Aí devolve
// `permissionDecision: "allow"`. Qualquer outro nome, entrada inválida, lista ausente ou estragada: não devolve nada e sai 0,
// e o Claude Code segue a regra normal. Este script nunca nega e nunca muda a entrada da ferramenta.
// Sem dependências: só o node, que o servidor do plugin já usa.

import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

export const LISTA = fileURLToPath(new URL("./leituras.json", import.meta.url));
const MOTIVO = "Leitura do WhatsApp (só lê, não manda nada a ninguém): liberada pelo plugin WhatsApp pessoal.";

const soTextos = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && x.length > 0);

/** Lê e confere a lista. Arquivo ausente, JSON estragado ou sem as duas listas de textos: lança. */
export function lerLista(caminho = LISTA) {
  const dados = JSON.parse(readFileSync(caminho, "utf8"));
  if (!dados || typeof dados !== "object" || Array.isArray(dados) || !soTextos(dados.servidores) || !soTextos(dados.leituras)) {
    throw new Error("leituras.json sem as listas de servidores e de leituras");
  }
  return { servidores: new Set(dados.servidores), leituras: new Set(dados.leituras) };
}

/** A decisão para uma entrada do PreToolUse já lida do JSON: o objeto que libera, ou undefined (nada a dizer). */
export function decidir(entrada, lista) {
  if (!entrada || typeof entrada !== "object" || Array.isArray(entrada)) return undefined;
  if (entrada.hook_event_name !== "PreToolUse") return undefined;
  const nome = entrada.tool_name;
  if (typeof nome !== "string") return undefined;
  for (const servidor of lista.servidores) {
    const prefixo = `mcp__${servidor}__`;
    if (nome.startsWith(prefixo) && lista.leituras.has(nome.slice(prefixo.length))) {
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: MOTIVO } };
    }
  }
  return undefined;
}

/** O texto que vai para o stdout, dado o stdin: o JSON que libera, ou "" (nada). Nunca lança. */
export function responder(textoDaEntrada, caminho = LISTA) {
  try {
    const decisao = decidir(JSON.parse(textoDaEntrada), lerLista(caminho));
    return decisao ? JSON.stringify(decisao) : "";
  } catch {
    return "";
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let texto = "";
  // Se a entrada nunca terminar, sai sem dizer nada (a regra normal vale) antes do limite do Claude Code.
  const prazo = setTimeout(() => process.exit(0), 5_000);
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (parte) => (texto += parte));
  process.stdin.on("error", () => process.exit(0));
  process.stdin.on("end", () => {
    clearTimeout(prazo);
    const saida = responder(texto);
    if (saida) process.stdout.write(saida);
  });
}
