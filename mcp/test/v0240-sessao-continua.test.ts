// 0.24.0, ticket 03: sessão contínua, perguntas e fila.
// J9: a conversa comigo mesmo retoma a mesma sessão do Claude Code ("--resume <id>") entre mensagens; "nova conversa", 12 h sem mensagem do dono e
//     pasta do robô trocada começam sessão nova; retomada que falha começa nova e avisa; "pare" não perde a sessão; agenda tem sessão própria.
// J10: a pergunta da skill vira texto com opções numeradas; "1"/"2" sem citação vão ao rascunho só quando a última mensagem do robô é o rascunho.
// J11: mensagem durante o turno entra na fila (aviso uma vez por turno, juntando as que chegarem) e é tratada depois, na mesma sessão.
// J8: andamento aos 5, 10, 15, 20, 25, 30 min e depois a cada 30 min, sem conteúdo.
// O Claude Code é SIMULADO (guarda as sessões numa pasta, como o de verdade) e o socket é o falso: nada toca a rede.
// Seams: a função pura `argumentosDoTurno`, o socket falso (entra `messages.upsert`, sai `sendMessage`), o executável falso do Claude Code,
// o banco (`sessaoDoRobo`) e o `wa_estado`.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { argumentosDoTurno, INSTRUCOES_DO_PRINCIPAL, type PedidoDeTurno } from "../src/robo.ts";
import { ANA, assentar, conectar, DONO, montar, pn, RelogioFalso, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const FALSO = `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const modos = [...entrada.matchAll(/MODO:(\\w+)/g)];
  const modo = modos.length ? modos[modos.length - 1][1] : "ok";
  const iSid = args.indexOf("--session-id");
  const iRes = args.indexOf("--resume");
  const sid = iSid >= 0 ? args[iSid + 1] : iRes >= 0 ? args[iRes + 1] : null;
  const ic = args.indexOf("--mcp-config");
  let config = null;
  try { config = fs.readFileSync(args[ic + 1], "utf8"); } catch {}
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada, config, cwd: process.cwd(), sid }) + "\\n");
  const fim = (texto) => { process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: texto }) + "\\n"); process.exit(0); };
  // Como o Claude Code de verdade: retomar uma sessão que não existe sai com erro (código 1).
  if (iRes >= 0 && !fs.existsSync(path.join(process.env.WA_FALSO_SESSOES, sid))) {
    process.stderr.write("No conversation found with session ID: " + sid + "\\n");
    process.stdout.write(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["No conversation found with session ID: " + sid] }) + "\\n");
    process.exit(1);
  }
  if (iSid >= 0) fs.writeFileSync(path.join(process.env.WA_FALSO_SESSOES, sid), "x");
  process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: sid }) + "\\n");
  const esperar = () => { const t = setInterval(() => { if (fs.existsSync(process.env.WA_FALSO_LIBERA)) { clearInterval(t); fim("ok"); } }, 20); };
  if (modo === "espera") return esperar();
  if (modo === "acao") {
    process.stdout.write(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "cat /segredo/SEGREDO-NO-ARQUIVO" } }] } }) + "\\n");
    return esperar();
  }
  if (modo === "pergunta") return fim("Qual caminho você prefere?\\n1) Rápido\\n2) Completo");
  return fim("resposta do falso");
});
`;

let pasta: string;
let falso: string;
let logFalso: string;
let libera: string;
let sessoes: string;
let m: Montagem | undefined;
let s: SocketFalso;
let relogio = Date.now();
const antes: Record<string, string | undefined> = {};

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-sc-"));
  falso = join(pasta, "claude-falso");
  logFalso = join(pasta, "log.jsonl");
  libera = join(pasta, "libera");
  sessoes = join(pasta, "sessoes");
  mkdirSync(sessoes);
  writeFileSync(falso, FALSO);
  chmodSync(falso, 0o755);
  for (const k of ["WA_FALSO_LOG", "WA_FALSO_LIBERA", "WA_FALSO_SESSOES"]) antes[k] = process.env[k];
  process.env.WA_FALSO_LOG = logFalso;
  process.env.WA_FALSO_LIBERA = libera;
  process.env.WA_FALSO_SESSOES = sessoes;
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
  config?: string;
  cwd: string;
  sid: string | null;
}
const turnosVistos = (): Visto[] => (existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Visto) : []);
const banco = async () => (await m!.ctx.nucleo()).banco;
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function esperar(cond: () => boolean, ms = 4_000): Promise<void> {
  const fim = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fim) throw new Error("tempo esgotado esperando a condição");
    await pausa(15);
  }
}
const valorDe = (args: string[], flag: string): string | undefined => args[args.indexOf(flag) + 1];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Envio = { para: string; texto?: string; id?: string };
const envios = (): Envio[] =>
  s.chamadas
    .filter((c) => c.metodo === "sendMessage")
    .map((c) => {
      const conteudo = c.args[1] as { text?: string };
      return { para: c.args[0] as string, ...(conteudo.text !== undefined ? { texto: conteudo.text } : {}), id: (c.args[2] as { messageId?: string } | undefined)?.messageId };
    });
const textos = (para: string): string[] => envios().filter((e) => e.para === para && e.texto !== undefined).map((e) => e.texto!);
const aoDono = (): string[] => textos(pn(DONO));

async function cenario(o: { robo?: NonNullable<Parameters<typeof montar>[0]>["robo"]; pastaDoRobo?: string } = {}): Promise<void> {
  m = await montar({
    caminhoDoClaude: falso,
    agora: () => relogio,
    ...(o.pastaDoRobo !== undefined ? { pastaDoRobo: o.pastaDoRobo } : {}),
    robo: { prazoMs: 5_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, conversa: { janelaMs: 0 }, ...o.robo },
  });
  s = await conectar(m);
  const b = await banco();
  b.definirRobo(true, Date.now() - 60_000);
  b.aceitarAcessoTotal();
  b.definirEnvio(true);
  s.mensagens([msg({ jid: pn(ANA), texto: "oi", id: "A1", nome: "Ana Paula" })]);
  await assentar(m);
}
async function esperarTurnos(): Promise<void> {
  while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
}
let seq = 0;
const dono = (texto: string, id = `D${++seq}`) => {
  relogio += 2_000;
  // O relógio do robô pode andar horas à frente (12 h); a hora da mensagem recebida não passa do relógio de verdade.
  return msg({ jid: pn(DONO), deMim: true, texto, id, ts: Math.min(relogio, Date.now() + 1_000) });
};
async function chegar(texto: string): Promise<void> {
  s.mensagens([dono(texto)]);
  await assentar(m!);
  await esperarTurnos();
}
/** Entrega sem esperar o turno acabar. */
async function chegarSemEsperar(texto: string): Promise<void> {
  s.mensagens([dono(texto)]);
  await assentar(m!);
}
const chamarFerramenta = (nome: string, args: Record<string, unknown>, token?: string) =>
  m!.ctx.ferramentas.get(nome)!.executar(args, { temTela: false, viaCanal: true, ...(token ? { tokenDoTurno: token } : {}) });
// 0.28.0: a primeira proposta para uma conversa no turno volta com o jeito do dono e não vira rascunho; a segunda (igual) vira.
const proporComJeito = async (args: Record<string, unknown>, token?: string) => {
  const r = await chamarFerramenta("wa_propor_mensagem", args, token);
  const d = r.structuredContent as { rascunho_criado?: boolean; jeito_do_dono?: unknown } | undefined;
  return d?.rascunho_criado === false && d.jeito_do_dono !== undefined ? chamarFerramenta("wa_propor_mensagem", args, token) : r;
};
const tokenDe = (v: Visto): string => (JSON.parse(v.config!) as { mcpServers: { wa: { env: Record<string, string> } } }).mcpServers.wa.env.WA_TOKEN_DO_TURNO!;
const todosOsArquivos = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const c = join(dir, n);
    const st = statSync(c);
    return st.isDirectory() ? todosOsArquivos(c) : st.isFile() ? [c] : [];
  });

describe("os argumentos da sessão (puro)", () => {
  const base = { configMcp: "/x/mcp.json", registradas: ["wa_responder_ao_dono", "wa_estado"] };
  const ID = "11111111-2222-4333-8444-555555555555";

  it("conversa com sessão nova: --session-id e sem --no-session-persistence; retomada: --resume <id>", () => {
    const nova = argumentosDoTurno({ ...base, tipo: "conversa", sessao: { id: ID, retomar: false } });
    assert.equal(valorDe(nova, "--session-id"), ID);
    assert.ok(!nova.includes("--resume") && !nova.includes("--no-session-persistence"));
    const retoma = argumentosDoTurno({ ...base, tipo: "conversa", sessao: { id: ID, retomar: true } });
    assert.equal(valorDe(retoma, "--resume"), ID);
    assert.ok(!retoma.includes("--session-id") && !retoma.includes("--no-session-persistence"));
  });

  it("agenda (sessão própria e nova, sem guardar) e os turnos fechados nunca guardam nem retomam sessão, mesmo se pedirem", () => {
    for (const tipo of ["agenda", "aviso", "atendente", "sala", "leitor", "leitor_do_dono"] as const) {
      const args = argumentosDoTurno({ ...base, tipo, sessao: { id: ID, retomar: true } });
      assert.ok(args.includes("--no-session-persistence"), tipo);
      assert.ok(!args.includes("--resume") && !args.includes("--session-id"), tipo);
    }
    assert.ok(argumentosDoTurno({ ...base, tipo: "conversa" }).includes("--no-session-persistence"), "sem sessão pedida, como antes");
  });

  it("a caixa de pergunta do Claude Code não existe no turno; as instruções mandam a pergunta virar texto com opções numeradas", () => {
    for (const tipo of ["conversa", "agenda"] as const) {
      const args = argumentosDoTurno({ ...base, tipo, sessao: { id: ID, retomar: false } });
      const ini = args.indexOf("--disallowedTools") + 1;
      assert.ok(args.slice(ini).includes("AskUserQuestion"), `${tipo}: sem a caixa de pergunta`);
    }
    assert.match(INSTRUCOES_DO_PRINCIPAL, /AskUserQuestion/);
    assert.match(INSTRUCOES_DO_PRINCIPAL, /opções numeradas/);
    assert.match(INSTRUCOES_DO_PRINCIPAL, /resposta final/);
  });
});

describe("J9: a sessão continua entre mensagens", () => {
  it("a segunda mensagem retoma a mesma sessão (o id vai junto), na mesma pasta; o id fica guardado; turno retomado não repete o contexto", async () => {
    await cenario();
    await chegar("primeira");
    const [a] = turnosVistos();
    const id = valorDe(a!.args, "--session-id");
    assert.match(id!, UUID);
    assert.ok(!a!.args.includes("--resume"));
    assert.equal((await banco()).sessaoDoRobo()?.id, id);
    await chegar("segunda");
    const b = turnosVistos()[1]!;
    assert.equal(valorDe(b.args, "--resume"), id, "retoma a mesma sessão");
    assert.ok(!b.args.includes("--session-id"));
    assert.equal(b.cwd, a!.cwd);
    assert.ok(!b.entrada.includes("Últimas mensagens"), "a sessão já sabe: o contexto não vai de novo");
    assert.equal((await banco()).sessaoDoRobo()?.id, id, "continua a mesma");
  });

  it("'pare' no meio do turno mata o turno; a próxima mensagem retoma a MESMA sessão", async () => {
    await cenario();
    await chegarSemEsperar("MODO:espera trabalho longo");
    await esperar(() => turnosVistos().length === 1);
    const id = turnosVistos()[0]!.sid;
    await chegarSemEsperar("pare");
    await esperar(() => aoDono().some((t) => /Parei/.test(t)));
    await esperarTurnos();
    assert.equal((await banco()).sessaoDoRobo()?.id, id, "'pare' não perde a sessão");
    await chegar("MODO:ok e agora");
    const b = turnosVistos()[1]!;
    assert.equal(valorDe(b.args, "--resume"), id);
  });

  it("'nova conversa': confirma em uma frase, não gasta turno, apaga a sessão; a próxima começa outra, sem o contexto de antes", async () => {
    await cenario();
    await chegar("primeira");
    const id = turnosVistos()[0]!.sid;
    const turnos = turnosVistos().length;
    await chegar("Nova conversa.");
    assert.equal(turnosVistos().length, turnos, "não vai ao modelo");
    const confirmacao = aoDono().at(-1)!;
    assert.match(confirmacao, /conversa nova/i);
    assert.ok(!confirmacao.includes("\n"), "uma frase");
    assert.equal((await banco()).sessaoDoRobo(), undefined);
    await chegar("segunda");
    const b = turnosVistos().at(-1)!;
    const novo = valorDe(b.args, "--session-id");
    assert.match(novo!, UUID);
    assert.notEqual(novo, id);
    assert.ok(!b.entrada.includes("Últimas mensagens"), "depois de 'nova conversa' o que veio antes não volta pelo contexto");
  });

  it("'nova conversa' não espera: no meio de um turno longo, interrompe, troca a sessão e esvazia a fila", async () => {
    await cenario();
    await chegarSemEsperar("MODO:espera trabalho longo");
    await esperar(() => turnosVistos().length === 1);
    const id = turnosVistos()[0]!.sid;
    await chegarSemEsperar("pedido que ficou na fila");
    await esperar(() => aoDono().some((t) => /fila/.test(t)));
    await chegarSemEsperar("nova conversa");
    await esperar(() => aoDono().some((t) => /conversa nova/i.test(t)));
    await esperarTurnos();
    assert.equal((await banco()).sessaoDoRobo(), undefined);
    assert.equal(turnosVistos().length, 1, "o pedido da fila foi descartado");
    await chegar("MODO:ok recomeço");
    const novo = valorDe(turnosVistos()[1]!.args, "--session-id");
    assert.match(novo!, UUID);
    assert.notEqual(novo, id);
  });

  it("12 h sem mensagem do dono começam sessão nova; com menos que isso a sessão continua", async () => {
    await cenario();
    await chegar("primeira");
    const id = turnosVistos()[0]!.sid;
    relogio += 11 * 3_600_000;
    await chegar("onze horas depois");
    assert.equal(valorDe(turnosVistos()[1]!.args, "--resume"), id, "11 h: continua");
    relogio += 12 * 3_600_000 + 1_000;
    await chegar("doze horas depois");
    const c = turnosVistos()[2]!;
    assert.ok(!c.args.includes("--resume"));
    const novo = valorDe(c.args, "--session-id");
    assert.match(novo!, UUID);
    assert.notEqual(novo, id, "passou de 12 h: sessão nova");
    assert.equal((await banco()).sessaoDoRobo()?.id, novo);
  });

  it("retomada que falha (sessão apagada) começa uma nova e avisa em uma frase; o pedido é atendido", async () => {
    await cenario();
    await chegar("primeira");
    const id = turnosVistos()[0]!.sid!;
    rmSync(join(sessoes, id));
    await chegar("segunda");
    const vistos = turnosVistos();
    assert.equal(vistos.length, 3, "tentou retomar e, falhando, começou outra");
    assert.equal(valorDe(vistos[1]!.args, "--resume"), id);
    const novo = valorDe(vistos[2]!.args, "--session-id");
    assert.match(novo!, UUID);
    assert.notEqual(novo, id);
    assert.match(vistos[2]!.entrada, /segunda/, "o mesmo pedido");
    assert.equal((await banco()).sessaoDoRobo()?.id, novo);
    const avisos = aoDono().filter((t) => /retomar/i.test(t));
    assert.equal(avisos.length, 1, "um aviso");
    assert.ok(!avisos[0]!.includes("\n"), "uma frase");
    assert.equal(aoDono().at(-1), "resposta do falso", "o pedido foi respondido");
    assert.ok(!aoDono().some((t) => /Não consegui responder/.test(t)), "não é falha do turno");
  });

  it("trocar a pasta do robô começa sessão nova, sem aviso", async () => {
    await cenario();
    (await banco()).definirSessaoDoRobo({ id: "antiga", pasta: "/outra/pasta", ultima_do_dono_em: relogio });
    await chegar("depois de trocar a pasta");
    const a = turnosVistos()[0]!;
    assert.ok(!a.args.includes("--resume"), "a sessão da outra pasta não vale");
    const novo = valorDe(a.args, "--session-id");
    assert.match(novo!, UUID);
    assert.equal((await banco()).sessaoDoRobo()?.id, novo);
    assert.deepEqual(aoDono(), ["resposta do falso"], "sem aviso");
  });

  it("agenda tem sessão própria e nova: não guarda, não retoma e não mexe na da conversa", async () => {
    await cenario();
    await chegar("primeira");
    const id = turnosVistos()[0]!.sid;
    const r = await m!.ctx.robo.rodar({ tipo: "agenda", instrucao: "MODO:ok rotina" } satisfies PedidoDeTurno);
    assert.equal(r.ok, true);
    const ag = turnosVistos()[1]!;
    assert.ok(!ag.args.includes("--resume") && !ag.args.includes("--session-id"));
    assert.ok(ag.args.includes("--no-session-persistence"));
    assert.equal((await banco()).sessaoDoRobo()?.id, id, "a sessão da conversa segue a mesma");
    await chegar("segunda");
    assert.equal(valorDe(turnosVistos()[2]!.args, "--resume"), id);
  });

  it("o identificador fica cifrado (nenhum arquivo o tem em claro), o estado não o mostra e o desconectar o apaga", async () => {
    await cenario();
    await chegar("primeira");
    const id = turnosVistos()[0]!.sid!;
    for (const arquivo of todosOsArquivos(m!.dir)) {
      assert.ok(!readFileSync(arquivo).toString("latin1").includes(id), `${arquivo} guarda o id em claro`);
    }
    const estado = JSON.stringify((await chamarFerramenta("wa_estado", {})).structuredContent);
    assert.ok(!estado.includes(id), "o estado não mostra o id");
    assert.match(estado, /conversa_continua/);
    (await banco()).apagarTudo();
    assert.equal((await banco()).sessaoDoRobo(), undefined, "apagado no desconectar");
    for (const arquivo of todosOsArquivos(m!.dir)) assert.ok(!readFileSync(arquivo).toString("latin1").includes(id));
  });
});

describe("J10: a pergunta da skill e o '1' sem citação", () => {
  it("a pergunta chega ao dono como texto com opções numeradas; a próxima mensagem retoma a sessão e responde", async () => {
    await cenario();
    await chegar("MODO:pergunta quero planejar um sistema");
    assert.equal(aoDono().at(-1), "Qual caminho você prefere?\n1) Rápido\n2) Completo");
    const id = turnosVistos()[0]!.sid;
    await chegar("1");
    const b = turnosVistos()[1]!;
    assert.equal(valorDe(b.args, "--resume"), id, "a resposta vai à mesma sessão");
    assert.match(b.entrada, /^1/);
  });

  it("'1' sem citação com a pergunta do robô DEPOIS do rascunho vai ao robô; o rascunho segue aberto e nada vai à Ana", async () => {
    await cenario();
    const n = turnosVistos().length;
    const turno = m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:espera x" });
    await esperar(() => turnosVistos().length === n + 1);
    const r = await proporComJeito({ para: "Ana Paula", texto: "Chego às 10" }, tokenDe(turnosVistos()[n]!));
    assert.equal(r.isError, undefined, JSON.stringify(r));
    writeFileSync(libera, "x");
    await turno;
    rmSync(libera, { force: true });
    relogio += 2_000;
    await chegar("MODO:pergunta e agora?");
    assert.equal(aoDono().at(-1), "Qual caminho você prefere?\n1) Rápido\n2) Completo");
    const turnos = turnosVistos().length;
    await chegar("1");
    assert.equal(turnosVistos().length, turnos + 1, "o 1 foi ao robô como resposta");
    assert.equal(textos(pn(ANA)).length, 0, "nada foi à Ana");
    assert.equal((await banco()).atendenteDoRobo().rascunhos.length, 1, "o rascunho segue aberto");
  });

  it("'1' sem citação com o rascunho como última mensagem do robô aprova o rascunho, sem turno", async () => {
    await cenario();
    const n = turnosVistos().length;
    const turno = m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:espera x" });
    await esperar(() => turnosVistos().length === n + 1);
    await proporComJeito({ para: "Ana Paula", texto: "Chego às 10" }, tokenDe(turnosVistos()[n]!));
    writeFileSync(libera, "x");
    await turno;
    rmSync(libera, { force: true });
    relogio += 2_000;
    const turnos = turnosVistos().length;
    await chegar("1");
    assert.equal(turnosVistos().length, turnos, "sem turno");
    assert.deepEqual(textos(pn(ANA)), ["Chego às 10"]);
  });
});

describe("J11: mensagem durante o turno entra na fila", () => {
  it("aviso 'ficou na fila' uma vez por turno; as que chegarem se juntam e são tratadas depois, na mesma sessão", async () => {
    await cenario();
    await chegarSemEsperar("MODO:espera trabalho longo");
    await esperar(() => turnosVistos().length === 1);
    const id = turnosVistos()[0]!.sid;
    await chegarSemEsperar("segunda mensagem B");
    await esperar(() => aoDono().some((t) => /fila/.test(t)));
    await chegarSemEsperar("terceira mensagem C");
    await pausa(150);
    assert.equal(aoDono().filter((t) => /fila/.test(t)).length, 1, "o aviso é um só");
    assert.equal(turnosVistos().length, 1, "nada roda enquanto o turno está em andamento");
    writeFileSync(libera, "x");
    await esperar(() => turnosVistos().length === 2);
    rmSync(libera, { force: true });
    await esperarTurnos();
    assert.equal(turnosVistos().length, 2, "as duas viraram um turno só");
    const b = turnosVistos()[1]!;
    assert.equal(valorDe(b.args, "--resume"), id, "na mesma sessão");
    assert.match(b.entrada, /segunda mensagem B/);
    assert.match(b.entrada, /terceira mensagem C/);
    assert.ok(aoDono().includes("resposta do falso"));
    assert.equal(aoDono().filter((t) => /fila/.test(t)).length, 1, "nenhum aviso de fila a mais quando a juntada roda");
  });
});

describe("J8: o ritmo do andamento em turno longo", () => {
  it("a cada 5 min na primeira meia hora (5, 10, 15, 20, 25, 30) e depois a cada 30 min; sem conteúdo; fora do teto por turno", async () => {
    const rel = new RelogioFalso();
    await cenario({ robo: { temporizador: rel } as never });
    const turno = m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:acao faça" });
    await esperar(() => turnosVistos().length === 1 && rel.pendentes.length > 0);
    await esperar(() => m!.ctx.robo.turnoEmAndamento?.ultima_acao !== undefined);
    const antesDosAvisos = aoDono().length;
    for (let i = 1; i <= 6; i++) {
      assert.deepEqual(rel.pendentes, [5 * 60_000], `aviso ${i}: o próximo é daqui a 5 min`);
      rel.avancar(5 * 60_000);
      await esperar(() => aoDono().length === antesDosAvisos + i);
      await esperar(() => rel.pendentes.length === 1);
    }
    assert.deepEqual(rel.pendentes, [30 * 60_000], "depois dos 30 min, de 30 em 30");
    rel.avancar(30 * 60_000);
    await esperar(() => aoDono().length === antesDosAvisos + 7);
    await esperar(() => rel.pendentes.length === 1);
    assert.deepEqual(rel.pendentes, [30 * 60_000]);
    const avisos = aoDono().slice(antesDosAvisos);
    assert.equal(avisos.length, 7);
    for (const t of avisos) {
      assert.equal(t, "Ainda trabalhando: rodando um comando");
      assert.ok(!t.includes("SEGREDO") && !t.includes("/segredo"));
    }
    assert.equal(m!.ctx.robo.mensagensNoTurno, 0, "fora do teto de mensagens do turno");
    writeFileSync(libera, "x");
    assert.equal((await turno).ok, true);
  });
});
