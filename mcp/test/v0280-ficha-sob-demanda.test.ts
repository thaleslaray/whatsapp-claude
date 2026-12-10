// 0.28.0, ticket 02: a ficha criada ao escrever, com o histórico antes (spec 0.28.0, "Ficha sob demanda").
// J4: o primeiro rascunho para uma pessoa (conversa individual) sem ficha, com 20 ou mais mensagens do dono guardadas, pede a ficha: com
//     menos de 300 guardadas, o histórico em segundo plano (o do wa_buscar_historico com `ate_total`, com os freios e o limite do dia) pede
//     as mais antigas até 300, e a ficha é gerada quando ele termina; celular que não atende → a ficha sai com o que houver depois de 10
//     minutos; menos de 20 mensagens do dono com texto depois do histórico → não cria, e a pessoa só volta à fila depois de 7 dias.
// J5: a pessoa "frequente" sem rascunho não ganha ficha (a atualização semanal só com mensagem nova do dono: v0260-fichas e v0260-revisao).
// J6: o teto de 10 por semana; sem pasta do robô, o jeito na hora e nenhuma ficha.
// Estado: as pedidas, as que esperam o histórico e as recusadas por pouca conversa, só em contagens. Registro: evento, resultado e id.
// O Claude Code é SIMULADO e o socket é o falso: nada toca a rede.
// Seams: a ferramenta wa_propor_mensagem (com o token do turno), a criação do rascunho (`ctx.atendente.propor`, o que a ferramenta chama),
// o atendente (mensagem que chega), o gerador (`ctx.fichas.passada`, `ctx.fichas.estado`), o socket falso (o celular que responde ou não
// ao pedido de histórico), o executável falso do Claude Code, o registro de ações e o disco da pasta do robô.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { juntarFicha } from "../src/atendente.ts";
import { semanaDe } from "../src/fichas.ts";
import type { PedidoDeTurno } from "../src/robo.ts";
import { ANA, assentar, BETO, conectar, DONO, GRUPO, montar, pn, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

/**
 * Claude Code falso: grava o que recebeu. Pedido com "MODO:espera": espera WA_FALSO_LIBERA (o turno do principal parado). Atendente: uma
 * resposta no formato. O resto (o turno da ficha): o conteúdo de WA_FALSO_SAIDA.
 */
const FALSO = `#!/usr/bin/env node
const fs = require("fs");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const i = args.indexOf("--mcp-config");
  let config = null;
  try { config = fs.readFileSync(args[i + 1], "utf8"); } catch {}
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada, config }) + "\\n");
  const fim = (texto) => { process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: texto }) + "\\n"); process.exit(0); };
  if (/MODO:espera/.test(entrada)) { const t = setInterval(() => { if (fs.existsSync(process.env.WA_FALSO_LIBERA)) { clearInterval(t); fim(""); } }, 20); return; }
  if (args.some((a) => a.startsWith("Você é o assistente virtual"))) return fim("<resposta>Oieee, já te mando</resposta><certeza>40</certeza>");
  let saida = "{}";
  try { saida = fs.readFileSync(process.env.WA_FALSO_SAIDA, "utf8"); } catch {}
  fim(saida);
});
`;

let pasta: string;
let logFalso: string;
let saidaFalso: string;
let libera: string;
let m: Montagem | undefined;
let s: SocketFalso;
const antes: Record<string, string | undefined> = {};

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-ficha-28-"));
  logFalso = join(pasta, "log.jsonl");
  saidaFalso = join(pasta, "saida.txt");
  libera = join(pasta, "libera");
  writeFileSync(join(pasta, "claude-falso"), FALSO);
  chmodSync(join(pasta, "claude-falso"), 0o755);
  for (const k of ["WA_FALSO_LOG", "WA_FALSO_SAIDA", "WA_FALSO_LIBERA", "WA_TOKEN_DO_TURNO"]) antes[k] = process.env[k];
  process.env.WA_FALSO_LOG = logFalso;
  process.env.WA_FALSO_SAIDA = saidaFalso;
  process.env.WA_FALSO_LIBERA = libera;
  delete process.env.WA_TOKEN_DO_TURNO;
  writeFileSync(saidaFalso, JSON.stringify({ tom: "carinhoso e curto", frases: ["kd o cupom?????", "Oieee"] }));
});
afterEach(async () => {
  writeFileSync(libera, "x");
  await m?.fechar();
  m = undefined;
  andou = 0;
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
}
const vistos = (): Visto[] => (existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Visto) : []);
const turnosDaFicha = (): Visto[] => vistos().filter((v) => v.args.some((a) => a.startsWith("Você lê UMA conversa individual")));
const tokenDe = (v: Visto): string => (JSON.parse(v.config) as { mcpServers: { wa: { env: Record<string, string> } } }).mcpServers.wa.env.WA_TOKEN_DO_TURNO!;
const banco = async () => (await m!.ctx.nucleo()).banco;
const registro = (): Array<Record<string, unknown>> => (existsSync(m!.caminhoRegistro) ? readFileSync(m!.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : []);
const eventos = (evento: string, resultado?: string) => registro().filter((e) => e.evento === evento && (resultado === undefined || e.resultado === resultado));
const pedidosDeHistorico = (): number => s.chamadas.filter((x) => x.metodo === "fetchMessageHistory" || x.metodo === "sendPeerDataOperationMessage").length;
const estado = async () => m!.ctx.fichas.estado(await banco());
async function esperar(cond: () => boolean, oQue: string, ms = 8_000): Promise<void> {
  const fim = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fim) throw new Error(`tempo esgotado esperando: ${oQue}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}
const chamarFerramenta = (nome: string, args: Record<string, unknown>, token?: string) =>
  m!.ctx.ferramentas.get(nome)!.executar(args, { temTela: false, viaCanal: true, ...(token ? { tokenDoTurno: token } : {}) });
/** Roda um turno parado e entrega o token dele a `fn`; depois libera o turno e espera ele acabar. */
async function comTurno<T>(pedido: Partial<PedidoDeTurno> & { tipo: PedidoDeTurno["tipo"] }, fn: (token: string) => Promise<T>): Promise<T> {
  const n = vistos().length;
  const turno = m!.ctx.robo.rodar({ instrucao: "MODO:espera x", ...pedido });
  await esperar(() => vistos().length === n + 1, "o turno começar");
  try {
    return await fn(tokenDe(vistos()[n]!));
  } finally {
    writeFileSync(libera, "x");
    await turno;
    rmSync(libera, { force: true });
  }
}
const dados = (r: { structuredContent?: unknown }) => (r.structuredContent ?? {}) as Record<string, unknown>;

const DIA = 24 * 3_600_000;
const MIN = 60_000;
/** O relógio do servidor: segunda às 11h desta semana. */
const AGORA_G = semanaDe(Date.now()).ancora + 3_600_000;
/** Quanto o relógio do servidor andou depois de AGORA_G. */
let andou = 0;
const DONO_BIA = ["Oieee", "rsrsrs", "kd o cupom?????", "ok", "ja vou"];
const brain = (): string => {
  const b = join(pasta, "brain");
  mkdirSync(b, { recursive: true });
  return b;
};
/** A ficha da Bia no cérebro (o nome do contato é "Bia Souza"). */
const fichaDaBia = (b: string): string => join(b, "pessoas", "bia-souza.md");

/**
 * Dono conectado, robô ligado; a Bia Souza (o jid da Ana nos testes) com `doDono` mensagens do dono (as `semTexto` primeiras são áudio,
 * sem texto) e 5 dela, num só dia; o Beto, "frequente" (3 dias seguidos com os dois lados e 25 mensagens do dono), sem rascunho.
 */
async function cenario(o: { pastaDoRobo?: string; doDono?: number; semTexto?: number; historicoPorDia?: number; esperaDoHistoricoMs?: number } = {}): Promise<void> {
  m = await montar({
    caminhoDoClaude: join(pasta, "claude-falso"),
    agora: () => AGORA_G + andou,
    ...(o.pastaDoRobo !== undefined ? { pastaDoRobo: o.pastaDoRobo } : {}),
    ...(o.historicoPorDia !== undefined ? { pedidosDeHistoricoPorDia: o.historicoPorDia } : {}),
    esperaDoHistoricoMs: o.esperaDoHistoricoMs ?? 50,
    avisos: { horasDeSilencio: null },
    robo: { prazoMs: 5_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, conversa: { janelaMs: 0 } },
  });
  s = await conectar(m, { grupos: { [GRUPO]: { id: GRUPO, subject: "Time", size: 3, participants: [{ id: pn(DONO), admin: "admin" }] } } });
  const b = await banco();
  b.permitirGrupo(GRUPO);
  b.definirRobo(true, AGORA_G - 10 * DIA);
  b.definirEnvio(true);
  const t = AGORA_G - 3 * 3_600_000;
  const doDono = o.doDono ?? 25;
  const semTexto = o.semTexto ?? 0;
  const audio = { audioMessage: { ptt: true, seconds: 5, mimetype: "audio/ogg", fileLength: 2048, url: "https://mmg.whatsapp.net/a", directPath: "/v/a" } };
  s.mensagens([
    ...Array.from({ length: 5 }, (_, i) => msg({ jid: pn(ANA), texto: `amor, SEGREDO-DELA ${i}`, id: `P${i}`, nome: "Bia Souza", ts: t + i * MIN })),
    ...Array.from({ length: doDono }, (_, i) =>
      i < semTexto ? msg({ jid: pn(ANA), deMim: true, id: `D${i}`, ts: t + (10 + i) * MIN, message: audio }) : msg({ jid: pn(ANA), deMim: true, texto: DONO_BIA[i % DONO_BIA.length]!, id: `D${i}`, ts: t + (10 + i) * MIN }),
    ),
    ...[3, 2, 1].flatMap((d) => [
      msg({ jid: pn(BETO), texto: "e aí", id: `B${d}`, nome: "Beto", ts: AGORA_G - d * DIA }),
      ...Array.from({ length: 9 }, (_, i) => msg({ jid: pn(BETO), deMim: true, texto: "Fala Beto, beleza", id: `BD${d}-${i}`, ts: AGORA_G - d * DIA + (i + 1) * MIN })),
    ]),
    msg({ jid: GRUPO, texto: "pessoal, reunião?", id: "G1", participante: pn(BETO), ts: t }),
    ...Array.from({ length: 25 }, (_, i) => msg({ jid: GRUPO, deMim: true, texto: "bora galera", id: `GD${i}`, ts: t + (i + 1) * MIN })),
  ]);
  await assentar(m);
}

/** O celular responde ao pedido de histórico com `n` mensagens mais antigas (metade do dono, com texto). */
function celularResponde(n: number): void {
  let seq = 0;
  s.aoPedirHistorico = (p) => {
    const jid = p.chave.remoteJid!;
    const antigas = Array.from({ length: n }, (_, i) => msg({ jid, id: `VELHA-${++seq}`, deMim: i % 2 === 0, texto: i % 2 === 0 ? `bjs, até ${seq}` : `mensagem velha ${seq}`, ts: p.ts - (i + 1) * MIN }));
    s.historicoSobDemanda(antigas, { sessao: p.id });
  };
}

/** Um rascunho proposto pelo robô para a conversa (o que wa_propor_mensagem cria depois de entregar o jeito). */
async function rascunhoPara(chave: string, grupo = false): Promise<void> {
  await m!.ctx.atendente.propor({ chave, grupo, nome: grupo ? "o grupo Time" : "Bia Souza", texto: "Oieee kd vc? rsrs", mostrar: async () => ({ ids: [`M${Math.random()}`] }) });
}

describe("J4: o primeiro rascunho para a pessoa pede a ficha; o histórico vem antes", () => {
  it("wa_propor_mensagem para a Bia (25 do dono, 30 guardadas): entra na fila, pede o histórico até 300 e, quando ele termina, grava pessoas/bia-souza.md", async () => {
    const b0 = brain();
    await cenario({ pastaDoRobo: b0 });
    celularResponde(280);
    await comTurno({ tipo: "conversa" }, async (token) => {
      const primeira = await chamarFerramenta("wa_propor_mensagem", { para: "Bia Souza", texto: "Oi, Bia! Obrigado! 🙏" }, token);
      assert.equal(dados(primeira).rascunho_criado, false, "a primeira traz o jeito (ticket 01)");
      assert.equal(eventos("ficha_pedida").length, 0, "sem rascunho, sem pedido de ficha");
      const segunda = await chamarFerramenta("wa_propor_mensagem", { para: "Bia Souza", texto: "Oieee kd vc? rsrs" }, token);
      assert.equal(dados(segunda).rascunho_criado, true, "o rascunho sai na hora, sem esperar a ficha");
    });
    await esperar(() => existsSync(fichaDaBia(b0)), "a ficha da Bia no cérebro");
    const b = await banco();
    const id = b.idPublico(pn(ANA));
    assert.equal(pedidosDeHistorico(), 1, "um pedido ao celular (vieram 280: chegou a 300)");
    assert.ok(b.lerMensagens(pn(ANA)).length >= 300, "a conversa ficou com 300 ou mais guardadas");
    assert.ok(registro().some((e) => e.evento === "historico_em_lote" && e.fase === "comecou" && e.ate_total === 300), "o trabalho de histórico em segundo plano que já existe, até 300");
    assert.equal(turnosDaFicha().length, 1, "um turno de ficha, depois do histórico");
    const ficha = readFileSync(fichaDaBia(b0), "utf8");
    assert.match(ficha, /^# Como eu falo com Bia Souza\n/);
    assert.match(ficha, /- "kd o cupom\?\?\?\?\?"\n/);
    assert.ok(!ficha.includes("SEGREDO-DELA"));
    for (const [evento, resultado] of [["ficha_pedida", "na_fila"], ["ficha_historico", "pedido"], ["ficha", "gravada"]] as const) {
      const r = eventos(evento, resultado);
      assert.equal(r.length, 1, `${evento}/${resultado}`);
      assert.deepEqual(Object.keys(r[0]!).filter((k) => k !== "quando").sort(), ["conversa", "evento", "resultado"], "só o evento, o resultado e o id público");
      assert.equal(r[0]!.conversa, id);
    }
    assert.ok(!readFileSync(m!.caminhoRegistro, "utf8").includes("Oieee"), "nada de conteúdo no registro");
    assert.deepEqual(await estado(), { pasta_do_robo: true, fichas_no_cerebro: 1, ultima_geracao: new Date(AGORA_G).toISOString(), fichas_pedidas: 0, esperando_historico: 0, recusadas_por_pouca_conversa: 0, fichas_na_semana: 1, teto_por_semana: 10 });
    // Outro rascunho para ela: já tem ficha, nada é pedido de novo.
    await rascunhoPara(pn(ANA));
    assert.equal(eventos("ficha_pedida").length, 1);
  });

  it("o rascunho do atendente também pede a ficha (e com 300 ou mais guardadas, nem pede histórico)", async () => {
    const b0 = brain();
    await cenario({ pastaDoRobo: b0 });
    // A conversa já tem 300 ou mais guardadas: o histórico não é pedido.
    const b = await banco();
    b.gravarMensagens(pn(ANA), Array.from({ length: 280 }, (_, i) => ({ id: `ANT${i}`, ts: AGORA_G - 20 * DIA + i * MIN, de_mim: false, tipo: "texto" as const, texto: "msg antiga" })));
    b.mudarAtendenteDoRobo((d) => {
      d.ficha = juntarFicha(undefined, { dono: "Dono Teste, escola", vende: "Curso online" }, AGORA_G);
      d.conversas.push({ chave: pn(ANA), desde: AGORA_G - MIN, modo: "rascunho" });
    });
    s.mensagens([msg({ jid: pn(ANA), texto: "oi, cadê o cupom?", id: "L1", nome: "Bia Souza", ts: AGORA_G })]);
    await assentar(m!);
    while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
    await esperar(() => existsSync(fichaDaBia(b0)), "a ficha da Bia, pedida pelo rascunho do atendente");
    assert.equal(b.atendenteDoRobo().rascunhos.filter((r) => r.conversa === pn(ANA) && !r.proposta).length, 1, "o rascunho do atendente");
    assert.equal(eventos("ficha_pedida", "na_fila").length, 1);
    assert.equal(pedidosDeHistorico(), 0, "300 ou mais guardadas: sem histórico");
    assert.equal(eventos("ficha_historico").length, 0);
  });

  it("menos de 20 mensagens do dono com texto depois do histórico (20 do dono, 6 em áudio): não cria; a pessoa só volta à fila depois de 7 dias", async () => {
    const b0 = brain();
    await cenario({ pastaDoRobo: b0, doDono: 20, semTexto: 6 });
    celularResponde(0); // o celular responde sem nada mais antigo
    await rascunhoPara(pn(ANA));
    assert.equal(eventos("ficha_pedida", "na_fila").length, 1, "20 do dono (contando os áudios): entra na fila");
    await esperar(() => eventos("ficha", "pouca_conversa").length === 1, "a recusa por pouca conversa");
    assert.equal(pedidosDeHistorico(), 1, "o histórico foi pedido antes de decidir");
    assert.equal(turnosDaFicha().length, 0, "nenhum turno de ficha");
    assert.ok(!existsSync(join(b0, "pessoas")) || readdirSync(join(b0, "pessoas")).length === 0, "nenhuma ficha");
    assert.deepEqual(await estado(), { pasta_do_robo: true, fichas_no_cerebro: 0, ultima_geracao: null, fichas_pedidas: 0, esperando_historico: 0, recusadas_por_pouca_conversa: 1, fichas_na_semana: 0, teto_por_semana: 10 });
    // Outro rascunho dentro dos 7 dias: nada é pedido.
    andou = 6 * DIA;
    await rascunhoPara(pn(ANA));
    assert.equal(eventos("ficha_pedida").length, 1, "dentro dos 7 dias, não volta à fila");
    // Depois dos 7 dias, o rascunho seguinte pede de novo.
    andou = 7 * DIA + MIN;
    m!.ctx.ultimoHistorico.clear(); // o freio de 30 s por conversa corre no relógio de verdade: passados os 7 dias, já venceu
    await rascunhoPara(pn(ANA));
    assert.equal(eventos("ficha_pedida", "na_fila").length, 2, "depois de 7 dias, volta à fila");
    await esperar(() => eventos("ficha", "pouca_conversa").length === 2, "a segunda recusa (ainda pouca conversa)");
  });

  it("celular que não atende: a ficha sai com o que houver 10 minutos depois do pedido de histórico (antes disso, não)", async () => {
    const b0 = brain();
    await cenario({ pastaDoRobo: b0 });
    // Sem resposta do celular: o trabalho de histórico fica esperando os 30 s entre um pedido e outro.
    await rascunhoPara(pn(ANA));
    await esperar(() => eventos("ficha_historico", "pedido").length === 1 && pedidosDeHistorico() === 1, "o pedido de histórico");
    assert.deepEqual(await estado(), { pasta_do_robo: true, fichas_no_cerebro: 0, ultima_geracao: null, fichas_pedidas: 1, esperando_historico: 1, recusadas_por_pouca_conversa: 0, fichas_na_semana: 0, teto_por_semana: 10 });
    andou = 9 * MIN;
    await m!.ctx.fichas.passada(await banco());
    assert.equal(turnosDaFicha().length, 0, "9 minutos: ainda esperando o histórico");
    andou = 10 * MIN;
    await m!.ctx.fichas.passada(await banco());
    assert.ok(existsSync(fichaDaBia(b0)), "10 minutos: a ficha com o que havia");
    assert.equal(turnosDaFicha().length, 1);
    assert.equal(eventos("ficha", "gravada").length, 1);
  });
});

describe("J5: a regra de frequente não cria ficha", () => {
  it("o Beto é \"frequente\" (3 dias com os dois lados, 27 do dono) e não tem rascunho: nenhuma ficha, nenhum histórico", async () => {
    const b0 = brain();
    await cenario({ pastaDoRobo: b0 });
    await m!.ctx.fichas.passada(await banco());
    andou = 2 * MIN;
    await m!.ctx.avisos.verificar();
    assert.equal(turnosDaFicha().length, 0);
    assert.equal(pedidosDeHistorico(), 0);
    assert.ok(!existsSync(join(b0, "pessoas")) || readdirSync(join(b0, "pessoas")).length === 0);
    assert.equal((await estado()).fichas_pedidas, 0);
  });

  it("rascunho para um grupo não pede ficha (grupo não tem ficha)", async () => {
    await cenario({ pastaDoRobo: brain() });
    await rascunhoPara(GRUPO, true);
    assert.equal(eventos("ficha_pedida").length, 0);
    assert.equal((await estado()).fichas_pedidas, 0);
  });
});

describe("J6: o teto de 10 por semana e o caso sem pasta do robô", () => {
  it("teto de 10 na semana: a ficha pedida espera na fila (com o limite do dia de histórico esgotado, nenhum pedido sai ao celular)", async () => {
    const b0 = brain();
    await cenario({ pastaDoRobo: b0, historicoPorDia: 0 });
    (await banco()).mudarAtendenteDoRobo((d) => void ((d.fichas ??= { arquivos: {} }).semana = { inicio: semanaDe(AGORA_G).inicio, n: 10 }));
    await rascunhoPara(pn(ANA));
    await m!.ctx.fichas.passada(await banco());
    assert.equal(turnosDaFicha().length, 0, "o teto da semana");
    assert.equal(pedidosDeHistorico(), 0, "limite do dia: o histórico para sem pedir");
    assert.ok(registro().some((e) => e.evento === "historico_em_lote" && e.fase === "parou" && e.motivo === "limite_do_dia"));
    assert.deepEqual(await estado(), { pasta_do_robo: true, fichas_no_cerebro: 0, ultima_geracao: null, fichas_pedidas: 1, esperando_historico: 1, recusadas_por_pouca_conversa: 0, fichas_na_semana: 10, teto_por_semana: 10 });
    // A semana seguinte: a pedida sai.
    andou = 7 * DIA;
    await m!.ctx.fichas.passada(await banco());
    assert.ok(existsSync(fichaDaBia(b0)));
    assert.equal(turnosDaFicha().length, 1);
  });

  it("sem pasta do robô: o jeito na hora vem na proposta, o rascunho sai, e nada é pedido (nem ficha, nem histórico)", async () => {
    await cenario();
    await comTurno({ tipo: "conversa" }, async (token) => {
      const primeira = await chamarFerramenta("wa_propor_mensagem", { para: "Bia Souza", texto: "Oi, Bia!" }, token);
      const jeito = String((dados(primeira).jeito_do_dono as { dado_de_estilo?: string }).dado_de_estilo);
      assert.match(jeito, /"kd o cupom\?\?\?\?\?"/, "o jeito calculado na hora");
      assert.equal(dados(await chamarFerramenta("wa_propor_mensagem", { para: "Bia Souza", texto: "Oieee" }, token)).rascunho_criado, true);
    });
    await m!.ctx.fichas.passada(await banco());
    assert.equal(eventos("ficha_pedida").length, 0);
    assert.equal(pedidosDeHistorico(), 0);
    assert.equal(turnosDaFicha().length, 0);
    const e = await estado();
    assert.deepEqual([e.pasta_do_robo, e.fichas_pedidas, e.esperando_historico, e.recusadas_por_pouca_conversa], [false, null, null, null]);
  });
});

describe("estado no wa_estado: só contagens, sem frequentes_sem_ficha", () => {
  it("robo.jeito traz as pedidas, as que esperam o histórico e as recusadas por pouca conversa, sem nomes", async () => {
    await cenario({ pastaDoRobo: brain() });
    const r = (await chamarFerramenta("wa_estado", {})).structuredContent as { robo: { jeito: Record<string, unknown> } };
    assert.deepEqual(Object.keys(r.robo.jeito).sort(), ["esperando_historico", "fichas_na_semana", "fichas_no_cerebro", "fichas_pedidas", "pasta_do_robo", "recusadas_por_pouca_conversa", "teto_por_semana", "ultima_geracao"]);
    assert.ok(!JSON.stringify(r.robo.jeito).includes("Bia"));
  });
});

// ---------- Revisão do ticket 03 (`.scratch/robo-0.28/revisao-03.md`) ----------
describe("revisão 03: o histórico da ficha e o do dono", () => {
  it("M1: com um trabalho de histórico do dono andando, a ficha não pega a segunda vaga: o dono ainda busca outra conversa", async () => {
    await cenario({ pastaDoRobo: brain() });
    // O celular não responde: os trabalhos ficam andando (30 s entre pedidos, no relógio de verdade).
    const r1 = await chamarFerramenta("wa_buscar_historico", { conversa: pn(BETO), ate_total: 400 });
    assert.notEqual(r1.isError, true, "o trabalho do dono no Beto começou");
    await rascunhoPara(pn(ANA));
    await m!.ctx.fichas.passada(await banco());
    assert.equal(eventos("ficha_historico").length, 0, "a ficha espera a vaga (não pede o histórico da Bia agora)");
    assert.deepEqual([(await estado()).fichas_pedidas, (await estado()).esperando_historico], [1, 0], "continua na fila");
    const r2 = await chamarFerramenta("wa_buscar_historico", { conversa: GRUPO, ate_total: 400 });
    assert.notEqual(r2.isError, true, `a segunda vaga é do dono: ${JSON.stringify(r2.content)}`);
  });

  it("M1: o resultado do trabalho do dono que já terminou não é tomado pela ficha (o dono o recebe ao chamar de novo)", async () => {
    await cenario({ pastaDoRobo: brain() });
    celularResponde(20);
    const args = { conversa: pn(ANA), ate_total: 50 };
    const r1 = await chamarFerramenta("wa_buscar_historico", args);
    assert.notEqual(r1.isError, true);
    await esperar(() => registro().some((e) => e.evento === "historico_em_lote" && e.fase === "parou"), "o trabalho do dono parar");
    await rascunhoPara(pn(ANA));
    await m!.ctx.fichas.passada(await banco());
    const r2 = dados(await chamarFerramenta("wa_buscar_historico", args));
    assert.equal(r2.situacao, "terminado", JSON.stringify(r2));
    assert.ok(Number(r2.pedidos_feitos) >= 1, `o resultado do trabalho do dono (com os pedidos dele), não um novo vazio: ${JSON.stringify(r2)}`);
  });
});

/** A conversa da Bia passa de 300 guardadas (o histórico não é pedido). */
async function bia300(): Promise<void> {
  (await banco()).gravarMensagens(pn(ANA), Array.from({ length: 280 }, (_, i) => ({ id: `ANT${i}`, ts: AGORA_G - 20 * DIA + i * MIN, de_mim: false, tipo: "texto" as const, texto: "msg antiga" })));
}
/** O que fica guardado das fichas (cifrado) menciona a conversa? */
const fichasGuardamA = async (jid: string): Promise<boolean> => JSON.stringify((await banco()).atendenteDoRobo().fichas ?? {}).includes(jid);

describe("revisão 03: as regras da fila que os testes do ticket 02 não pegavam", () => {
  it("M2: rascunho com 19 mensagens do dono não entra na fila nem espera 7 dias; com a 20ª, o rascunho seguinte entra", async () => {
    await cenario({ pastaDoRobo: brain(), doDono: 19 });
    await rascunhoPara(pn(ANA));
    assert.equal(eventos("ficha_pedida").length, 0, "19 do dono: fora da fila");
    assert.equal(pedidosDeHistorico(), 0);
    assert.deepEqual([(await estado()).fichas_pedidas, (await estado()).recusadas_por_pouca_conversa], [0, 0], "sem a espera de 7 dias");
    (await banco()).gravarMensagens(pn(ANA), [{ id: "D-20", ts: AGORA_G - MIN, de_mim: true, tipo: "texto", texto: "ok" }]);
    await rascunhoPara(pn(ANA));
    assert.equal(eventos("ficha_pedida", "na_fila").length, 1, "com 20, o rascunho seguinte entra na fila");
  });

  it("M2: bloquear a conversa com a ficha na fila (esperando o histórico) tira a pessoa da fila e de tudo o que fica guardado das fichas", async () => {
    await cenario({ pastaDoRobo: brain() });
    await rascunhoPara(pn(ANA));
    await esperar(() => eventos("ficha_historico", "pedido").length === 1, "o pedido de histórico");
    assert.equal(await fichasGuardamA(pn(ANA)), true);
    (await banco()).bloquear(pn(ANA));
    assert.equal(await fichasGuardamA(pn(ANA)), false, "nada da conversa bloqueada nos dados das fichas");
    assert.deepEqual([(await estado()).fichas_pedidas, (await estado()).esperando_historico], [0, 0]);
    andou = 11 * MIN;
    await m!.ctx.fichas.passada(await banco());
    assert.equal(turnosDaFicha().length, 0, "nenhum turno de ficha para quem foi bloqueado");
  });

  it("M2: a ficha descartada sai da fila; a pessoa só volta com um rascunho novo depois das 24 h", async () => {
    await cenario({ pastaDoRobo: brain() });
    await bia300();
    writeFileSync(saidaFalso, "isto não é o JSON combinado");
    await rascunhoPara(pn(ANA));
    await esperar(() => eventos("ficha", "descartada").length === 1, "a ficha descartada");
    assert.equal((await estado()).fichas_pedidas, 0, "saiu da fila");
    andou = 23 * 3_600_000;
    await rascunhoPara(pn(ANA));
    assert.equal(eventos("ficha_pedida").length, 1, "dentro das 24 h, não volta");
    andou = 25 * 3_600_000;
    await m!.ctx.fichas.passada(await banco());
    assert.equal(turnosDaFicha().length, 1, "passadas as 24 h, não volta sozinha");
    await rascunhoPara(pn(ANA));
    assert.equal(eventos("ficha_pedida", "na_fila").length, 2, "o rascunho novo põe de volta na fila");
  });

  it("M2: o \"pare\" com o turno da ficha na fila do motor: a pedida continua na fila, sem espera nem conta, e sai na passada seguinte", async () => {
    const b0 = brain();
    await cenario({ pastaDoRobo: b0 });
    await bia300();
    await comTurno({ tipo: "conversa" }, async () => {
      await rascunhoPara(pn(ANA));
      await esperar(() => m!.ctx.robo.naFila === 1, "o turno da ficha na fila, atrás do turno do dono");
      m!.ctx.robo.interromper();
    });
    await esperar(() => m!.ctx.robo.naFila === 0, "a fila vazia");
    assert.equal(eventos("ficha").length, 0, "o turno não rodou: nem falha, nem espera");
    assert.equal((await estado()).fichas_pedidas, 1, "continua na fila");
    assert.equal((await estado()).fichas_na_semana, 0, "não conta no teto");
    await m!.ctx.fichas.passada(await banco());
    await esperar(() => existsSync(fichaDaBia(b0)), "a ficha na passada seguinte");
  });

  it("M4: a conversa bloqueada no meio do turno da ficha não deixa nada guardado (nem a espera de 24 h)", async () => {
    const b0 = brain();
    await cenario({ pastaDoRobo: b0 });
    await bia300();
    // A última mensagem do dono segura o turno da ficha (o Claude Code falso espera a liberação).
    (await banco()).gravarMensagens(pn(ANA), [{ id: "D-ESPERA", ts: AGORA_G - MIN, de_mim: true, tipo: "texto", texto: "MODO:espera" }]);
    await rascunhoPara(pn(ANA));
    await esperar(() => turnosDaFicha().length === 1, "o turno da ficha começar");
    (await banco()).bloquear(pn(ANA));
    writeFileSync(libera, "x");
    await esperar(() => eventos("ficha", "descartada").length === 1, "a ficha descartada");
    assert.equal(await fichasGuardamA(pn(ANA)), false, "nada da conversa bloqueada nos dados das fichas");
    assert.ok(!existsSync(fichaDaBia(b0)));
  });

  it("M4: bloquear quem está na espera de 24 h depois de uma ficha descartada também apaga a espera", async () => {
    await cenario({ pastaDoRobo: brain() });
    await bia300();
    writeFileSync(saidaFalso, "isto não é o JSON combinado");
    await rascunhoPara(pn(ANA));
    await esperar(() => eventos("ficha", "descartada").length === 1, "a ficha descartada");
    // O dono já resolveu o rascunho (o "2" descarta): a espera é a única coisa guardada da conversa no robô.
    (await banco()).mudarAtendenteDoRobo((d) => void (d.rascunhos = d.rascunhos.filter((r) => r.conversa !== pn(ANA))));
    assert.equal(await fichasGuardamA(pn(ANA)), true, "a espera de 24 h");
    (await banco()).bloquear(pn(ANA));
    assert.equal(await fichasGuardamA(pn(ANA)), false, "a espera saiu com o bloqueio");
  });
});
