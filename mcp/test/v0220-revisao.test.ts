// 0.22.0, ticket 06: os testes da revisão do código (.scratch/robo-0.22/revisao-06.md). Um bloco por achado (M1 a M6, P1 a P9),
// mais o wa_desconectar apagando agendas.enc e avisos.enc e a regra do turno (nenhuma escrita para terceiros disponível).
// O Claude Code é SIMULADO por um executável falso, o socket é o falso e o tempo, quando importa, é um relógio falso:
// nada toca a rede. Seams: ferramentas MCP, o motor (`ctx.robo`), o porteiro, o relógio das agendas e dos avisos, o registro
// de ações, o socket falso (entra `messages.upsert`, sai `sendMessage`) e o executável falso do Claude Code.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { menorIntervaloDoCronMin, pausarAgendas, prepararAgenda, retomarAgendas, salvarAgenda } from "../src/agendas-do-robo.ts";
import { MAXIMO_DE_REPETICOES_DA_COBRANCA, pausarAvisos } from "../src/avisos-do-robo.ts";
import { ambienteDoTurno, soLeitor } from "../src/config.ts";
import { lerCron } from "../src/cron.ts";
import { ErroDeEnvioParcial } from "../src/contexto.ts";
import { PorteiroDoDono } from "../src/conversa-comigo.ts";
import { FERRAMENTAS_DO_AVISO, FERRAMENTAS_DO_TURNO, limparPastasDeTurnosAntigas, type PedidoDeTurno, type ResultadoDoTurno } from "../src/robo.ts";
import type { MensagemObservada } from "../src/transporte.ts";
import { ANA, assentar, chamar, chamarCru, clicar, conectar, conectarCliente, DONO, montar, pn, RelogioFalso, textoDe, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const FALSO = `#!/usr/bin/env node
const fs = require("fs");
const { spawn } = require("child_process");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const modo = (/MODO:(\\w+)/.exec(entrada) || [])[1] || "ok";
  const i = args.indexOf("--mcp-config");
  let config = null;
  try { config = fs.readFileSync(args[i + 1], "utf8"); } catch {}
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada, config, env: Object.keys(process.env) }) + "\\n");
  const fim = (o, codigo = 0) => { process.stdout.write(JSON.stringify(o)); process.exit(codigo); };
  if (modo === "vazio") return fim({ type: "result", is_error: false, result: "" });
  if (modo === "lixo") { process.stdout.write("Bem-vindo ao Claude Code\\n"); return process.exit(0); }
  if (modo === "cortado") { process.stdout.write('{"type":"result","is_error":false,"result":"ab'); return process.exit(0); }
  if (modo === "neto") {
    // Um neto segura a saída aberta por 3 s depois de o Claude Code sair.
    spawn(process.execPath, ["-e", "setTimeout(()=>process.exit(0),3000)"], { stdio: ["ignore", "inherit", "ignore"] });
    return fim({ type: "result", is_error: false, result: "resposta com neto" });
  }
  if (modo === "espera") {
    const t = setInterval(() => {
      if (fs.existsSync(process.env.WA_FALSO_LIBERA)) { clearInterval(t); fim({ type: "result", is_error: false, result: "texto final de reserva" }); }
    }, 20);
    return;
  }
  return fim({ type: "result", is_error: false, result: "resposta do falso" });
});
`;

const MIN = 60_000;
const HORA = 60 * MIN;
/** Hora local (o robô conta o dia e o silêncio no relógio deste computador). */
const T = (dia: number, h: number, mi = 0): number => new Date(2026, 5, dia, h, mi).getTime();

let pasta: string;
let falso: string;
let logFalso: string;
let libera: string;
let m: Montagem | undefined;
let s: SocketFalso;
let rel: RelogioFalso;
let fecharCliente: (() => Promise<void>) | undefined;
type Cliente = Awaited<ReturnType<typeof conectarCliente>>["cliente"];
let c: Cliente;
const antes: Record<string, string | undefined> = {};

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-revisao-"));
  falso = join(pasta, "claude-falso");
  logFalso = join(pasta, "log.jsonl");
  libera = join(pasta, "libera");
  writeFileSync(falso, FALSO);
  chmodSync(falso, 0o755);
  for (const k of ["WA_FALSO_LOG", "WA_FALSO_LIBERA", "WA_SO_LEITOR", "ANTHROPIC_BASE_URL"]) antes[k] = process.env[k];
  process.env.WA_FALSO_LOG = logFalso;
  process.env.WA_FALSO_LIBERA = libera;
  delete process.env.WA_SO_LEITOR;
  rel = new RelogioFalso();
  rel.agoraMs = T(10, 14);
});
afterEach(async () => {
  await fecharCliente?.();
  fecharCliente = undefined;
  await m?.fechar();
  m = undefined;
  for (const [k, v] of Object.entries(antes)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(pasta, { recursive: true, force: true });
});

const vistas = (): Array<{ args: string[]; entrada: string; config: string; env: string[] }> => (existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const registro = (): Array<Record<string, unknown>> =>
  existsSync(m!.caminhoRegistro) ? readFileSync(m!.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
const enviosBrutos = () =>
  s.chamadas.filter((x) => x.metodo === "sendMessage").map((x) => x.args[1] as { text?: string; react?: { text: string } });
const textos = (): string[] => enviosBrutos().map((e) => e.text).filter((t): t is string => t !== undefined);
const reacoes = (): string[] => enviosBrutos().map((e) => e.react?.text).filter((t): t is string => t !== undefined);
const banco = async () => (await m!.ctx.nucleo()).banco;
/**
 * Revisão P1 da 0.23.0: a chamada que a cópia leitora do turno repassa à cópia dona leva o TOKEN do turno (do mcp.json dele). Os testes
 * fazem o mesmo, com o token que o Claude Code falso viu na linha `n` do log. Sem o token, é o dono no Desktop.
 */
const doTurno = async (n: number, nome: string, args: Record<string, unknown>) => {
  const token = (JSON.parse(vistas()[n]!.config) as { mcpServers: { wa: { env: Record<string, string> } } }).mcpServers.wa.env.WA_TOKEN_DO_TURNO;
  return (await m!.ctx.ferramentas.get(nome)!.executar(args, { temTela: false, viaCanal: true, tokenDoTurno: token! })) as { isError?: boolean; content: Array<{ type: string; text?: string }> };
};
const esperar = async (cond: () => boolean, ms = 4_000): Promise<void> => {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
};

async function cenario(opcoes: { robo?: NonNullable<Parameters<typeof montar>[0]>["robo"]; avisos?: NonNullable<Parameters<typeof montar>[0]>["avisos"]; ligado?: boolean } = {}): Promise<void> {
  m = await montar({
    caminhoDoClaude: falso,
    agora: () => rel.agora(),
    ...(opcoes.avisos ? { avisos: opcoes.avisos } : {}),
    robo: { prazoMs: 5_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, agendas: { temporizador: rel }, avisos: { temporizador: rel }, ...opcoes.robo },
  });
  s = await conectar(m);
  if (opcoes.ligado ?? true) (await banco()).definirRobo(true, T(9, 0));
  const cli = await conectarCliente(m.ctx);
  c = cli.cliente;
  fecharCliente = cli.fechar;
}

/** Sobrescreve `ctx.robo.rodar` (o vigia e o relógio chamam por ele). Devolve a original. */
function trocarRodar(falsa: (pedido: PedidoDeTurno) => Promise<ResultadoDoTurno>): (pedido: PedidoDeTurno) => Promise<ResultadoDoTurno> {
  const robo = m!.ctx.robo as unknown as { rodar: (p: PedidoDeTurno) => Promise<ResultadoDoTurno> };
  const original = robo.rodar.bind(robo);
  robo.rodar = falsa;
  return original;
}
const recusaDoMotor = (motivo: "fila_cheia" | "falha"): ResultadoDoTurno => ({ ok: false, motivo, frase: "x", duracao_ms: 0, respostas_ao_dono: 0 });

async function passarAgendas(ms: number, passo = MIN): Promise<void> {
  for (let feito = 0; feito < ms; feito += passo) {
    rel.avancar(Math.min(passo, ms - feito));
    await m!.ctx.agendas.ocioso();
    await m!.ctx.avisos.ocioso();
  }
}
const agendaPorId = async (id: string) => (await banco()).agendasDoRobo().agendas.find((a) => a.id === id)!;
/** "AAAA-MM-DDTHH:MM" em UTC para uma agenda de uma vez. */
const emUtc = (ms: number): string => new Date(ms).toISOString().slice(0, 16);

// ---------- M1 ----------

describe("M1: turno de agenda ou aviso só lê (preferências, anotar, esquecer); na conversa comigo mesmo muda", () => {
  it("em turno de agenda: wa_preferencias_de_aviso só aceita ver, e wa_anotar e wa_esquecer recusam", async () => {
    await cenario();
    const turno = m!.ctx.robo.rodar({ tipo: "agenda", instrucao: "MODO:espera lista" });
    await esperar(() => vistas().length > 0);
    const acoes: Array<Record<string, unknown>> = [
      { acao: "pausar_avisos" },
      { acao: "desligar_tipo", tipo: "ligacao_perdida" },
      { acao: "marcar_para_cobrar", conversa: ANA },
      { acao: "pausar_agendas" },
      { acao: "retomar_agendas" },
    ];
    for (const a of acoes) {
      const r = await doTurno(0, "wa_preferencias_de_aviso", a);
      assert.equal(r.isError, true, JSON.stringify(a));
      assert.match(textoDe(r), /só dá para ver/);
    }
    assert.equal((await doTurno(0, "wa_preferencias_de_aviso", { acao: "ver" })).isError, undefined, "ver continua valendo");
    // 0.24.0: a agenda é do turno principal, que nem tem wa_anotar e wa_esquecer (recusa do servidor, antes da regra "só dá para ver").
    const anotar = await doTurno(0, "wa_anotar", { conversa: ANA, resumo: "x", ate: "1" });
    assert.equal(anotar.isError, true);
    assert.match(textoDe(anotar), /só dá para ver|não existe neste turno/);
    assert.equal((await doTurno(0, "wa_esquecer", { tudo: true })).isError, true);
    const b = await banco();
    assert.equal(b.avisosDoRobo().pausa, undefined);
    assert.deepEqual(b.avisosDoRobo().tipos_desligados, []);
    writeFileSync(libera, "x");
    await turno;
  });

  it("o mesmo vale no turno de aviso; fora de turno e no turno da conversa, muda como antes", async () => {
    await cenario();
    const turno = m!.ctx.robo.rodar({ tipo: "aviso", instrucao: "MODO:espera aviso" });
    await esperar(() => vistas().length > 0);
    assert.equal((await doTurno(0, "wa_preferencias_de_aviso", { acao: "pausar_avisos" })).isError, true);
    writeFileSync(libera, "x");
    await turno;
    // Fora de turno (o Claude no computador): muda.
    assert.equal((await chamarCru(c, "wa_preferencias_de_aviso", { acao: "pausar_avisos", horas: 2 })).isError, undefined);
    assert.ok((await banco()).avisosDoRobo().pausa);
    rmSync(libera);
    // No turno da conversa comigo mesmo (o dono pede): muda.
    const conversa = m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:espera pare de me avisar" });
    await esperar(() => vistas().length > 1);
    assert.equal((await chamarCru(c, "wa_preferencias_de_aviso", { acao: "desligar_tipo", tipo: "ligacao_perdida" })).isError, undefined);
    assert.deepEqual((await banco()).avisosDoRobo().tipos_desligados, ["ligacao_perdida"]);
    writeFileSync(libera, "x");
    await conversa;
  });

  it("retomar_agendas num turno de agenda não desfaz a pausa da guarda nem conta como sinal de vida", async () => {
    await cenario();
    const b = await banco();
    salvarAgenda(b, { nome: "Rotina", cron: "0 8 * * *", fuso: "UTC", instrucao: "x" }, rel.agora());
    pausarAgendas(b, rel.agora(), { por: "guarda" });
    const sinal = b.agendasDoRobo().guarda.ultimo_sinal_em;
    const turno = m!.ctx.robo.rodar({ tipo: "agenda", instrucao: "MODO:espera x" });
    await esperar(() => vistas().length > 0);
    assert.equal((await doTurno(0, "wa_preferencias_de_aviso", { acao: "retomar_agendas" })).isError, true);
    writeFileSync(libera, "x");
    await turno;
    assert.ok(b.agendasDoRobo().agendas.some((a) => a.pausada === "guarda"), "continua pausada");
    assert.equal(b.agendasDoRobo().guarda.ultimo_sinal_em, sinal);
    void retomarAgendas;
  });

  it("as instruções do turno dizem isso ao modelo", async () => {
    const { INSTRUCOES_DO_TURNO } = await import("../src/robo.ts");
    assert.match(INSTRUCOES_DO_TURNO, /agenda ou de um aviso/);
  });
});

// ---------- M2 ----------

function mensagemDoDono(texto: string, id: string): MensagemObservada & { chave: string; texto: string } {
  return { id, ts: Date.now(), jid: pn(DONO), chave: "c1", de_mim: true, grupo: false, na_conversa_comigo: true, eco: false, texto };
}

describe("M2: o pare que chega no meio da preparação do turno impede o turno", () => {
  function montarPorteiro(extra: { mensagensDa?: () => Promise<[]> } = {}) {
    const reacoesFeitas: string[] = [];
    let soltarReacao: (() => void) | undefined;
    let rodou = 0;
    const enviadas: string[] = [];
    const sinais: number[] = [];
    const porteiro = new PorteiroDoDono({
      ehDono: () => true,
      ligadoEm: async () => 0,
      filaCheia: () => false,
      rodar: async () => {
        rodou++;
        return { ok: true, texto: "x", duracao_ms: 1, respostas_ao_dono: 1, quieto: false };
      },
      mensagensDa: extra.mensagensDa ?? (async () => []),
      foiEnviadaPorNos: () => false,
      reagir: (_jid, _id, emoji) => {
        reacoesFeitas.push(emoji);
        if (emoji !== "👀") return Promise.resolve();
        return new Promise<void>((r) => (soltarReacao = r));
      },
      enviarAoDono: async (t) => void enviadas.push(t),
      registrar: () => {},
      agora: Date.now,
      interromper: () => {},
      aoSinalDoDono: () => void sinais.push(1),
      opcoes: { janelaMs: 0 },
    });
    return { porteiro, reacoesFeitas, enviadas, sinais, soltar: () => soltarReacao?.(), rodou: () => rodou };
  }

  it("pare durante o 👀: o turno não nasce, a reação vira ❌ e o dono recebe o Parei", async () => {
    const p = montarPorteiro();
    const turno = p.porteiro.ver(mensagemDoDono("faça algo longo", "A1"));
    await esperar(() => p.reacoesFeitas.length === 1);
    await p.porteiro.ver(mensagemDoDono("pare", "A2"));
    p.soltar();
    await turno;
    assert.equal(p.rodou(), 0, "nenhum turno depois do pare");
    assert.deepEqual(p.reacoesFeitas, ["👀", "❌"]);
    assert.match(p.enviadas.join(" "), /Parei/);
  });

  it("sem pare, o mesmo caminho roda o turno e termina em ✅ (o teste acima mede o pare, não um defeito do cenário)", async () => {
    const p = montarPorteiro();
    const turno = p.porteiro.ver(mensagemDoDono("oi", "B1"));
    await esperar(() => p.reacoesFeitas.length === 1);
    p.soltar();
    await turno;
    assert.equal(p.rodou(), 1);
    assert.deepEqual(p.reacoesFeitas, ["👀", "✅"]);
  });

  it("pare durante a leitura do contexto também descarta o turno", async () => {
    let soltarContexto: (() => void) | undefined;
    const p = montarPorteiro({ mensagensDa: () => new Promise<[]>((r) => (soltarContexto = () => r([]))) });
    const turno = p.porteiro.ver(mensagemDoDono("pergunta", "C1"));
    await esperar(() => p.reacoesFeitas.length === 1);
    p.soltar();
    await esperar(() => soltarContexto !== undefined);
    await p.porteiro.ver(mensagemDoDono("pare", "C2"));
    soltarContexto!();
    await turno;
    assert.equal(p.rodou(), 0);
    assert.equal(p.reacoesFeitas.at(-1), "❌");
  });

  it("no motor: o pare que chega enquanto o pedido espera o banco o recusa como interrompido, sem subir processo", async () => {
    await cenario();
    const pendente = m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok oi" });
    m!.ctx.robo.interromper();
    const r = await pendente;
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.motivo, "interrompido");
    assert.equal(vistas().length, 0);
  });
});

// ---------- M3 ----------

describe("M3: o lembrete de uma vez só conta como rodado depois de entregar", () => {
  async function lembrete(): Promise<string> {
    const b = await banco();
    return salvarAgenda(b, { nome: "Ligar para a Ana", uma_vez_em: emUtc(rel.agora() + 5 * MIN), fuso: "UTC", instrucao: "MODO:ok lembre o dono de ligar" }, rel.agora()).id;
  }

  it("fila cheia no horário: a agenda continua ligada e tenta de novo na verificação seguinte, e entrega", async () => {
    await cenario();
    const id = await lembrete();
    const original = trocarRodar(async () => recusaDoMotor("fila_cheia"));
    await passarAgendas(8 * MIN);
    let a = await agendaPorId(id);
    assert.equal(a.ligada, true, "não se desligou sem entregar");
    assert.equal(a.ja_rodou, undefined);
    assert.ok(a.proxima_em !== undefined);
    assert.deepEqual(textos(), []);
    (m!.ctx.robo as unknown as { rodar: unknown }).rodar = original;
    await passarAgendas(2 * MIN);
    a = await agendaPorId(id);
    assert.deepEqual(textos(), ["resposta do falso"], "o lembrete chegou");
    assert.equal(a.ja_rodou, true);
    assert.equal(a.ligada, false);
    assert.equal(a.ultima?.resultado, "enviado");
  });

  it("sem conseguir em 1 h, o dono é avisado de que o lembrete se perdeu", async () => {
    await cenario();
    const id = await lembrete();
    trocarRodar(async () => recusaDoMotor("fila_cheia"));
    await passarAgendas(75 * MIN);
    const a = await agendaPorId(id);
    assert.equal(a.perdida, true);
    assert.equal(a.ligada, false);
    assert.equal(textos().length, 1);
    assert.match(textos()[0]!, /Não consegui entregar o lembrete "Ligar para a Ana"/);
  });

  it("falha do próprio modelo não tenta de novo (o motor já avisou o dono): a agenda de uma vez se desliga", async () => {
    await cenario();
    const id = await lembrete();
    let chamadas = 0;
    trocarRodar(async () => (chamadas++, recusaDoMotor("falha")));
    await passarAgendas(20 * MIN);
    assert.equal(chamadas, 1);
    const a = await agendaPorId(id);
    assert.equal(a.ja_rodou, true);
    assert.equal(a.ligada, false);
  });

  it("enquanto o turno do lembrete ainda roda, a verificação seguinte não o repete", async () => {
    await cenario();
    const b = await banco();
    salvarAgenda(b, { nome: "Lento", uma_vez_em: emUtc(rel.agora() + 5 * MIN), fuso: "UTC", instrucao: "MODO:espera lembrete" }, rel.agora());
    for (let i = 0; i < 8; i++) {
      rel.avancar(MIN);
      await m!.ctx.agendas.aguardarVerificacoes();
    }
    await esperar(() => vistas().length > 0);
    for (let i = 0; i < 3; i++) {
      rel.avancar(MIN);
      await m!.ctx.agendas.aguardarVerificacoes();
    }
    assert.equal(vistas().length, 1, "um só turno");
    writeFileSync(libera, "x");
    await m!.ctx.agendas.ocioso();
    assert.deepEqual(textos(), ["texto final de reserva"]);
  });
});

// ---------- M4 ----------

describe("M4: aviso que não saiu por recusa passageira não fica visto", () => {
  async function ligacaoPerdida(): Promise<void> {
    const b = await banco();
    b.gravarMensagens(pn(ANA), [{ id: "C1", ts: rel.agora() - 24 * HORA, de_mim: false, tipo: "texto", texto: "oi" }]);
    b.definirNome(pn(ANA), "Ana", 3);
    const ts = rel.agora() - HORA;
    b.gravarEvento(pn(ANA), { id: "L1", ts, tipo: "ligacao", situacao: "perdida", video: false, em_grupo: false, atualizada_em: ts });
  }

  it("fila cheia: nada de 'visto por 24 h'; na verificação seguinte o aviso sai", async () => {
    await cenario();
    await ligacaoPerdida();
    const original = trocarRodar(async () => recusaDoMotor("fila_cheia"));
    await passarAgendas(HORA, 15 * MIN);
    assert.deepEqual((await banco()).avisosDoRobo().vistos, {});
    assert.deepEqual(textos(), []);
    (m!.ctx.robo as unknown as { rodar: unknown }).rodar = original;
    await passarAgendas(15 * MIN, 15 * MIN);
    assert.deepEqual(textos(), ["resposta do falso"]);
    assert.equal(Object.keys((await banco()).avisosDoRobo().vistos).length, 1);
  });

  it("falha do modelo continua marcando o assunto como visto por 24 h (não insiste a cada 15 min)", async () => {
    await cenario();
    await ligacaoPerdida();
    let chamadas = 0;
    trocarRodar(async () => (chamadas++, recusaDoMotor("falha")));
    await passarAgendas(2 * HORA, 15 * MIN);
    assert.equal(chamadas, 1);
    assert.equal(Object.keys((await banco()).avisosDoRobo().vistos).length, 1);
  });
});

// ---------- M5 ----------

describe("M5: teto de frequência", () => {
  it("agenda com intervalo menor que 15 min é recusada na criação, antes do formulário, com mensagem clara", async () => {
    await cenario();
    for (const cron of ["* * * * *", "*/5 * * * *", "0,10 8 * * *", "59,0 * * * *", "55,5 8,9 * * *"]) {
      const r = await chamarCru(c, "wa_agendar", { nome: "Rápida", cron, fuso: "UTC", instrucao: "x" });
      assert.equal(r.isError, true, cron);
      assert.match(textoDe(r), /mínimo de uma agenda é 15 min/, cron);
      assert.equal(r._meta?.previa, undefined, `${cron}: sem cartão`);
    }
    for (const cron of ["*/15 * * * *", "0 * * * *", "0 8 * * *", "0,30 8 * * *", "0 8,9 * * 1-5", "0,30 8,9 * * *"]) {
      const r = await chamarCru(c, "wa_agendar", { nome: "Calma", cron, fuso: "UTC", instrucao: "x" });
      assert.equal(r.isError, undefined, `${cron}: ${textoDe(r)}`);
    }
  });

  it("o menor intervalo do cron é medido pelos minutos e pelas horas seguidas", () => {
    assert.equal(menorIntervaloDoCronMin(lerCron("* * * * *")), 1);
    assert.equal(menorIntervaloDoCronMin(lerCron("*/15 * * * *")), 15);
    assert.equal(menorIntervaloDoCronMin(lerCron("0 8 * * *")), 24 * 60);
    assert.equal(menorIntervaloDoCronMin(lerCron("50 8,9 * * *")), 60);
    assert.equal(menorIntervaloDoCronMin(lerCron("50,5 8,9 * * *")), 15);
    assert.throws(() => prepararAgenda([], { nome: "x", instrucao: "y", cron: "*/10 * * * *", fuso: "UTC" }, Date.now()), /mínimo de uma agenda/);
  });

  it("o robô manda no máximo 20 mensagens ao dono por turno, e o registro anota quando o teto bate", async () => {
    await cenario();
    const turno = m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:espera muitas" });
    await esperar(() => vistas().length > 0);
    for (let i = 1; i <= 20; i++) {
      const r = await chamarCru(c, "wa_responder_ao_dono", { texto: `parte ${i}` });
      assert.equal(r.isError, undefined, `${i}: ${textoDe(r)}`);
    }
    const passou = await chamarCru(c, "wa_responder_ao_dono", { texto: "parte 21" });
    assert.equal(passou.isError, true);
    assert.match(textoDe(passou), /no máximo 20 mensagens ao dono por turno/);
    assert.equal(textos().length, 20);
    assert.ok(registro().some((l) => l.evento === "robo_teto" && l.teto === "turno"));
    writeFileSync(libera, "x");
    await turno;
  });

  it("o teto do dia (300) vale para o que o modelo manda, e o texto do próprio servidor (Parei, avisos) não é barrado", async () => {
    await cenario();
    for (let i = 0; i < 300; i++) await m!.ctx.enviarAoDono(`m${i}`, { doModelo: true });
    await assert.rejects(m!.ctx.enviarAoDono("m301", { doModelo: true }), /no máximo 300 mensagens ao dono por dia/);
    assert.ok(registro().some((l) => l.evento === "robo_teto" && l.teto === "dia"));
    await m!.ctx.enviarAoDono("Parei.");
    assert.equal(textos().at(-1), "Parei.");
  });
});

// ---------- M6 e P6 ----------

describe("M6 e P6: o ambiente do turno é lista branca", () => {
  it("o Claude Code só herda o mínimo e o token da assinatura; nenhuma chave, provedor, endereço ou cabeçalho passa", () => {
    const env = {
      PATH: "/usr/bin",
      HOME: "/Users/x",
      USER: "x",
      LOGNAME: "x",
      SHELL: "/bin/zsh",
      TMPDIR: "/tmp",
      LANG: "pt_BR.UTF-8",
      LC_ALL: "pt_BR.UTF-8",
      TZ: "America/Sao_Paulo",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-da-assinatura",
      WA_DADOS_DIR: "/dados",
      WA_LEITURA_LOCAL: "1",
      ANTHROPIC_API_KEY: "sk-1",
      ANTHROPIC_AUTH_TOKEN: "sk-2",
      ANTHROPIC_BASE_URL: "https://proxy.exemplo",
      ANTHROPIC_CUSTOM_HEADERS: "x: y",
      ANTHROPIC_FOUNDRY_API_KEY: "f",
      AWS_BEARER_TOKEN_BEDROCK: "b",
      AWS_ACCESS_KEY_ID: "a",
      CLAUDE_CODE_USE_BEDROCK: "1",
      CLAUDE_CODE_USE_VERTEX: "1",
      CLAUDE_CODE_USE_FOUNDRY: "1",
      OPENAI_API_KEY: "o",
      HTTPS_PROXY: "http://p",
    };
    const e = ambienteDoTurno(env);
    assert.deepEqual(Object.keys(e.paraOClaude).sort(), ["CLAUDE_CODE_OAUTH_TOKEN", "HOME", "LANG", "LC_ALL", "LOGNAME", "PATH", "SHELL", "TMPDIR", "TZ", "USER", "WA_DADOS_DIR", "WA_SO_LEITOR"].sort());
    assert.equal(e.paraOClaude.CLAUDE_CODE_OAUTH_TOKEN, "oauth-da-assinatura");
    assert.deepEqual(e.paraOServidor, { WA_DADOS_DIR: "/dados", WA_SO_LEITOR: "1" });
  });

  it("no turno de verdade: o processo do Claude Code não vê ANTHROPIC_BASE_URL, e a cópia leitora sobe com WA_SO_LEITOR=1", async () => {
    process.env.ANTHROPIC_BASE_URL = "https://proxy.exemplo";
    await cenario();
    const r = await m!.ctx.robo.rodar({ tipo: "teste", instrucao: "MODO:ok" });
    assert.equal(r.ok, true);
    const [v] = vistas();
    assert.ok(v!.env.includes("PATH"));
    assert.ok(!v!.env.includes("ANTHROPIC_BASE_URL"));
    assert.equal(JSON.parse(v!.config).mcpServers.wa.env.WA_SO_LEITOR, "1");
  });

  it("P6: a cópia leitora com WA_SO_LEITOR=1 não tenta o lock de novo e não vira dona quando a dona morre", async () => {
    assert.equal(soLeitor({}), false);
    assert.equal(soLeitor({ WA_SO_LEITOR: "1" }), true);
    await cenario();
    process.env.WA_SO_LEITOR = "1";
    const leitor = await montar({ dir: m!.dir, pareada: false, intervaloDoLockMs: 20, caminhoDoClaude: falso });
    try {
      await leitor.ctx.partida();
      assert.equal(leitor.ctx.papel, "leitor");
      await m!.ctx.encerrar(); // a dona morre durante o turno
      await new Promise((r) => setTimeout(r, 250));
      assert.equal(leitor.ctx.papel, "leitor", "não virou dona");
    } finally {
      await leitor.fechar();
    }
    delete process.env.WA_SO_LEITOR;
  });
});

// ---------- P1, P2, P7 ----------

describe("P1, P2 e P7: o motor fecha todo turno do mesmo jeito", () => {
  it("P1: erro inesperado no meio do turno vira falha registrada, com o último turno gravado e o tipo liberado", async () => {
    const quebrado = { args: [] as string[], get command(): string {
      throw new Error("explodiu");
    } };
    await cenario({ robo: { servidorMcp: quebrado } });
    const r = await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok oi" });
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.motivo, "falha");
    const u = (await banco()).ultimoTurno()!;
    assert.equal(u.ok, false);
    assert.equal(u.motivo, "falha");
    assert.equal(u.tipo, "conversa");
    assert.equal(m!.ctx.robo.tipoDoTurno, undefined, "o tipo não ficou preso");
    assert.ok(registro().some((l) => l.evento === "turno" && l.resultado === "falha"));
  });

  it("P2: saída que não é o JSON do Claude Code (banner, JSON cortado, vazia) é falha, nunca resposta ao dono", async () => {
    await cenario();
    for (const modo of ["lixo", "cortado"]) {
      const r = await m!.ctx.robo.rodar({ tipo: "teste", instrucao: `MODO:${modo}` });
      assert.equal(r.ok, false, modo);
      assert.equal(!r.ok && r.motivo, "falha", modo);
    }
  });

  it("P7: um neto que segura a saída aberta depois de o Claude Code sair não vira 'prazo'", async () => {
    await cenario({ robo: { prazoMs: 1_500, gracaDoExitMs: 150 } });
    const t0 = Date.now();
    const r = await m!.ctx.robo.rodar({ tipo: "teste", instrucao: "MODO:neto" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.ok && r.texto, "resposta com neto");
    assert.ok(Date.now() - t0 < 1_400, "voltou na graça curta, sem esperar o neto nem o prazo");
  });
});

// ---------- conversa: P3 e P4 ----------

describe("P3: ✅ só com entrega; envio parcial não duplica", () => {
  async function dizer(texto: string, id: string, esperarTurno = true): Promise<void> {
    s.mensagens([msg({ jid: pn(DONO), deMim: true, texto, id })]);
    await assentar(m!);
    if (esperarTurno) while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
  }

  it("modelo sem texto e sem ferramenta: a reação final é ❌, não ✅", async () => {
    await cenario();
    await dizer("MODO:vazio oi", "V1");
    assert.deepEqual(textos(), []);
    assert.deepEqual(reacoes(), ["👀", "❌"]);
  });

  it("texto final que não consegue ser enviado: ❌", async () => {
    await cenario();
    s.falharEnvioNumero = 2; // o 1º envio é o 👀; o 2º é o texto final
    await dizer("MODO:ok oi", "F1");
    assert.deepEqual(reacoes().at(-1), "❌");
  });

  it("com resposta entregue (texto final ou ferramenta), segue ✅", async () => {
    await cenario();
    await dizer("MODO:ok oi", "OK1");
    assert.deepEqual(reacoes(), ["👀", "✅"]);
    assert.deepEqual(textos(), ["resposta do falso"]);
  });

  const LONGO = `${"a".repeat(3000)}\n\n${"b".repeat(3000)}\n\n${"c".repeat(3000)}`;

  it("enviarAoDono que falha no meio devolve os ids que já saíram (ErroDeEnvioParcial)", async () => {
    await cenario();
    s.falharEnvioNumero = 2;
    await assert.rejects(m!.ctx.enviarAoDono(LONGO), (e: unknown) => e instanceof ErroDeEnvioParcial && e.ids.length === 1 && e.total === 3);
    assert.equal(textos().length, 2, "uma parte saiu e a segunda foi recusada pelo WhatsApp");
  });

  it("pela ferramenta: o modelo é avisado de quantas partes saíram, e o texto final de reserva não manda tudo de novo", async () => {
    await cenario();
    await dizer("MODO:espera conte uma história longa", "P1", false);
    await esperar(() => vistas().length > 0);
    s.falharEnvioNumero = 3; // 👀 (1), parte 1 (2), parte 2 falha (3)
    const r = await chamarCru(c, "wa_responder_ao_dono", { texto: LONGO });
    assert.equal(r.isError, true);
    assert.match(textoDe(r), /Só 1 de 3 mensagens chegaram/);
    writeFileSync(libera, "x");
    while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
    assert.equal(textos().length, 2, "a parte que saiu e a que o WhatsApp recusou; nada mais");
    assert.ok(!textos().includes("texto final de reserva"), "o texto final de reserva não foi mandado");
  });
});

describe("P4: áudio ou foto do dono, com o robô ligado, também é sinal de vida da guarda", () => {
  const semTexto = (id: string, ts = Date.now()): MensagemObservada => ({ id, ts, jid: pn(DONO), chave: "c1", de_mim: true, grupo: false, na_conversa_comigo: true, eco: false });
  function porteiro(ligadoEm: number | undefined) {
    const sinais: number[] = [];
    const recusas: unknown[] = [];
    const p = new PorteiroDoDono({
      ehDono: () => true,
      ligadoEm: async () => ligadoEm,
      filaCheia: () => false,
      rodar: async () => ({ ok: true, texto: "", duracao_ms: 0, respostas_ao_dono: 0, quieto: false }),
      mensagensDa: async () => [],
      foiEnviadaPorNos: () => false,
      reagir: async () => {},
      enviarAoDono: async () => {},
      registrar: (e) => void recusas.push(e),
      agora: Date.now,
      interromper: () => {},
      aoSinalDoDono: () => void sinais.push(1),
      opcoes: { janelaMs: 0 },
    });
    return { p, sinais, recusas };
  }

  it("robô ligado: conta como sinal; a mensagem segue recusada com o motivo so_texto, sem turno", async () => {
    const { p, sinais, recusas } = porteiro(0);
    await p.ver(semTexto("S1"));
    assert.equal(sinais.length, 1);
    assert.ok(recusas.some((r) => (r as { motivo?: string }).motivo === "so_texto"));
  });

  it("robô desligado, ou mensagem de antes de ligar: não conta", async () => {
    const a = porteiro(undefined);
    await a.p.ver(semTexto("S2"));
    assert.equal(a.sinais.length, 0);
    const b = porteiro(Date.now() + 60_000);
    await b.p.ver(semTexto("S3"));
    assert.equal(b.sinais.length, 0);
  });
});

// ---------- P5 ----------

describe("P5: pastas wa-turno-* antigas saem do temporário", () => {
  it("apaga só as antigas com esse nome", () => {
    const base = mkdtempSync(join(tmpdir(), "wa-tmp-"));
    try {
      const velho = join(base, "wa-turno-velho");
      const novo = join(base, "wa-turno-novo");
      const outro = join(base, "outra-coisa");
      for (const d of [velho, novo, outro]) mkdirSync(d);
      const ontem = new Date(Date.now() - 24 * HORA);
      utimesSync(velho, ontem, ontem);
      utimesSync(outro, ontem, ontem);
      assert.equal(limparPastasDeTurnosAntigas(Date.now(), { pasta: base }), 1);
      assert.equal(existsSync(velho), false);
      assert.equal(existsSync(novo), true, "a de um turno em andamento fica");
      assert.equal(existsSync(outro), true, "só o prefixo wa-turno-");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

// ---------- P8 ----------

describe("P8: a consulta do número de um LID à Baileys tem prazo", () => {
  it("uma consulta que nunca volta não trava o recebimento", { timeout: 20_000 }, async () => {
    await cenario();
    (s as unknown as { signalRepository: { lidMapping: { getPNForLID: () => Promise<never> } } }).signalRepository.lidMapping.getPNForLID = () => new Promise<never>(() => {});
    s.mensagens([msg({ jid: "5550001@lid", texto: "oi, sou eu", id: "LID1", nome: "Beto" })]);
    const terminou = await Promise.race([assentar(m!).then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 10_000))]);
    assert.equal(terminou, true, "o recebimento terminou mesmo com a Baileys muda");
  });
});

// ---------- P9 ----------

describe("P9: o mesmo aviso de 'lida sem resposta' para depois de 3 vezes", () => {
  it("avisa a cada 24 h, três vezes no total", { timeout: 60_000 }, async () => {
    await cenario({ avisos: { horasDeSilencio: null }, robo: { avisos: { temporizador: rel, intervaloMs: HORA } } });
    const b = await banco();
    const lida = rel.agora() - 30 * HORA;
    b.gravarMensagens(pn(ANA), [{ id: "M1", ts: lida - 5 * MIN, de_mim: true, tipo: "texto", texto: "posso ir?", leitura: { entregue_em: lida - 4 * MIN, lida_em: lida } }]);
    b.definirNome(pn(ANA), "Ana", 3);
    assert.equal((await chamar(c, "wa_cobrar_resposta", { conversa: pn(ANA) })).marcada, true);
    await passarAgendas(6 * 24 * HORA, HORA);
    assert.equal(textos().length, MAXIMO_DE_REPETICOES_DA_COBRANCA);
    assert.equal(MAXIMO_DE_REPETICOES_DA_COBRANCA, 3);
  });
});

// ---------- wa_desconectar ----------

describe("wa_desconectar apaga as agendas e o estado dos avisos", () => {
  it("agendas.enc e avisos.enc existem antes e somem depois; as agendas voltam às duas prontas", async () => {
    await cenario();
    const b = await banco();
    salvarAgenda(b, { nome: "Minha rotina", cron: "0 9 * * *", fuso: "UTC", instrucao: "x" }, rel.agora());
    pausarAvisos(b, {});
    const dados = m!.config.dirDados;
    assert.ok(existsSync(join(dados, "agendas.enc")), "agendas.enc criado");
    assert.ok(existsSync(join(dados, "avisos.enc")), "avisos.enc criado");
    const previa = await chamarCru(c, "wa_desconectar");
    const r = await clicar(c, previa);
    assert.equal(r.isError, undefined, textoDe(r));
    await m!.ctx.transporte!.esperar();
    assert.equal(existsSync(join(dados, "agendas.enc")), false, "agendas.enc apagado");
    assert.equal(existsSync(join(dados, "avisos.enc")), false, "avisos.enc apagado");
    const depois = (await banco()).agendasDoRobo().agendas.map((a) => a.id);
    assert.deepEqual(depois, ["brief-das-8h", "resumo-dos-grupos-18h"]);
    assert.equal((await banco()).avisosDoRobo().pausa, undefined);
  });
});

// ---------- critério do ticket ----------

describe("critério do ticket: nenhuma ferramenta de escrita para terceiros no turno do robô", () => {
  it("o conjunto permitido é exatamente o esperado, e toda ferramenta que muda algo é só local ou só para o dono", async () => {
    await cenario();
    // 0.24.0: o principal só recebe responder ao dono, perguntar ao leitor, propor mensagem e as preferências; o aviso segue com o conjunto de antes.
    // 0.26.0, ticket 04: + trocar o modo de um grupo (local; ampliar barra com o porteiro aceso) e entregar o resumo de insights (só ao dono).
    // 0.30.0, ticket 03: + o papel do dono num grupo (local; escrever barra com o porteiro aceso).
    assert.deepEqual([...FERRAMENTAS_DO_TURNO].sort(), ["wa_entregar_resumo_de_insights", "wa_modo_do_grupo", "wa_papel_no_grupo", "wa_perguntar_ao_leitor", "wa_preferencias_de_aviso", "wa_propor_mensagem", "wa_responder_ao_dono"]);
    assert.deepEqual(
      [...FERRAMENTAS_DO_AVISO].sort(),
      ["wa_anotar", "wa_buscar", "wa_esquecer", "wa_estado", "wa_ler_conversa", "wa_listar_conversas", "wa_listar_grupos", "wa_marcar_resumo", "wa_memoria", "wa_preferencias_de_aviso", "wa_responder_ao_dono"].sort(),
    );
    const todas = (await c.listTools()).tools;
    const registradas = new Set(todas.map((t) => t.name));
    for (const nome of FERRAMENTAS_DO_TURNO) assert.ok(registradas.has(nome), `${nome} existe`);
    // O que o servidor chama de escrita (alvo: outra pessoa, o WhatsApp ou o computador fora do cofre) nunca está permitido.
    const paraTerceiros = ["wa_responder", "wa_responder_lote", "wa_iniciar_conversa", "wa_enviar_arquivo", "wa_enquete", "wa_reagir", "wa_editar", "wa_apagar", "wa_encaminhar", "wa_figurinha", "wa_confirmar", "wa_confirmar_tela", "wa_cancelar", "wa_envio", "wa_robo", "wa_desconectar", "wa_parear", "wa_agendar", "wa_desagendar", "wa_pausar_agenda", "wa_abrir_midia", "wa_transcrever", "wa_buscar_historico", "wa_escolher_grupos", "wa_bloquear_conversas", "wa_cobrar_resposta"];
    for (const nome of paraTerceiros) assert.ok(!FERRAMENTAS_DO_TURNO.includes(nome), `${nome} não pode estar no turno`);
    // Toda ferramenta permitida que não é só leitura está na lista curta (memória local, preferências e a fala ao dono).
    const naoSoLeitura = todas.filter((t) => FERRAMENTAS_DO_TURNO.includes(t.name) && t.annotations?.readOnlyHint !== true).map((t) => t.name).sort();
    // 0.24.0: wa_perguntar_ao_leitor (roda o leitor) e wa_propor_mensagem (cria rascunho local) entram na lista curta; nenhuma envia a ninguém.
    assert.deepEqual(naoSoLeitura, ["wa_entregar_resumo_de_insights", "wa_modo_do_grupo", "wa_papel_no_grupo", "wa_perguntar_ao_leitor", "wa_preferencias_de_aviso", "wa_propor_mensagem", "wa_responder_ao_dono"].filter((n) => naoSoLeitura.includes(n)));
    assert.ok(naoSoLeitura.includes("wa_responder_ao_dono"));
    // wa_responder_ao_dono não tem como apontar para outra pessoa: nenhum parâmetro de destino.
    const fala = todas.find((t) => t.name === "wa_responder_ao_dono")!.inputSchema as { properties: Record<string, unknown> };
    assert.deepEqual(Object.keys(fala.properties), ["texto"]);
  });
});
