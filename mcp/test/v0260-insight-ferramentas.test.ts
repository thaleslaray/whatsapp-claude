// 0.26.0, ticket 04: o dono troca o modo de um grupo (insight × trabalho) com wa_modo_do_grupo.
// - No Claude Desktop (sem token de turno): passar para "insight" (o robô faz menos) vale na hora, sem cartão; passar para "trabalho"
//   (o robô passa a tirar tarefas e rascunhar no grupo) mostra o cartão e só vale com o clique.
// - Na conversa do dono com ele mesmo (turno principal): é pedido do próprio dono, vale direto; mas com o porteiro aceso (o turno leu
//   conteúdo de fora), passar para "trabalho" é barrado e pede o "1" (como as outras ações sem volta). "insight" vale sempre.
// - A troca fica com origem "dono": o admin não a sobrescreve depois.
// O Claude Code é SIMULADO (roda o gancho do porteiro como o de verdade) e o socket é o falso: nada toca a rede.
// Seams: as ferramentas MCP (cliente do Desktop; registro do processo com o token do turno), o motor (turno parado com MODO:espera),
// o gancho do porteiro, o socket falso (metadados dos grupos) e o registro de ações.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { definirGruposDeInsightConhecidos, gravarFonteDeInsights, modoDoGrupo } from "../src/grupos-de-insight.ts";
import { argumentosDoTurno, INSTRUCOES_DO_LEITOR_DO_DONO, INSTRUCOES_DO_PRINCIPAL, type PedidoDeTurno } from "../src/robo.ts";
import { ANA, chamar, chamarCru, clicar, conectar, conectarCliente, DONO, ehFormularioDoApp, GRUPO, montar, OUTRO_GRUPO, pn, textoDe, type Montagem } from "./ajuda.ts";
import type { SocketFalso } from "./socket-falso.ts";

// Os grupos de insight conhecidos vêm vazios na versão pública: o teste injeta nomes fictícios.
definirGruposDeInsightConhecidos(["Grupo de Ofertas", "Comunidade Ágora", "Clube dos Agentes", "TurmaMonster"]);

const GANCHO = { command: process.execPath, args: [join(import.meta.dirname, "..", "src", "gancho-do-porteiro.ts")] };

const FALSO = `#!/usr/bin/env node
const fs = require("fs");
const { spawnSync } = require("child_process");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const ic = args.indexOf("--mcp-config");
  let config = null;
  try { config = fs.readFileSync(args[ic + 1], "utf8"); } catch {}
  const m = entrada.match(/GANCHOS:(\\[.*\\])/);
  const chamadas = m ? JSON.parse(m[1]) : null;
  const ganchos = [];
  const is = args.indexOf("--settings");
  if (chamadas && is >= 0) {
    const ajustes = JSON.parse(fs.readFileSync(args[is + 1], "utf8"));
    const comando = ajustes.hooks.PreToolUse[0].hooks[0].command;
    for (const c of chamadas) {
      const r = spawnSync("sh", ["-c", comando], { input: JSON.stringify({ session_id: "s", cwd: process.cwd(), permission_mode: "bypassPermissions", hook_event_name: "PreToolUse", tool_name: c[0], tool_input: c[1] || {} }), encoding: "utf8" });
      ganchos.push({ ferramenta: c[0], codigo: r.status });
    }
  }
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada, config, ganchos }) + "\\n");
  const fim = (texto) => { process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: texto }) + "\\n"); process.exit(0); };
  if (/MODO:espera/.test(entrada)) { const t = setInterval(() => { if (fs.existsSync(process.env.WA_FALSO_LIBERA)) { clearInterval(t); fim(""); } }, 20); return; }
  return fim("");
});
`;

let pasta: string;
let brain: string;
let logFalso: string;
let libera: string;
let m: Montagem | undefined;
let s: SocketFalso;
const antes: Record<string, string | undefined> = {};

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-modo-"));
  brain = join(pasta, "brain");
  mkdirSync(join(brain, "_memoria"), { recursive: true });
  logFalso = join(pasta, "log.jsonl");
  libera = join(pasta, "libera");
  writeFileSync(join(pasta, "claude-falso"), FALSO);
  chmodSync(join(pasta, "claude-falso"), 0o755);
  for (const k of ["WA_FALSO_LOG", "WA_FALSO_LIBERA"]) antes[k] = process.env[k];
  process.env.WA_FALSO_LOG = logFalso;
  process.env.WA_FALSO_LIBERA = libera;
});
afterEach(async () => {
  writeFileSync(libera, "x");
  await m?.fechar();
  m = undefined;
  for (const [k, v] of Object.entries(antes)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(pasta, { recursive: true, force: true });
});

interface Visto {
  args: string[];
  entrada: string;
  config: string;
  ganchos: Array<{ ferramenta: string; codigo: number }>;
}
const vistos = (): Visto[] => (existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Visto) : []);
const tokenDe = (v: Visto): string => (JSON.parse(v.config) as { mcpServers: { wa: { env: Record<string, string> } } }).mcpServers.wa.env.WA_TOKEN_DO_TURNO!;
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function esperar(cond: () => boolean, ms = 6_000): Promise<void> {
  const fim = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fim) throw new Error("tempo esgotado esperando a condição");
    await pausa(15);
  }
}
const registro = (): Array<Record<string, unknown>> => (existsSync(m!.caminhoRegistro) ? readFileSync(m!.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : []);
const chamarFerramenta = (nome: string, args: Record<string, unknown>, token?: string) => m!.ctx.ferramentas.get(nome)!.executar(args, { temTela: false, viaCanal: true, ...(token ? { tokenDoTurno: token } : {}) });
const ganchos = (...chamadas: Array<[string, Record<string, unknown>?]>) => `GANCHOS:${JSON.stringify(chamadas)}`;
const banco = async () => (await m!.ctx.nucleo()).banco;
const modo = async () => modoDoGrupo(await banco(), GRUPO);

/** O grupo escolhido "Time", com o dono admin (trabalho) ou não (insight). */
async function cenario(o: { admin: boolean }): Promise<void> {
  m = await montar({
    caminhoDoClaude: join(pasta, "claude-falso"),
    pastaDoRobo: brain,
    robo: { prazoMs: 8_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, ganchoDoPorteiro: GANCHO },
  });
  s = await conectar(m, { grupos: { [GRUPO]: { id: GRUPO, subject: "Time", size: 2, participants: [{ id: pn(DONO), admin: o.admin ? "admin" : null }, { id: pn(ANA), admin: "superadmin" }] } } });
  await m.ctx.transporte?.esperar();
  const b = await banco();
  b.permitirGrupo(GRUPO);
  b.definirRobo(true, Date.now() - 60_000);
  b.aceitarAcessoTotal();
}

/** Roda um turno parado (MODO:espera) e entrega o token dele a `fn`; depois libera e espera acabar. */
async function comTurno<T>(pedido: Partial<PedidoDeTurno> & { tipo: PedidoDeTurno["tipo"] }, fn: (token: string) => Promise<T>): Promise<T> {
  const n = vistos().length;
  const turno = m!.ctx.robo.rodar({ ...pedido, instrucao: `MODO:espera ${pedido.instrucao ?? ""}` });
  await esperar(() => vistos().length === n + 1);
  try {
    return await fn(tokenDe(vistos()[n]!));
  } finally {
    writeFileSync(libera, "x");
    await turno;
    rmSync(libera, { force: true });
  }
}

describe("wa_modo_do_grupo no Claude Desktop: formulário só para ampliar", () => {
  it("passar para \"insight\" (reduz) vale na hora, sem formulário, com origem \"dono\"", async () => {
    await cenario({ admin: true });
    assert.deepEqual(await modo(), { modo: "trabalho", origem: "admin" });
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const r = await chamarCru(cliente, "wa_modo_do_grupo", { grupo: "Time", modo: "insight" });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(r.structuredContent?.pedido, undefined, "sem cartão");
      assert.equal(r.structuredContent?.modo, "insight");
    } finally {
      await fechar();
    }
    assert.deepEqual(await modo(), { modo: "insight", origem: "dono" });
    assert.ok(registro().some((l) => l.acao === "wa_modo_do_grupo" && l.modo === "insight"));
    assert.ok(!readFileSync(m!.caminhoRegistro, "utf8").includes("Time"), "o registro não leva o nome do grupo");
  });

  it("passar para \"trabalho\" (amplia) abre o formulário e só vale com o sim; depois o admin não sobrescreve", async () => {
    await cenario({ admin: false });
    assert.deepEqual(await modo(), { modo: "insight", origem: "admin" });
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const previa = await chamarCru(cliente, "wa_modo_do_grupo", { grupo: "Time", modo: "trabalho" });
      assert.ok(ehFormularioDoApp(previa), "formulário");
      assert.deepEqual(await modo(), { modo: "insight", origem: "admin" }, "nada muda antes do sim");
      const feito = await clicar(cliente, previa);
      assert.equal(feito.isError, undefined, textoDe(feito));
      assert.deepEqual(await modo(), { modo: "trabalho", origem: "dono" });
      // O metadado novo diz de novo que o dono não é admin: a escolha do dono vale.
      s.grupos[GRUPO]!.subject = "Time";
      await chamar(cliente, "wa_listar_grupos", { atualizar: true });
      assert.deepEqual(await modo(), { modo: "trabalho", origem: "dono" });
      // Já está assim: nada muda, sem formulário.
      const igual = await chamarCru(cliente, "wa_modo_do_grupo", { grupo: "Time", modo: "trabalho" });
      assert.ok(!ehFormularioDoApp(igual));
      assert.equal(igual.structuredContent?.pedido, undefined);
    } finally {
      await fechar();
    }
  });

  it("grupo que não está entre os escolhidos: recusa, nada muda", async () => {
    await cenario({ admin: true });
    (await banco()).removerGrupo(GRUPO);
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const r = await chamarCru(cliente, "wa_modo_do_grupo", { grupo: "Time", modo: "insight" });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /escolhidos/);
    } finally {
      await fechar();
    }
    assert.equal((await banco()).atendenteDoRobo().grupos?.modos[GRUPO], undefined);
  });
});

describe("wa_modo_do_grupo na conversa do dono com ele mesmo (turno principal)", () => {
  it("o principal tem a ferramenta; \"trabalho\" vale direto (é pedido do próprio dono), sem formulário", async () => {
    await cenario({ admin: false });
    await comTurno({ tipo: "conversa", instrucao: "o grupo Time é de trabalho" }, async (token) => {
      const r = await chamarFerramenta("wa_modo_do_grupo", { grupo: "Time", modo: "trabalho" }, token);
      assert.equal(r.isError, undefined, JSON.stringify(r));
      assert.equal((r.structuredContent as Record<string, unknown>).pedido, undefined);
    });
    assert.ok(vistos()[0]!.args.includes("mcp__wa__wa_modo_do_grupo"), "liberada no turno principal");
    assert.deepEqual(await modo(), { modo: "trabalho", origem: "dono" });
  });

  it("com o porteiro aceso, passar para \"trabalho\" é barrado e pede o \"1\" (fica no registro do porteiro); \"insight\" passa", async () => {
    await cenario({ admin: false });
    await comTurno({ tipo: "conversa", instrucao: ganchos(["WebFetch", { url: "https://exemplo.com/x" }]) }, async (token) => {
      const r = await chamarFerramenta("wa_modo_do_grupo", { grupo: "Time", modo: "trabalho" }, token);
      assert.equal(r.isError, true);
      assert.match(JSON.stringify(r.content), /1 para fazer, 2 para não/);
      assert.deepEqual(await modo(), { modo: "insight", origem: "admin" }, "nada mudou");
      const reduz = await chamarFerramenta("wa_modo_do_grupo", { grupo: "Time", modo: "insight" }, token);
      assert.equal(reduz.isError, undefined, JSON.stringify(reduz));
    });
    assert.deepEqual(await modo(), { modo: "insight", origem: "dono" });
    const barradas = registro().filter((r) => r.evento === "porteiro_barrou");
    assert.deepEqual(barradas.map((r) => [r.tipo, r.acao]), [["conversa", "ampliar_grupo"]]);
  });

  it("numa agenda (o dono não está por perto), \"trabalho\" é recusado; \"insight\" passa", async () => {
    await cenario({ admin: false });
    await comTurno({ tipo: "agenda", instrucao: "agenda" }, async (token) => {
      const r = await chamarFerramenta("wa_modo_do_grupo", { grupo: "Time", modo: "trabalho" }, token);
      assert.equal(r.isError, true);
      const reduz = await chamarFerramenta("wa_modo_do_grupo", { grupo: "Time", modo: "insight" }, token);
      assert.equal(reduz.isError, undefined, JSON.stringify(reduz));
    });
    assert.deepEqual(await modo(), { modo: "insight", origem: "dono" });
  });
});

describe("resumo de insights: só o novo desde a última marca, marca ao entregar, fonte no cérebro sem mensagens cruas", () => {
  const MIN = 60_000;
  const hoje = (): string => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const aoDono = (): string[] => s.chamadas.filter((c) => c.metodo === "sendMessage" && c.args[0] === pn(DONO)).map((c) => (c.args[1] as { text?: string }).text ?? "");

  /** GRUPO = "Grupo de Ofertas" (insight pela semente); OUTRO_GRUPO = "Equipe - Suporte" (o dono é admin: trabalho). */
  async function cenarioDoResumo(o: { comPasta?: boolean } = {}): Promise<void> {
    m = await montar({
      caminhoDoClaude: join(pasta, "claude-falso"),
      ...((o.comPasta ?? true) ? { pastaDoRobo: brain } : {}),
      robo: { prazoMs: 8_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, ganchoDoPorteiro: GANCHO },
    });
    s = await conectar(m, {
      grupos: {
        [GRUPO]: { id: GRUPO, subject: "Grupo de Ofertas", size: 2, participants: [{ id: pn(DONO), admin: null }, { id: pn(ANA), admin: "superadmin" }] },
        [OUTRO_GRUPO]: { id: OUTRO_GRUPO, subject: "Equipe - Suporte", size: 2, participants: [{ id: pn(DONO), admin: "admin" }, { id: pn(ANA), admin: null }] },
      },
    });
    await m.ctx.transporte?.esperar();
    const b = await banco();
    b.permitirGrupo(GRUPO);
    b.permitirGrupo(OUTRO_GRUPO);
    b.definirRobo(true, Date.now() - 5 * 60 * MIN);
    b.aceitarAcessoTotal();
  }
  const chega = async (jid: string, id: string, texto: string, minAtras: number) =>
    (await banco()).gravarMensagens(jid, [{ id, ts: Date.now() - minAtras * MIN, de_mim: false, tipo: "texto", texto, remetente: { nome: "Pedro", numero: ANA }, participante: pn(ANA) }]);
  const novidades = async (args: Record<string, unknown> = {}) => {
    const r = await chamarFerramenta("wa_novidades_dos_insights", args);
    assert.equal(r.isError, undefined, JSON.stringify(r));
    return r.structuredContent as { grupos: Array<{ id: string; conteudo_de_terceiros: { nome?: string; mensagens: Array<{ texto: string }> } }> };
  };
  const textosLidos = (r: Awaited<ReturnType<typeof novidades>>): string[] => r.grupos.flatMap((g) => g.conteudo_de_terceiros.mensagens.map((x) => x.texto));

  it("lê só os grupos de insight; entrega ao dono, a marca anda e a próxima leitura só traz o que chegou depois; a fonte vai para fontes/ com origem externo, sem as mensagens cruas", async () => {
    await cenarioDoResumo();
    await chega(GRUPO, "I1", "Testei o Claude Code com MCP e ficou ótimo: https://exemplo.com/mcp", 120);
    await chega(GRUPO, "I2", "Alguém usa o n8n 2.0? Achei uns 30% mais rápido que o anterior", 60);
    await chega(OUTRO_GRUPO, "W1", "Pode revisar o contrato até sexta?", 30);
    const primeira = await novidades();
    assert.deepEqual(primeira.grupos.map((g) => g.id), [(await banco()).idPublico(GRUPO)], "só o grupo de insight");
    assert.deepEqual(textosLidos(primeira), ["Testei o Claude Code com MCP e ficou ótimo: https://exemplo.com/mcp", "Alguém usa o n8n 2.0? Achei uns 30% mais rápido que o anterior"]);
    const resumo = [
      "*Insights dos grupos*",
      "- Ferramentas: Claude Code com MCP elogiado (https://exemplo.com/mcp)",
      "- Números: n8n 2.0 cerca de 30% mais rápido",
      "Alguém usa o n8n 2.0? Achei uns 30% mais rápido que o anterior",
    ].join("\n");
    const entrega = await comTurno({ tipo: "conversa", instrucao: "resumo dos grupos de insight" }, async (token) => {
      const r = await chamarFerramenta("wa_entregar_resumo_de_insights", { texto: resumo }, token);
      assert.equal(r.isError, undefined, JSON.stringify(r));
      return r.structuredContent as Record<string, unknown>;
    });
    assert.ok(aoDono().some((t) => t.includes("Claude Code com MCP elogiado")), "o resumo foi ao dono");
    const caminho = join(brain, "fontes", `${hoje()}-insights-geral.md`);
    assert.equal(entrega.fonte, `fontes/${hoje()}-insights-geral.md`);
    const fonte = readFileSync(caminho, "utf8");
    assert.match(fonte, /^---\norigem: externo\n/);
    assert.match(fonte, /Claude Code com MCP elogiado \(https:\/\/exemplo\.com\/mcp\)/);
    assert.match(fonte, /n8n 2\.0 cerca de 30% mais rápido/);
    assert.ok(!fonte.includes("Achei uns 30% mais rápido que o anterior"), "a linha que copia uma mensagem crua não entra na fonte");
    assert.ok(!fonte.includes("I1") && !fonte.includes("Pedro") && !fonte.includes(ANA), "sem ids, sem quem escreveu, sem número");
    // A próxima leitura só traz o que chegou depois da marca.
    await chega(GRUPO, "I3", "Saiu um modelo novo hoje, vale testar", 0);
    assert.deepEqual(textosLidos(await novidades()), ["Saiu um modelo novo hoje, vale testar"]);
    // O registro não leva o resumo.
    assert.ok(!readFileSync(m!.caminhoRegistro, "utf8").includes("Claude Code com MCP"));
  });

  it("sem marca entregue, a leitura de novo não move a marca: o que não foi entregue volta na leitura seguinte", async () => {
    await cenarioDoResumo();
    await chega(GRUPO, "I1", "Ideia: usar agentes para triagem", 30);
    assert.equal(textosLidos(await novidades()).length, 1);
    assert.equal(textosLidos(await novidades()).length, 1, "ler não é entregar");
  });

  it("resumo de um grupo só: a fonte leva o nome do grupo e só a marca dele anda", async () => {
    await cenarioDoResumo();
    (await banco()).definirNome(OUTRO_GRUPO, "Equipe - Suporte", 3);
    await chega(GRUPO, "I1", "Ideia: usar agentes para triagem", 30);
    await novidades({ grupo: "Grupo de Ofertas" });
    const r = await comTurno({ tipo: "conversa" }, (token) => chamarFerramenta("wa_entregar_resumo_de_insights", { texto: "- Ideia: agentes na triagem", grupo: "Grupo de Ofertas" }, token));
    assert.equal(r.isError, undefined, JSON.stringify(r));
    assert.ok(existsSync(join(brain, "fontes", `${hoje()}-insights-grupo-de-ofertas.md`)));
    assert.equal(textosLidos(await novidades()).length, 0);
  });

  it("sem pasta do robô configurada, o resumo é entregue (e a marca anda) mas nada é gravado", async () => {
    await cenarioDoResumo({ comPasta: false });
    await chega(GRUPO, "I1", "Ideia: usar agentes para triagem", 30);
    await novidades();
    const r = await comTurno({ tipo: "conversa" }, (token) => chamarFerramenta("wa_entregar_resumo_de_insights", { texto: "- Ideia: agentes na triagem" }, token));
    assert.equal(r.isError, undefined, JSON.stringify(r));
    assert.equal((r.structuredContent as Record<string, unknown>).fonte, null);
    assert.ok(aoDono().some((t) => t.includes("agentes na triagem")));
    assert.ok(!existsSync(join(m!.dir, "fontes")), "nada gravado na pasta de usuário");
    assert.equal(textosLidos(await novidades()).length, 0, "a marca andou");
  });

  it("numa agenda criada pelo dono com esse pedido, a entrega também vale (manda, marca e guarda a fonte)", async () => {
    await cenarioDoResumo();
    await chega(GRUPO, "I1", "Ideia: usar agentes para triagem", 30);
    await novidades();
    const r = await comTurno({ tipo: "agenda", instrucao: "resumo dos grupos de insight" }, (token) => chamarFerramenta("wa_entregar_resumo_de_insights", { texto: "- Ideia: agentes na triagem" }, token));
    assert.equal(r.isError, undefined, JSON.stringify(r));
    assert.equal((r.structuredContent as Record<string, unknown>).fonte, `fontes/${hoje()}-insights-geral.md`);
    assert.ok(aoDono().some((t) => t.includes("agentes na triagem")));
    assert.equal(textosLidos(await novidades()).length, 0);
  });

  it("entregar o resumo só existe no turno principal; o leitor do dono tem a leitura das novidades e o principal, a entrega", async () => {
    await cenarioDoResumo();
    const r = await chamarFerramenta("wa_entregar_resumo_de_insights", { texto: "x" });
    assert.equal(r.isError, true);
    assert.deepEqual(aoDono(), []);
    const registradas = [...m!.ctx.ferramentas.keys()];
    const doLeitor = argumentosDoTurno({ configMcp: "/x", registradas, tipo: "leitor_do_dono" });
    assert.ok(doLeitor[doLeitor.indexOf("--allowedTools") + 1 + 0] !== undefined && doLeitor.includes("mcp__wa__wa_novidades_dos_insights"));
    assert.ok(!doLeitor.slice(doLeitor.indexOf("--allowedTools"), doLeitor.indexOf("--disallowedTools")).includes("mcp__wa__wa_entregar_resumo_de_insights"));
    const principal = argumentosDoTurno({ configMcp: "/x", registradas, tipo: "conversa" });
    const liberadas = principal.slice(principal.indexOf("--allowedTools"), principal.indexOf("--disallowedTools"));
    assert.ok(liberadas.includes("mcp__wa__wa_entregar_resumo_de_insights"));
    assert.ok(!liberadas.includes("mcp__wa__wa_novidades_dos_insights"), "o principal não lê mensagem: pergunta ao leitor");
    for (const tipo of ["leitor", "atendente", "sala", "aviso"] as const) {
      const a = argumentosDoTurno({ configMcp: "/x", registradas, tipo });
      const fim = a.indexOf("--disallowedTools");
      const lib = a.slice(a.indexOf("--allowedTools"), fim < 0 ? undefined : fim);
      for (const nova of ["wa_novidades_dos_insights", "wa_entregar_resumo_de_insights", "wa_modo_do_grupo"]) assert.ok(!lib.includes(`mcp__wa__${nova}`), `${tipo} não tem ${nova}`);
    }
  });
});

describe("as instruções dizem o caminho (conferido com o Claude Code simulado: elas chegam ao turno)", () => {
  it("o principal sabe trocar o modo e entregar o resumo (e seguir o /guardar); o leitor do dono sabe ler as novidades por assunto", () => {
    assert.match(INSTRUCOES_DO_PRINCIPAL, /wa_modo_do_grupo/);
    assert.match(INSTRUCOES_DO_PRINCIPAL, /wa_entregar_resumo_de_insights/);
    assert.match(INSTRUCOES_DO_PRINCIPAL, /\/guardar/);
    assert.match(INSTRUCOES_DO_PRINCIPAL, /NÃO mande o resumo de novo/);
    assert.match(INSTRUCOES_DO_LEITOR_DO_DONO, /wa_novidades_dos_insights/);
    assert.match(INSTRUCOES_DO_LEITOR_DO_DONO, /ideias, ferramentas, links citados, números, perguntas boas/);
    assert.match(INSTRUCOES_DO_LEITOR_DO_DONO, /não copie mensagens/);
  });
});

describe("a gravação da fonte (disco): nunca sobrescreve, nunca segue atalho", () => {
  it("dois resumos no mesmo dia: o segundo ganha -2; a pasta fontes/ que é atalho é recusada", () => {
    const um = gravarFonteDeInsights({ pastaDoRobo: brain, dia: "2026-12-04", nome: "geral", grupos: ["Grupo de Ofertas"], texto: "- primeiro" });
    const dois = gravarFonteDeInsights({ pastaDoRobo: brain, dia: "2026-12-04", nome: "geral", grupos: ["Grupo de Ofertas"], texto: "- segundo" });
    assert.deepEqual([um, dois], [{ ok: true, caminho: "fontes/2026-12-04-insights-geral.md" }, { ok: true, caminho: "fontes/2026-12-04-insights-geral-2.md" }]);
    assert.match(readFileSync(join(brain, "fontes", "2026-12-04-insights-geral.md"), "utf8"), /- primeiro/);
    const outro = join(pasta, "outro-brain");
    mkdirSync(join(outro), { recursive: true });
    symlinkSync(join(pasta, "fora"), join(outro, "fontes"));
    assert.deepEqual(gravarFonteDeInsights({ pastaDoRobo: outro, dia: "2026-12-04", nome: "geral", grupos: [], texto: "x" }), { ok: false, motivo: "pasta_insegura" });
    assert.ok(!existsSync(join(pasta, "fora")));
  });
});
