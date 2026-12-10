// 0.23.0, ticket 07: o turno no Claude Desktop de verdade. Dentro do Desktop o programa atual é um auxiliar do Electron que não
// roda como Node: o turno abre a cópia leitora com o Node do computador. Sem Node, o turno não roda (motivo novo, aviso uma vez
// por dia). Texto com chamada de ferramenta escrita como texto nunca vai a ninguém.
// Seams: (1) a função pura `decidirServidorDoTurno`, (2) o motor (`ctx.robo.rodar`) com o "programa atual" simulado e o Claude Code falso.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { decidirServidorDoTurno, FRASES_DE_FALHA, temChamadaEscritaComoTexto } from "../src/robo.ts";
import { conectar, montar, type Montagem } from "./ajuda.ts";

const FALSO = `#!/usr/bin/env node
const fs = require("fs");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const modo = (/MODO:(\\w+)/.exec(entrada) || [])[1] || "ok";
  const i = args.indexOf("--mcp-config");
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, config: fs.readFileSync(args[i + 1], "utf8") }) + "\\n");
  const texto = modo === "invoke" ? 'Vou ver.\\n<invoke name="mcp__wa__wa_estado"></invoke>' : "resposta do falso";
  process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: texto }));
});
`;

let pasta: string;
let falso: string;
let logFalso: string;
let pastaNode: string;
let m: Montagem | undefined;
let antesLog: string | undefined;

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-real-"));
  falso = join(pasta, "claude-falso");
  logFalso = join(pasta, "log.jsonl");
  pastaNode = join(pasta, "bin");
  mkdirSync(pastaNode);
  writeFileSync(falso, FALSO);
  chmodSync(falso, 0o755);
  antesLog = process.env.WA_FALSO_LOG;
  process.env.WA_FALSO_LOG = logFalso;
});
afterEach(async () => {
  await m?.fechar();
  m = undefined;
  if (antesLog === undefined) delete process.env.WA_FALSO_LOG;
  else process.env.WA_FALSO_LOG = antesLog;
  rmSync(pasta, { recursive: true, force: true });
});

const turnosVistos = (): Array<{ args: string[]; config: string }> =>
  existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const AUXILIAR = "/Applications/Claude.app/Contents/Frameworks/Claude Helper (Plugin).app/Contents/MacOS/Claude Helper (Plugin)";

describe("decidirServidorDoTurno", () => {
  it("fora do Electron usa o programa atual; no Electron procura o node no PATH e nos lugares comuns", () => {
    assert.deepEqual(decidirServidorDoTurno({ execPath: "/x/node", entrada: "/s/index.mjs", electron: false, existe: () => false }), { command: "/x/node", args: ["/s/index.mjs"] });
    const base = { execPath: AUXILIAR, entrada: "/s/index.mjs", electron: true, plataforma: "darwin" as const, casa: "/Users/a", listar: () => [] as string[] };
    assert.equal(decidirServidorDoTurno({ ...base, path: "/p1:/p2", existe: (c) => c === "/p2/node" })?.command, "/p2/node");
    assert.equal(decidirServidorDoTurno({ ...base, path: "/p1", existe: (c) => c === "/opt/homebrew/bin/node" })?.command, "/opt/homebrew/bin/node");
    assert.equal(decidirServidorDoTurno({ ...base, path: "", existe: (c) => c === "/Users/a/.volta/bin/node" })?.command, "/Users/a/.volta/bin/node");
    assert.equal(decidirServidorDoTurno({ ...base, path: "", existe: (c) => c === "/usr/bin/node" })?.command, "/usr/bin/node");
    assert.equal(decidirServidorDoTurno({ ...base, path: "", existe: () => false }), undefined);
  });
  it("do nvm escolhe a versão mais nova (22 vence 9; 20.10 vence 20.9)", () => {
    const existe = (c: string) => c.startsWith("/Users/a/.nvm/");
    const r = decidirServidorDoTurno({ execPath: AUXILIAR, entrada: "/s", electron: true, plataforma: "darwin", casa: "/Users/a", path: "", existe, listar: () => ["v9.0.0", "v22.1.0", "v20.10.0", "v20.9.0"] });
    assert.equal(r?.command, "/Users/a/.nvm/versions/node/v22.1.0/bin/node");
  });
  it("no Windows procura node.exe no PATH e em Program Files", () => {
    const base = { execPath: "C:\\x\\Claude.exe", entrada: "C:\\s\\index.mjs", electron: true, plataforma: "win32" as const, casa: "C:\\u", programFiles: "C:\\Program Files" };
    assert.equal(decidirServidorDoTurno({ ...base, path: "C:\\a;C:\\b", existe: (c) => c === "C:\\b\\node.exe" })?.command, "C:\\b\\node.exe");
    assert.equal(decidirServidorDoTurno({ ...base, path: "C:\\a", existe: (c) => c === "C:\\Program Files\\nodejs\\node.exe" })?.command, "C:\\Program Files\\nodejs\\node.exe");
    assert.equal(decidirServidorDoTurno({ ...base, path: "C:\\a", existe: () => false }), undefined);
  });
});

describe("temChamadaEscritaComoTexto", () => {
  it("pega as marcas e deixa o texto comum passar", () => {
    for (const t of ["<invoke name=\"x\">", "<parameter name=\"a\">1", "</invoke>", "<function_calls>", "oi antml:invoke"]) assert.equal(temChamadaEscritaComoTexto(t), true, t);
    for (const t of ["Tudo certo, versão 0.23.0.", "use a tag <b> e invoke como verbo"]) assert.equal(temChamadaEscritaComoTexto(t), false, t);
  });
});

async function cenario(programaAtual: Record<string, unknown>, agora?: () => number): Promise<Montagem> {
  m = await montar({ caminhoDoClaude: falso, ...(agora ? { agora } : {}), robo: { prazoMs: 5_000, programaAtual } as never });
  await conectar(m);
  (await m.ctx.nucleo()).banco.definirRobo(true, Date.now());
  return m;
}
const enviosAoDono = (mm: Montagem) => mm.socket().chamadas.filter((c) => c.metodo === "sendMessage");

describe("o motor dentro do Claude Desktop (programa atual simulado como Electron)", () => {
  it("o mcp.json do turno usa o node achado, não o auxiliar, com o arquivo de entrada de sempre", async () => {
    const node = join(pastaNode, "node");
    writeFileSync(node, "#!/bin/sh\n");
    chmodSync(node, 0o755);
    await cenario({ execPath: AUXILIAR, entrada: "/pacote/server/index.mjs", electron: true, path: pastaNode, casa: pasta });
    const r = await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok oi" });
    assert.equal(r.ok, true);
    const cfg = JSON.parse(turnosVistos()[0]!.config).mcpServers.wa as { command: string; args: string[] };
    assert.deepEqual([cfg.command, cfg.args], [node, ["/pacote/server/index.mjs"]]);
    assert.notEqual(cfg.command, AUXILIAR);
  });

  it("sem node: motivo novo, nada roda, o estado mostra o motivo e o aviso sai uma vez por dia", async () => {
    let agora = new Date(2026, 11, 3, 10, 0).getTime();
    await cenario({ execPath: AUXILIAR, entrada: "/pacote/server/index.mjs", electron: true, path: pastaNode, casa: pasta, existe: () => false, listar: () => [] }, () => agora);
    const r1 = await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok oi" });
    assert.equal(!r1.ok && r1.motivo, "node_nao_encontrado");
    assert.match(FRASES_DE_FALHA.node_nao_encontrado, /nodejs\.org/);
    assert.match(FRASES_DE_FALHA.node_nao_encontrado, /reinicie o Claude Desktop/);
    assert.equal(turnosVistos().length, 0, "o Claude Code não rodou");
    assert.equal((await m!.ctx.nucleo()).banco.ultimoTurno()?.motivo, "node_nao_encontrado");
    assert.equal(enviosAoDono(m!).length, 1);
    await m!.ctx.robo.rodar({ tipo: "aviso", instrucao: "x" });
    assert.equal(enviosAoDono(m!).length, 1, "no mesmo dia, não repete");
    agora += 24 * 3600_000;
    await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "oi" });
    assert.equal(enviosAoDono(m!).length, 2, "no dia seguinte, avisa de novo");
  });

  it("texto com chamada de ferramenta escrita como texto vira falha e não chega ao dono (conversa) nem sai como resposta do atendente", async () => {
    const node = join(pastaNode, "node");
    writeFileSync(node, "#!/bin/sh\n");
    chmodSync(node, 0o755);
    await cenario({ execPath: AUXILIAR, entrada: "/s/index.mjs", electron: true, path: pastaNode, casa: pasta });
    for (const tipo of ["conversa", "atendente"] as const) {
      const r = await m!.ctx.robo.rodar({ tipo, instrucao: "MODO:invoke oi", ...(tipo === "atendente" ? { escopo: { conversa: "5511999990000@s.whatsapp.net" } } : {}) });
      assert.equal(r.ok, false, tipo);
      assert.equal(!r.ok && r.motivo, "falha", tipo);
      assert.ok(!JSON.stringify(r).includes("invoke"), `${tipo}: o texto não volta no resultado`);
    }
    const textos = enviosAoDono(m!).map((c) => JSON.stringify(c));
    assert.ok(textos.every((t) => !t.includes("invoke")), "nada de invoke no WhatsApp");
    assert.equal((await m!.ctx.nucleo()).banco.ultimoTurno()?.motivo, "falha");
  });
});
