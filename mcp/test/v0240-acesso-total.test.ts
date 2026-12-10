// 0.24.0, ticket 02: o turno com acesso total, o andamento e o religar.
// J1: conversa e agenda rodam com as ferramentas nativas, as configurações do usuário e da pasta do robô, na pasta do robô, sem pedir
//     permissão; sem prazo na conversa, 30 min na agenda.
// J2: o principal não tem nenhuma ferramenta que devolva texto de mensagem; o WhatsApp pessoal do dono, sob qualquer nome, é desligado.
// J5: andamento ("Ainda trabalhando: ...") a cada 5 min na conversa, sem conteúdo; agenda não manda.
// J6: aviso, atendente, sala, leitor de grupos e leitor do dono mantêm os argumentos fechados da 0.23.0.
// J7: atualizar com o robô ligado deixa o robô desligado, com aviso; o cartão de ligar fala de acesso total.
// J12: "Pasta do robô": vazia = pasta de usuário; existente = o turno roda nela; inexistente = pasta de usuário, motivo no estado e aviso
//      uma vez por dia.
// O Claude Code é SIMULADO e o socket é o falso: nada toca a rede.
// Seams: a função pura `argumentosDoTurno`, o motor (`ctx.robo`), o registro de ferramentas do processo (`ctx.ferramentas`, chamado como
// a cópia leitora do turno: pelo canal, com o token), o `wa_estado`, o cartão do `wa_robo`, `lerConfig`, o manifest e o README.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { lerConfig } from "../src/config.ts";
import { resolverPastaDoRobo, servidoresDoWhatsAppDoDono } from "../src/pasta-do-robo.ts";
import {
  argumentosDoTurno,
  FERRAMENTAS_DO_AVISO,
  FERRAMENTAS_DO_ATENDENTE,
  FERRAMENTAS_DO_LEITOR,
  FERRAMENTAS_DO_LEITOR_DO_DONO,
  FERRAMENTAS_DO_TURNO,
  FERRAMENTAS_DA_SALA,
  INSTRUCOES_DO_PRINCIPAL,
  PRAZO_DA_AGENDA_MS,
  type PedidoDeTurno,
} from "../src/robo.ts";
import { ANA, assentar, BETO, chamar, chamarCru, clicar, conectar, conectarCliente, DONO, GRUPO, montar, pn, pedidoDa, RelogioFalso, textoDe, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const FALSO = `#!/usr/bin/env node
const fs = require("fs");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const modos = [...entrada.matchAll(/MODO:(\\w+)/g)];
  const modo = modos.length ? modos[modos.length - 1][1] : "ok";
  const i = args.indexOf("--mcp-config");
  let config = null;
  try { config = fs.readFileSync(args[i + 1], "utf8"); } catch {}
  const claudeMd = fs.existsSync("CLAUDE.md") ? fs.readFileSync("CLAUDE.md", "utf8") : null;
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada, config, cwd: process.cwd(), claudeMd, pid: process.pid }) + "\\n");
  const fim = (texto) => { process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: texto }) + "\\n"); process.exit(0); };
  const esperar = () => { const t = setInterval(() => { if (fs.existsSync(process.env.WA_FALSO_LIBERA)) { clearInterval(t); fim("ok"); } }, 20); };
  if (modo === "espera") return esperar();
  if (modo === "demora") return setTimeout(() => fim("ok"), 900);
  if (modo === "acao") {
    // Como o Claude Code em stream-json: o evento de uso de ferramenta traz o conteúdo (aqui, um segredo) que NUNCA pode ir ao dono.
    process.stdout.write(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "cat /segredo/SEGREDO-NO-ARQUIVO" } }] } }) + "\\n");
    return esperar();
  }
  return fim("ok");
});
`;

let pasta: string;
let falso: string;
let logFalso: string;
let libera: string;
let m: Montagem | undefined;
let s: SocketFalso;
let relogio = Date.now();
const antes: Record<string, string | undefined> = {};

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-at-"));
  falso = join(pasta, "claude-falso");
  logFalso = join(pasta, "log.jsonl");
  libera = join(pasta, "libera");
  writeFileSync(falso, FALSO);
  chmodSync(falso, 0o755);
  for (const k of ["WA_FALSO_LOG", "WA_FALSO_LIBERA"]) antes[k] = process.env[k];
  process.env.WA_FALSO_LOG = logFalso;
  process.env.WA_FALSO_LIBERA = libera;
  relogio = Date.now();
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
  cwd: string;
  claudeMd: string | null;
}
const turnosVistos = (): Visto[] => (existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Visto) : []);
const tokenDe = (v: Visto): string => (JSON.parse(v.config) as { mcpServers: { wa: { env: Record<string, string> } } }).mcpServers.wa.env.WA_TOKEN_DO_TURNO!;
const banco = async () => (await m!.ctx.nucleo()).banco;
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function esperar(cond: () => boolean, ms = 4_000): Promise<void> {
  const fim = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fim) throw new Error("tempo esgotado esperando a condição");
    await pausa(15);
  }
}
const aoDono = (): string[] =>
  s.chamadas
    .filter((c) => c.metodo === "sendMessage" && c.args[0] === pn(DONO))
    .map((c) => (c.args[1] as { text?: string }).text)
    .filter((t): t is string => t !== undefined);
const valorDe = (args: string[], flag: string): string | undefined => args[args.indexOf(flag) + 1];
const listaDe = (args: string[], flag: string): string[] => {
  const ini = args.indexOf(flag) + 1;
  const fim = args.findIndex((a, i) => i >= ini && a.startsWith("--"));
  return args.slice(ini, fim === -1 ? undefined : fim);
};

interface Opcoes {
  robo?: NonNullable<Parameters<typeof montar>[0]>["robo"];
  pastaDoRobo?: string;
  dir?: string;
  ligado?: boolean;
}
async function cenario(o: Opcoes = {}): Promise<void> {
  m = await montar({
    caminhoDoClaude: falso,
    agora: () => relogio,
    ...(o.pastaDoRobo !== undefined ? { pastaDoRobo: o.pastaDoRobo } : {}),
    robo: { prazoMs: 5_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, ...o.robo },
  });
  s = await conectar(m, { grupos: { [GRUPO]: { id: GRUPO, subject: "Time", size: 3, participants: [] } } });
  const b = await banco();
  b.permitirGrupo(GRUPO);
  if (o.ligado ?? true) b.definirRobo(true, Date.now() - 60_000);
  s.mensagens([msg({ jid: pn(ANA), texto: "MENSAGEM SECRETA DA ANA", id: "A1", nome: "Ana Paula" }), msg({ jid: pn(BETO), texto: "MENSAGEM SECRETA DO BETO", id: "B1", nome: "Ana Souza" })]);
  await assentar(m);
}

const chamarFerramenta = (nome: string, args: Record<string, unknown>, token?: string) =>
  m!.ctx.ferramentas.get(nome)!.executar(args, { temTela: false, viaCanal: true, ...(token ? { tokenDoTurno: token } : {}) });

/** Roda um turno parado (MODO:espera ou MODO:acao) e entrega o token dele a `fn`; depois libera o turno e espera ele acabar. */
async function comTurno<T>(pedido: Partial<PedidoDeTurno> & { tipo: PedidoDeTurno["tipo"] }, fn: (token: string) => Promise<T>): Promise<T> {
  const n = turnosVistos().length;
  const turno = m!.ctx.robo.rodar({ instrucao: "MODO:espera x", ...pedido });
  await esperar(() => turnosVistos().length === n + 1);
  try {
    return await fn(tokenDe(turnosVistos()[n]!));
  } finally {
    writeFileSync(libera, "x");
    await turno;
    rmSync(libera, { force: true });
  }
}
const estadoDoRobo = async (): Promise<Record<string, any>> => (((await chamarFerramenta("wa_estado", {})).structuredContent as { robo: Record<string, any> }).robo);

const sha = (t: string) => createHash("sha256").update(t).digest("hex");

describe("J1 e J2: o turno principal (conversa e agenda) tem acesso total, sem ler o WhatsApp", () => {
  it("ferramentas nativas, configurações do usuário e da pasta, sem pedir permissão, com os conectores do dono junto do servidor do WhatsApp", async () => {
    await cenario();
    const { fechar } = await conectarCliente(m!.ctx);
    try {
      const registradas = [...m!.ctx.ferramentas.keys()];
      for (const tipo of ["conversa", "agenda"] as const) {
        const args = argumentosDoTurno({ configMcp: "/x/mcp.json", registradas, tipo });
        assert.equal(valorDe(args, "--tools"), "default", `${tipo}: ferramentas nativas ligadas`);
        assert.equal(valorDe(args, "--setting-sources"), "user,project,local", `${tipo}: configurações do usuário e da pasta`);
        assert.equal(valorDe(args, "--permission-mode"), "bypassPermissions", `${tipo}: não pergunta nada`);
        assert.equal(valorDe(args, "--permission-prompts"), "none", `${tipo}: nada fica esperando resposta`);
        assert.ok(!args.includes("--strict-mcp-config"), `${tipo}: os conectores do dono entram junto com o servidor do WhatsApp`);
        assert.equal(valorDe(args, "--mcp-config"), "/x/mcp.json");
        assert.equal(valorDe(args, "--append-system-prompt"), INSTRUCOES_DO_PRINCIPAL);
        assert.ok(args.includes("-p") && args.includes("--no-session-persistence"));
        assert.equal(valorDe(args, "--output-format"), "stream-json", `${tipo}: acompanhado, para o andamento e o estado`);
        assert.ok(args.includes("--verbose"), "o stream-json do modo -p exige --verbose");
      }
    } finally {
      await fechar();
    }
  });

  it("do servidor do WhatsApp, o principal só recebe a lista da spec; nenhuma ferramenta que devolva texto de mensagem (teste com a lista do registro)", async () => {
    await cenario();
    const { fechar } = await conectarCliente(m!.ctx);
    try {
      const registradas = [...m!.ctx.ferramentas.keys()];
      // 0.26.0, ticket 04: + wa_modo_do_grupo e wa_entregar_resumo_de_insights (nenhuma devolve texto de mensagem).
      // 0.30.0, ticket 03: + wa_papel_no_grupo (o papel do dono num grupo; o texto é do dono, não de terceiros).
      assert.deepEqual([...FERRAMENTAS_DO_TURNO].sort(), ["wa_entregar_resumo_de_insights", "wa_modo_do_grupo", "wa_papel_no_grupo", "wa_perguntar_ao_leitor", "wa_preferencias_de_aviso", "wa_propor_mensagem", "wa_responder_ao_dono"]);
      // Tudo o que devolve texto de mensagem de outra pessoa (ou de resumo escrito a partir delas): listar, ler, buscar, grupos,
      // memória, mídia, transcrição, histórico, estado das conversas, rascunhos e a leitura do atendente, da sala e do leitor.
      const devolvemTexto = ["wa_listar_conversas", "wa_ler_conversa", "wa_buscar", "wa_listar_grupos", "wa_memoria", "wa_anotar", "wa_esquecer", "wa_marcar_resumo", "wa_abrir_midia", "wa_transcrever", "wa_buscar_historico", "wa_estado", "wa_atendente_conversa", "wa_atendente_memoria", "wa_sala_conversa", "wa_sala_memoria", "wa_leitor_conversa", "wa_como_eu_respondi", "wa_exemplos_do_meu_jeito", "wa_conferir_rascunho", "wa_edicoes_dos_rascunhos"];
      for (const nome of devolvemTexto) assert.ok(registradas.includes(nome), `${nome} existe no registro (a lista está em dia)`);
      for (const tipo of ["conversa", "agenda"] as const) {
        const args = argumentosDoTurno({ configMcp: "/x/mcp.json", registradas, tipo });
        const permitidas = listaDe(args, "--allowedTools");
        const negadas = listaDe(args, "--disallowedTools");
        assert.deepEqual(permitidas.sort(), [...FERRAMENTAS_DO_TURNO].map((n) => `mcp__wa__${n}`).sort(), `${tipo}: exatamente a lista`);
        for (const nome of devolvemTexto) {
          assert.ok(!permitidas.includes(`mcp__wa__${nome}`), `${tipo}: ${nome} não permitida`);
          assert.ok(negadas.includes(`mcp__wa__${nome}`), `${tipo}: ${nome} negada`);
        }
        // Toda ferramenta do registro fora da lista vai na lista de negadas.
        for (const nome of registradas) if (!FERRAMENTAS_DO_TURNO.includes(nome)) assert.ok(negadas.includes(`mcp__wa__${nome}`), `${tipo}: ${nome} negada`);
        for (const n of permitidas) assert.ok(!negadas.includes(n));
      }
    } finally {
      await fechar();
    }
  });

  it("o servidor recusa, ao turno principal, o que não está na lista (mesmo que o Claude Code deixasse passar); sem token (o dono no Desktop) continua lendo", async () => {
    await cenario();
    await comTurno({ tipo: "conversa" }, async (token) => {
      for (const [nome, args] of [["wa_listar_conversas", {}], ["wa_memoria", {}], ["wa_estado", {}]] as const) {
        const r = await chamarFerramenta(nome, args, token);
        assert.equal(r.isError, true, `${nome} recusada ao principal`);
        assert.ok(!JSON.stringify(r).includes("MENSAGEM SECRETA"), "nada de mensagem no que foi recusado");
      }
      const doDono = await chamarFerramenta("wa_listar_conversas", {});
      assert.equal(doDono.isError, undefined, "o dono no Desktop (sem token) lê como sempre");
      assert.match(JSON.stringify(doDono.structuredContent), /Ana/);
      // A lista da spec segue valendo para o principal.
      const preferencias = await chamarFerramenta("wa_preferencias_de_aviso", { acao: "ver" }, token);
      assert.equal(preferencias.isError, undefined, JSON.stringify(preferencias));
    });
  });

  it("WhatsApp pessoal configurado no Claude Code do dono, sob qualquer nome, é desligado no turno (no escopo de usuário, no do projeto e no .mcp.json da pasta)", () => {
    const casa = "/casa";
    const projeto = "/casa/brain";
    const arquivos: Record<string, unknown> = {
      "/casa/.claude.json": {
        mcpServers: {
          "zap-do-carlos": { command: "node", args: ["/Users/x/whatsapp-pessoal/server/index.mjs"] },
          github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] },
        },
        projects: { "/casa/brain": { mcpServers: { qualquer: { command: "node", env: { WA_DADOS_DIR: "/tmp/x" } } } }, "/outra": { mcpServers: { "zap-de-outra-pasta": { command: "x", args: ["whatsapp"] } } } },
      },
      "/casa/brain/.mcp.json": { mcpServers: { "Meu WhatsApp": { command: "x" }, banco: { command: "psql" }, wa: { command: "node", args: ["whatsapp-claude"] } } },
    };
    const ler = (c: string) => arquivos[c];
    assert.deepEqual(servidoresDoWhatsAppDoDono({ casa, pasta: projeto, nomeDoNosso: "wa", ler }), ["Meu_WhatsApp", "qualquer", "zap-do-carlos"], "pelo nome ou pelo que o servidor é; não o nosso (wa), nem outros conectores, nem o de outra pasta");
    assert.deepEqual(servidoresDoWhatsAppDoDono({ casa, pasta: "/sem/nada", nomeDoNosso: "wa", ler: () => undefined }), []);
  });

  it("o motor leva os servidores de WhatsApp do dono na lista de negadas do turno principal, e só nele", async () => {
    await cenario();
    // O Claude Code do dono, nesta máquina de teste (a casa é a pasta temporária), tem um WhatsApp pessoal com outro nome.
    writeFileSync(join(m!.dir, ".claude.json"), JSON.stringify({ mcpServers: { "zap-do-carlos": { command: "node", args: ["/x/whatsapp-pessoal/server/index.mjs"] }, github: { command: "npx" } } }));
    await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok oi" });
    const args = turnosVistos()[0]!.args;
    const negadas = listaDe(args, "--disallowedTools");
    assert.ok(negadas.includes("mcp__zap-do-carlos"), "o WhatsApp do dono, com o nome que ele tiver, fica negado inteiro");
    assert.ok(!negadas.includes("mcp__github"), "os outros conectores do dono ficam liberados");
  });
});

describe("J6: aviso, atendente, sala, leitor de grupos e leitor do dono seguem com os argumentos fechados da 0.23.0", () => {
  it("os argumentos são exatamente os de antes (texto das instruções conferido pelo resumo SHA-256 da 0.23.0)", async () => {
    await cenario();
    const { fechar } = await conectarCliente(m!.ctx);
    try {
      const registradas = [...m!.ctx.ferramentas.keys()];
      const instrucao: Record<string, string> = {
        // 0.27.0, revisão 06: a frase "com o cartão de confirmação" passou a "com o sim do dono no formulário do app" (o cartão
        // das mensagens saiu); só esse trecho mudou (o resumo de antes era e307c081…).
        aviso: "8a1676492b0939ac8ff619b5fc28972cd13ea1597522353ebbd88f1d1b5e8efd",
        // 0.28.0, ticket 01: atendente e leitor de grupos passam a receber o jeito do dono no pedido do turno; a frase do jeito mudou de
        // "consulte as ferramentas de jeito" para "siga o bloco do pedido; se precisar de mais, consulte" (antes f9c08dae… e f30d42ed…).
        atendente: "d3f75f25b6cd2be81845540020478ac75bff13e3aea8fb17cbd9773e1f23a507",
        sala: "c92e112b911111ee4d7440c010bd22b7fdd3e2c3afe284a4d7ddb1f108bedb31",
        // 0.30.0, ticket 02: a regra "só entra o que é dirigido ao dono" virou a regra do destino (cada linha traz o destino calculado pelo
        // servidor; anota só para_o_dono; sem_destinatario só com o papel do dono; nunca para_todos nem para_outra_pessoa). Antes 004e3852….
        // 0.30.0, ticket 03: a frase do sem_destinatario aponta o bloco "Papel do dono neste grupo" do pedido, escrito pelo próprio dono (é
        // dado do dono, não de terceiros). Antes fd1eeda2….
        leitor: "5343ab0c3dde62a8c3c515380545409a292e6d7584de9a4bc469f25aa4eba318",
        // 0.26.0, ticket 04: a instrução do leitor do dono ganhou o resumo dos grupos de insight (wa_novidades_dos_insights).
        leitor_do_dono: "bc6d5eaf6dca8e0f42fc51152f31612866c266537e78e3343bfd7b41c84fabd8",
      };
      const permitidas: Record<string, string[]> = {
        aviso: ["wa_estado", "wa_listar_conversas", "wa_ler_conversa", "wa_buscar", "wa_listar_grupos", "wa_memoria", "wa_anotar", "wa_esquecer", "wa_marcar_resumo", "wa_responder_ao_dono", "wa_preferencias_de_aviso"],
        atendente: ["wa_atendente_conversa", "wa_atendente_memoria"],
        sala: ["wa_sala_conversa", "wa_sala_memoria"],
        leitor: ["wa_leitor_conversa"],
        // 0.26.0, ticket 04: + a leitura das novidades dos grupos de insight (só leitura).
        leitor_do_dono: ["wa_listar_conversas", "wa_ler_conversa", "wa_buscar", "wa_listar_grupos", "wa_memoria", "wa_novidades_dos_insights"],
      };
      // 0.26.0: atendente, leitor de grupos e leitor do dono = o conjunto de antes + as de jeito (só leitura), e as instruções deles mudaram
      // (consultar o jeito antes de rascunhar). Aviso e sala: exatamente como antes.
      const JEITO = ["wa_meu_jeito", "wa_exemplos_do_meu_jeito", "wa_como_eu_respondi"];
      const comJeito = new Set(["atendente", "leitor", "leitor_do_dono"]);
      assert.deepEqual([...FERRAMENTAS_DO_AVISO], permitidas.aviso);
      assert.deepEqual([...FERRAMENTAS_DO_ATENDENTE], permitidas.atendente);
      assert.deepEqual([...FERRAMENTAS_DA_SALA], permitidas.sala);
      assert.deepEqual([...FERRAMENTAS_DO_LEITOR], permitidas.leitor);
      assert.deepEqual([...FERRAMENTAS_DO_LEITOR_DO_DONO], permitidas.leitor_do_dono);
      for (const tipo of ["aviso", "atendente", "sala", "leitor", "leitor_do_dono"] as const) {
        const args = argumentosDoTurno({ configMcp: "/x/mcp.json", registradas, tipo });
        const liberadas = comJeito.has(tipo) ? [...permitidas[tipo]!, ...JEITO] : permitidas[tipo]!;
        const esperado = [
          "-p", "--output-format", "json", "--mcp-config", "/x/mcp.json", "--strict-mcp-config", "--permission-mode", "dontAsk", "--no-session-persistence",
          "--append-system-prompt", args[args.indexOf("--append-system-prompt") + 1]!,
          "--setting-sources", "", "--tools", "", "--allowedTools", ...liberadas.map((n) => `mcp__wa__${n}`),
          "--disallowedTools", ...[...new Set(registradas)].filter((n) => !liberadas.includes(n)).sort().map((n) => `mcp__wa__${n}`),
        ];
        assert.deepEqual(args, esperado, `${tipo}: os argumentos fechados da 0.23.0 (com as de jeito, desde a 0.26.0)`);
        assert.equal(sha(args[args.indexOf("--append-system-prompt") + 1]!), instrucao[tipo], `${tipo}: as instruções são as de antes`);
      }
    } finally {
      await fechar();
    }
  });

  it("o motor, no aviso, sobe o Claude Code fechado, na pasta temporária (nunca na pasta do robô) e sem os servidores do dono", async () => {
    const robo = join(pasta, "brain");
    mkdirSync(robo);
    await cenario({ pastaDoRobo: robo });
    await m!.ctx.robo.rodar({ tipo: "aviso", instrucao: "MODO:ok aviso" });
    const v = turnosVistos()[0]!;
    assert.equal(valorDe(v.args, "--tools"), "");
    assert.equal(valorDe(v.args, "--setting-sources"), "");
    assert.match(v.cwd, /wa-turno-/, "o aviso roda na pasta temporária do turno, nunca na pasta do robô");
    assert.ok(v.args.includes("--strict-mcp-config"));
  });
});

describe("J1 e J6: prazo", () => {
  it("conversa: sem limite de tempo (o prazo curto não vale); agenda: 30 min (o prazo curto não vale); aviso: segue com o curto", async () => {
    assert.equal(PRAZO_DA_AGENDA_MS, 30 * 60_000);
    await cenario({ robo: { prazoMs: 300 } });
    const conversa = await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:demora oi" });
    assert.equal(conversa.ok, true, "o turno da conversa passou de 300 ms e seguiu");
    assert.equal(conversa.ok && conversa.duracao_ms >= 800, true);
    const agenda = await m!.ctx.robo.rodar({ tipo: "agenda", instrucao: "MODO:demora agenda" });
    assert.equal(agenda.ok, true, "a agenda tem 30 min, não o prazo curto");
    const aviso = await m!.ctx.robo.rodar({ tipo: "aviso", instrucao: "MODO:espera aviso" });
    assert.equal(aviso.ok, false);
    assert.equal(!aviso.ok && aviso.motivo, "prazo", "o aviso segue com o prazo curto");
  });

  it("agenda estoura no prazo dela", async () => {
    await cenario({ robo: { prazoDaAgendaMs: 300 } as never });
    const r = await m!.ctx.robo.rodar({ tipo: "agenda", instrucao: "MODO:espera agenda" });
    assert.equal(!r.ok && r.motivo, "prazo");
  });
});

describe("J12: Pasta do robô", () => {
  it("vazia: a pasta de usuário; preenchida e existente: o turno roda nela (e as regras do projeto dela estão lá); a agenda também", async () => {
    await cenario();
    await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok oi" });
    assert.equal(realpathSync(turnosVistos()[0]!.cwd), realpathSync(m!.dir), "vazia: a pasta de usuário (a casa)");
    await m!.fechar();
    rmSync(logFalso, { force: true });

    const robo = join(pasta, "brain");
    mkdirSync(robo);
    writeFileSync(join(robo, "CLAUDE.md"), "REGRAS DO CEREBRO");
    await cenario({ pastaDoRobo: robo });
    await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok oi" });
    await m!.ctx.robo.rodar({ tipo: "agenda", instrucao: "MODO:ok agenda" });
    const [conversa, agenda] = turnosVistos();
    assert.equal(realpathSync(conversa!.cwd), realpathSync(robo));
    assert.equal(realpathSync(agenda!.cwd), realpathSync(robo));
    assert.equal(conversa!.claudeMd, "REGRAS DO CEREBRO", "o Claude Code abre na pasta que tem as regras do projeto");
    assert.match(valorDe(conversa!.args, "--setting-sources")!, /project/, "e carrega as configurações do projeto");
    const estado = await estadoDoRobo();
    assert.deepEqual(estado.pasta_do_robo, { em_uso: robo, configurada: true });
    assert.deepEqual(aoDono(), [], "pasta boa: nenhum aviso");
  });

  it("pasta que não existe: pasta de usuário, motivo no estado e aviso uma vez por dia", async () => {
    const sumiu = join(pasta, "nao-existe");
    await cenario({ pastaDoRobo: sumiu });
    await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok um" });
    await m!.ctx.robo.rodar({ tipo: "agenda", instrucao: "MODO:ok dois" });
    for (const v of turnosVistos()) assert.equal(realpathSync(v.cwd), realpathSync(m!.dir), "roda na pasta de usuário");
    const estado = await estadoDoRobo();
    assert.deepEqual(estado.pasta_do_robo, { em_uso: m!.dir, configurada: true, motivo: "nao_existe" });
    const avisos = aoDono().filter((t) => /Pasta do robô/.test(t));
    assert.equal(avisos.length, 1, "um aviso no dia, mesmo com dois turnos");
    relogio += 24 * 60 * 60_000;
    await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok tres" });
    assert.equal(aoDono().filter((t) => /Pasta do robô/.test(t)).length, 2, "no dia seguinte, avisa de novo");
  });

  it("o que não é pasta (um arquivo) também cai na pasta de usuário, com o motivo certo", async () => {
    const arquivo = join(pasta, "arquivo.txt");
    writeFileSync(arquivo, "x");
    await cenario({ pastaDoRobo: arquivo });
    await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok um" });
    assert.equal(realpathSync(turnosVistos()[0]!.cwd), realpathSync(m!.dir));
    assert.equal((await estadoDoRobo()).pasta_do_robo.motivo, "nao_e_pasta");
  });

  it("o campo aceita ~ para a casa e recusa caminho relativo; vazio é a pasta de usuário", () => {
    const tipoDe = (c: string) => (c === "/casa/meu/cerebro" ? ("pasta" as const) : ("nada" as const));
    assert.deepEqual(resolverPastaDoRobo(undefined, { casa: "/casa", tipoDe }), { pasta: "/casa", configurada: false });
    assert.deepEqual(resolverPastaDoRobo("   ", { casa: "/casa", tipoDe }), { pasta: "/casa", configurada: false });
    assert.deepEqual(resolverPastaDoRobo("~/meu/cerebro", { casa: "/casa", tipoDe }), { pasta: "/casa/meu/cerebro", configurada: true });
    assert.deepEqual(resolverPastaDoRobo("meu/cerebro", { casa: "/casa", tipoDe }), { pasta: "/casa", configurada: true, motivo: "nao_e_pasta" });
    assert.deepEqual(resolverPastaDoRobo("/nao/tem", { casa: "/casa", tipoDe }), { pasta: "/casa", configurada: true, motivo: "nao_existe" });
  });

  it("o campo vira WA_PASTA_DO_ROBO na configuração; em branco (ou o texto cru do campo opcional) é vazio; está no manifest e no README", () => {
    assert.equal(lerConfig({ WA_PASTA_DO_ROBO: "  /x/y " }).pastaDoRobo, "/x/y");
    assert.equal(lerConfig({ WA_PASTA_DO_ROBO: "" }).pastaDoRobo, undefined);
    assert.equal(lerConfig({ WA_PASTA_DO_ROBO: "${user_config.WA_PASTA_DO_ROBO}" }).pastaDoRobo, undefined);
    assert.equal(lerConfig({}).pastaDoRobo, undefined);
    const manifest = JSON.parse(readFileSync(new URL("../mcpb/manifest.json", import.meta.url), "utf8")) as { user_config: Record<string, { title: string; required?: boolean }>; server: { mcp_config: { env: Record<string, string> } } };
    assert.equal(manifest.user_config.WA_PASTA_DO_ROBO?.title, "Pasta do robô");
    assert.equal(manifest.user_config.WA_PASTA_DO_ROBO?.required, false);
    assert.equal(manifest.server.mcp_config.env.WA_PASTA_DO_ROBO, "${user_config.WA_PASTA_DO_ROBO}");
    // 0.30.2: a referência detalhada saiu do README para docs/recursos.md; o texto ao dono é os dois juntos.
    const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8") + "\n" + readFileSync(new URL("../../docs/recursos.md", import.meta.url), "utf8");
    assert.match(readme, /Pasta do robô/);
  });
});

describe("J5 e J1: o estado durante o turno e o andamento", () => {
  it("o estado mostra acesso total, o prazo e a pasta em uso; durante o turno, o tempo e a última ação (sem conteúdo)", async () => {
    await cenario();
    const parado = await estadoDoRobo();
    assert.equal(parado.acesso_total, true);
    assert.deepEqual(parado.prazo, { conversa: "sem limite", agenda_min: 30, outros_min: 3 });
    assert.deepEqual(parado.pasta_do_robo, { em_uso: m!.dir, configurada: false });
    assert.equal(parado.turno_em_andamento, null);
    await comTurno({ tipo: "conversa", instrucao: "MODO:acao faça" }, async () => {
      await esperar(() => true);
      let durante: Record<string, any> = {};
      await esperar(() => {
        void estadoDoRobo().then((e) => (durante = e));
        return durante.turno_em_andamento?.ultima_acao !== undefined;
      });
      assert.equal(durante.turno_em_andamento.tipo, "conversa");
      assert.equal(typeof durante.turno_em_andamento.ha_ms, "number");
      assert.equal(durante.turno_em_andamento.ultima_acao, "rodando um comando");
      assert.ok(!JSON.stringify(durante).includes("SEGREDO-NO-ARQUIVO"), "o estado nunca leva o que o turno lê ou escreve");
    });
    assert.equal((await estadoDoRobo()).turno_em_andamento, null, "acabou o turno, acabou o andamento");
  });

  it("conversa: a cada 5 min, 'Ainda trabalhando: <ação>' em uma linha, sem conteúdo de arquivo; o turno segue e não conta como resposta", async () => {
    const rel = new RelogioFalso();
    await cenario({ robo: { temporizador: rel } as never });
    const turno = m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:acao faça" });
    await esperar(() => turnosVistos().length === 1 && rel.pendentes.length > 0);
    assert.deepEqual(rel.pendentes, [5 * 60_000], "o primeiro aviso é daqui a 5 min");
    // Espera a última ação chegar ao motor antes de o tempo passar.
    await esperar(() => m!.ctx.robo.turnoEmAndamento?.ultima_acao !== undefined);
    rel.avancar(5 * 60_000);
    await esperar(() => aoDono().length === 1);
    assert.deepEqual(aoDono(), ["Ainda trabalhando: rodando um comando"]);
    rel.avancar(5 * 60_000);
    await esperar(() => aoDono().length === 2);
    for (const t of aoDono()) {
      assert.ok(!t.includes("SEGREDO") && !t.includes("/segredo"), "sem conteúdo de arquivo ou de mensagem");
      assert.ok(!t.includes("\n"), "uma linha");
    }
    assert.equal(m!.ctx.robo.mensagensNoTurno, 0, "o andamento não entra no teto de mensagens do turno");
    writeFileSync(libera, "x");
    const r = await turno;
    assert.equal(r.ok, true);
    assert.equal(r.respostas_ao_dono, 0, "o andamento não é resposta do turno");
    assert.deepEqual(rel.pendentes, [], "acabou o turno, acabou o aviso");
    rel.avancar(30 * 60_000);
    await pausa(50);
    assert.equal(aoDono().length, 2, "nada de aviso depois do fim");
  });

  it("agenda não manda andamento; 'pare' no meio de um turno de conversa também acaba com os avisos", async () => {
    const rel = new RelogioFalso();
    await cenario({ robo: { temporizador: rel } as never });
    const agenda = m!.ctx.robo.rodar({ tipo: "agenda", instrucao: "MODO:acao agenda" });
    await esperar(() => turnosVistos().length === 1);
    assert.deepEqual(rel.pendentes, [], "agenda: nenhum aviso agendado");
    rel.avancar(31 * 60_000);
    await pausa(50);
    assert.deepEqual(aoDono(), []);
    writeFileSync(libera, "x");
    await agenda;
    rmSync(libera, { force: true });

    const conversa = m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:acao conversa" });
    await esperar(() => turnosVistos().length === 2 && rel.pendentes.length === 1);
    m!.ctx.robo.interromper();
    const r = await conversa;
    assert.equal(!r.ok && r.motivo, "interrompido");
    assert.deepEqual(rel.pendentes, [], "'pare' tira o aviso agendado");
    rel.avancar(10 * 60_000);
    await pausa(50);
    assert.deepEqual(aoDono(), []);
  });
});

describe("J7: atualizar com o robô ligado", () => {
  it("o robô fica desligado depois de atualizar, com um aviso de acesso total (uma vez); o formulário de ligar fala de acesso total e, depois do sim, vale", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wa-atu-"));
    try {
      // Antes da 0.24.0: o robô ligado pelo cartão antigo.
      const velho = await montar({ dir, caminhoDoClaude: falso });
      await conectar(velho);
      (await velho.ctx.nucleo()).banco.definirRobo(true, Date.now() - 60_000);
      await velho.fechar();

      // Depois de atualizar: a partida desliga e avisa.
      m = await montar({ dir, pareada: false, caminhoDoClaude: falso, robo: { servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] } } });
      s = await conectar(m);
      await assentar(m);
      await esperar(() => aoDono().length > 0);
      assert.equal((await banco()).roboLigado(), false, "desligado depois de atualizar");
      const aviso = aoDono()[0]!;
      assert.match(aviso, /acesso total/i);
      assert.match(aviso, /ligar/i, "diz como ligar de novo");
      assert.equal(aoDono().length, 1);
      const turnosAntes = turnosVistos().length;
      assert.equal((await m.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok oi" })).ok, false, "robô desligado não roda turno");
      assert.equal(turnosVistos().length, turnosAntes);
      await m.fechar();

      // Reiniciar de novo não avisa de novo.
      m = await montar({ dir, pareada: false, caminhoDoClaude: falso });
      s = await conectar(m);
      await assentar(m);
      await pausa(100);
      assert.equal(aoDono().length, 0, "o aviso já foi dado");

      // O cartão de ligar fala de acesso total.
      const { cliente, fechar } = await conectarCliente(m.ctx);
      try {
        const previa = await chamarCru(cliente, "wa_robo", { ligar: true });
        const cartao = JSON.stringify(previa);
        assert.match(cartao, /acesso total/i);
        assert.match(cartao, /sem limite/i, "o prazo da conversa");
        await clicar(cliente, previa);
        assert.equal((await banco()).roboLigado(), true, "com o clique, ligado");
        void pedidoDa;
        void textoDe;
        void chamar;
      } finally {
        await fechar();
      }
      await m.fechar();

      // Ligado pelo cartão novo: reiniciar não desliga.
      m = await montar({ dir, pareada: false, caminhoDoClaude: falso });
      s = await conectar(m);
      await assentar(m);
      await pausa(100);
      assert.equal((await banco()).roboLigado(), true, "ligado com o cartão de acesso total, segue ligado");
      assert.equal(aoDono().length, 0);
    } finally {
      await m?.fechar();
      m = undefined;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("quem nunca ligou o robô não recebe aviso nenhum", async () => {
    await cenario({ ligado: false });
    await pausa(100);
    assert.deepEqual(aoDono(), []);
  });
});
