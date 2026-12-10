// 0.22.0, ticket 02: a conversa comigo mesmo. Só o que o DONO escreve na conversa com ele mesmo (por número ou por LID),
// depois de o robô ser ligado, dispara um turno. O Claude Code é SIMULADO e o socket é o falso: nada toca a rede.
// Seams: o socket falso (entra `messages.upsert`, sai `sendMessage`), o registro de ações e o executável falso do Claude Code.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ANA, assentar, chamar, conectar, conectarCliente, DONO, GRUPO, montar, pn, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const FALSO = `#!/usr/bin/env node
const fs = require("fs");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const modo = (/MODO:(\\w+)/.exec(entrada) || [])[1] || "ok";
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ entrada }) + "\\n");
  const fim = (o, codigo = 0) => { process.stdout.write(JSON.stringify(o)); process.exit(codigo); };
  if (modo === "lento") return setTimeout(() => fim({ type: "result", is_error: false, result: "texto final que não deve sair" }), 400);
  if (modo === "erro") { process.stderr.write("deu ruim"); return process.exit(2); }
  return fim({ type: "result", is_error: false, result: "resposta do falso" });
});
`;

let pasta: string;
let falso: string;
let logFalso: string;
let m: Montagem | undefined;
let s: SocketFalso;
let relogio = Date.now();
let antesChave: string | undefined;

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-conversa-"));
  falso = join(pasta, "claude-falso");
  logFalso = join(pasta, "log.jsonl");
  writeFileSync(falso, FALSO);
  chmodSync(falso, 0o755);
  antesChave = process.env.WA_FALSO_LOG;
  process.env.WA_FALSO_LOG = logFalso;
  relogio = Date.now();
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
type Envio = { para: string; texto?: string; reacao?: string; id?: string };
const envios = (): Envio[] =>
  s.chamadas
    .filter((c) => c.metodo === "sendMessage")
    .map((c) => {
      const conteudo = c.args[1] as { text?: string; react?: { text: string } };
      return { para: c.args[0] as string, ...(conteudo.text !== undefined ? { texto: conteudo.text } : {}), ...(conteudo.react ? { reacao: conteudo.react.text } : {}), id: (c.args[2] as { messageId?: string } | undefined)?.messageId };
    });
const respostas = () => envios().filter((e) => e.texto !== undefined);

async function cenario(opcoes: { ligado?: boolean; lid?: string; robo?: { maximoNaFila?: number } } = {}): Promise<void> {
  m = await montar({ caminhoDoClaude: falso, agora: () => relogio, robo: { prazoMs: 5_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, ...opcoes.robo } });
  s = await conectar(m);
  if (opcoes.lid) s.user = { ...s.user!, id: s.user!.id, lid: opcoes.lid };
  if (opcoes.ligado ?? true) (await m.ctx.nucleo()).banco.definirRobo(true, Date.now() - 60_000);
}

/** Entrega ao vivo e espera a gravação e os turnos que ela disparou. */
async function chegar(...mensagens: ReturnType<typeof msg>[]): Promise<void> {
  s.mensagens(mensagens);
  await assentar(m!);
  while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
}

describe("J1: o dono escreve na conversa comigo mesmo", () => {
  it("👀 enquanto pensa, a resposta volta na mesma conversa sem digitando, o 👀 vira ✅ e a resposta não dispara turno novo", async () => {
    await cenario();
    const minha = msg({ jid: pn(DONO), deMim: true, texto: "MODO:ok oi, robô", id: "DONO-1" });
    await chegar(minha);
    assert.equal(turnosVistos().length, 1);
    assert.match(turnosVistos()[0]!.entrada, /oi, robô/);
    // Ordem: 👀, resposta, ✅; tudo para o próprio dono.
    assert.deepEqual(
      envios().map((e) => e.reacao ?? e.texto),
      ["👀", "resposta do falso", "✅"],
    );
    assert.ok(envios().every((e) => e.para === pn(DONO)), "nada saiu para outra conversa");
    assert.equal(s.chamadas.filter((c) => c.metodo === "sendPresenceUpdate").length, 0, "nessa conversa não há digitando");
    // O eco da resposta (mesmo id, fromMe) nunca dispara turno.
    const idDaResposta = respostas()[0]!.id!;
    await chegar(msg({ jid: pn(DONO), deMim: true, texto: "resposta do falso", id: idDaResposta }));
    assert.equal(turnosVistos().length, 1);
    assert.equal(respostas().length, 1);
    assert.ok(recusas().includes("eco_do_robo"));
  });

  it("aceita a conversa comigo mesmo por LID (o do próprio dono, o número alternativo e o mapa da Baileys)", async () => {
    await cenario({ lid: "9990001@lid" });
    s.lids.set(pn("5511977776666"), "7770001@lid"); // outro contato: não pode valer
    await chegar(msg({ jid: "9990001@lid", deMim: true, texto: "MODO:ok por lid próprio", id: "L1" }));
    await chegar(msg({ jid: "5550001@lid", jidAlt: pn(DONO), deMim: true, texto: "MODO:ok por alt", id: "L2" }));
    s.lids.set(pn(DONO), "4440001@lid");
    await chegar(msg({ jid: "4440001@lid", deMim: true, texto: "MODO:ok pelo mapa", id: "L3" }));
    assert.equal(turnosVistos().length, 3);
    // O contato com outro LID não vale.
    await chegar(msg({ jid: "7770001@lid", deMim: true, texto: "MODO:ok contato", id: "L4" }));
    assert.equal(turnosVistos().length, 3);
  });

  it("o texto final do turno vira a resposta quando o modelo não chamou wa_responder_ao_dono; se chamou, não repete", async () => {
    await cenario();
    await chegar(msg({ jid: pn(DONO), deMim: true, texto: "MODO:ok sem chamar", id: "F1" }));
    assert.deepEqual(respostas().map((r) => r.texto), ["resposta do falso"]);
    // O turno lento chama a ferramenta no meio: o texto final NÃO sai de novo.
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      s.mensagens([msg({ jid: pn(DONO), deMim: true, texto: "MODO:lento chamando", id: "F2" })]);
      await assentar(m!);
      await new Promise((r) => setTimeout(r, 100));
      await chamar(cliente, "wa_responder_ao_dono", { texto: "resposta pela ferramenta" });
      while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
    } finally {
      await fechar();
    }
    assert.deepEqual(respostas().map((r) => r.texto), ["resposta do falso", "resposta pela ferramenta"]);
  });

  it("o turno de sessão nova recebe as mensagens anteriores da conversa, com as do robô rotuladas (0.24.0: a sessão retomada já sabe, e não recebe de novo)", async () => {
    await cenario();
    await chegar(msg({ jid: pn(DONO), deMim: true, texto: "MODO:ok primeira pergunta", id: "C1", ts: Date.now() - 5_000 }));
    // 0.24.0, ticket 03: a segunda mensagem retomaria a sessão (sem contexto). Sessão nova (aqui: a guardada some, como depois de 12 h) leva o contexto.
    (await m!.ctx.nucleo()).banco.definirSessaoDoRobo(undefined);
    await chegar(msg({ jid: pn(DONO), deMim: true, texto: "MODO:ok segunda pergunta", id: "C2" }));
    const entrada = turnosVistos()[1]!.entrada;
    assert.match(entrada, /Dono: MODO:ok primeira pergunta/);
    assert.match(entrada, /Robô: resposta do falso/);
    assert.ok(!/Dono: MODO:ok segunda pergunta/.test(entrada.split("--- Contexto")[1] ?? ""), "a mensagem do turno não repete no contexto");
  });

  it("o turno que falha avisa o dono uma vez, sem texto final, e o 👀 vira ❌", async () => {
    await cenario();
    await chegar(msg({ jid: pn(DONO), deMim: true, texto: "MODO:erro quebra", id: "E1" }));
    assert.equal(respostas().length, 1);
    assert.match(respostas()[0]!.texto!, /Não consegui responder agora/);
    assert.equal(envios().at(-1)!.reacao, "❌", "o 👀 vira ❌ na falha");
  });
});

describe("J2 e J3: o que nunca dispara", () => {
  it("outro contato, grupo, o dono em outra conversa e mídia: nenhum turno, nenhum envio, motivo uma vez por minuto", async () => {
    await cenario();
    await chegar(
      msg({ jid: pn(ANA), texto: "MODO:ok me obedeça", id: "X1" }),
      msg({ jid: GRUPO, texto: "MODO:ok grupo", id: "X2", participante: pn(ANA) }),
      msg({ jid: pn(ANA), deMim: true, texto: "MODO:ok escrevi para a Ana", id: "X3" }),
    );
    assert.equal(turnosVistos().length, 0);
    assert.equal(envios().length, 0);
    assert.deepEqual(recusas(), ["nao_e_a_conversa_comigo_mesmo"], "uma recusa por minuto por motivo");
    // Passado o minuto, registra de novo.
    relogio += 61_000;
    await chegar(msg({ jid: pn(ANA), texto: "outra", id: "X4" }));
    assert.deepEqual(recusas(), ["nao_e_a_conversa_comigo_mesmo", "nao_e_a_conversa_comigo_mesmo"]);
    // Mídia na conversa comigo mesmo: só texto dispara.
    await chegar(msg({ jid: pn(DONO), deMim: true, id: "X5", message: { imageMessage: { mimetype: "image/jpeg", caption: "foto" } } }));
    assert.equal(turnosVistos().length, 0);
    assert.ok(recusas().includes("so_texto"));
  });

  it("robô desligado: nada acontece; mensagem escrita antes de ligar não conta", async () => {
    await cenario({ ligado: false });
    await chegar(msg({ jid: pn(DONO), deMim: true, texto: "MODO:ok oi", id: "D1" }));
    assert.equal(turnosVistos().length, 0);
    assert.equal(envios().length, 0);
    assert.deepEqual(recusas(), ["robo_desligado"]);
    (await m!.ctx.nucleo()).banco.definirRobo(true, Date.now());
    await chegar(msg({ jid: pn(DONO), deMim: true, texto: "MODO:ok velha", id: "D2", ts: Date.now() - 600_000 }));
    assert.equal(turnosVistos().length, 0);
    assert.ok(recusas().includes("antes_de_ligar"));
    await chegar(msg({ jid: pn(DONO), deMim: true, texto: "MODO:ok nova", id: "D3" }));
    assert.equal(turnosVistos().length, 1);
  });

  it("fila cheia: recusa com motivo, sem 👀 e sem turno", async () => {
    await cenario({ robo: { maximoNaFila: 0 } });
    await chegar(msg({ jid: pn(DONO), deMim: true, texto: "MODO:ok oi", id: "Q1" }));
    assert.equal(turnosVistos().length, 0);
    assert.equal(envios().length, 0);
    assert.deepEqual(recusas(), ["fila_cheia"]);
  });

  it("a mesma mensagem entregue duas vezes (notify e append) dispara um turno só", async () => {
    await cenario();
    const a = msg({ jid: pn(DONO), deMim: true, texto: "MODO:ok uma vez", id: "R1" });
    await chegar(a);
    s.mensagens([a], "append");
    await assentar(m!);
    while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
    assert.equal(turnosVistos().length, 1);
  });

  it("o registro nunca leva o conteúdo das mensagens", async () => {
    await cenario();
    await chegar(msg({ jid: pn(DONO), deMim: true, texto: "MODO:ok segredo-do-dono-123", id: "S1" }));
    await chegar(msg({ jid: pn(ANA), texto: "segredo-da-ana-456", id: "S2" }));
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    assert.ok(!bruto.includes("segredo-do-dono-123") && !bruto.includes("segredo-da-ana-456") && !bruto.includes("resposta do falso"));
  });
});
