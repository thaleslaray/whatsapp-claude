// 0.23.0, ticket 04: a sala de pedidos. J8 (autorizado com "Claude," → resposta no grupo citando o pedido; não autorizado ou sem
// chamada → nada; entrou alguém → a sala pausa e avisa), J9 (o turno da sala não lê outra conversa nem lista conversas) e J11
// (criar a sala e ampliar a lista pedem cartão; tirar pessoa e desfazer não). Os freios de envio do atendente valem para a sala.
// O Claude Code é SIMULADO e o socket é o falso: nada toca a rede, e o relógio dos envios é falso.
// Seams: ferramentas MCP (wa_sala, wa_sala_conversa, wa_sala_memoria, wa_estado), o socket falso (entra `messages.upsert` e
// `group-participants.update`, sai `sendMessage`), o executável falso do Claude Code (lê `WA_FALSO_*`) e o registro de ações.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { juntarFicha } from "../src/atendente.ts";
import { CHAMADA_PADRAO_DA_SALA, pedidoDaChamada } from "../src/sala.ts";
import { FERRAMENTAS_DA_SALA, FERRAMENTAS_DO_ATENDENTE, FERRAMENTAS_DO_TURNO } from "../src/robo.ts";
import { ANA, assentar, BETO, chamar, chamarCru, clicar, conectar, conectarCliente, DONO, ehFormularioDoApp, formularioDe, GRUPO, montar, OUTRO_GRUPO, pn, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const RESP = "O prazo é sexta-feira.";
const FALSO = `#!/usr/bin/env node
const fs = require("fs");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const modo = (/MODO:(\\w+)/.exec(entrada) || [])[1] || "ok";
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada }) + "\\n");
  const fim = (o, codigo = 0) => { process.stdout.write(JSON.stringify(o)); process.exit(codigo); };
  if (modo === "erro") { process.stderr.write("deu ruim"); return process.exit(2); }
  const texto = modo === "vazio" ? "" : modo === "longo" ? "x".repeat(5000) : "${RESP}";
  if (modo === "lento") return setTimeout(() => fim({ type: "result", is_error: false, result: texto }), 600);
  return fim({ type: "result", is_error: false, result: texto });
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
  pasta = mkdtempSync(join(tmpdir(), "wa-sala-"));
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

const turnosVistos = (): Array<{ args: string[]; entrada: string }> => (existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const registro = (): Array<Record<string, unknown>> =>
  existsSync(m!.caminhoRegistro) ? readFileSync(m!.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
const recusasDaSala = () => registro().filter((l) => l.evento === "sala_recusa").map((l) => l.motivo);
type Envio = { para: string; texto?: string; id?: string; citou?: string };
const envios = (): Envio[] =>
  s.chamadas
    .filter((c) => c.metodo === "sendMessage")
    .map((c) => {
      const conteudo = c.args[1] as { text?: string };
      const opcoes = c.args[2] as { messageId?: string; quoted?: { key?: { id?: string } } } | undefined;
      return { para: c.args[0] as string, ...(conteudo.text !== undefined ? { texto: conteudo.text } : {}), id: opcoes?.messageId, ...(opcoes?.quoted?.key?.id ? { citou: opcoes.quoted.key.id } : {}) };
    });
const textos = (para: string): Envio[] => envios().filter((e) => e.para === para && e.texto !== undefined);
const noGrupo = (g = GRUPO) => textos(g);
const aoDono = () => textos(pn(DONO));
const presencas = () => s.chamadas.filter((c) => c.metodo === "sendPresenceUpdate").map((c) => `${c.args[0] as string}:${c.args[1] as string}`);

interface OpcoesDoCenario {
  /** Quem pode pedir (números). Padrão: só a Ana. */
  autorizados?: string[];
  chamada?: string;
  criarSala?: boolean;
  escolherGrupo?: boolean;
  envio?: boolean;
  ligado?: boolean;
  envioALeads?: { intervaloMs?: number; esperar?: (ms: number) => Promise<void> };
  limiteDiario?: number;
  comAtendente?: boolean;
}

/** Dono conectado, robô e envio ligados, o grupo escolhido e a sala criada com a Ana autorizada. */
async function cenario(o: OpcoesDoCenario = {}): Promise<void> {
  relogio = Date.now();
  m = await montar({
    caminhoDoClaude: falso,
    agora: () => relogio,
    ...(o.envioALeads ? { envioALeads: o.envioALeads } : {}),
    ...(o.limiteDiario !== undefined ? { limiteDiario: o.limiteDiario } : {}),
    robo: { prazoMs: 5_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, conversa: { janelaMs: 0 } },
  });
  s = await conectar(m, { grupos: { [GRUPO]: { id: GRUPO, subject: "Time", size: 3, participants: [] }, [OUTRO_GRUPO]: { id: OUTRO_GRUPO, subject: "Outro", size: 3, participants: [] } } });
  const ligadoEm = relogio - 60_000;
  const { banco } = await m.ctx.nucleo();
  if (o.escolherGrupo ?? true) banco.permitirGrupo(GRUPO);
  if (o.ligado ?? true) banco.definirRobo(true, ligadoEm);
  if (o.envio ?? true) banco.definirEnvio(true);
  banco.mudarAtendenteDoRobo((d) => {
    if (o.comAtendente) {
      d.ficha = juntarFicha(undefined, { dono: "Dono Teste", vende: "Curso" }, ligadoEm);
      d.conversas.push({ chave: pn(ANA), desde: ligadoEm, modo: "rascunho" });
    }
    if (o.criarSala ?? true) d.salas = [{ grupo: GRUPO, autorizados: o.autorizados ?? [ANA], chamada: o.chamada ?? CHAMADA_PADRAO_DA_SALA, desde: ligadoEm }];
  });
}

async function esperarTurnos(): Promise<void> {
  while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
}
async function chegar(...mensagens: ReturnType<typeof msg>[]): Promise<void> {
  s.mensagens(mensagens);
  await assentar(m!);
  await esperarTurnos();
}
// O transporte recusa mensagem do futuro: o relógio do teste pode andar mais que o real, a mensagem não.
const agoraReal = () => Math.min(relogio, Date.now());
const pedido = (quem: string, texto: string, id: string, jid = GRUPO) => msg({ jid, participante: pn(quem), nome: quem === ANA ? "Ana" : "Beto", texto, id, ts: agoraReal() });
const doDono = (texto: string, id: string) => msg({ jid: GRUPO, deMim: true, texto, id, ts: agoraReal() });
const comMencao = (quem: string, texto: string, id: string, mencionados: string[]) =>
  msg({ jid: GRUPO, participante: pn(quem), id, ts: agoraReal(), message: { extendedTextMessage: { text: texto, contextInfo: { mentionedJid: mencionados } } } });
const dadosDaSala = async () => (await m!.ctx.nucleo()).banco.atendenteDoRobo().salas ?? [];
async function entrouAlguem(jid = GRUPO): Promise<void> {
  s.emitir("group-participants.update", { id: jid, author: pn(ANA), participants: [{ id: pn("5511900001111"), phoneNumber: pn("5511900001111") }], action: "add" });
  await assentar(m!);
  await esperarTurnos();
}

describe("a palavra de chamada", () => {
  it("o padrão é 'Claude,'; vale no começo, sem diferença de maiúscula, e o resto da mensagem é o pedido", () => {
    assert.equal(CHAMADA_PADRAO_DA_SALA, "Claude,");
    assert.equal(pedidoDaChamada("Claude, qual o prazo?", "Claude,", false), "qual o prazo?");
    assert.equal(pedidoDaChamada("  claude,   qual o prazo?", "Claude,", false), "qual o prazo?");
    assert.equal(pedidoDaChamada("CLAUDE,qual o prazo?", "Claude,", false), "qual o prazo?");
  });
  it("no meio da frase, ou sem a vírgula, não é chamada", () => {
    assert.equal(pedidoDaChamada("alguém avisa o Claude, por favor", "Claude,", false), undefined);
    assert.equal(pedidoDaChamada("Claude qual o prazo?", "Claude,", false), undefined);
    assert.equal(pedidoDaChamada("Claudette, oi", "Claude", false), undefined, "palavra de chamada que termina em letra pede fim de palavra");
    assert.equal(pedidoDaChamada("Claude, oi", "Claude", false), "oi");
  });
  it("a menção ao número do dono chama sem a palavra; o pedido sai sem o @número", () => {
    assert.equal(pedidoDaChamada("@5511988887777 qual o prazo?", "Claude,", true), "qual o prazo?");
    assert.equal(pedidoDaChamada("qual o prazo? @5511988887777", "Claude,", true), "qual o prazo?");
    assert.equal(pedidoDaChamada("qual o prazo?", "Claude,", false), undefined);
  });
});

describe("J8: a sala atende quem está autorizado e chamou", () => {
  it("autorizado com 'Claude,': um turno da sala, resposta no grupo citando o pedido, com digitando; o pedido é a tarefa e o grupo é contexto", async () => {
    await cenario();
    await chegar(pedido(BETO, "o relatório saiu ontem", "G0"), pedido(ANA, "Claude, qual é o prazo do relatório?", "G1"));
    assert.equal(turnosVistos().length, 1);
    const entrada = turnosVistos()[0]!.entrada;
    assert.match(entrada, /qual é o prazo do relatório\?/, "o pedido é a tarefa do turno");
    assert.match(entrada, /o relatório saiu ontem/, "as últimas mensagens do grupo vão como contexto");
    assert.deepEqual(noGrupo().map((e) => e.texto), [RESP]);
    assert.equal(noGrupo()[0]!.citou, "G1", "responde citando o pedido");
    assert.deepEqual(presencas(), [`composing:${GRUPO}`, `paused:${GRUPO}`]);
    assert.equal(aoDono().length, 0, "o dono não é incomodado quando dá certo");
    // O id enviado entra nos ids do robô: o eco nunca dispara nada.
    const idEnviado = noGrupo()[0]!.id!;
    assert.equal(m!.ctx.transporte!.jaEnviei(idEnviado), true);
    await chegar(msg({ jid: GRUPO, deMim: true, texto: RESP, id: idEnviado, ts: agoraReal() }));
    assert.equal(turnosVistos().length, 1);
    assert.equal(noGrupo().length, 1);
    // O registro não leva conteúdo, nem o número de quem pediu.
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    for (const segredo of ["prazo do relatório", "o relatório saiu", RESP, ANA, BETO]) assert.ok(!bruto.includes(segredo), `o registro não pode ter "${segredo}"`);
    assert.ok(registro().some((l) => l.evento === "sala_envio" && l.resultado === "enviado"));
    assert.ok(registro().some((l) => l.evento === "turno" && l.tipo === "sala"));
  });

  it("a menção ao número do dono chama, com ou sem sufixo de aparelho", async () => {
    await cenario();
    await chegar(comMencao(ANA, "@5511988887777 qual é o prazo?", "M1", [pn(DONO)]));
    assert.equal(turnosVistos().length, 1);
    assert.match(turnosVistos()[0]!.entrada, /qual é o prazo\?/);
    assert.equal(noGrupo().length, 1);
    await chegar(comMencao(ANA, "@5511988887777 e o orçamento?", "M2", [`${DONO}:7@s.whatsapp.net`]));
    assert.equal(turnosVistos().length, 2);
    // Menção a outra pessoa não chama.
    await chegar(comMencao(ANA, "@5521987654321 e o orçamento?", "M3", [pn(BETO)]));
    assert.equal(turnosVistos().length, 2);
    assert.ok(recusasDaSala().includes("sem_chamada"));
  });

  it("não autorizado com chamada, autorizado sem chamada, o próprio dono e mídia: nenhum turno, e o motivo vai ao registro", async () => {
    await cenario();
    await chegar(pedido(BETO, "Claude, qual é o prazo?", "N1"));
    assert.deepEqual(recusasDaSala(), ["nao_autorizado"]);
    await chegar(pedido(ANA, "qual é o prazo do relatório?", "N2"));
    assert.ok(recusasDaSala().includes("sem_chamada"));
    await chegar(doDono("Claude, qual é o prazo?", "N3"));
    assert.ok(recusasDaSala().includes("do_dono"));
    await chegar(msg({ jid: GRUPO, participante: pn(ANA), id: "N4", ts: agoraReal(), message: { imageMessage: { mimetype: "image/jpeg", caption: "Claude, olha", url: "https://x/y", directPath: "/y", mediaKey: Buffer.alloc(32), fileLength: 10, fileSha256: Buffer.alloc(32), fileEncSha256: Buffer.alloc(32) } } }));
    assert.ok(recusasDaSala().includes("so_texto"));
    await chegar(pedido(ANA, "Claude,", "N5"));
    assert.ok(recusasDaSala().includes("pedido_vazio"));
    assert.equal(turnosVistos().length, 0);
    assert.equal(noGrupo().length, 0);
    assert.equal(aoDono().length, 0);
    // O registro guarda o motivo e o grupo, nunca o conteúdo nem quem escreveu.
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    for (const segredo of ["qual é o prazo", "olha", BETO, ANA]) assert.ok(!bruto.includes(segredo), `o registro não pode ter "${segredo}"`);
  });

  it("grupo que não é sala nunca dispara (e nem polui o registro); conversa individual também não", async () => {
    await cenario();
    (await m!.ctx.nucleo()).banco.permitirGrupo(OUTRO_GRUPO);
    await chegar(pedido(ANA, "Claude, qual é o prazo?", "O1", OUTRO_GRUPO));
    await chegar(msg({ jid: pn(ANA), texto: "Claude, qual é o prazo?", id: "O2", ts: agoraReal() }));
    assert.equal(turnosVistos().length, 0);
    assert.deepEqual(recusasDaSala(), []);
    assert.equal(noGrupo(OUTRO_GRUPO).length, 0);
  });

  it("robô desligado, mensagem de antes de ligar, de antes da sala e antiga: nenhum turno", async () => {
    await cenario({ ligado: false });
    await chegar(pedido(ANA, "Claude, oi", "R1"));
    assert.ok(recusasDaSala().includes("robo_desligado"));
    (await m!.ctx.nucleo()).banco.definirRobo(true, relogio - 60_000);
    await chegar(msg({ jid: GRUPO, participante: pn(ANA), texto: "Claude, oi", id: "R2", ts: relogio - 120_000 }));
    assert.ok(recusasDaSala().includes("antes_de_ligar"));
    (await m!.ctx.nucleo()).banco.mudarAtendenteDoRobo((d) => void (d.salas![0]!.desde = relogio - 5_000));
    await chegar(msg({ jid: GRUPO, participante: pn(ANA), texto: "Claude, oi", id: "R3", ts: relogio - 30_000 }));
    assert.ok(recusasDaSala().includes("antes_da_sala"));
    assert.equal(turnosVistos().length, 0);
  });

  it("a palavra de chamada é configurável por sala: a nova chama e a antiga não", async () => {
    await cenario({ chamada: "Oi robô" });
    await chegar(pedido(ANA, "Claude, qual é o prazo?", "C1"));
    assert.equal(turnosVistos().length, 0);
    await chegar(pedido(ANA, "oi robô qual é o prazo?", "C2"));
    assert.equal(turnosVistos().length, 1);
    assert.equal(noGrupo()[0]!.citou, "C2");
  });

  it("o turno que falha (ou escreve nada) avisa o dono com o nome do grupo e nada vai ao grupo", async () => {
    await cenario();
    await chegar(pedido(ANA, "Claude, MODO:erro oi", "F1"));
    assert.equal(noGrupo().length, 0);
    assert.match(aoDono().at(-1)!.texto!, /Time/);
    await chegar(pedido(ANA, "Claude, MODO:vazio oi", "F2"));
    assert.equal(noGrupo().length, 0);
    assert.equal(aoDono().length, 2);
    await chegar(pedido(ANA, "Claude, MODO:longo oi", "F3"));
    assert.equal(noGrupo().length, 0);
    assert.equal(aoDono().length, 3);
  });

  it("se o dono tira a pessoa ou desfaz a sala durante o turno, a resposta é descartada", async () => {
    await cenario();
    s.mensagens([pedido(ANA, "Claude, MODO:lento oi", "D1")]);
    await assentar(m!);
    for (let i = 0; i < 100 && !m!.ctx.robo.escopoDaSala; i++) await new Promise((r) => setTimeout(r, 20));
    (await m!.ctx.nucleo()).banco.mudarAtendenteDoRobo((d) => void (d.salas![0]!.autorizados = []));
    await esperarTurnos();
    assert.equal(noGrupo().length, 0);
    assert.ok(registro().some((l) => l.evento === "sala_envio" && l.resultado === "descartado"));
  });
});

describe("J8: entrou alguém novo, a sala pausa até o dono confirmar", () => {
  it("pausa, avisa o dono na conversa comigo mesmo; pedido de autorizado não dispara; só o dono retoma (com formulário)", async () => {
    await cenario();
    await entrouAlguem();
    assert.equal((await dadosDaSala())[0]!.pausada !== undefined, true);
    assert.equal(aoDono().length, 1);
    assert.match(aoDono()[0]!.texto!, /Time/);
    assert.match(aoDono()[0]!.texto!, /pausei|pausada/i);
    await chegar(pedido(ANA, "Claude, qual é o prazo?", "P1"));
    assert.equal(turnosVistos().length, 0);
    assert.ok(recusasDaSala().includes("pausada"));
    assert.equal(noGrupo().length, 0);
    // Entrar mais gente com a sala já pausada não repete o aviso.
    await entrouAlguem();
    assert.equal(aoDono().length, 1);
    // O dono confirma: retomar pede o cartão.
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      const previa = await chamarCru(c, "wa_sala", { grupo: GRUPO, retomar: true });
      assert.ok(ehFormularioDoApp(previa), "retomar pede formulário");
      assert.equal((await dadosDaSala())[0]!.pausada !== undefined, true, "sem clique, continua pausada");
      assert.ok(!(await clicar(c, previa)).isError);
      assert.equal((await dadosDaSala())[0]!.pausada, undefined);
    } finally {
      await fechar();
    }
    await chegar(pedido(ANA, "Claude, qual é o prazo?", "P2"));
    assert.equal(turnosVistos().length, 1);
    assert.equal(noGrupo().length, 1);
  });

  it("saiu alguém ou virou admin não pausa; entrar em grupo que não é sala não faz nada", async () => {
    await cenario();
    s.emitir("group-participants.update", { id: GRUPO, author: pn(ANA), participants: [{ id: pn(BETO) }], action: "remove" });
    s.emitir("group-participants.update", { id: GRUPO, author: pn(ANA), participants: [{ id: pn(BETO) }], action: "promote" });
    await assentar(m!);
    (await m!.ctx.nucleo()).banco.permitirGrupo(OUTRO_GRUPO);
    await entrouAlguem(OUTRO_GRUPO);
    assert.equal((await dadosDaSala())[0]!.pausada, undefined);
    assert.equal(aoDono().length, 0);
  });

  it("o estado mostra as salas e se estão pausadas", async () => {
    await cenario();
    const { cliente: c, fechar } = await conectarCliente(m!.ctx);
    try {
      type Estado = { robo: { salas: Array<{ id: string; pausada: boolean; autorizados: number; chamada: string }> } };
      const antes = ((await chamar(c, "wa_estado")) as unknown as Estado).robo.salas;
      assert.deepEqual(antes.map((x) => [x.pausada, x.autorizados, x.chamada]), [[false, 1, "Claude,"]]);
      await entrouAlguem();
      const depois = ((await chamar(c, "wa_estado")) as unknown as Estado).robo.salas;
      assert.deepEqual(depois.map((x) => x.pausada), [true]);
      assert.ok(!JSON.stringify(depois).includes(ANA), "o estado não mostra os números");
    } finally {
      await fechar();
    }
  });
});

describe("J9 (sala): o turno da sala não lê outra conversa nem lista conversas", () => {
  it("os argumentos do Claude Code: só as duas ferramentas da sala permitidas, todo o resto negado, sem nativas", async () => {
    await cenario();
    await chegar(pedido(ANA, "Claude, oi", "T1"));
    const args = turnosVistos()[0]!.args;
    const depois = (flag: string) => {
      const ini = args.indexOf(flag) + 1;
      const fim = args.findIndex((a, i) => i >= ini && a.startsWith("--"));
      return args.slice(ini, fim === -1 ? undefined : fim).map((n) => n.replace("mcp__wa__", ""));
    };
    const permitidas = depois("--allowedTools");
    const negadas = depois("--disallowedTools");
    assert.deepEqual([...permitidas].sort(), [...FERRAMENTAS_DA_SALA].sort());
    assert.deepEqual([...permitidas].sort(), ["wa_sala_conversa", "wa_sala_memoria"]);
    for (const proibida of ["wa_listar_conversas", "wa_ler_conversa", "wa_buscar", "wa_listar_grupos", "wa_memoria", "wa_estado", "wa_responder_ao_dono", "wa_responder", "wa_responder_lote", "wa_iniciar_conversa", "wa_enviar_arquivo", "wa_sala", "wa_atender", "wa_atendente_conversa", "wa_atendente_memoria", "wa_anotar", "wa_abrir_midia", "wa_buscar_historico", "wa_transcrever", "wa_robo", "wa_escolher_grupos"]) {
      assert.ok(!permitidas.includes(proibida), `${proibida} não pode ser permitida`);
      assert.ok(negadas.includes(proibida), `${proibida} tem de estar na lista de negadas`);
    }
    const registradas = [...m!.ctx.ferramentas.keys()];
    assert.deepEqual([...new Set([...permitidas, ...negadas])].sort(), [...registradas].sort());
    assert.equal(args[args.indexOf("--tools") + 1], "");
    assert.equal(args[args.indexOf("--permission-mode") + 1], "dontAsk");
    // Os outros conjuntos não ganham as ferramentas da sala, e o do atendente não ganha as da sala.
    for (const f of FERRAMENTAS_DA_SALA) {
      assert.ok(!FERRAMENTAS_DO_TURNO.includes(f));
      assert.ok(!FERRAMENTAS_DO_ATENDENTE.includes(f));
    }
  });

  it("as ferramentas da sala não têm argumento de conversa e só valem dentro do turno da sala, com o grupo fixado pelo servidor", async () => {
    await cenario({ comAtendente: true });
    // Outra conversa e outro grupo, com conteúdo que não pode vazar para o turno da sala.
    await chegar(msg({ jid: pn(BETO), texto: "segredo-do-beto-123", id: "X0", ts: agoraReal() }));
    (await m!.ctx.nucleo()).banco.permitirGrupo(OUTRO_GRUPO);
    await chegar(pedido(BETO, "segredo-do-outro-grupo-456", "X00", OUTRO_GRUPO));
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const { tools } = await cliente.listTools();
      for (const nome of FERRAMENTAS_DA_SALA) {
        const ferramenta = tools.find((t) => t.name === nome)!;
        const props = Object.keys((ferramenta.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
        assert.ok(!props.some((p) => /conversa|jid|id|numero|nome|chat|grupo/.test(p)), `${nome} não pode aceitar conversa: ${props.join(",")}`);
      }
      for (const nome of FERRAMENTAS_DA_SALA) assert.equal((await chamarCru(cliente, nome, {})).isError, true, `${nome} fora do turno`);
      s.mensagens([pedido(ANA, "Claude, MODO:lento o que o grupo disse?", "X1"), pedido(BETO, "mensagem-do-time-789", "X2")]);
      await assentar(m!);
      for (let i = 0; i < 100 && !m!.ctx.robo.escopoDaSala; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(m!.ctx.robo.escopoDaSala?.conversa, GRUPO);
      const conversa = await chamar(cliente, "wa_sala_conversa", {});
      const bruto = JSON.stringify(conversa);
      assert.match(bruto, /mensagem-do-time-789/);
      assert.ok(!bruto.includes("segredo-do-beto-123"), "a conversa do Beto não pode aparecer");
      assert.ok(!bruto.includes("segredo-do-outro-grupo-456"), "o outro grupo não pode aparecer");
      assert.ok(!bruto.includes(BETO) && !bruto.includes(ANA), "números de quem escreveu não saem");
      assert.equal((await chamarCru(cliente, "wa_sala_conversa", { conversa: pn(BETO) })).isError, true, "argumento de conversa recusado");
      assert.equal((await chamarCru(cliente, "wa_sala_memoria", { conversa: pn(BETO) })).isError, true);
      assert.ok(!JSON.stringify(await chamar(cliente, "wa_sala_memoria", {})).includes("beto"));
      // As do atendente não valem dentro do turno da sala.
      for (const nome of FERRAMENTAS_DO_ATENDENTE) assert.equal((await chamarCru(cliente, nome, {})).isError, true, `${nome} no turno da sala`);
      await esperarTurnos();
      assert.equal((await chamarCru(cliente, "wa_sala_conversa", {})).isError, true);
      assert.equal(m!.ctx.robo.escopoDaSala, undefined);
    } finally {
      await fechar();
    }
  });

  it("as da sala não valem dentro do turno do atendente", async () => {
    await cenario({ comAtendente: true });
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      s.mensagens([msg({ jid: pn(ANA), texto: "MODO:lento oi", id: "Y1", ts: agoraReal() })]);
      await assentar(m!);
      for (let i = 0; i < 100 && !m!.ctx.robo.escopoDoTurno; i++) await new Promise((r) => setTimeout(r, 20));
      for (const nome of FERRAMENTAS_DA_SALA) assert.equal((await chamarCru(cliente, nome, {})).isError, true, `${nome} no turno do atendente`);
      await esperarTurnos();
    } finally {
      await fechar();
    }
  });
});

describe("J11 (sala): criar e ampliar pedem o formulário; tirar e desfazer não", () => {
  const abrir = async (): Promise<{ c: Client; fechar: () => Promise<void> }> => {
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    return { c: cliente, fechar };
  };

  it("criar a sala: grupo escolhido e pelo menos um autorizado, formulário, e só vale com o sim", async () => {
    await cenario({ criarSala: false });
    const { c, fechar } = await abrir();
    try {
      // Recusas antes do cartão.
      for (const ruim of [{ grupo: GRUPO }, { grupo: GRUPO, autorizados: [] }, { grupo: OUTRO_GRUPO, autorizados: [ANA] }, { grupo: GRUPO, autorizados: [DONO] }, { grupo: GRUPO, autorizados: ["não existe esse nome"] }]) {
        const r = await chamarCru(c, "wa_sala", ruim);
        assert.equal(r.isError, true, JSON.stringify(ruim));
        assert.ok(!ehFormularioDoApp(r), "nada de formulário");
      }
      const previa = await chamarCru(c, "wa_sala", { grupo: GRUPO, autorizados: [ANA, BETO] });
      assert.ok(!previa.isError, JSON.stringify(previa));
      assert.ok(ehFormularioDoApp(previa), "tem formulário");
      assert.match(formularioDe(previa).message, /Claude,/);
      assert.deepEqual(await dadosDaSala(), [], "sem clique, sem sala");
      assert.ok(!(await clicar(c, previa)).isError);
      const [sala] = await dadosDaSala();
      assert.equal(sala!.grupo, GRUPO);
      assert.deepEqual([...sala!.autorizados].sort(), [ANA, BETO].sort());
      assert.equal(sala!.chamada, "Claude,");
      // A sala já atende.
      await chegar(pedido(BETO, "Claude, qual é o prazo?", "J1"));
      assert.equal(noGrupo().length, 1);
    } finally {
      await fechar();
    }
  });

  it("ampliar a lista e mudar a palavra de chamada pedem o formulário; sem sim nada muda", async () => {
    await cenario();
    const { c, fechar } = await abrir();
    try {
      const amplia = await chamarCru(c, "wa_sala", { grupo: GRUPO, autorizados: [BETO] });
      assert.ok(ehFormularioDoApp(amplia), "ampliar pede formulário");
      assert.deepEqual((await dadosDaSala())[0]!.autorizados, [ANA]);
      assert.ok(!(await clicar(c, amplia)).isError);
      assert.deepEqual([...(await dadosDaSala())[0]!.autorizados].sort(), [ANA, BETO].sort());
      const muda = await chamarCru(c, "wa_sala", { grupo: GRUPO, chamada: "Oi robô" });
      assert.ok(ehFormularioDoApp(muda), "mudar a chamada pede formulário");
      assert.equal((await dadosDaSala())[0]!.chamada, "Claude,");
      assert.ok(!(await clicar(c, muda)).isError);
      assert.equal((await dadosDaSala())[0]!.chamada, "Oi robô");
    } finally {
      await fechar();
    }
  });

  it("tirar uma pessoa e desfazer a sala agem na hora, sem formulário, e ficam no registro", async () => {
    await cenario({ autorizados: [ANA, BETO] });
    const { c, fechar } = await abrir();
    try {
      const tirou = await chamarCru(c, "wa_sala", { grupo: GRUPO, tirar: [BETO] });
      assert.ok(!tirou.isError, JSON.stringify(tirou));
      assert.ok(!ehFormularioDoApp(tirou), "sem formulário");
      assert.deepEqual((await dadosDaSala())[0]!.autorizados, [ANA]);
      await chegar(pedido(BETO, "Claude, qual é o prazo?", "K1"));
      assert.deepEqual(recusasDaSala(), ["nao_autorizado"], "quem foi tirado deixa de ser atendido na hora");
      const desfez = await chamarCru(c, "wa_sala", { grupo: GRUPO, desfazer: true });
      assert.ok(!desfez.isError, JSON.stringify(desfez));
      assert.ok(!ehFormularioDoApp(desfez), "sem formulário");
      assert.deepEqual(await dadosDaSala(), []);
      await chegar(pedido(ANA, "Claude, qual é o prazo?", "K2"));
      assert.equal(turnosVistos().length, 0);
      assert.ok(registro().some((l) => l.acao === "wa_sala" && l.desfez === true));
      assert.ok(registro().some((l) => l.acao === "wa_sala" && l.tirou === 1));
      assert.ok(!readFileSync(m!.caminhoRegistro, "utf8").includes(BETO), "o registro não leva o número");
    } finally {
      await fechar();
    }
  });

  it("sem argumentos lista as salas; tirar o grupo da leitura (wa_escolher_grupos) apaga a sala junto", async () => {
    await cenario();
    const { c, fechar } = await abrir();
    try {
      const lista = await chamar(c, "wa_sala", {});
      assert.equal((lista.salas as unknown[]).length, 1);
      assert.ok(!(await chamarCru(c, "wa_escolher_grupos", { remover: [GRUPO] })).isError);
      assert.deepEqual(await dadosDaSala(), []);
      assert.equal(((await chamar(c, "wa_sala", {})).salas as unknown[]).length, 0);
    } finally {
      await fechar();
    }
  });
});

describe("os freios de envio do atendente valem para a sala", () => {
  it("intervalo mínimo entre envios a terceiros, todas as conversas somadas (sala e atendente na mesma fila), com relógio falso", async () => {
    const esperas: number[] = [];
    await cenario({
      comAtendente: true,
      envioALeads: {
        intervaloMs: 8_000,
        esperar: async (ms) => {
          esperas.push(ms);
          relogio += ms;
        },
      },
    });
    await chegar(pedido(ANA, "Claude, primeiro", "I1"));
    await chegar(pedido(ANA, "Claude, segundo", "I2"));
    assert.equal(noGrupo().length, 2);
    assert.deepEqual(esperas, [8_000], "o segundo saiu logo depois do primeiro: esperou o intervalo");
    relogio += 20_000;
    await chegar(pedido(ANA, "Claude, terceiro", "I3"));
    assert.deepEqual(esperas, [8_000], "passado o intervalo, sem espera");
    // O "1" do atendente logo depois de um envio da sala também espera.
    await chegar(msg({ jid: pn(ANA), texto: "oi, quanto custa?", id: "I4", ts: agoraReal() }));
    await chegar(msg({ jid: pn(DONO), deMim: true, texto: "1", id: "I5", ts: agoraReal() }));
    assert.deepEqual(esperas, [8_000, 8_000]);
  });

  it("alerta de restrição: a sala não responde (nenhum turno), avisa o dono uma vez e o motivo vai ao registro", async () => {
    for (const travar of [true, false]) {
      rmSync(logFalso, { force: true });
      await cenario();
      (await m!.ctx.nucleo()).banco.registrarAlerta({ tipo: "restricao", em: relogio, codigo: 403 }, travar);
      await chegar(pedido(ANA, "Claude, qual é o prazo?", "A1"));
      await chegar(pedido(ANA, "Claude, e agora?", "A2"));
      assert.equal(turnosVistos().length, 0, `travar=${travar}: nenhum turno`);
      assert.equal(noGrupo().length, 0);
      assert.ok(recusasDaSala().includes("alerta_de_restricao"));
      assert.equal(aoDono().length, 1, "um aviso só");
      assert.match(aoDono()[0]!.texto!, /restrição/i);
      await m!.fechar();
      m = undefined;
    }
  });

  it("envio desligado (wa_envio): nenhum turno gasto, aviso ao dono; envio ligado de novo, volta a atender", async () => {
    await cenario({ envio: false });
    await chegar(pedido(ANA, "Claude, qual é o prazo?", "E1"));
    assert.equal(turnosVistos().length, 0);
    assert.ok(recusasDaSala().includes("envio_desligado"));
    assert.equal(aoDono().length, 1);
    (await m!.ctx.nucleo()).banco.definirEnvio(true);
    await chegar(pedido(ANA, "Claude, qual é o prazo?", "E2"));
    assert.equal(noGrupo().length, 1);
  });

  it("limite de respostas do dia: com 20% ou menos sobrando a sala nem gasta turno (revisão M1d); o dono recebe o motivo", async () => {
    await cenario({ limiteDiario: 1 });
    await chegar(pedido(ANA, "Claude, primeiro", "L1"));
    await chegar(pedido(ANA, "Claude, segundo", "L2"));
    assert.equal(noGrupo().length, 1, "só a primeira saiu");
    assert.equal(turnosVistos().length, 1, "o segundo pedido não gastou turno");
    assert.equal(aoDono().length, 1);
    assert.match(aoDono()[0]!.texto!, /Restam poucas respostas/);
    assert.match(aoDono()[0]!.texto!, /Time/);
    assert.ok(registro().some((l) => l.evento === "sala_recusa" && l.motivo === "poucas_respostas"));
  });
});
