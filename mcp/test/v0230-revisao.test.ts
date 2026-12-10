// 0.23.0, ticket 06: os testes da revisão do código (.scratch/robo-0.23/revisao-06.md). Um bloco por achado (M1 a M7, P1 a P5), mais a
// "falta de teste" (a sala com a mensagem do autorizado chegando antes do evento `add`).
// O Claude Code é SIMULADO por um executável falso (ou, onde o teste precisa controlar o fim do turno, por um `rodar` falso no motor),
// o socket é o falso, o motor de transcrição é falso e o tempo é um relógio falso: nada toca a rede e nada espera de verdade.
// Seams: o socket falso (entra `messages.upsert` e `group-participants.update`, sai `sendMessage`), o executável falso do Claude Code,
// o motor (`ctx.robo.rodar`), o vigia dos avisos (relógio falso), as ferramentas MCP (wa_atender), o registro de ações e o banco.
// Só usam o que já existia antes das correções (nomes de opções e de eventos que o código novo passou a ter entram como valores),
// para que, no código antigo, cada teste falhe pelo comportamento.

import assert from "node:assert/strict";
import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { getMediaKeys, type WAMessage } from "@whiskeysockets/baileys";
import { juntarFicha } from "../src/atendente.ts";
import type { ModeloEsperado } from "../src/modelo.ts";
import type { PedidoDeTurno, ResultadoDoTurno } from "../src/robo.ts";
import type { DecodificarAudio, MotorDeTranscricao, OpcoesDaTranscricao } from "../src/transcricao.ts";
import { ANA, assentar, BETO, chamar, chamarCru, clicar, conectar, conectarCliente, DONO, ehFormularioDoApp, GRUPO, montar, OUTRO_GRUPO, pn, RelogioFalso, type Montagem, type OpcoesMontagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const CAIO = "5531977776666";
const MIN = 60_000;
const HORA = 60 * MIN;
const RESP_DA_SALA = "O prazo é sexta-feira.";

// O Claude Code falso. O que ele faz depende do que a entrada traz:
//  - "MODO:espera" (em qualquer turno): fica parado até o arquivo de liberação existir, depois devolve "ok";
//  - turno do atendente ("FICHA DO ATENDENTE"): tags de resposta e certeza; `MODO:autoNN` dá a certeza NN e o rótulo autoNN;
//    `MODO:passarbaixa` pede a passagem com certeza 60 e `MODO:passaralta` com certeza 95;
//  - turno do leitor: devolve o conteúdo do arquivo de saída; qualquer outro (sala): o texto fixo.
const FALSO = `#!/usr/bin/env node
const fs = require("fs");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const modos = [...entrada.matchAll(/MODO:(\\w+)/g)];
  const modo = modos.length ? modos[modos.length - 1][1] : "auto90";
  const i = args.indexOf("--mcp-config");
  let config = null;
  try { config = fs.readFileSync(args[i + 1], "utf8"); } catch {}
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada, config }) + "\\n");
  const fim = (texto) => { process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: texto })); process.exit(0); };
  const tags = (resposta, certeza, extra = "") => "<resposta>" + resposta + "</resposta>\\n<certeza>" + certeza + "</certeza>" + extra;
  const R = (rotulo) => "Sou o assistente virtual do Dono Teste. Resposta " + rotulo + ".";
  if (modo === "espera") {
    const t = setInterval(() => { if (fs.existsSync(process.env.WA_FALSO_LIBERA)) { clearInterval(t); fim("ok"); } }, 20);
    return;
  }
  if (entrada.includes("FICHA DO ATENDENTE")) {
    const mudou = entrada.includes("Pedido de mudança do dono");
    if (mudou) return fim(tags("Sou o assistente virtual do Dono Teste. Versão nova com mudança.", 60));
    if (modo === "passarbaixa") return fim(tags("Texto livre do modelo que NAO pode ir ao lead.", 60, "<passar>sim</passar><resumo>Maria quer o curso.</resumo>"));
    if (modo === "passaralta") return fim(tags("Vou chamar o Dono Teste para falar com você.", 95, "<passar>sim</passar><resumo>Maria quer o curso.</resumo>"));
    const n = /^auto(\\d+)$/.exec(modo);
    return fim(tags(R(modo), n ? Number(n[1]) : 90));
  }
  if (entrada.includes("separe, entre as mensagens novas")) return fim(fs.existsSync(process.env.WA_FALSO_SAIDA) ? fs.readFileSync(process.env.WA_FALSO_SAIDA, "utf8") : "");
  return fim("${RESP_DA_SALA}");
});
`;

// ---- o motor de transcrição, o modelo e a CDN falsos (como em v0230-freios) ----
const CONTEUDO_DO_MODELO = Buffer.from("modelo-de-teste-".repeat(64));
const MODELO_DE_TESTE: ModeloEsperado = {
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/modelo-de-teste.bin",
  tamanho: CONTEUDO_DO_MODELO.length,
  sha256: createHash("sha256").update(CONTEUDO_DO_MODELO).digest("hex"),
  nome: "modelo-de-teste.bin",
};
const buscarModeloFalso = async (): Promise<Response> => new Response("nao", { status: 404 });
function oggFalso(segundos: number): Buffer {
  const b = Buffer.alloc(64);
  b.write("OggS", 0, "latin1");
  b.write("OpusHead", 28, "latin1");
  b.writeUInt32LE(segundos, 40);
  return b;
}
const decodificarFalso: DecodificarAudio = async (ogg) => new Int16Array(ogg.readUInt32LE(40) * 16_000);
class MotorFalso implements MotorDeTranscricao {
  chamadas: Array<{ amostras: number; opcoes: OpcoesDaTranscricao }> = [];
  async transcrever(pcm: Int16Array, opcoes: OpcoesDaTranscricao): Promise<string> {
    this.chamadas.push({ amostras: pcm.length, opcoes });
    return " MODO:auto60 oi, quanto custa o curso? ";
  }
  async liberar(): Promise<void> {}
}
async function cifrar(plano: Buffer) {
  const mediaKey = randomBytes(32);
  const k = await getMediaKeys(mediaKey, "audio");
  const c = createCipheriv("aes-256-cbc", k.cipherKey!, k.iv!);
  const enc = Buffer.concat([c.update(plano), c.final()]);
  const mac = createHmac("sha256", k.macKey!).update(k.iv!).update(enc).digest().subarray(0, 10);
  const arquivo = Buffer.concat([enc, mac]);
  return { mediaKey, arquivo, fileSha256: createHash("sha256").update(plano).digest(), fileEncSha256: createHash("sha256").update(arquivo).digest() };
}
const arquivosDaCdn = new Map<string, Buffer>();
const buscarMidiaFalsa = async (entrada: string | URL | Request): Promise<Response> => {
  const a = arquivosDaCdn.get(new URL(String(entrada)).pathname);
  return a ? new Response(new Uint8Array(a), { status: 200 }) : new Response("nao", { status: 404 });
};
async function audioDoLead(o: { id: string; jid: string; ts: number }): Promise<WAMessage> {
  const plano = oggFalso(12);
  const c = await cifrar(plano);
  const caminho = `/v/t62.7117-24/${o.id}.enc?ccb=11-4`;
  arquivosDaCdn.set(new URL(`https://mmg.whatsapp.net${caminho}`).pathname, c.arquivo);
  return msg({
    jid: o.jid,
    id: o.id,
    ts: o.ts,
    nome: "Ana",
    message: {
      audioMessage: { mimetype: "audio/ogg; codecs=opus", mediaKey: c.mediaKey, directPath: caminho, url: `https://mmg.whatsapp.net${caminho}&mms3=true`, fileSha256: c.fileSha256, fileEncSha256: c.fileEncSha256, fileLength: plano.length, seconds: 12, ptt: true },
    },
  });
}

let pasta: string;
let falso: string;
let logFalso: string;
let libera: string;
let arquivoDaSaida: string;
let m: Montagem | undefined;
let s: SocketFalso;
let rel: RelogioFalso;
let motor: MotorFalso;
const antes: Record<string, string | undefined> = {};

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-rev23-"));
  falso = join(pasta, "claude-falso");
  logFalso = join(pasta, "log.jsonl");
  libera = join(pasta, "libera");
  arquivoDaSaida = join(pasta, "saida.txt");
  writeFileSync(falso, FALSO);
  chmodSync(falso, 0o755);
  for (const k of ["WA_FALSO_LOG", "WA_FALSO_LIBERA", "WA_FALSO_SAIDA", "WA_SO_LEITOR"]) antes[k] = process.env[k];
  process.env.WA_FALSO_LOG = logFalso;
  process.env.WA_FALSO_LIBERA = libera;
  process.env.WA_FALSO_SAIDA = arquivoDaSaida;
  delete process.env.WA_SO_LEITOR;
  rel = new RelogioFalso();
  motor = new MotorFalso();
  arquivosDaCdn.clear();
});
afterEach(async () => {
  writeFileSync(libera, "x"); // nenhum turno falso fica preso depois do teste
  await m?.fechar();
  m = undefined;
  for (const [k, v] of Object.entries(antes)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(pasta, { recursive: true, force: true });
});

const turnosVistos = (): Array<{ args: string[]; entrada: string; config: string }> => (existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const registro = (): Array<Record<string, unknown>> =>
  existsSync(m!.caminhoRegistro) ? readFileSync(m!.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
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
const aoDono = () => textos(pn(DONO));
const aoLead = (jid = pn(ANA)) => textos(jid);
const noGrupo = (g = GRUPO) => textos(g);
const banco = async () => (await m!.ctx.nucleo()).banco;
const dadosDoAtendente = async () => (await banco()).atendenteDoRobo();
const abertos = async () => (await dadosDoAtendente()).rascunhos;
const esperar = async (cond: () => boolean, ms = 4_000): Promise<void> => {
  for (let i = 0; i < ms / 10 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
};
const pausa = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const R = (rotulo: string) => `Sou o assistente virtual do Dono Teste. Resposta ${rotulo}.`;
const tags = (resposta: string, certeza: number) => `<resposta>${resposta}</resposta><certeza>${certeza}</certeza>`;
const ok = (texto: string): ResultadoDoTurno => ({ ok: true, texto, duracao_ms: 1, respostas_ao_dono: 0, quieto: false });
const falha = (motivo: "falha" | "prazo", frase = "O turno falhou."): ResultadoDoTurno => ({ ok: false, motivo, frase, duracao_ms: 1, respostas_ao_dono: 0 });

/** Sobrescreve `ctx.robo.rodar` (o atendente, a sala, o leitor e o vigia chamam por ele). */
function trocarRodar(falsa: (pedido: PedidoDeTurno) => Promise<ResultadoDoTurno>): void {
  (m!.ctx.robo as unknown as { rodar: (p: PedidoDeTurno) => Promise<ResultadoDoTurno> }).rodar = falsa;
}
/** Um `rodar` falso que guarda cada pedido e só responde quando o teste manda (`soltar(n, resultado)`). */
function rodarControlado() {
  const pedidos: PedidoDeTurno[] = [];
  const fins: Array<(r: ResultadoDoTurno) => void> = [];
  trocarRodar((p) => {
    pedidos.push(p);
    return new Promise<ResultadoDoTurno>((resolver) => fins.push(resolver));
  });
  return { pedidos, soltar: (n: number, r: ResultadoDoTurno) => fins[n]!(r) };
}

const FICHA = { dono: "Dono Teste, escola de inglês", vende: "Curso de inglês online", perguntas: "Qual é o seu objetivo?", nunca_dizer: "Nunca fale de desconto" };

interface Cenario {
  modo?: "rascunho" | "automatico";
  marcadas?: string[];
  limiteDiario?: number;
  limiteNovasAtendidas?: number;
  maximoNaFila?: number;
  maximoDeTerceiros?: number;
  envioALeads?: OpcoesMontagem["envioALeads"];
  sala?: boolean;
  apresentada?: boolean;
  audio?: boolean;
  inicio?: number;
  grupos?: string[];
  avisosDoVigia?: boolean;
}

/** Dono conectado, robô e envio ligados, ficha criada, as conversas marcadas (por padrão a da Ana, em rascunho) e o relógio falso. */
async function cenario(o: Cenario = {}): Promise<void> {
  rel.agoraMs = o.inicio ?? Date.now();
  const ligadoEm = rel.agoraMs - 5 * HORA;
  m = await montar({
    caminhoDoClaude: falso,
    agora: () => rel.agora(),
    ...(o.limiteDiario !== undefined ? { limiteDiario: o.limiteDiario } : {}),
    ...(o.limiteNovasAtendidas !== undefined ? { limiteNovasAtendidas: o.limiteNovasAtendidas } : {}),
    ...(o.envioALeads ? { envioALeads: o.envioALeads } : {}),
    ...(o.audio ? { buscarMidia: buscarMidiaFalsa, buscarModelo: buscarModeloFalso, modeloEsperado: MODELO_DE_TESTE, decodificarAudio: decodificarFalso, carregarMotor: async () => motor, esperaDaTranscricaoMs: 2_000 } : {}),
    robo: {
      prazoMs: 5_000,
      servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] },
      conversa: { janelaMs: 0 },
      avisos: { temporizador: rel },
      ...(o.maximoNaFila !== undefined ? { maximoNaFila: o.maximoNaFila } : {}),
      ...(o.maximoDeTerceiros !== undefined ? { maximoDeTerceiros: o.maximoDeTerceiros } : {}),
    },
  });
  if (o.audio) {
    mkdirSync(join(m.config.dirDados, "modelos"), { recursive: true });
    writeFileSync(join(m.config.dirDados, "modelos", MODELO_DE_TESTE.nome), CONTEUDO_DO_MODELO);
  }
  s = await conectar(m, { grupos: { [GRUPO]: { id: GRUPO, subject: "Time", size: 3, participants: [] }, [OUTRO_GRUPO]: { id: OUTRO_GRUPO, subject: "Outro", size: 3, participants: [] } } });
  const b = await banco();
  b.definirRobo(true, ligadoEm);
  b.definirEnvio(true);
  b.mudarAtendenteDoRobo((d) => {
    d.ficha = juntarFicha(undefined, FICHA, ligadoEm);
    for (const numero of o.marcadas ?? [ANA]) d.conversas.push({ chave: pn(numero), desde: ligadoEm, modo: o.modo ?? "rascunho", ...(o.apresentada ? { apresentada: true } : {}) });
    if (o.sala) d.salas = [{ grupo: GRUPO, autorizados: [ANA], chamada: "Claude,", desde: ligadoEm }];
  });
  for (const g of o.grupos ?? []) b.permitirGrupo(g);
}

async function esperarTurnos(): Promise<void> {
  while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
}
async function chegar(...mensagens: WAMessage[]): Promise<void> {
  s.mensagens(mensagens);
  await assentar(m!);
  await esperarTurnos();
}
/** Entrega sem esperar o turno terminar (o turno pode estar parado de propósito). */
async function entregar(...mensagens: WAMessage[]): Promise<void> {
  s.mensagens(mensagens);
  await assentar(m!);
}
// O transporte recusa mensagem do futuro: o relógio do teste pode andar mais que o real, a mensagem não.
const agoraReal = () => Math.min(rel.agora(), Date.now());
const lead = (texto: string, id: string, jid = pn(ANA)) => msg({ jid, texto, id, ts: agoraReal(), nome: jid === pn(ANA) ? "Ana" : "Beto" });
const dono = (texto: string, id: string) => msg({ jid: pn(DONO), deMim: true, texto, id, ts: agoraReal() });
const donoCitando = (texto: string, id: string, citado: string) => msg({ jid: pn(DONO), deMim: true, id, ts: agoraReal(), message: { extendedTextMessage: { text: texto, contextInfo: { stanzaId: citado } } } });
const donoNaConversaDaAna = (texto: string, id: string) => msg({ jid: pn(ANA), deMim: true, texto, id, ts: agoraReal() });
const pedidoNaSala = (texto: string, id: string) => msg({ jid: GRUPO, participante: pn(ANA), nome: "Ana", texto, id, ts: agoraReal() });
async function entrouAlguem(): Promise<void> {
  s.emitir("group-participants.update", { id: GRUPO, author: pn(ANA), participants: [{ id: pn("5511900001111"), phoneNumber: pn("5511900001111") }], action: "add" });
  await assentar(m!);
  await esperarTurnos();
}
async function gastarRespostas(n: number, limite: number): Promise<void> {
  const b = await banco();
  for (let i = 0; i < n; i++) b.reservarEnvio(rel.agora(), limite);
}

/** `esperar` dos envios a terceiros que o teste controla: enquanto travado, cada espera fica pendente até `soltar()`. */
function esperaControlada() {
  let travado = true;
  const pendentes: Array<() => void> = [];
  return {
    esperar: (_ms: number) => (travado ? new Promise<void>((r) => pendentes.push(r)) : Promise.resolve()),
    get esperando() {
      return pendentes.length;
    },
    soltar() {
      travado = false;
      for (const p of pendentes.splice(0)) p();
    },
  };
}
const ESPERA = { intervaloMs: 8_000 };

// ---------- M1 ----------

describe("M1(a): atendente, sala e leitor juntos ocupam no máximo 30 das 50 vagas; o resto fica para o dono", () => {
  it("com o teto de terceiros cheio, um turno de terceiro é recusado (fila_cheia) e o do dono continua entrando", async () => {
    await cenario({ maximoNaFila: 50, maximoDeTerceiros: 2 });
    const robo = m!.ctx.robo;
    const situacao = (p: Promise<ResultadoDoTurno>) => Promise.race([p.then((r) => (r.ok ? "ok" : r.motivo)), pausa(250).then(() => "pendente")]);
    // O primeiro turno roda e fica parado; os outros esperam na fila.
    const rodando = robo.rodar({ tipo: "conversa", instrucao: "MODO:espera um" });
    await esperar(() => turnosVistos().length === 1);
    const a = robo.rodar({ tipo: "atendente", instrucao: "MODO:espera a", escopo: { conversa: pn(ANA) } });
    const b = robo.rodar({ tipo: "sala", instrucao: "MODO:espera b", escopo: { conversa: GRUPO } });
    assert.equal(await situacao(a), "pendente", "o primeiro de terceiro entra na fila");
    assert.equal(await situacao(b), "pendente", "o segundo também");
    // O terceiro de terceiros (atendente, sala ou leitor) não cabe: as outras vagas são do dono.
    assert.equal(await situacao(robo.rodar({ tipo: "atendente", instrucao: "MODO:espera c", escopo: { conversa: pn(BETO) } })), "fila_cheia");
    assert.equal(await situacao(robo.rodar({ tipo: "leitor", instrucao: "MODO:espera d", escopo: { conversa: GRUPO } })), "fila_cheia");
    // O dono segue entrando (a conversa dele e o pedido de mudança de rascunho dele).
    const donoNaFila = robo.rodar({ tipo: "conversa", instrucao: "MODO:espera dono" });
    const mudanca = robo.rodar({ tipo: "atendente", instrucao: "MODO:espera mudanca", escopo: { conversa: pn(ANA) }, doDono: true });
    assert.equal(await situacao(donoNaFila), "pendente");
    assert.equal(await situacao(mudanca), "pendente");
    writeFileSync(libera, "x");
    await Promise.all([rodando, a, b, donoNaFila, mudanca]);
  });
});

describe("M1(b): um turno pendente por conversa (as mensagens novas juntam no turno seguinte)", () => {
  it("três mensagens seguidas do lead com o primeiro turno ainda parado: um turno na fila, e um só depois com as duas novas", async () => {
    await cenario();
    const c = rodarControlado();
    await entregar(lead("um", "B1"));
    await esperar(() => c.pedidos.length === 1);
    await entregar(lead("dois", "B2"));
    await entregar(lead("tres", "B3"));
    await pausa(120);
    assert.equal(c.pedidos.length, 1, "o lead não enche a fila: ainda um turno só");
    c.soltar(0, ok(tags(R("primeiro"), 60)));
    await esperar(() => c.pedidos.length === 2);
    assert.equal(c.pedidos.length, 2);
    assert.match(c.pedidos[1]!.contexto ?? "", /dois/);
    assert.match(c.pedidos[1]!.contexto ?? "", /tres/);
    c.soltar(1, ok(tags(R("segundo"), 60)));
    await esperarTurnos();
    assert.equal(c.pedidos.length, 2, "nenhum terceiro turno");
  });
});

describe("M1(c): freio por conversa de 6 turnos em 10 min, com UM aviso ao dono", () => {
  it("o sétimo turno em 10 min não roda; o dono recebe um aviso só, e depois de 10 min a conversa volta", async () => {
    await cenario();
    let turnos = 0;
    trocarRodar(async () => ok(tags(R(`r${++turnos}`), 60)));
    for (let i = 1; i <= 6; i++) await chegar(lead(`oi ${i}`, `F${i}`));
    assert.equal(turnos, 6);
    await chegar(lead("oi 7", "F7"));
    await chegar(lead("oi 8", "F8"));
    assert.equal(turnos, 6, "do sétimo em diante a conversa fica para o dono");
    const avisos = aoDono().filter((e) => /muitas vezes|pouco tempo/.test(e.texto!));
    assert.equal(avisos.length, 1, "um aviso por conversa e janela");
    assert.ok(registro().some((l) => l.evento === "atendente_recusa" && l.motivo === "freio"));
    rel.avancar(11 * MIN);
    await chegar(lead("oi 9", "F9"));
    assert.equal(turnos, 7, "passada a janela, atende de novo");
  });
});

describe("M1(d): o envio automático para quando restam 20% ou menos do limite de respostas do dia; o '1' do dono continua", () => {
  it("atendente em automático: com 3 de 10 sobrando responde direto; com 2, vira rascunho com a nota; o '1' do dono envia até o fim do limite", async () => {
    await cenario({ modo: "automatico", limiteDiario: 10, apresentada: true });
    await gastarRespostas(7, 10);
    await chegar(lead("MODO:auto90 quanto custa?", "D1"));
    assert.deepEqual(aoLead().map((e) => e.texto), [R("auto90")], "restavam 3 (30%): responde direto");
    await chegar(lead("MODO:auto91 e o prazo?", "D2"));
    assert.equal(aoLead().length, 1, "restavam 2 (20%): nada sai sozinho");
    const rascunho = aoDono().find((e) => /Rascunho para/.test(e.texto!));
    assert.ok(rascunho, "virou rascunho");
    assert.match(rascunho!.texto!, /poucas respostas/);
    await chegar(dono("1", "D3"));
    assert.deepEqual(aoLead().map((e) => e.texto), [R("auto90"), R("auto91")], "o '1' do dono continua valendo");
    // E vale até o fim do limite (10): o próximo '1' ainda cabe, o seguinte não.
    await chegar(lead("MODO:auto92 mais uma", "D4"));
    await chegar(dono("1", "D5"));
    assert.equal(aoLead().length, 3);
    await chegar(lead("MODO:auto93 outra", "D6"));
    await chegar(dono("1", "D7"));
    assert.equal(aoLead().length, 3, "no limite, nem o 1 envia");
    assert.match(aoDono().at(-1)!.texto!, /limite de 10 respostas/);
  });

  it("sala: com 20% ou menos sobrando não gasta turno e o dono é avisado; antes disso responde", async () => {
    await cenario({ sala: true, limiteDiario: 10, grupos: [GRUPO] });
    await gastarRespostas(7, 10);
    await chegar(pedidoNaSala("Claude, primeiro", "S1"));
    assert.deepEqual(noGrupo().map((e) => e.texto), [RESP_DA_SALA]);
    await chegar(pedidoNaSala("Claude, segundo", "S2"));
    assert.equal(noGrupo().length, 1, "restavam 2 de 10: a sala não responde");
    assert.equal(turnosVistos().length, 1, "e nem gasta turno");
    assert.match(aoDono().at(-1)!.texto!, /Restam poucas respostas/);
  });
});

describe("M1(e): aviso de falha do turno no máximo um por conversa e motivo a cada 10 min", () => {
  it("três falhas seguidas da mesma conversa avisam uma vez; outro motivo avisa; passados 10 min avisa de novo", async () => {
    await cenario();
    let motivo: "falha" | "prazo" = "falha";
    trocarRodar(async () => falha(motivo));
    for (let i = 1; i <= 3; i++) await chegar(lead(`oi ${i}`, `E${i}`));
    assert.equal(aoDono().filter((e) => /Não consegui preparar/.test(e.texto!)).length, 1);
    motivo = "prazo";
    await chegar(lead("oi 4", "E4"));
    assert.equal(aoDono().filter((e) => /Não consegui preparar/.test(e.texto!)).length, 2, "motivo diferente avisa");
    motivo = "falha";
    rel.avancar(11 * MIN);
    await chegar(lead("oi 5", "E5"));
    assert.equal(aoDono().filter((e) => /Não consegui preparar/.test(e.texto!)).length, 3, "passada a janela, avisa de novo");
  });
});

describe("M1(f): mensagem de lead descartada por fila cheia gera aviso ao dono", () => {
  it("fila cheia: nenhum turno do lead, um aviso por conversa a cada 10 min", async () => {
    await cenario({ maximoNaFila: 2 });
    const robo = m!.ctx.robo;
    const rodando = robo.rodar({ tipo: "conversa", instrucao: "MODO:espera um" });
    await esperar(() => turnosVistos().length === 1);
    const na1 = robo.rodar({ tipo: "conversa", instrucao: "MODO:espera dois" });
    const na2 = robo.rodar({ tipo: "conversa", instrucao: "MODO:espera tres" });
    await chegar(lead("oi", "Q1"));
    await chegar(lead("oi de novo", "Q2"));
    assert.equal(turnosVistos().length, 1, "o lead não gastou turno");
    const avisos = aoDono().filter((e) => /fila/.test(e.texto!));
    assert.equal(avisos.length, 1, "um aviso por conversa e janela");
    assert.match(avisos[0]!.texto!, /Ana/);
    rel.avancar(11 * MIN);
    await chegar(lead("oi outra vez", "Q3"));
    assert.equal(aoDono().filter((e) => /fila/.test(e.texto!)).length, 2);
    writeFileSync(libera, "x");
    await Promise.all([rodando, na1, na2]);
  });

  it("sala: o pedido que ficou sem turno por fila cheia também avisa o dono, uma vez", async () => {
    await cenario({ maximoNaFila: 2, sala: true, grupos: [GRUPO] });
    const robo = m!.ctx.robo;
    const rodando = robo.rodar({ tipo: "conversa", instrucao: "MODO:espera um" });
    await esperar(() => turnosVistos().length === 1);
    const na1 = robo.rodar({ tipo: "conversa", instrucao: "MODO:espera dois" });
    const na2 = robo.rodar({ tipo: "conversa", instrucao: "MODO:espera tres" });
    await chegar(pedidoNaSala("Claude, primeiro", "SQ1"));
    await chegar(pedidoNaSala("Claude, segundo", "SQ2"));
    assert.equal(noGrupo().length, 0);
    assert.equal(aoDono().filter((e) => /fila/.test(e.texto!)).length, 1);
    writeFileSync(libera, "x");
    await Promise.all([rodando, na1, na2]);
  });
});

// ---------- M2 ----------

describe("M2: a resposta que já está na fila de envio confere de novo, depois da espera, 'pare', pausa, quietude e mensagem nova", () => {
  /** Responde a primeira mensagem (sai na hora) e deixa a segunda esperando na fila de envio (espera travada). */
  async function umaEsperando(modo: "automatico" = "automatico") {
    const espera = esperaControlada();
    await cenario({ modo, apresentada: true, envioALeads: { ...ESPERA, esperar: espera.esperar } });
    await chegar(lead("MODO:auto90 primeira", "W1"));
    assert.deepEqual(aoLead().map((e) => e.texto), [R("auto90")]);
    await entregar(lead("MODO:auto91 segunda", "W2"));
    await esperar(() => espera.esperando === 1);
    assert.equal(espera.esperando, 1, "a segunda está esperando na fila de envio");
    return espera;
  }

  it("o dono manda 'pare' enquanto a resposta espera: ela não sai", async () => {
    const espera = await umaEsperando();
    await entregar(dono("pare", "W3"));
    espera.soltar();
    await esperarTurnos();
    assert.deepEqual(aoLead().map((e) => e.texto), [R("auto90")]);
  });

  it("o lead escreve de novo enquanto a resposta espera: a velha não sai; sai a do turno da mensagem nova", async () => {
    const espera = await umaEsperando();
    await entregar(lead("MODO:auto92 terceira", "W3"));
    espera.soltar();
    await esperarTurnos();
    assert.deepEqual(aoLead().map((e) => e.texto), [R("auto90"), R("auto92")]);
  });

  it("o dono escreve na conversa enquanto a resposta espera: o atendente fica quieto e ela não sai", async () => {
    const espera = await umaEsperando();
    await entregar(donoNaConversaDaAna("deixa comigo", "W3"));
    await pausa(60);
    espera.soltar();
    await esperarTurnos();
    assert.deepEqual(aoLead().map((e) => e.texto), [R("auto90")]);
  });

  it("a conversa é pausada enquanto a resposta espera: ela não sai", async () => {
    const espera = await umaEsperando();
    (await banco()).mudarAtendenteDoRobo((d) => void (d.conversas[0]!.pausada = true));
    espera.soltar();
    await esperarTurnos();
    assert.deepEqual(aoLead().map((e) => e.texto), [R("auto90")]);
  });

  it("sala: tiram a autorização da pessoa enquanto a resposta espera: ela não sai", async () => {
    const espera = esperaControlada();
    await cenario({ sala: true, grupos: [GRUPO], envioALeads: { ...ESPERA, esperar: espera.esperar } });
    await chegar(pedidoNaSala("Claude, primeiro", "SA1"));
    assert.equal(noGrupo().length, 1);
    await entregar(pedidoNaSala("Claude, segundo", "SA2"));
    await esperar(() => espera.esperando === 1);
    (await banco()).mudarAtendenteDoRobo((d) => void (d.salas![0]!.autorizados = []));
    espera.soltar();
    await esperarTurnos();
    assert.equal(noGrupo().length, 1, "a pessoa deixou de ser autorizada: o segundo não saiu");
  });

  it("sala: 'pare' do dono enquanto a resposta espera na fila de envio: ela não sai", async () => {
    const espera = esperaControlada();
    await cenario({ sala: true, grupos: [GRUPO], envioALeads: { ...ESPERA, esperar: espera.esperar } });
    await chegar(pedidoNaSala("Claude, primeiro", "SB1"));
    await entregar(pedidoNaSala("Claude, segundo", "SB2"));
    await esperar(() => espera.esperando === 1);
    await entregar(dono("pare", "SB3"));
    espera.soltar();
    await esperarTurnos();
    assert.equal(noGrupo().length, 1);
  });

  it("sala: entrou alguém (a sala pausa) enquanto a resposta espera: ela não sai", async () => {
    const espera = esperaControlada();
    await cenario({ sala: true, grupos: [GRUPO], envioALeads: { ...ESPERA, esperar: espera.esperar } });
    await chegar(pedidoNaSala("Claude, primeiro", "SA1"));
    await entregar(pedidoNaSala("Claude, segundo", "SA2"));
    await esperar(() => espera.esperando === 1);
    // O "add" chega com o turno parado na fila de envio (não espera os turnos: o da sala está preso de propósito).
    s.emitir("group-participants.update", { id: GRUPO, author: pn(ANA), participants: [{ id: pn("5511900001111"), phoneNumber: pn("5511900001111") }], action: "add" });
    await assentar(m!);
    await esperar(() => aoDono().some((e) => /Entrou alguém novo/.test(e.texto!)));
    espera.soltar();
    await esperarTurnos();
    assert.equal(noGrupo().length, 1, "a sala pausou: o segundo não saiu");
  });

  it("'1' do leitor esperando na fila: 'pare' do dono impede o envio ao grupo", async () => {
    const espera = esperaControlada();
    await cenario({ grupos: [GRUPO], envioALeads: { ...ESPERA, esperar: espera.esperar } });
    const b = await banco();
    // Um envio qualquer antes, para o intervalo mínimo valer para o "1".
    await m!.ctx.enviarNoGrupo(GRUPO, "antes", { id: "X0", de_mim: false });
    b.mudarAtendenteDoRobo((d) => {
      d.rascunhos.push({ id: "r_leitor1", conversa: GRUPO, texto: "Texto do leitor", trecho: "Dono, e o contrato?", criado_em: rel.agora(), mostrado_ids: ["MOSTRADO1"], do_grupo: { citar_id: "Q1", quem: "Ana", participante: pn(ANA) } });
    });
    await entregar(donoCitando("1", "W5", "MOSTRADO1"));
    await esperar(() => espera.esperando === 1);
    await entregar(dono("pare", "W6"));
    espera.soltar();
    await esperarTurnos();
    assert.deepEqual(noGrupo().map((e) => e.texto), ["antes"], "o '1' esperando não saiu depois do 'pare'");
  });
});

// ---------- M3 ----------

describe("M3: '1' e '2' sem citação só valem com UM rascunho aberto (0.25.1: ou quando a última mensagem do robô é o rascunho)", () => {
  it("com os rascunhos da Ana e do Beto abertos e a última mensagem do robô que não é rascunho (a lista), '1' e '2' sem citação não enviam nem descartam e o robô pede para citar; citando vale; com um só, volta a valer", async () => {
    await cenario({ marcadas: [ANA, BETO] });
    await chegar(lead("MODO:auto60 oi da Ana", "M1"));
    await chegar(lead("MODO:auto60 oi do Beto", "M2", pn(BETO)));
    assert.equal((await abertos()).length, 2);
    const doAna = aoDono().find((e) => /Rascunho para Ana/.test(e.texto!))!;
    // 0.25.1: logo depois do rascunho do Beto, o "1" valeria para ele; a lista ("rascunhos") passa a ser a última mensagem do robô.
    await chegar(dono("rascunhos", "M2b"));
    assert.match(aoDono().at(-1)!.texto!, /2 rascunhos abertos/);
    await chegar(dono("1", "M3"));
    assert.equal(aoLead().length, 0, "nada enviado à Ana");
    assert.equal(aoLead(pn(BETO)).length, 0, "nada enviado ao Beto");
    assert.equal((await abertos()).length, 2);
    assert.match(aoDono().at(-1)!.texto!, /2 rascunhos abertos/);
    assert.match(aoDono().at(-1)!.texto!, /citando/);
    await chegar(dono("2", "M4"));
    assert.equal((await abertos()).length, 2, "o '2' sem citação também não descarta");
    // Citando, vale.
    await chegar(donoCitando("1", "M5", doAna.id!));
    assert.equal(aoLead().length, 1);
    assert.equal(aoLead(pn(BETO)).length, 0);
    // Com um só aberto, o "1" sem citação volta a valer.
    await chegar(dono("1", "M6"));
    assert.equal(aoLead(pn(BETO)).length, 1);
  });

  it("0.25.1: com os dois abertos, o '1' logo depois do rascunho do Beto (a última mensagem do robô) vale para ele; o da Ana segue aberto", async () => {
    await cenario({ marcadas: [ANA, BETO] });
    await chegar(lead("MODO:auto60 oi da Ana", "M1"));
    await chegar(lead("MODO:auto60 oi do Beto", "M2", pn(BETO)));
    await chegar(dono("1", "M3"));
    assert.equal(aoLead(pn(BETO)).length, 1, "foi ao Beto");
    assert.equal(aoLead().length, 0, "nada à Ana");
    assert.equal((await abertos()).length, 1);
  });
});

// ---------- M4 ----------

describe("M4: passagem em automático com certeza abaixo da régua envia só a frase fixa de passagem", () => {
  it("certeza 60 (régua 85): o lead recebe só a frase padrão; o texto do modelo vai no resumo ao dono", async () => {
    await cenario({ modo: "automatico", apresentada: true });
    await chegar(lead("MODO:passarbaixa quero falar com uma pessoa", "P1"));
    assert.deepEqual(aoLead().map((e) => e.texto), ["Vou chamar uma pessoa para continuar com você por aqui. Já já te respondem."]);
    assert.ok(!aoLead().some((e) => /NAO pode ir ao lead/.test(e.texto!)), "o texto do modelo não foi ao lead");
    const resumo = aoDono().find((e) => /passou para você/.test(e.texto!))!;
    assert.match(resumo.texto!, /Texto livre do modelo que NAO pode ir ao lead/);
    assert.match(resumo.texto!, /60/);
    assert.equal((await dadosDoAtendente()).conversas[0]!.pausada, true);
  });

  it("com a certeza na régua (95), vale como antes: o texto do modelo vai ao lead", async () => {
    await cenario({ modo: "automatico", apresentada: true });
    await chegar(lead("MODO:passaralta quero falar com uma pessoa", "P2"));
    assert.deepEqual(aoLead().map((e) => e.texto), ["Vou chamar o Dono Teste para falar com você."]);
  });
});

// ---------- M5 ----------

describe("M5: áudio de estranho não gasta o computador antes do limite de novas, e tem teto de transcrições", () => {
  it("conversa nova acima do limite de novas do dia: o áudio não é transcrito (nada gasto), e o dono é avisado", async () => {
    await cenario({ audio: true, marcadas: [ANA, BETO], limiteNovasAtendidas: 1 });
    await chegar(lead("MODO:auto60 oi", "N1"));
    assert.equal((await dadosDoAtendente()).novas?.conversas.length, 1);
    await chegar(await audioDoLead({ id: "AU1", jid: pn(BETO), ts: agoraReal() }));
    assert.equal(motor.chamadas.length, 0, "não transcreveu: a conversa nova do Beto passou do limite");
    const b = await banco();
    assert.equal(b.contagemDoDia("aberturas", rel.agora()), 0);
    assert.equal(b.contagemDoDia("transcricoes_do_lead", rel.agora()), 0);
    assert.ok(aoDono().some((e) => /limite de 1 conversa nova/.test(e.texto!)), "o dono foi avisado do limite");
  });

  it("uma mesma conversa manda transcrever no máximo 5 áudios por dia; do sexto em diante, ficam para o dono, com aviso", async () => {
    await cenario({ audio: true, inicio: Date.now() - 30 * HORA });
    for (let i = 1; i <= 6; i++) await chegar(await audioDoLead({ id: `AU${i}`, jid: pn(ANA), ts: agoraReal() }));
    assert.equal(motor.chamadas.length, 5);
    assert.ok(aoDono().some((e) => /5 áudios/.test(e.texto!)), "aviso do teto");
    // No dia seguinte volta.
    rel.avancar(25 * HORA);
    await chegar(await audioDoLead({ id: "AU7", jid: pn(ANA), ts: agoraReal() }));
    assert.equal(motor.chamadas.length, 6);
  });

  it("a cota do atendente é própria: com as 100 aberturas do dono gastas ele ainda transcreve; com as 50 dele gastas, recusa sem gastar as do dono", async () => {
    await cenario({ audio: true });
    const b = await banco();
    for (let i = 0; i < 100; i++) b.reservarContagens(rel.agora(), [{ tipo: "aberturas", limite: 1_000, frase: "x" }]);
    await chegar(await audioDoLead({ id: "AU1", jid: pn(ANA), ts: agoraReal() }));
    assert.equal(motor.chamadas.length, 1, "as aberturas do dono acabaram, mas a cota do atendente é outra");
    for (let i = 0; i < 49; i++) b.reservarContagens(rel.agora(), [{ tipo: "transcricoes_do_lead", limite: 1_000, frase: "x" }]);
    await chegar(await audioDoLead({ id: "AU2", jid: pn(ANA), ts: agoraReal() }));
    assert.equal(motor.chamadas.length, 1, "a cota de 50 por dia do atendente acabou");
    assert.equal(b.contagemDoDia("aberturas", rel.agora()), 100, "e nada foi gasto das aberturas do dono");
  });
});

// ---------- M6 e M7 (leitor) ----------

const ONTEM = (h: number): number => {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  d.setHours(h, 0, 0, 0);
  return d.getTime();
};
const grupoN = (n: number) => `12036300000000010${n}@g.us`;
async function noGrupoChega(grupo: string, id: string, texto: string, ts: number): Promise<void> {
  (await banco()).gravarMensagens(grupo, [{ id, ts, de_mim: false, tipo: "texto", texto, remetente: { nome: "Ana", numero: ANA }, participante: pn(ANA) }]);
}
async function passar(ms: number, passo = 15 * MIN): Promise<void> {
  for (let feito = 0; feito < ms; feito += passo) {
    rel.avancar(Math.min(passo, ms - feito));
    await m!.ctx.avisos.ocioso();
  }
}
const turnosDoLeitor = () => turnosVistos().filter((t) => t.args.some((a) => a.includes("wa_leitor_conversa")));
const diaLocal = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

describe("M6: o leitor não perde a mensagem que chega atrasada (cursor por id, não por horário)", () => {
  it("mensagem com horário anterior ao da última lida, chegada depois, é lida na passada seguinte", async () => {
    await cenario({ inicio: ONTEM(14), grupos: [GRUPO] });
    await noGrupoChega(GRUPO, "L1", "Dono, confirma a reunião?", rel.agora() - 5 * MIN);
    await passar(15 * MIN);
    assert.equal(turnosDoLeitor().length, 1);
    // Chega depois, mas com horário ANTERIOR ao da última mensagem lida (o celular entregou atrasado).
    await noGrupoChega(GRUPO, "L2", "Dono, e o orçamento atrasado?", rel.agora() - 20 * MIN);
    await passar(HORA);
    assert.equal(turnosDoLeitor().length, 2, "a mensagem atrasada foi lida");
    assert.match(turnosDoLeitor()[1]!.entrada, /orçamento atrasado/);
    assert.ok(!turnosDoLeitor()[1]!.entrada.split("Mensagens de antes")[0]!.includes("confirma a reunião"), "a já lida não volta como nova");
    // Guarda os ids lidos (no máximo 300).
    const marca = (await dadosDoAtendente()).leitor!.marcas[GRUPO]!;
    assert.deepEqual([...marca.ids].sort(), ["L1", "L2"]);
  });
});

describe("M7: o leitor tem teto de custo", () => {
  it("no máximo 3 grupos por passada; os outros ficam para a passada seguinte", async () => {
    const grupos = [1, 2, 3, 4, 5].map(grupoN);
    await cenario({ inicio: ONTEM(14), grupos });
    for (const [i, g] of grupos.entries()) await noGrupoChega(g, `G${i}`, `Dono, pedido ${i}?`, rel.agora() - 5 * MIN);
    await passar(15 * MIN);
    assert.equal(turnosDoLeitor().length, 3, "três grupos na primeira passada");
    await passar(15 * MIN);
    assert.equal(turnosDoLeitor().length, 5, "os outros dois na seguinte");
    const lidos = turnosDoLeitor().map((t) => /Dono, pedido (\d)\?/.exec(t.entrada)![1]);
    assert.equal(new Set(lidos).size, 5, "cada grupo uma vez");
  });

  it("um mesmo grupo só é lido de novo depois de 1 h", async () => {
    await cenario({ inicio: ONTEM(14), grupos: [GRUPO] });
    await noGrupoChega(GRUPO, "H1", "Dono, primeira?", rel.agora() - 5 * MIN);
    await passar(15 * MIN);
    assert.equal(turnosDoLeitor().length, 1);
    await noGrupoChega(GRUPO, "H2", "Dono, segunda?", rel.agora() - 1 * MIN);
    await passar(30 * MIN);
    assert.equal(turnosDoLeitor().length, 1, "meia hora depois ainda não");
    await passar(30 * MIN);
    assert.equal(turnosDoLeitor().length, 2, "uma hora depois sim");
  });

  it("no teto de 48 turnos por dia o leitor para, com registro", async () => {
    await cenario({ inicio: ONTEM(9), grupos: [GRUPO] });
    (await banco()).mudarAtendenteDoRobo((d) => void (d.leitor = { marcas: {}, pendentes: [], turnos: { dia: diaLocal(rel.agora()), n: 47 } }));
    await noGrupoChega(GRUPO, "T1", "Dono, primeira?", rel.agora() - 5 * MIN);
    await passar(15 * MIN);
    assert.equal(turnosDoLeitor().length, 1, "o 48º turno roda");
    await passar(HORA);
    await noGrupoChega(GRUPO, "T2", "Dono, segunda?", rel.agora() - 1 * MIN);
    await passar(HORA);
    assert.equal(turnosDoLeitor().length, 1, "o 49º não roda");
    assert.ok(registro().some((l) => l.evento === "leitor_teto"), "o teto fica no registro");
  });
});

// ---------- P1 a P5 ----------

describe("P1: o token do turno decide quem é 'sem o dono'; o dono no Desktop nunca é recusado por causa de um turno de terceiros", () => {
  it("durante um turno do atendente: a chamada com o token do turno é recusada; a do dono (sem token) muda; depois do turno o token não vale", async () => {
    await cenario();
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const turno = m!.ctx.robo.rodar({ tipo: "atendente", instrucao: "MODO:espera x", escopo: { conversa: pn(ANA) } });
      await esperar(() => turnosVistos().length === 1);
      const token = (JSON.parse(turnosVistos()[0]!.config) as { mcpServers: { wa: { env: Record<string, string> } } }).mcpServers.wa.env.WA_TOKEN_DO_TURNO;
      assert.match(token ?? "", /^[0-9a-f]{32}$/, "o mcp.json do turno leva o token");
      const doTurno = (nome: string, args: Record<string, unknown>) => m!.ctx.ferramentas.get(nome)!.executar(args, { temTela: false, viaCanal: true, ...(token ? { tokenDoTurno: token } : {}) });
      // A cópia leitora do turno (com o token): só lê.
      const recusada = await doTurno("wa_preferencias_de_aviso", { acao: "pausar_avisos", horas: 2 });
      assert.equal(recusada.isError, true);
      assert.equal((await doTurno("wa_anotar", { conversa: ANA, resumo: "x", ate: "1" })).isError, true);
      assert.equal((await banco()).avisosDoRobo().pausa, undefined);
      // O dono no Desktop, no meio do turno, sem token: muda.
      const doDono = await chamarCru(cliente, "wa_preferencias_de_aviso", { acao: "pausar_avisos", horas: 2 });
      assert.equal(doDono.isError, undefined, "o dono não é recusado por causa do turno do atendente");
      assert.ok((await banco()).avisosDoRobo().pausa);
      writeFileSync(libera, "x");
      await turno;
      // O turno acabou: o token velho não é mais de nenhum turno.
      const velho = await doTurno("wa_preferencias_de_aviso", { acao: "retomar_avisos" });
      assert.equal(velho.isError, undefined);
    } finally {
      await fechar();
    }
  });
});

describe("P2: turno que nasceu antes de uma mensagem nova do lead não entrega rascunho velho (modo rascunho)", () => {
  it("o primeiro turno termina depois da mensagem nova: nada vai ao dono; só o turno da mensagem nova entrega", async () => {
    await cenario();
    const c = rodarControlado();
    await entregar(lead("um", "R1"));
    await esperar(() => c.pedidos.length === 1);
    await entregar(lead("dois", "R2"));
    await pausa(60);
    c.soltar(0, ok(tags(R("velho"), 60)));
    await esperar(() => c.pedidos.length === 2);
    await pausa(60);
    assert.equal(aoDono().length, 0, "o rascunho velho não foi mostrado");
    c.soltar(1, ok(tags(R("novo"), 60)));
    await esperarTurnos();
    assert.equal(aoDono().length, 1);
    assert.match(aoDono()[0]!.texto!, /Resposta novo/);
    assert.equal((await abertos()).length, 1);
  });
});

describe("P3: conversa pausada pela passagem não gera rascunho de turno que nasceu antes da pausa", () => {
  it("a pausa chega durante o turno: o resultado é descartado", async () => {
    await cenario();
    const c = rodarControlado();
    await entregar(lead("um", "Z1"));
    await esperar(() => c.pedidos.length === 1);
    (await banco()).mudarAtendenteDoRobo((d) => void (d.conversas[0]!.pausada = true));
    c.soltar(0, ok(tags(R("tarde"), 60)));
    await esperarTurnos();
    assert.equal(aoDono().length, 0, "nenhum rascunho depois da pausa");
    assert.equal((await abertos()).length, 0);
  });
});

describe("P4: ligar o modo automático pede o formulário; voltar para rascunho, marcar e reativar não", () => {
  it("o automático só vale com o sim; rascunho, marcar em rascunho, mudar para o mesmo modo e reativar agem na hora", async () => {
    await cenario();
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const modo = async (jid = pn(ANA)) => (await dadosDoAtendente()).conversas.find((c) => c.chave === jid)!.modo;
      // Liga: cartão, e nada muda antes do clique.
      const previa = await chamarCru(cliente, "wa_atender", { conversa: ANA, modo: "automatico" });
      assert.ok(ehFormularioDoApp(previa), "com formulário");
      assert.equal(await modo(), "rascunho");
      assert.equal((await clicar(cliente, previa)).isError, undefined);
      assert.equal(await modo(), "automatico");
      // Já em automático: pedir de novo o automático não precisa de cartão.
      const igual = await chamarCru(cliente, "wa_atender", { conversa: ANA, modo: "automatico" });
      assert.ok(!ehFormularioDoApp(igual));
      assert.equal(igual.isError, undefined);
      // Voltar para rascunho e reativar: na hora.
      const volta = await chamarCru(cliente, "wa_atender", { conversa: ANA, modo: "rascunho" });
      assert.ok(!ehFormularioDoApp(volta));
      assert.equal(await modo(), "rascunho");
      (await banco()).mudarAtendenteDoRobo((d) => void (d.conversas[0]!.pausada = true));
      const reativa = await chamarCru(cliente, "wa_atender", { conversa: ANA, reativar: true });
      assert.ok(!ehFormularioDoApp(reativa));
      assert.equal((await dadosDoAtendente()).conversas[0]!.pausada, undefined);
      // Marcar uma conversa nova em rascunho: na hora. Em automático: cartão.
      assert.equal((await chamarCru(cliente, "wa_atender", { conversa: CAIO })).structuredContent?.atendida, true);
      const nova = await chamarCru(cliente, "wa_atender", { conversa: BETO, modo: "automatico" });
      assert.ok(ehFormularioDoApp(nova));
      assert.equal((await dadosDoAtendente()).conversas.some((c) => c.chave === pn(BETO)), false, "nada marcado antes do clique");
      // Desmarcar continua sem cartão.
      assert.ok(!ehFormularioDoApp(await chamarCru(cliente, "wa_atender", { conversa: CAIO, desmarcar: true })));
      void chamar;
    } finally {
      await fechar();
    }
  });
});

describe("P5: o aviso de restrição não espera o leitor de grupos", () => {
  it("com uma passada do leitor ainda rodando, a verificação seguinte faz os avisos (restrição) sem esperar", async () => {
    await cenario({ inicio: ONTEM(14), grupos: [GRUPO] });
    await noGrupoChega(GRUPO, "V1", "Dono, e o contrato?", rel.agora() - 5 * MIN);
    const leitoresParados: Array<(r: ResultadoDoTurno) => void> = [];
    let pedidosDeAviso = 0;
    trocarRodar((p) => {
      if (p.tipo === "leitor") return new Promise<ResultadoDoTurno>((r) => leitoresParados.push(r));
      pedidosDeAviso++;
      return Promise.resolve(ok("Aviso: o WhatsApp restringiu o número."));
    });
    rel.avancar(15 * MIN); // a verificação roda e fica presa no turno do leitor
    await esperar(() => leitoresParados.length === 1);
    assert.equal(leitoresParados.length, 1);
    (await banco()).registrarAlerta({ tipo: "restricao", em: rel.agora(), codigo: 463 }, true);
    rel.avancar(15 * MIN); // a verificação seguinte
    await esperar(() => aoDono().some((e) => /restringiu/.test(e.texto!)));
    assert.ok(aoDono().some((e) => /restringiu/.test(e.texto!)), "o aviso de restrição saiu com o leitor ainda rodando");
    assert.equal(pedidosDeAviso, 1);
    assert.equal(leitoresParados.length, 1, "a verificação seguinte não começou outra passada do leitor");
    leitoresParados[0]!(ok(""));
    await m!.ctx.avisos.ocioso();
  });
});

// ---------- falta de teste ----------

describe("sala: a mensagem do autorizado que chega ANTES do evento 'add' é atendida (comportamento documentado)", () => {
  it("o pedido que chegou antes da pausa é respondido; o 'add' depois pausa e avisa; o pedido seguinte não é atendido", async () => {
    await cenario({ sala: true, grupos: [GRUPO] });
    await chegar(pedidoNaSala("Claude, qual o prazo?", "AD1"));
    assert.deepEqual(noGrupo().map((e) => e.texto), [RESP_DA_SALA], "a mensagem anterior ao add é atendida");
    await entrouAlguem();
    assert.ok((await dadosDoAtendente()).salas![0]!.pausada, "o add pausou");
    assert.ok(aoDono().some((e) => /Entrou alguém novo/.test(e.texto!)));
    await chegar(pedidoNaSala("Claude, e agora?", "AD2"));
    assert.equal(noGrupo().length, 1, "depois do add, a sala pausada não atende");
  });
});

// ---------- fechamento (ticket 06, critério): nenhum turno de terceiros tem leitura geral nem escrita ----------

describe("fechamento: os turnos de atendente, sala e leitor só têm a ferramenta do próprio turno, nenhuma de leitura geral nem de escrita a terceiros", () => {
  it("para cada tipo de turno, o conjunto permitido é o fechado e toda outra ferramenta registrada está negada", async () => {
    await cenario();
    const { argumentosDoTurno, FERRAMENTAS_DO_ATENDENTE, FERRAMENTAS_DA_SALA, FERRAMENTAS_DO_LEITOR, FERRAMENTAS_DE_JEITO } = await import("../src/robo.ts");
    const registradas = [...m!.ctx.ferramentas.keys()];
    const LEITURA_GERAL = ["wa_estado", "wa_listar_conversas", "wa_ler_conversa", "wa_buscar", "wa_listar_grupos", "wa_memoria", "wa_buscar_historico", "wa_abrir_midia", "wa_transcrever", "wa_ver_ficha", "wa_agendas"];
    const ESCRITA = ["wa_responder", "wa_responder_lote", "wa_enviar_arquivo", "wa_enquete", "wa_iniciar_conversa", "wa_reagir", "wa_editar", "wa_apagar", "wa_responder_ao_dono", "wa_robo", "wa_envio", "wa_atender", "wa_ficha", "wa_sala", "wa_escolher_grupos", "wa_bloquear_conversas", "wa_anotar", "wa_esquecer"];
    const casos = [
      // 0.26.0: atendente e leitor de grupos ganharam as de jeito (só leitura, fixadas na conversa do turno); a sala, não.
      { tipo: "atendente" as const, fechado: [...FERRAMENTAS_DO_ATENDENTE, ...FERRAMENTAS_DE_JEITO] },
      { tipo: "sala" as const, fechado: FERRAMENTAS_DA_SALA },
      { tipo: "leitor" as const, fechado: [...FERRAMENTAS_DO_LEITOR, ...FERRAMENTAS_DE_JEITO] },
    ];
    for (const { tipo, fechado } of casos) {
      const args = argumentosDoTurno({ configMcp: "/nada.json", registradas, tipo });
      const depois = (flag: string) => {
        const ini = args.indexOf(flag) + 1;
        const fim = args.findIndex((a, i) => i >= ini && a.startsWith("--"));
        return args.slice(ini, fim === -1 ? undefined : fim).map((n) => n.replace("mcp__wa__", ""));
      };
      const permitidas = depois("--allowedTools");
      const negadas = depois("--disallowedTools");
      assert.deepEqual([...permitidas].sort(), [...fechado].sort(), `${tipo}: só o conjunto fechado do tipo`);
      for (const f of permitidas) if (!FERRAMENTAS_DE_JEITO.includes(f)) assert.match(f, /^wa_(atendente|sala|leitor)_(conversa|memoria)$/, `${tipo}: ${f} não é uma ferramenta do próprio turno`);
      for (const f of [...LEITURA_GERAL, ...ESCRITA]) {
        assert.ok(registradas.includes(f), `${f} deveria existir no registro (a lista do teste está desatualizada)`);
        assert.ok(!permitidas.includes(f), `${tipo}: ${f} não pode ser permitida`);
        assert.ok(negadas.includes(f), `${tipo}: ${f} tem de estar negada`);
      }
      assert.deepEqual([...new Set([...permitidas, ...negadas])].sort(), [...registradas].sort(), `${tipo}: nada escapa do registro`);
      assert.equal(args[args.indexOf("--tools") + 1], "", `${tipo}: sem ferramentas nativas`);
    }
  });
});
