// 0.30.0, ticket 03: o papel do dono em cada grupo de trabalho. Um texto curto do dono por grupo escolhido ("eu decido produto e aulas;
// edição e vídeo são com o Rafael"), cifrado junto dos dados do grupo, que ele escreve, muda e apaga com wa_papel_no_grupo:
// - no Claude Desktop (sem token de turno): age direto, sem formulário (só muda o que a IA anota para o próprio dono); o registro leva só
//   o grupo e o tamanho, nunca o texto;
// - na conversa do dono com ele mesmo (turno principal): vale direto, mas com o porteiro aceso (o turno leu conteúdo de fora) escrever é
//   barrado e pede o "1"; numa agenda, recusa; outros turnos não têm a ferramenta.
// O wa_estado mostra, por grupo, se há papel (sem o texto); o wa_listar_grupos mostra o texto ao dono. O uso no leitor de grupos (J4) está
// em v0230-leitor.test.ts.
// O Claude Code é SIMULADO (roda o gancho do porteiro como o de verdade) e o socket é o falso: nada toca a rede.
// Seams: as ferramentas MCP (cliente do Desktop; registro do processo com o token do turno), o motor (turno parado com MODO:espera), o
// gancho do porteiro, o socket falso (metadados dos grupos) e o registro de ações.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { argumentosDoTurno, INSTRUCOES_DO_PRINCIPAL, type PedidoDeTurno } from "../src/robo.ts";
import { ANA, chamar, chamarCru, conectar, conectarCliente, DONO, GRUPO, montar, pn, textoDe, type Montagem } from "./ajuda.ts";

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
const antes: Record<string, string | undefined> = {};

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-papel-"));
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

/** O grupo escolhido "Time", com o dono admin (trabalho) ou não (insight). */
async function cenario(o: { admin: boolean } = { admin: true }): Promise<void> {
  m = await montar({
    caminhoDoClaude: join(pasta, "claude-falso"),
    pastaDoRobo: brain,
    robo: { prazoMs: 8_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, ganchoDoPorteiro: GANCHO },
  });
  await conectar(m, { grupos: { [GRUPO]: { id: GRUPO, subject: "Time", size: 2, participants: [{ id: pn(DONO), admin: o.admin ? "admin" : null }, { id: pn(ANA), admin: "superadmin" }] } } });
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

const PAPEL = "eu decido produto e aulas; edição e vídeo são com o Rafael; Stripe e financeiro sou eu";

describe("wa_papel_no_grupo no Claude Desktop: age direto, sem formulário", () => {
  it("escreve o papel; o wa_listar_grupos mostra o texto ao dono; o registro leva só o grupo e o tamanho", async () => {
    await cenario();
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const r = await chamarCru(cliente, "wa_papel_no_grupo", { grupo: "Time", papel: PAPEL });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(r.structuredContent?.pedido, undefined, "sem formulário");
      const lista = (await chamar(cliente, "wa_listar_grupos", {})).grupos as Array<Record<string, unknown>>;
      const time = lista.find((g) => (g.conteudo_de_terceiros as { nome?: string } | undefined)?.nome === "Time")!;
      assert.equal(time.papel_do_dono, PAPEL);
    } finally {
      await fechar();
    }
    const linha = registro().find((l) => l.acao === "wa_papel_no_grupo")!;
    assert.equal(linha.tamanho, [...PAPEL].length);
    assert.equal(linha.antes, 0);
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    assert.ok(!bruto.includes("Rafael") && !bruto.includes("Time"), "o registro não leva o texto nem o nome do grupo");
  });

  it("muda (troca o texto inteiro), mostra com só o grupo e apaga; o registro conta o tamanho de antes e o de agora", async () => {
    await cenario();
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      await chamar(cliente, "wa_papel_no_grupo", { grupo: "Time", papel: PAPEL });
      const mudou = await chamar(cliente, "wa_papel_no_grupo", { grupo: "Time", papel: "eu   cuido do vídeo\nda live" });
      assert.equal(mudou.papel_do_dono, "eu cuido do vídeo da live", "uma linha só, espaços juntados");
      assert.equal((await chamar(cliente, "wa_papel_no_grupo", { grupo: "Time" })).papel_do_dono, "eu cuido do vídeo da live");
      const igual = await chamar(cliente, "wa_papel_no_grupo", { grupo: "Time", papel: "eu cuido do vídeo da live" });
      assert.match(String(igual.para_o_claude), /Nada mudou/);
      const apagado = await chamar(cliente, "wa_papel_no_grupo", { grupo: "Time", apagar: true });
      assert.equal(apagado.papel_do_dono, null);
      assert.equal((await chamar(cliente, "wa_papel_no_grupo", { grupo: "Time" })).papel_do_dono, null);
      const lista = (await chamar(cliente, "wa_listar_grupos", {})).grupos as Array<Record<string, unknown>>;
      assert.ok(lista.every((g) => g.papel_do_dono === undefined), "sem papel, o wa_listar_grupos não mostra nada");
    } finally {
      await fechar();
    }
    const linhas = registro().filter((l) => l.acao === "wa_papel_no_grupo").map((l) => [l.antes, l.tamanho, l.via]);
    assert.deepEqual(linhas, [[0, [...PAPEL].length, "desktop"], [[...PAPEL].length, 25, "desktop"], [25, 0, "desktop"]], "a repetição igual não registra");
  });

  it("recusa telefone, link, e-mail, mais de 500 caracteres, papel e apagar juntos, e grupo que não é escolhido; nada muda", async () => {
    await cenario();
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      for (const papel of ["financeiro comigo, liga no +55 11 98888-7777", "aulas comigo, veja https://exemplo.com/x", "edição: rafael@exemplo.com", "a".repeat(501)]) {
        const r = await chamarCru(cliente, "wa_papel_no_grupo", { grupo: "Time", papel });
        assert.equal(r.isError, true, papel.slice(0, 30));
      }
      assert.equal((await chamarCru(cliente, "wa_papel_no_grupo", { grupo: "Time", papel: "x", apagar: true })).isError, true);
      (await banco()).removerGrupo(GRUPO);
      const fora = await chamarCru(cliente, "wa_papel_no_grupo", { grupo: GRUPO, papel: "eu cuido de tudo" });
      assert.equal(fora.isError, true);
      assert.match(textoDe(fora), /escolhidos/);
    } finally {
      await fechar();
    }
    assert.equal((await banco()).atendenteDoRobo().grupos?.papeis?.[GRUPO], undefined);
    assert.ok(!registro().some((l) => l.acao === "wa_papel_no_grupo"));
  });

  it("tirar o grupo da leitura leva o papel junto", async () => {
    await cenario();
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      await chamar(cliente, "wa_papel_no_grupo", { grupo: "Time", papel: PAPEL });
    } finally {
      await fechar();
    }
    const b = await banco();
    b.removerGrupo(GRUPO);
    b.permitirGrupo(GRUPO);
    assert.equal(b.atendenteDoRobo().grupos?.papeis?.[GRUPO], undefined);
  });
});

describe("wa_estado: por grupo de trabalho, se há papel escrito (sem o texto)", () => {
  const grupoNoEstado = async (cliente: Parameters<typeof chamar>[0]): Promise<{ g: Record<string, unknown>; bruto: string }> => {
    const estado = await chamar(cliente, "wa_estado", {});
    const leitor = (estado.robo as Record<string, unknown>).leitor_de_grupos as { grupos: Array<Record<string, unknown>> };
    const id = (await banco()).idPublico(GRUPO);
    return { g: leitor.grupos.find((x) => x.id === id)!, bruto: JSON.stringify(estado) };
  };

  it("papel: false sem texto; papel: true depois de escrito, e o texto não aparece; no grupo de insight, só quando há papel", async () => {
    await cenario();
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      assert.equal((await grupoNoEstado(cliente)).g.papel, false);
      await chamar(cliente, "wa_papel_no_grupo", { grupo: "Time", papel: PAPEL });
      const { g, bruto } = await grupoNoEstado(cliente);
      assert.equal(g.modo, "trabalho");
      assert.equal(g.papel, true);
      assert.ok(!bruto.includes("Rafael"), "o estado não leva o texto");
      await chamar(cliente, "wa_modo_do_grupo", { grupo: "Time", modo: "insight" });
      assert.equal((await grupoNoEstado(cliente)).g.papel, true, "insight com papel guardado: aparece");
      await chamar(cliente, "wa_papel_no_grupo", { grupo: "Time", apagar: true });
      assert.equal((await grupoNoEstado(cliente)).g.papel, undefined, "insight sem papel: nada");
    } finally {
      await fechar();
    }
  });
});

describe("wa_papel_no_grupo na conversa do dono com ele mesmo (turno principal)", () => {
  const papelGuardado = async () => (await banco()).atendenteDoRobo().grupos?.papeis?.[GRUPO]?.texto;

  it("o principal tem a ferramenta e escreve direto (é pedido do próprio dono), sem formulário; as instruções dizem quando usar", async () => {
    await cenario();
    await comTurno({ tipo: "conversa", instrucao: "no Time meu papel é: eu cuido do vídeo da live" }, async (token) => {
      const r = await chamarFerramenta("wa_papel_no_grupo", { grupo: "Time", papel: "eu cuido do vídeo da live" }, token);
      assert.equal(r.isError, undefined, JSON.stringify(r));
      assert.equal((r.structuredContent as Record<string, unknown>).pedido, undefined);
    });
    assert.ok(vistos()[0]!.args.includes("mcp__wa__wa_papel_no_grupo"), "liberada no turno principal");
    assert.equal(await papelGuardado(), "eu cuido do vídeo da live");
    assert.deepEqual(registro().filter((l) => l.acao === "wa_papel_no_grupo").map((l) => l.via), ["conversa"]);
    assert.match(INSTRUCOES_DO_PRINCIPAL, /wa_papel_no_grupo/);
    assert.match(INSTRUCOES_DO_PRINCIPAL, /meu papel é/);
  });

  it("com o porteiro aceso (o turno leu conteúdo de fora), escrever é barrado e pede o \"1\" (fica no registro do porteiro); apagar passa", async () => {
    await cenario();
    (await banco()).mudarAtendenteDoRobo((d) => void ((d.grupos ??= { modos: {}, resumos: {}, lidos: {} }).papeis = { [GRUPO]: { texto: "antigo", em: 1 } }));
    await comTurno({ tipo: "conversa", instrucao: ganchos(["WebFetch", { url: "https://exemplo.com/x" }]) }, async (token) => {
      const r = await chamarFerramenta("wa_papel_no_grupo", { grupo: "Time", papel: "eu cuido de tudo" }, token);
      assert.equal(r.isError, true);
      assert.match(JSON.stringify(r.content), /1 para fazer, 2 para não/);
      assert.equal(await papelGuardado(), "antigo", "nada mudou");
      const ver = await chamarFerramenta("wa_papel_no_grupo", { grupo: "Time" }, token);
      assert.equal((ver.structuredContent as Record<string, unknown>).papel_do_dono, "antigo", "ver passa");
      const apagar = await chamarFerramenta("wa_papel_no_grupo", { grupo: "Time", apagar: true }, token);
      assert.equal(apagar.isError, undefined, JSON.stringify(apagar));
    });
    assert.equal(await papelGuardado(), undefined);
    const barradas = registro().filter((r) => r.evento === "porteiro_barrou");
    assert.deepEqual(barradas.map((r) => [r.tipo, r.acao]), [["conversa", "papel_no_grupo"]]);
  });

  it("numa agenda (o dono não está por perto), escrever e apagar são recusados; ver passa", async () => {
    await cenario();
    (await banco()).mudarAtendenteDoRobo((d) => void ((d.grupos ??= { modos: {}, resumos: {}, lidos: {} }).papeis = { [GRUPO]: { texto: "antigo", em: 1 } }));
    await comTurno({ tipo: "agenda", instrucao: "agenda" }, async (token) => {
      for (const args of [{ grupo: "Time", papel: "eu cuido de tudo" }, { grupo: "Time", apagar: true }]) {
        const r = await chamarFerramenta("wa_papel_no_grupo", args, token);
        assert.equal(r.isError, true, JSON.stringify(args));
        assert.match(JSON.stringify(r.content), /agenda/);
      }
      const ver = await chamarFerramenta("wa_papel_no_grupo", { grupo: "Time" }, token);
      assert.equal(ver.isError, undefined);
    });
    assert.equal(await papelGuardado(), "antigo");
    assert.ok(!registro().some((l) => l.acao === "wa_papel_no_grupo"));
  });

  it("outros turnos não têm a ferramenta, e o servidor recusa o token deles", async () => {
    await cenario();
    const registradas = [...m!.ctx.ferramentas.keys()];
    for (const tipo of ["leitor", "leitor_do_dono", "atendente", "sala", "aviso", "ficha"] as const) {
      const a = argumentosDoTurno({ configMcp: "/x", registradas, tipo });
      const fim = a.indexOf("--disallowedTools");
      assert.ok(!a.slice(a.indexOf("--allowedTools"), fim < 0 ? undefined : fim).includes("mcp__wa__wa_papel_no_grupo"), `${tipo} não tem`);
    }
    await comTurno({ tipo: "aviso", instrucao: "aviso" }, async (token) => {
      const r = await chamarFerramenta("wa_papel_no_grupo", { grupo: "Time", papel: "eu cuido de tudo" }, token);
      assert.equal(r.isError, true);
    });
    assert.equal(await papelGuardado(), undefined);
  });
});
