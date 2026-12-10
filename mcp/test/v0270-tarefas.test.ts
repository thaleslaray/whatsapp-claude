// 0.27.0, ticket 05: as esperas longas como tarefa (extensão io.modelcontextprotocol/tasks, era de 2026).
// Cliente cru que fala o fio como a aba Code falou na prova do ticket 01 (declara tarefas no pedido, cria a tarefa e
// consulta com tasks/get até o resultado chegar dentro da consulta). Socket falso da Baileys, motor e decodificador de
// transcrição falsos, mídia falsa cifrada como o WhatsApp cifra: nada de rede.

import assert from "node:assert/strict";
import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { getMediaKeys, type WAMessage } from "@whiskeysockets/baileys";
import { chamarPeloCanal, chaveDoCanal } from "../src/canal.ts";
import type { ModeloEsperado } from "../src/modelo.ts";
import type { DecodificarAudio, MotorDeTranscricao, OpcoesDaTranscricao } from "../src/transcricao.ts";
import {
  acompanharTarefa,
  ANA,
  assentar,
  CHAVE_TESTE,
  chamarCru,
  conectar,
  conectarCliente,
  conectarClienteCru,
  GRUPO,
  montar,
  pn,
  type ClienteCru,
  type Montagem,
  type OpcoesMontagem,
} from "./ajuda.ts";
import { msg } from "./socket-falso.ts";

const montagens: Montagem[] = [];
const fechamentos: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const f of fechamentos.splice(0).reverse()) await f();
  for (const mm of montagens.splice(0).reverse()) await mm.fechar();
});

// ---- motor, decodificador e mídia falsos (como no v070-transcricao) ----
const CONTEUDO_DO_MODELO = Buffer.from("modelo-de-teste-".repeat(64));
const MODELO_DE_TESTE: ModeloEsperado = {
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/modelo-de-teste.bin",
  sha256: createHash("sha256").update(CONTEUDO_DO_MODELO).digest("hex"),
  tamanho: CONTEUDO_DO_MODELO.length,
  nome: "modelo-de-teste.bin",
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
  chamadas = 0;
  segurar: Promise<void> | undefined;
  falhar: string | undefined;
  texto = "E aí, Juliana, tudo certo? Falei com o Rodrigo sobre o orçamento.";
  async transcrever(_pcm: Int16Array, opcoes: OpcoesDaTranscricao): Promise<string> {
    this.chamadas++;
    opcoes.onProgress?.(40);
    if (this.segurar) await this.segurar;
    if (this.falhar) throw new Error(this.falhar);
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

class CdnFalsa {
  readonly arquivos = new Map<string, Buffer>();
  buscar = async (entrada: string | URL | Request): Promise<Response> => {
    const a = this.arquivos.get(new URL(String(entrada)).pathname);
    return a ? new Response(new Uint8Array(a), { status: 200 }) : new Response("nao", { status: 404 });
  };
}

async function mensagemDeAudio(cdn: CdnFalsa, id: string, segundos = 12): Promise<WAMessage> {
  const plano = oggFalso(segundos);
  const c = await cifrar(plano);
  const caminho = `/v/t62.7117-24/${id}.enc?ccb=11-4`;
  cdn.arquivos.set(new URL(`https://mmg.whatsapp.net${caminho}`).pathname, c.arquivo);
  return msg({
    jid: pn(ANA),
    id,
    nome: "Ana",
    message: {
      audioMessage: {
        mimetype: "audio/ogg; codecs=opus",
        mediaKey: c.mediaKey,
        directPath: caminho,
        url: `https://mmg.whatsapp.net${caminho}&mms3=true`,
        fileSha256: c.fileSha256,
        fileEncSha256: c.fileEncSha256,
        fileLength: plano.length,
        seconds: segundos,
        ptt: true,
      },
    },
  });
}

/** Dono conectado, com o "modelo" de teste e um áudio da Ana (A1). */
async function comAudio(o: OpcoesMontagem & { comModelo?: boolean } = {}) {
  const cdn = new CdnFalsa();
  const motor = new MotorFalso();
  const m = await montar({
    ...o,
    buscarMidia: cdn.buscar,
    modeloEsperado: MODELO_DE_TESTE,
    decodificarAudio: decodificarFalso,
    carregarMotor: async () => motor,
    esperaDaTranscricaoMs: o.esperaDaTranscricaoMs ?? 50,
  });
  montagens.push(m);
  if (o.comModelo ?? true) {
    mkdirSync(join(m.config.dirDados, "modelos"), { recursive: true });
    writeFileSync(join(m.config.dirDados, "modelos", MODELO_DE_TESTE.nome), CONTEUDO_DO_MODELO);
  }
  const s = await conectar(m, { grupos: { [GRUPO]: { id: GRUPO, subject: "Família", size: 5, participants: [] } } });
  await assentar(m);
  s.mensagens([msg({ jid: pn(ANA), id: "T1", texto: "oi", nome: "Ana" })]);
  s.mensagens([await mensagemDeAudio(cdn, "A1")]);
  await assentar(m);
  return { m, s, motor };
}

async function cru(m: Montagem, opcoes: Parameters<typeof conectarClienteCru>[1] = {}): Promise<ClienteCru> {
  const c = await conectarClienteCru(m.ctx, opcoes);
  fechamentos.push(() => c.fechar());
  return c;
}

const chamarFerramenta = (c: ClienteCru, name: string, args: Record<string, unknown>) => c.pedir("tools/call", { name, arguments: args });

describe("tarefas: wa_transcrever num app com tarefas", () => {
  it("cria a tarefa, o app consulta e recebe o resultado pronto dentro da consulta, com o progresso enquanto anda", async () => {
    const { m, motor } = await comAudio();
    let soltar!: () => void;
    motor.segurar = new Promise<void>((pronto) => (soltar = pronto));
    const c = await cru(m);
    const criada = await chamarFerramenta(c, "wa_transcrever", { conversa: ANA, mensagem: "A1" });
    // O fio igual ao do laboratório: resultType "task", a visão dentro de `task` e solta, sem `content`.
    assert.equal(criada.resultType, "task", JSON.stringify(criada));
    assert.equal(criada.content, undefined, "a resposta de tarefa criada sai sem content");
    const task = criada.task as Record<string, unknown>;
    assert.equal(typeof task.taskId, "string");
    assert.equal(criada.taskId, task.taskId);
    assert.equal(task.status, "working");
    assert.equal(task.pollInterval, 2000);
    assert.equal(task.pollIntervalMs, 2000);
    // Enquanto anda, a consulta traz o andamento da transcrição.
    const andando = await c.pedir("tasks/get", { taskId: task.taskId });
    assert.equal(andando.status, "working");
    assert.equal(andando.result, undefined);
    assert.match(String(andando.statusMessage), /40%/);
    soltar();
    const consultas = await acompanharTarefa(c, String(task.taskId));
    const fim = consultas.at(-1)!;
    assert.equal(fim.status, "completed");
    assert.equal(fim.resultType, "complete");
    const result = fim.result as { structuredContent?: Record<string, unknown>; isError?: boolean };
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent?.situacao, "pronta");
    assert.match(String((result.structuredContent?.conteudo_de_terceiros as Record<string, unknown>).transcricao), /Juliana/);
    assert.equal(motor.chamadas, 1);
  });
});

describe("tarefas: o que não muda e as proteções (wa_transcrever)", () => {
  it("app sem tarefas (2026 sem a extensão, ou 2025): o comportamento de hoje, \"em andamento, chame de novo\"", async () => {
    const { m, motor } = await comAudio();
    motor.segurar = new Promise<void>(() => {});
    const semTarefa = await cru(m, { tarefas: false });
    const r = await chamarFerramenta(semTarefa, "wa_transcrever", { conversa: ANA, mensagem: "A1" });
    assert.equal(r.resultType, "complete");
    assert.equal((r.structuredContent as Record<string, unknown>).situacao, "em_andamento");
    assert.match(String((r.structuredContent as Record<string, unknown>).para_o_claude), /chame wa_transcrever de novo/);
    const { cliente: antigo, fechar } = await conectarCliente(m.ctx, { moderno: false });
    fechamentos.push(fechar);
    const r2 = await chamarCru(antigo, "wa_transcrever", { conversa: ANA, mensagem: "A1" });
    assert.equal(r2.structuredContent?.situacao, "em_andamento");
    assert.equal(m.ctx.tarefas.andando, 0, "nenhuma tarefa criada");
  });

  it("uma segunda chamada igual enquanto a primeira anda devolve a MESMA tarefa e não conta de novo no limite", async () => {
    const { m, motor } = await comAudio();
    let soltar!: () => void;
    motor.segurar = new Promise<void>((pronto) => (soltar = pronto));
    const c = await cru(m);
    const a = await chamarFerramenta(c, "wa_transcrever", { conversa: ANA, mensagem: "A1" });
    const b = await chamarFerramenta(c, "wa_transcrever", { conversa: ANA, mensagem: "A1" });
    assert.equal(b.resultType, "task");
    assert.equal(b.taskId, a.taskId, "a mesma tarefa");
    const { banco } = await m.ctx.nucleo();
    assert.equal(banco.contagemDoDia("aberturas", Date.now()), 1, "a cota foi contada uma vez");
    soltar();
    const fim = (await acompanharTarefa(c, String(a.taskId))).at(-1)!;
    assert.equal((fim.result as { structuredContent: Record<string, unknown> }).structuredContent.situacao, "pronta");
    assert.equal(motor.chamadas, 1);
  });

  it("a transcrição que falha termina a tarefa com erro claro (nada fica pendurado)", async () => {
    const { m, motor } = await comAudio();
    motor.falhar = "o motor caiu";
    const c = await cru(m);
    const criada = await chamarFerramenta(c, "wa_transcrever", { conversa: ANA, mensagem: "A1" });
    assert.equal(criada.resultType, "task");
    const fim = (await acompanharTarefa(c, String(criada.taskId))).at(-1)!;
    assert.equal(fim.status, "completed");
    const result = fim.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    assert.equal(result.isError, true);
    assert.match(String(result.structuredContent.erro), /A transcrição falhou: o motor caiu/);
    assert.equal(fim.statusMessage, "terminou com erro");
  });

  it("a conversa bloqueada no meio termina a tarefa com erro claro, sem o texto", async () => {
    const { m, motor } = await comAudio();
    let soltar!: () => void;
    motor.segurar = new Promise<void>((pronto) => (soltar = pronto));
    const c = await cru(m);
    const criada = await chamarFerramenta(c, "wa_transcrever", { conversa: ANA, mensagem: "A1" });
    const { cliente, fechar } = await conectarCliente(m.ctx);
    fechamentos.push(fechar);
    const bloqueio = await chamarCru(cliente, "wa_bloquear_conversas", { bloquear: [ANA] });
    assert.equal(bloqueio.isError, undefined, JSON.stringify(bloqueio));
    soltar();
    const fim = (await acompanharTarefa(c, String(criada.taskId))).at(-1)!;
    const result = fim.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    assert.equal(result.isError, true);
    assert.match(String(result.structuredContent.erro), /saiu do que o Claude pode ler/);
    assert.ok(!JSON.stringify(fim).includes("Juliana"), "o texto não vai");
  });

  it("passou do prazo: a tarefa termina com a frase do prazo, e o trabalho segue para a próxima chamada", async () => {
    const { m, motor } = await comAudio({ tarefas: { prazos: { transcricao: 80 } } });
    let soltar!: () => void;
    motor.segurar = new Promise<void>((pronto) => (soltar = pronto));
    const c = await cru(m);
    const criada = await chamarFerramenta(c, "wa_transcrever", { conversa: ANA, mensagem: "A1" });
    const fim = (await acompanharTarefa(c, String(criada.taskId))).at(-1)!;
    assert.equal(fim.status, "completed");
    assert.equal(fim.statusMessage, "passou do prazo");
    assert.match(String((fim.result as { structuredContent: Record<string, unknown> }).structuredContent.erro), /passou do prazo da tarefa/);
    soltar();
    await new Promise((pronto) => setTimeout(pronto, 20));
    const depois = await chamarFerramenta(c, "wa_transcrever", { conversa: ANA, mensagem: "A1" });
    assert.equal(depois.resultType, "complete", "pronta: responde na hora, sem tarefa");
    assert.equal((depois.structuredContent as Record<string, unknown>).situacao, "pronta");
    assert.equal(motor.chamadas, 1);
  });

  it("sem o modelo: o cartão (ou formulário) do modelo de hoje, sem tarefa; transcrição já guardada: na hora", async () => {
    const { m } = await comAudio({ comModelo: false });
    const c = await cru(m);
    const r = await chamarFerramenta(c, "wa_transcrever", { conversa: ANA, mensagem: "A1" });
    assert.notEqual(r.resultType, "task", "o pedido do modelo não vira tarefa");
    assert.equal(m.ctx.tarefas.andando, 0);
  });

  it("tarefa desconhecida: erro de parâmetro, como no laboratório", async () => {
    const { m } = await comAudio();
    const c = await cru(m);
    await assert.rejects(c.pedir("tasks/get", { taskId: "nao-existe" }), /Tarefa desconhecida/);
  });
});

/** Dono conectado com a Ana e a ressincronização da agenda ligada no socket falso (o "celular" decide o que faz). */
async function comAgenda(aoRessincronizar: () => Promise<void>, o: OpcoesMontagem = {}) {
  const m = await montar({ esperaDosContatosMs: 50, ...o });
  montagens.push(m);
  const s = await conectar(m);
  s.mensagens([msg({ jid: pn(ANA), id: "T1", texto: "oi", nome: "Ana" })]);
  await assentar(m);
  s.ligarRessincronizacao(aoRessincronizar);
  return { m, s };
}

describe("tarefas: wa_atualizar_contatos num app com tarefas", () => {
  it("vira tarefa e espera a agenda além dos 20 s de hoje; o resultado chega pronto, e o freio de 10 min continua", async () => {
    let soltar!: () => void;
    const { m } = await comAgenda(() => new Promise<void>((pronto) => (soltar = pronto)), { tarefas: { esperas: { contatos: 5_000 } } });
    const c = await cru(m);
    const criada = await chamarFerramenta(c, "wa_atualizar_contatos", {});
    assert.equal(criada.resultType, "task", JSON.stringify(criada));
    // Passou a espera de hoje (50 ms aqui) e a tarefa continua andando.
    await new Promise((pronto) => setTimeout(pronto, 120));
    const andando = await c.pedir("tasks/get", { taskId: criada.taskId });
    assert.equal(andando.status, "working");
    assert.match(String(andando.statusMessage), /agenda/);
    // A segunda chamada igual: a mesma tarefa (nem o freio a recusa, nem conta de novo).
    const de_novo = await chamarFerramenta(c, "wa_atualizar_contatos", {});
    assert.equal(de_novo.taskId, criada.taskId);
    soltar();
    const fim = (await acompanharTarefa(c, String(criada.taskId))).at(-1)!;
    const result = fim.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    assert.equal(result.isError, undefined, JSON.stringify(result));
    assert.equal(result.structuredContent.terminou, true);
    assert.equal(result.structuredContent.pedidos_da_agenda_hoje, 1);
    // Depois de pronta, o freio de 10 min vale como sempre (recusa na hora, sem tarefa).
    const freio = await chamarFerramenta(c, "wa_atualizar_contatos", {});
    assert.equal(freio.resultType, "complete");
    assert.equal(freio.isError, true);
    assert.match(JSON.stringify(freio.structuredContent), /espere 10 min/);
  });

  it("desconectou no meio: a tarefa termina com erro claro", async () => {
    let cair!: () => void;
    const { m, s } = await comAgenda(() => new Promise<void>((_ok, falha) => (cair = () => falha(new Error("conexão fechada")))), { tarefas: { esperas: { contatos: 5_000 } } });
    const c = await cru(m);
    const criada = await chamarFerramenta(c, "wa_atualizar_contatos", {});
    assert.equal(criada.resultType, "task");
    s.fechar(428);
    await assentar(m);
    cair();
    const fim = (await acompanharTarefa(c, String(criada.taskId))).at(-1)!;
    const result = fim.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    assert.equal(result.isError, true, JSON.stringify(result));
    assert.match(String(result.structuredContent.erro), /desconectou/);
  });
});

/** Dono conectado com a Ana (uma mensagem guardada). `responder(p)` é o "celular": devolve as mensagens antigas quando quiser. */
async function comHistorico(o: OpcoesMontagem = {}) {
  const m = await montar({ esperaDoHistoricoMs: 30, ...o });
  montagens.push(m);
  const s = await conectar(m, { grupos: { [GRUPO]: { id: GRUPO, subject: "Família", size: 5, participants: [] } } });
  await assentar(m);
  const ts = Math.floor((Date.now() - 60_000) / 1000) * 1000;
  s.mensagens([msg({ jid: pn(ANA), id: "ANCORA", texto: "oi ana", nome: "Ana", ts })]);
  await assentar(m);
  let n = 0;
  const responder = (p: { id: string; quantidade: number; ts: number }, quantas = p.quantidade) =>
    s.historicoSobDemanda(
      Array.from({ length: quantas }, (_, i) => msg({ jid: pn(ANA), id: `VELHA-${++n}`, texto: `velha ${n}`, ts: p.ts - (i + 1) * 60_000 })),
      { sessao: p.id },
    );
  return { m, s, responder };
}

describe("tarefas: wa_buscar_historico num app com tarefas", () => {
  it("avulso: o celular que responde depois dos 20 s de hoje ainda chega, pela tarefa; a segunda chamada igual não bate no freio", async () => {
    const { m, s, responder } = await comHistorico({ tarefas: { esperas: { historico: 5_000 } } });
    let pedido: { id: string; quantidade: number; ts: number } | undefined;
    s.aoPedirHistorico = (p) => (pedido = p);
    const c = await cru(m);
    const criada = await chamarFerramenta(c, "wa_buscar_historico", { conversa: ANA, quantidade: 3 });
    assert.equal(criada.resultType, "task", JSON.stringify(criada));
    await new Promise((pronto) => setTimeout(pronto, 80)); // passou a espera de hoje (30 ms aqui)
    const igual = await chamarFerramenta(c, "wa_buscar_historico", { conversa: ANA, quantidade: 3 });
    assert.equal(igual.taskId, criada.taskId, "a mesma tarefa, sem o freio de 30 s nem outro pedido do dia");
    assert.ok(pedido, "o pedido saiu");
    responder(pedido!);
    const fim = (await acompanharTarefa(c, String(criada.taskId))).at(-1)!;
    const result = fim.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    assert.equal(result.isError, undefined, JSON.stringify(result));
    assert.equal(result.structuredContent.chegou, true);
    assert.equal(result.structuredContent.novas, 3);
    assert.equal(result.structuredContent.pedidos_de_historico_hoje, 1, "um pedido do dia");
    // O freio de 30 s continua valendo para uma chamada nova (recusa na hora, sem tarefa).
    const freio = await chamarFerramenta(c, "wa_buscar_historico", { conversa: ANA, quantidade: 3 });
    assert.equal(freio.isError, true);
    assert.match(JSON.stringify(freio.structuredContent), /espere 30 s/);
  });

  it("avulso: a conversa bloqueada no meio termina a tarefa com erro claro", async () => {
    const { m, s, responder } = await comHistorico({ tarefas: { esperas: { historico: 5_000 } } });
    let pedido: { id: string; quantidade: number; ts: number } | undefined;
    let pediu!: () => void;
    const saiu = new Promise<void>((pronto) => (pediu = pronto));
    s.aoPedirHistorico = (p) => {
      pedido = p;
      pediu();
    };
    const c = await cru(m);
    const criada = await chamarFerramenta(c, "wa_buscar_historico", { conversa: ANA, quantidade: 3 });
    assert.equal(criada.resultType, "task");
    await saiu;
    const { cliente, fechar } = await conectarCliente(m.ctx);
    fechamentos.push(fechar);
    await chamarCru(cliente, "wa_bloquear_conversas", { bloquear: [ANA] });
    responder(pedido!);
    const fim = (await acompanharTarefa(c, String(criada.taskId))).at(-1)!;
    const result = fim.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    assert.equal(result.isError, true, JSON.stringify(result));
    assert.match(String(result.structuredContent.erro), /saiu do que o Claude pode ler/);
  });

  it("ate_total: vira tarefa e o resultado final (parou_porque) chega quando o trabalho para", async () => {
    const { m, s, responder } = await comHistorico();
    let pedido: { id: string; quantidade: number; ts: number } | undefined;
    s.aoPedirHistorico = (p) => (pedido = p);
    const c = await cru(m);
    const criada = await chamarFerramenta(c, "wa_buscar_historico", { conversa: ANA, quantidade: 2, ate_total: 3 });
    assert.equal(criada.resultType, "task", JSON.stringify(criada));
    const andando = await c.pedir("tasks/get", { taskId: criada.taskId });
    assert.equal(andando.status, "working");
    assert.match(String(andando.statusMessage), /guardada\(s\) de 3/);
    await new Promise((pronto) => setTimeout(pronto, 10));
    responder(pedido!);
    const fim = (await acompanharTarefa(c, String(criada.taskId))).at(-1)!;
    const result = fim.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    assert.equal(result.isError, undefined, JSON.stringify(result));
    assert.equal(result.structuredContent.situacao, "terminado");
    assert.equal(result.structuredContent.parou_porque, "alvo_atingido");
    assert.equal(result.structuredContent.guardadas_agora, 3);
    // O resultado foi entregue uma vez: a próxima chamada começa outro trabalho (que aqui já sai pronto).
    assert.equal(m.ctx.historicoEmLote.andandoEm(pn(ANA)), false);
  });

  it("ate_total: a conversa bloqueada no meio termina a tarefa com erro claro, com o progresso junto", async () => {
    const { m, s } = await comHistorico();
    let pediu!: () => void;
    const saiu = new Promise<void>((pronto) => (pediu = pronto));
    s.aoPedirHistorico = () => pediu();
    const c = await cru(m);
    const criada = await chamarFerramenta(c, "wa_buscar_historico", { conversa: ANA, quantidade: 2, ate_total: 50 });
    assert.equal(criada.resultType, "task");
    await saiu;
    const { cliente, fechar } = await conectarCliente(m.ctx);
    fechamentos.push(fechar);
    await chamarCru(cliente, "wa_bloquear_conversas", { bloquear: [ANA] });
    const fim = (await acompanharTarefa(c, String(criada.taskId))).at(-1)!;
    const result = fim.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    assert.equal(result.isError, true, JSON.stringify(result));
    assert.equal(result.structuredContent.parou_porque, "conversa_saiu");
    assert.match(String(result.structuredContent.erro), /parou antes do fim: a conversa saiu/);
  });
});

/** Uma cópia leitora na pasta do dono (como a aba Code quando a conversa comum pegou a conexão). */
async function leitorDe(dono: Montagem, o: OpcoesMontagem = {}) {
  const leitor = await montar({ dir: dono.dir, pareada: false, ...o });
  montagens.push(leitor);
  await leitor.ctx.partida();
  assert.equal(leitor.ctx.papel, "leitor");
  return leitor;
}

describe("tarefas pela cópia leitora", () => {
  it("a tarefa é criada e vive no dono; cada tasks/get da leitora vai ao dono pelo canal, e o resultado chega", async () => {
    const { m: dono, motor } = await comAudio();
    let soltar!: () => void;
    motor.segurar = new Promise<void>((pronto) => (soltar = pronto));
    const leitor = await leitorDe(dono);
    const c = await cru(leitor);
    const criada = await chamarFerramenta(c, "wa_transcrever", { conversa: ANA, mensagem: "A1" });
    assert.equal(criada.resultType, "task", JSON.stringify(criada));
    assert.equal(criada.content, undefined);
    assert.equal(dono.ctx.tarefas.andando, 1, "a tarefa anda no dono");
    assert.equal(leitor.ctx.tarefas.andando, 0, "a leitora não executa nada");
    const andando = await c.pedir("tasks/get", { taskId: criada.taskId });
    assert.equal(andando.status, "working");
    assert.match(String(andando.statusMessage), /40%/, "o andamento vem do dono");
    soltar();
    const fim = (await acompanharTarefa(c, String(criada.taskId))).at(-1)!;
    assert.equal(fim.status, "completed");
    const result = fim.result as { structuredContent: Record<string, unknown> };
    assert.equal(result.structuredContent.situacao, "pronta");
    assert.ok(readFileSync(dono.caminhoRegistro, "utf8").includes('"chamada_pelo_canal"'));
  });

  it("a capacidade que vale é a do cliente da cópia leitora: sem tarefas nele, o \"em andamento\" de hoje", async () => {
    const { m: dono, motor } = await comAudio();
    motor.segurar = new Promise<void>(() => {});
    const leitor = await leitorDe(dono);
    const c = await cru(leitor, { tarefas: false });
    const r = await chamarFerramenta(c, "wa_transcrever", { conversa: ANA, mensagem: "A1" });
    assert.equal(r.resultType, "complete");
    assert.equal((r.structuredContent as Record<string, unknown>).situacao, "em_andamento");
    assert.equal(dono.ctx.tarefas.andando, 0);
  });

  it("o dono some no meio: a leitora termina a tarefa com erro claro, em vez de deixá-la trabalhando", async () => {
    const { m: dono, motor } = await comAudio();
    motor.segurar = new Promise<void>(() => {});
    const leitor = await leitorDe(dono, { tarefas: { semDonoMs: 50 } });
    const c = await cru(leitor);
    const criada = await chamarFerramenta(c, "wa_transcrever", { conversa: ANA, mensagem: "A1" });
    assert.equal(criada.resultType, "task");
    await dono.ctx.encerrar();
    const fim = (await acompanharTarefa(c, String(criada.taskId), { intervaloMs: 20 })).at(-1)!;
    assert.equal(fim.status, "completed");
    const result = fim.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    assert.equal(result.isError, true);
    assert.match(String(result.structuredContent.erro), /outra sessão do Claude/);
  });

  it("pelo canal: a consulta de uma tarefa que o dono não tem volta \"desconhecida\", e o formato da consulta é conferido", async () => {
    const { m: dono } = await comAudio();
    const leitor = await leitorDe(dono);
    assert.equal(await leitor.ctx.consultarTarefaNoDono("tasks/get", "nao-existe"), "desconhecida");
    const c = await cru(leitor);
    await assert.rejects(c.pedir("tasks/get", { taskId: "nao-existe" }), /Tarefa desconhecida/, "a leitora só pergunta das que ela repassou");
    // Um formato que não é o da consulta (outro método, id grande demais) não passa: vira pedido de ferramenta, e não há.
    const endereco = (JSON.parse(readFileSync(join(dono.config.dirDados, "conexao.lock"), "utf8")) as { canal: string }).canal;
    const chave = chaveDoCanal(Buffer.from(CHAVE_TESTE, "hex"));
    for (const tarefa of [{ metodo: "tasks/list", taskId: "x" }, { metodo: "tasks/get", taskId: "x".repeat(101) }]) {
      const r = await chamarPeloCanal({ endereco, chave, pedido: { ferramenta: "tasks/get", argumentos: {}, temTela: false, tarefa: tarefa as never } });
      assert.equal(r.isError, true, JSON.stringify(r));
      assert.match(JSON.stringify(r.structuredContent), /Ferramenta desconhecida/);
    }
  });
});

describe("tarefas: o anúncio da extensão", () => {
  it("a era de 2026 declara a extensão de tarefas (como o laboratório); a de 2025 não declara nada de tarefas", async () => {
    const m = await montar({ pareada: false });
    montagens.push(m);
    const c = await cru(m);
    const d = await c.pedir("server/discover", {});
    const caps = d.capabilities as { extensions?: Record<string, unknown>; tools?: unknown };
    assert.deepEqual(caps.extensions?.["io.modelcontextprotocol/tasks"], {});
    assert.ok(caps.tools, "as ferramentas continuam declaradas");
    const { cliente, fechar } = await conectarCliente(m.ctx, { moderno: false });
    fechamentos.push(fechar);
    const antigas = cliente.getServerCapabilities() as Record<string, unknown> & { extensions?: Record<string, unknown> };
    assert.equal(antigas.tasks, undefined);
    assert.equal(antigas.extensions?.["io.modelcontextprotocol/tasks"], undefined);
  });
});
