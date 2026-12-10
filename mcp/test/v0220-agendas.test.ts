// 0.22.0, ticket 04: agendas do robô. J5: criar agenda pede cartão; a agenda roda na hora, no fuso dela; horário perdido
// por mais de 1 h é pulado; nunca empilha. J9: agenda sem novidade responde o marcador e nada é enviado; agenda de uma vez
// roda e se desliga; 3 dias sem sinal com agenda rodando -> pergunta; 24 h sem resposta -> agendas pausadas com explicação;
// mensagem do dono mantém. O Claude Code é SIMULADO, o socket é o falso e o tempo é um relógio falso: nada dorme de verdade.
// Seams: ferramentas MCP (wa_agendar com cartão, wa_agendas, wa_desagendar, wa_pausar_agenda, wa_estado), o socket falso
// (entra `messages.upsert`, sai `sendMessage`), o executável falso do Claude Code, o relógio falso das agendas e o registro.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { eSoMarcador, MARCADOR_SEM_NOVIDADE } from "../src/marcador.ts";
import { lerCron, partesNoFuso, proximaExecucao, instanteLocal } from "../src/cron.ts";
import { pausarAgendas, retomarAgendas } from "../src/agendas-do-robo.ts";
import { assentar, chamar, chamarCru, clicar, conectar, conectarCliente, DONO, ehFormularioDoApp, formularioDe, montar, pn, RelogioFalso, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const FALSO = `#!/usr/bin/env node
const fs = require("fs");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const modo = (/MODO:(\\w+)/.exec(entrada) || [])[1] || "ok";
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ entrada }) + "\\n");
  const fim = (o, codigo = 0) => { process.stdout.write(JSON.stringify(o)); process.exit(codigo); };
  if (modo === "quieto") return fim({ type: "result", is_error: false, result: "SEM_NOVIDADE" });
  if (modo === "espera") {
    const t = setInterval(() => {
      if (fs.existsSync(process.env.WA_FALSO_LIBERA)) { clearInterval(t); fim({ type: "result", is_error: false, result: "texto que não deve sair" }); }
    }, 20);
    return;
  }
  return fim({ type: "result", is_error: false, result: "relatório do falso" });
});
`;

// 2026-06-10 10:00 UTC = 07:00 em São Paulo (UTC-3), 19:00 em Tóquio (UTC+9).
const BASE = Date.UTC(2026, 5, 10, 10, 0, 0);
const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;

let pasta: string;
let falso: string;
let logFalso: string;
let libera: string;
let m: Montagem | undefined;
let s: SocketFalso;
let rel: RelogioFalso;
const antes: Record<string, string | undefined> = {};

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-agendas-"));
  falso = join(pasta, "claude-falso");
  logFalso = join(pasta, "log.jsonl");
  libera = join(pasta, "libera");
  writeFileSync(falso, FALSO);
  chmodSync(falso, 0o755);
  for (const k of ["WA_FALSO_LOG", "WA_FALSO_LIBERA"]) antes[k] = process.env[k];
  process.env.WA_FALSO_LOG = logFalso;
  process.env.WA_FALSO_LIBERA = libera;
  rel = new RelogioFalso();
  rel.agoraMs = BASE;
});
afterEach(async () => {
  await m?.fechar();
  m = undefined;
  for (const [k, v] of Object.entries(antes)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(pasta, { recursive: true, force: true });
});

const turnosVistos = (): Array<{ entrada: string }> => (existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const registro = (): Array<Record<string, unknown>> =>
  existsSync(m!.caminhoRegistro) ? readFileSync(m!.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
const textos = (): string[] =>
  s.chamadas
    .filter((c) => c.metodo === "sendMessage")
    .map((c) => (c.args[1] as { text?: string }).text)
    .filter((t): t is string => t !== undefined);

async function cenario(agendas: { intervaloMs?: number } = {}): Promise<void> {
  m = await montar({
    caminhoDoClaude: falso,
    agora: () => rel.agora(),
    robo: { prazoMs: 5_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, agendas: { temporizador: rel, ...agendas } },
  });
  s = await conectar(m);
  (await m.ctx.nucleo()).banco.definirRobo(true, BASE - MIN);
}

/** Avança o relógio falso de passo em passo, esperando cada verificação e execução terminarem. */
async function passar(ms: number, passo = MIN): Promise<void> {
  for (let feito = 0; feito < ms; feito += passo) {
    rel.avancar(Math.min(passo, ms - feito));
    await m!.ctx.agendas.ocioso();
  }
}

/** Cria uma agenda: wa_agendar mostra o cartão e só vale com o clique. Devolve o id da que ficou na lista. */
async function agendar(c: Client, args: Record<string, unknown>): Promise<string> {
  const ids = async () => ((await chamar(c, "wa_agendas")).agendas as Array<{ id: string }>).map((a) => a.id);
  const antes = await ids();
  const previa = await chamarCru(c, "wa_agendar", args);
  assert.ok(!previa.isError, JSON.stringify(previa));
  const feito = await clicar(c, previa);
  assert.ok(!feito.isError, JSON.stringify(feito));
  const novas = (await ids()).filter((i) => !antes.includes(i));
  return novas[0] ?? String(args.id);
}

const dono = (texto: string, id: string) => msg({ jid: pn(DONO), deMim: true, texto, id });
async function dizer(texto: string, id: string): Promise<void> {
  s.mensagens([dono(texto, id)]);
  await assentar(m!);
  while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
}

const OITO_SP = { nome: "Brief", cron: "0 8 * * *", fuso: "America/Sao_Paulo", instrucao: "MODO:ok conte as novidades" };

describe("cron: 5 campos com fuso, sem depender do fuso do sistema", () => {
  it("lê listas, intervalos e passos e recusa o que não é cron de 5 campos", () => {
    assert.throws(() => lerCron("0 8 * *"), /5 campos/);
    assert.throws(() => lerCron("61 8 * * *"), /minuto/);
    assert.throws(() => lerCron("0 25 * * *"), /hora/);
    assert.throws(() => lerCron("0 8 * * seg"), /dia da semana/);
    const c = lerCron("*/20 8-10 * * 1,3,5");
    assert.deepEqual([...c.minutos], [0, 20, 40]);
    assert.deepEqual([...c.horas], [8, 9, 10]);
    assert.deepEqual([...c.semana].sort(), [1, 3, 5]);
    assert.deepEqual([...lerCron("0 8 * * 7").semana], [0]);
  });

  it("a próxima execução vale no fuso da agenda (São Paulo e Tóquio no mesmo instante)", () => {
    const c = lerCron("0 8 * * *");
    assert.equal(proximaExecucao(c, "America/Sao_Paulo", BASE), Date.UTC(2026, 5, 10, 11, 0));
    assert.equal(proximaExecucao(c, "Asia/Tokyo", BASE), Date.UTC(2026, 5, 10, 23, 0));
    // Estritamente depois: no minuto exato, a próxima é a do dia seguinte.
    assert.equal(proximaExecucao(c, "America/Sao_Paulo", Date.UTC(2026, 5, 10, 11, 0)), Date.UTC(2026, 5, 11, 11, 0));
  });

  it("horário de verão: 08:00 em Nova York muda de UTC; hora que não existe é pulada e a repetida roda uma vez", () => {
    const c = lerCron("0 8 * * *");
    // Antes e depois da virada de 8/3/2026 (UTC-5 -> UTC-4).
    assert.equal(proximaExecucao(c, "America/New_York", Date.UTC(2026, 2, 7, 14, 0)), Date.UTC(2026, 2, 8, 12, 0));
    assert.equal(proximaExecucao(c, "America/New_York", Date.UTC(2026, 2, 8, 12, 0)), Date.UTC(2026, 2, 9, 12, 0));
    assert.equal(proximaExecucao(c, "America/New_York", Date.UTC(2026, 0, 10, 14, 0)), Date.UTC(2026, 0, 11, 13, 0));
    // 02:30 não existe em 8/3/2026 em Nova York: pula para o dia seguinte.
    assert.equal(proximaExecucao(lerCron("30 2 * * *"), "America/New_York", Date.UTC(2026, 2, 8, 0, 0)), Date.UTC(2026, 2, 9, 6, 30));
    // 01:30 existe duas vezes em 1/11/2026: a primeira (UTC-4 = 05:30Z), e a próxima é a do dia seguinte (06:30Z, UTC-5).
    const repetida = lerCron("30 1 * * *");
    assert.equal(proximaExecucao(repetida, "America/New_York", Date.UTC(2026, 10, 1, 0, 0)), Date.UTC(2026, 10, 1, 5, 30));
    assert.equal(proximaExecucao(repetida, "America/New_York", Date.UTC(2026, 10, 1, 5, 30)), Date.UTC(2026, 10, 2, 6, 30));
  });

  it("dia do mês e dia da semana juntos valem como 'ou'; só um deles restringe como 'e'", () => {
    const quartaOuDia15 = lerCron("0 9 15 * 3");
    // 2026-06-10 é quarta-feira.
    assert.equal(proximaExecucao(quartaOuDia15, "UTC", Date.UTC(2026, 5, 9, 12, 0)), Date.UTC(2026, 5, 10, 9, 0));
    assert.equal(proximaExecucao(lerCron("0 9 15 * *"), "UTC", Date.UTC(2026, 5, 9, 12, 0)), Date.UTC(2026, 5, 15, 9, 0));
  });

  it("partesNoFuso e instanteLocal se desfazem", () => {
    const p = partesNoFuso(BASE, "America/Sao_Paulo");
    assert.deepEqual([p.ano, p.mes, p.dia, p.hora, p.minuto], [2026, 6, 10, 7, 0]);
    assert.equal(instanteLocal("America/Sao_Paulo", 2026, 6, 10, 8, 0), BASE + HORA);
  });
});

describe("marcador da agenda quieta", () => {
  it("só o marcador vale (com enfeites de pontuação); o marcador no meio de um texto não", () => {
    assert.equal(MARCADOR_SEM_NOVIDADE, "SEM_NOVIDADE");
    for (const t of ["SEM_NOVIDADE", "  sem_novidade \n", "*SEM_NOVIDADE*", "`SEM_NOVIDADE`.", '"SEM_NOVIDADE"']) assert.ok(eSoMarcador(t), t);
    for (const t of ["", "Não há SEM_NOVIDADE hoje", "SEM_NOVIDADE, mas o João ligou", "ok"]) assert.ok(!eSoMarcador(t), t);
  });
});

describe("J5: criar agenda pede o formulário; a agenda roda na hora, no fuso dela", () => {
  it("criar abre o formulário e nada é salvo antes do sim; mudar também pede o formulário; listar e apagar não", async () => {
    await cenario();
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      const previa = await chamarCru(c, "wa_agendar", OITO_SP);
      assert.match(formularioDe(previa).message, /^Criar uma agenda do robô/);
      // Sem o sim: só as duas prontas existem.
      assert.equal(((await chamar(c, "wa_agendas")).agendas as unknown[]).length, 2);
      const id = await agendar(c, OITO_SP);
      const lista = (await chamar(c, "wa_agendas")).agendas as Array<Record<string, any>>;
      assert.equal(lista.length, 3);
      const a = lista.find((x) => x.id === id)!;
      assert.equal(a.nome, "Brief");
      assert.equal(a.cron, "0 8 * * *");
      assert.equal(a.fuso, "America/Sao_Paulo");
      assert.equal(a.ligada, true);
      assert.equal(a.proxima_em, new Date(Date.UTC(2026, 5, 10, 11, 0)).toISOString());
      // Mudar pede o formulário: sem o sim a instrução fica.
      const mudar = await chamarCru(c, "wa_agendar", { id, instrucao: "outra instrução" });
      assert.ok(!mudar.isError);
      assert.equal(((await chamar(c, "wa_agendas")).agendas as Array<Record<string, any>>).find((x) => x.id === id)!.instrucao, OITO_SP.instrucao);
      await clicar(c, mudar);
      assert.equal(((await chamar(c, "wa_agendas")).agendas as Array<Record<string, any>>).find((x) => x.id === id)!.instrucao, "outra instrução");
      // Apagar não pede formulário.
      await chamar(c, "wa_desagendar", { id });
      assert.equal(((await chamar(c, "wa_agendas")).agendas as unknown[]).length, 2);
    } finally {
      await fechar();
    }
  });

  it("recusa antes do formulário: cron ruim, fuso que não existe, sem horário, os dois horários, id que não existe", async () => {
    await cenario();
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      for (const ruim of [
        { ...OITO_SP, cron: "0 8 * *" },
        { ...OITO_SP, fuso: "Marte/Olimpo" },
        { nome: "x", instrucao: "y" },
        { ...OITO_SP, uma_vez_em: "2026-06-11T09:00" },
        { id: "nao-existe", instrucao: "y" },
        { ...OITO_SP, nome: undefined },
      ]) {
        const r = await chamarCru(c, "wa_agendar", ruim);
        assert.ok(r.isError, JSON.stringify(ruim));
        assert.ok(!ehFormularioDoApp(r), "nada de formulário");
      }
      assert.equal(((await chamar(c, "wa_agendas")).agendas as unknown[]).length, 2);
    } finally {
      await fechar();
    }
  });

  it("roda na hora certa, no fuso da agenda, e manda o resultado na conversa comigo mesmo (sem formulário)", async () => {
    await cenario({ intervaloMs: 5 * MIN });
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      await agendar(c, OITO_SP);
      await agendar(c, { nome: "Tóquio", cron: "0 8 * * *", fuso: "Asia/Tokyo", instrucao: "MODO:ok bom dia de Tóquio" });
    } finally {
      await fechar();
    }
    await passar(HORA - MIN); // 10:59Z
    assert.equal(turnosVistos().length, 0);
    await passar(MIN); // 11:00Z: 08:00 em São Paulo
    assert.equal(turnosVistos().length, 1);
    assert.match(turnosVistos()[0]!.entrada, /conte as novidades/);
    assert.deepEqual(textos(), ["relatório do falso"]);
    const para = s.chamadas.filter((x) => x.metodo === "sendMessage").map((x) => x.args[0]);
    assert.deepEqual(para, [pn(DONO)]);
    await passar(12 * HORA - MIN, 5 * MIN); // 22:59Z
    assert.equal(turnosVistos().length, 1);
    await passar(MIN); // 23:00Z: 08:00 em Tóquio
    assert.equal(turnosVistos().length, 2);
    assert.match(turnosVistos()[1]!.entrada, /Tóquio/);
    // Só roda de novo no dia seguinte.
    await passar(11 * HORA, 5 * MIN); // 10:00Z do dia 11
    assert.equal(turnosVistos().length, 2);
    await passar(HORA);
    assert.equal(turnosVistos().length, 3);
  });

  it("o registro guarda só tipo, resultado e duração, nunca a instrução nem o resultado", async () => {
    await cenario();
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      await agendar(c, { ...OITO_SP, instrucao: "MODO:ok segredo-da-instrucao" });
    } finally {
      await fechar();
    }
    await passar(HORA);
    const exec = registro().filter((l) => l.evento === "agenda_execucao");
    assert.equal(exec.length, 1);
    assert.equal(exec[0]!.tipo, "agenda");
    assert.equal(exec[0]!.resultado, "enviado");
    assert.equal(typeof exec[0]!.duracao_ms, "number");
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    assert.ok(!bruto.includes("segredo-da-instrucao"));
    assert.ok(!bruto.includes("relatório do falso"));
    assert.ok(!bruto.includes("Brief"), "nem o nome");
  });

  it("Mac acabou de acordar: espera 90 s; horário perdido por até 1 h ainda roda", async () => {
    await cenario();
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      await agendar(c, OITO_SP); // próxima: 11:00Z
    } finally {
      await fechar();
    }
    await passar(30 * MIN);
    // O Mac dormiu e acordou às 11:30Z, 30 min depois da hora.
    rel.avancar(HORA);
    await m!.ctx.agendas.ocioso();
    assert.equal(turnosVistos().length, 0, "acabou de acordar: espera");
    await passar(MIN);
    assert.equal(turnosVistos().length, 0, "ainda dentro dos 90 s");
    await passar(MIN);
    assert.equal(turnosVistos().length, 1, "passados os 90 s, roda");
  });

  it("horário perdido por mais de 1 h é pulado e anotado; a próxima hora segue valendo", async () => {
    await cenario({ intervaloMs: 5 * MIN });
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      await agendar(c, OITO_SP); // próxima: 11:00Z
    } finally {
      await fechar();
    }
    rel.avancar(4 * HORA); // acordou às 14:00Z
    await m!.ctx.agendas.ocioso();
    await passar(6 * MIN);
    assert.equal(turnosVistos().length, 0);
    assert.deepEqual(textos(), []);
    assert.equal(registro().filter((l) => l.evento === "agenda_perdida").length, 1);
    await passar(21 * HORA, 5 * MIN); // 11:00Z do dia 11
    assert.equal(turnosVistos().length, 1);
  });

  it("nunca duas execuções da mesma agenda ao mesmo tempo", async () => {
    await cenario();
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      await agendar(c, { nome: "A cada 15 min", cron: "*/15 * * * *", fuso: "UTC", instrucao: "MODO:espera um turno que demora" });
    } finally {
      await fechar();
    }
    // Só as verificações são esperadas: a execução fica pendurada até o teste liberar.
    const andar = async (ms: number) => {
      for (let i = 0; i < ms / MIN; i++) {
        rel.avancar(MIN);
        await m!.ctx.agendas.aguardarVerificacoes();
      }
    };
    await andar(16 * MIN); // a primeira execução começa e fica esperando
    for (let i = 0; i < 100 && turnosVistos().length < 1; i++) await new Promise((r) => setTimeout(r, 20));
    await andar(35 * MIN);
    assert.equal(turnosVistos().length, 1, "enquanto roda, não começa outra");
    writeFileSync(libera, "x");
    for (let i = 0; i < 200 && textos().length < 1; i++) await new Promise((r) => setTimeout(r, 20));
    await m!.ctx.agendas.ocioso();
    await passar(15 * MIN);
    assert.ok(turnosVistos().length >= 2, "terminou: a próxima hora roda");
  });

  it("nada roda com o robô desligado (e a hora que passou desligado é perdida)", async () => {
    await cenario();
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      await agendar(c, OITO_SP);
      await chamar(c, "wa_robo", { ligar: false });
    } finally {
      await fechar();
    }
    await passar(2 * HORA);
    assert.equal(turnosVistos().length, 0);
    assert.deepEqual(textos(), []);
  });

  it("cópia leitora nunca agenda (nem arma o relógio)", async () => {
    await cenario();
    const rel2 = new RelogioFalso();
    rel2.agoraMs = BASE;
    const leitor = await montar({ dir: m!.dir, pareada: false, intervaloDoLockMs: 20, caminhoDoClaude: falso, agora: () => rel2.agora(), robo: { agendas: { temporizador: rel2 } } });
    try {
      await leitor.ctx.partida();
      assert.equal(leitor.ctx.papel, "leitor");
      assert.equal(rel2.pendentes.length, 0);
    } finally {
      await leitor.ctx.encerrar();
    }
  });
});

describe("J5: agendas prontas, pausar e retomar sem formulário", () => {
  it("vêm duas agendas prontas, desligadas, no fuso do sistema; ligar pede o formulário", async () => {
    await cenario({ intervaloMs: HORA });
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      const lista = (await chamar(c, "wa_agendas")).agendas as Array<Record<string, any>>;
      assert.deepEqual(lista.map((a) => [a.id, a.cron, a.ligada]), [
        ["brief-das-8h", "0 8 * * *", false],
        ["resumo-dos-grupos-18h", "0 18 * * *", false],
      ]);
      const sistema = Intl.DateTimeFormat().resolvedOptions().timeZone;
      assert.ok(lista.every((a) => a.fuso === sistema));
      assert.match(lista[0]!.instrucao, /conversas/);
      assert.match(lista[1]!.instrucao, /grupos/);
      // Desligadas: nada roda, mesmo com o dia passando.
      await passar(DIA, HORA);
      assert.equal(turnosVistos().length, 0);
      // Ligar é mudar: cartão. Depois do clique roda na hora dela.
      const previa = await chamarCru(c, "wa_agendar", { id: "brief-das-8h", ligada: true, fuso: "America/Sao_Paulo" });
      assert.ok(!previa.isError);
      await clicar(c, previa);
      const a = ((await chamar(c, "wa_agendas")).agendas as Array<Record<string, any>>).find((x) => x.id === "brief-das-8h")!;
      assert.equal(a.ligada, true);
      assert.equal(a.proxima_em, new Date(Date.UTC(2026, 5, 11, 11, 0)).toISOString());
    } finally {
      await fechar();
    }
  });

  it("pausar e retomar não pedem o formulário, a agenda continua salva e a retomada não acumula o que passou", async () => {
    await cenario({ intervaloMs: HORA });
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    let id: string;
    try {
      id = await agendar(c, OITO_SP);
      const p = await chamar(c, "wa_pausar_agenda", { id });
      assert.equal(p.pausadas, 1);
      const a = ((await chamar(c, "wa_agendas")).agendas as Array<Record<string, any>>).find((x) => x.id === id)!;
      assert.equal(a.pausada, "dono");
      assert.equal(a.ligada, true);
      await passar(2 * HORA);
      assert.equal(turnosVistos().length, 0, "pausada não roda");
      await chamar(c, "wa_pausar_agenda", { id, retomar: true });
      const b = ((await chamar(c, "wa_agendas")).agendas as Array<Record<string, any>>).find((x) => x.id === id)!;
      assert.equal(b.pausada, undefined);
      assert.equal(b.proxima_em, new Date(Date.UTC(2026, 5, 11, 11, 0)).toISOString(), "o 08:00 que passou pausada não roda");
    } finally {
      await fechar();
    }
    await passar(DIA, HORA);
    assert.equal(turnosVistos().length, 1);
  });

  it("pausarAgendas e retomarAgendas ficam num módulo para o ticket de avisos reaproveitar", async () => {
    await cenario();
    const banco = (await m!.ctx.nucleo()).banco;
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      await agendar(c, OITO_SP);
      await agendar(c, { nome: "B", cron: "0 9 * * *", fuso: "UTC", instrucao: "y" });
    } finally {
      await fechar();
    }
    assert.equal(pausarAgendas(banco, rel.agora(), { por: "dono" }), 2);
    assert.equal(banco.agendasDoRobo().agendas.filter((a) => a.pausada).length, 2);
    assert.equal(retomarAgendas(banco, rel.agora(), {}), 2);
    assert.equal(banco.agendasDoRobo().agendas.filter((a) => a.pausada).length, 0);
  });

  it("wa_estado mostra as próximas agendas (nome e hora), as pausadas e a guarda de ausência", async () => {
    await cenario();
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      await agendar(c, OITO_SP);
      await agendar(c, { nome: "Outra", cron: "0 9 * * *", fuso: "UTC", instrucao: "y" });
      await chamar(c, "wa_pausar_agenda", { id: await agendar(c, { nome: "Pausada", cron: "0 7 * * *", fuso: "UTC", instrucao: "z" }) });
      const robo = (await chamar(c, "wa_estado")).robo as Record<string, any>;
      assert.deepEqual(
        robo.agendas.proximas.map((p: { nome: string; em: string }) => [p.nome, p.em]),
        [
          ["Brief", new Date(Date.UTC(2026, 5, 10, 11, 0)).toISOString()],
          ["Outra", new Date(Date.UTC(2026, 5, 11, 9, 0)).toISOString()],
        ],
      );
      assert.deepEqual(robo.agendas.pausadas.map((p: { nome: string }) => p.nome), ["Pausada"]);
      assert.equal(robo.agendas.guarda_de_ausencia.ligada, true);
    } finally {
      await fechar();
    }
  });
});

describe("J9: agenda quieta, agenda de uma vez", () => {
  it("o turno da agenda é instruído sobre o marcador; resposta só com o marcador (texto final) não envia nada e fica 'nada novo'", async () => {
    await cenario();
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      await agendar(c, { ...OITO_SP, instrucao: "MODO:quieto veja se há novidade" });
    } finally {
      await fechar();
    }
    await passar(HORA);
    assert.equal(turnosVistos().length, 1);
    assert.match(turnosVistos()[0]!.entrada, /SEM_NOVIDADE/);
    assert.deepEqual(textos(), []);
    assert.equal(registro().filter((l) => l.evento === "agenda_execucao")[0]!.resultado, "nada_novo");
    const { cliente: c2, fechar: f2 } = await conectarCliente(m!.ctx);
    try {
      const a = ((await chamar(c2, "wa_agendas")).agendas as Array<Record<string, any>>).find((x) => x.nome === "Brief")!;
      assert.equal(a.ultima.resultado, "nada_novo");
    } finally {
      await f2();
    }
  });

  it("uma chamada de wa_responder_ao_dono que traga só o marcador também não envia, e o texto final de reserva não vaza", async () => {
    await cenario();
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      await agendar(c, { ...OITO_SP, instrucao: "MODO:espera veja se há novidade" });
      await passar(HORA - MIN);
      rel.avancar(MIN);
      for (let i = 0; i < 200 && turnosVistos().length < 1; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(turnosVistos().length, 1);
      const r = await chamar(c, "wa_responder_ao_dono", { texto: "*SEM_NOVIDADE*" });
      assert.equal(r.enviadas, 0);
      writeFileSync(libera, "x");
      await m!.ctx.agendas.ocioso();
    } finally {
      await fechar();
    }
    assert.deepEqual(textos(), []);
    assert.equal(registro().filter((l) => l.evento === "agenda_execucao")[0]!.resultado, "nada_novo");
  });

  it("agenda de uma vez: pede o formulário, roda uma vez, se desliga e continua na lista como já rodada", async () => {
    await cenario({ intervaloMs: 5 * MIN });
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    let id: string;
    try {
      // No passado ou com formato errado: recusada antes do cartão.
      assert.ok((await chamarCru(c, "wa_agendar", { nome: "Passado", uma_vez_em: "2026-06-10T06:00", fuso: "America/Sao_Paulo", instrucao: "x" })).isError);
      assert.ok((await chamarCru(c, "wa_agendar", { nome: "Formato", uma_vez_em: "amanhã às 9h", fuso: "America/Sao_Paulo", instrucao: "x" })).isError);
      id = await agendar(c, { nome: "Lembrete", uma_vez_em: "2026-06-11T09:00", fuso: "America/Sao_Paulo", instrucao: "MODO:ok me lembre de ligar" });
      const a = ((await chamar(c, "wa_agendas")).agendas as Array<Record<string, any>>).find((x) => x.id === id)!;
      assert.equal(a.cron, undefined);
      assert.equal(a.uma_vez_em, "2026-06-11T09:00");
      assert.equal(a.proxima_em, new Date(Date.UTC(2026, 5, 11, 12, 0)).toISOString());
    } finally {
      await fechar();
    }
    await passar(DIA + 2 * HORA, 5 * MIN); // 12:00Z do dia 11
    assert.equal(turnosVistos().length, 1);
    assert.deepEqual(textos(), ["relatório do falso"]);
    await passar(2 * DIA, 5 * MIN);
    assert.equal(turnosVistos().length, 1, "roda uma vez só");
    const { cliente: c2, fechar: f2 } = await conectarCliente(m!.ctx);
    try {
      const a = ((await chamar(c2, "wa_agendas")).agendas as Array<Record<string, any>>).find((x) => x.id === id)!;
      assert.equal(a.ligada, false);
      assert.equal(a.ja_rodou, true);
      assert.equal(a.proxima_em, undefined);
    } finally {
      await f2();
    }
  });

  it("agenda de uma vez perdida por mais de 1 h: pula, anota e se desliga", async () => {
    await cenario();
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    let id: string;
    try {
      id = await agendar(c, { nome: "Lembrete", uma_vez_em: "2026-06-10T09:00", fuso: "America/Sao_Paulo", instrucao: "MODO:ok x" }); // 12:00Z
    } finally {
      await fechar();
    }
    rel.avancar(5 * HORA); // acordou às 15:00Z
    await m!.ctx.agendas.ocioso();
    await passar(3 * MIN);
    assert.equal(turnosVistos().length, 0);
    assert.equal(registro().filter((l) => l.evento === "agenda_perdida").length, 1);
    const a = (await m!.ctx.nucleo()).banco.agendasDoRobo().agendas.find((x) => x.id === id)!;
    assert.equal(a.ligada, false);
    assert.equal(a.ja_rodou, undefined);
    assert.equal(a.perdida, true);
  });
});

describe("J9: guarda de ausência", () => {
  const UMA_POR_HORA = { intervaloMs: HORA };
  const PERGUNTA = /Mantenho suas agendas\?/;

  async function comAgendaDiaria(): Promise<void> {
    await cenario(UMA_POR_HORA);
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      await agendar(c, OITO_SP); // 11:00Z todo dia
    } finally {
      await fechar();
    }
  }

  it("3 dias sem mensagem do dono, com agenda mandando resultado: uma pergunta, uma só", async () => {
    await comAgendaDiaria();
    await passar(2 * DIA, HORA);
    assert.ok(!textos().some((t) => PERGUNTA.test(t)), "antes de 3 dias não pergunta");
    await passar(DIA + 2 * HORA, HORA);
    assert.equal(textos().filter((t) => PERGUNTA.test(t)).length, 1);
    await passar(6 * HORA, HORA);
    assert.equal(textos().filter((t) => PERGUNTA.test(t)).length, 1, "uma só");
  });

  it("qualquer mensagem do dono depois da pergunta mantém as agendas (e o relógio dos 3 dias recomeça)", async () => {
    await comAgendaDiaria();
    await passar(3 * DIA + 2 * HORA, HORA);
    assert.equal(textos().filter((t) => PERGUNTA.test(t)).length, 1);
    await dizer("MODO:ok sim, mantém", "D1");
    const antesDeRodar = turnosVistos().length;
    await passar(2 * DIA, HORA);
    assert.ok(turnosVistos().length > antesDeRodar, "as agendas continuam rodando");
    assert.equal((await m!.ctx.nucleo()).banco.agendasDoRobo().agendas.filter((a) => a.pausada).length, 0);
    assert.ok(!textos().some((t) => /pausei/i.test(t)));
    assert.equal(textos().filter((t) => PERGUNTA.test(t)).length, 1, "nem pergunta de novo antes de 3 dias");
    // 3 dias depois da mensagem, pergunta de novo.
    await passar(2 * DIA, HORA);
    assert.equal(textos().filter((t) => PERGUNTA.test(t)).length, 2);
  });

  it("24 h sem mensagem depois da pergunta: todas as agendas pausadas, com o porquê e como retomar", async () => {
    await comAgendaDiaria();
    await passar(3 * DIA + 2 * HORA, HORA);
    await passar(DIA + HORA, HORA);
    const aviso = textos().find((t) => /pausei/i.test(t));
    assert.ok(aviso, "explica");
    assert.match(aviso!, /3 dias/);
    assert.match(aviso!, /retom/i);
    assert.match(aviso!, /wa_pausar_agenda|retome/i);
    const agendas = (await m!.ctx.nucleo()).banco.agendasDoRobo().agendas;
    assert.ok(agendas.filter((a) => a.ligada).every((a) => a.pausada === "guarda"));
    const rodadas = turnosVistos().length;
    await passar(2 * DIA, HORA);
    assert.equal(turnosVistos().length, rodadas, "pausadas não rodam");
    // Retomar (sem cartão) volta a rodar.
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      await chamar(c, "wa_pausar_agenda", { retomar: true });
    } finally {
      await fechar();
    }
    await passar(DIA + HORA, HORA);
    assert.ok(turnosVistos().length > rodadas);
  });

  it('"não pergunte mais" desliga a guarda (sem turno do modelo) e as agendas seguem rodando', async () => {
    await comAgendaDiaria();
    await dizer("Não pergunte mais", "N1");
    assert.equal(turnosVistos().length, 0, "frase fixa: não vai ao modelo");
    assert.ok(textos().some((t) => /não pergunto mais/i.test(t)));
    await passar(6 * DIA, HORA);
    assert.ok(!textos().some((t) => PERGUNTA.test(t)));
    assert.equal((await m!.ctx.nucleo()).banco.agendasDoRobo().agendas.filter((a) => a.pausada).length, 0);
    assert.ok(turnosVistos().length >= 5);
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      assert.equal(((await chamar(c, "wa_estado")).robo as Record<string, any>).agendas.guarda_de_ausencia.ligada, false);
      // Religar a guarda é só diminuir o risco: sem cartão.
      await chamar(c, "wa_pausar_agenda", { guarda_de_ausencia: true });
      assert.equal(((await chamar(c, "wa_estado")).robo as Record<string, any>).agendas.guarda_de_ausencia.ligada, true);
    } finally {
      await fechar();
    }
  });

  it("sem agenda que tenha mandado resultado, não há o que perguntar", async () => {
    await cenario(UMA_POR_HORA);
    await passar(5 * DIA, HORA);
    assert.deepEqual(textos(), []);
  });

  it("agenda quieta (só 'nada novo') não conta como resultado enviado", async () => {
    await cenario(UMA_POR_HORA);
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      await agendar(c, { ...OITO_SP, instrucao: "MODO:quieto nada" });
    } finally {
      await fechar();
    }
    await passar(5 * DIA, HORA);
    assert.ok(turnosVistos().length >= 4);
    assert.deepEqual(textos(), []);
  });
});
