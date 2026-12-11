// 0.21.0: reações, edição e exclusão por outras pessoas, recibos (individual com hora; grupo só a contagem),
// ligações (só anota, nunca rejeita), entradas e saídas dos grupos escolhidos, enquete com cartão, alerta de restrição
// (trava o envio) e pareamento por código. Socket falso: nada conecta ao WhatsApp.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { proto } from "@whiskeysockets/baileys";
import { ANA, assentar, BETO, chamar, chamarCru, clicar, conectar, conectarCliente, DONO, formularioDe, GRUPO, ligarEnvio, montar, OUTRO_GRUPO, pn, textoDe, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";
import { abrirVoto, hashDaOpcao, resultadoDaEnquete, situacaoDaLigacao } from "../src/eventos.ts";

const P = proto.Message.ProtocolMessage.Type;
type Cliente = Awaited<ReturnType<typeof conectarCliente>>["cliente"];
type Obj = Record<string, unknown>;

let m: Montagem | undefined;
let fecharCliente: (() => Promise<void>) | undefined;
afterEach(async () => {
  await fecharCliente?.();
  fecharCliente = undefined;
  await m?.fechar();
  m = undefined;
});

async function cenario(opcoes: { limiteDiario?: number } = {}): Promise<{ c: Cliente; s: SocketFalso }> {
  m = await montar(opcoes);
  const s = await conectar(m);
  const { cliente, fechar } = await conectarCliente(m.ctx);
  fecharCliente = fechar;
  return { c: cliente, s };
}

const mensagensDe = async (c: Cliente, conversa: string): Promise<Obj[]> => (await chamar(c, "wa_ler_conversa", { conversa })).mensagens as Obj[];
const reacao = (alvo: { id: string; fromMe: boolean; jid: string }, emoji: string, de: { jid: string; deMim?: boolean; participante?: string; id?: string }) =>
  msg({ jid: de.jid, deMim: de.deMim ?? false, ...(de.participante ? { participante: de.participante } : {}), ...(de.id ? { id: de.id } : {}), message: { reactionMessage: { key: { remoteJid: alvo.jid, fromMe: alvo.fromMe, id: alvo.id }, text: emoji, senderTimestampMs: Date.now() } } });

describe("0.21.0: reações", () => {
  it("guarda a reação da pessoa na mensagem alvo, troca e tira; conta como encerramento na lista", async () => {
    const { c, s } = await cenario();
    s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "oi", nome: "Ana" }), msg({ jid: pn(ANA), id: "M1", deMim: true, texto: "chego às 8" })]);
    await assentar(m!);
    s.mensagens([reacao({ id: "M1", fromMe: false, jid: pn(ANA) }, "👍", { jid: pn(ANA) })]);
    await assentar(m!);
    let minha = (await mensagensDe(c, pn(ANA))).find((x) => x.id === "M1")!;
    assert.equal(minha.reacoes, 1);
    assert.deepEqual(((minha.conteudo_de_terceiros as Obj).reacoes as Obj[]).map((r) => r.emoji), ["👍"]);
    // Reação não vira mensagem nova.
    assert.equal((await mensagensDe(c, pn(ANA))).length, 2);
    const lista = (await chamar(c, "wa_listar_conversas")).conversas as Obj[];
    assert.equal(lista[0]!.encerramento_provavel, true);
    // Trocar mantém uma por pessoa; emoji vazio tira.
    s.emitir("messages.reaction", [{ key: { remoteJid: pn(ANA), fromMe: true, id: "M1" }, reaction: { key: { remoteJid: pn(ANA), fromMe: false, id: "R2" }, text: "❤️" } }]);
    await assentar(m!);
    minha = (await mensagensDe(c, pn(ANA))).find((x) => x.id === "M1")!;
    assert.deepEqual(((minha.conteudo_de_terceiros as Obj).reacoes as Obj[]).map((r) => r.emoji), ["❤️"]);
    s.mensagens([reacao({ id: "M1", fromMe: false, jid: pn(ANA) }, "", { jid: pn(ANA) })]);
    await assentar(m!);
    minha = (await mensagensDe(c, pn(ANA))).find((x) => x.id === "M1")!;
    assert.equal(minha.reacoes, undefined);
    assert.equal(minha.conteudo_de_terceiros, undefined);
  });

  it("reação de conversa da lista \"nunca ler\" e de grupo não escolhido não é guardada", async () => {
    const { s } = await cenario();
    const { banco } = await m!.ctx.nucleo();
    s.mensagens([msg({ jid: pn(BETO), id: "B1", texto: "oi" })]);
    await assentar(m!);
    banco.bloquear(pn(BETO));
    s.mensagens([reacao({ id: "B1", fromMe: false, jid: pn(BETO) }, "👍", { jid: pn(BETO) })]);
    s.mensagens([reacao({ id: "G1", fromMe: false, jid: OUTRO_GRUPO }, "👍", { jid: OUTRO_GRUPO, participante: pn(ANA) })]);
    await assentar(m!);
    assert.equal(banco.lerMensagens(pn(BETO)).length, 0);
    assert.equal(banco.lerMensagens(OUTRO_GRUPO).length, 0);
  });
});

describe("0.21.0: edição e exclusão por outra pessoa", () => {
  it("apagada para todos: o texto sai do disco e da busca, fica a data", async () => {
    const { c, s } = await cenario();
    s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "segredo zebra", nome: "Ana" }), msg({ jid: pn(ANA), id: "A2", texto: "outra coisa" })]);
    await assentar(m!);
    assert.equal(((await chamar(c, "wa_buscar", { texto: "zebra" })).total as number) > 0, true);
    s.mensagens([msg({ jid: pn(ANA), id: "X1", message: { protocolMessage: { type: P.REVOKE, key: { remoteJid: pn(DONO), fromMe: true, id: "A1" } } } })]);
    s.mensagens([msg({ jid: pn(ANA), id: "X2", message: { protocolMessage: { type: P.MESSAGE_EDIT, key: { remoteJid: pn(DONO), fromMe: true, id: "A2" }, editedMessage: { conversation: "outra coisa, editada" } } } })]);
    await assentar(m!);
    const [a1, a2] = await mensagensDe(c, pn(ANA));
    assert.equal(typeof a1!.apagada_para_todos, "string");
    assert.equal(a1!.conteudo_de_terceiros && (a1!.conteudo_de_terceiros as Obj).texto, undefined);
    assert.equal(typeof a2!.editada_em, "string");
    assert.equal((a2!.conteudo_de_terceiros as Obj).texto, "outra coisa, editada");
    assert.equal((await chamar(c, "wa_buscar", { texto: "zebra" })).total, 0);
    const { banco } = await m!.ctx.nucleo();
    assert.equal(banco.lerMensagens(pn(ANA))[0]!.texto, undefined);
    // Nada em claro no disco (o arquivo é cifrado; e a linha decifrada não tem mais o texto).
    for (const f of readdirSync(join(m!.config.dirDados, "conversas"))) assert.equal(readFileSync(join(m!.config.dirDados, "conversas", f), "utf8").includes("zebra"), false);
  });
});

describe("0.21.0: recibos das mensagens do dono", () => {
  it("individual: entregue e lida com hora; a lista diz ultima_minha_lida", async () => {
    const { c, s } = await cenario();
    s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "oi", nome: "Ana" }), msg({ jid: pn(ANA), id: "M1", deMim: true, texto: "tudo bem?" })]);
    await assentar(m!);
    let lista = (await chamar(c, "wa_listar_conversas")).conversas as Obj[];
    assert.equal(lista[0]!.ultima_minha_lida, null);
    s.emitir("messages.update", [{ key: { remoteJid: pn(ANA), fromMe: true, id: "M1" }, update: { status: 3 } }]);
    await assentar(m!);
    lista = (await chamar(c, "wa_listar_conversas")).conversas as Obj[];
    assert.equal(lista[0]!.ultima_minha_lida, false);
    s.emitir("messages.update", [{ key: { remoteJid: pn(ANA), fromMe: true, id: "M1" }, update: { status: 4 } }]);
    await assentar(m!);
    const minha = (await mensagensDe(c, pn(ANA))).find((x) => x.id === "M1")!;
    assert.equal(typeof (minha.leitura as Obj).entregue_em, "string");
    assert.equal(typeof (minha.leitura as Obj).lida_em, "string");
    lista = (await chamar(c, "wa_listar_conversas")).conversas as Obj[];
    assert.equal(lista[0]!.ultima_minha_lida, true);
  });

  it("grupo: só a contagem de quem leu; quem leu não é guardado", async () => {
    const { c, s } = await cenario();
    const { banco } = await m!.ctx.nucleo();
    banco.permitirGrupo(GRUPO);
    s.mensagens([msg({ jid: GRUPO, id: "G1", texto: "oi grupo", participante: pn(ANA) }), msg({ jid: GRUPO, id: "GM", deMim: true, texto: "reunião às 10" })]);
    await assentar(m!);
    s.emitir("message-receipt.update", [
      { key: { remoteJid: GRUPO, fromMe: true, id: "GM" }, receipt: { userJid: pn(ANA), readTimestamp: Math.floor(Date.now() / 1000) } },
      { key: { remoteJid: GRUPO, fromMe: true, id: "GM" }, receipt: { userJid: pn(BETO), readTimestamp: Math.floor(Date.now() / 1000) } },
    ]);
    await assentar(m!);
    const minha = (await mensagensDe(c, GRUPO)).find((x) => x.id === "GM")!;
    assert.equal(minha.lida_por, 2);
    const guardada = banco.lerMensagens(GRUPO).find((x) => x.id === "GM")!;
    assert.equal(JSON.stringify(guardada).includes(BETO), false);
    assert.equal(JSON.stringify(minha).includes(BETO), false);
  });
});

describe("0.21.0: ligações e entradas e saídas do grupo", () => {
  it("ligação perdida vira evento na conversa e conta na lista; nunca rejeita", async () => {
    const { c, s } = await cenario();
    s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "oi", nome: "Ana", ts: Date.now() - 60_000 })]);
    await assentar(m!);
    const base = { id: "CALL-1", chatId: pn(ANA), from: pn(ANA), isGroup: false, isVideo: true, date: new Date(), offline: false };
    s.emitir("call", [{ ...base, status: "offer" }]);
    s.emitir("call", [{ ...base, status: "timeout" }]);
    await assentar(m!);
    const itens = await mensagensDe(c, pn(ANA));
    const ev = itens.find((x) => x.tipo === "evento")!;
    assert.deepEqual([ev.evento, ev.situacao, ev.video], ["ligacao", "perdida", true]);
    const lista = (await chamar(c, "wa_listar_conversas")).conversas as Obj[];
    assert.equal(lista[0]!.ligacoes_perdidas_desde_a_marca, 1);
    assert.equal(s.chamadas.some((x) => /reject|call/i.test(x.metodo)), false);
    // Ligação de quem está na lista "nunca ler" não é anotada.
    const { banco } = await m!.ctx.nucleo();
    s.mensagens([msg({ jid: pn(BETO), id: "B1", texto: "oi" })]);
    await assentar(m!);
    banco.bloquear(pn(BETO));
    s.emitir("call", [{ ...base, id: "CALL-2", chatId: pn(BETO), from: pn(BETO), status: "offer" }]);
    await assentar(m!);
    assert.equal(banco.lerEventos(pn(BETO)).length, 0);
  });

  it("entrou e saiu num grupo escolhido vira evento; grupo não escolhido, nada", async () => {
    const { c, s } = await cenario();
    const { banco } = await m!.ctx.nucleo();
    banco.permitirGrupo(GRUPO);
    s.mensagens([msg({ jid: GRUPO, id: "G1", texto: "oi", participante: pn(ANA), ts: Date.now() - 60_000 })]);
    await assentar(m!);
    s.emitir("group-participants.update", { id: GRUPO, author: pn(ANA), participants: [{ id: pn(BETO), phoneNumber: pn(BETO) }], action: "add" });
    s.emitir("group-participants.update", { id: OUTRO_GRUPO, author: pn(ANA), participants: [{ id: pn(BETO) }], action: "remove" });
    await assentar(m!);
    const ev = (await mensagensDe(c, GRUPO)).find((x) => x.tipo === "evento")!;
    assert.equal(ev.acao, "entrou");
    assert.equal(((ev.conteudo_de_terceiros as Obj).numeros as string[]).length, 1);
    assert.equal(banco.lerEventos(OUTRO_GRUPO).length, 0);
  });

  it("situação da ligação: atendida continua atendida; terminar sem atender = perdida", () => {
    assert.equal(situacaoDaLigacao(undefined, "offer"), "recebida");
    assert.equal(situacaoDaLigacao("recebida", "terminate"), "perdida");
    assert.equal(situacaoDaLigacao("atendida", "terminate"), "atendida");
    assert.equal(situacaoDaLigacao("recebida", "reject"), "recusada");
  });
});

describe("0.21.0: wa_enquete", () => {
  it("precisa do envio ligado, mostra formulário, só envia com o sim e conta no limite do dia", async () => {
    const { c, s } = await cenario({ limiteDiario: 1 });
    s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "oi", nome: "Ana" })]);
    await assentar(m!);
    const desligado = await chamarCru(c, "wa_enquete", { conversa: pn(ANA), pergunta: "Pizza ou sushi?", opcoes: ["Pizza", "Sushi"] });
    assert.equal(desligado.isError, true);
    await ligarEnvio(c);
    assert.equal((await chamarCru(c, "wa_enquete", { conversa: pn(ANA), pergunta: "Só uma?", opcoes: ["Uma"] })).isError, true);
    assert.equal((await chamarCru(c, "wa_enquete", { conversa: pn(ANA), pergunta: "Repetida?", opcoes: ["Sim", "sim"] })).isError, true);
    const previa = await chamarCru(c, "wa_enquete", { conversa: pn(ANA), pergunta: "Pizza ou sushi?", opcoes: ["Pizza", "Sushi"], multipla: true });
    assert.equal(previa.isError, undefined, textoDe(previa));
    assert.equal(s.chamadas.filter((x) => x.metodo === "sendMessage").length, 0, "nada sai antes do clique");
    const clique = await clicar(c, previa);
    assert.equal(clique.isError, undefined, textoDe(clique));
    const envio = s.chamadas.find((x) => x.metodo === "sendMessage")!;
    const poll = (envio.args[1] as { poll: { name: string; values: string[]; selectableCount: number; messageSecret: Uint8Array } }).poll;
    assert.deepEqual([poll.name, poll.values, poll.selectableCount, poll.messageSecret.length], ["Pizza ou sushi?", ["Pizza", "Sushi"], 0, 32]);
    const { banco } = await m!.ctx.nucleo();
    assert.equal(banco.enviosDoDia(Date.now()), 1);
    const enquete = (await mensagensDe(c, pn(ANA))).find((x) => x.tipo === "enquete")!;
    assert.equal((enquete.enquete as Obj).escolha, "multipla");
    // Limite do dia atingido: a próxima nem mostra cartão.
    assert.equal((await chamarCru(c, "wa_enquete", { conversa: pn(ANA), pergunta: "De novo?", opcoes: ["A", "B"] })).isError, true);
  });

  it("resultado só agregado; voto aberto com o segredo", () => {
    const r = resultadoDaEnquete({ opcoes: ["A", "B"], escolhas: 1, votos: { x: ["A"], y: ["A"], z: [] } });
    assert.deepEqual(r, { opcoes: [{ opcao: "A", votos: 2 }, { opcao: "B", votos: 0 }], votantes: 2, escolha: "unica" });
    assert.equal(hashDaOpcao("A").length, 64);
    assert.equal(abrirVoto({ encPayload: new Uint8Array(20), encIv: new Uint8Array(12) }, { segredo: Buffer.alloc(32).toString("base64"), idDaEnquete: "E1", criadores: [pn(DONO)], votantes: [pn(ANA)], opcoes: ["A"] }), undefined);
  });
});

describe("0.21.0: restrição trava o envio", () => {
  it("queda com código de restrição: envio desligado, alerta no wa_estado e no registro, sem conteúdo", async () => {
    const { c, s } = await cenario();
    await ligarEnvio(c);
    s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "conteúdo secreto", nome: "Ana" })]);
    await assentar(m!);
    s.fechar(463);
    await assentar(m!);
    const { banco } = await m!.ctx.nucleo();
    assert.equal(banco.envioLigado(), false);
    const estado = await chamar(c, "wa_estado");
    const alerta = estado.alerta as Obj;
    assert.equal(alerta.tipo, "restricao");
    assert.equal(alerta.envio_travado, true);
    assert.match(String(estado.para_o_claude), /restringiu o número/);
    const registro = readFileSync(m!.caminhoRegistro, "utf8");
    assert.match(registro, /alerta_da_conta/);
    assert.equal(registro.includes("conteúdo secreto"), false);
    assert.equal(registro.includes(ANA), false);
    // Religar continua pelo cartão do wa_envio, e tira o alerta.
    await ligarEnvio(c);
    assert.equal(banco.envioLigado(), true);
    assert.equal((await chamar(c, "wa_estado")).alerta, undefined);
  });
});

describe("0.21.0: pareamento por código", () => {
  // 0.31.0, ticket 01: o pareamento é só por código, pelo formulário (sem `metodo`, sem cartão): o código vem na resposta
  // do sim e no wa_estado.
  it("valida o número; com o sim, pede o código depois do primeiro QR e mostra na resposta e no wa_estado", async () => {
    m = await montar({ pareada: false, esperaDoCodigoMs: 2_000 });
    await m.ctx.partida();
    const { cliente: c, fechar } = await conectarCliente(m.ctx);
    fecharCliente = fechar;
    assert.equal((await chamarCru(c, "wa_parear", { numero: "123" })).isError, true);
    assert.equal((await chamarCru(c, "wa_parear", { metodo: "codigo", numero: "5511999998888" })).isError, true, "sem `metodo` desde a 0.31.0");
    const previa = await chamarCru(c, "wa_parear", { numero: "+55 (11) 99999-8888" });
    assert.equal(previa.isError, undefined, textoDe(previa));
    assert.equal(formularioDe(previa).requestedSchema.properties.numero!.default, "5511999998888");
    const pedidos: string[] = [];
    const clicando = clicar(c, previa);
    // O socket nasce no sim; o código é pedido no primeiro QR.
    for (let i = 0; i < 50 && m.fabrica.sockets.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    const s = m.socket() as SocketFalso & { requestPairingCode?: (n: string) => Promise<string> };
    s.requestPairingCode = async (n: string) => {
      pedidos.push(n);
      return "ABCD1234";
    };
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(pedidos, [], "sem o QR, o código não é pedido");
    s.qr();
    const sim = await clicando;
    assert.equal(sim.isError, undefined, textoDe(sim));
    assert.deepEqual(pedidos, ["5511999998888"]);
    assert.equal((sim.structuredContent!.resultado as Obj).codigo_de_pareamento, "ABCD1234");
    assert.match(textoDe(sim), /ABCD1234.*Conectar com número de telefone/);
    const estado = await chamarCru(c, "wa_estado");
    assert.equal(estado.structuredContent!.situacao, "aguardando_codigo");
    assert.equal((estado.structuredContent!.pareamento as Obj).codigo_de_pareamento, "ABCD1234");
  });
});
