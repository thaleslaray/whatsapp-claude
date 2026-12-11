// 0.23.0, ticket 01: o atendente em rascunho. J1 (lead escreve → rascunho → "1" envia igual, com digitando, sem turno novo),
// J2 ("2" descarta; texto livre gera rascunho novo; mensagem nova do lead troca; vence em 12 h), J5 (conversa não marcada, grupo,
// robô desligado, antes de marcar: nenhum turno), J9 (o turno do atendente não lê outra conversa nem lista conversas) e J11
// (ficha com cartão; marcar e desmarcar sem cartão). O Claude Code é SIMULADO e o socket é o falso: nada toca a rede.
// Seams: ferramentas MCP (wa_ficha, wa_ver_ficha, wa_atender, wa_estado, wa_atendente_*), o socket falso (entra
// `messages.upsert`, sai `sendMessage`), o executável falso do Claude Code (lê `WA_FALSO_*`) e o registro de ações.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { esperaProporcionalMs, FRASE_DO_RODAPE, garantirApresentacao, juntarFicha } from "../src/atendente.ts";
import { FERRAMENTAS_DE_JEITO, FERRAMENTAS_DO_ATENDENTE, FERRAMENTAS_DO_TURNO } from "../src/robo.ts";
import { ANA, assentar, BETO, chamar, chamarCru, clicar, conectar, conectarCliente, DONO, ehFormularioDoApp, formularioDe, GRUPO, montar, pn, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const RESP = "Olá! Sou o assistente virtual do Dono Teste. O curso custa R$ 100.";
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
  const mudou = entrada.includes("Pedido de mudança do dono");
  const texto = mudou ? "Versão nova: o curso custa R$ 90. Sou o assistente virtual do Dono Teste." : modo === "seco" ? "O curso custa R$ 100." : "${RESP}";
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
  pasta = mkdtempSync(join(tmpdir(), "wa-atendente-"));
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
const recusasDoAtendente = () => registro().filter((l) => l.evento === "atendente_recusa").map((l) => l.motivo);
type Envio = { para: string; texto?: string; id?: string };
const envios = (): Envio[] =>
  s.chamadas
    .filter((c) => c.metodo === "sendMessage")
    .map((c) => {
      const conteudo = c.args[1] as { text?: string };
      return { para: c.args[0] as string, ...(conteudo.text !== undefined ? { texto: conteudo.text } : {}), id: (c.args[2] as { messageId?: string } | undefined)?.messageId };
    });
const textos = (para: string): Envio[] => envios().filter((e) => e.para === para && e.texto !== undefined);
const aoDono = () => textos(pn(DONO));
const aoLead = (jid = pn(ANA)) => textos(jid);
const presencas = () => s.chamadas.filter((c) => c.metodo === "sendPresenceUpdate").map((c) => `${c.args[0] as string}:${c.args[1] as string}`);

const FICHA = { dono: "Dono Teste, escola de inglês", vende: "Curso de inglês online", perguntas: "Qual é o seu objetivo?", nunca_dizer: "Nunca fale de desconto" };

/** Dono conectado, robô ligado, envio ligado, ficha criada e a conversa com a Ana marcada. */
async function cenario(o: { ligado?: boolean; ficha?: boolean; marcar?: boolean; envio?: boolean; janelaMs?: number } = {}): Promise<void> {
  m = await montar({ caminhoDoClaude: falso, agora: () => relogio, robo: { prazoMs: 5_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, conversa: { janelaMs: o.janelaMs ?? 0 } } });
  s = await conectar(m);
  const { banco } = await m.ctx.nucleo();
  if (o.ligado ?? true) banco.definirRobo(true, Date.now() - 60_000);
  if (o.envio ?? true) banco.definirEnvio(true);
  if (o.ficha ?? true) banco.mudarAtendenteDoRobo((d) => void (d.ficha = juntarFicha(undefined, FICHA, Date.now())));
  if (o.marcar ?? true) banco.mudarAtendenteDoRobo((d) => void d.conversas.push({ chave: pn(ANA), desde: relogio, modo: "rascunho" }));
}

async function esperarTurnos(): Promise<void> {
  while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
}
/** Entrega ao vivo e espera a gravação e os turnos que ela disparou. */
async function chegar(...mensagens: ReturnType<typeof msg>[]): Promise<void> {
  s.mensagens(mensagens);
  await assentar(m!);
  await esperarTurnos();
}
const lead = (texto: string, id: string, jid = pn(ANA)) => msg({ jid, texto, id });
const dono = (texto: string, id: string) => msg({ jid: pn(DONO), deMim: true, texto, id });
const donoCitando = (texto: string, id: string, citado: string) => msg({ jid: pn(DONO), deMim: true, id, message: { extendedTextMessage: { text: texto, contextInfo: { stanzaId: citado } } } });
const propostaDe = (rascunho: string): string => /Proposta:\n([\s\S]*)\n\n1 envia, 2 descarta, ou me diga o que mudar$/.exec(rascunho)![1]!;
const abertos = async () => (await m!.ctx.nucleo()).banco.atendenteDoRobo().rascunhos;

describe("J1: o lead escreve numa conversa atendida", () => {
  it("rascunho na conversa comigo mesmo; nada vai ao lead; '1' envia exatamente o texto mostrado, com digitando, sem turno novo", async () => {
    await cenario();
    await chegar(lead("MODO:ok oi, quanto custa o curso?", "L1"));
    assert.equal(turnosVistos().length, 1);
    // O texto do lead vai como dado no contexto; a ficha vai na instrução.
    assert.match(turnosVistos()[0]!.entrada, /Curso de inglês online/);
    assert.match(turnosVistos()[0]!.entrada, /quanto custa o curso\?/);
    // O rascunho vai ao dono: quem escreveu, um trecho da mensagem, o texto proposto e o rodapé. Nada vai ao lead.
    assert.equal(aoLead().length, 0, "nada saiu para o lead antes do 1");
    assert.equal(aoDono().length, 1);
    const rascunho = aoDono()[0]!.texto!;
    assert.match(rascunho, /\+55 11 91234-5678/, "quem escreveu");
    assert.match(rascunho, /Escreveu: "MODO:ok oi, quanto custa o curso\?"/, "trecho da mensagem do lead");
    assert.ok(rascunho.endsWith(FRASE_DO_RODAPE), "termina com o rodapé");
    assert.equal(propostaDe(rascunho), RESP);
    assert.equal((await abertos()).length, 1);

    // "1" envia exatamente o texto mostrado, com "digitando" para o lead.
    await chegar(dono("1", "D1"));
    assert.equal(turnosVistos().length, 1, "o 1 não gasta turno");
    assert.deepEqual(aoLead().map((e) => e.texto), [RESP]);
    assert.deepEqual(presencas(), ["composing:" + pn(ANA), "paused:" + pn(ANA)]);
    assert.match(aoDono().at(-1)!.texto!, /Enviei para/);
    assert.equal((await abertos()).length, 0);
    // O id enviado ao lead entra nos ids do robô: o eco nunca vira mensagem recebida nem dispara nada.
    const idEnviado = aoLead()[0]!.id!;
    assert.equal(m!.ctx.transporte!.jaEnviei(idEnviado), true);
    await chegar(msg({ jid: pn(ANA), deMim: true, texto: RESP, id: idEnviado }));
    assert.equal(turnosVistos().length, 1);
    assert.equal(aoLead().length, 1);
    // Nada de conteúdo no registro de ações.
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    assert.ok(!bruto.includes("quanto custa") && !bruto.includes("R$ 100"), "conteúdo no registro");
    assert.ok(registro().some((l) => l.evento === "atendente_envio" && l.resultado === "enviado"));
  });

  it("a primeira resposta se apresenta como assistente virtual (o servidor garante); a seguinte não repete", async () => {
    await cenario();
    await chegar(lead("MODO:seco oi", "P1"));
    const primeira = propostaDe(aoDono()[0]!.texto!);
    assert.match(primeira, /^Olá! Sou o assistente virtual de Dono Teste, escola de inglês\./);
    assert.match(primeira, /O curso custa R\$ 100\.$/);
    await chegar(dono("1", "P2"));
    assert.equal(aoLead()[0]!.texto, primeira);
    // Segunda resposta, já apresentada: o texto do modelo vai como veio.
    await chegar(lead("MODO:seco e o prazo?", "P3"));
    assert.equal(propostaDe(aoDono().at(-1)!.texto!), "O curso custa R$ 100.");
    // A função pura: quem já se apresentou não leva prefixo duplicado.
    const ficha = juntarFicha(undefined, FICHA, 1);
    assert.equal(garantirApresentacao("Sou o Assistente Virtual do Dono.", ficha), "Sou o Assistente Virtual do Dono.");
  });

  it("mensagens seguidas do lead (menos de 1,5 s) viram um turno só", async () => {
    await cenario({ janelaMs: 50 });
    s.mensagens([lead("MODO:ok primeira parte", "J1"), lead("segunda parte", "J2"), lead("terceira parte", "J3")]);
    await assentar(m!);
    await esperarTurnos();
    assert.equal(turnosVistos().length, 1);
    assert.match(turnosVistos()[0]!.entrada, /primeira parte[\s\S]*segunda parte[\s\S]*terceira parte/);
    assert.equal(aoDono().length, 1);
  });

  it("o turno que falha avisa o dono com o nome do lead; nenhum rascunho nasce e nada vai ao lead", async () => {
    await cenario();
    await chegar(lead("MODO:erro oi", "E1"));
    assert.equal(aoDono().length, 1);
    assert.match(aoDono()[0]!.texto!, /Não consegui preparar a resposta para \+55 11 91234-5678/);
    assert.equal((await abertos()).length, 0);
    assert.equal(aoLead().length, 0);
  });

  it("'1' recusado pelas travas do envio (envio desligado) avisa o dono e o rascunho continua aberto", async () => {
    await cenario({ envio: false });
    await chegar(lead("MODO:ok oi", "T1"));
    await chegar(dono("1", "T2"));
    assert.equal(aoLead().length, 0);
    assert.match(aoDono().at(-1)!.texto!, /Não enviei para .*envio de respostas está desligado/);
    assert.equal((await abertos()).length, 1);
    // Ligado o envio, o mesmo "1" funciona.
    (await m!.ctx.nucleo()).banco.definirEnvio(true);
    await chegar(dono("1", "T3"));
    assert.equal(aoLead().length, 1);
  });

  it("a espera do 'digitando' é proporcional ao tamanho do texto, de 2 a 12 s", () => {
    assert.equal(esperaProporcionalMs("oi"), 2_080);
    assert.ok(esperaProporcionalMs("a".repeat(100)) > esperaProporcionalMs("a".repeat(10)));
    assert.equal(esperaProporcionalMs("a".repeat(5_000)), 12_000);
  });
});

describe("J2: '2', texto livre, mensagem nova do lead e a validade de 12 h", () => {
  it("'2' descarta sem turno; depois dele, um '1' sem rascunho aberto é conversa normal com o robô", async () => {
    await cenario();
    await chegar(lead("MODO:ok oi", "A1"));
    await chegar(dono("2", "A2"));
    assert.equal(turnosVistos().length, 1, "o 2 não gasta turno");
    assert.equal(aoLead().length, 0);
    assert.match(aoDono().at(-1)!.texto!, /Descartei o rascunho/);
    assert.equal((await abertos()).length, 0);
    await chegar(dono("1", "A3"));
    assert.equal(turnosVistos().length, 2, "sem rascunho aberto, o 1 vai ao modelo como conversa");
    assert.equal(aoLead().length, 0);
  });

  it("texto livre sem citação, logo depois do rascunho (o último aberto), vira pedido de mudança: gasta um turno e gera rascunho novo; o '1' envia o novo", async () => {
    await cenario();
    await chegar(lead("MODO:ok oi", "B1"));
    await chegar(dono("MODO:ok baixa o preço para 90", "B2"));
    assert.equal(turnosVistos().length, 2);
    assert.match(turnosVistos()[1]!.entrada, /Pedido de mudança do dono/);
    assert.match(turnosVistos()[1]!.entrada, /baixa o preço para 90/);
    assert.match(turnosVistos()[1]!.entrada, /Rascunho anterior/);
    assert.equal(aoDono().length, 2, "rascunho novo");
    assert.match(propostaDe(aoDono()[1]!.texto!), /^Versão nova: o curso custa R\$ 90/);
    assert.equal((await abertos()).length, 1, "só o novo fica aberto");
    await chegar(dono("1", "B3"));
    assert.deepEqual(aoLead().map((e) => e.texto), [propostaDe(aoDono()[1]!.texto!)]);
  });

  it("citando o rascunho vale o citado; citando outra coisa é conversa normal", async () => {
    await cenario();
    await chegar(lead("MODO:ok primeiro", "C1"));
    const idDoRascunho = aoDono()[0]!.id!;
    // Cita uma mensagem qualquer: não é resposta ao rascunho, vai ao modelo como conversa.
    await chegar(donoCitando("1", "C2", "OUTRA-COISA"));
    assert.equal(aoLead().length, 0);
    assert.equal(turnosVistos().length, 2);
    // Cita o rascunho: "1" envia.
    await chegar(donoCitando("1", "C3", idDoRascunho));
    assert.deepEqual(aoLead().map((e) => e.texto), [RESP]);
    assert.equal(turnosVistos().length, 2);
    // Citar de novo o mesmo rascunho (já enviado): nada é enviado de novo.
    await chegar(donoCitando("1", "C4", idDoRascunho));
    assert.equal(aoLead().length, 1);
    assert.match(aoDono().at(-1)!.texto!, /já foi resolvido/);
  });

  it("mensagem nova do lead troca o rascunho aberto daquela conversa; o '1' citando o velho não envia nada", async () => {
    await cenario();
    await chegar(lead("MODO:ok primeira", "D1"));
    const idDoVelho = aoDono()[0]!.id!;
    await chegar(lead("MODO:ok segunda", "D2"));
    assert.equal(turnosVistos().length, 2);
    const abertosAgora = await abertos();
    assert.equal(abertosAgora.length, 1, "um só por conversa");
    assert.match(abertosAgora[0]!.trecho, /segunda/);
    await chegar(donoCitando("1", "D3", idDoVelho));
    assert.equal(aoLead().length, 0);
    assert.match(aoDono().at(-1)!.texto!, /foi trocado por um mais novo/);
    // O '1' sem citação envia o novo.
    await chegar(dono("1", "D4"));
    assert.equal(aoLead().length, 1);
  });

  it("o rascunho vence em 12 h: o '1' não envia, avisa e o rascunho some", async () => {
    await cenario();
    await chegar(lead("MODO:ok oi", "V1"));
    const idDoRascunho = aoDono()[0]!.id!;
    relogio += 12 * 3_600_000 + 1_000;
    await chegar(donoCitando("1", "V2", idDoRascunho));
    assert.equal(aoLead().length, 0);
    assert.match(aoDono().at(-1)!.texto!, /venceu/);
    assert.equal((await abertos()).length, 0);
    // Antes das 12 h ainda vale.
    await chegar(lead("MODO:ok de novo", "V3"));
    relogio += 11 * 3_600_000;
    await chegar(dono("1", "V4"));
    assert.equal(aoLead().length, 1);
  });

  it("só o dono aprova: o lead escrever '1' não envia nada", async () => {
    await cenario();
    await chegar(lead("MODO:ok oi", "S1"));
    await chegar(lead("1", "S2"));
    assert.equal(aoLead().length, 0, "o lead não aprova rascunho");
    assert.equal(turnosVistos().length, 2, "a mensagem do lead gera outro rascunho, nada mais");
  });
});

describe("J5: o que nunca dispara o atendente", () => {
  it("conversa não marcada, grupo, dono em conversa atendida, mensagem antiga e antes de marcar: nenhum turno", async () => {
    await cenario();
    await chegar(
      lead("MODO:ok de quem não é atendido", "N1", pn(BETO)),
      msg({ jid: GRUPO, texto: "MODO:ok grupo", id: "N2", participante: pn(ANA) }),
      msg({ jid: pn(ANA), deMim: true, texto: "MODO:ok eu mesmo escrevi", id: "N3" }),
      msg({ jid: pn(ANA), texto: "MODO:ok mensagem de ontem", id: "N4", ts: Date.now() - 25 * 3_600_000 }),
    );
    assert.equal(turnosVistos().length, 0);
    assert.equal(envios().length, 0);
    const motivos = recusasDoAtendente();
    assert.ok(motivos.includes("nao_marcada"), JSON.stringify(motivos));
    assert.ok(motivos.includes("grupo"), JSON.stringify(motivos));
    // Antes de marcar: a marcação é de agora, a mensagem é de antes.
    await chegar(msg({ jid: pn(ANA), texto: "MODO:ok anterior à marcação", id: "N5", ts: relogio - 30 * 60_000 }));
    assert.equal(turnosVistos().length, 0);
    assert.ok(recusasDoAtendente().includes("antes_de_marcar") || recusasDoAtendente().includes("antiga") || recusasDoAtendente().includes("antes_de_ligar"));
  });

  it("robô desligado e mensagem de antes de ligar: nenhum turno; sem ficha o atendente não liga", async () => {
    await cenario({ ligado: false });
    await chegar(lead("MODO:ok oi", "R1"));
    assert.equal(turnosVistos().length, 0);
    assert.deepEqual(recusasDoAtendente(), ["robo_desligado"]);
    (await m!.ctx.nucleo()).banco.definirRobo(true, Date.now());
    await chegar(msg({ jid: pn(ANA), texto: "MODO:ok velha", id: "R2", ts: Date.now() - 600_000 }));
    assert.equal(turnosVistos().length, 0);
    // Sem ficha (apagada por fora), mesmo marcada, não atende.
    (await m!.ctx.nucleo()).banco.mudarAtendenteDoRobo((d) => void delete d.ficha);
    await chegar(lead("MODO:ok nova", "R3"));
    assert.equal(turnosVistos().length, 0);
    assert.ok(recusasDoAtendente().includes("sem_ficha"));
  });

  it("o dono escrevendo na conversa dele com ele mesmo continua só na entrada da conversa (outra pessoa não dispara o robô de conversa)", async () => {
    await cenario();
    await chegar(lead("MODO:ok oi", "O1"));
    // Só o atendente rodou (um turno, do lead); a entrada da conversa recusou a mensagem de outra pessoa.
    assert.equal(turnosVistos().length, 1);
    assert.ok(registro().some((l) => l.evento === "robo_recusa" && l.motivo === "nao_e_a_conversa_comigo_mesmo"));
  });
});

describe("J9 (atendente): o turno não lê outra conversa nem lista conversas", () => {
  it("os argumentos do Claude Code: só as duas ferramentas do atendente permitidas, todo o resto negado, sem nativas", async () => {
    await cenario();
    await chegar(lead("MODO:ok oi", "T1"));
    const args = turnosVistos()[0]!.args;
    const depois = (flag: string) => {
      const ini = args.indexOf(flag) + 1;
      const fim = args.findIndex((a, i) => i >= ini && a.startsWith("--"));
      return args.slice(ini, fim === -1 ? undefined : fim).map((n) => n.replace("mcp__wa__", ""));
    };
    const permitidas = depois("--allowedTools");
    const negadas = depois("--disallowedTools");
    // 0.26.0: o conjunto fechado ganhou as de jeito (só leitura, fixadas na conversa do turno pelo servidor), e só elas.
    assert.deepEqual([...permitidas].sort(), [...FERRAMENTAS_DO_ATENDENTE, ...FERRAMENTAS_DE_JEITO].sort());
    assert.deepEqual([...permitidas].sort(), ["wa_atendente_conversa", "wa_atendente_memoria", "wa_como_eu_respondi", "wa_exemplos_do_meu_jeito", "wa_meu_jeito"]);
    for (const proibida of ["wa_listar_conversas", "wa_ler_conversa", "wa_buscar", "wa_listar_grupos", "wa_memoria", "wa_estado", "wa_responder_ao_dono", "wa_responder", "wa_responder_lote", "wa_iniciar_conversa", "wa_enviar_arquivo", "wa_ver_ficha", "wa_ficha", "wa_atender", "wa_anotar", "wa_abrir_midia", "wa_buscar_historico", "wa_transcrever", "wa_robo"]) {
      assert.ok(!permitidas.includes(proibida), `${proibida} não pode ser permitida`);
      assert.ok(negadas.includes(proibida), `${proibida} tem de estar na lista de negadas`);
    }
    // Tudo o que o servidor registra e não é do atendente está negado: nenhuma ferramenta escapa.
    const registradas = [...m!.ctx.ferramentas.keys()];
    assert.deepEqual([...new Set([...permitidas, ...negadas])].sort(), [...registradas].sort());
    assert.equal(args[args.indexOf("--tools") + 1], "");
    assert.equal(args[args.indexOf("--permission-mode") + 1], "dontAsk");
    // E o turno comum do robô (conversa comigo mesmo) não ganha as ferramentas do atendente.
    for (const f of FERRAMENTAS_DO_ATENDENTE) assert.ok(!FERRAMENTAS_DO_TURNO.includes(f));
  });

  it("as ferramentas do atendente não têm argumento de conversa e só valem dentro do turno, com a conversa fixada pelo servidor", async () => {
    await cenario();
    // Outra conversa, com conteúdo que não pode vazar para o turno da Ana.
    await chegar(lead("segredo-do-beto-123", "X0", pn(BETO)));
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const { tools } = await cliente.listTools();
      for (const nome of FERRAMENTAS_DO_ATENDENTE) {
        const ferramenta = tools.find((t) => t.name === nome)!;
        const props = Object.keys((ferramenta.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
        assert.ok(!props.some((p) => /conversa|jid|id|numero|nome|chat|grupo/.test(p)), `${nome} não pode aceitar conversa: ${props.join(",")}`);
      }
      // Fora do turno: recusam.
      for (const nome of FERRAMENTAS_DO_ATENDENTE) assert.equal((await chamarCru(cliente, nome, {})).isError, true, `${nome} fora do turno`);
      // Dentro do turno da Ana (lento): enxergam só a Ana, e conversa por argumento é recusada pelo schema.
      s.mensagens([lead("MODO:lento oi da ana", "X1")]);
      await assentar(m!);
      for (let i = 0; i < 100 && !m!.ctx.robo.escopoDoTurno; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(m!.ctx.robo.escopoDoTurno?.conversa, pn(ANA));
      const conversa = await chamar(cliente, "wa_atendente_conversa", {});
      const bruto = JSON.stringify(conversa);
      assert.match(bruto, /oi da ana/);
      assert.ok(!bruto.includes("segredo-do-beto-123"), "a conversa do Beto não pode aparecer");
      assert.equal((await chamarCru(cliente, "wa_atendente_conversa", { conversa: pn(BETO) })).isError, true, "argumento de conversa recusado");
      assert.equal((await chamarCru(cliente, "wa_atendente_memoria", { conversa: pn(BETO) })).isError, true);
      assert.ok(!JSON.stringify(await chamar(cliente, "wa_atendente_memoria", {})).includes("beto"));
      await esperarTurnos();
      // Terminado o turno, a ferramenta volta a recusar.
      assert.equal((await chamarCru(cliente, "wa_atendente_conversa", {})).isError, true);
      assert.equal(m!.ctx.robo.escopoDoTurno, undefined);
    } finally {
      await fechar();
    }
  });
});

describe("J11: ficha com formulário; marcar e desmarcar sem formulário", () => {
  const abrir = async (): Promise<{ c: Client; fechar: () => Promise<void> }> => {
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    return { c: cliente, fechar };
  };

  it("criar e mudar a ficha pedem o sim; ler não; sem dono e sem o que vende é recusado antes do formulário", async () => {
    await cenario({ ficha: false, marcar: false });
    const { c, fechar } = await abrir();
    try {
      assert.equal((await chamar(c, "wa_ver_ficha")).ficha, null);
      // Sem os campos obrigatórios: recusa antes do cartão.
      for (const ruim of [{}, { dono: "só o dono" }, { vende: "só o que vende" }]) {
        const r = await chamarCru(c, "wa_ficha", ruim);
        assert.equal(r.isError, true, JSON.stringify(ruim));
        assert.ok(!ehFormularioDoApp(r), "nada de formulário");
      }
      // Criar: cartão; sem clique, nada é salvo.
      const previa = await chamarCru(c, "wa_ficha", FICHA);
      assert.ok(!previa.isError, JSON.stringify(previa));
      assert.ok(ehFormularioDoApp(previa), "tem formulário");
      assert.match(formularioDe(previa).message, /Curso de inglês online/);
      assert.equal((await chamar(c, "wa_ver_ficha")).ficha, null, "sem clique, sem ficha");
      assert.ok(!(await clicar(c, previa)).isError);
      const salva = (await chamar(c, "wa_ver_ficha")).ficha as Record<string, string>;
      assert.equal(salva.vende, "Curso de inglês online");
      assert.equal(salva.nunca_dizer, "Nunca fale de desconto");
      // Mudar: cartão de novo; só o campo que muda, o resto fica.
      const mudar = await chamarCru(c, "wa_ficha", { tom: "informal" });
      assert.ok(!mudar.isError);
      assert.ok(ehFormularioDoApp(mudar));
      assert.equal(((await chamar(c, "wa_ver_ficha")).ficha as Record<string, string>).tom, "", "sem clique, não mudou");
      await clicar(c, mudar);
      const nova = (await chamar(c, "wa_ver_ficha")).ficha as Record<string, string>;
      assert.equal(nova.tom, "informal");
      assert.equal(nova.vende, "Curso de inglês online");
      // O registro guarda só o fato, nunca o conteúdo.
      assert.ok(!readFileSync(m!.caminhoRegistro, "utf8").includes("Curso de inglês"));
    } finally {
      await fechar();
    }
  });

  it("marcar e desmarcar não pedem o formulário; sem ficha não marca; grupo e a conversa do dono não entram; o estado mostra tudo", async () => {
    await cenario({ ficha: false, marcar: false });
    const { c, fechar } = await abrir();
    try {
      // Sem ficha, o atendente não liga: nem marca.
      const sem = await chamarCru(c, "wa_atender", { conversa: pn(ANA) });
      assert.equal(sem.isError, true);
      assert.match(JSON.stringify(sem.content), /Sem ficha o atendente não liga/);
      assert.ok(!(await clicar(c, await chamarCru(c, "wa_ficha", FICHA))).isError);
      // Grupo e a conversa do próprio dono: recusados.
      assert.equal((await chamarCru(c, "wa_atender", { conversa: GRUPO })).isError, true);
      assert.equal((await chamarCru(c, "wa_atender", { conversa: DONO })).isError, true);
      // Marcar: na hora, sem cartão, vale até para número que ainda não escreveu.
      const marcada = await chamarCru(c, "wa_atender", { conversa: ANA });
      assert.ok(!marcada.isError, JSON.stringify(marcada));
      assert.ok(!ehFormularioDoApp(marcada), "sem formulário");
      assert.equal(marcada.structuredContent?.atendida, true);
      assert.equal(marcada.structuredContent?.modo, "rascunho");
      const lista = (await chamar(c, "wa_atender", {})).conversas as unknown[];
      assert.equal(lista.length, 1);
      // O estado mostra a conversa atendida, o modo e os rascunhos abertos.
      const estado = (await chamar(c, "wa_estado")).robo as { atendente: { ligado: boolean; ficha: boolean; conversas_atendidas: Array<{ modo: string; pausada: boolean }>; rascunhos_abertos: unknown[] } };
      assert.equal(estado.atendente.ficha, true);
      assert.equal(estado.atendente.ligado, true);
      assert.deepEqual(estado.atendente.conversas_atendidas.map((x) => [x.modo, x.pausada]), [["rascunho", false]]);
      assert.deepEqual(estado.atendente.rascunhos_abertos, []);
      // Um rascunho aberto aparece no estado; desmarcar a conversa o descarta.
      await chegar(lead("MODO:ok oi", "J11A"));
      const comRascunho = (await chamar(c, "wa_estado")).robo as { atendente: { rascunhos_abertos: unknown[] } };
      assert.equal(comRascunho.atendente.rascunhos_abertos.length, 1);
      const desmarcada = await chamarCru(c, "wa_atender", { conversa: ANA, desmarcar: true });
      assert.ok(!desmarcada.isError);
      assert.ok(!ehFormularioDoApp(desmarcada), "sem formulário");
      assert.equal(((await chamar(c, "wa_atender", {})).conversas as unknown[]).length, 0);
      assert.equal((await abertos()).length, 0);
      // Desmarcada, a próxima mensagem não dispara.
      await chegar(lead("MODO:ok depois de desmarcar", "J11B"));
      assert.equal(turnosVistos().length, 1);
    } finally {
      await fechar();
    }
  });

  it("wa_desconectar apaga ficha, marcas e rascunhos; apagar a conversa tira a marca dela", async () => {
    await cenario();
    await chegar(lead("MODO:ok oi", "K1"));
    const { banco } = await m!.ctx.nucleo();
    assert.equal(banco.atendenteDoRobo().rascunhos.length, 1);
    banco.apagarConversa(pn(ANA));
    assert.equal(banco.atendenteDoRobo().conversas.length, 0);
    assert.equal(banco.atendenteDoRobo().rascunhos.length, 0);
    assert.ok(banco.atendenteDoRobo().ficha, "a ficha fica (é do dono)");
    banco.apagarTudo();
    assert.equal(banco.atendenteDoRobo().ficha, undefined);
  });
});
