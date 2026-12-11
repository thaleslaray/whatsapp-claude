// 0.22.0, ticket 03: reforço da conversa comigo mesmo. J1: o 👀 vira ✅ ou ❌ e as mensagens seguidas viram um turno só.
// J8: o freio de taxa pausa o robô de conversa e "pare" sempre passa. O Claude Code é SIMULADO, o socket é o falso e o
// tempo é um relógio falso (a janela de 1,5 s, a pausa de 10 min e as janelas do freio nunca dormem de verdade).
// Seams: o socket falso (entra `messages.upsert`, sai `sendMessage`), o executável falso do Claude Code, o relógio falso
// do robô e o wa_estado.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ANA, assentar, chamar, conectar, conectarCliente, DONO, montar, pn, RelogioFalso, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";
import type { OpcoesDaConversa } from "../src/conversa-comigo.ts";

const FALSO = `#!/usr/bin/env node
const fs = require("fs");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const modo = (/MODO:(\\w+)/.exec(entrada) || [])[1] || "ok";
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ entrada }) + "\\n");
  const fim = (o, codigo = 0) => { process.stdout.write(JSON.stringify(o)); process.exit(codigo); };
  if (modo === "dormir") return setInterval(() => {}, 1000);
  if (modo === "limite") return fim({ is_error: true, result: "Claude AI usage limit reached|1700000000", api_error_status: 429 }, 1);
  if (modo === "erro") { process.stderr.write("deu ruim"); return process.exit(2); }
  return fim({ type: "result", is_error: false, result: "resposta do falso" });
});
`;

let pasta: string;
let falso: string;
let logFalso: string;
let m: Montagem | undefined;
let s: SocketFalso;
let rel: RelogioFalso;
let antesChave: string | undefined;

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-reforco-"));
  falso = join(pasta, "claude-falso");
  logFalso = join(pasta, "log.jsonl");
  writeFileSync(falso, FALSO);
  chmodSync(falso, 0o755);
  antesChave = process.env.WA_FALSO_LOG;
  process.env.WA_FALSO_LOG = logFalso;
  rel = new RelogioFalso();
});
afterEach(async () => {
  await m?.fechar();
  m = undefined;
  if (antesChave === undefined) delete process.env.WA_FALSO_LOG;
  else process.env.WA_FALSO_LOG = antesChave;
  rmSync(pasta, { recursive: true, force: true });
});

const turnosVistos = (): Array<{ entrada: string }> => (existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const registro = (): Array<Record<string, unknown>> =>
  existsSync(m!.caminhoRegistro) ? readFileSync(m!.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
const recusas = () => registro().filter((l) => l.evento === "robo_recusa").map((l) => l.motivo);
type Envio = { para: string; texto?: string; reacao?: string; alvo?: string; id?: string };
const envios = (): Envio[] =>
  s.chamadas
    .filter((c) => c.metodo === "sendMessage")
    .map((c) => {
      const conteudo = c.args[1] as { text?: string; react?: { text: string; key: { id: string } } };
      return {
        para: c.args[0] as string,
        ...(conteudo.text !== undefined ? { texto: conteudo.text } : {}),
        ...(conteudo.react ? { reacao: conteudo.react.text, alvo: conteudo.react.key.id } : {}),
        id: (c.args[2] as { messageId?: string } | undefined)?.messageId,
      };
    });
const respostas = () => envios().filter((e) => e.texto !== undefined);
const reacoes = () => envios().filter((e) => e.reacao !== undefined);
const lembrar = (r: Envio[]) => r.map((e) => `${e.reacao ?? e.texto}@${e.alvo ?? ""}`);

async function cenario(opcoes: { janelaMs?: number; conversa?: OpcoesDaConversa; prazoMs?: number; maximoNaFila?: number } = {}): Promise<void> {
  m = await montar({
    caminhoDoClaude: falso,
    agora: () => rel.agora(),
    robo: {
      prazoMs: opcoes.prazoMs ?? 5_000,
      ...(opcoes.maximoNaFila !== undefined ? { maximoNaFila: opcoes.maximoNaFila } : {}),
      servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] },
      conversa: { janelaMs: opcoes.janelaMs ?? 0, temporizador: rel, ...opcoes.conversa },
    },
  });
  s = await conectar(m);
  (await m.ctx.nucleo()).banco.definirRobo(true, Date.now() - 60_000);
}

const esperarTurnos = async (): Promise<void> => {
  while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
};
/** Espera o robô armar a janela de junção (o relógio falso tem um alarme pendente). */
const esperarJanela = async (): Promise<void> => {
  for (let i = 0; i < 200 && rel.pendentes.length === 0; i++) await new Promise((r) => setImmediate(r));
  assert.ok(rel.pendentes.length > 0, "a janela de junção devia estar armada");
};

/** Entrega ao vivo e espera a gravação e os turnos (sem janela de junção). */
async function chegar(...mensagens: ReturnType<typeof msg>[]): Promise<void> {
  s.mensagens(mensagens);
  await assentar(m!);
  await esperarTurnos();
}
/** Entrega ao vivo com a janela de junção ligada: espera só ela armar; o teste avança o relógio. */
async function entregar(...mensagens: ReturnType<typeof msg>[]): Promise<void> {
  s.mensagens(mensagens);
  await assentar(m!);
  await esperarJanela();
}
const dono = (texto: string, id: string) => msg({ jid: pn(DONO), deMim: true, texto, id });

describe("J1: o 👀 vira ✅ ou ❌ no fim do turno", () => {
  it("deu certo: 👀, resposta, ✅ na mesma mensagem (uma reação substitui a outra)", async () => {
    await cenario();
    await chegar(dono("MODO:ok oi", "A1"));
    assert.deepEqual(lembrar(envios()), ["👀@A1", "resposta do falso@", "✅@A1"]);
  });

  it("erro e limite da assinatura terminam em ❌ (0.24.0: a conversa comigo mesmo não tem prazo; o prazo da agenda está em v0240-acesso-total)", async () => {
    await cenario({ prazoMs: 300 });
    await chegar(dono("MODO:erro x", "E1"));
    await chegar(dono("MODO:limite x", "E2"));
    assert.deepEqual(
      reacoes().map((r) => `${r.reacao}@${r.alvo}`),
      ["👀@E1", "❌@E1", "👀@E2", "❌@E2"],
    );
    assert.ok(!reacoes().some((r) => r.reacao === "✅"));
  });
});

describe("J1: mensagens seguidas viram um turno só", () => {
  it("três textos com menos de 1,5 s entre si: um turno com todos, na ordem, e a reação só na última", async () => {
    await cenario({ janelaMs: 1_500 });
    await entregar(dono("MODO:ok primeira", "J1"));
    rel.avancar(1_000);
    await entregar(dono("segunda", "J2"));
    rel.avancar(1_000);
    assert.equal(turnosVistos().length, 0, "cada mensagem nova reabre a janela");
    await entregar(dono("terceira", "J3"));
    rel.avancar(1_500);
    await esperarTurnos();
    assert.equal(turnosVistos().length, 1);
    const entrada = turnosVistos()[0]!.entrada;
    assert.ok(entrada.indexOf("primeira") < entrada.indexOf("segunda") && entrada.indexOf("segunda") < entrada.indexOf("terceira"), "na ordem");
    assert.deepEqual(
      reacoes().map((r) => `${r.reacao}@${r.alvo}`),
      ["👀@J3", "✅@J3"],
    );
    assert.equal(respostas().length, 1);
  });

  it("1,5 s ou mais entre duas mensagens: dois turnos", async () => {
    await cenario({ janelaMs: 1_500 });
    await entregar(dono("MODO:ok um", "K1"));
    rel.avancar(1_500);
    await esperarTurnos();
    await entregar(dono("MODO:ok dois", "K2"));
    rel.avancar(1_500);
    await esperarTurnos();
    assert.equal(turnosVistos().length, 2);
  });

  it("mensagem com citação não junta com as outras", async () => {
    await cenario({ janelaMs: 1_500 });
    const citada = msg({
      jid: pn(DONO),
      deMim: true,
      id: "Q2",
      message: { extendedTextMessage: { text: "MODO:ok com citação", contextInfo: { stanzaId: "ANTIGA", quotedMessage: { conversation: "velha" } } } },
    });
    await entregar(dono("MODO:ok antes", "Q1"));
    s.mensagens([citada]);
    await assentar(m!);
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
    await entregar(dono("MODO:ok depois", "Q3"));
    rel.avancar(1_500);
    await esperarTurnos();
    // 0.24.0, ticket 03: a mensagem com citação não entra na janela de junção ("antes" sai sozinha); o que chega com o turno dele em
    // andamento espera na fila da entrada da conversa e sai junto, depois.
    assert.equal(turnosVistos().length, 2, "o 'antes' sozinho e, depois dele, a citada junto com a seguinte");
    const pedidoDe = (i: number) => turnosVistos()[i]!.entrada.split("--- Contexto")[0]!;
    assert.equal((pedidoDe(0).match(/MODO:ok/g) ?? []).length, 1, "o primeiro leva só a sua mensagem");
    assert.match(pedidoDe(0), /antes/);
    assert.match(pedidoDe(1), /com citação/);
    assert.match(pedidoDe(1), /depois/);
  });

  it("mensagem que não é texto fecha o lote: não junta o que veio antes e depois dela", async () => {
    await cenario({ janelaMs: 1_500 });
    await entregar(dono("MODO:ok antes da foto", "P1"));
    s.mensagens([msg({ jid: pn(DONO), deMim: true, id: "P2", message: { imageMessage: { mimetype: "image/jpeg", caption: "foto" } } })]);
    await assentar(m!);
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
    await entregar(dono("MODO:ok depois da foto", "P3"));
    rel.avancar(1_500);
    await esperarTurnos();
    assert.equal(turnosVistos().length, 2);
    assert.ok(recusas().includes("so_texto"));
  });
});

describe("J8: o freio de taxa", () => {
  it("o 16º turno em 10 min pausa por 10 min, com um aviso só; na pausa a mensagem é recusada com \"freio\"; passada a pausa, volta", async () => {
    await cenario();
    for (let i = 1; i <= 15; i++) {
      await chegar(dono("MODO:ok oi", `T${i}`));
      rel.avancar(10_000);
    }
    assert.equal(turnosVistos().length, 15);
    assert.equal(respostas().length, 15, "até aqui nenhum aviso");
    // O 16º: pausa, aviso, nenhum turno.
    await chegar(dono("MODO:ok demais", "T16"));
    assert.equal(turnosVistos().length, 15);
    assert.equal(respostas().length, 16);
    assert.match(respostas().at(-1)!.texto!, /pauso|pausa/i);
    assert.ok(respostas().every((r) => r.para === pn(DONO)));
    assert.ok(recusas().includes("freio"));
    // O aviso não vira eco: o mesmo id chegando como fromMe é recusado e não dispara turno.
    const idDoAviso = respostas().at(-1)!.id!;
    await chegar(msg({ jid: pn(DONO), deMim: true, texto: respostas().at(-1)!.texto!, id: idDoAviso }));
    assert.equal(turnosVistos().length, 15);
    assert.ok(recusas().includes("eco_do_robo"));
    // Mais mensagens na pausa: recusadas, sem novo aviso.
    rel.avancar(5 * 60_000);
    await chegar(dono("MODO:ok ainda pausado", "T17"));
    assert.equal(turnosVistos().length, 15);
    assert.equal(respostas().length, 16, "um aviso só por pausa");
    // Passados os 10 min da pausa, volta a responder.
    rel.avancar(5 * 60_000 + 1_000);
    await chegar(dono("MODO:ok voltei", "T18"));
    assert.equal(turnosVistos().length, 16);
  });

  it("60 turnos em 1 h também pausa (limite curto desligado para o teste não gastar 60 turnos)", async () => {
    await cenario({ conversa: { turnosEm10Min: 1_000, turnosEm1Hora: 3 } });
    for (let i = 1; i <= 3; i++) {
      await chegar(dono("MODO:ok oi", `H${i}`));
      rel.avancar(11 * 60_000);
    }
    await chegar(dono("MODO:ok quarto", "H4"));
    assert.equal(turnosVistos().length, 3);
    assert.ok(recusas().includes("freio"));
  });

  it("o estado mostra até quando vai a pausa (null sem pausa)", async () => {
    await cenario({ conversa: { turnosEm10Min: 1 } });
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      assert.equal(((await chamar(cliente, "wa_estado")).robo as { freio_ate: unknown }).freio_ate, null);
      await chegar(dono("MODO:ok um", "S1"));
      await chegar(dono("MODO:ok dois", "S2"));
      const antes = rel.agora();
      const ate = ((await chamar(cliente, "wa_estado")).robo as { freio_ate: string }).freio_ate;
      assert.equal(new Date(ate).getTime(), antes + 10 * 60_000);
      rel.avancar(10 * 60_000 + 1);
      assert.equal(((await chamar(cliente, "wa_estado")).robo as { freio_ate: unknown }).freio_ate, null);
    } finally {
      await fechar();
    }
  });

  it("agendas e avisos não contam no freio", async () => {
    await cenario({ conversa: { turnosEm10Min: 2 } });
    for (const tipo of ["agenda", "aviso", "agenda", "aviso"] as const) await m!.ctx.robo.rodar({ tipo, instrucao: "MODO:ok" });
    await chegar(dono("MODO:ok conversa", "G1"));
    await chegar(dono("MODO:ok conversa 2", "G2"));
    assert.equal(turnosVistos().length, 6);
    assert.ok(!recusas().includes("freio"));
  });
});

describe("J8: \"pare\"", () => {
  it("encerra o turno em andamento, esvazia a fila, responde que parou e não dispara turno de modelo", async () => {
    await cenario({ prazoMs: 60_000 });
    s.mensagens([dono("MODO:dormir primeira", "R1")]);
    await assentar(m!);
    for (let i = 0; i < 400 && turnosVistos().length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(turnosVistos().length, 1, "o turno está rodando");
    s.mensagens([dono("MODO:ok segunda na fila", "R2")]);
    await assentar(m!);
    // 0.24.0, ticket 03: a segunda espera na fila da entrada da conversa (aviso "ficou na fila"), não na do motor.
    for (let i = 0; i < 100 && respostas().length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    assert.match(respostas()[0]!.texto!, /fila/);
    await chegar(dono("Pare.", "R3"));
    assert.equal(m!.ctx.robo.naFila, 0);
    assert.equal(m!.ctx.robo.rodando, false);
    assert.equal(turnosVistos().length, 1, "a fila foi esvaziada e o \"pare\" não foi ao modelo");
    assert.match(respostas().at(-1)!.texto!, /parei/i);
    assert.equal(respostas().length, 2, "o aviso da fila e a resposta ao pare: o turno parado não gera aviso de falha");
    assert.ok(reacoes().some((r) => r.reacao === "❌" && r.alvo === "R1"));
  });

  it("passa mesmo na pausa do freio e com a fila cheia, sem diferenciar maiúsculas nem pontuação", async () => {
    await cenario({ conversa: { turnosEm10Min: 1 } });
    await chegar(dono("MODO:ok um", "F1"));
    await chegar(dono("MODO:ok dois", "F2")); // pausa
    const antes = respostas().length;
    await chegar(dono("PARAR!", "F3"));
    await chegar(dono("pare", "F4"));
    assert.equal(respostas().length, antes + 2);
    assert.ok(respostas().slice(-2).every((r) => /parei/i.test(r.texto!)));
    assert.equal(turnosVistos().length, 1);
  });

  it("com a fila cheia, ainda passa", async () => {
    await cenario({ maximoNaFila: 0 });
    await chegar(dono("MODO:ok oi", "C1"));
    assert.ok(recusas().includes("fila_cheia"));
    await chegar(dono("parar", "C2"));
    assert.match(respostas().at(-1)!.texto!, /parei/i);
  });

  it("só vale sozinho: uma frase que começa com \"pare\" é uma mensagem comum", async () => {
    await cenario();
    await chegar(dono("MODO:ok pare de mexer nisso", "N1"));
    assert.equal(turnosVistos().length, 1);
  });

  it("de outra conversa, \"pare\" não faz nada", async () => {
    await cenario();
    await chegar(msg({ jid: pn(ANA), texto: "pare", id: "O1" }));
    assert.equal(envios().length, 0);
  });

  it("descarta o que ainda espera na janela de junção", async () => {
    await cenario({ janelaMs: 1_500 });
    await entregar(dono("MODO:ok esperando", "W1"));
    s.mensagens([dono("pare", "W2")]);
    await assentar(m!);
    await esperarTurnos();
    rel.avancar(5_000);
    assert.equal(turnosVistos().length, 0);
    assert.match(respostas().at(-1)!.texto!, /parei/i);
  });
});
