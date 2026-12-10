// 0.25.1, ticket 05: o "1" logo depois do rascunho vale para ele.
// Defeito do primeiro uso real (04/12, 12h05): com 3 rascunhos do leitor de grupos abertos (de horas antes) e o rascunho proposto para a
// Bia como última mensagem do robô, o "1" do dono foi recusado ("Tenho 4 rascunhos abertos..."), duas vezes.
// Regra nova: "1"/"2" sem citação vale para o rascunho que é a última mensagem do robô na conversa comigo mesmo (proposto pelo robô, do
// atendente ou do leitor de grupos), mesmo com outros abertos. Se depois dele o robô falou outra coisa, vale a 0.24.0 (vai ao robô; o
// rascunho segue aberto; citando, vale o citado). Última mensagem que não é rascunho, com 2+ abertos: nada é enviado (proteção da M3).
// Rascunhos esquecidos: o rascunho novo termina com "(há mais N rascunhos abertos; 'rascunhos' lista todos)" quando há outros abertos há
// mais de 1 h; "rascunhos" lista os abertos sem enviar nada e sem turno do modelo.
// Seams: o socket falso (entra `messages.upsert`, sai `sendMessage`), o Claude Code SIMULADO (roda o gancho do porteiro como o de
// verdade), a ferramenta wa_propor_mensagem e wa_responder_ao_dono com o token do turno, a entrega do leitor (`ctx.leitor.entregarProxima`)
// e o banco (rascunhos abertos).

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { INSTRUCOES_DO_PRINCIPAL } from "../src/robo.ts";
import { ANA, assentar, conectar, DONO, GRUPO, montar, pn, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const GANCHO = { command: process.execPath, args: [join(import.meta.dirname, "..", "src", "gancho-do-porteiro.ts")] };
const PERGUNTA = "Qual caminho você prefere?\n1) Rápido\n2) Completo";
const PERGUNTA_DO_PORTEIRO = "Eu ia rodar um comando que cria um arquivo, e a ideia veio da resposta do leitor.\n1 para fazer, 2 para não";

// O Claude Code simulado: roda o gancho do `--settings` para cada ferramenta da linha "GANCHOS:[...]", anota e termina
// (MODO:pergunta devolve uma pergunta numerada; MODO:espera espera ser liberado e termina com "ok", que não vai ao dono se o turno já respondeu).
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
  let chamadas = null;
  const m = entrada.match(/GANCHOS:(\\[.*\\])/);
  if (m) chamadas = JSON.parse(m[1]);
  else if (fs.existsSync(process.env.WA_FALSO_GANCHOS)) chamadas = JSON.parse(fs.readFileSync(process.env.WA_FALSO_GANCHOS, "utf8"));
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
  if (modo === "espera") { const t = setInterval(() => { if (fs.existsSync(process.env.WA_FALSO_LIBERA)) { clearInterval(t); fim("ok"); } }, 20); return; }
  if (modo === "pergunta") return fim(${JSON.stringify(PERGUNTA)});
  return fim("resposta do falso");
});
`;

const MIN = 60_000;
const HORA = 60 * MIN;
const TEXTO_DA_BIA = "Bia, o voo da minha mãe chega às 18h40 em Guarulhos, terminal 2. Você consegue pegá-la?";

let raiz: string;
let brain: string;
let logFalso: string;
let libera: string;
let m: Montagem | undefined;
let s: SocketFalso;
let relogio = Date.now();
let seq = 0;
const antes: Record<string, string | undefined> = {};

beforeEach(() => {
  raiz = mkdtempSync(join(tmpdir(), "wa-um-depois-"));
  brain = join(raiz, "casa", "brain");
  for (const p of ["_contexto", "_memoria/diario", "_memoria/recados", ".claude"]) mkdirSync(join(brain, p), { recursive: true });
  writeFileSync(join(brain, "CLAUDE.md"), "@AGENTS.md");
  logFalso = join(raiz, "log.jsonl");
  libera = join(raiz, "libera");
  writeFileSync(join(raiz, "claude-falso"), FALSO);
  chmodSync(join(raiz, "claude-falso"), 0o755);
  for (const k of ["WA_FALSO_LOG", "WA_FALSO_LIBERA", "WA_FALSO_GANCHOS"]) antes[k] = process.env[k];
  process.env.WA_FALSO_GANCHOS = join(raiz, "ganchos.json");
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
  rmSync(raiz, { recursive: true, force: true });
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
const banco = async () => (await m!.ctx.nucleo()).banco;
const textosPara = (jid: string) => s.chamadas.filter((c) => c.metodo === "sendMessage" && c.args[0] === jid && (c.args[1] as { text?: string }).text !== undefined).map((c) => ({ texto: (c.args[1] as { text: string }).text, id: (c.args[2] as { messageId?: string } | undefined)?.messageId }));
const enviosAoDono = () => textosPara(pn(DONO));
const aoDono = (): string[] => enviosAoDono().map((e) => e.texto);
const paraABia = (): string[] => textosPara(pn(ANA)).map((e) => e.texto);
const noGrupo = (): string[] => textosPara(GRUPO).map((e) => e.texto);
const abertos = async () => (await banco()).atendenteDoRobo().rascunhos;
const chamarFerramenta = (nome: string, args: Record<string, unknown>, token?: string) => m!.ctx.ferramentas.get(nome)!.executar(args, { temTela: false, viaCanal: true, ...(token ? { tokenDoTurno: token } : {}) });
// 0.28.0: a primeira proposta para uma conversa no turno volta com o jeito do dono e não vira rascunho; a segunda (igual) vira.
const proporComJeito = async (args: Record<string, unknown>, token?: string) => {
  const r = await chamarFerramenta("wa_propor_mensagem", args, token);
  const d = r.structuredContent as { rascunho_criado?: boolean; jeito_do_dono?: unknown } | undefined;
  return d?.rascunho_criado === false && d.jeito_do_dono !== undefined ? chamarFerramenta("wa_propor_mensagem", args, token) : r;
};
const ganchos = (...chamadas: Array<[string, Record<string, unknown>?]>) => `GANCHOS:${JSON.stringify(chamadas)}`;
const codigos = (v: Visto | undefined): number[] => (v?.ganchos ?? []).map((g) => g.codigo);

async function cenario(): Promise<void> {
  m = await montar({
    caminhoDoClaude: join(raiz, "claude-falso"),
    pastaDoRobo: brain,
    agora: () => relogio,
    robo: { prazoMs: 8_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, ganchoDoPorteiro: GANCHO, conversa: { janelaMs: 0, turnosEm10Min: 100 } },
  });
  // 0.26.0, ticket 04: o dono é admin do grupo, então ele é de trabalho (os rascunhos do leitor saem como antes).
  s = await conectar(m, { grupos: { [GRUPO]: { id: GRUPO, subject: "Time", size: 3, participants: [{ id: pn(DONO), admin: "admin" }] } } });
  const b = await banco();
  b.permitirGrupo(GRUPO);
  b.definirRobo(true, Date.now() - 60_000);
  b.aceitarAcessoTotal();
  b.definirEnvio(true);
  s.mensagens([msg({ jid: pn(ANA), texto: "oi, tudo bem?", id: "A1", nome: "Bia Souza" })]);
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
/** O dono manda a mensagem; espera o turno acabar e devolve o que o Claude Code simulado viu (undefined: sem turno). */
async function chegar(texto: string, o: { citando?: string } = {}): Promise<Visto | undefined> {
  const n = vistos().length;
  s.mensagens([doDono(texto, o)]);
  await assentar(m!);
  await esperarTurnos();
  const v = vistos();
  return v.length > n ? v.at(-1) : undefined;
}

/** O leitor de grupos entrega `n` rascunhos (pelo caminho de verdade) há `horas` horas. */
async function rascunhosDoLeitor(n: number, horas: number): Promise<void> {
  const b = await banco();
  const agora = relogio;
  relogio -= horas * HORA;
  b.mudarAtendenteDoRobo((d) => {
    d.leitor ??= { marcas: {}, pendentes: [] };
    for (let i = 1; i <= n; i++) {
      const k = `${++seq}`;
      d.leitor.pendentes.push({ id: `p_${k}`, grupo: GRUPO, texto: `Resposta ${k} ao grupo: combinado, vejo isso amanhã cedo e mando o resumo para todo mundo aqui.`, trecho: `Dono, pode ver o item ${k}?`, criado_em: relogio, origem: { citar_id: `G${k}`, quem: "Beto" } });
    }
  });
  for (let i = 0; i < n; i++) assert.equal(await m!.ctx.leitor.entregarProxima(b), "entregue");
  relogio = agora;
}

/** Um turno do robô que propõe a mensagem para a Bia e termina sem texto (como no caso real). Devolve o id do rascunho mostrado. */
async function propostaParaABia(o: { depois?: (token: string) => Promise<void>; pedido?: string } = {}): Promise<string> {
  const n = vistos().length;
  s.mensagens([doDono(o.pedido ?? "MODO:espera voo da minha mãe, tem que enviar as infos pra bia pegá-la")]);
  await assentar(m!);
  await esperar(() => vistos().length === n + 1);
  const token = tokenDe(vistos()[n]!);
  const r = await proporComJeito({ para: "Bia Souza", texto: TEXTO_DA_BIA }, token);
  assert.equal(r.isError, undefined, JSON.stringify(r));
  const id = enviosAoDono().at(-1)!.id!;
  await o.depois?.(token);
  writeFileSync(libera, "x");
  await esperarTurnos();
  rmSync(libera, { force: true });
  return id;
}

describe("0.25.1: o '1' sem citação vale para o rascunho que é a última mensagem do robô", () => {
  it("caso real: 3 rascunhos do leitor abertos + o da Bia como última mensagem → '1' envia exatamente para a Bia; nenhum outro sai nem é descartado", async () => {
    await cenario();
    await rascunhosDoLeitor(3, 4);
    await propostaParaABia();
    assert.match(aoDono().at(-1)!, /^\*Rascunho para Bia Souza\*/, "o rascunho da Bia é a última mensagem do robô");
    assert.equal((await abertos()).length, 4);
    const v = await chegar("1");
    assert.equal(v, undefined, "o 1 não gasta turno");
    assert.deepEqual(paraABia(), [TEXTO_DA_BIA], "foi exatamente o texto, para a Bia");
    assert.deepEqual(noGrupo(), [], "nada foi ao grupo");
    const ficaram = await abertos();
    assert.equal(ficaram.length, 3, "os 3 do leitor seguem abertos");
    assert.ok(ficaram.every((r) => r.do_grupo !== undefined));
    assert.ok(!aoDono().some((t) => /não sei a qual/.test(t)), "sem a recusa do defeito");
    assert.equal(aoDono().at(-1), "Enviei para Bia Souza.");
  });

  it("'2' logo depois do rascunho da Bia descarta só ele, mesmo com os 3 do leitor abertos", async () => {
    await cenario();
    await rascunhosDoLeitor(3, 4);
    await propostaParaABia();
    assert.equal(await chegar("2"), undefined);
    assert.deepEqual(paraABia(), []);
    assert.deepEqual(noGrupo(), []);
    assert.equal((await abertos()).length, 3);
    assert.equal(aoDono().at(-1), "Descartei o rascunho para Bia Souza. Nada foi enviado.");
  });

  it("o rascunho do leitor que é a última mensagem do robô também vale o '1', com outros abertos (responde no grupo citando)", async () => {
    await cenario();
    await rascunhosDoLeitor(2, 3);
    await rascunhosDoLeitor(1, 0);
    assert.equal(await chegar("1"), undefined);
    assert.equal(noGrupo().length, 1, "só o último rascunho saiu");
    assert.match(noGrupo()[0]!, /^Resposta \d+ ao grupo/);
    assert.equal((await abertos()).length, 2);
  });

  it("com outra fala do robô depois do rascunho, '1' vai ao robô (regra 0.24.0) e o rascunho continua aberto; citando o rascunho, envia", async () => {
    await cenario();
    await rascunhosDoLeitor(3, 4);
    const idDoRascunho = await propostaParaABia();
    await chegar("MODO:pergunta e agora?");
    assert.equal(aoDono().at(-1), PERGUNTA, "o robô falou depois do rascunho");
    const v = await chegar("1");
    assert.ok(v, "o 1 foi ao robô como resposta");
    assert.match(v.entrada, /^1/m);
    assert.deepEqual(paraABia(), [], "nada foi à Bia");
    assert.equal((await abertos()).length, 4, "os rascunhos seguem abertos");
    assert.ok(!aoDono().some((t) => /não sei a qual/.test(t)));
    assert.equal(await chegar("1", { citando: idDoRascunho }), undefined, "citando: sem turno");
    assert.deepEqual(paraABia(), [TEXTO_DA_BIA]);
  });

  it("proteção: a última mensagem não é rascunho (o da Bia já saiu) e há 2+ abertos → o '1' não envia nada e pede para citar", async () => {
    await cenario();
    await rascunhosDoLeitor(3, 4);
    await propostaParaABia();
    await chegar("1");
    assert.deepEqual(paraABia(), [TEXTO_DA_BIA]);
    const v = await chegar("1");
    assert.equal(v, undefined, "não vai ao robô");
    assert.deepEqual(noGrupo(), [], "nada foi ao grupo");
    assert.deepEqual(paraABia(), [TEXTO_DA_BIA], "nada a mais para a Bia");
    assert.equal((await abertos()).length, 3, "nada descartado");
    assert.match(aoDono().at(-1)!, /Tenho 3 rascunhos abertos.*Nada foi enviado nem descartado.*citando/s);
    assert.equal(await chegar("2"), undefined);
    assert.equal((await abertos()).length, 3, "o 2 também não descarta nada");
  });

  it("porteiro: rascunho e pergunta do porteiro no mesmo turno, com outros 3 abertos → '1' libera o turno seguinte, nada é enviado", async () => {
    await cenario();
    await rascunhosDoLeitor(3, 4);
    const idDoRascunho = await propostaParaABia({
      pedido: `MODO:espera ${ganchos(["mcp__wa__wa_perguntar_ao_leitor", { pergunta: "x" }], ["Bash", { command: "touch barrada.txt" }])}`,
      depois: async (token) => {
        const p = await chamarFerramenta("wa_responder_ao_dono", { texto: PERGUNTA_DO_PORTEIRO }, token);
        assert.equal(p.isError, undefined, JSON.stringify(p));
      },
    });
    assert.deepEqual(codigos(vistos().at(-1)), [0, 2], "a ação foi barrada");
    assert.equal(aoDono().at(-1), PERGUNTA_DO_PORTEIRO);
    writeFileSync(join(raiz, "ganchos.json"), JSON.stringify([["Bash", { command: "touch liberada.txt" }]]));
    const v = await chegar("1");
    rmSync(join(raiz, "ganchos.json"), { force: true });
    assert.ok(v, "o 1 foi ao robô");
    assert.deepEqual(codigos(v), [0], "o 1 liberou o turno seguinte");
    assert.deepEqual(paraABia(), [], "nada foi à Bia");
    assert.deepEqual(noGrupo(), []);
    assert.equal((await abertos()).length, 4);
    assert.ok(!aoDono().some((t) => /não sei a qual/.test(t)));
    assert.equal(await chegar("1", { citando: idDoRascunho }), undefined);
    assert.deepEqual(paraABia(), [TEXTO_DA_BIA]);
  });
});

describe("0.25.1: rascunhos esquecidos e o comando 'rascunhos'", () => {
  it("o rascunho novo termina com a linha dos esquecidos quando há outros abertos há mais de 1 h", async () => {
    await cenario();
    await rascunhosDoLeitor(3, 4);
    await propostaParaABia();
    assert.ok(aoDono().at(-1)!.endsWith("1 envia, 2 descarta\n\n(há mais 3 rascunhos abertos; 'rascunhos' lista todos)"), aoDono().at(-1) ?? "");
  });

  it("sem outros abertos há mais de 1 h, a linha não aparece; o rascunho do leitor também ganha a linha (no singular com um só)", async () => {
    await cenario();
    await rascunhosDoLeitor(2, 0.5);
    await propostaParaABia();
    assert.ok(aoDono().at(-1)!.endsWith("1 envia, 2 descarta"), "abertos há menos de 1 h: sem linha");
    relogio += 2 * HORA;
    await rascunhosDoLeitor(1, 0);
    assert.ok(aoDono().at(-1)!.endsWith("ou me diga o que mudar\n\n(há mais 3 rascunhos abertos; 'rascunhos' lista todos)"), aoDono().at(-1) ?? "");
  });

  it("singular: um só aberto há mais de 1 h", async () => {
    await cenario();
    await rascunhosDoLeitor(1, 2);
    await propostaParaABia();
    assert.ok(aoDono().at(-1)!.endsWith("\n\n(há mais 1 rascunho aberto; 'rascunhos' lista todos)"), aoDono().at(-1) ?? "");
  });

  it("'rascunhos' lista os abertos (para quem, de onde veio, há quanto tempo, só o começo do texto), sem enviar nada e sem turno", async () => {
    await cenario();
    await rascunhosDoLeitor(2, 4);
    await propostaParaABia();
    // Um rascunho do atendente (lead), como o atendente o guardaria.
    (await banco()).mudarAtendenteDoRobo((d) => void d.rascunhos.push({ id: "r_lead", conversa: pn(ANA), texto: "Oi! Sou o assistente virtual. Posso ajudar com o seu pedido de orçamento?", trecho: "quanto custa?", criado_em: relogio - 30 * MIN, mostrado_ids: ["X1"] }));
    const antesDeTudo = s.chamadas.filter((c) => c.metodo === "sendMessage").length;
    const v = await chegar("rascunhos");
    assert.equal(v, undefined, "não abre turno do modelo");
    const enviados = s.chamadas.filter((c) => c.metodo === "sendMessage").slice(antesDeTudo);
    assert.equal(enviados.length, 1, "só a lista, ao dono");
    assert.equal(enviados[0]!.args[0], pn(DONO));
    const lista = aoDono().at(-1)!;
    assert.match(lista, /4 rascunhos abertos/);
    assert.match(lista, /Bia Souza/);
    assert.match(lista, /grupo Time/);
    assert.match(lista, /leitor de grupos/);
    assert.match(lista, /proposto pelo robô/);
    assert.match(lista, /atendente/);
    assert.match(lista, /há 4 h/);
    assert.match(lista, /há 30 min/);
    assert.match(lista, /Bia, o voo da minha mãe/, "um começo do texto");
    assert.ok(!lista.includes(TEXTO_DA_BIA), "sem o texto inteiro");
    assert.ok(!/^\s*1[.)]/m.test(lista), "sem numeração (o '1' não pode parecer escolha da lista)");
    assert.match(lista, /cit/, "diz como agir: citar o rascunho");
    assert.equal((await abertos()).length, 4, "nada enviado nem descartado");
    assert.deepEqual(paraABia(), []);
    assert.deepEqual(noGrupo(), []);
    // Depois da lista, a última mensagem do robô não é um rascunho: o "1" sem citação não envia nada.
    assert.equal(await chegar("1"), undefined);
    assert.deepEqual(paraABia(), []);
    assert.deepEqual(noGrupo(), []);
    assert.match(aoDono().at(-1)!, /Tenho 4 rascunhos abertos/);
  });

  it("'rascunhos' sem nenhum aberto diz que não há; citando uma mensagem não é o comando (vai ao robô)", async () => {
    await cenario();
    assert.equal(await chegar("Rascunhos"), undefined);
    assert.equal(aoDono().at(-1), "Não há rascunhos abertos.");
    assert.ok(await chegar("rascunhos", { citando: "A1" }), "citando: vai ao robô");
  });
});

describe("0.25.1: texto livre que aponta o rascunho", () => {
  it("as instruções do principal dizem que ele não aprova rascunho e que o dono manda '1' logo depois do rascunho ou o cita", () => {
    assert.match(INSTRUCOES_DO_PRINCIPAL, /não consegue aprovar nem enviar rascunho/);
    assert.match(INSTRUCOES_DO_PRINCIPAL, /"1" logo depois do rascunho/);
    assert.match(INSTRUCOES_DO_PRINCIPAL, /"rascunhos"/);
  });
});
