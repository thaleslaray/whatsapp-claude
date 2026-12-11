// 0.27.0, ticket 03 (acréscimo): a extensão serve por padrão as duas eras do protocolo MCP, a de 2025 e a de 2026.
// `WA_PROTOCOLO=2025` força só a de 2025 (o jeito de voltar atrás); o antigo `moderno` continua valendo as duas.
// Prova no servidor de verdade (src/stdio.ts num processo filho, sem rede, socket inerte, cofre em memória): um cliente
// da era de 2026 é atendido nela e um da de 2025 continua atendido; com `2025`, só o de 2025.
// 0.31.0, ticket 01: nas duas eras, o pareamento só por código, pelo formulário: o formulário com o aviso de risco e o
// número, o aceite e o código na resposta (o socket inerte do autoteste devolve um código falso, sem rede).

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
import { CODIGO_DO_AUTOTESTE } from "../src/socket-de-autoteste.ts";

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

/** O formulário que o servidor pediu ao cliente (elicitation, modo form). */
interface Formulario {
  message: string;
  requestedSchema: { properties: Record<string, Record<string, unknown>>; required?: string[] };
}

/**
 * Um cliente MCP ligado ao src/stdio.ts de verdade, como o Claude Desktop sobe (com a trava de teste e sem rede).
 * `aoFormulario`: o dono no formulário (0.31.0); sem ele, o cliente declara formulário mas não responde a nenhum.
 */
async function ligar(era: "2025" | "2026", extra: Record<string, string> = {}, aoFormulario?: (f: Formulario) => { action: "accept"; content: Record<string, string> } | { action: "decline" }): Promise<Client> {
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
  if (aoFormulario) cliente.setRequestHandler("elicitation/create", async (pedido) => aoFormulario(pedido.params as unknown as Formulario));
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

describe("0.31.0: o pareamento por código no servidor de verdade, nas duas eras", () => {
  for (const era of ["2026", "2025"] as const) {
    it(`era ${era}: o formulário (aviso de risco e o número já preenchido), o aceite e o código na resposta`, async () => {
      const formularios: Formulario[] = [];
      const cliente = await ligar(era, {}, (f) => {
        formularios.push(f);
        return { action: "accept", content: { numero: String(f.requestedSchema.properties.numero?.default ?? "") } };
      });
      if (era === "2026") assert.equal(cliente.getNegotiatedProtocolVersion(), "2026-07-28");
      const nomes = (await cliente.listTools()).tools.map((t) => t.name);
      assert.ok(nomes.includes("wa_parear"));
      for (const fora of ["wa_confirmar", "wa_qr", "wa_confirmar_tela"]) assert.ok(!nomes.includes(fora), fora);
      assert.ok(!(await cliente.listResources()).resources.some((r) => r.uri.startsWith("ui://")), "nenhuma tela");
      const r = await cliente.callTool({ name: "wa_parear", arguments: { numero: "+55 11 90000-0000" } }, { timeout: 60_000 });
      assert.equal(r.isError, undefined, JSON.stringify(r));
      // O formulário: um só, com o aviso de risco e o número do argumento no campo.
      assert.equal(formularios.length, 1);
      assert.match(formularios[0]!.message, /não oficial/i);
      // 0.31.0, ticket 03: o formulário enxuto traz só o aviso; onde digitar vem na resposta, com o código.
      assert.doesNotMatch(formularios[0]!.message, /Vale por|Conectar com número de telefone/);
      assert.equal(formularios[0]!.requestedSchema.properties.numero?.default, "5511900000000");
      // O código na resposta, com onde digitar e os segundos.
      const sc = r.structuredContent as { estado?: string; confirmacao?: string; resultado?: Record<string, unknown> };
      assert.equal(sc.estado, "feito");
      assert.equal(sc.confirmacao, "formulario");
      assert.equal(sc.resultado?.codigo_de_pareamento, CODIGO_DO_AUTOTESTE);
      assert.ok(Number(sc.resultado?.segundos_restantes) > 0);
      assert.match(String(sc.resultado?.onde_digitar), /Conectar com número de telefone/);
      const texto = (r.content as Array<{ text?: string }>).map((b) => b.text ?? "").join("\n");
      assert.match(texto, new RegExp(`Código de pareamento: ${CODIGO_DO_AUTOTESTE}`));
      // O andamento, sem tela.
      const estado = await cliente.callTool({ name: "wa_estado", arguments: {} });
      const e = estado.structuredContent as { situacao?: string; pareamento?: { codigo_de_pareamento?: string } };
      assert.equal(e.situacao, "aguardando_codigo");
      assert.equal(e.pareamento?.codigo_de_pareamento, CODIGO_DO_AUTOTESTE);
    });

    it(`era ${era}: recusar o formulário não pareia`, async () => {
      const cliente = await ligar(era, {}, () => ({ action: "decline" }));
      const r = await cliente.callTool({ name: "wa_parear", arguments: { numero: "5511900000000" } }, { timeout: 60_000 });
      assert.equal(r.isError, undefined, JSON.stringify(r));
      assert.equal((r.structuredContent as { estado?: string }).estado, "recusado");
      const e = (await cliente.callTool({ name: "wa_estado", arguments: {} })).structuredContent as { situacao?: string; pareamento?: unknown };
      assert.equal(e.situacao, "nao_pareado");
      assert.equal(e.pareamento, undefined);
    });
  }
});

// 0.31.0, ticket 03: o limite maior de leitura. As ferramentas de leitura que, pelos limites do código, podem passar de
// 50.000 caracteres declaram no `tools/list` a marcação do Claude Code para o tamanho do resultado (200.000; o teto dele é
// 500.000). Testado em 11/12 no Claude Code 2.1.345: sem ela, um resultado de 120 mil caracteres virou arquivo; com ela,
// chegou inteiro. As outras não a declaram.
describe("0.31.0: o limite maior de leitura no tools/list, nas duas eras", () => {
  const MARCADAS = ["wa_atendente_memoria", "wa_jeito_conversa", "wa_leitor_conversa", "wa_ler_conversa", "wa_sala_conversa", "wa_sala_memoria"];
  for (const era of ["2026", "2025"] as const) {
    it(`era ${era}: só as leituras que passam de 50 mil levam "anthropic/maxResultSizeChars": 200000`, async () => {
      const cliente = await ligar(era);
      const { tools } = await cliente.listTools();
      const marcadas = tools.filter((t) => (t._meta as Record<string, unknown> | undefined)?.["anthropic/maxResultSizeChars"] !== undefined);
      assert.deepEqual(marcadas.map((t) => t.name).sort(), MARCADAS);
      for (const t of marcadas) assert.equal((t._meta as Record<string, unknown>)["anthropic/maxResultSizeChars"], 200_000, t.name);
      for (const t of marcadas) assert.equal(t.annotations?.readOnlyHint, true, `${t.name} é de leitura`);
    });
  }
});
