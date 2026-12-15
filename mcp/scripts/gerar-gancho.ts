// 0.32.0, ticket 02 (postbuild, depois de copiar o servidor para o plugin): gera plugin/hooks/leituras.json, a lista que o gancho
// do plugin (plugin/hooks/liberar-leituras.mjs) lê para liberar as leituras sem pedir permissão.
// A lista sai do servidor pronto (mcpb/server/index.mjs, o mesmo do plugin e do .mcpb): ele sobe por stdio com a trava de teste
// (cofre em memória, pastas temporárias, socket inerte, nunca o WhatsApp) e um cliente que declara formulário, como a aba Code, pede
// o `tools/list`; ficam as ferramentas marcadas como só leitura, menos as dos turnos fechados (src/gancho.ts).
// O arquivo vai no git (é pequeno e o plugin roda sem build); test/v0320-gancho.test.ts falha se ele ficar velho.

import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { listaDoGancho, type FerramentaListada } from "../src/gancho.ts";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SERVIDOR_PRONTO = join(RAIZ, "mcpb", "server", "index.mjs");
export const ARQUIVO_DA_LISTA = join(RAIZ, "..", "plugin", "hooks", "leituras.json");

/** O `tools/list` do servidor pronto, numa pasta temporária, com a trava de teste. */
export async function ferramentasDoServidorPronto(servidor = SERVIDOR_PRONTO): Promise<FerramentaListada[]> {
  const pasta = mkdtempSync(join(tmpdir(), "wa-gancho-"));
  const transporte = new StdioClientTransport({
    command: process.execPath,
    args: [servidor],
    env: {
      ...getDefaultEnvironment(),
      HOME: pasta,
      WA_TESTE_CHAVE: randomBytes(32).toString("hex"),
      WA_DADOS_DIR: join(pasta, "dados"),
      WA_LOGS_DIR: join(pasta, "logs"),
      WA_TESTE_SOCKET: "falso",
    },
    cwd: dirname(servidor),
    stderr: "ignore",
  });
  const cliente = new Client({ name: "gerar-gancho", version: "1.0.0" }, { capabilities: { elicitation: { form: {} } } });
  try {
    await cliente.connect(transporte, { timeout: 30_000 });
    const ferramentas: FerramentaListada[] = [];
    let cursor: string | undefined;
    do {
      const pagina = await cliente.listTools(cursor ? { cursor } : {});
      ferramentas.push(...(pagina.tools as FerramentaListada[]));
      cursor = pagina.nextCursor;
    } while (cursor);
    return ferramentas;
  } finally {
    await cliente.close().catch(() => undefined);
    await transporte.close().catch(() => undefined);
    rmSync(pasta, { recursive: true, force: true });
  }
}

/** Escreve a lista (só se mudou) e devolve o conteúdo. */
export async function gerarGancho(servidor = SERVIDOR_PRONTO, destino = ARQUIVO_DA_LISTA): Promise<{ texto: string; mudou: boolean }> {
  const lista = listaDoGancho(await ferramentasDoServidorPronto(servidor));
  if (lista.leituras.length === 0) throw new Error("gerar-gancho: o servidor pronto não listou nenhuma leitura");
  const texto = `${JSON.stringify(lista, null, 2)}\n`;
  let antes = "";
  try {
    antes = readFileSync(destino, "utf8");
  } catch {
    antes = "";
  }
  if (antes !== texto) writeFileSync(destino, texto);
  return { texto, mudou: antes !== texto };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { texto, mudou } = await gerarGancho();
  const lista = JSON.parse(texto) as { servidores: string[]; leituras: string[] };
  console.log(`gerar-gancho: ${lista.leituras.length} leituras em plugin/hooks/leituras.json, para ${lista.servidores.length} nomes do servidor${mudou ? " (mudou)" : " (igual)"}`);
}
