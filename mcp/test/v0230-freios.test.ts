// 0.23.0, ticket 03: desconhecidos, mídia e freios do atendente. J5 (opção de atender quem não está nos contatos e escreveu
// primeiro), J6 (áudio transcrito e respondido em texto; foto, documento e figurinha viram aviso ao dono) e J7 (limite de
// conversas novas por dia, respostas acumuladas espaçadas, alerta de restrição vira rascunho, mensagem antiga não dispara).
// O Claude Code é SIMULADO, o socket é o falso, o motor de transcrição é falso e o relógio é falso: nada toca a rede e nada espera
// de verdade. Seams: o socket falso (entra `messages.upsert`, sai `sendMessage`), o executável falso do Claude Code (lê `MODO:`
// da entrada), o motor e o modelo de transcrição falsos, o `esperar` do espaçamento de envios, as ferramentas MCP (wa_atender,
// wa_estado) e o registro de ações.

import assert from "node:assert/strict";
import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { getMediaKeys, type WAMessage } from "@whiskeysockets/baileys";
import { juntarFicha } from "../src/atendente.ts";
import { PRIORIDADE } from "../src/banco.ts";
import { lerAtenderDesconhecidos, lerLimiteNovasAtendidas } from "../src/config.ts";
import { INTERVALO_MINIMO_ENTRE_ENVIOS_A_TERCEIROS_MS } from "../src/contexto.ts";
import type { ModeloEsperado } from "../src/modelo.ts";
import type { DecodificarAudio, MotorDeTranscricao, OpcoesDaTranscricao } from "../src/transcricao.ts";
import { ANA, assentar, BETO, chamar, chamarCru, conectar, conectarCliente, DONO, GRUPO, montar, pn, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const CAIO = "5531977776666";
const DUDA = "5541966665555";

// O Claude Code falso devolve o formato estruturado (tags) conforme o `MODO:` que está na entrada.
const FALSO = `#!/usr/bin/env node
const fs = require("fs");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const modos = [...entrada.matchAll(/MODO:(\\w+)/g)];
  const modo = modos.length ? modos[modos.length - 1][1] : "auto90";
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada }) + "\\n");
  const tags = (resposta, certeza) => "<resposta>" + resposta + "</resposta>\\n<certeza>" + certeza + "</certeza>";
  const R = (rotulo) => "Sou o assistente virtual do Dono Teste. Resposta " + rotulo + ".";
  const nota = { auto90: 90, auto99: 99, auto60: 60 }[modo] ?? 90;
  process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: tags(R(modo), nota) }));
  process.exit(0);
});
`;

// ---- o "modelo" pequeno de teste, o motor e o decodificador falsos (como em v070-transcricao) ----
const CONTEUDO_DO_MODELO = Buffer.from("modelo-de-teste-".repeat(64));
const MODELO_DE_TESTE: ModeloEsperado = {
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/modelo-de-teste.bin",
  tamanho: CONTEUDO_DO_MODELO.length,
  sha256: createHash("sha256").update(CONTEUDO_DO_MODELO).digest("hex"),
  nome: "modelo-de-teste.bin",
};
const hfFalso = { pedidos: [] as string[] };
const buscarModeloFalso = async (entrada: string | URL | Request): Promise<Response> => {
  hfFalso.pedidos.push(String(entrada));
  return new Response("nao", { status: 404 });
};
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
  texto = "MODO:auto90 oi, quanto custa o curso de inglês?";
  async transcrever(pcm: Int16Array, opcoes: OpcoesDaTranscricao): Promise<string> {
    this.chamadas.push({ amostras: pcm.length, opcoes });
    return ` ${this.texto} `;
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
async function audioDoLead(o: { id: string; jid: string; ts: number; segundos?: number; nome?: string; formato?: "ogg" | "outro" }): Promise<WAMessage> {
  const plano = o.formato === "outro" ? Buffer.from("isto-nao-e-ogg-opus".repeat(8)) : oggFalso(o.segundos ?? 12);
  const c = await cifrar(plano);
  const caminho = `/v/t62.7117-24/${o.id}.enc?ccb=11-4`;
  arquivosDaCdn.set(new URL(`https://mmg.whatsapp.net${caminho}`).pathname, c.arquivo);
  return msg({
    jid: o.jid,
    id: o.id,
    ts: o.ts,
    ...(o.nome ? { nome: o.nome } : {}),
    message: {
      audioMessage: {
        mimetype: "audio/ogg; codecs=opus",
        mediaKey: c.mediaKey,
        directPath: caminho,
        url: `https://mmg.whatsapp.net${caminho}&mms3=true`,
        fileSha256: c.fileSha256,
        fileEncSha256: c.fileEncSha256,
        fileLength: plano.length,
        seconds: o.segundos ?? 12,
        ptt: true,
      },
    },
  });
}

let pasta: string;
let falso: string;
let logFalso: string;
let m: Montagem | undefined;
let s: SocketFalso;
let relogio = Date.now();
let motor: MotorFalso;
let antesChave: string | undefined;

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-freios-"));
  falso = join(pasta, "claude-falso");
  logFalso = join(pasta, "log.jsonl");
  writeFileSync(falso, FALSO);
  chmodSync(falso, 0o755);
  antesChave = process.env.WA_FALSO_LOG;
  process.env.WA_FALSO_LOG = logFalso;
  relogio = Date.now();
  motor = new MotorFalso();
  hfFalso.pedidos = [];
  arquivosDaCdn.clear();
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

const FICHA = { dono: "Dono Teste, escola de inglês", vende: "Curso de inglês online", perguntas: "Qual é o seu objetivo?", nunca_dizer: "Nunca fale de desconto" };
const HORA = 3_600_000;
const DIA = 24 * HORA;

interface OpcoesDoCenario {
  /** As conversas marcadas para atender (padrão: só a da Ana). */
  marcadas?: string[];
  modo?: "rascunho" | "automatico";
  envio?: boolean;
  ficha?: boolean;
  regua?: number;
  atenderDesconhecidos?: boolean;
  limiteNovasAtendidas?: number;
  envioALeads?: { intervaloMs?: number; esperar?: (ms: number) => Promise<void> };
  /** Onde começa o relógio do teste (o relógio de verdade já passou: mensagens do passado são aceitas). */
  inicio?: number;
  /** Há quanto tempo o robô foi ligado (e as conversas marcadas). Padrão 1 min. */
  ligadoHa?: number;
  comModelo?: boolean;
  carregarMotorFalha?: boolean;
}

/** Dono conectado, robô e envio ligados, ficha criada e as conversas marcadas. */
async function cenario(o: OpcoesDoCenario = {}): Promise<void> {
  relogio = o.inicio ?? Date.now();
  m = await montar({
    caminhoDoClaude: falso,
    agora: () => relogio,
    ...(o.regua !== undefined ? { reguaDeCerteza: o.regua } : {}),
    ...(o.atenderDesconhecidos !== undefined ? { atenderDesconhecidos: o.atenderDesconhecidos } : {}),
    ...(o.limiteNovasAtendidas !== undefined ? { limiteNovasAtendidas: o.limiteNovasAtendidas } : {}),
    ...(o.envioALeads ? { envioALeads: o.envioALeads } : {}),
    buscarMidia: buscarMidiaFalsa,
    buscarModelo: buscarModeloFalso,
    modeloEsperado: MODELO_DE_TESTE,
    decodificarAudio: decodificarFalso,
    carregarMotor: async () => {
      if (o.carregarMotorFalha) throw new Error("o motor não carregou");
      return motor;
    },
    esperaDaTranscricaoMs: 2_000,
    robo: { prazoMs: 5_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, conversa: { janelaMs: 0 } },
  });
  if (o.comModelo ?? true) {
    mkdirSync(join(m.config.dirDados, "modelos"), { recursive: true });
    writeFileSync(join(m.config.dirDados, "modelos", MODELO_DE_TESTE.nome), CONTEUDO_DO_MODELO);
  }
  s = await conectar(m);
  const ligadoEm = relogio - (o.ligadoHa ?? 60_000);
  const { banco } = await m.ctx.nucleo();
  banco.definirRobo(true, ligadoEm);
  if (o.envio ?? true) banco.definirEnvio(true);
  banco.mudarAtendenteDoRobo((d) => {
    if (o.ficha ?? true) d.ficha = juntarFicha(undefined, FICHA, ligadoEm);
    for (const numero of o.marcadas ?? [ANA]) d.conversas.push({ chave: pn(numero), desde: ligadoEm, modo: o.modo ?? "rascunho" });
  });
}

async function esperarTurnos(): Promise<void> {
  while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
}
async function chegar(...mensagens: WAMessage[]): Promise<void> {
  s.mensagens(mensagens);
  await assentar(m!);
  await esperarTurnos();
}
// O transporte recusa mensagem do futuro: o relógio do teste pode andar mais que o real, a mensagem não.
const lead = (texto: string, id: string, jid = pn(ANA), nome?: string, ts = Math.min(relogio, Date.now())) => msg({ jid, texto, id, ts, ...(nome ? { nome } : {}) });
const dono = (texto: string, id: string) => msg({ jid: pn(DONO), deMim: true, texto, id, ts: Math.min(relogio, Date.now()) });
const midia = (id: string, message: Record<string, unknown>, jid = pn(ANA), nome = "Ana") => msg({ jid, id, nome, ts: Math.min(relogio, Date.now()), message });
const propostaDe = (rascunho: string): string => /Proposta:\n([\s\S]*)\n\n1 envia, 2 descarta, ou me diga o que mudar$/.exec(rascunho)![1]!;
const dadosDoAtendente = async () => (await m!.ctx.nucleo()).banco.atendenteDoRobo();
const abertos = async () => (await dadosDoAtendente()).rascunhos;
const resposta = (rotulo: string) => `Sou o assistente virtual do Dono Teste. Resposta ${rotulo}.`;
const estadoDoAtendente = async () => {
  const { cliente, fechar } = await conectarCliente(m!.ctx);
  try {
    return ((await chamar(cliente, "wa_estado")).robo as { atendente: Record<string, any> }).atendente;
  } finally {
    await fechar();
  }
};

const FOTO = { imageMessage: { mimetype: "image/jpeg", caption: "SEGREDO-DA-LEGENDA veja isto", fileLength: 1000 } };
const FIGURINHA = { stickerMessage: { mimetype: "image/webp", fileLength: 1000 } };
const DOCUMENTO = { documentMessage: { mimetype: "application/pdf", fileName: "contrato-secreto.pdf", fileLength: 1000 } };
const VIDEO = { videoMessage: { mimetype: "video/mp4", fileLength: 1000, seconds: 5 } };
const LOCALIZACAO = { locationMessage: { degreesLatitude: -23.5, degreesLongitude: -46.6, name: "Rua Secreta 12" } };

describe("campos novos da extensão", () => {
  it("atender desconhecidos: desligado por padrão; só 'true' e '1' ligam", () => {
    assert.equal(lerAtenderDesconhecidos(""), false);
    assert.equal(lerAtenderDesconhecidos("false"), false);
    assert.equal(lerAtenderDesconhecidos("lixo"), false);
    assert.equal(lerAtenderDesconhecidos("true"), true);
    assert.equal(lerAtenderDesconhecidos(" TRUE "), true);
    assert.equal(lerAtenderDesconhecidos("1"), true);
  });

  it("limite de conversas novas atendidas por dia: de 0 a 30, padrão 30, inválido vale o padrão com aviso", () => {
    const avisos: string[] = [];
    assert.equal(lerLimiteNovasAtendidas("", avisos), 30);
    assert.equal(lerLimiteNovasAtendidas("10", avisos), 10);
    assert.equal(lerLimiteNovasAtendidas("0", avisos), 0);
    assert.equal(lerLimiteNovasAtendidas("12.0", avisos), 12);
    assert.equal(avisos.length, 0);
    assert.equal(lerLimiteNovasAtendidas("abc", avisos), 30);
    assert.equal(lerLimiteNovasAtendidas("31", avisos), 30);
    assert.equal(avisos.length, 2);
  });

  it("o manifest tem os dois campos, sem secreto, e os põe no ambiente do servidor", () => {
    const manifesto = JSON.parse(readFileSync(new URL("../mcpb/manifest.json", import.meta.url), "utf8"));
    const desconhecidos = manifesto.user_config.WA_ATENDER_DESCONHECIDOS;
    assert.equal(desconhecidos.type, "boolean");
    assert.equal(desconhecidos.default, false);
    assert.equal(desconhecidos.required, false);
    assert.match(desconhecidos.title, /^[\x20-\x7e]+$/);
    const limite = manifesto.user_config.WA_LIMITE_NOVAS_ATENDIDAS;
    assert.equal(limite.type, "number");
    assert.equal(limite.default, 30);
    assert.equal(limite.min, 0);
    assert.equal(limite.max, 30);
    assert.equal(limite.required, false);
    assert.match(limite.title, /^[\x20-\x7e]+$/);
    for (const c of [desconhecidos, limite]) assert.notEqual(c.sensitive, true);
    assert.equal(manifesto.server.mcp_config.env.WA_ATENDER_DESCONHECIDOS, "${user_config.WA_ATENDER_DESCONHECIDOS}");
    assert.equal(manifesto.server.mcp_config.env.WA_LIMITE_NOVAS_ATENDIDAS, "${user_config.WA_LIMITE_NOVAS_ATENDIDAS}");
  });
});

describe("J5: atender quem não está nos contatos e escreveu primeiro (opção)", () => {
  it("desligada (padrão): número fora dos contatos que escreve primeiro não dispara nada", async () => {
    await cenario();
    await chegar(lead("MODO:auto90 oi, vi seu anúncio", "U1", pn(CAIO), "Carlos"));
    assert.equal(turnosVistos().length, 0);
    assert.equal(envios().length, 0);
    assert.deepEqual((await dadosDoAtendente()).conversas.map((c) => c.chave), [pn(ANA)], "não marcou ninguém");
    assert.ok(recusasDoAtendente().includes("nao_marcada"));
  });

  it("ligada: o número novo que escreve primeiro entra em rascunho, vira conversa atendida e o '1' envia o texto mostrado", async () => {
    await cenario({ atenderDesconhecidos: true, marcadas: [] });
    await chegar(lead("MODO:auto90 oi, vi seu anúncio", "U1", pn(CAIO), "Carlos"));
    assert.equal(turnosVistos().length, 1);
    assert.equal(aoDono().length, 1);
    assert.match(aoDono()[0]!.texto!, /^\*Rascunho para Carlos\*/);
    assert.equal(aoLead(pn(CAIO)).length, 0, "nada vai ao lead sem o 1");
    const dados = await dadosDoAtendente();
    const c = dados.conversas.find((x) => x.chave === pn(CAIO))!;
    assert.equal(c.modo, "rascunho");
    assert.equal(c.automarcada, true);
    assert.equal((await abertos()).length, 1);
    // O dono aprova e a resposta sai, com "digitando".
    const proposta = propostaDe(aoDono()[0]!.texto!);
    await chegar(dono("1", "D1"));
    assert.deepEqual(aoLead(pn(CAIO)).map((e) => e.texto), [proposta]);
    // A conversa passou a constar como atendida: a mensagem seguinte já é de conversa atendida (troca o rascunho, em rascunho).
    await chegar(lead("MODO:auto90 e o prazo?", "U2", pn(CAIO), "Carlos"));
    assert.equal(turnosVistos().length, 2);
    // Sem conteúdo no registro.
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    assert.ok(!bruto.includes("anúncio") && !bruto.includes("Carlos"), "conteúdo no registro");
    assert.ok(registro().some((l) => l.evento === "atendente_automarcada"));
  });

  it("ligada, mas contato salvo na agenda do dono nunca entra", async () => {
    await cenario({ atenderDesconhecidos: true, marcadas: [] });
    (await m!.ctx.nucleo()).banco.definirNome(pn(CAIO), "Caio da Família", PRIORIDADE.contato, "agenda_do_whatsapp");
    await chegar(lead("MODO:auto90 oi", "U1", pn(CAIO), "Caio"));
    assert.equal(turnosVistos().length, 0);
    assert.ok(recusasDoAtendente().includes("contato_salvo"));
    assert.equal((await dadosDoAtendente()).conversas.length, 0);
  });

  it("ligada, mas grupo nunca entra", async () => {
    await cenario({ atenderDesconhecidos: true, marcadas: [] });
    (await m!.ctx.nucleo()).banco.permitirGrupo(GRUPO);
    await chegar(msg({ jid: GRUPO, participante: pn(CAIO), texto: "MODO:auto90 oi pessoal", id: "G1", ts: Math.min(relogio, Date.now()) }));
    assert.equal(turnosVistos().length, 0);
    assert.equal((await dadosDoAtendente()).conversas.length, 0);
  });

  it("ligada, mas quem já conversava com o dono (o dono escreveu antes) não é 'escreveu primeiro'", async () => {
    await cenario({ atenderDesconhecidos: true, marcadas: [] });
    await chegar(msg({ jid: pn(CAIO), deMim: true, texto: "Oi Caio, tudo bem?", id: "E1", ts: Math.min(relogio, Date.now()) }));
    await chegar(lead("MODO:auto90 tudo bem sim", "U1", pn(CAIO), "Caio"));
    assert.equal(turnosVistos().length, 0);
    assert.ok(recusasDoAtendente().includes("ja_conversavam"));
  });

  it("ligada, mas quem já tinha mensagem guardada de antes de o robô ser ligado não é 'escreveu primeiro'", async () => {
    await cenario({ atenderDesconhecidos: true, marcadas: [] });
    await chegar(lead("MODO:auto90 oi, escrevi ontem", "U0", pn(CAIO), "Caio", relogio - 5 * 60_000));
    assert.ok(recusasDoAtendente().includes("antes_de_ligar"));
    await chegar(lead("MODO:auto90 e agora?", "U1", pn(CAIO), "Caio"));
    assert.equal(turnosVistos().length, 0);
    assert.ok(recusasDoAtendente().includes("ja_conversavam"));
  });

  it("ligada, mas sem ficha ou com o robô desligado não atende", async () => {
    await cenario({ atenderDesconhecidos: true, marcadas: [], ficha: false });
    await chegar(lead("MODO:auto90 oi", "U1", pn(CAIO), "Carlos"));
    assert.equal(turnosVistos().length, 0);
    assert.ok(recusasDoAtendente().includes("sem_ficha"));
    await m!.fechar();
    m = undefined;
    await cenario({ atenderDesconhecidos: true, marcadas: [] });
    (await m!.ctx.nucleo()).banco.definirRobo(false, relogio);
    await chegar(lead("MODO:auto90 oi", "U2", pn(CAIO), "Carlos"));
    assert.equal(turnosVistos().length, 0);
  });

  it("conversa desmarcada pelo dono não volta sozinha pela opção; marcar de novo (pelo dono) limpa isso", async () => {
    await cenario({ atenderDesconhecidos: true, marcadas: [] });
    await chegar(lead("MODO:auto90 oi", "U1", pn(CAIO), "Carlos"));
    assert.equal(turnosVistos().length, 1);
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      await chamar(cliente, "wa_atender", { conversa: CAIO, desmarcar: true });
      assert.equal((await dadosDoAtendente()).conversas.length, 0);
      await chegar(lead("MODO:auto90 alguém aí?", "U2", pn(CAIO), "Carlos"));
      assert.equal(turnosVistos().length, 1, "não voltou sozinha");
      assert.ok(recusasDoAtendente().includes("desmarcada"));
      await chamar(cliente, "wa_atender", { conversa: CAIO });
      await chegar(lead("MODO:auto90 voltei", "U3", pn(CAIO), "Carlos"));
      assert.equal(turnosVistos().length, 2, "marcada pelo dono, atende");
    } finally {
      await fechar();
    }
  });

  it("mensagem antiga (mais de 24 h ao chegar: histórico, reconexão) não dispara, marcada ou não", async () => {
    await cenario({ atenderDesconhecidos: true, marcadas: [ANA], ligadoHa: 3 * DIA });
    await chegar(lead("MODO:auto90 oi, faz tempo", "A1", pn(ANA), "Ana", relogio - 25 * HORA));
    await chegar(lead("MODO:auto90 oi, faz tempo", "U1", pn(CAIO), "Carlos", relogio - 25 * HORA));
    assert.equal(turnosVistos().length, 0);
    assert.equal(envios().length, 0);
    assert.ok(recusasDoAtendente().includes("antiga"));
    assert.equal((await dadosDoAtendente()).conversas.length, 1, "o desconhecido antigo não foi marcado");
    // A de menos de 24 h dispara.
    await chegar(lead("MODO:auto90 oi, agora", "A2", pn(ANA), "Ana", relogio - 23 * HORA));
    assert.equal(turnosVistos().length, 1);
  });
});

describe("J6: mídia do lead", () => {
  for (const modo of ["rascunho", "automatico"] as const) {
    it(`foto, figurinha, documento, vídeo e localização viram aviso ao dono, nunca resposta (${modo})`, async () => {
      await cenario({ modo });
      const casos: Array<[string, Record<string, unknown>, RegExp]> = [
        ["M1", FOTO, /uma foto/],
        ["M2", FIGURINHA, /uma figurinha/],
        ["M3", DOCUMENTO, /um documento/],
        ["M4", VIDEO, /um vídeo/],
        ["M5", LOCALIZACAO, /uma localização/],
      ];
      for (const [id, conteudo, quem] of casos) {
        const antes = aoDono().length;
        await chegar(midia(id, conteudo));
        assert.equal(aoDono().length, antes + 1, id);
        const aviso = aoDono().at(-1)!.texto!;
        assert.match(aviso, /Ana/, id);
        assert.match(aviso, quem, id);
        assert.match(aviso, /não abri/i, id);
        assert.ok(!aviso.includes("SEGREDO-DA-LEGENDA") && !aviso.includes("contrato-secreto") && !aviso.includes("Rua Secreta"), `${id}: conteúdo de terceiros no aviso`);
        relogio += 11 * 60_000; // passa a janela que junta avisos da mesma conversa
      }
      assert.equal(turnosVistos().length, 0, "mídia nunca gasta um turno do modelo");
      assert.equal(aoLead().length, 0, "nada de resposta automática");
      assert.equal((await abertos()).length, 0);
      const midias = registro().filter((l) => l.evento === "atendente_midia");
      assert.deepEqual(midias.map((l) => l.tipo), ["imagem", "figurinha", "documento", "video", "localizacao"]);
      const bruto = readFileSync(m!.caminhoRegistro, "utf8");
      assert.ok(!bruto.includes("SEGREDO-DA-LEGENDA") && !bruto.includes("contrato-secreto"), "conteúdo no registro");
    });
  }

  it("várias mídias seguidas da mesma pessoa viram um aviso só (10 min)", async () => {
    await cenario();
    await chegar(midia("M1", FOTO));
    await chegar(midia("M2", FOTO));
    await chegar(midia("M3", FIGURINHA));
    assert.equal(aoDono().length, 1);
    relogio += 11 * 60_000;
    await chegar(midia("M4", FOTO));
    assert.equal(aoDono().length, 2);
  });

  it("mídia de quem não está nos contatos e escreveu primeiro (opção ligada): avisa o dono, sem marcar nem gastar o limite do dia", async () => {
    await cenario({ atenderDesconhecidos: true, marcadas: [] });
    await chegar(midia("M1", FOTO, pn(CAIO), "Carlos"));
    assert.equal(aoDono().length, 1);
    assert.match(aoDono()[0]!.texto!, /uma foto/);
    assert.match(aoDono()[0]!.texto!, /fora dos seus contatos/);
    assert.equal((await dadosDoAtendente()).conversas.length, 0, "não marcou");
    assert.equal((await estadoDoAtendente()).conversas_novas_hoje.total, 0);
    assert.equal(turnosVistos().length, 0);
  });

  it("conversa pausada pela passagem ou quieta: a mídia nem avisa (o atendente está parado ali)", async () => {
    await cenario();
    (await m!.ctx.nucleo()).banco.mudarAtendenteDoRobo((d) => {
      d.conversas[0]!.pausada = true;
    });
    await chegar(midia("M1", FOTO));
    assert.equal(aoDono().length, 0);
    assert.ok(recusasDoAtendente().includes("pausada"));
  });

  it("áudio com o modelo baixado: transcrito neste computador e tratado como texto; a resposta vai em texto", async () => {
    await cenario({ modo: "automatico" });
    motor.texto = "MODO:auto90 oi, quanto custa o curso de inglês?";
    await chegar(await audioDoLead({ id: "AU1", jid: pn(ANA), ts: Math.min(relogio, Date.now()), nome: "Ana" }));
    assert.equal(motor.chamadas.length, 1);
    assert.equal(turnosVistos().length, 1);
    const turno = turnosVistos()[0]!;
    assert.match(turno.entrada, /quanto custa o curso de inglês/);
    assert.match(turno.entrada, /áudio transcrito automaticamente/);
    assert.ok(!turno.args.join(" ").includes("quanto custa o curso"), "a transcrição (conteúdo de terceiros) não vai na instrução do dono");
    assert.deepEqual(aoLead().map((e) => e.texto), [resposta("auto90")], "respondeu em texto");
    const { banco } = await m!.ctx.nucleo();
    assert.match(banco.lerMensagens(pn(ANA)).find((x) => x.id === "AU1")!.transcricao!.texto, /quanto custa/);
    assert.equal(banco.contagemDoDia("transcricoes_do_lead", relogio), 1, "revisão M5: a transcrição conta na cota própria do atendente");
    assert.equal(banco.contagemDoDia("aberturas", relogio), 0, "e não gasta as aberturas de mídia do dono");
    assert.deepEqual(registro().filter((l) => l.evento === "atendente_audio").map((l) => l.resultado), ["transcrito"]);
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    assert.ok(!bruto.includes("quanto custa"), "transcrição no registro");
  });

  it("áudio em rascunho: o rascunho mostra o que a pessoa disse (transcrito) e o '1' envia", async () => {
    await cenario();
    await chegar(await audioDoLead({ id: "AU1", jid: pn(ANA), ts: Math.min(relogio, Date.now()), nome: "Ana" }));
    assert.equal(aoDono().length, 1);
    assert.match(aoDono()[0]!.texto!, /Escreveu: "\[áudio\] MODO:auto90 oi, quanto custa/);
    await chegar(dono("1", "D1"));
    assert.equal(aoLead().length, 1);
  });

  it("áudio sem o modelo de transcrição: o dono é avisado na conversa comigo mesmo, o áudio não é respondido e nada é baixado", async () => {
    await cenario({ modo: "automatico", comModelo: false });
    await chegar(await audioDoLead({ id: "AU1", jid: pn(ANA), ts: Math.min(relogio, Date.now()), nome: "Ana" }));
    assert.equal(aoDono().length, 1);
    assert.match(aoDono()[0]!.texto!, /áudio/);
    assert.match(aoDono()[0]!.texto!, /modelo de transcrição/);
    assert.match(aoDono()[0]!.texto!, /Ana/);
    assert.equal(turnosVistos().length, 0);
    assert.equal(aoLead().length, 0, "o áudio não é respondido");
    assert.equal(hfFalso.pedidos.length, 0, "nunca baixa o modelo sozinho");
    assert.equal(motor.chamadas.length, 0);
    assert.equal((await m!.ctx.nucleo()).banco.contagemDoDia("aberturas", relogio), 0, "nada contado");
    assert.deepEqual(registro().filter((l) => l.evento === "atendente_audio").map((l) => l.resultado), ["sem_modelo"]);
    // Dois áudios seguidos: um aviso só.
    await chegar(await audioDoLead({ id: "AU2", jid: pn(ANA), ts: Math.min(relogio, Date.now()), nome: "Ana" }));
    assert.equal(aoDono().length, 1);
  });

  it("áudio de mais de 5 min, em formato que não é OGG/Opus ou com o motor que não carrega: avisa o dono e não responde", async () => {
    await cenario({ modo: "automatico" });
    await chegar(await audioDoLead({ id: "AU1", jid: pn(ANA), ts: Math.min(relogio, Date.now()), segundos: 600 }));
    assert.match(aoDono().at(-1)!.texto!, /longo/);
    relogio += 11 * 60_000;
    await chegar(await audioDoLead({ id: "AU2", jid: pn(ANA), ts: Math.min(relogio, Date.now()), formato: "outro" }));
    assert.match(aoDono().at(-1)!.texto!, /formato/);
    assert.equal(aoDono().length, 2);
    assert.equal(motor.chamadas.length, 0);
    assert.equal(turnosVistos().length, 0);
    assert.equal(aoLead().length, 0);
    await m!.fechar();
    m = undefined;
    await cenario({ modo: "automatico", carregarMotorFalha: true });
    await chegar(await audioDoLead({ id: "AU3", jid: pn(ANA), ts: Math.min(relogio, Date.now()) }));
    assert.match(aoDono().at(-1)!.texto!, /não consegui transcrever/i);
    assert.equal(aoLead().length, 0);
  });

  it("áudio de quem não está nos contatos e escreveu primeiro (opção ligada): com o modelo entra em rascunho; sem o modelo avisa e não marca", async () => {
    await cenario({ atenderDesconhecidos: true, marcadas: [] });
    await chegar(await audioDoLead({ id: "AU1", jid: pn(CAIO), ts: Math.min(relogio, Date.now()), nome: "Carlos" }));
    assert.equal(turnosVistos().length, 1);
    assert.match(aoDono()[0]!.texto!, /^\*Rascunho para Carlos\*/);
    assert.equal((await dadosDoAtendente()).conversas.find((c) => c.chave === pn(CAIO))?.automarcada, true);
    await m!.fechar();
    m = undefined;
    await cenario({ atenderDesconhecidos: true, marcadas: [], comModelo: false });
    await chegar(await audioDoLead({ id: "AU2", jid: pn(DUDA), ts: Math.min(relogio, Date.now()), nome: "Duda" }));
    assert.match(aoDono()[0]!.texto!, /modelo de transcrição/);
    assert.equal((await dadosDoAtendente()).conversas.length, 0, "sem o modelo, nem marcou");
    assert.equal((await estadoDoAtendente()).conversas_novas_hoje.total, 0);
  });
});

describe("J7: limite de conversas novas por dia", () => {
  it("a conversa nova acima do limite fica para o dono, com aviso (uma vez); as já atendidas seguem", async () => {
    await cenario({ marcadas: [ANA, BETO, CAIO], limiteNovasAtendidas: 2 });
    await chegar(lead("MODO:auto90 oi", "A1", pn(ANA), "Ana"));
    await chegar(lead("MODO:auto90 oi", "B1", pn(BETO), "Beto"));
    assert.equal(turnosVistos().length, 2);
    assert.equal(aoDono().length, 2, "os dois rascunhos");
    await chegar(lead("MODO:auto90 oi, posso falar?", "C1", pn(CAIO), "Caio"));
    assert.equal(turnosVistos().length, 2, "a terceira conversa nova não gasta turno");
    assert.equal(aoDono().length, 3, "o aviso");
    assert.match(aoDono()[2]!.texto!, /limite de 2 conversas novas/);
    assert.match(aoDono()[2]!.texto!, /Caio/);
    assert.match(aoDono()[2]!.texto!, /ficou para você/);
    assert.equal(aoLead(pn(CAIO)).length, 0);
    assert.ok(recusasDoAtendente().includes("limite_do_dia"));
    // A mesma pessoa de novo: continua para o dono, sem novo aviso.
    await chegar(lead("MODO:auto90 alô?", "C2", pn(CAIO), "Caio"));
    assert.equal(aoDono().length, 3);
    assert.equal(turnosVistos().length, 2);
    // A Ana, que já era atendida, segue atendida (não é conversa nova).
    await chegar(lead("MODO:auto90 e o preço?", "A2", pn(ANA), "Ana"));
    assert.equal(turnosVistos().length, 3);
    // O estado mostra.
    const est = await estadoDoAtendente();
    assert.deepEqual(est.conversas_novas_hoje, { total: 2, limite: 2 });
    const dados = await dadosDoAtendente();
    assert.equal(dados.conversas.find((c) => c.chave === pn(CAIO))?.atendida_em, undefined);
  });

  it("amanhã o limite volta e a conversa que ficou para o dono pode entrar", async () => {
    await cenario({ marcadas: [ANA, BETO], limiteNovasAtendidas: 1, inicio: Date.now() - 3 * DIA });
    await chegar(lead("MODO:auto90 oi", "A1", pn(ANA), "Ana"));
    await chegar(lead("MODO:auto90 oi", "B1", pn(BETO), "Beto"));
    assert.equal(turnosVistos().length, 1);
    relogio += DIA;
    await chegar(lead("MODO:auto90 oi de novo", "B2", pn(BETO), "Beto"));
    assert.equal(turnosVistos().length, 2, "dia novo, conversa nova de novo");
    assert.deepEqual((await estadoDoAtendente()).conversas_novas_hoje, { total: 1, limite: 1 });
    // E o aviso do limite também volta no dia seguinte.
    await chegar(lead("MODO:auto90 oi", "A2", pn(ANA), "Ana"));
    assert.equal(turnosVistos().length, 3, "a Ana já era atendida");
  });

  it("vale também para quem não está nos contatos (opção ligada): acima do limite não é marcado, e o dono é avisado", async () => {
    await cenario({ atenderDesconhecidos: true, marcadas: [], limiteNovasAtendidas: 1 });
    await chegar(lead("MODO:auto90 oi", "U1", pn(CAIO), "Carlos"));
    await chegar(lead("MODO:auto90 oi", "U2", pn(DUDA), "Duda"));
    assert.equal(turnosVistos().length, 1);
    assert.deepEqual((await dadosDoAtendente()).conversas.map((c) => c.chave), [pn(CAIO)]);
    assert.match(aoDono().at(-1)!.texto!, /limite de 1 conversas? novas?/);
    assert.match(aoDono().at(-1)!.texto!, /Duda/);
  });

  it("limite 0: nenhuma conversa nova é atendida", async () => {
    await cenario({ limiteNovasAtendidas: 0 });
    await chegar(lead("MODO:auto90 oi", "A1", pn(ANA), "Ana"));
    assert.equal(turnosVistos().length, 0);
    assert.match(aoDono().at(-1)!.texto!, /ficou para você/);
  });
});

describe("J7: espaçamento dos envios a terceiros", () => {
  it("o intervalo mínimo padrão é de poucos segundos (delegada: 8 s)", () => {
    assert.equal(INTERVALO_MINIMO_ENTRE_ENVIOS_A_TERCEIROS_MS, 8_000);
  });

  it("respostas acumuladas (o Mac acordou) saem espaçadas: nunca duas a menos do intervalo, com relógio falso", async () => {
    const esperas: number[] = [];
    await cenario({
      modo: "automatico",
      marcadas: [ANA, BETO, CAIO],
      envioALeads: {
        intervaloMs: 8_000,
        esperar: async (ms) => {
          esperas.push(ms);
          relogio += ms;
        },
      },
    });
    await chegar(lead("MODO:auto90 oi", "A1", pn(ANA), "Ana"), lead("MODO:auto90 oi", "B1", pn(BETO), "Beto"), lead("MODO:auto90 oi", "C1", pn(CAIO), "Caio"));
    assert.equal(aoLead(pn(ANA)).length + aoLead(pn(BETO)).length + aoLead(pn(CAIO)).length, 3, "as três saíram");
    assert.deepEqual(esperas, [8_000, 8_000], "a primeira sai sem espera; as outras esperam o intervalo");
  });

  it("passado o intervalo, não espera nada; o '1' do dono também respeita o intervalo", async () => {
    const esperas: number[] = [];
    await cenario({
      modo: "automatico",
      marcadas: [ANA, BETO],
      envioALeads: {
        intervaloMs: 8_000,
        esperar: async (ms) => {
          esperas.push(ms);
          relogio += ms;
        },
      },
    });
    await chegar(lead("MODO:auto90 oi", "A1", pn(ANA), "Ana"));
    relogio += 20_000;
    await chegar(lead("MODO:auto90 oi", "B1", pn(BETO), "Beto"));
    assert.deepEqual(esperas, [], "20 s depois, sem espera");
    // Em rascunho, o "1" do dono logo em seguida a outro envio espera o que falta.
    (await m!.ctx.nucleo()).banco.mudarAtendenteDoRobo((d) => {
      d.conversas.find((c) => c.chave === pn(BETO))!.modo = "rascunho";
    });
    await chegar(lead("MODO:auto90 e o prazo?", "B2", pn(BETO), "Beto"));
    await chegar(dono("1", "D1"));
    assert.deepEqual(esperas, [8_000], "o 1 saiu logo depois do envio anterior: esperou");
  });
});

describe("J7: alerta de restrição da conta transforma tudo em rascunho", () => {
  for (const travar of [true, false]) {
    it(`com o alerta de restrição (${travar ? "envio travado" : "só o alerta"}), o automático com certeza 99 vira rascunho com a nota`, async () => {
      await cenario({ modo: "automatico" });
      const { banco } = await m!.ctx.nucleo();
      banco.registrarAlerta({ tipo: "restricao", em: relogio, codigo: 403 }, travar);
      await chegar(lead("MODO:auto99 oi, quanto custa?", "A1", pn(ANA), "Ana"));
      assert.equal(turnosVistos().length, 1);
      assert.equal(aoLead().length, 0, "nada sai sozinho");
      assert.equal(aoDono().length, 1);
      assert.match(aoDono()[0]!.texto!, /restrição/);
      assert.equal((await abertos()).length, 1);
    });
  }

  it("outro tipo de alerta (versão velha) não muda o automático", async () => {
    await cenario({ modo: "automatico" });
    (await m!.ctx.nucleo()).banco.registrarAlerta({ tipo: "versao_velha", em: relogio }, false);
    await chegar(lead("MODO:auto99 oi", "A1", pn(ANA), "Ana"));
    assert.equal(aoLead().length, 1);
  });
});

describe("estado do atendente", () => {
  it("mostra conversas atendidas com o modo e a pausa, rascunhos abertos, conversas novas de hoje e a opção de desconhecidos", async () => {
    await cenario({ marcadas: [ANA, BETO], limiteNovasAtendidas: 7, atenderDesconhecidos: true });
    (await m!.ctx.nucleo()).banco.mudarAtendenteDoRobo((d) => {
      const beto = d.conversas.find((c) => c.chave === pn(BETO))!;
      beto.modo = "automatico";
      beto.pausada = true;
    });
    await chegar(lead("MODO:auto90 oi", "A1", pn(ANA), "Ana"));
    const est = await estadoDoAtendente();
    assert.deepEqual(est.conversas_atendidas.map((c: { modo: string; pausada: boolean }) => [c.modo, c.pausada]), [
      ["rascunho", false],
      ["automatico", true],
    ]);
    assert.equal(est.rascunhos_abertos.length, 1);
    assert.deepEqual(est.conversas_novas_hoje, { total: 1, limite: 7 });
    assert.equal(est.atender_desconhecidos, true);
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const lista = await chamarCru(cliente, "wa_atender", {});
      assert.ok(!lista.isError);
    } finally {
      await fechar();
    }
  });
});
