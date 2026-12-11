// 0.22.0, ticket 05: avisos proativos. J6: o aviso de "lida sem resposta" (e os outros gatilhos) respeita silêncio,
// limite diário, assunto sem repetir e pausa; a restrição da conta sempre avisa. J10: o gatilho que aparece no silêncio
// fica guardado e sai junto, num aviso só, quando o silêncio acaba (conta um no limite); "não me avisa mais de ligação
// perdida" desliga esse tipo pela ferramenta de preferências. O Claude Code é SIMULADO, o socket é o falso e o tempo é um
// relógio falso (hora local, como o resto do robô): nada dorme de verdade e nada toca a rede.
// Seams: o vigia (`ctx.avisos`, com o relógio falso), as ferramentas MCP (wa_cobrar_resposta, wa_preferencias_de_aviso,
// wa_estado), o banco (semear mensagens, ligações, compromissos e o alerta como o transporte os deixaria), o socket falso
// (o que sai por `sendMessage`), o executável falso do Claude Code e o registro de ações.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { lerHorasDeSilencio, lerHorasParaCobrar, lerLimiteDeAvisos } from "../src/config.ts";
import { INSTRUCOES_DO_TURNO } from "../src/robo.ts";
import { ANA, assentar, BETO, chamar, chamarCru, conectar, conectarCliente, DONO, GRUPO, montar, pn, RelogioFalso, textoDe, type Montagem, type OpcoesMontagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const FALSO = `#!/usr/bin/env node
const fs = require("fs");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada }) + "\\n");
  const modo = process.env.WA_FALSO_MODO || "ok";
  const fim = (o, codigo = 0) => { process.stdout.write(JSON.stringify(o)); process.exit(codigo); };
  if (modo === "quieto") return fim({ type: "result", is_error: false, result: "SEM_NOVIDADE" });
  if (modo === "espera") {
    const t = setInterval(() => {
      if (fs.existsSync(process.env.WA_FALSO_LIBERA)) { clearInterval(t); fim({ type: "result", is_error: false, result: "texto final que não deve repetir" }); }
    }, 20);
    return;
  }
  if (modo === "erro") { process.stderr.write("deu ruim"); return process.exit(2); }
  return fim({ type: "result", is_error: false, result: "aviso do falso" });
});
`;

const MIN = 60_000;
const HORA = 60 * MIN;
/** Hora local (o robô conta o dia e o silêncio no relógio deste computador). */
const T = (dia: number, h: number, mi = 0): number => new Date(2026, 5, dia, h, mi).getTime();

let pasta: string;
let falso: string;
let logFalso: string;
let m: Montagem | undefined;
let s: SocketFalso;
let rel: RelogioFalso;
let fecharCliente: (() => Promise<void>) | undefined;
type Cliente = Awaited<ReturnType<typeof conectarCliente>>["cliente"];
let c: Cliente;
const antes: Record<string, string | undefined> = {};

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-avisos-"));
  falso = join(pasta, "claude-falso");
  logFalso = join(pasta, "log.jsonl");
  writeFileSync(falso, FALSO);
  chmodSync(falso, 0o755);
  for (const k of ["WA_FALSO_LOG", "WA_FALSO_MODO", "WA_FALSO_LIBERA"]) antes[k] = process.env[k];
  process.env.WA_FALSO_LOG = logFalso;
  process.env.WA_FALSO_LIBERA = join(pasta, "libera");
  delete process.env.WA_FALSO_MODO;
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

const turnosVistos = (): Array<{ args: string[]; entrada: string }> => (existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const registro = (): Array<Record<string, unknown>> =>
  existsSync(m!.caminhoRegistro) ? readFileSync(m!.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
const textos = (): string[] =>
  s.chamadas
    .filter((x) => x.metodo === "sendMessage")
    .map((x) => (x.args[1] as { text?: string }).text)
    .filter((t): t is string => t !== undefined);
const banco = async () => (await m!.ctx.nucleo()).banco;

async function cenario(opcoes: Pick<NonNullable<OpcoesMontagem["avisos"]>, "horasDeSilencio" | "limiteDeAvisos" | "horasParaCobrar"> & { conversa?: NonNullable<OpcoesMontagem["robo"]>["conversa"] } = {}): Promise<void> {
  const { conversa, ...avisos } = opcoes;
  m = await montar({
    caminhoDoClaude: falso,
    agora: () => rel.agora(),
    avisos,
    robo: { prazoMs: 5_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, avisos: { temporizador: rel }, ...(conversa ? { conversa } : {}) },
  });
  s = await conectar(m);
  (await banco()).definirRobo(true, T(9, 0));
  const cli = await conectarCliente(m.ctx);
  c = cli.cliente;
  fecharCliente = cli.fechar;
}

/** Avança o relógio falso de 15 em 15 min (o intervalo dos avisos), esperando cada verificação terminar. */
async function passar(ms: number, passo = 15 * MIN): Promise<void> {
  for (let feito = 0; feito < ms; feito += passo) {
    rel.avancar(Math.min(passo, ms - feito));
    await m!.ctx.avisos.ocioso();
  }
}
/** Anda até a hora local pedida (no máximo um dia à frente), de 15 em 15 min. */
async function ate(dia: number, h: number, mi = 0): Promise<void> {
  await passar(T(dia, h, mi) - rel.agora());
}

// ---------- semear o que o transporte deixaria no banco ----------

/** Minha mensagem, lida há `horasAtras` horas, sem resposta (a última da conversa). */
async function minhaLida(jid: string, horasAtras: number, id = "M1", nome?: string): Promise<void> {
  const b = await banco();
  const lida = rel.agora() - horasAtras * HORA;
  b.gravarMensagens(jid, [{ id, ts: lida - 5 * MIN, de_mim: true, tipo: "texto", texto: "posso ir?", leitura: { entregue_em: lida - 4 * MIN, lida_em: lida } }]);
  if (nome) b.definirNome(jid, nome, 3);
}
async function eleRespondeu(jid: string, id = "R1"): Promise<void> {
  (await banco()).gravarMensagens(jid, [{ id, ts: rel.agora(), de_mim: false, tipo: "texto", texto: "pode vir sim" }]);
}
async function conversaRecente(jid: string, diasAtras = 1, nome?: string): Promise<void> {
  const b = await banco();
  b.gravarMensagens(jid, [{ id: `C${jid.slice(0, 6)}${diasAtras}`, ts: rel.agora() - diasAtras * 24 * HORA, de_mim: false, tipo: "texto", texto: "oi" }]);
  if (nome) b.definirNome(jid, nome, 3);
}
async function ligacao(jid: string, situacao: "perdida" | "atendida" | "recebida" | "recusada", horasAtras = 1, emGrupo = false): Promise<void> {
  const ts = rel.agora() - horasAtras * HORA;
  (await banco()).gravarEvento(jid, { id: `L${ts}${situacao}`, ts, tipo: "ligacao", situacao, video: false, em_grupo: emGrupo, atualizada_em: ts });
}
/** Compromisso em aberto com prazo no dia (AAAA-MM-DD), numa mensagem de `ha` dias atrás. */
async function compromisso(jid: string, prazo: string, id = "K1", diasAtras = 4): Promise<void> {
  const b = await banco();
  b.gravarMensagens(jid, [{ id, ts: rel.agora() - diasAtras * 24 * HORA, de_mim: true, tipo: "texto", texto: "te mando a proposta" }]);
  const r = b.anotar(jid, { compromissos: [{ tipo: "promessa", quem_deve: "dono", o_que: "enviar a proposta", mensagem_id: id, citacao: "te mando a proposta", prazo }] }, rel.agora());
  assert.deepEqual(r.recusados, [], JSON.stringify(r.recusados));
}
const dia = (n: number): string => `2026-06-${String(n).padStart(2, "0")}`;
async function marcar(jid: string): Promise<Record<string, unknown>> {
  return chamar(c, "wa_cobrar_resposta", { conversa: jid });
}
const pref = (args: Record<string, unknown>) => chamar(c, "wa_preferencias_de_aviso", args);
const estadoAvisos = async () => ((await chamar(c, "wa_estado")).robo as { avisos: Record<string, any> }).avisos;

describe("configuração dos avisos: horas de silêncio, limite por dia e horas para cobrar", () => {
  it("horas de silêncio: lê '22-8', '22h às 8h', '22:00-08:00'; vazio vale o padrão; 'nenhum' ou início = fim desliga; inválido vale o padrão com aviso", () => {
    const avisos: string[] = [];
    assert.deepEqual(lerHorasDeSilencio("", avisos), { inicio: 22, fim: 8 });
    assert.deepEqual(lerHorasDeSilencio("22-8", avisos), { inicio: 22, fim: 8 });
    assert.deepEqual(lerHorasDeSilencio("23h às 7h", avisos), { inicio: 23, fim: 7 });
    assert.deepEqual(lerHorasDeSilencio("22:00 - 08:00", avisos), { inicio: 22, fim: 8 });
    assert.deepEqual(lerHorasDeSilencio("0-6", avisos), { inicio: 0, fim: 6 });
    assert.equal(lerHorasDeSilencio("nenhum", avisos), null);
    assert.equal(lerHorasDeSilencio("8-8", avisos), null);
    assert.deepEqual(avisos, []);
    assert.deepEqual(lerHorasDeSilencio("25-8", avisos), { inicio: 22, fim: 8 });
    assert.deepEqual(lerHorasDeSilencio("de noite", avisos), { inicio: 22, fim: 8 });
    assert.equal(avisos.length, 2);
  });

  it("limite de avisos por dia (padrão 5, de 0 a 50) e horas para cobrar (padrão 24, de 1 a 720), no jeito dos outros campos", () => {
    const avisos: string[] = [];
    assert.equal(lerLimiteDeAvisos("", avisos), 5);
    assert.equal(lerLimiteDeAvisos("3", avisos), 3);
    assert.equal(lerLimiteDeAvisos("8.0", avisos), 8);
    assert.equal(lerLimiteDeAvisos("0", avisos), 0);
    assert.equal(lerHorasParaCobrar("", avisos), 24);
    assert.equal(lerHorasParaCobrar("12", avisos), 12);
    assert.deepEqual(avisos, []);
    assert.equal(lerLimiteDeAvisos("abc", avisos), 5);
    assert.equal(lerLimiteDeAvisos("51", avisos), 50);
    assert.equal(lerHorasParaCobrar("0", avisos), 24);
    assert.equal(lerHorasParaCobrar("721", avisos), 720);
    assert.equal(avisos.length, 4);
  });

  it("os três campos estão no manifest, no jeito dos que já existem, e o env os leva", () => {
    const manifesto = JSON.parse(readFileSync(new URL("../mcpb/manifest.json", import.meta.url), "utf8"));
    for (const k of ["WA_HORAS_DE_SILENCIO", "WA_LIMITE_DE_AVISOS", "WA_HORAS_PARA_COBRAR"]) {
      const campo = manifesto.user_config[k];
      assert.ok(campo, k);
      assert.equal(campo.required, false);
      assert.notEqual(campo.sensitive, true);
      assert.match(campo.title, /^[\x20-\x7e]+$/);
      assert.equal(manifesto.server.mcp_config.env[k], `\${user_config.${k}}`);
    }
    assert.equal(manifesto.user_config.WA_HORAS_DE_SILENCIO.type, "string");
    assert.equal(manifesto.user_config.WA_HORAS_DE_SILENCIO.default, "22-8");
    assert.equal(manifesto.user_config.WA_LIMITE_DE_AVISOS.default, 5);
    assert.equal(manifesto.user_config.WA_HORAS_PARA_COBRAR.default, 24);
    const nomes = manifesto.tools.map((t: { name: string }) => t.name);
    assert.ok(nomes.includes("wa_preferencias_de_aviso") && nomes.includes("wa_cobrar_resposta"));
  });
});

describe("J6: os gatilhos (verificação local, sem modelo; o modelo só redige quando há gatilho)", () => {
  it("sem gatilho, nunca chama o modelo, por mais verificações que passem", async () => {
    await cenario();
    await conversaRecente(pn(ANA), 1, "Ana");
    await marcar(pn(ANA));
    await passar(10 * HORA);
    assert.equal(turnosVistos().length, 0);
    assert.deepEqual(textos(), []);
  });

  it("minha mensagem lida há mais de 24 h sem resposta, numa conversa marcada para cobrar: o turno redige e o aviso vai ao dono, sem formulário", async () => {
    await cenario();
    await minhaLida(pn(ANA), 26, "M1", "Ana Paula");
    await marcar(pn(ANA));
    await passar(15 * MIN);
    const turnos = turnosVistos();
    assert.equal(turnos.length, 1);
    assert.match(turnos[0]!.entrada, /lida_sem_resposta/);
    assert.match(turnos[0]!.entrada, /Ana Paula/);
    assert.match(turnos[0]!.entrada, /SEM_NOVIDADE/, "o aviso é instruído sobre o marcador");
    assert.doesNotMatch(turnos[0]!.entrada, new RegExp(ANA), "o número não vai ao modelo");
    assert.deepEqual(textos(), ["aviso do falso"]);
    const envio = s.chamadas.filter((x) => x.metodo === "sendMessage" && (x.args[1] as { text?: string }).text !== undefined);
    assert.equal(envio[0]!.args[0], pn(DONO), "só para o dono, na conversa comigo mesmo");
  });

  it("só a conversa marcada, só se passou do prazo (campo das horas para cobrar) e só enquanto a pessoa não respondeu", async () => {
    await cenario({ horasParaCobrar: 12 });
    await minhaLida(pn(ANA), 20, "M1", "Ana");
    await minhaLida(pn(BETO), 6, "M2", "Beto");
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 0, "nenhuma marcada");
    await marcar(pn(BETO));
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 0, "lida há 6 h: ainda dentro das 12 h");
    await marcar(pn(ANA));
    await eleRespondeu(pn(ANA));
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 0, "a pessoa respondeu");
    // Sem recibo de leitura (só entregue) também não conta como lida.
    (await banco()).gravarMensagens(pn(BETO), [{ id: "M3", ts: rel.agora() - 30 * HORA, de_mim: true, tipo: "texto", texto: "oi", leitura: { entregue_em: rel.agora() - 30 * HORA } }]);
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 0);
  });

  it("compromisso com prazo hoje ou vencido avisa; com prazo depois, cumprido ou muito antigo não", async () => {
    await cenario();
    await conversaRecente(pn(ANA), 1, "Ana");
    await compromisso(pn(ANA), dia(11), "K1");
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 0, "prazo amanhã: ainda não");
    await ate(11, 9, 0);
    assert.equal(turnosVistos().length, 1, "prazo hoje");
    assert.match(turnosVistos()[0]!.entrada, /compromisso/);
    await compromisso(pn(BETO), dia(8), "K2", 6);
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 2, "vencido (3 dias)");
    // Cumprido não avisa.
    const b = await banco();
    const id = b.compromissos(pn(BETO))[0]!.id;
    b.anotar(pn(BETO), { fechar: [{ id, estado: "cumprido" }] }, rel.agora());
    await passar(25 * HORA);
    const depois = turnosVistos().filter((t) => /Beto/.test(t.entrada)).length;
    assert.equal(depois, 0);
  });

  it("ligação perdida de contato com conversa nos últimos 30 dias avisa; atendida, recusada, em grupo ou de quem não conversa há mais de 30 dias não", async () => {
    await cenario();
    await conversaRecente(pn(ANA), 3, "Ana");
    await conversaRecente(pn(BETO), 40, "Beto");
    await ligacao(pn(ANA), "atendida");
    await ligacao(pn(ANA), "recusada");
    await ligacao(pn(ANA), "recebida");
    await ligacao(pn(BETO), "perdida");
    (await banco()).permitirGrupo(GRUPO);
    await ligacao(GRUPO, "perdida", 1, true);
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 0);
    await ligacao(pn(ANA), "perdida", 0.5);
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 1);
    assert.match(turnosVistos()[0]!.entrada, /ligacao_perdida/);
    assert.match(turnosVistos()[0]!.entrada, /Ana/);
  });

  it("vários gatilhos da mesma verificação vão juntos, num aviso só", async () => {
    await cenario();
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    await conversaRecente(pn(BETO), 2, "Beto");
    await ligacao(pn(BETO), "perdida", 1);
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 1);
    assert.match(turnosVistos()[0]!.entrada, /lida_sem_resposta/);
    assert.match(turnosVistos()[0]!.entrada, /ligacao_perdida/);
    assert.equal((await estadoAvisos()).hoje, 1);
  });

  it("só a cópia dona com o robô ligado e o WhatsApp conectado verifica; leitora nunca arma o relógio", async () => {
    await cenario();
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    (await banco()).definirRobo(false, rel.agora());
    await passar(30 * MIN);
    assert.equal(turnosVistos().length, 0, "robô desligado");
    (await banco()).definirRobo(true, rel.agora());
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 1);
    // A cópia leitora (mesma pasta, outro processo simulado) não arma o relógio dos avisos.
    const rel2 = new RelogioFalso();
    rel2.agoraMs = rel.agora();
    const leitor = await montar({ dir: m!.dir, pareada: false, intervaloDoLockMs: 20, caminhoDoClaude: falso, agora: () => rel2.agora(), robo: { avisos: { temporizador: rel2 } } });
    try {
      await leitor.ctx.partida();
      assert.equal(leitor.ctx.papel, "leitor");
      assert.equal(rel2.pendentes.length, 0);
    } finally {
      await leitor.ctx.encerrar();
    }
  });

  it("o Mac acabou de acordar: espera até a verificação seguinte (o relógio pulou bem mais que o intervalo)", async () => {
    await cenario();
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    rel.avancar(2 * HORA);
    await m!.ctx.avisos.ocioso();
    assert.equal(turnosVistos().length, 0, "acabou de acordar");
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 1);
  });
});

describe("J6: freios (silêncio, limite diário, assunto sem repetir, pausa)", () => {
  it("assunto sem repetir: o mesmo gatilho não avisa de novo em 24 h; passadas as 24 h, avisa", async () => {
    await cenario();
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 1);
    assert.equal(rel.agora(), T(10, 14, 15));
    await ate(11, 14, 0);
    assert.equal(turnosVistos().length, 1, "ainda dentro das 24 h");
    await ate(11, 14, 30);
    assert.equal(turnosVistos().length, 2, "passadas as 24 h, avisa de novo");
  });

  it("limite diário: depois de N avisos no dia, o resto espera o dia seguinte", async () => {
    await cenario({ limiteDeAvisos: 2 });
    await conversaRecente(pn(BETO), 1, "Beto");
    await minhaLida(pn(ANA), 30, "A1", "Ana");
    await marcar(pn(ANA));
    await passar(15 * MIN);
    await ligacao(pn(BETO), "perdida", 0.1);
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 2);
    assert.equal((await estadoAvisos()).hoje, 2);
    await compromisso(pn(ANA), dia(10), "K1");
    await passar(2 * HORA);
    assert.equal(turnosVistos().length, 2, "limite do dia atingido");
    await ate(11, 8, 30);
    assert.equal(turnosVistos().length, 3, "no dia seguinte sai");
    assert.equal((await estadoAvisos()).hoje, 1);
  });

  it("limite 0 desliga os avisos comuns (a restrição continua)", async () => {
    await cenario({ limiteDeAvisos: 0 });
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    await passar(2 * HORA);
    assert.equal(turnosVistos().length, 0);
  });

  it("pausa: pausar por horas ou até uma data segura os avisos; retomar os devolve", async () => {
    await cenario();
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    const p = await pref({ acao: "pausar_avisos", ate: dia(11) });
    assert.match(String(p.para_o_claude), /paus/i);
    assert.equal((await estadoAvisos()).pausa.ativa, true);
    await passar(8 * HORA);
    assert.equal(turnosVistos().length, 0, "pausado");
    await ate(11, 8, 30);
    assert.equal(turnosVistos().length, 1, "acabou a pausa e o silêncio: sai");
    assert.equal((await estadoAvisos()).pausa.ativa, false);

    await ligacao(pn(ANA), "perdida", 0.1);
    await pref({ acao: "pausar_avisos", horas: 2 });
    await passar(HORA);
    assert.equal(turnosVistos().length, 1);
    await passar(HORA + 15 * MIN);
    assert.equal(turnosVistos().length, 2, "passou das 2 h");

    // Sem prazo: vale até retomar.
    await pref({ acao: "pausar_avisos" });
    const e = await estadoAvisos();
    assert.equal(e.pausa.ativa, true);
    assert.equal(e.pausa.ate, null);
    await ligacao(pn(ANA), "perdida", 0.1);
    await passar(3 * HORA);
    assert.equal(turnosVistos().length, 2);
    await pref({ acao: "retomar_avisos" });
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 3);
  });

  it('a frase "pausa avisos até amanhã" chega ao robô: a ferramenta de preferências é do turno e as instruções dizem como pausar', async () => {
    assert.match(INSTRUCOES_DO_TURNO, /wa_preferencias_de_aviso/);
    assert.match(INSTRUCOES_DO_TURNO, /pausa/i);
    await cenario();
    (await banco()).definirRobo(true, T(9, 0));
    s.mensagens([msg({ jid: pn(DONO), deMim: true, texto: "pausa avisos até amanhã", id: "D1", ts: rel.agora() })]);
    await assentar(m!);
    while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
    const args = turnosVistos()[0]!.args;
    const permitidas = args.slice(args.indexOf("--allowedTools") + 1);
    assert.ok(permitidas.includes("mcp__wa__wa_preferencias_de_aviso"));
  });

  it("silêncio (22h às 8h): o gatilho não vira aviso na hora; depois do silêncio, sai", async () => {
    rel.agoraMs = T(10, 21, 0);
    await cenario();
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    await ate(10, 21, 45);
    assert.equal(turnosVistos().length, 1, "21h45 ainda não é silêncio");
    await ligacao(pn(ANA), "perdida", 0.1);
    await ate(10, 22, 30);
    assert.equal(turnosVistos().length, 1, "22h30: silêncio");
    assert.deepEqual(textos(), ["aviso do falso"]);
    await ate(11, 7, 45);
    assert.equal(turnosVistos().length, 1);
    await ate(11, 8, 15);
    assert.equal(turnosVistos().length, 2, "8h: o silêncio acabou");
  });

  it("restrição da conta avisa sempre, na hora: no silêncio, com o limite estourado e com os avisos pausados, e uma vez só", async () => {
    await cenario({ limiteDeAvisos: 1 });
    // Gasta o limite do dia e pausa os avisos.
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 1);
    await pref({ acao: "pausar_avisos" });
    await ate(10, 23, 0);
    (await banco()).registrarAlerta({ tipo: "restricao", em: rel.agora(), codigo: 463 }, true);
    await passar(15 * MIN);
    const turnos = turnosVistos();
    assert.equal(turnos.length, 2, "a restrição saiu mesmo no silêncio, no limite e com os avisos pausados");
    assert.match(turnos[1]!.entrada, /restricao/);
    assert.doesNotMatch(turnos[1]!.entrada, /SEM_NOVIDADE/, "o aviso de restrição nunca é quieto");
    assert.equal(textos().length, 2);
    await passar(3 * HORA);
    assert.equal(turnosVistos().length, 2, "avisa uma vez por alerta");
    // Um alerta novo avisa de novo.
    (await banco()).registrarAlerta({ tipo: "restricao", em: rel.agora(), codigo: 403 }, true);
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 3);
  });

  it("restrição: se o modelo falha, o dono recebe a frase do alerta mesmo assim", async () => {
    await cenario();
    process.env.WA_FALSO_MODO = "erro";
    (await banco()).registrarAlerta({ tipo: "restricao", em: rel.agora(), codigo: 463 }, true);
    await passar(15 * MIN);
    const t = textos();
    assert.ok(t.some((x) => /restringiu/.test(x)), JSON.stringify(t));
    assert.ok(!t.some((x) => /Claude Code deu erro/.test(x)), "o aviso de falha do turno não vaza por causa de um aviso");
  });

  it("aviso sem novidade não sai (marcador), não conta no limite e não repete a chamada ao modelo na verificação seguinte", async () => {
    await cenario();
    process.env.WA_FALSO_MODO = "quieto";
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 1);
    assert.deepEqual(textos(), []);
    assert.equal((await estadoAvisos()).hoje, 0);
    await passar(HORA);
    assert.equal(turnosVistos().length, 1, "o mesmo assunto não volta ao modelo em 24 h");
    const linha = registro().find((l) => l.evento === "aviso_execucao");
    assert.equal(linha?.resultado, "nada_novo");
  });

  it("pela ferramenta de responder ao dono: só o marcador não é enviado; um texto de verdade vai uma vez só (o texto final de reserva não repete)", async () => {
    await cenario();
    process.env.WA_FALSO_MODO = "espera";
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    const esperarTurno = async (n: number) => {
      for (let i = 0; i < 300 && turnosVistos().length < n; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(turnosVistos().length, n);
    };
    rel.avancar(15 * MIN);
    await esperarTurno(1);
    const quieto = await chamar(c, "wa_responder_ao_dono", { texto: "*SEM_NOVIDADE*" });
    assert.equal(quieto.enviadas, 0);
    writeFileSync(process.env.WA_FALSO_LIBERA!, "x");
    await m!.ctx.avisos.ocioso();
    assert.deepEqual(textos(), []);
    assert.equal(registro().filter((l) => l.evento === "aviso_execucao")[0]!.resultado, "nada_novo");
    // Agora um aviso que o modelo escreve pela ferramenta.
    rmSync(process.env.WA_FALSO_LIBERA!);
    await ligacao(pn(ANA), "perdida", 0.1);
    rel.avancar(15 * MIN);
    await esperarTurno(2);
    const enviado = await chamar(c, "wa_responder_ao_dono", { texto: "A Ana ligou e você perdeu." });
    assert.equal(enviado.enviadas, 1);
    writeFileSync(process.env.WA_FALSO_LIBERA!, "x");
    await m!.ctx.avisos.ocioso();
    assert.deepEqual(textos(), ["A Ana ligou e você perdeu."]);
    assert.equal(registro().filter((l) => l.evento === "aviso_execucao")[1]!.resultado, "enviado");
    assert.equal((await estadoAvisos()).hoje, 1);
  });

  it("falha do turno: nada é enviado, não conta no limite e o dono não recebe o 'não consegui responder' por causa de um aviso", async () => {
    await cenario();
    process.env.WA_FALSO_MODO = "erro";
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    await passar(15 * MIN);
    assert.deepEqual(textos(), []);
    assert.equal((await estadoAvisos()).hoje, 0);
    assert.equal(registro().find((l) => l.evento === "aviso_execucao")?.resultado, "falha");
  });

  it("aviso não conta no freio da conversa comigo mesmo", async () => {
    await cenario({ conversa: { turnosEm10Min: 3 } });
    await conversaRecente(pn(ANA), 1, "Ana");
    for (let i = 0; i < 3; i++) {
      await ligacao(pn(ANA), "perdida", 0.1);
      await passar(15 * MIN);
    }
    assert.equal(turnosVistos().length, 3, "três avisos: juntos com as três mensagens do dono passariam do freio de 3 turnos em 10 min");
    for (const [i, texto] of ["um", "dois", "tres"].entries()) {
      s.mensagens([msg({ jid: pn(DONO), deMim: true, texto, id: `D${i}`, ts: rel.agora() })]);
      await assentar(m!);
      while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
    }
    assert.equal(m!.ctx.entradaDoDono.freioAte, undefined);
  });
});

describe("J10: silêncio guarda e entrega junto", () => {
  it("gatilhos do silêncio ficam guardados (cifrados), saem juntos num aviso só quando o silêncio acaba e contam um no limite", async () => {
    rel.agoraMs = T(10, 22, 30);
    await cenario({ limiteDeAvisos: 5 });
    await minhaLida(pn(ANA), 30, "M1", "Ana Paula");
    await marcar(pn(ANA));
    await conversaRecente(pn(BETO), 2, "Beto Souza");
    await ligacao(pn(BETO), "perdida", 1);
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 0, "nada de modelo no silêncio");
    assert.deepEqual(textos(), []);
    const e = await estadoAvisos();
    assert.equal(e.guardados_no_silencio, 2);
    assert.equal(e.hoje, 0);
    // Cifrado: nada legível em arquivo nenhum da pasta de dados.
    for (const f of readdirSync(m!.config.dirDados)) {
      if (!f.endsWith(".enc")) continue;
      const bruto = readFileSync(join(m!.config.dirDados, f), "utf8");
      assert.ok(!bruto.includes("lida_sem_resposta") && !bruto.includes("ligacao_perdida") && !bruto.includes(ANA) && !bruto.includes(BETO), `${f} em claro`);
    }
    await ate(11, 7, 45);
    assert.equal(turnosVistos().length, 0);
    assert.equal((await estadoAvisos()).guardados_no_silencio, 2);
    await ate(11, 8, 15);
    const turnos = turnosVistos();
    assert.equal(turnos.length, 1, "um aviso só");
    assert.match(turnos[0]!.entrada, /lida_sem_resposta/);
    assert.match(turnos[0]!.entrada, /ligacao_perdida/);
    assert.equal(textos().length, 1);
    const depois = await estadoAvisos();
    assert.equal(depois.guardados_no_silencio, 0);
    assert.equal(depois.hoje, 1, "conta um no limite");
  });

  it("o que se resolveu durante o silêncio não sai: a pessoa respondeu, então não há mais o que avisar", async () => {
    rel.agoraMs = T(10, 22, 30);
    await cenario();
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    await passar(15 * MIN);
    assert.equal((await estadoAvisos()).guardados_no_silencio, 1);
    await eleRespondeu(pn(ANA));
    await ate(11, 8, 15);
    assert.equal(turnosVistos().length, 0);
    assert.equal((await estadoAvisos()).guardados_no_silencio, 0);
  });

  it("assunto sem repetir vale para os guardados: quem acabou de ser avisado não é guardado de novo", async () => {
    await cenario();
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 1);
    await ate(10, 23, 0);
    assert.equal((await estadoAvisos()).guardados_no_silencio, 0, "avisado há menos de 24 h: não é guardado");
    await ate(11, 8, 15);
    assert.equal(turnosVistos().length, 1, "ainda não passaram as 24 h do aviso");
  });

  it('"não me avisa mais de ligação perdida": a ferramenta de preferências desliga o tipo e só ele; ligar volta', async () => {
    await cenario();
    await conversaRecente(pn(BETO), 2, "Beto");
    const r = await pref({ acao: "desligar_tipo", tipo: "ligacao_perdida" });
    assert.match(String(r.para_o_claude), /ligacao_perdida|ligação perdida/i);
    assert.deepEqual((await estadoAvisos()).tipos_desligados, ["ligacao_perdida"]);
    await ligacao(pn(BETO), "perdida", 0.2);
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 1);
    assert.doesNotMatch(turnosVistos()[0]!.entrada, /ligacao_perdida/);
    assert.match(turnosVistos()[0]!.entrada, /lida_sem_resposta/);
    await pref({ acao: "ligar_tipo", tipo: "ligacao_perdida" });
    assert.deepEqual((await estadoAvisos()).tipos_desligados, []);
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 2);
    assert.match(turnosVistos()[1]!.entrada, /ligacao_perdida/);
  });

  it("os três tipos desligam um a um; compromisso desligado não avisa", async () => {
    await cenario();
    await conversaRecente(pn(ANA), 1, "Ana");
    await compromisso(pn(ANA), dia(10), "K1");
    await pref({ acao: "desligar_tipo", tipo: "compromisso" });
    await pref({ acao: "desligar_tipo", tipo: "lida_sem_resposta" });
    assert.deepEqual((await estadoAvisos()).tipos_desligados.sort(), ["compromisso", "lida_sem_resposta"]);
    await passar(HORA);
    assert.equal(turnosVistos().length, 0);
    await pref({ acao: "ligar_tipo", tipo: "compromisso" });
    await passar(15 * MIN);
    assert.equal(turnosVistos().length, 1);
  });
});

describe("marcar conversa para cobrar (ação do dono, sem formulário)", () => {
  it("wa_cobrar_resposta marca, lista e desmarca na hora, sem formulário e sem número nem texto no que sai", async () => {
    await cenario();
    await conversaRecente(pn(ANA), 1, "Ana Paula");
    const previa = await chamarCru(c, "wa_cobrar_resposta", { conversa: "Ana Paula" });
    assert.ok(!previa.isError, JSON.stringify(previa));
    assert.equal(previa.structuredContent?.pedido, undefined, "sem cartão");
    assert.equal(((await chamar(c, "wa_cobrar_resposta")).conversas as unknown[]).length, 1);
    assert.equal((await estadoAvisos()).conversas_para_cobrar, 1);
    const r = await chamar(c, "wa_cobrar_resposta", { conversa: "Ana Paula", desmarcar: true });
    assert.match(String(r.para_o_claude), /desmarc/i);
    assert.equal(((await chamar(c, "wa_cobrar_resposta")).conversas as unknown[]).length, 0);
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    assert.ok(bruto.includes("wa_cobrar_resposta"));
    assert.ok(!bruto.includes("Ana Paula") && !bruto.includes(ANA), "o registro não leva nome nem número");
  });

  it("recusa grupo, conversa que não existe e conversa da lista 'nunca ler'", async () => {
    await cenario();
    (await banco()).permitirGrupo(GRUPO);
    s.mensagens([msg({ jid: GRUPO, id: "G1", texto: "oi grupo", participante: pn(ANA) })]);
    await assentar(m!);
    const g = await chamarCru(c, "wa_cobrar_resposta", { conversa: GRUPO });
    assert.equal(g.isError, true);
    assert.match(textoDe(g), /grupo/i);
    const n = await chamarCru(c, "wa_cobrar_resposta", { conversa: "Fulano que não existe" });
    assert.equal(n.isError, true);
  });

  it("a ferramenta de preferências também marca e desmarca (é a que o robô usa no turno)", async () => {
    await cenario();
    await conversaRecente(pn(ANA), 1, "Ana");
    await pref({ acao: "marcar_para_cobrar", conversa: pn(ANA) });
    assert.equal((await estadoAvisos()).conversas_para_cobrar, 1);
    await pref({ acao: "desmarcar_para_cobrar", conversa: pn(ANA) });
    assert.equal((await estadoAvisos()).conversas_para_cobrar, 0);
    const sem = await chamarCru(c, "wa_preferencias_de_aviso", { acao: "marcar_para_cobrar" });
    assert.equal(sem.isError, true, "falta a conversa");
  });

  it("apagar a conversa tira a marca", async () => {
    await cenario();
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    (await banco()).apagarConversa(pn(ANA));
    await passar(30 * MIN);
    assert.equal(turnosVistos().length, 0);
  });
});

describe("a ferramenta de preferências de aviso (a do turno do robô)", () => {
  it("ver mostra pausa, tipos, limite, silêncio e conversas marcadas, e a data e hora de agora", async () => {
    await cenario({ limiteDeAvisos: 3, horasDeSilencio: { inicio: 23, fim: 7 }, horasParaCobrar: 10 });
    const v = await pref({ acao: "ver" });
    const a = v.avisos as Record<string, any>;
    assert.equal(a.limite_por_dia, 3);
    assert.equal(a.horas_de_silencio, "23h às 7h");
    assert.equal(a.horas_para_cobrar, 10);
    assert.deepEqual(a.tipos_desligados, []);
    assert.equal(a.pausa.ativa, false);
    assert.equal(typeof v.agora, "string");
  });

  it("pausar e retomar agendas (com o mesmo código da ferramenta de agendas), sem formulário", async () => {
    await cenario();
    const b = await banco();
    b.mudarAgendasDoRobo((d) => {
      d.agendas[0]!.ligada = true;
      d.agendas[0]!.proxima_em = rel.agora() + HORA;
    });
    const p = await pref({ acao: "pausar_agendas" });
    assert.equal(p.agendas_pausadas, 1);
    assert.equal(b.agendasDoRobo().agendas[0]!.pausada, "dono");
    const r = await pref({ acao: "retomar_agendas" });
    assert.equal(r.agendas_retomadas, 1);
    assert.equal(b.agendasDoRobo().agendas[0]!.pausada, undefined);
    const so = await pref({ acao: "pausar_agendas", id: b.agendasDoRobo().agendas[0]!.id });
    assert.equal(so.agendas_pausadas, 1);
  });

  it("não muda horas de silêncio, limite diário nem o alerta de restrição: o esquema não aceita", async () => {
    await cenario();
    for (const args of [
      { acao: "ver", horas_de_silencio: "0-0" },
      { acao: "ver", limite: 100 },
      { acao: "desligar_tipo", tipo: "restricao" },
      { acao: "desligar_alerta_de_restricao" },
      { acao: "silencio", horas: 1 },
      { acao: "mudar_limite", limite: 1 },
    ]) {
      const r = await chamarCru(c, "wa_preferencias_de_aviso", args);
      assert.equal(r.isError, true, JSON.stringify(args));
    }
    const e = await estadoAvisos();
    assert.deepEqual(e.tipos_desligados, []);
    assert.equal(e.limite_por_dia, 5);
  });

  it("cada mudança vai para o registro, sem conteúdo", async () => {
    await cenario();
    await conversaRecente(pn(ANA), 1, "Ana Paula Segredo");
    await pref({ acao: "pausar_avisos", horas: 3 });
    await pref({ acao: "retomar_avisos" });
    await pref({ acao: "desligar_tipo", tipo: "compromisso" });
    await pref({ acao: "ligar_tipo", tipo: "compromisso" });
    await pref({ acao: "marcar_para_cobrar", conversa: pn(ANA) });
    await pref({ acao: "desmarcar_para_cobrar", conversa: pn(ANA) });
    await pref({ acao: "pausar_agendas" });
    await pref({ acao: "retomar_agendas" });
    const feitas = registro().filter((l) => l.acao === "wa_preferencias_de_aviso").map((l) => l.mudou);
    assert.deepEqual(feitas, ["pausar_avisos", "retomar_avisos", "desligar_tipo", "ligar_tipo", "marcar_para_cobrar", "desmarcar_para_cobrar", "pausar_agendas", "retomar_agendas"]);
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    assert.ok(!bruto.includes("Segredo") && !bruto.includes(ANA));
  });

  it("'ver' não grava nada no registro e a ferramenta é anunciada (anotações de escrita local, não destrutiva)", async () => {
    await cenario();
    await pref({ acao: "ver" });
    assert.equal(registro().filter((l) => l.acao === "wa_preferencias_de_aviso").length, 0);
    const t = (await c.listTools()).tools.find((x) => x.name === "wa_preferencias_de_aviso")!;
    assert.equal(t.annotations?.destructiveHint, false);
  });
});

describe("wa_estado.robo.avisos", () => {
  it("mostra os avisos de hoje, os guardados no silêncio, a pausa e os tipos desligados", async () => {
    await cenario();
    const a0 = await estadoAvisos();
    assert.equal(a0.hoje, 0);
    assert.equal(a0.limite_por_dia, 5);
    assert.equal(a0.guardados_no_silencio, 0);
    assert.equal(a0.pausa.ativa, false);
    assert.deepEqual(a0.tipos_desligados, []);
    assert.equal(a0.horas_de_silencio, "22h às 8h");
    await minhaLida(pn(ANA), 30, "M1", "Ana");
    await marcar(pn(ANA));
    await passar(15 * MIN);
    await pref({ acao: "pausar_avisos", horas: 5 });
    await pref({ acao: "desligar_tipo", tipo: "compromisso" });
    const a1 = await estadoAvisos();
    assert.equal(a1.hoje, 1);
    assert.equal(a1.pausa.ativa, true);
    assert.equal(typeof a1.pausa.ate, "string");
    assert.deepEqual(a1.tipos_desligados, ["compromisso"]);
  });

  it("o registro de cada verificação com gatilho guarda só tipo, resultado e duração, nunca o conteúdo", async () => {
    await cenario();
    await minhaLida(pn(ANA), 30, "M1", "Ana Segredo");
    await marcar(pn(ANA));
    await passar(15 * MIN);
    const linha = registro().find((l) => l.evento === "aviso_execucao")!;
    assert.equal(linha.resultado, "enviado");
    assert.deepEqual(linha.tipos, ["lida_sem_resposta"]);
    assert.equal(typeof linha.duracao_ms, "number");
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    assert.ok(!bruto.includes("Segredo") && !bruto.includes("aviso do falso") && !bruto.includes(ANA));
  });
});
