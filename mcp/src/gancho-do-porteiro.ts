// 0.25.0, ticket 01: a entrada do gancho do porteiro. É a PRIMEIRA importação do stdio.ts: quando o Claude Code roda esta cópia do
// pacote com a marca `--porteiro-do-turno <config>` (o gancho PreToolUse do turno principal), ela decide a ferramenta e sai AQUI,
// antes de qualquer outro módulo do servidor rodar. Sem a marca, não faz nada (o servidor sobe como sempre).
// Escreve no stderr com writeSync: no Mac, o stderr em cano é assíncrono e o process.exit cortaria o texto.

import { readFileSync, writeSync } from "node:fs";
import { FLAG_DO_GANCHO, rodarGancho } from "./porteiro-de-fora.ts";

const i = process.argv.indexOf(FLAG_DO_GANCHO);
if (i >= 2) {
  let entrada = "";
  try {
    entrada = readFileSync(0, "utf8");
  } catch {
    /* sem entrada: o rodarGancho barra */
  }
  // Qualquer erro vira código 2: o Claude Code roda a ferramenta quando o gancho sai com outro código (falha aberta).
  let r: { codigo: 0 | 2; stderr: string };
  try {
    r = rodarGancho(entrada, process.argv[i + 1] ?? "");
  } catch {
    r = { codigo: 2, stderr: "Porteiro: não consegui conferir esta ferramenta, então ela foi barrada por segurança." };
  }
  if (r.stderr) {
    try {
      writeSync(2, `${r.stderr}\n`);
    } catch {
      /* stderr fechado */
    }
  }
  process.exit(r.codigo);
}
