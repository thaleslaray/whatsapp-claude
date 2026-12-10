// 0.23.0, ticket 02: automático e passagem ao dono. J3 (conversa em automático: certeza na régua responde direto, abaixo vira
// rascunho), J4 (lead qualificado: frase de passagem, conversa pausada, resumo ao dono; o dono escreve na conversa: atendente quieto
// 24 h) e o ajuste da aprovação (texto livre sem citação). O Claude Code é SIMULADO e o socket é o falso: nada toca a rede.
// Seams: o socket falso (entra `messages.upsert`, sai `sendMessage`), o executável falso do Claude Code (lê `MODO:` da entrada e
// devolve a saída no formato estruturado), as ferramentas MCP (wa_atender, wa_estado) e o registro de ações.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { lerSaidaDoAtendente, juntarFicha } from "../src/atendente.ts";
import { lerReguaDeCerteza } from "../src/config.ts";
import { ANA, assentar, BETO, chamar, chamarCru, clicar, conectar, conectarCliente, DONO, ehFormularioDoApp, montar, pn, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

// O Claude Code falso devolve o formato estruturado (tags) conforme o `MODO:` que está na mensagem do lead.
const FALSO = `#!/usr/bin/env node
const fs = require("fs");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const modos = [...entrada.matchAll(/MODO:(\\w+)/g)];
  const modo = modos.length ? modos[modos.length - 1][1] : "auto90";
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada }) + "\\n");
  const fim = (texto) => { process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: texto })); process.exit(0); };
  const R = (rotulo) => "Sou o assistente virtual do Dono Teste. Resposta " + rotulo + ".";
  const tags = (resposta, certeza, extra = "") => "<resposta>" + resposta + "</resposta>\\n<certeza>" + certeza + "</certeza>" + extra;
  const mudou = entrada.includes("Pedido de mudança do dono");
  let saida;
  if (mudou) saida = tags("Sou o assistente virtual do Dono Teste. Versão nova com mudança.", 99);
  else if (modo === "auto90") saida = tags(R("auto90"), 90);
  else if (modo === "auto85") saida = tags(R("auto85"), 85);
  else if (modo === "auto84") saida = tags(R("auto84"), 84);
  else if (modo === "auto60") saida = tags(R("auto60"), 60);
  else if (modo === "auto99") saida = tags(R("auto99"), 99);
  else if (modo === "alta") saida = tags(R("alta"), "alta");
  else if (modo === "cento") saida = tags(R("cento"), 150);
  else if (modo === "lixo") saida = "Claro! O curso custa R$ 100, posso te ajudar.";
  else if (modo === "semresposta") saida = "<certeza>99</certeza>";
  else if (modo === "passar") saida = tags("Vou chamar o Dono Teste para falar com você. Ele responde aqui em breve.", 95, "\\n<passar>sim</passar>\\n<resumo>Maria quer o curso de inglês e pediu para falar com uma pessoa.</resumo>");
  else if (modo === "passarsemfrase") saida = "<certeza>95</certeza>\\n<passar>sim</passar>\\n<resumo>Maria está qualificada.</resumo>";
  else if (modo === "lento90") return setTimeout(() => fim(tags(R("lento90"), 90)), 600);
  else if (modo === "lentorascunho") return setTimeout(() => fim(tags(R("lentorascunho"), 60)), 600);
  else saida = tags(R(modo), 90);
  return fim(saida);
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
  pasta = mkdtempSync(join(tmpdir(), "wa-automatico-"));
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

const FICHA = { dono: "Dono Teste, escola de inglês", vende: "Curso de inglês online", perguntas: "Qual é o seu objetivo?", passar_ao_dono: "Quando o lead disser o objetivo e o prazo", nunca_dizer: "Nunca fale de desconto" };
const HORA = 3_600_000;

/** Dono conectado, robô e envio ligados, ficha criada e a conversa com a Ana marcada (por padrão, em automático). */
async function cenario(o: { modo?: "rascunho" | "automatico"; envio?: boolean; regua?: number } = {}): Promise<void> {
  m = await montar({ caminhoDoClaude: falso, agora: () => relogio, ...(o.regua !== undefined ? { reguaDeCerteza: o.regua } : {}), robo: { prazoMs: 5_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, conversa: { janelaMs: 0 } } });
  s = await conectar(m);
  const { banco } = await m.ctx.nucleo();
  banco.definirRobo(true, Date.now() - 60_000);
  if (o.envio ?? true) banco.definirEnvio(true);
  banco.mudarAtendenteDoRobo((d) => {
    d.ficha = juntarFicha(undefined, FICHA, Date.now());
    d.conversas.push({ chave: pn(ANA), desde: relogio, modo: o.modo ?? "automatico" });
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
const lead = (texto: string, id: string, jid = pn(ANA)) => msg({ jid, texto, id, ts: Math.min(relogio, Date.now()) });
const dono = (texto: string, id: string) => msg({ jid: pn(DONO), deMim: true, texto, id });
const donoNaConversaDaAna = (texto: string, id: string, ts = relogio) => msg({ jid: pn(ANA), deMim: true, texto, id, ts });
const donoCitando = (texto: string, id: string, citado: string) => msg({ jid: pn(DONO), deMim: true, id, message: { extendedTextMessage: { text: texto, contextInfo: { stanzaId: citado } } } });
const propostaDe = (rascunho: string): string => /Proposta:\n([\s\S]*)\n\n1 envia, 2 descarta, ou me diga o que mudar$/.exec(rascunho)![1]!;
const dadosDoAtendente = async () => (await m!.ctx.nucleo()).banco.atendenteDoRobo();
const abertos = async () => (await dadosDoAtendente()).rascunhos;
const resposta = (rotulo: string) => `Sou o assistente virtual do Dono Teste. Resposta ${rotulo}.`;
const conversaDaAna = async () => (await dadosDoAtendente()).conversas.find((c) => c.chave === pn(ANA))!;

describe("o formato estruturado do turno do atendente", () => {
  it("lê resposta, certeza, passagem e resumo; saída fora do formato vale certeza 0", () => {
    const ok = lerSaidaDoAtendente("<resposta>Olá, tudo bem?\nSegue o preço.</resposta>\n<certeza>92</certeza>");
    assert.deepEqual(ok, { formatoOk: true, resposta: "Olá, tudo bem?\nSegue o preço.", certeza: 92, passar: false, resumo: "" });
    const passando = lerSaidaDoAtendente("<resposta>Vou chamar o dono.</resposta><certeza>80</certeza><passar>sim</passar><resumo>Quer o curso.</resumo>");
    assert.equal(passando.passar, true);
    assert.equal(passando.resumo, "Quer o curso.");
    // Tolerante: maiúsculas, espaços, texto em volta, "SIM"/"sim." e certeza com "%".
    const frouxo = lerSaidaDoAtendente("Aqui vai:\n<RESPOSTA> oi </RESPOSTA>\n<Certeza> 88% </Certeza>\n<passar> SIM. </passar>");
    assert.equal(frouxo.resposta, "oi");
    assert.equal(frouxo.certeza, 88);
    assert.equal(frouxo.passar, true);
    // Fora do formato: certeza 0 e o texto bruto como resposta (o dono vê como rascunho).
    const lixo = lerSaidaDoAtendente("Claro! O curso custa R$ 100.");
    assert.deepEqual(lixo, { formatoOk: false, resposta: "Claro! O curso custa R$ 100.", certeza: 0, passar: false, resumo: "" });
    // Certeza que não é número de 0 a 100 vale 0; sem a tag, 0; resposta vazia não é formato.
    for (const ruim of ["alta", "150", "-5", "", "8,5", "90 e pouco"]) {
      const r = lerSaidaDoAtendente(`<resposta>oi</resposta><certeza>${ruim}</certeza>`);
      assert.equal(r.certeza, 0, `certeza "${ruim}"`);
    }
    assert.equal(lerSaidaDoAtendente("<resposta>oi</resposta>").certeza, 0);
    assert.equal(lerSaidaDoAtendente("<certeza>99</certeza>").formatoOk, false);
    assert.equal(lerSaidaDoAtendente("<certeza>99</certeza>").certeza, 0);
    // Passagem só vale com "sim" explícito.
    assert.equal(lerSaidaDoAtendente("<resposta>oi</resposta><certeza>90</certeza><passar>talvez</passar>").passar, false);
  });

  it("o campo da régua de certeza: de 1 a 100, padrão 85, inválido vale o padrão com aviso", () => {
    const avisos: string[] = [];
    assert.equal(lerReguaDeCerteza("", avisos), 85);
    assert.equal(lerReguaDeCerteza("90", avisos), 90);
    assert.equal(lerReguaDeCerteza("90.0", avisos), 90);
    assert.equal(avisos.length, 0);
    assert.equal(lerReguaDeCerteza("0", avisos), 85);
    assert.equal(lerReguaDeCerteza("abc", avisos), 85);
    assert.equal(lerReguaDeCerteza("101", avisos), 100);
    assert.equal(avisos.length, 3);
    const manifesto = JSON.parse(readFileSync(new URL("../mcpb/manifest.json", import.meta.url), "utf8"));
    const campo = manifesto.user_config.WA_REGUA_DE_CERTEZA;
    assert.ok(campo);
    assert.equal(campo.type, "number");
    assert.equal(campo.default, 85);
    assert.equal(campo.min, 1);
    assert.equal(campo.max, 100);
    assert.equal(campo.required, false);
    assert.notEqual(campo.sensitive, true);
    assert.match(campo.title, /^[\x20-\x7e]+$/);
    assert.equal(manifesto.server.mcp_config.env.WA_REGUA_DE_CERTEZA, "${user_config.WA_REGUA_DE_CERTEZA}");
  });
});

describe("J3: conversa em automático", () => {
  it("certeza 90 (na régua de 85) responde direto ao lead, com digitando; nenhum rascunho ao dono; o eco não dispara nada", async () => {
    await cenario();
    await chegar(lead("MODO:auto90 quanto custa o curso?", "A1"));
    assert.equal(turnosVistos().length, 1);
    assert.deepEqual(aoLead().map((e) => e.texto), [resposta("auto90")]);
    assert.deepEqual(presencas(), ["composing:" + pn(ANA), "paused:" + pn(ANA)]);
    assert.equal(aoDono().length, 0, "nada de rascunho: foi direto");
    assert.equal((await abertos()).length, 0);
    assert.equal((await conversaDaAna()).apresentada, true);
    assert.ok(registro().some((l) => l.evento === "atendente_envio" && l.resultado === "enviado" && l.modo === "automatico"));
    // O eco da resposta nossa não vira mensagem recebida nem silencia o atendente (não é o dono escrevendo).
    const idEnviado = aoLead()[0]!.id!;
    await chegar(msg({ jid: pn(ANA), deMim: true, texto: resposta("auto90"), id: idEnviado, ts: relogio }));
    assert.equal(turnosVistos().length, 1);
    assert.equal((await conversaDaAna()).quieta_ate, undefined, "o eco não deixa o atendente quieto");
    await chegar(lead("MODO:auto90 e o prazo?", "A2"));
    assert.equal(aoLead().length, 2, "continua atendendo");
    // Nada de conteúdo no registro.
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    assert.ok(!bruto.includes("quanto custa") && !bruto.includes("Resposta auto90"), "conteúdo no registro");
  });

  it("certeza 60 (abaixo da régua) vira rascunho ao dono, com a nota; nada vai ao lead; o '1' envia o rascunho", async () => {
    await cenario();
    await chegar(lead("MODO:auto60 quanto custa?", "B1"));
    assert.equal(aoLead().length, 0);
    assert.equal(aoDono().length, 1);
    const rascunho = aoDono()[0]!.texto!;
    assert.equal(propostaDe(rascunho), resposta("auto60"));
    assert.match(rascunho, /certeza 60/);
    assert.match(rascunho, /85/);
    assert.equal((await abertos()).length, 1);
    await chegar(dono("1", "B2"));
    assert.deepEqual(aoLead().map((e) => e.texto), [resposta("auto60")]);
  });

  it("a régua é inclusiva e vem do campo: 85 envia, 84 vira rascunho; com régua 95 a certeza 90 vira rascunho", async () => {
    await cenario();
    await chegar(lead("MODO:auto85 a", "C1"));
    assert.equal(aoLead().length, 1, "85 está na régua");
    await chegar(lead("MODO:auto84 b", "C2"));
    assert.equal(aoLead().length, 1, "84 está abaixo");
    assert.equal(aoDono().length, 1);
    await m!.fechar();
    m = undefined;
    await cenario({ regua: 95 });
    await chegar(lead("MODO:auto90 c", "C3"));
    assert.equal(aoLead().length, 0, "90 não alcança 95");
    assert.equal(aoDono().length, 1);
  });

  it("saída fora do formato vale certeza 0: vira rascunho com o texto bruto, mesmo em automático; certeza inválida também", async () => {
    await cenario();
    await chegar(lead("MODO:lixo oi", "D1"));
    assert.equal(aoLead().length, 0);
    assert.equal(aoDono().length, 1);
    assert.match(propostaDe(aoDono()[0]!.texto!), /Claro! O curso custa R\$ 100/);
    await chegar(lead("MODO:alta oi", "D2"));
    await chegar(lead("MODO:cento oi", "D3"));
    await chegar(lead("MODO:semresposta oi", "D4"));
    assert.equal(aoLead().length, 0, "nenhuma saída ruim chega ao lead");
    assert.ok(aoDono().length >= 4);
  });

  it("no modo rascunho a certeza não importa: certeza 99 continua sendo rascunho", async () => {
    await cenario({ modo: "rascunho" });
    await chegar(lead("MODO:auto99 oi", "E1"));
    assert.equal(aoLead().length, 0);
    assert.equal(aoDono().length, 1);
    assert.equal((await abertos()).length, 1);
  });

  it("pedido de mudança do dono nunca envia direto, mesmo em automático e com certeza alta", async () => {
    await cenario();
    await chegar(lead("MODO:auto60 oi", "F1"));
    await chegar(dono("muda para um tom mais curto", "F2"));
    assert.equal(aoLead().length, 0);
    assert.equal(aoDono().length, 2);
    assert.match(propostaDe(aoDono()[1]!.texto!), /Versão nova com mudança/);
    assert.equal((await abertos()).length, 1);
  });

  it("travas do envio (envio desligado): o que seria direto vira rascunho, com o motivo, e o '1' envia depois", async () => {
    await cenario({ envio: false });
    await chegar(lead("MODO:auto90 oi", "G1"));
    assert.equal(aoLead().length, 0);
    assert.equal(aoDono().length, 1);
    assert.match(aoDono()[0]!.texto!, /envio de respostas está desligado/);
    assert.equal(propostaDe(aoDono()[0]!.texto!), resposta("auto90"));
    assert.equal((await abertos()).length, 1);
    (await m!.ctx.nucleo()).banco.definirEnvio(true);
    await chegar(dono("1", "G2"));
    assert.equal(aoLead().length, 1);
  });

  it("mensagem nova do lead durante o turno: a resposta velha não sai direto (o turno novo responde)", async () => {
    await cenario();
    s.mensagens([lead("MODO:lento90 primeira", "H1")]);
    await assentar(m!);
    for (let i = 0; i < 100 && !m!.ctx.robo.escopoDoTurno; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(m!.ctx.robo.escopoDoTurno, "o primeiro turno está rodando");
    s.mensagens([lead("MODO:auto90 segunda", "H2")]);
    await assentar(m!);
    await esperarTurnos();
    assert.deepEqual(aoLead().map((e) => e.texto), [resposta("auto90")], "só a resposta à mensagem mais nova");
  });

  it("o dono muda o modo pela ferramenta de marcar, sem formulário; o estado mostra o modo", async () => {
    await cenario({ modo: "rascunho" });
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      // Revisão P4: LIGAR o automático mostra um cartão e só vale com o clique; nada muda antes dele.
      const previa = await chamarCru(cliente, "wa_atender", { conversa: ANA, modo: "automatico" });
      assert.ok(!previa.isError, JSON.stringify(previa));
      assert.ok(ehFormularioDoApp(previa), "com formulário");
      assert.equal((await conversaDaAna()).modo, "rascunho", "nada mudou antes do clique");
      const r = await clicar(cliente, previa);
      assert.ok(!r.isError, JSON.stringify(r));
      assert.equal((await conversaDaAna()).modo, "automatico");
      const estado = (await chamar(cliente, "wa_estado")).robo as { atendente: { conversas_atendidas: Array<{ modo: string; pausada: boolean }>; regua_de_certeza: number } };
      assert.deepEqual(estado.atendente.conversas_atendidas.map((x) => [x.modo, x.pausada]), [["automatico", false]]);
      assert.equal(estado.atendente.regua_de_certeza, 85);
      // Volta para rascunho do mesmo jeito; marcar sem modo numa conversa já marcada não muda o modo.
      assert.ok(!(await chamarCru(cliente, "wa_atender", { conversa: ANA, modo: "rascunho" })).isError);
      assert.equal((await conversaDaAna()).modo, "rascunho");
      await chamar(cliente, "wa_atender", { conversa: ANA });
      assert.equal((await conversaDaAna()).modo, "rascunho");
      // Marcar uma conversa nova já em automático.
      const nova = await clicar(cliente, await chamarCru(cliente, "wa_atender", { conversa: BETO, modo: "automatico" }));
      assert.ok(!nova.isError);
      const beto = (await dadosDoAtendente()).conversas.find((c) => c.chave === pn(BETO))!;
      assert.equal(beto.modo, "automatico");
      // Modo inválido é recusado pelo schema.
      assert.equal((await chamarCru(cliente, "wa_atender", { conversa: ANA, modo: "solto" })).isError, true);
    } finally {
      await fechar();
    }
  });
});

describe("J4: passagem ao dono", () => {
  it("automático: envia a frase de passagem, pausa a conversa (continua marcada) e manda o resumo ao dono; mensagem nova não dispara", async () => {
    await cenario();
    await chegar(lead("MODO:passar quero falar com uma pessoa", "P1"));
    assert.equal(aoLead().length, 1);
    assert.match(aoLead()[0]!.texto!, /Vou chamar o Dono Teste/);
    assert.deepEqual(presencas(), ["composing:" + pn(ANA), "paused:" + pn(ANA)]);
    // O dono recebe o resumo (um só aviso, sem rascunho), com o nome do lead.
    assert.equal(aoDono().length, 1);
    assert.match(aoDono()[0]!.texto!, /\+55 11 91234-5678/);
    assert.match(aoDono()[0]!.texto!, /Maria quer o curso de inglês/);
    assert.match(aoDono()[0]!.texto!, /pausada/i);
    assert.equal((await abertos()).length, 0);
    // Continua marcada, mas pausada.
    const c = await conversaDaAna();
    assert.equal(c.pausada, true);
    assert.equal(c.apresentada, true);
    await chegar(lead("MODO:auto90 alguém aí?", "P2"));
    assert.equal(turnosVistos().length, 1, "pausada: nenhum turno novo");
    assert.equal(aoLead().length, 1);
    assert.ok(recusasDoAtendente().includes("pausada"));
    assert.ok(registro().some((l) => l.evento === "atendente_passagem"));
    // Sem conteúdo no registro.
    assert.ok(!readFileSync(m!.caminhoRegistro, "utf8").includes("Maria quer"));
  });

  it("rascunho: propõe a frase como rascunho, pausa a conversa e manda o resumo ao dono; o '1' envia a frase e a conversa segue pausada", async () => {
    await cenario({ modo: "rascunho" });
    await chegar(lead("MODO:passar quero falar com uma pessoa", "Q1"));
    assert.equal(aoLead().length, 0, "nada vai ao lead antes do 1");
    assert.equal(aoDono().length, 2);
    assert.match(propostaDe(aoDono()[0]!.texto!), /Vou chamar o Dono Teste/);
    assert.match(aoDono()[1]!.texto!, /Maria quer o curso de inglês/);
    assert.equal((await conversaDaAna()).pausada, true);
    assert.equal((await abertos()).length, 1, "o rascunho com a frase está aberto");
    // Citar o resumo vale como citar o rascunho.
    await chegar(donoCitando("1", "Q2", aoDono()[1]!.id!));
    assert.equal(aoLead().length, 1);
    assert.match(aoLead()[0]!.texto!, /Vou chamar o Dono Teste/);
    assert.equal((await conversaDaAna()).pausada, true);
    await chegar(lead("MODO:auto90 oi?", "Q3"));
    assert.equal(turnosVistos().length, 1);
  });

  it("a passagem sem frase usa uma frase padrão e a certeza não impede a passagem", async () => {
    await cenario();
    await chegar(lead("MODO:passarsemfrase oi", "R1"));
    assert.equal(aoLead().length, 1);
    assert.match(aoLead()[0]!.texto!, /assistente virtual/);
    assert.match(aoDono()[0]!.texto!, /Maria está qualificada/);
    assert.equal((await conversaDaAna()).pausada, true);
  });

  it("o estado mostra a conversa pausada; o dono reativa pela ferramenta de marcar e o atendente volta", async () => {
    await cenario();
    await chegar(lead("MODO:passar quero uma pessoa", "S1"));
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const estado = (await chamar(cliente, "wa_estado")).robo as { atendente: { conversas_atendidas: Array<{ modo: string; pausada: boolean }> } };
      assert.deepEqual(estado.atendente.conversas_atendidas.map((x) => [x.modo, x.pausada]), [["automatico", true]]);
      // Marcar de novo NÃO reativa (só o pedido de reativar).
      await chamar(cliente, "wa_atender", { conversa: ANA });
      assert.equal((await conversaDaAna()).pausada, true);
      const r = await chamarCru(cliente, "wa_atender", { conversa: ANA, reativar: true });
      assert.ok(!r.isError, JSON.stringify(r));
      assert.ok(!ehFormularioDoApp(r), "sem formulário");
      assert.equal((await conversaDaAna()).pausada, undefined);
      const depois = (await chamar(cliente, "wa_estado")).robo as { atendente: { conversas_atendidas: Array<{ pausada: boolean }> } };
      assert.equal(depois.atendente.conversas_atendidas[0]!.pausada, false);
      // Reativar numa conversa que não está marcada é recusado.
      assert.equal((await chamarCru(cliente, "wa_atender", { conversa: BETO, reativar: true })).isError, true);
    } finally {
      await fechar();
    }
    await chegar(lead("MODO:auto90 voltei", "S2"));
    assert.equal(aoLead().length, 2, "reativada, atende de novo");
  });

  it("passagem com o envio desligado: a frase vira rascunho com o motivo, a conversa pausa e o resumo vai ao dono", async () => {
    await cenario({ envio: false });
    await chegar(lead("MODO:passar quero uma pessoa", "T1"));
    assert.equal(aoLead().length, 0);
    assert.match(aoDono()[0]!.texto!, /envio de respostas está desligado/);
    assert.equal((await conversaDaAna()).pausada, true);
    assert.ok(aoDono().some((e) => /Maria quer o curso de inglês/.test(e.texto!)));
  });
});

describe("J4: o dono escreveu na conversa atendida", () => {
  it("o atendente fica quieto 24 h, descarta o rascunho aberto e volta depois das 24 h", async () => {
    await cenario({ modo: "rascunho" });
    await chegar(lead("MODO:auto60 oi", "U1"));
    const idDoRascunho = aoDono()[0]!.id!;
    assert.equal((await abertos()).length, 1);
    // O dono escreve ali (do celular ou do computador: não é eco do robô).
    await chegar(donoNaConversaDaAna("oi Ana, é o dono, deixa comigo", "U2"));
    assert.equal((await abertos()).length, 0, "o rascunho aberto foi descartado");
    const c = await conversaDaAna();
    assert.ok(c.quieta_ate !== undefined && c.quieta_ate > relogio + 23 * HORA && c.quieta_ate <= relogio + 24 * HORA + 5_000, String(c.quieta_ate));
    assert.equal(c.pausada, undefined, "quieta não é a pausa da passagem");
    // Citar o rascunho velho: nada é enviado e o dono sabe por quê.
    await chegar(donoCitando("1", "U3", idDoRascunho));
    assert.equal(aoLead().length, 0);
    assert.match(aoDono().at(-1)!.texto!, /escreveu na conversa/);
    // O lead responde dentro das 24 h: nenhum turno.
    relogio += 23 * HORA;
    await chegar(lead("MODO:auto90 obrigado", "U4"));
    assert.equal(turnosVistos().length, 1);
    assert.ok(recusasDoAtendente().includes("quieta"), JSON.stringify(recusasDoAtendente()));
    // Passadas as 24 h (a quietude vence no relógio do atendente), atende de novo.
    (await m!.ctx.nucleo()).banco.mudarAtendenteDoRobo((d) => void (d.conversas[0]!.quieta_ate = relogio - 1_000));
    await chegar(lead("MODO:auto60 e agora?", "U5"));
    assert.equal(turnosVistos().length, 2);
    assert.equal((await abertos()).length, 1);
  });

  it("o estado mostra até quando a conversa fica quieta", async () => {
    await cenario();
    await chegar(donoNaConversaDaAna("deixa comigo", "V1"));
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const estado = (await chamar(cliente, "wa_estado")).robo as { atendente: { conversas_atendidas: Array<{ quieta_ate?: string }> } };
      assert.ok(estado.atendente.conversas_atendidas[0]!.quieta_ate, JSON.stringify(estado.atendente.conversas_atendidas));
      // Reativar também tira a quietude.
      assert.ok(!(await chamarCru(cliente, "wa_atender", { conversa: ANA, reativar: true })).isError);
      assert.equal((await conversaDaAna()).quieta_ate, undefined);
    } finally {
      await fechar();
    }
    await chegar(lead("MODO:auto90 oi", "V2"));
    assert.equal(aoLead().length, 1);
  });

  it("mensagem do dono em outra conversa, antes de marcar, no grupo ou na conversa comigo mesmo não deixa ninguém quieto", async () => {
    await cenario();
    await chegar(
      msg({ jid: pn(BETO), deMim: true, texto: "oi Beto", id: "W1", ts: relogio }),
      donoNaConversaDaAna("de antes da marcação", "W2", relogio - 10 * 60_000),
    );
    assert.equal((await conversaDaAna()).quieta_ate, undefined);
    await chegar(lead("MODO:auto90 oi", "W3"));
    assert.equal(aoLead().length, 1, "continua atendendo");
  });

  it("o dono escreve enquanto o turno roda: o resultado é descartado (nenhum rascunho, nada ao lead)", async () => {
    await cenario({ modo: "rascunho" });
    s.mensagens([lead("MODO:lentorascunho oi", "X1")]);
    await assentar(m!);
    for (let i = 0; i < 100 && !m!.ctx.robo.escopoDoTurno; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(m!.ctx.robo.escopoDoTurno);
    s.mensagens([donoNaConversaDaAna("deixa que eu respondo", "X2")]);
    await assentar(m!);
    await esperarTurnos();
    assert.equal(aoDono().length, 0, "sem rascunho");
    assert.equal(aoLead().length, 0);
    assert.equal((await abertos()).length, 0);
  });

  it("o dono escreve enquanto o turno automático roda: a resposta direta não sai", async () => {
    await cenario();
    s.mensagens([lead("MODO:lento90 oi", "Y1")]);
    await assentar(m!);
    for (let i = 0; i < 100 && !m!.ctx.robo.escopoDoTurno; i++) await new Promise((r) => setTimeout(r, 20));
    s.mensagens([donoNaConversaDaAna("deixa que eu respondo", "Y2")]);
    await assentar(m!);
    await esperarTurnos();
    assert.equal(aoLead().length, 0);
  });
});

describe("ajuste da aprovação: texto livre sem citação", () => {
  it("até 10 min depois do rascunho e sem nada mais enviado na conversa comigo mesmo, vira pedido de mudança", async () => {
    await cenario({ modo: "rascunho" });
    await chegar(lead("MODO:auto60 oi", "Z1"));
    relogio += 9 * 60_000;
    await chegar(dono("baixa o preço para 90", "Z2"));
    assert.equal(turnosVistos().length, 2);
    assert.match(turnosVistos()[1]!.entrada, /Pedido de mudança do dono/);
    assert.match(propostaDe(aoDono()[1]!.texto!), /Versão nova com mudança/);
    assert.equal((await abertos()).length, 1);
  });

  it("mais de 10 min depois, o texto livre vai ao robô como conversa normal e o rascunho continua aberto", async () => {
    await cenario({ modo: "rascunho" });
    await chegar(lead("MODO:auto60 oi", "Z3"));
    relogio += 11 * 60_000;
    await chegar(dono("quantas conversas eu atendi hoje?", "Z4"));
    assert.equal(turnosVistos().length, 2);
    assert.ok(!turnosVistos()[1]!.entrada.includes("Pedido de mudança do dono"), "não é pedido de mudança");
    assert.match(turnosVistos()[1]!.entrada, /quantas conversas eu atendi hoje/);
    assert.equal((await abertos()).length, 1, "o rascunho continua aberto (vale 12 h)");
    assert.ok(!aoDono().some((e) => /Versão nova/.test(e.texto!)));
  });

  it("se algo mais foi enviado na conversa comigo mesmo no meio-tempo, o texto livre é conversa normal", async () => {
    await cenario({ modo: "rascunho" });
    await chegar(lead("MODO:auto60 oi", "Z5"));
    // O dono conversa com o robô (cita outra coisa: não é do rascunho) e o robô responde: algo foi enviado depois do rascunho.
    await chegar(donoCitando("que horas são?", "Z6", "OUTRA-COISA"));
    assert.equal(turnosVistos().length, 2);
    await chegar(dono("agora sim, deixa mais curto", "Z7"));
    assert.equal(turnosVistos().length, 3);
    assert.ok(!turnosVistos()[2]!.entrada.includes("Pedido de mudança do dono"), "foi ao robô como conversa");
    assert.equal((await abertos()).length, 1);
  });

  it("'1' e '2' sem citação valem para o último rascunho aberto, mesmo depois dos 10 min e de outras mensagens do dono (0.24.0: desde que o robô não tenha falado depois do rascunho)", async () => {
    await cenario({ modo: "rascunho" });
    await chegar(lead("MODO:auto60 oi", "Z8"));
    // O dono manda uma foto (não é texto: o robô não responde nada): o rascunho segue sendo a última fala do robô.
    s.mensagens([msg({ jid: pn(DONO), deMim: true, id: "Z9", message: { imageMessage: { mimetype: "image/jpeg", caption: "foto" } } })]);
    await assentar(m!);
    relogio += 3 * HORA;
    await chegar(dono("1", "Z10"));
    assert.equal(aoLead().length, 1, "o 1 enviou o último aberto");
    await chegar(lead("MODO:auto60 mais uma", "Z11"));
    relogio += 2 * HORA;
    await chegar(dono("2", "Z12"));
    assert.equal(aoLead().length, 1);
    assert.equal((await abertos()).length, 0);
  });

  it("citando o rascunho, o texto livre é pedido de mudança a qualquer hora (dentro das 12 h)", async () => {
    await cenario({ modo: "rascunho" });
    await chegar(lead("MODO:auto60 oi", "Z13"));
    const id = aoDono()[0]!.id!;
    relogio += 3 * HORA;
    await chegar(donoCitando("deixa mais informal", "Z14", id));
    assert.match(turnosVistos().at(-1)!.entrada, /Pedido de mudança do dono/);
    assert.equal((await abertos()).length, 1);
  });
});
