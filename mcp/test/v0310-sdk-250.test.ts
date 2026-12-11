// 0.31.0, ticket 03: a peça do MCP (servidor e cliente de teste) na 2.5.0.
// - Na 2.5.0, um resultado com `structuredContent` e sem `content` ganha do SDK um bloco de texto com o JSON. Nenhuma
//   ferramenta deste servidor devolve assim (todas montam `content`): aqui se prova que o que o Claude lê (o `content`)
//   chega pelo SDK exatamente como a ferramenta o montou, nas duas eras, sem bloco a mais nem texto mudado.
// - A telemetria nova (OpenTelemetry) fica desligada.
// - Na era de 2025, o SDK espera o formulário por perna (10 minutos por padrão); com a validade de 30 minutos, o servidor
//   pede a espera igual à validade, para o dono ter o mesmo prazo nas duas eras.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "node:test";
import { VALIDADE_MS } from "../src/confirmacao.ts";
import { fabricaDeServidor, OPCOES_DO_SERVIDOR } from "../src/servidor.ts";
import { ANA, assentar, chamarCru, conectar, conectarCliente, GRUPO, montar, pn, type Montagem } from "./ajuda.ts";
import { msg } from "./socket-falso.ts";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const montagens: Montagem[] = [];
const fechamentos: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const f of fechamentos.splice(0).reverse()) await f();
  for (const m of montagens.splice(0).reverse()) await m.fechar();
});

async function cenario(): Promise<Montagem> {
  const m = await montar();
  montagens.push(m);
  const s = await conectar(m, { grupos: { [GRUPO]: { id: GRUPO, subject: "Família", size: 5, participants: [] } } });
  (await m.ctx.nucleo()).banco.permitirGrupo(GRUPO);
  s.mensagens([
    msg({ jid: pn(ANA), id: "A1", texto: "Que horas você chega?", nome: "Ana Paula" }),
    msg({ jid: GRUPO, id: "G1", texto: "almoço amanhã?", participante: pn(ANA) }),
  ]);
  await assentar(m);
  return m;
}

describe("0.31.0, ticket 03: SDK 2.5.0", () => {
  it("servidor e cliente de teste na 2.5.0, com a versão fixa", () => {
    const pacote = JSON.parse(readFileSync(join(RAIZ, "package.json"), "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    assert.equal(pacote.dependencies["@modelcontextprotocol/server"], "2.5.0");
    assert.equal(pacote.devDependencies["@modelcontextprotocol/client"], "2.5.0");
    for (const nome of ["server", "client"]) {
      const instalado = JSON.parse(readFileSync(join(RAIZ, "node_modules", "@modelcontextprotocol", nome, "package.json"), "utf8")) as { version: string };
      assert.equal(instalado.version, "2.5.0", nome);
    }
  });

  it("a telemetria (OpenTelemetry) fica desligada: o servidor não a pede, e nenhum código liga", () => {
    assert.notEqual((OPCOES_DO_SERVIDOR as { openTelemetry?: boolean }).openTelemetry, true);
    const fontes = (pasta: string): string[] =>
      readdirSync(pasta, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? fontes(join(pasta, e.name)) : e.name.endsWith(".ts") ? [join(pasta, e.name)] : []));
    for (const arquivo of fontes(join(RAIZ, "src"))) assert.doesNotMatch(readFileSync(arquivo, "utf8"), /openTelemetry\s*:\s*true/, arquivo);
  });

  it("na era de 2025, o SDK espera a resposta do formulário pelo mesmo prazo do pedido (30 minutos, não os 10 do SDK)", async () => {
    assert.equal(OPCOES_DO_SERVIDOR.inputRequired?.roundTimeoutMs, VALIDADE_MS);
    const m = await montar();
    montagens.push(m);
    const server = fabricaDeServidor(m.ctx)();
    // O valor que o SDK guardou para a espera de cada perna (o campo é interno; se o SDK mudar, este teste avisa).
    assert.equal((server.server as unknown as { _inputRequiredServing: { roundTimeoutMs: number } })._inputRequiredServing.roundTimeoutMs, VALIDADE_MS);
  });

  for (const moderno of [true, false]) {
    it(`era ${moderno ? "2026" : "2025"}: o que o Claude lê chega pelo SDK exatamente como a ferramenta montou (sem o texto automático da 2.5.0)`, async () => {
      const m = await cenario();
      const { cliente, fechar } = await conectarCliente(m.ctx, { moderno, manual: false, comFormulario: true });
      fechamentos.push(fechar);
      const chamadas: Array<[string, Record<string, unknown>]> = [
        ["wa_listar_conversas", {}],
        ["wa_ler_conversa", { conversa: ANA }],
        ["wa_buscar", { texto: "almoço" }],
        ["wa_listar_grupos", {}],
        ["wa_memoria", {}],
        ["wa_ler_conversa", { conversa: "ninguém com esse nome" }], // um erro
      ];
      for (const [nome, args] of chamadas) {
        const pelaRede = await chamarCru(cliente, nome, args);
        const direto = await m.ctx.ferramentas.get(nome)!.executar(args, { viaCanal: false, temFormulario: true });
        assert.ok(Array.isArray(pelaRede.content) && pelaRede.content.length > 0, nome);
        assert.deepEqual(pelaRede.content, direto.content, `${nome}: o content mudou no caminho`);
        assert.deepEqual(pelaRede.structuredContent, direto.structuredContent, `${nome}: o structuredContent mudou no caminho`);
      }
      // A volta de um formulário aceito: um bloco só, a frase para o Claude (nada do JSON repetido).
      const r = await chamarCru(cliente, "wa_envio", { ligar: true });
      assert.equal(r.structuredContent?.estado, "feito", JSON.stringify(r));
      assert.equal(r.content?.length, 1);
      assert.equal(r.content?.[0]?.text, r.structuredContent?.para_o_claude);
    });
  }
});
