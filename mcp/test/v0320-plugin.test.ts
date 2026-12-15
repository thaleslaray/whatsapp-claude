// 0.32.0, ticket 01: o repositório vira marketplace do Claude Code, e o plugin traz o servidor.
// - O marketplace (`.claude-plugin/marketplace.json`, na raiz) lista um plugin, `whatsapp-pessoal`, na pasta `plugin/`.
// - O plugin (`plugin/.claude-plugin/plugin.json`) declara o servidor `whatsapp` com `node ${CLAUDE_PLUGIN_ROOT}/server/index.mjs`,
//   a configuração com os mesmos campos e padrões do `.mcpb` e o mesmo env, com `WA_INSTALACAO=plugin`.
// - O servidor do plugin é o MESMO do `.mcpb`: o build copia `mcpb/server/` para `plugin/server/` (scripts/copiar-plugin.mjs);
//   a cópia fica fora do git do projeto de trabalho e só a publicação a versiona (decisões delegadas, docs/decisoes.md).
// - O nome novo das ferramentas (`mcp__plugin_whatsapp-pessoal_whatsapp__wa_…`): o turno principal do robô bloqueia esse servidor
//   inteiro, como a cópia `whatsapp` da configuração geral (0.28.1); os turnos fechados nem carregam plugin.
// - Coexistência: a extensão, a cópia `whatsapp` e o plugin na mesma pasta de dados: uma conexão só (o trinco).
// Seams: os manifestos (JSON), `argumentosDoTurno`, o script de cópia (pastas temporárias) e o src/stdio.ts de verdade (três
// processos com a trava de teste, sem rede, socket inerte, cofre em memória).

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { argumentosDoTurno, NOME_DO_SERVIDOR_DO_PLUGIN, NOME_NA_CONFIGURACAO_GERAL } from "../src/robo.ts";
import { VERSAO_SERVIDOR } from "../src/versao.ts";
// @ts-expect-error: script .mjs sem tipos (o mesmo do postbuild)
import { copiarServidor, diferencas } from "../scripts/copiar-plugin.mjs";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(RAIZ, "..");
const lerJson = (caminho: string) => JSON.parse(readFileSync(caminho, "utf8"));
const manifesto = lerJson(join(RAIZ, "mcpb", "manifest.json"));
const mercado = lerJson(join(REPO, ".claude-plugin", "marketplace.json"));
const plugin = lerJson(join(REPO, "plugin", ".claude-plugin", "plugin.json"));

/** O nome que o Claude Code dá às ferramentas de um servidor de plugin: `mcp__plugin_<plugin>_<servidor>__<ferramenta>`. */
const nomeNoClaudeCode = (p: string, s: string) => `plugin_${p}_${s}`.replace(/[^A-Za-z0-9_-]/g, "_");

describe("0.32.0: o marketplace na raiz do repositório", () => {
  it("um marketplace `whatsapp-claude` com um plugin, `whatsapp-pessoal`, na pasta ./plugin (a versão mora no plugin.json)", () => {
    assert.equal(mercado.name, "whatsapp-claude");
    assert.match(mercado.name, /^[A-Za-z0-9][A-Za-z0-9._-]*$/);
    assert.equal(mercado.owner?.name, "Thales Laray");
    assert.ok(typeof mercado.description === "string" && mercado.description.length > 0);
    assert.equal(mercado.plugins.length, 1);
    const [entrada] = mercado.plugins;
    assert.equal(entrada.name, "whatsapp-pessoal");
    assert.equal(entrada.source, "./plugin");
    assert.equal(entrada.version, undefined, "a versão fica só no plugin.json (o Claude Code avisa quando os dois dizem)");
    assert.ok(existsSync(join(REPO, entrada.source, ".claude-plugin", "plugin.json")));
  });
});

describe("0.32.0: o plugin", () => {
  it("o nome é o do .mcpb e não passa por plugin da Anthropic", () => {
    assert.equal(plugin.name, "whatsapp-pessoal");
    assert.equal(plugin.name, manifesto.name);
    assert.equal(plugin.displayName, manifesto.display_name);
    assert.doesNotMatch(plugin.name, /^(claude|anthropics?|cc-plugin)-/);
    assert.doesNotMatch(plugin.name, /(^|-)(claude|anthropics?)(-|$)/, "nem `claude` como palavra, que o validador do Claude Code aponta");
    assert.equal(plugin.author?.name, manifesto.author.name);
    assert.equal(plugin.license, "MIT");
    assert.equal(plugin.homepage, manifesto.homepage);
  });

  it("a versão é explícita e igual à do manifest (e à do servidor)", () => {
    assert.equal(plugin.version, manifesto.version);
    assert.equal(plugin.version, VERSAO_SERVIDOR);
  });

  it("a configuração tem os mesmos campos, na mesma ordem, com os mesmos tipos, textos, faixas e padrões do .mcpb", () => {
    assert.deepEqual(Object.keys(plugin.userConfig), Object.keys(manifesto.user_config));
    assert.deepEqual(plugin.userConfig, manifesto.user_config);
    for (const [chave, campo] of Object.entries(plugin.userConfig as Record<string, Record<string, unknown>>)) {
      assert.match(chave, /^[A-Za-z_][A-Za-z0-9_]*$/, `${chave}: chave que o Claude Code não aceita`);
      assert.ok(["string", "number", "boolean", "directory", "file"].includes(String(campo.type)), `${chave}: tipo ${campo.type}`);
      for (const k of Object.keys(campo)) assert.ok(["type", "title", "description", "required", "default", "min", "max", "options", "multiple", "sensitive"].includes(k), `${chave}: campo ${k} que o Claude Code recusa`);
      assert.notEqual(campo.sensitive, true, `${chave}: nenhum campo secreto (a chave vai para o cofre do sistema)`);
    }
  });

  it("um servidor só, `whatsapp`: node e o servidor pronto dentro do plugin, com o env do .mcpb e a marca `plugin`", () => {
    assert.deepEqual(Object.keys(plugin.mcpServers), ["whatsapp"]);
    const servidor = plugin.mcpServers.whatsapp;
    assert.equal(servidor.command, "node");
    assert.deepEqual(servidor.args, ["${CLAUDE_PLUGIN_ROOT}/server/index.mjs"]);
    assert.deepEqual(servidor.env, { ...manifesto.server.mcp_config.env, WA_INSTALACAO: "plugin" });
    for (const chave of Object.keys(manifesto.user_config)) assert.equal(servidor.env[chave], `\${user_config.${chave}}`, chave);
    // Nada de variável de teste, nem do turno: o token e o WA_SO_LEITOR que o turno principal põe no ambiente (0.28.1) chegam
    // à cópia do plugin sem que o env do plugin os apague.
    for (const fora of ["WA_TESTE_CHAVE", "WA_DADOS_DIR", "WA_LOGS_DIR", "WA_TESTE_SOCKET", "WA_TOKEN_DO_TURNO", "WA_SO_LEITOR", "WA_LEITURA_LOCAL"]) {
      assert.ok(!(fora in servidor.env), `${fora} no env do plugin`);
    }
  });

  it("o servidor pronto do plugin fica fora do git do projeto de trabalho (o build gera, a publicação versiona)", () => {
    const ignorados = readFileSync(join(REPO, ".gitignore"), "utf8").split("\n").map((l) => l.trim());
    // 0.32.0, ticket 04: na cópia publicada (sem o liberar.json, que nunca vai para lá), a troca da publicação tirou a linha, e o
    // servidor pronto vai versionado (test/v0320-publicacao.test.ts confere a troca de verdade, com o git).
    if (existsSync(join(REPO, "liberar.json"))) assert.ok(ignorados.includes("plugin/server/"), "plugin/server/ no .gitignore");
    else assert.ok(!ignorados.includes("plugin/server/"), "na cópia publicada, plugin/server/ vai versionado");
    const pacote = lerJson(join(RAIZ, "package.json"));
    // 0.32.0, ticket 02: e gera a lista do gancho das leituras (test/v0320-gancho.test.ts); ticket 03: e copia as skills para o
    // plugin (test/v0320-skills.test.ts).
    assert.equal(
      pacote.scripts.postbuild,
      "node scripts/copiar-plugin.mjs && node scripts/copiar-skills-do-plugin.mjs && node scripts/gerar-gancho.ts",
      "o build copia o servidor para o plugin",
    );
  });
});

describe("0.32.0: a cópia do servidor para o plugin (scripts/copiar-plugin.mjs)", () => {
  const pastas: string[] = [];
  afterEach(() => {
    for (const p of pastas.splice(0)) rmSync(p, { recursive: true, force: true });
  });
  const pasta = () => {
    const p = mkdtempSync(join(tmpdir(), "wa-plugin-"));
    pastas.push(p);
    return p;
  };

  it("copia a pasta inteira, apaga o que sobrou da cópia anterior, e a conferência diz o que difere", () => {
    const base = pasta();
    const origem = join(base, "server");
    const destino = join(base, "plugin", "server");
    mkdirSync(join(origem, "nativo", "darwin-arm64"), { recursive: true });
    writeFileSync(join(origem, "index.mjs"), "console.log(1)");
    writeFileSync(join(origem, "nativo", "darwin-arm64", "index.node"), Buffer.from([1, 2, 3]));
    mkdirSync(destino, { recursive: true });
    writeFileSync(join(destino, "velho.mjs"), "sobrou");
    assert.deepEqual(diferencas(origem, destino).sort(), ["falta: index.mjs", "falta: nativo/darwin-arm64/index.node", "sobra: velho.mjs"]);
    copiarServidor(origem, destino);
    assert.deepEqual(diferencas(origem, destino), []);
    assert.ok(!existsSync(join(destino, "velho.mjs")));
    writeFileSync(join(destino, "index.mjs"), "console.log(2)");
    assert.deepEqual(diferencas(origem, destino), ["difere: index.mjs"]);
  });

  it("sem o build (mcpb/server sem index.mjs), a cópia para e diz por quê", () => {
    const base = pasta();
    assert.throws(() => copiarServidor(join(base, "nada"), join(base, "plugin", "server")), /sem o servidor pronto/);
  });
});

describe("0.32.0: o nome novo das ferramentas e os turnos do robô", () => {
  it("o nome do servidor do plugin sai do marketplace e do plugin.json", () => {
    assert.equal(NOME_DO_SERVIDOR_DO_PLUGIN, nomeNoClaudeCode(plugin.name, Object.keys(plugin.mcpServers)[0]!));
    assert.equal(NOME_DO_SERVIDOR_DO_PLUGIN, "plugin_whatsapp-pessoal_whatsapp");
  });

  const lista = (args: string[], flag: string) => {
    const i = args.indexOf(flag);
    const fim = args.findIndex((a, j) => j > i && a.startsWith("--"));
    return args.slice(i + 1, fim === -1 ? undefined : fim);
  };

  for (const tipo of ["conversa", "agenda"] as const) {
    it(`${tipo} (principal, carrega as configurações do dono e os plugins dele): o servidor do plugin vai negado inteiro, junto com a cópia \`whatsapp\``, () => {
      const args = argumentosDoTurno({ configMcp: "{}", registradas: ["wa_estado", "wa_responder"], tipo });
      assert.equal(args[args.indexOf("--setting-sources") + 1], "user,project,local");
      const negadas = lista(args, "--disallowedTools");
      assert.ok(negadas.includes(`mcp__${NOME_DO_SERVIDOR_DO_PLUGIN}`), "o servidor do plugin, inteiro");
      assert.ok(negadas.includes(`mcp__${NOME_NA_CONFIGURACAO_GERAL}`), "a cópia da configuração geral continua");
      assert.equal(negadas.filter((n) => n === `mcp__${NOME_DO_SERVIDOR_DO_PLUGIN}`).length, 1, "sem repetir");
      const comAchadas = argumentosDoTurno({ configMcp: "{}", registradas: [], tipo, desligar: [NOME_DO_SERVIDOR_DO_PLUGIN, "wa-velho"] });
      assert.equal(lista(comAchadas, "--disallowedTools").filter((n) => n === `mcp__${NOME_DO_SERVIDOR_DO_PLUGIN}`).length, 1);
      assert.ok(lista(comAchadas, "--disallowedTools").includes("mcp__wa-velho"));
    });
  }

  for (const tipo of ["aviso", "atendente", "sala", "leitor", "leitor_do_dono", "ficha"] as const) {
    it(`${tipo} (fechado): sem as configurações do dono e só o --mcp-config do turno, então nenhum plugin entra`, () => {
      const args = argumentosDoTurno({ configMcp: "{}", registradas: ["wa_estado"], tipo });
      assert.equal(args[args.indexOf("--setting-sources") + 1], "");
      assert.ok(args.includes("--strict-mcp-config"));
      assert.equal(args[args.indexOf("--tools") + 1], "");
      for (const a of lista(args, "--allowedTools")) assert.match(a, /^mcp__wa__wa_/);
    });
  }
});

describe("0.32.0: coexistência (a extensão, a cópia `whatsapp` e o plugin na mesma pasta de dados)", () => {
  const limpar: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const f of limpar.splice(0).reverse()) await f();
  });

  /** Os três jeitos de subir o servidor, com o env que cada um passa (os campos em branco chegam como no Claude Code). */
  const padroes = (cfg: Record<string, { default?: unknown }>) => Object.fromEntries(Object.entries(cfg).map(([k, c]) => [k, String(c.default ?? "")]));
  const trocar = (env: Record<string, string>, valores: Record<string, string>) =>
    Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v.replace(/\$\{user_config\.([A-Z_]+)\}/g, (_, c: string) => valores[c] ?? "")]));
  const JEITOS: Array<[string, Record<string, string>]> = [
    ["extensão .mcpb", trocar(manifesto.server.mcp_config.env, padroes(manifesto.user_config))],
    ["cópia `whatsapp` (README 0.28.1)", { WA_INSTALACAO: "extensao", WA_PASTA_DO_ROBO: "" }],
    ["plugin", trocar(plugin.mcpServers.whatsapp.env, padroes(plugin.userConfig))],
  ];

  async function subir(base: string, chave: string, env: Record<string, string>): Promise<Client> {
    const completo: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("WA_")) completo[k] = v;
    Object.assign(completo, env, { HOME: base, WA_TESTE_CHAVE: chave, WA_DADOS_DIR: join(base, "dados"), WA_LOGS_DIR: join(base, "logs"), WA_TESTE_SOCKET: "falso" });
    const transporte = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", pathToFileURL(join(RAIZ, "test", "setup.ts")).href, join(RAIZ, "src", "stdio.ts")],
      env: completo,
      stderr: "ignore",
    });
    const cliente = new Client({ name: "teste-coexistencia", version: "0.0.0" }, { capabilities: { elicitation: { form: {} } } });
    limpar.push(() => cliente.close().catch(() => undefined));
    limpar.push(() => transporte.close().catch(() => undefined));
    await cliente.connect(transporte, { timeout: 20_000 });
    return cliente;
  }

  const estado = async (c: Client) => (await c.callTool({ name: "wa_estado", arguments: {} })).structuredContent as Record<string, unknown>;
  const lock = (base: string) => JSON.parse(readFileSync(join(base, "dados", "conexao.lock"), "utf8")) as { pid: number };
  const papeis = (base: string) =>
    readFileSync(join(base, "logs", "caixa-preta.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.evento === "papel_definido" || l.evento === "papel_mudou");

  for (const primeiro of [0, 2]) {
    it(`${JEITOS[primeiro]![0]} sobe primeiro: as outras duas viram leitoras e respondem pela dona; o trinco é dela, e a conexão é uma só`, async () => {
      const base = mkdtempSync(join(tmpdir(), "wa-coexistencia-"));
      limpar.push(() => rmSync(base, { recursive: true, force: true }));
      const chave = randomBytes(32).toString("hex");
      const ordem = [primeiro, ...[0, 1, 2].filter((i) => i !== primeiro)];
      const clientes: Client[] = [];
      for (const i of ordem) {
        clientes.push(await subir(base, chave, JEITOS[i]![1]));
        await estado(clientes.at(-1)!);
      }
      const [dona, ...leitoras] = clientes;
      const daDona = await estado(dona!);
      assert.equal(daDona.papel, "dono_da_conexao");
      assert.equal(daDona.por_outra_sessao_do_claude, undefined, "a dona responde ela mesma");
      for (const l of leitoras) assert.equal((await estado(l)).por_outra_sessao_do_claude, true, "a leitora responde pelo canal, com o estado da dona");
      const definidos = papeis(base).filter((l) => l.evento === "papel_definido");
      assert.equal(definidos.length, 3, JSON.stringify(definidos));
      assert.deepEqual(definidos.map((l) => l.papel).sort(), ["dono", "leitor", "leitor"], JSON.stringify(definidos));
      assert.equal(papeis(base).filter((l) => l.evento === "papel_mudou").length, 0);
      assert.equal(lock(base).pid, definidos.find((l) => l.papel === "dono")!.pid, "o trinco é da primeira");
      // (Quando a dona sai, uma leitora assume: test/lock.test.ts, com outro processo de verdade.)
    });
  }
});
