// 0.27.0, ticket 03 (acréscimo): a extensão serve por padrão as duas eras do protocolo MCP, a de 2025 e a de 2026.
// `WA_PROTOCOLO=2025` força só a de 2025 (o jeito de voltar atrás); o antigo `moderno` continua valendo as duas.
// Prova no servidor de verdade (src/stdio.ts num processo filho, sem rede, socket inerte, cofre em memória): um cliente
// da era de 2026 é atendido nela e um da de 2025 continua atendido; com `2025`, só o de 2025.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { servirAsDuasEras } from "../src/config.ts";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const limpar: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const f of limpar.splice(0).reverse()) await f();
});

describe("WA_PROTOCOLO: as duas eras por padrão", () => {
  it("vazio (ou o campo não preenchido) serve as duas; `2025` força só a de 2025; `moderno` continua valendo as duas", () => {
    assert.equal(servirAsDuasEras({}), true);
    assert.equal(servirAsDuasEras({ WA_PROTOCOLO: "" }), true);
    assert.equal(servirAsDuasEras({ WA_PROTOCOLO: "${user_config.WA_PROTOCOLO}" }), true);
    assert.equal(servirAsDuasEras({ WA_PROTOCOLO: "moderno" }), true);
    assert.equal(servirAsDuasEras({ WA_PROTOCOLO: "2025" }), false);
    assert.equal(servirAsDuasEras({ WA_PROTOCOLO: " 2025 " }), false);
  });
});

/** Um cliente MCP ligado ao src/stdio.ts de verdade, como o Claude Desktop sobe (com a trava de teste e sem rede). */
async function ligar(era: "2025" | "2026", extra: Record<string, string> = {}): Promise<Client> {
  const base = mkdtempSync(join(tmpdir(), "wa-eras-"));
  limpar.push(() => rmSync(base, { recursive: true, force: true }));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("WA_")) env[k] = v;
  Object.assign(env, { HOME: base, WA_TESTE_CHAVE: randomBytes(32).toString("hex"), WA_DADOS_DIR: join(base, "dados"), WA_LOGS_DIR: join(base, "logs"), WA_TESTE_SOCKET: "falso" }, extra);
  const transporte = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", pathToFileURL(join(RAIZ, "test", "setup.ts")).href, join(RAIZ, "src", "stdio.ts")],
    env,
    stderr: "ignore",
  });
  // A aba Code declarou formulário na prova do ticket 01; aqui a era é o que importa.
  const cliente = new Client({ name: "teste-eras", version: "0.0.0" }, { capabilities: { elicitation: { form: {} } }, ...(era === "2026" ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {}) });
  limpar.push(() => cliente.close().catch(() => undefined));
  limpar.push(() => transporte.close().catch(() => undefined));
  await cliente.connect(transporte, { timeout: 20_000 });
  return cliente;
}

describe("o servidor de verdade (stdio) nas duas eras", () => {
  it("sem configuração: o cliente de 2026 é atendido na de 2026 e o de 2025 continua atendido na de 2025", async () => {
    const moderno = await ligar("2026");
    assert.equal(moderno.getNegotiatedProtocolVersion(), "2026-07-28");
    const nomes = (await moderno.listTools()).tools.map((t) => t.name);
    assert.ok(nomes.includes("wa_responder_lote"));
    const estado = await moderno.callTool({ name: "wa_estado", arguments: {} });
    assert.equal(estado.isError, undefined, JSON.stringify(estado));

    const antigo = await ligar("2025");
    assert.ok((await antigo.listTools()).tools.some((t) => t.name === "wa_responder_lote"));
    assert.equal((await antigo.callTool({ name: "wa_estado", arguments: {} })).isError, undefined);
  });

  it("WA_PROTOCOLO=2025: o de 2025 é atendido e o de 2026 (fixo na de 2026) não conecta", async () => {
    const antigo = await ligar("2025", { WA_PROTOCOLO: "2025" });
    assert.equal((await antigo.callTool({ name: "wa_estado", arguments: {} })).isError, undefined);
    await assert.rejects(ligar("2026", { WA_PROTOCOLO: "2025" }));
  });
});
