// 0.32.0, ticket 02: o gancho do plugin que libera só as leituras.
// - O plugin traz um gancho PreToolUse (`plugin/hooks/hooks.json` + `plugin/hooks/liberar-leituras.mjs`) que devolve
//   `permissionDecision: "allow"` só para as ferramentas de leitura, nos três nomes do servidor: o do plugin
//   (`mcp__plugin_whatsapp-pessoal_whatsapp__`), a cópia `whatsapp` da configuração do Claude Code e a extensão do Desktop na
//   aba Code (`mcp__WhatsApp_pessoal__`). Qualquer outro nome, ou entrada inválida: não devolve nada, e o Claude Code segue a
//   regra normal (pede a permissão).
// - A lista (`plugin/hooks/leituras.json`) é gerada no build (scripts/gerar-gancho.ts), das ferramentas marcadas como só
//   leitura, menos as que só existem nos turnos fechados do robô. Aqui: ela é igual às leituras registradas, nenhuma escrita
//   nem ação do formulário entra, e uma ferramenta nova de escrita fica de fora sozinha.
// - Os turnos do robô: o gancho não muda nada neles (o principal nega os três nomes inteiros; os fechados não carregam plugin).
// Seams: os JSON do plugin, o `decidir` e o `responder` do script do gancho, o script de verdade por processo (stdin/stdout),
// o registro e o `tools/list` do servidor (montar + cliente em memória) e `argumentosDoTurno`.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { FERRAMENTAS_COM_FORMULARIO } from "../src/escrita.ts";
import { leiturasDoGancho, listaDoGancho, MATCHER_DO_GANCHO, SERVIDORES_DO_GANCHO, SO_NOS_TURNOS_FECHADOS } from "../src/gancho.ts";
import { registrarEscritaDireta, registrarLeitura, respostaJson } from "../src/respostas.ts";
import { argumentosDoTurno, NOME_DA_EXTENSAO_NA_ABA_CODE, NOME_DO_SERVIDOR_DO_PLUGIN, NOME_NA_CONFIGURACAO_GERAL, NOME_NO_TURNO } from "../src/robo.ts";
import * as z from "zod/v4";
import { conectarCliente, montar, textoDe, type Montagem } from "./ajuda.ts";
// @ts-expect-error: script .mjs do plugin, sem tipos (o mesmo que o Claude Code roda)
import { decidir, lerLista, responder } from "../../plugin/hooks/liberar-leituras.mjs";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN = join(RAIZ, "..", "plugin");
const SCRIPT = join(PLUGIN, "hooks", "liberar-leituras.mjs");
const ARQUIVO_DA_LISTA = join(PLUGIN, "hooks", "leituras.json");
const lerJson = (caminho: string) => JSON.parse(readFileSync(caminho, "utf8"));
const lista = lerJson(ARQUIVO_DA_LISTA) as { servidores: string[]; leituras: string[] };
const ganchos = lerJson(join(PLUGIN, "hooks", "hooks.json"));
const pluginJson = lerJson(join(PLUGIN, ".claude-plugin", "plugin.json"));
const manifesto = lerJson(join(RAIZ, "mcpb", "manifest.json"));

type Ferramenta = { name: string; annotations?: { readOnlyHint?: boolean } };

/** O que o gancho devolve quando libera (o formato do PreToolUse, `hookSpecificOutput`). */
const LIBERA = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } };
const entrada = (tool_name: unknown, extra: Record<string, unknown> = {}) => ({ session_id: "s", hook_event_name: "PreToolUse", tool_name, tool_input: {}, ...extra });
const comoLista = (l: { servidores: string[]; leituras: string[] }) => ({ servidores: new Set(l.servidores), leituras: new Set(l.leituras) });

let m: Montagem;
let ferramentas: Ferramenta[] = [];
let cliente: Client;
let fecharCliente: () => Promise<void>;
before(async () => {
  m = await montar();
  // A aba Code declara formulário: na lista dela aparecem todas as ferramentas (0.28.1).
  const c = await conectarCliente(m.ctx);
  cliente = c.cliente;
  fecharCliente = c.fechar;
  ferramentas = (await cliente.listTools()).tools as Ferramenta[];
});
after(async () => {
  await fecharCliente();
  await m.fechar();
});

describe("0.32.0, ticket 02: a lista das leituras (plugin/hooks/leituras.json)", () => {
  it("é igual às ferramentas registradas como leitura, menos as dos turnos fechados do robô, em ordem", () => {
    const registradas = [...m.ctx.ferramentas.entries()].filter(([, f]) => f.leitura).map(([n]) => n);
    const esperadas = registradas.filter((n) => !SO_NOS_TURNOS_FECHADOS.has(n)).sort();
    assert.deepEqual(lista.leituras, esperadas, "a lista do plugin está velha: rode `npm run build` em mcp/");
    assert.deepEqual(leiturasDoGancho(ferramentas), esperadas, "o `tools/list` do servidor diz outra coisa");
    assert.equal(lista.leituras.length, 14);
  });

  it("o arquivo é exatamente o que o build gera (servidores e leituras), sem edição à mão", () => {
    assert.equal(readFileSync(ARQUIVO_DA_LISTA, "utf8"), `${JSON.stringify(listaDoGancho(ferramentas), null, 2)}\n`);
  });

  it("nenhuma escrita, nenhuma ação do formulário e nenhuma ferramenta sem a marca de só leitura entra", () => {
    const porNome = new Map(ferramentas.map((f) => [f.name, f]));
    for (const n of lista.leituras) {
      assert.equal(porNome.get(n)?.annotations?.readOnlyHint, true, `${n} sem readOnlyHint`);
      assert.equal(m.ctx.ferramentas.get(n)?.leitura, true, `${n} não foi registrada como leitura`);
      assert.ok(!FERRAMENTAS_COM_FORMULARIO.has(n), `${n} pede o formulário`);
    }
    const escritas = ferramentas.filter((f) => f.annotations?.readOnlyHint !== true).map((f) => f.name);
    assert.equal(ferramentas.length, 57);
    assert.equal(escritas.length, 37, "57 ferramentas: 20 leituras (14 na lista, 6 dos turnos fechados) e 37 escritas");
    for (const n of escritas) assert.ok(!lista.leituras.includes(n), `${n}, que escreve, está na lista`);
    for (const n of FERRAMENTAS_COM_FORMULARIO) assert.ok(!lista.leituras.includes(n), `${n} está na lista`);
  });

  it("uma ferramenta nova de escrita fica de fora sozinha; uma leitura nova entra (e a lista do arquivo fica velha, o que o teste acima pega)", async () => {
    const extras = [
      (server: Parameters<typeof registrarLeitura>[0]) =>
        registrarLeitura(server, "wa_teste_leitura_nova", { title: "t", description: "d", inputSchema: z.strictObject({}) }, async () => respostaJson({ ok: true })),
      (server: Parameters<typeof registrarLeitura>[0]) =>
        registrarEscritaDireta(server, "wa_teste_escrita_nova", { destrutiva: false, idempotente: true }, { title: "t", description: "d", inputSchema: z.strictObject({}) }, async () => respostaJson({ ok: true })),
    ];
    const c = await conectarCliente(m.ctx, { extras });
    try {
      const novas = leiturasDoGancho((await c.cliente.listTools()).tools as Ferramenta[]);
      assert.ok(novas.includes("wa_teste_leitura_nova"));
      assert.ok(!novas.includes("wa_teste_escrita_nova"));
      assert.notDeepEqual(novas, lista.leituras);
    } finally {
      await c.fechar();
    }
    // Sem a marca, ou com a marca e na lista do formulário: fora.
    assert.deepEqual(leiturasDoGancho([{ name: "wa_sem_marca" }, { name: "wa_marca_falsa", annotations: { readOnlyHint: false } }, { name: "wa_responder", annotations: { readOnlyHint: true } }, { name: "wa_estado", annotations: { readOnlyHint: true } }]), ["wa_estado"]);
  });

  it("as que ficam fora são leituras que só existem dentro de um turno fechado: fora dele, recusam", async () => {
    const leiturasFora = [...SO_NOS_TURNOS_FECHADOS].filter((n) => m.ctx.ferramentas.get(n)?.leitura);
    assert.deepEqual(leiturasFora.sort(), ["wa_atendente_conversa", "wa_atendente_memoria", "wa_jeito_conversa", "wa_leitor_conversa", "wa_sala_conversa", "wa_sala_memoria"]);
    for (const n of leiturasFora) {
      const r = await cliente.callTool({ name: n, arguments: {} });
      assert.equal(r.isError, true, n);
      assert.match(textoDe(r as never), /só existe dentro de um turno/, n);
    }
    // As de escrita da lista (as do turno principal) também não são leituras: ficam fora de qualquer jeito.
    for (const n of SO_NOS_TURNOS_FECHADOS) if (!m.ctx.ferramentas.get(n)?.leitura) assert.ok(m.ctx.ferramentas.has(n), `${n} não existe`);
    // As da lista não dependem de turno (o dono as usa na aba Code): nenhuma recusa por estar fora dele.
    for (const n of lista.leituras) {
      const r = await cliente.callTool({ name: n, arguments: {} });
      assert.doesNotMatch(textoDe(r as never), /só existe dentro de um turno|só no turno/, n);
    }
  });
});

describe("0.32.0, ticket 02: os três nomes e o hooks.json", () => {
  it("os servidores da lista: o do plugin, a cópia `whatsapp` e a extensão do Desktop na aba Code (o nome de exibição do .mcpb, como o Claude Code o escreve)", () => {
    assert.deepEqual(lista.servidores, [...SERVIDORES_DO_GANCHO]);
    assert.deepEqual([...SERVIDORES_DO_GANCHO], [NOME_DO_SERVIDOR_DO_PLUGIN, NOME_NA_CONFIGURACAO_GERAL, NOME_DA_EXTENSAO_NA_ABA_CODE]);
    assert.equal(NOME_DO_SERVIDOR_DO_PLUGIN, `plugin_${pluginJson.name}_${Object.keys(pluginJson.mcpServers)[0]}`);
    assert.equal(NOME_DA_EXTENSAO_NA_ABA_CODE, String(manifesto.display_name).replace(/[^A-Za-z0-9_-]/g, "_"));
    assert.equal(NOME_DA_EXTENSAO_NA_ABA_CODE, "WhatsApp_pessoal");
    assert.ok(!SERVIDORES_DO_GANCHO.includes(NOME_NO_TURNO), "o servidor do turno do robô (`wa`) nunca");
  });

  it("um gancho PreToolUse só, em hooks/hooks.json (nada no plugin.json, que carregaria duas vezes), em forma exec com o node", () => {
    assert.equal(pluginJson.hooks, undefined);
    assert.deepEqual(Object.keys(ganchos.hooks), ["PreToolUse"]);
    assert.equal(ganchos.hooks.PreToolUse.length, 1);
    const [grupo] = ganchos.hooks.PreToolUse;
    assert.equal(grupo.matcher, MATCHER_DO_GANCHO);
    assert.deepEqual(grupo.hooks, [{ type: "command", command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/hooks/liberar-leituras.mjs"], timeout: 10 }]);
  });

  it("o matcher pega os três nomes (com qualquer ferramenta wa_) e nenhum outro servidor", () => {
    const re = new RegExp(MATCHER_DO_GANCHO);
    for (const s of SERVIDORES_DO_GANCHO) for (const f of ferramentas) assert.ok(re.test(`mcp__${s}__${f.name}`), `${s} ${f.name}`);
    for (const fora of ["mcp__wa__wa_estado", "mcp__instagram__ig_contas", "mcp__whatsapp2__wa_estado", "mcp__plugin_outro_whatsapp__wa_estado", "mcp__whatsapp_pessoal__wa_estado", "Bash", "wa_estado", "xmcp__whatsapp__wa_estado"]) {
      assert.ok(!re.test(fora), fora);
    }
  });
});

describe("0.32.0, ticket 02: como o gancho decide (decidir)", () => {
  const l = comoLista(lista);

  it("leitura da lista, num dos três nomes: libera", () => {
    for (const s of SERVIDORES_DO_GANCHO) {
      for (const n of lista.leituras) {
        const r = decidir(entrada(`mcp__${s}__${n}`), l);
        assert.deepEqual({ hookSpecificOutput: { ...r?.hookSpecificOutput, permissionDecisionReason: undefined } }, { hookSpecificOutput: { ...LIBERA.hookSpecificOutput, permissionDecisionReason: undefined } }, `${s} ${n}`);
        assert.match(r.hookSpecificOutput.permissionDecisionReason, /leitura/i);
      }
    }
  });

  it("escrita, ação do formulário e leitura de turno fechado, nos três nomes: não devolve nada", () => {
    const fora = ferramentas.map((f) => f.name).filter((n) => !lista.leituras.includes(n));
    assert.ok(fora.length >= 40);
    for (const s of SERVIDORES_DO_GANCHO) for (const n of fora) assert.equal(decidir(entrada(`mcp__${s}__${n}`), l), undefined, `${s} ${n}`);
  });

  it("outro servidor, nome parecido ou ferramenta desconhecida: não devolve nada", () => {
    for (const nome of [
      "mcp__wa__wa_estado",
      `mcp__${NOME_NO_TURNO}__wa_ler_conversa`,
      "mcp__instagram__wa_estado",
      "mcp__plugin_outro_whatsapp__wa_estado",
      "mcp__WHATSAPP__wa_estado",
      "mcp__whatsapp_pessoal__wa_estado",
      "mcp__whatsapp__wa_estado_x",
      "mcp__whatsapp__wa_estado__x",
      "mcp__whatsapp__",
      "mcp__whatsapp__wa_inexistente",
      "mcp__whatsapp__wa_ESTADO",
      " mcp__whatsapp__wa_estado",
      "wa_estado",
      "Bash",
      "Read",
      "",
    ]) {
      assert.equal(decidir(entrada(nome), l), undefined, nome);
    }
  });

  it("entrada inválida: não devolve nada", () => {
    const valido = `mcp__whatsapp__wa_estado`;
    assert.ok(decidir(entrada(valido), l), "o controle libera");
    for (const e of [undefined, null, "", 42, [], {}, "mcp__whatsapp__wa_estado", { tool_name: valido }, entrada(valido, { hook_event_name: "PostToolUse" }), entrada(valido, { hook_event_name: undefined }), entrada(42), entrada(null), entrada([valido])]) {
      assert.equal(decidir(e, l), undefined, JSON.stringify(e));
    }
  });

  it("a lista é conferida antes de valer: arquivo estragado, sem as duas listas ou com algo que não é texto, e o gancho não libera nada", () => {
    const pasta = mkdtempSync(join(tmpdir(), "wa-gancho-"));
    try {
      const arquivo = join(pasta, "leituras.json");
      for (const ruim of ["", "{", "[]", "null", JSON.stringify({ servidores: ["whatsapp"] }), JSON.stringify({ leituras: ["wa_estado"] }), JSON.stringify({ servidores: "whatsapp", leituras: ["wa_estado"] }), JSON.stringify({ servidores: ["whatsapp"], leituras: [1] })]) {
        writeFileSync(arquivo, ruim);
        assert.throws(() => lerLista(arquivo), Error, ruim);
        assert.equal(responder(JSON.stringify(entrada("mcp__whatsapp__wa_estado")), arquivo), "", ruim);
      }
      assert.equal(responder(JSON.stringify(entrada("mcp__whatsapp__wa_estado")), join(pasta, "nao-existe.json")), "");
      writeFileSync(arquivo, JSON.stringify({ servidores: ["whatsapp"], leituras: ["wa_estado"] }));
      assert.deepEqual(JSON.parse(responder(JSON.stringify(entrada("mcp__whatsapp__wa_estado")), arquivo)).hookSpecificOutput.permissionDecision, "allow");
      assert.equal(responder(JSON.stringify(entrada("mcp__whatsapp__wa_listar_conversas")), arquivo), "", "fora da lista dada");
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  });
});

describe("0.32.0, ticket 02: o script do gancho de verdade (node, stdin e stdout)", () => {
  const rodar = (stdin: string, script = SCRIPT) => spawnSync(process.execPath, [script], { input: stdin, encoding: "utf8", timeout: 20_000, env: { PATH: process.env.PATH ?? "" } });

  it("leitura: sai 0 com o JSON que libera; escrita, outro servidor e entrada ruim: sai 0 sem nada no stdout nem no stderr", () => {
    const leitura = rodar(JSON.stringify(entrada(`mcp__${NOME_DO_SERVIDOR_DO_PLUGIN}__wa_estado`)));
    assert.equal(leitura.status, 0);
    assert.equal(JSON.parse(leitura.stdout).hookSpecificOutput.permissionDecision, "allow");
    assert.equal(JSON.parse(leitura.stdout).hookSpecificOutput.hookEventName, "PreToolUse");
    for (const stdin of [JSON.stringify(entrada(`mcp__${NOME_DO_SERVIDOR_DO_PLUGIN}__wa_envio`)), JSON.stringify(entrada(`mcp__${NOME_DA_EXTENSAO_NA_ABA_CODE}__wa_responder`)), JSON.stringify(entrada("mcp__instagram__ig_contas")), "não é json", "", "{}"]) {
      const r = rodar(stdin);
      assert.equal(r.status, 0, stdin);
      assert.equal(r.stdout, "", stdin);
      assert.equal(r.stderr, "", stdin);
    }
  });

  it("sem a lista ao lado do script: não libera nada (e sai 0)", () => {
    const pasta = mkdtempSync(join(tmpdir(), "wa-gancho-"));
    try {
      const copia = join(pasta, "liberar-leituras.mjs");
      copyFileSync(SCRIPT, copia);
      const r = rodar(JSON.stringify(entrada("mcp__whatsapp__wa_estado")), copia);
      assert.equal(r.status, 0);
      assert.equal(r.stdout, "");
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  });
});

describe("0.32.0, ticket 02: o gancho e os turnos do robô", () => {
  const listaDe = (args: string[], flag: string) => {
    const i = args.indexOf(flag);
    const fim = args.findIndex((a, j) => j > i && a.startsWith("--"));
    return args.slice(i + 1, fim === -1 ? undefined : fim);
  };

  for (const tipo of ["conversa", "agenda"] as const) {
    it(`${tipo} (principal, carrega os plugins do dono): os três nomes que o gancho cobre vão negados inteiros, e regra de negar vale acima do gancho`, () => {
      const args = argumentosDoTurno({ configMcp: "{}", registradas: ["wa_estado", "wa_responder"], tipo });
      assert.equal(args[args.indexOf("--setting-sources") + 1], "user,project,local");
      const negadas = listaDe(args, "--disallowedTools");
      for (const s of SERVIDORES_DO_GANCHO) assert.equal(negadas.filter((n) => n === `mcp__${s}`).length, 1, `mcp__${s} negado uma vez`);
      // O servidor do próprio turno não é um dos três: o gancho não pega nada dele (as leituras do turno seguem negadas pela lista).
      assert.ok(!new RegExp(MATCHER_DO_GANCHO).test(`mcp__${NOME_NO_TURNO}__wa_estado`));
      assert.ok(negadas.includes(`mcp__${NOME_NO_TURNO}__wa_estado`));
    });
  }

  for (const tipo of ["aviso", "atendente", "sala", "leitor", "leitor_do_dono", "ficha"] as const) {
    it(`${tipo} (fechado): sem as configurações do dono, sem plugin e só o servidor do turno: o gancho nem carrega`, () => {
      const args = argumentosDoTurno({ configMcp: "{}", registradas: ["wa_estado"], tipo });
      assert.equal(args[args.indexOf("--setting-sources") + 1], "");
      assert.ok(args.includes("--strict-mcp-config"));
      assert.ok(!args.includes("--plugin-dir"));
      assert.equal(args[args.indexOf("--permission-mode") + 1], "dontAsk");
    });
  }
});
