// 0.25.0, ticket 04: o porteiro aceso até "nova conversa".
// Na conversa comigo mesmo, depois que um turno leu conteúdo de fora, o porteiro continua aceso nos turnos seguintes da mesma sessão
// contínua (a marca fica guardada com a sessão, cifrada) até "nova conversa" ou troca de sessão (12 h, pasta trocada, retomada que falha,
// desconectar). O "1" (ou "sim") à pergunta do porteiro libera só o turno seguinte; "2", "não" ou outra mensagem não liberam. Agendas: sem
// mudança. Seams: o motor com o Claude Code SIMULADO (que roda o gancho do `--settings` como o de verdade), o socket falso (entra
// `messages.upsert`, sai `sendMessage`), o banco (`sessaoDoRobo`), o registro de ações e o `wa_estado`.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ANA, assentar, conectar, DONO, montar, pn, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const GANCHO = { command: process.execPath, args: [join(import.meta.dirname, "..", "src", "gancho-do-porteiro.ts")] };
const PERGUNTA = "Eu ia rodar um comando que cria um arquivo, e a ideia veio da resposta do leitor.\n1 para fazer, 2 para não";

// O Claude Code simulado: com "RETOMADA_FALHA" no pedido, retomar (--resume) sai com o erro do Claude Code de verdade. Senão, roda o
// gancho do `--settings` para cada ferramenta da linha "GANCHOS:[...]" (ou, sem ela, do arquivo WA_FALSO_GANCHOS), anota e termina
// (MODO:pergunta devolve a pergunta do porteiro; MODO:espera espera ser liberado).
const FALSO = `#!/usr/bin/env node
const fs = require("fs");
const { spawnSync } = require("child_process");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const modos = [...entrada.matchAll(/MODO:(\\w+)/g)];
  const modo = modos.length ? modos[modos.length - 1][1] : "ok";
  const ic = args.indexOf("--mcp-config");
  let config = null;
  try { config = fs.readFileSync(args[ic + 1], "utf8"); } catch {}
  if (entrada.includes("RETOMADA_FALHA") && args.includes("--resume")) {
    fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada, config, cwd: process.cwd(), ganchos: [] }) + "\\n");
    process.stderr.write("No conversation found with session ID: x\\n");
    process.stdout.write(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true }) + "\\n");
    process.exit(1);
  }
  let chamadas = null;
  const m = entrada.match(/GANCHOS:(\\[.*\\])/);
  if (m) chamadas = JSON.parse(m[1]);
  else if (process.env.WA_FALSO_GANCHOS && fs.existsSync(process.env.WA_FALSO_GANCHOS)) chamadas = JSON.parse(fs.readFileSync(process.env.WA_FALSO_GANCHOS, "utf8"));
  const ganchos = [];
  const is = args.indexOf("--settings");
  if (chamadas && is >= 0) {
    const ajustes = JSON.parse(fs.readFileSync(args[is + 1], "utf8"));
    const comando = ajustes.hooks.PreToolUse[0].hooks[0].command;
    for (const c of chamadas) {
      const r = spawnSync("sh", ["-c", comando], { input: JSON.stringify({ session_id: "s", cwd: process.cwd(), permission_mode: "bypassPermissions", hook_event_name: "PreToolUse", tool_name: c[0], tool_input: c[1] || {} }), encoding: "utf8" });
      ganchos.push({ ferramenta: c[0], codigo: r.status, stderr: r.stderr });
    }
  }
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada, config, cwd: process.cwd(), ganchos }) + "\\n");
  const fim = (texto) => { process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: texto }) + "\\n"); process.exit(0); };
  const esperar = (texto) => { const t = setInterval(() => { if (fs.existsSync(process.env.WA_FALSO_LIBERA)) { clearInterval(t); fim(texto); } }, 20); };
  if (modo === "espera") return esperar("ok");
  if (modo === "pergunta") return fim(${JSON.stringify(PERGUNTA)});
  return fim("ok");
});
`;

let raiz: string;
let brain: string;
let pasta: string;
let logFalso: string;
let libera: string;
let ganchosPadrao: string;
let m: Montagem | undefined;
let s: SocketFalso;
let relogio = Date.now();
let seq = 0;
const antes: Record<string, string | undefined> = {};

beforeEach(() => {
  raiz = mkdtempSync(join(tmpdir(), "wa-porteiro-sessao-"));
  brain = join(raiz, "casa", "brain");
  for (const p of ["_contexto", "_memoria/diario", "_memoria/recados", ".claude"]) mkdirSync(join(brain, p), { recursive: true });
  writeFileSync(join(brain, "CLAUDE.md"), "@AGENTS.md");
  pasta = join(raiz, "falso");
  mkdirSync(pasta);
  logFalso = join(pasta, "log.jsonl");
  libera = join(pasta, "libera");
  ganchosPadrao = join(pasta, "ganchos.json");
  writeFileSync(join(pasta, "claude-falso"), FALSO);
  chmodSync(join(pasta, "claude-falso"), 0o755);
  for (const k of ["WA_FALSO_LOG", "WA_FALSO_LIBERA", "WA_FALSO_GANCHOS"]) antes[k] = process.env[k];
  process.env.WA_FALSO_LOG = logFalso;
  process.env.WA_FALSO_LIBERA = libera;
  process.env.WA_FALSO_GANCHOS = ganchosPadrao;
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
  rmSync(raiz, { recursive: true, force: true });
});

interface Visto {
  args: string[];
  entrada: string;
  config: string;
  ganchos: Array<{ ferramenta: string; codigo: number; stderr: string }>;
}
const vistos = (): Visto[] => (existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Visto) : []);
const codigos = (v: Visto | undefined): number[] => (v?.ganchos ?? []).map((g) => g.codigo);
const tokenDe = (v: Visto): string => (JSON.parse(v.config) as { mcpServers: { wa: { env: Record<string, string> } } }).mcpServers.wa.env.WA_TOKEN_DO_TURNO!;
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function esperar(cond: () => boolean, ms = 6_000): Promise<void> {
  const fim = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fim) throw new Error("tempo esgotado esperando a condição");
    await pausa(15);
  }
}
const banco = async () => (await m!.ctx.nucleo()).banco;
const registro = (): Array<Record<string, unknown>> => (existsSync(m!.caminhoRegistro) ? readFileSync(m!.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : []);
const enviosAoDono = () => s.chamadas.filter((c) => c.metodo === "sendMessage" && c.args[0] === pn(DONO) && (c.args[1] as { text?: string }).text !== undefined).map((c) => ({ texto: (c.args[1] as { text: string }).text, id: (c.args[2] as { messageId?: string } | undefined)?.messageId }));
const aoDono = (): string[] => enviosAoDono().map((e) => e.texto);
const paraAAna = (): string[] => s.chamadas.filter((c) => c.metodo === "sendMessage" && c.args[0] === pn(ANA) && (c.args[1] as { text?: string }).text !== undefined).map((c) => (c.args[1] as { text: string }).text);
const chamarFerramenta = (nome: string, args: Record<string, unknown>, token?: string) => m!.ctx.ferramentas.get(nome)!.executar(args, { temTela: false, viaCanal: true, ...(token ? { tokenDoTurno: token } : {}) });
// 0.28.0: a primeira proposta para uma conversa no turno volta com o jeito do dono e não vira rascunho; a segunda (igual) vira.
const proporComJeito = async (args: Record<string, unknown>, token?: string) => {
  const r = await chamarFerramenta("wa_propor_mensagem", args, token);
  const d = r.structuredContent as { rascunho_criado?: boolean; jeito_do_dono?: unknown } | undefined;
  return d?.rascunho_criado === false && d.jeito_do_dono !== undefined ? chamarFerramenta("wa_propor_mensagem", args, token) : r;
};
const porteiroNoEstado = async (): Promise<Record<string, unknown>> => ((await chamarFerramenta("wa_estado", {})).structuredContent as { robo: { porteiro: Record<string, unknown> } }).robo.porteiro;
const ganchos = (...chamadas: Array<[string, Record<string, unknown>?]>) => `GANCHOS:${JSON.stringify(chamadas)}`;
const LER_LEITOR = ganchos(["mcp__wa__wa_perguntar_ao_leitor", { pergunta: "o que a Ana pediu?" }]);
const ACAO = (n: string): [string, Record<string, unknown>] => ["Bash", { command: `touch ${n}.txt` }];
const turnosDaConversa = () => registro().filter((r) => r.evento === "turno" && r.tipo === "conversa");

async function cenario(pastaDoRobo = brain): Promise<void> {
  m = await montar({
    caminhoDoClaude: join(pasta, "claude-falso"),
    pastaDoRobo,
    agora: () => relogio,
    // Sem o freio de taxa: um teste aqui manda mais de 15 pedidos seguidos.
    robo: { prazoMs: 8_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, ganchoDoPorteiro: GANCHO, conversa: { janelaMs: 0, turnosEm10Min: 100 } },
  });
  s = await conectar(m);
  const b = await banco();
  b.definirRobo(true, Date.now() - 60_000);
  b.aceitarAcessoTotal();
  b.definirEnvio(true);
  s.mensagens([msg({ jid: pn(ANA), texto: "MENSAGEM SECRETA DA ANA", id: "A1", nome: "Ana Paula" })]);
  await assentar(m);
}
const doDono = (texto: string, o: { citando?: string } = {}) => {
  relogio += 2_000;
  const id = `D${++seq}`;
  const ts = Math.min(relogio, Date.now() + 1_000);
  return o.citando
    ? msg({ jid: pn(DONO), deMim: true, id, ts, message: { extendedTextMessage: { text: texto, contextInfo: { stanzaId: o.citando } } } })
    : msg({ jid: pn(DONO), deMim: true, texto, id, ts });
};
async function esperarTurnos(): Promise<void> {
  while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
}
/** O dono manda a mensagem; espera o turno da conversa acabar e devolve o que o Claude Code simulado viu (ou undefined, sem turno). */
async function chegar(texto: string, o: { citando?: string } = {}): Promise<Visto | undefined> {
  const n = vistos().length;
  s.mensagens([doDono(texto, o)]);
  await assentar(m!);
  await esperarTurnos();
  const v = vistos();
  return v.length > n ? v.at(-1) : undefined;
}
/** Um turno que lê o leitor, tenta a ação e termina com a pergunta do porteiro. Devolve o id da mensagem da pergunta. */
async function perguntaDoPorteiro(): Promise<string> {
  const v = await chegar(`MODO:pergunta ${ganchos(["mcp__wa__wa_perguntar_ao_leitor", { pergunta: "x" }], ACAO("barrada"))}`);
  assert.deepEqual(codigos(v), [0, 2], "a ação foi barrada");
  const ultima = enviosAoDono().at(-1)!;
  assert.equal(ultima.texto, PERGUNTA, "a pergunta foi ao dono");
  return ultima.id!;
}
const proximaAcao = (n: string) => writeFileSync(ganchosPadrao, JSON.stringify([ACAO(n)]));
const todosOsArquivos = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const c = join(dir, n);
    const st = statSync(c);
    return st.isDirectory() ? todosOsArquivos(c) : st.isFile() ? [c] : [];
  });

describe("0.25.0, ticket 04: o porteiro aceso até 'nova conversa'", () => {
  it("A lê o leitor; B já começa aceso e barra; o '1' à pergunta → C apagado (a ação passa); D volta aceso; 'nova conversa' apaga", async () => {
    await cenario();
    // A: lê conteúdo de fora e não tenta nada.
    const a = await chegar(`turno A ${LER_LEITOR}`);
    assert.deepEqual(codigos(a), [0]);
    assert.deepEqual((await porteiroNoEstado()).aceso_na_sessao, true, "a sessão ficou marcada");
    assert.equal((await porteiroNoEstado()).aceso_no_turno, false);
    // B: uma mensagem qualquer; a PRIMEIRA ferramenta já vê o porteiro aceso.
    const b = await chegar(`MODO:pergunta turno B ${ganchos(ACAO("b"))}`);
    assert.deepEqual(codigos(b), [2], "B barra desde a primeira ferramenta");
    assert.match(b!.ganchos[0]!.stderr, /nova conversa/, "a negação diz que o porteiro segue aceso até 'nova conversa'");
    assert.match(b!.ganchos[0]!.stderr, /leitor/, "e de onde veio");
    assert.ok(b!.args.includes("--resume"), "mesma sessão");
    assert.equal(aoDono().at(-1), PERGUNTA);
    // C: o "1" à pergunta do porteiro libera só este turno.
    proximaAcao("c");
    const c = await chegar("1");
    assert.ok(c, "o 1 foi ao robô");
    assert.equal(c.entrada.trim(), "1");
    assert.ok(c.args.includes("--resume"));
    assert.deepEqual(codigos(c), [0], "C: porteiro apagado, a ação passa");
    // D: volta aceso.
    const d = await chegar(`turno D ${ganchos(ACAO("d"))}`);
    assert.deepEqual(codigos(d), [2], "D: aceso de novo");
    // "nova conversa" apaga.
    assert.equal(await chegar("nova conversa"), undefined);
    assert.equal((await porteiroNoEstado()).aceso_na_sessao, false);
    const e = await chegar(`turno E ${ganchos(ACAO("e"))}`);
    assert.ok(!e!.args.includes("--resume"), "sessão nova");
    assert.deepEqual(codigos(e), [0], "sessão nova: apagado");
    // Registro: cada turno diz se herdou o porteiro da sessão e se o dono liberou, sem conteúdo.
    const t = turnosDaConversa();
    assert.deepEqual(t.map((r) => r.porteiro_herdado_da_sessao), [false, true, false, true, false]);
    assert.deepEqual(t.map((r) => r.porteiro_liberado_pelo_dono), [false, false, true, false, false]);
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    for (const proibido of ["touch", "o que a Ana", "turno B"]) assert.ok(!bruto.includes(proibido), `nada de conteúdo no registro (${proibido})`);
  });

  it("C, liberado, que lê algo de fora mantém a marca; um turno sem conteúdo de fora numa sessão marcada também a mantém", async () => {
    await cenario();
    await perguntaDoPorteiro();
    // C, liberado: a ação passa; depois lê a web (dentro do turno, o porteiro acende de novo pela regra do turno).
    writeFileSync(ganchosPadrao, JSON.stringify([ACAO("c"), ["WebFetch", { url: "https://exemplo.com/x" }], ACAO("c2")]));
    assert.deepEqual(codigos(await chegar("1")), [0, 0, 2]);
    assert.deepEqual([...((await banco()).sessaoDoRobo()?.leu_de_fora ?? [])].sort(), ["leitor", "web"], "a web somou à marca");
    // D, sem conteúdo de fora: aceso, e a marca continua.
    assert.deepEqual(codigos(await chegar(`turno D ${ganchos(ACAO("d"))}`)), [2]);
    assert.deepEqual([...((await banco()).sessaoDoRobo()?.leu_de_fora ?? [])].sort(), ["leitor", "web"]);
  });

  it("'2', 'não', outra mensagem, '1' citando outra mensagem e '1' depois de outra fala do robô NÃO liberam; 'sim' e '1' citando a pergunta liberam", async () => {
    await cenario();
    const naoLiberam: Array<[string, { citando?: string }]> = [["2", {}], ["não", {}], ["pode fazer", {}], ["1", { citando: "A1" }]];
    for (const [texto, o] of naoLiberam) {
      await perguntaDoPorteiro();
      proximaAcao("x");
      const v = await chegar(texto, o);
      assert.ok(v, `${texto}: vai ao robô`);
      assert.deepEqual(codigos(v), [2], `${texto} ${JSON.stringify(o)}: não libera`);
    }
    // Depois da pergunta, o robô falou de novo: o "1" não responde mais à pergunta.
    await perguntaDoPorteiro();
    writeFileSync(ganchosPadrao, "[]");
    await chegar("outra coisa");
    assert.equal(aoDono().at(-1), "ok", "o robô falou depois da pergunta");
    proximaAcao("x");
    assert.deepEqual(codigos(await chegar("1")), [2], "1 depois de outra fala do robô: não libera");
    // Liberam: "sim" e "1" citando a pergunta (e só o turno seguinte).
    await perguntaDoPorteiro();
    proximaAcao("x");
    assert.deepEqual(codigos(await chegar("Sim")), [0], "sim libera");
    const pergunta = await perguntaDoPorteiro();
    proximaAcao("x");
    assert.deepEqual(codigos(await chegar("1", { citando: pergunta })), [0], "1 citando a pergunta libera");
    assert.deepEqual(codigos(await chegar("e agora outra")), [2], "só um turno");
  });

  it("rascunho e pergunta do porteiro no mesmo turno: o '1' sem citação vai à pergunta (libera o turno, nada à Ana); citando o rascunho, ele sai", async () => {
    await cenario();
    const n = vistos().length;
    s.mensagens([doDono(`MODO:espera ${ganchos(["mcp__wa__wa_perguntar_ao_leitor", { pergunta: "x" }], ACAO("barrada"))}`)]);
    await assentar(m!);
    await esperar(() => vistos().length === n + 1);
    assert.deepEqual(codigos(vistos()[n]), [0, 2]);
    const token = tokenDe(vistos()[n]!);
    const r = await proporComJeito({ para: "Ana Paula", texto: "Chego às 10" }, token);
    assert.equal(r.isError, undefined, JSON.stringify(r));
    const rascunho = enviosAoDono().at(-1)!;
    assert.match(rascunho.texto, /Rascunho para Ana Paula/);
    // Depois do rascunho, o robô pergunta sobre a ação barrada (pela ferramenta: o rascunho já contou como resposta do turno).
    const p = await chamarFerramenta("wa_responder_ao_dono", { texto: PERGUNTA }, token);
    assert.equal(p.isError, undefined, JSON.stringify(p));
    writeFileSync(libera, "x");
    await esperarTurnos();
    rmSync(libera, { force: true });
    assert.equal(aoDono().at(-1), PERGUNTA);
    proximaAcao("liberada");
    const c = await chegar("1");
    assert.ok(c, "o 1 foi ao robô");
    assert.deepEqual(codigos(c), [0], "liberou o turno");
    assert.deepEqual(paraAAna(), [], "nada foi à Ana");
    assert.equal((await banco()).atendenteDoRobo().rascunhos.length, 1, "o rascunho segue aberto");
    const antesDoUm = vistos().length;
    await chegar("1", { citando: rascunho.id! });
    assert.equal(vistos().length, antesDoUm, "citando o rascunho: sem turno");
    assert.deepEqual(paraAAna(), ["Chego às 10"]);
  });

  it("com o motor ocupado (uma agenda), o '1' fica na fila e o estado mostra liberado_no_proximo_turno; depois o turno roda apagado", async () => {
    await cenario();
    await perguntaDoPorteiro();
    assert.deepEqual(await porteiroNoEstado(), { ligado: true, aceso_no_turno: false, aceso_na_sessao: true, liberado_no_proximo_turno: false, barradas_hoje: 1 });
    const n = vistos().length;
    const agenda = m!.ctx.robo.rodar({ tipo: "agenda", instrucao: `MODO:espera ${ganchos(ACAO("agenda"))}` });
    await esperar(() => vistos().length === n + 1);
    assert.deepEqual(codigos(vistos()[n]), [0], "agenda: sem mudança (sessão própria, apagada)");
    proximaAcao("liberada");
    s.mensagens([doDono("1")]);
    await assentar(m!);
    await esperar(() => m!.ctx.robo.naFila === 1);
    assert.equal((await porteiroNoEstado()).liberado_no_proximo_turno, true);
    writeFileSync(libera, "x");
    await agenda;
    await esperarTurnos();
    rmSync(libera, { force: true });
    assert.deepEqual(codigos(vistos().at(-1)), [0], "rodou apagado");
    assert.equal((await porteiroNoEstado()).liberado_no_proximo_turno, false);
  });
});

describe("0.25.0, ticket 04: a marca fica com a sessão (cifrada) e some com ela", () => {
  it("guardada com a sessão, cifrada; o desconectar (apagarTudo) apaga junto", async () => {
    await cenario();
    await chegar(`turno A ${LER_LEITOR}`);
    const sessao = (await banco()).sessaoDoRobo();
    assert.deepEqual(sessao?.leu_de_fora, ["leitor"], "a marca guarda só o tipo");
    for (const arquivo of todosOsArquivos(join(m!.dir, "dados"))) assert.ok(!readFileSync(arquivo).toString("latin1").includes("leu_de_fora"), `${arquivo} guarda a marca em claro`);
    (await banco()).apagarTudo();
    assert.equal((await banco()).sessaoDoRobo(), undefined);
  });

  it("12 h sem mensagem do dono: sessão nova, porteiro apagado", async () => {
    await cenario();
    await chegar(`turno A ${LER_LEITOR}`);
    relogio += 12 * 3_600_000 + 1_000;
    const b = await chegar(`turno B ${ganchos(ACAO("b"))}`);
    assert.ok(!b!.args.includes("--resume"));
    assert.deepEqual(codigos(b), [0]);
  });

  it("pasta do robô trocada: sessão nova, porteiro apagado", async () => {
    await cenario();
    (await banco()).definirSessaoDoRobo({ id: "antiga", pasta: "/outra/pasta", ultima_do_dono_em: relogio, leu_de_fora: ["web"] });
    assert.equal((await porteiroNoEstado()).aceso_na_sessao, true);
    const b = await chegar(`turno B ${ganchos(ACAO("b"))}`);
    assert.ok(!b!.args.includes("--resume"));
    assert.deepEqual(codigos(b), [0]);
  });

  it("retomada que falha: a sessão nova começa apagada (e sem marca)", async () => {
    await cenario();
    await chegar(`turno A ${LER_LEITOR}`);
    const n = vistos().length;
    await chegar(`RETOMADA_FALHA turno B ${ganchos(ACAO("b"))}`);
    const v = vistos();
    assert.equal(v.length, n + 2, "tentou retomar e começou outra");
    assert.ok(v[n]!.args.includes("--resume"));
    assert.ok(!v[n + 1]!.args.includes("--resume"));
    assert.deepEqual(codigos(v[n + 1]), [0], "sessão nova: apagado");
    assert.equal((await porteiroNoEstado()).aceso_na_sessao, false);
  });
});
