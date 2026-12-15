// 0.28.1, ticket 04: as 18 ações que precisam do formulário somem da lista de ferramentas num app que não oferece formulário
// (nas duas eras do protocolo), e os turnos do robô ficam protegidos da cópia da extensão ligada na configuração geral do
// Claude Code. Cliente falso (o app) e socket falso; o Claude Code dos turnos é simulado.
// 0.31.0, ticket 01: o pareamento entrou na lista do formulário (19 ações) e some com as outras; o cartão saiu.
// Seams: `tools/list` e `tools/call` pelo cliente MCP (era de 2026, de 2025 e só 2025; cliente cru de 2026 com as capacidades
// em cada pedido; a cópia leitora), `argumentosDoTurno`, `servidoresDoWhatsAppDoDono`, o motor (`ctx.robo`, com o Claude Code
// falso), o registro de ferramentas do processo (`ctx.ferramentas`, pelo canal com o token), `wa_estado`, README e instruções.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { FERRAMENTAS_COM_FORMULARIO, MENSAGEM_BLOQUEADO } from "../src/escrita.ts";
import { servidoresDoWhatsAppDoDono } from "../src/pasta-do-robo.ts";
import { INSTRUCOES } from "../src/servidor.ts";
import { argumentosDoTurno, FERRAMENTAS_DO_TURNO, NOME_NA_CONFIGURACAO_GERAL, type PedidoDeTurno } from "../src/robo.ts";
import { ANA, assentar, CAPACIDADE_DE_TELA, chamarCru, conectar, conectarCliente, conectarClienteCru, montar, pn, textoDe, type Montagem, type OpcoesCliente } from "./ajuda.ts";
import { msg } from "./socket-falso.ts";

const montagens: Montagem[] = [];
const fechamentos: Array<() => Promise<void>> = [];
const pastas: string[] = [];
const TOKEN_ANTES = process.env.WA_TOKEN_DO_TURNO;
afterEach(async () => {
  if (TOKEN_ANTES === undefined) delete process.env.WA_TOKEN_DO_TURNO;
  else process.env.WA_TOKEN_DO_TURNO = TOKEN_ANTES;
  for (const p of pastas) if (existsSync(join(p, "libera")) === false) writeFileSync(join(p, "libera"), "x");
  for (const f of fechamentos.splice(0).reverse()) await f();
  for (const mm of montagens.splice(0).reverse()) await mm.fechar();
  for (const p of pastas.splice(0)) rmSync(p, { recursive: true, force: true });
});

async function dono(): Promise<Montagem> {
  const m = await montar();
  montagens.push(m);
  const s = await conectar(m);
  s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "MENSAGEM SECRETA DA ANA", nome: "Ana" })]);
  await assentar(m);
  return m;
}

async function nomesListados(m: Montagem, opcoes: OpcoesCliente): Promise<string[]> {
  const c = await conectarCliente(m.ctx, opcoes);
  fechamentos.push(c.fechar);
  return (await c.cliente.listTools()).tools.map((t) => t.name);
}

/** As ações do formulário: as 18 da spec 0.27.0 e, desde a 0.31.0, o pareamento. */
const DEZOITO = [...FERRAMENTAS_COM_FORMULARIO];

describe("lista de ferramentas por cliente", () => {
  it("são 19 ações na lista do formulário (as 18 da spec 0.27.0 e o pareamento, 0.31.0)", () => {
    assert.equal(DEZOITO.length, 19);
    assert.ok(DEZOITO.includes("wa_parear"));
  });

  for (const [era, opcoes] of [
    ["2026", { moderno: true }],
    ["2025 (servidor das duas eras)", { moderno: false }],
    ["2025 (servidor só de 2025)", { so2025: true }],
  ] as const) {
    it(`era ${era}: sem formulário, as 19 somem (o pareamento também, desde a 0.31.0); a leitura fica`, async () => {
      const m = await dono();
      const nomes = await nomesListados(m, { ...opcoes, comFormulario: false });
      for (const n of DEZOITO) assert.ok(!nomes.includes(n), `${n} não aparece num app sem formulário`);
      assert.ok(!nomes.includes("wa_parear"), "o pareamento some (pede o formulário)");
      for (const n of ["wa_estado", "wa_ler_conversa", "wa_buscar", "wa_reagir"]) assert.ok(nomes.includes(n), `${n} aparece`);
    });

    it(`era ${era}: com formulário, as 19 aparecem`, async () => {
      const m = await dono();
      const nomes = await nomesListados(m, { ...opcoes, comFormulario: true });
      for (const n of DEZOITO) assert.ok(nomes.includes(n), `${n} aparece num app com formulário`);
      assert.ok(nomes.includes("wa_parear"));
    });
  }
});

describe("o que não muda com a lista escondida", () => {
  for (const [era, opcoes] of [
    ["2026", { moderno: true }],
    ["2025", { moderno: false }],
  ] as const) {
    it(`era ${era}: chamar direto uma ação escondida continua respondendo "Bloqueado", e nada acontece`, async () => {
      const m = await dono();
      const c = await conectarCliente(m.ctx, { ...opcoes, comFormulario: false });
      fechamentos.push(c.fechar);
      assert.ok(!(await c.cliente.listTools()).tools.some((t) => t.name === "wa_envio"), "escondida");
      const r = await chamarCru(c.cliente, "wa_envio", { ligar: true });
      assert.equal(r.isError, true);
      assert.equal(textoDe(r), MENSAGEM_BLOQUEADO);
      assert.equal(c.formularios.length, 0, "nenhum formulário pedido");
      assert.equal((await m.ctx.nucleo()).banco.envioLigado(), false, "nada aconteceu");
    });
  }

  it("era 2026, cliente cru: a lista segue as capacidades de CADA pedido, na mesma conexão, e o servidor não avisa que a lista mudou", async () => {
    const m = await dono();
    const c = await conectarClienteCru(m.ctx, { comFormulario: true });
    fechamentos.push(c.fechar);
    const nomes = async (meta?: Record<string, unknown>) =>
      ((await c.pedir("tools/list", meta ? { _meta: meta } : {})).tools as Array<{ name: string }>).map((t) => t.name);
    const com = await nomes();
    for (const n of DEZOITO) assert.ok(com.includes(n), `${n} com formulário no pedido`);
    const sem = await nomes({ "io.modelcontextprotocol/clientCapabilities": CAPACIDADE_DE_TELA });
    for (const n of DEZOITO) assert.ok(!sem.includes(n), `${n} sem formulário no pedido`);
    assert.ok(!sem.includes("wa_parear") && sem.includes("wa_estado"));
    assert.ok((await nomes()).includes("wa_responder"), "o pedido seguinte com formulário volta a ver");
    assert.ok(!c.recebidas.some((x) => x.method === "notifications/tools/list_changed"), "nenhum aviso de lista mudada");
  });

  it("cópia leitora: vale a capacidade do cliente DELA (dono sem cliente nenhum; a leitora com e sem formulário)", async () => {
    const m = await dono();
    const leitor = await montar({ dir: m.dir, pareada: false });
    montagens.push(leitor);
    await leitor.ctx.partida();
    assert.equal(leitor.ctx.papel, "leitor");
    const com = await nomesListados(leitor, { comFormulario: true });
    const sem = await nomesListados(leitor, { comFormulario: false });
    for (const n of DEZOITO) {
      assert.ok(com.includes(n), `${n} na leitora com formulário`);
      assert.ok(!sem.includes(n), `${n} escondida na leitora sem formulário`);
    }
    assert.ok(!sem.includes("wa_parear") && sem.includes("wa_estado"));
  });
});

// ---------- turnos do robô ----------

/** O Claude Code falso: anota os argumentos, o mcp.json e o que herdou do ambiente (o token e o WA_SO_LEITOR); MODO:espera para. */
const FALSO = `#!/usr/bin/env node
const fs = require("fs");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const i = args.indexOf("--mcp-config");
  let config = null;
  try { config = fs.readFileSync(args[i + 1], "utf8"); } catch {}
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, config, token: process.env.WA_TOKEN_DO_TURNO ?? null, soLeitor: process.env.WA_SO_LEITOR ?? null }) + "\\n");
  const fim = () => { process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: "ok" }) + "\\n"); process.exit(0); };
  if (/MODO:espera/.test(entrada)) { const t = setInterval(() => { if (fs.existsSync(process.env.WA_FALSO_LIBERA)) { clearInterval(t); fim(); } }, 20); return; }
  fim();
});
`;

interface Visto {
  args: string[];
  config: string;
  token: string | null;
  soLeitor: string | null;
}

const ENTRADA = "/Aplicativos/Extensao/server/index.mjs";

/** Dono conectado, robô ligado, Claude Code falso; `claudeJson` vira o ~/.claude.json da casa (a pasta do teste). */
async function comRobo(claudeJson?: unknown) {
  const pasta = mkdtempSync(join(tmpdir(), "wa-0281-"));
  pastas.push(pasta);
  const falso = join(pasta, "claude-falso");
  writeFileSync(falso, FALSO);
  chmodSync(falso, 0o755);
  const log = join(pasta, "log.jsonl");
  const libera = join(pasta, "libera");
  process.env.WA_FALSO_LOG = log;
  process.env.WA_FALSO_LIBERA = libera;
  const m = await montar({ caminhoDoClaude: falso, robo: { prazoMs: 5_000, servidorMcp: { command: "node", args: [ENTRADA] } } });
  montagens.push(m);
  const s = await conectar(m);
  s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "MENSAGEM SECRETA DA ANA", nome: "Ana" })]);
  await assentar(m);
  (await m.ctx.nucleo()).banco.definirRobo(true, Date.now() - 60_000);
  if (claudeJson !== undefined) writeFileSync(join(m.dir, ".claude.json"), JSON.stringify(claudeJson));
  const vistos = (): Visto[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Visto) : []);
  const tokenDe = (v: Visto): string => (JSON.parse(v.config) as { mcpServers: { wa: { env: Record<string, string> } } }).mcpServers.wa.env.WA_TOKEN_DO_TURNO!;
  /** Roda um turno parado e entrega o token dele a `fn`; depois libera e espera acabar. */
  const comTurno = async <T>(tipo: PedidoDeTurno["tipo"], fn: (token: string, visto: Visto) => Promise<T>): Promise<T> => {
    const n = vistos().length;
    const turno = m.ctx.robo.rodar({ tipo, instrucao: "MODO:espera x" });
    const fimDaEspera = Date.now() + 4_000;
    while (vistos().length < n + 1) {
      if (Date.now() > fimDaEspera) throw new Error("o turno não começou");
      await new Promise((r) => setTimeout(r, 15));
    }
    try {
      const v = vistos()[n]!;
      return await fn(tokenDe(v), v);
    } finally {
      writeFileSync(libera, "x");
      await turno;
      rmSync(libera, { force: true });
    }
  };
  return { m, vistos, tokenDe, comTurno };
}

const listaDe = (args: string[], flag: string): string[] => {
  const ini = args.indexOf(flag) + 1;
  const fim = args.findIndex((a, i) => i >= ini && a.startsWith("--"));
  return args.slice(ini, fim === -1 ? undefined : fim);
};

/** A configuração que o README manda ligar (`claude mcp add-json --scope user whatsapp ...`). */
const DO_README = (entrada: string) => ({ type: "stdio", command: "node", args: [entrada], env: { WA_INSTALACAO: "extensao", WA_PASTA_DO_ROBO: "/Users/dono/brain" } });

describe("turnos do robô: a cópia da extensão ligada na configuração geral do Claude Code", () => {
  it("acha a cópia pelo nome, pelo que ela é ou por apontar para o MESMO arquivo de entrada do servidor do turno, com qualquer nome", () => {
    const arquivos: Record<string, unknown> = {
      "/casa/.claude.json": {
        mcpServers: {
          whatsapp: DO_README("/Users/dono/Library/Application Support/Claude/Claude Extensions/local.mcpb.x.whatsapp-pessoal/server/index.mjs"),
          pessoal: { command: "node", args: [ENTRADA] },
          zap: { command: "node", args: ["/outro/lugar/index.mjs"], env: { WA_PASTA_DO_ROBO: "/x" } },
          github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] },
          outro: { command: "node", args: ["/Aplicativos/Outra/server/index.mjs"] },
        },
      },
    };
    const achados = servidoresDoWhatsAppDoDono({ casa: "/casa", pasta: "/casa", nomeDoNosso: "wa", ler: (c) => arquivos[c], entrada: ENTRADA });
    assert.deepEqual(achados, ["pessoal", "whatsapp", "zap"], "o do README, o de nome qualquer que aponta para a mesma entrada, o de campo da extensão; nada de outros conectores");
  });

  it("o turno principal sempre bloqueia o nome que o README ensina, mesmo sem achar a configuração; os fechados usam só o servidor do turno", () => {
    const registradas = ["wa_estado", "wa_responder_ao_dono", "wa_propor_mensagem", "wa_perguntar_ao_leitor"];
    assert.equal(NOME_NA_CONFIGURACAO_GERAL, "whatsapp");
    for (const tipo of ["conversa", "agenda"] as const) {
      const args = argumentosDoTurno({ configMcp: "/x/mcp.json", registradas, tipo });
      assert.ok(!args.includes("--strict-mcp-config"), `${tipo}: acesso total, com os conectores do dono`);
      assert.ok(listaDe(args, "--disallowedTools").includes("mcp__whatsapp"), `${tipo}: a cópia da configuração geral fica bloqueada inteira`);
      const comAchados = argumentosDoTurno({ configMcp: "/x/mcp.json", registradas, tipo, desligar: ["pessoal", "whatsapp"] });
      const negadas = listaDe(comAchados, "--disallowedTools");
      assert.ok(negadas.includes("mcp__pessoal"));
      assert.equal(negadas.filter((n) => n === "mcp__whatsapp").length, 1, "sem repetir");
    }
    for (const tipo of ["aviso", "atendente", "sala", "leitor", "leitor_do_dono", "ficha"] as const) {
      const args = argumentosDoTurno({ configMcp: "/x/mcp.json", registradas, tipo });
      assert.ok(args.includes("--strict-mcp-config"), `${tipo}: só o servidor do turno, nenhuma configuração do dono`);
      assert.equal(args[args.indexOf("--setting-sources") + 1], "", `${tipo}: sem as configurações do usuário`);
    }
  });

  it("o motor: o principal bloqueia a cópia de nome qualquer que aponta para a mesma entrada, e o Claude Code do turno leva o token no ambiente (a cópia da configuração geral herda)", async () => {
    const { m, vistos, tokenDe } = await comRobo({ mcpServers: { pessoal: { command: "node", args: [ENTRADA] }, github: { command: "npx" } } });
    await m.ctx.robo.rodar({ tipo: "conversa", instrucao: "oi" });
    const v = vistos()[0]!;
    const negadas = listaDe(v.args, "--disallowedTools");
    assert.ok(negadas.includes("mcp__pessoal"), "achada pelo arquivo de entrada");
    assert.ok(negadas.includes("mcp__whatsapp"), "o nome do README, sempre");
    assert.ok(!negadas.includes("mcp__github"));
    assert.equal(v.token, tokenDe(v), "o token do turno vai no ambiente do Claude Code, não só no mcp.json do servidor do turno");
    assert.equal(v.soLeitor, "1", "e a marca de cópia que nunca vira dona");
  });

  it("o servidor: com o token do turno principal, tudo fora do conjunto do turno é recusado (todas as ferramentas do registro)", async () => {
    const { m, comTurno } = await comRobo();
    await comTurno("conversa", async (token) => {
      const fora = [...m.ctx.ferramentas.keys()].filter((n) => !FERRAMENTAS_DO_TURNO.includes(n));
      assert.ok(fora.length > 40 && fora.includes("wa_envio") && fora.includes("wa_ler_conversa"));
      for (const nome of fora) {
        const r = await m.ctx.ferramentas.get(nome)!.executar({}, { viaCanal: true, temFormulario: true, tokenDoTurno: token });
        assert.equal(r.isError, true, `${nome} recusada`);
        assert.match(textoDe(r as never), /não existe neste turno/, nome);
        assert.ok(!JSON.stringify(r).includes("MENSAGEM SECRETA"));
      }
    });
    assert.equal((await m.ctx.nucleo()).banco.envioLigado(), false);
  });

  it("o servidor: uma cópia com o token do turno no ambiente não executa nada sozinha (sem passar pela cópia dona), nem abre formulário", async () => {
    const m = await dono();
    const c = await conectarCliente(m.ctx, { comFormulario: true });
    fechamentos.push(c.fechar);
    process.env.WA_TOKEN_DO_TURNO = "0123456789abcdef0123456789abcdef";
    for (const [nome, args] of [["wa_listar_conversas", {}], ["wa_ler_conversa", { conversa: pn(ANA) }], ["wa_estado", {}], ["wa_envio", { ligar: true }]] as const) {
      const r = await chamarCru(c.cliente, nome, args);
      assert.equal(r.isError, true, `${nome} recusada`);
      assert.ok(!JSON.stringify(r).includes("SECRETA"), `${nome}: nada de conteúdo`);
    }
    assert.equal(c.formularios.length, 0, "nenhum formulário");
    assert.equal((await m.ctx.nucleo()).banco.envioLigado(), false);
    delete process.env.WA_TOKEN_DO_TURNO;
    const semToken = await chamarCru(c.cliente, "wa_listar_conversas");
    assert.equal(semToken.isError, undefined, "sem token, como sempre");
    assert.match(JSON.stringify(semToken), /SECRETA/, "a mesma leitura, sem token, traz a conversa (o teste enxergaria um vazamento)");
  });

  it("o servidor: a cópia leitora com o token no ambiente e cliente com formulário recebe Bloqueado (o M1 da 0.27), sem formulário", async () => {
    const m = await dono();
    const leitor = await montar({ dir: m.dir, pareada: false });
    montagens.push(leitor);
    await leitor.ctx.partida();
    const c = await conectarCliente(leitor.ctx, { comFormulario: true });
    fechamentos.push(c.fechar);
    process.env.WA_TOKEN_DO_TURNO = "0123456789abcdef0123456789abcdef";
    const r = await chamarCru(c.cliente, "wa_envio", { ligar: true });
    assert.equal(r.isError, true);
    assert.equal(textoDe(r), MENSAGEM_BLOQUEADO);
    assert.equal(c.formularios.length, 0);
    assert.equal((await m.ctx.nucleo()).banco.envioLigado(), false);
  });
});

// ---------- estado ----------

describe("wa_estado diz o que o app desta sessão oferece", () => {
  it("aba Code aberta pelo Claude Code (cliente cru de 2026 com formulário, tarefas e tela): tudo true, sem o aviso (0.31.0: sem `cartao`)", async () => {
    const m = await dono();
    const c = await conectarClienteCru(m.ctx, { comFormulario: true, tarefas: true, comTela: true });
    fechamentos.push(c.fechar);
    const e = (await c.pedir("tools/call", { name: "wa_estado", arguments: {} })).structuredContent as Record<string, unknown>;
    assert.deepEqual(e.este_app, { formulario: true, tarefas: true });
    assert.doesNotMatch(String(e.para_o_claude), /configuração geral/);
  });

  for (const [era, opcoes] of [
    ["2026", { moderno: true }],
    ["2025", { moderno: false }],
  ] as const) {
    it(`era ${era}, app sem formulário (a cópia do Claude Desktop): formulário false e o para_o_claude manda confirmar pela cópia do Claude Code`, async () => {
      const m = await dono();
      const c = await conectarCliente(m.ctx, { ...opcoes, comFormulario: false, comTela: true });
      fechamentos.push(c.fechar);
      const r = await chamarCru(c.cliente, "wa_estado");
      const e = r.structuredContent as Record<string, unknown>;
      assert.deepEqual(e.este_app, { formulario: false, tarefas: false });
      assert.match(String(e.para_o_claude), /formulário/);
      assert.match(String(e.para_o_claude), /aberta pelo Claude Code/);
      assert.match(String(e.para_o_claude), /configuração geral/);
    });
  }

  it("pela cópia leitora: vale o app DELA (com formulário na leitora, mesmo com o dono sem cliente)", async () => {
    const m = await dono();
    const leitor = await montar({ dir: m.dir, pareada: false });
    montagens.push(leitor);
    await leitor.ctx.partida();
    const com = await conectarCliente(leitor.ctx, { comFormulario: true, comTela: false });
    fechamentos.push(com.fechar);
    const e = (await chamarCru(com.cliente, "wa_estado")).structuredContent as Record<string, unknown>;
    assert.equal(e.por_outra_sessao_do_claude, true, "veio do dono");
    assert.deepEqual(e.este_app, { formulario: true, tarefas: false });
  });
});

// ---------- textos e versão ----------

const raiz = join(import.meta.dirname, "..", "..");
const COMANDO_DO_README =
  `claude mcp add-json --scope user whatsapp '{"type":"stdio","command":"node","args":["<pasta da extensão>/server/index.mjs"],"env":{"WA_INSTALACAO":"extensao","WA_PASTA_DO_ROBO":"<pasta do robô>"}}'`;

describe("textos da 0.28.1", () => {
  // 0.32.0, ticket 04: o plugin do Claude Code substitui a cópia ligada à mão. O README não ensina mais o comando: a seção antiga
  // ("Confirmar pela aba Code") virou a migração, e quem usava o comando tem a cópia antiga tirada pela skill Primeiros passos.
  it("README (0.32.0): o comando antigo não é mais ensinado; a migração diz que a skill Primeiros passos tira a cópia antiga", () => {
    const readme = readFileSync(join(raiz, "README.md"), "utf8");
    assert.ok(!readme.includes(COMANDO_DO_README), "o comando exato não é mais ensinado");
    assert.ok(!readme.includes("### Confirmar pela aba Code"), "a seção antiga virou a migração");
    const inicio = readme.indexOf("### Se você usava o comando antigo (migração)");
    assert.ok(inicio > 0, "sem a seção da migração");
    const migracao = readme.slice(inicio, readme.indexOf("\n### ", inicio + 10));
    assert.match(migracao, /claude mcp add-json --scope user whatsapp/, "diz qual era o comando antigo");
    assert.match(migracao, /se você usava o comando antigo, a skill Primeiros passos tira a cópia antiga/);
    assert.match(migracao, /claude mcp remove whatsapp -s user/);
    assert.match(migracao, /login continuam valendo/);
    assert.match(readme, /não aparecem/);
  });

  it("instruções do servidor: sem formulário as ações não aparecem; confirmar pela cópia aberta pelo Claude Code; o estado diz o que o app oferece", () => {
    assert.match(INSTRUCOES, /não aparecem/);
    assert.match(INSTRUCOES, /aberta pelo Claude Code/);
    assert.match(INSTRUCOES, /este_app/);
  });

  it("FICHA: seção 0.28.1 com o que não foi provado e o que foi testado; manifest com o título do robô na versão nova", () => {
    const ficha = readFileSync(join(raiz, "FICHA.md"), "utf8");
    const secao = ficha.slice(ficha.indexOf("## 0.28.1"));
    assert.ok(ficha.includes("## 0.28.1"));
    assert.match(secao, /\*\*Não provado:\*\*/);
    assert.match(secao, /\*\*Testado:\*\*/);
    const manifesto = JSON.parse(readFileSync(join(raiz, "mcp", "mcpb", "manifest.json"), "utf8")) as { version: string; long_description: string };
    // 0.29.0: a versão segue em frente (0.28.1 ou mais nova); o título do robô fica na 0.28.1 enquanto o robô não mudar.
    // 0.30.0: o robô mudou (papel no grupo): o título acompanha a versão ("O robô (0.30.0)", conferido em v0300-revisao.test.ts).
    const [maior, menor, ajuste] = manifesto.version.split(".").map(Number) as [number, number, number];
    assert.ok(maior > 0 || menor > 28 || (menor === 28 && ajuste >= 1), manifesto.version);
    assert.match(manifesto.long_description, /\*\*O robô \(0\.(?:28\.1|29\.\d+|[3-9]\d\.\d+)\)\*\*/);
  });
});
