// 0.32.2 (ticket 01): Baileys 7.2.3. Sem aviso de segurança novo; traz consertos em recibos, reenvios, keep-alive e na
// primeira sincronização, mais recursos que a extensão não usa (canais, reações a status, Recado e mídia por proxy). O que a
// 7.2.3 muda e toca a extensão, preso aqui (notas: https://baileys.wiki/pt-BR/release-notes/v7-2-3; o destino de cada item
// está em docs/decisoes.md, "Decisões delegadas no ticket 01 (0.32.2)").
// Nada toca a rede: o socket é o falso. Onde a mudança é da Baileys, o teste roda o código instalado dela (o buffer de
// eventos e o processMessage, sem socket nem rede) ou lê o código instalado.
// Seams: os eventos que chegam pelo socket falso (`messages.upsert`, `group-participants.update`, `chats.update`,
// `connection.update`), a config que o transporte passa à Baileys (o socket falso guarda o `config`), o banco, as
// ferramentas pelo cliente MCP, o código instalado da Baileys e a fixture de credenciais falsas.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { BufferJSON, DisconnectReason, initAuthCreds, makeEventBuffer, NO_MESSAGE_FOUND_ERROR_TEXT, proto, WAMessageStubType, type WAMessage } from "@whiskeysockets/baileys";
import { converterMensagem } from "../src/conversao.ts";
import { ANA, assentar, BETO, chamarCru, clicar, conectar, conectarCliente, DONO, GRUPO, ligarEnvio, montar, pn, RelogioFalso, textoDe, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const require = createRequire(import.meta.url);
const raiz = join(import.meta.dirname, "..");
const pastaDaBaileys = dirname(require.resolve("@whiskeysockets/baileys"));
const codigoDaBaileys = (arquivo: string) => readFileSync(join(pastaDaBaileys, arquivo), "utf8");

const LID_ANA = "44444000001@lid";
const LID_DONO = "99999000009@lid";

let m: Montagem | undefined;
let fecharCliente: (() => Promise<void>) | undefined;
afterEach(async () => {
  await fecharCliente?.();
  fecharCliente = undefined;
  await m?.fechar();
  m = undefined;
});

async function cenario(): Promise<{ s: SocketFalso; banco: Awaited<ReturnType<Montagem["ctx"]["nucleo"]>>["banco"] }> {
  m = await montar();
  const s = await conectar(m);
  await assentar(m);
  return { s, banco: (await m.ctx.nucleo()).banco };
}

/** A Ana escreve pelo LID, com o número no `remoteJidAlt` (o que o servidor manda): o banco aprende LID_ANA -> Ana. */
async function anaPeloLid(s: SocketFalso, id = "A1"): Promise<void> {
  s.mensagens([msg({ jid: LID_ANA, jidAlt: pn(ANA), id, texto: "oi, aqui é a Ana", nome: "Ana" })]);
  await assentar(m!);
}

/** Logger mudo, no formato que a Baileys espera. */
const mudo = { level: "silent", child: () => mudo, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} };

/** O aviso que a Baileys entrega quando a mensagem não decifrou (ou não veio): sem conteúdo, com o motivo. */
const aviso = (jid: string, id: string, motivo?: string): WAMessage =>
  ({
    key: { remoteJid: jid, id, fromMe: false },
    messageTimestamp: Math.floor(Date.now() / 1000),
    pushName: "Aviso",
    messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
    messageStubParameters: motivo ? [NO_MESSAGE_FOUND_ERROR_TEXT, motivo] : [],
  }) as unknown as WAMessage;

describe("recibos: a 7.2.3 conserta o endereço do recibo das suas mensagens, e a extensão continua sem marcar como lida", () => {
  it("a Baileys instalada só manda recibo de entrega ao receber (nunca de leitura), e o recibo `sender` vai com o endereço", () => {
    const recv = codigoDaBaileys("Socket/messages-recv.js");
    assert.ok((recv.match(/\bsendReceipt\(/g) ?? []).length >= 3, "as chamadas de recibo mudaram de lugar");
    // O recibo de leitura ('read' ou 'read-self') só sai pelo readMessages, que a extensão troca por um que recusa.
    assert.doesNotMatch(recv, /'read(-self)?'/);
    // #3140: o recibo das suas mensagens numa conversa individual vai para o aparelho que mandou, com a conversa no `recipient`.
    assert.match(codigoDaBaileys("Socket/messages-send.js"), /node\.attrs\.recipient = jidNormalizedUser\(jid\)/);
    // #3143: recibo que falha não descarta a mensagem decifrada.
    assert.match(recv, /const answerDecrypted = async/);
  });

  it("a extensão segue sem marcar como lida e sem aparecer online: readMessages recusa, nada de recibo nem presença disponível", async () => {
    const { s } = await cenario();
    s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "oi" }), msg({ jid: pn(ANA), id: "EU1", texto: "mandei pelo celular", deMim: true })]);
    await assentar(m!);
    assert.equal(s.config.markOnlineOnConnect, false);
    assert.ok(!s.chamadas.some((c) => c.metodo === "readMessages" || c.metodo === "sendReceipt" || (c.metodo === "sendPresenceUpdate" && c.args[0] === "available")));
    await assert.rejects(() => (s as unknown as { readMessages: (k: unknown[]) => Promise<void> }).readMessages([]), /nunca marca/);
  });
});

describe("shouldIgnoreJid (#3145): a mensagem que você manda pelo celular é filtrada pela conversa de destino", () => {
  it("a Baileys instalada passa ao shouldIgnoreJid o destinatário da sua mensagem, e nada da conversa de aparelho (peer)", () => {
    const recv = codigoDaBaileys("Socket/messages-recv.js");
    assert.match(recv, /if \(\(type === 'receipt' \|\| type === 'message'\) && from\)/);
    assert.match(recv, /else if \(attrs\.recipient && !isJidMetaAI\(attrs\.recipient\)\) \{\s*ignoreJid = attrs\.recipient;/);
    assert.match(recv, /if \(attrs\.category === 'peer'\) \{\s*ignoreJid = undefined;/);
  });

  it("a lista \"nunca ler\" não afrouxa: o destino barrado (pelo número ou pelo LID) é recusado; a sua conversa e o grupo escolhido não", async () => {
    const { s, banco } = await cenario();
    await anaPeloLid(s);
    banco.bloquear(pn(ANA));
    banco.permitirGrupo(GRUPO);
    const filtro = s.config.shouldIgnoreJid!;
    assert.equal(filtro(pn(ANA)), true);
    assert.equal(filtro(LID_ANA), true);
    assert.equal(filtro(`${ANA}:3@s.whatsapp.net`), true, "o aparelho do destino não escapa");
    assert.equal(filtro(pn(BETO)), false);
    assert.equal(filtro(pn(DONO)), false, "a conversa com você mesmo (a do robô) tem de continuar sendo decifrada");
    assert.equal(filtro(LID_DONO), false);
    assert.equal(filtro(GRUPO), false);
    assert.equal(filtro("120363000000000009@g.us"), true);
    assert.equal(filtro("status@broadcast"), true);
    assert.equal(filtro("120363000000000001@newsletter"), true);
    // Mesmo que chegue (a mensagem sua para a Ana, pelo número ou pelo LID), não é guardada.
    s.mensagens([msg({ jid: pn(ANA), id: "EU1", texto: "mandei pelo celular", deMim: true }), msg({ jid: LID_ANA, id: "EU2", texto: "de novo", deMim: true })]);
    await assentar(m!);
    for (const j of [pn(ANA), LID_ANA]) assert.equal(banco.lerMensagens(j).length, 0, j);
  });
});

describe("reenvios e mensagens faltando (#3142, #3156)", () => {
  it("a Baileys instalada pergunta ao celular uma vez só, e nunca pelo que é antigo, da conversa restrita ou de empresa hospedada", () => {
    const recv = codigoDaBaileys("Socket/messages-recv.js");
    assert.match(recv, /if \(retryCount === 1 && !isExcludedPlaceholderNode\(node\) && !isPlaceholderTooOld\(fullMessage\.messageTimestamp\)\)/);
    assert.match(recv, /unavailableType === 'sender_drop' \|\| unavailableType === 'hosted'/);
  });

  it("o que o celular manda de volta sai do buffer da 7.2.3 com o requestId e continua ignorado, como o aviso que ele substitui", async () => {
    // O buffer de eventos de verdade, da Baileys instalada, como na primeira sincronização (eventos em espera).
    const buffer = makeEventBuffer(mudo as never);
    const saidas: Array<{ messages: WAMessage[]; type: string; requestId?: string }> = [];
    buffer.on("messages.upsert", (e) => saidas.push(e as never));
    buffer.buffer();
    buffer.emit("messages.upsert", { messages: [aviso(pn(ANA), "FALTOU1")], type: "notify" });
    const devolvida = msg({ jid: pn(ANA), id: "FALTOU1", texto: "a mensagem que faltava", nome: "Ana" });
    buffer.emit("messages.upsert", { messages: [devolvida], type: "notify", requestId: "PDO-1" });
    buffer.flush();
    // Na 7.2.2, ela entrava no lote em espera e perdia o requestId; na 7.2.3, sai sozinha, com ele, e o aviso some.
    assert.deepEqual(
      saidas.map((e) => [e.requestId, e.messages.map((x) => x.key.id)]),
      [["PDO-1", ["FALTOU1"]]],
    );

    const { s, banco } = await cenario();
    s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "oi", nome: "Ana" })]);
    await assentar(m!);
    const antes = banco.entrada(pn(ANA))!.nao_lidas;
    for (const e of saidas) s.emitir("messages.upsert", e);
    await assentar(m!);
    assert.deepEqual(banco.lerMensagens(pn(ANA)).map((x) => x.id), ["A1"]);
    assert.equal(banco.entrada(pn(ANA))!.nao_lidas, antes);
  });

  it("empresa hospedada pela Meta: o aviso com `hosted` não vira mensagem, não conta como não lida e não cria conversa", async () => {
    assert.equal(converterMensagem(aviso(pn(ANA), "H0", "hosted"), { ts: Date.now(), grupo: false }), null);
    const { s, banco } = await cenario();
    s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "oi", nome: "Ana" })]);
    await assentar(m!);
    const antes = banco.entrada(pn(ANA))!.nao_lidas;
    s.mensagens([aviso(pn(ANA), "H1", "hosted"), aviso(pn(BETO), "H2", "hosted")]);
    await assentar(m!);
    assert.deepEqual(banco.lerMensagens(pn(ANA)).map((x) => x.id), ["A1"]);
    assert.equal(banco.entrada(pn(ANA))!.nao_lidas, antes);
    assert.equal(banco.entrada(pn(BETO)), undefined);
  });

  it("nossa resposta continua disponível para cada pedido de reenvio, não só para o primeiro (#3124)", async () => {
    m = await montar();
    const s = await conectar(m);
    s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "Que horas você chega?", nome: "Ana Paula", ts: Date.now() - 60_000 })]);
    await assentar(m);
    const { cliente, fechar } = await conectarCliente(m.ctx);
    fecharCliente = fechar;
    await ligarEnvio(cliente);
    const r = await clicar(cliente, await chamarCru(cliente, "wa_responder", { conversa: ANA, texto: "Chego às 8!" }));
    assert.equal(r.isError, undefined, textoDe(r));
    const envio = s.chamadas.find((c) => c.metodo === "sendMessage")!;
    const id = (envio.args[2] as { messageId: string }).messageId;
    const getMessage = s.config.getMessage!;
    for (let i = 0; i < 3; i++) assert.deepEqual(await getMessage({ remoteJid: pn(ANA), id, fromMe: true }), { conversation: "Chego às 8!" }, `pedido ${i + 1}`);
  });
});

describe("membro de grupo que troca de número (#3123): o `modify` agora chega, e não afrouxa nada", () => {
  /** O que a Baileys instalada faz com o aviso de troca de número: o processMessage dela, sem socket nem rede. */
  async function trocaDeNumero(participantes: Array<{ id: string; phoneNumber?: string; lid?: string }>): Promise<Array<[string, unknown]>> {
    const processMessage = ((await import(require.resolve("@whiskeysockets/baileys/lib/Utils/process-message.js"))) as { default: (m: unknown, ctx: unknown) => Promise<void> }).default;
    const eventos: Array<[string, unknown]> = [];
    const ev = { emit: (nome: string, dado: unknown) => (eventos.push([nome, dado]), true) };
    const aviso = {
      key: { remoteJid: GRUPO, id: `TROCA-${eventos.length}-${Date.now()}`, fromMe: false, participant: participantes[0]!.id },
      messageTimestamp: Math.floor(Date.now() / 1000),
      messageStubType: WAMessageStubType.GROUP_PARTICIPANT_CHANGE_NUMBER,
      messageStubParameters: participantes.map((p) => JSON.stringify(p)),
    };
    await processMessage(aviso, { shouldProcessHistoryMsg: false, ev, creds: { me: { id: `${DONO}:1@s.whatsapp.net` } }, keyStore: {}, signalRepository: {}, logger: mudo, options: {} });
    return eventos;
  }

  it("a Baileys instalada monta os parâmetros em JSON e emite group-participants.update com a ação modify", async () => {
    assert.match(codigoDaBaileys("Socket/messages-recv.js"), /case 'modify':\s*msg\.messageStubParameters = getBinaryNodeChildren\(child, 'participant'\)\.map\(\(\{ attrs \}\) => JSON\.stringify\(/);
    const eventos = await trocaDeNumero([{ id: LID_ANA, phoneNumber: pn(BETO) }]);
    assert.deepEqual(JSON.parse(JSON.stringify(eventos)), [["group-participants.update", { id: GRUPO, author: LID_ANA, participants: [{ id: LID_ANA, phoneNumber: pn(BETO) }], action: "modify" }]]);
  });

  it("no grupo escolhido, a troca de quem está na lista \"nunca ler\" não troca a associação, não libera ninguém e não vira evento", async () => {
    const { s, banco } = await cenario();
    await anaPeloLid(s);
    banco.bloquear(pn(ANA));
    banco.permitirGrupo(GRUPO);
    s.mensagens([msg({ jid: pn(BETO), id: "B1", texto: "oi, aqui é o Beto", nome: "Beto" })]);
    await assentar(m!);
    for (const participantes of [[{ id: LID_ANA, phoneNumber: pn(BETO) }], [{ id: pn(BETO), lid: LID_ANA }]]) {
      for (const [nome, dado] of await trocaDeNumero(participantes)) s.emitir(nome, dado);
      // O próprio aviso também chega no messages.upsert, sem conteúdo.
      s.mensagens([{ key: { remoteJid: GRUPO, id: `AVISO-${participantes[0]!.id}`, fromMe: false, participant: LID_ANA }, messageTimestamp: Math.floor(Date.now() / 1000), messageStubType: WAMessageStubType.GROUP_PARTICIPANT_CHANGE_NUMBER, messageStubParameters: participantes.map((p) => JSON.stringify(p)) } as unknown as WAMessage]);
      await assentar(m!);
    }
    assert.equal(banco.numeroDoLid(LID_ANA), pn(ANA), "a troca mudou a associação");
    assert.equal(banco.estaBloqueado(LID_ANA), true, "o LID saiu da lista");
    assert.equal(banco.estaBloqueado(pn(ANA)), true, "o número saiu da lista");
    assert.equal(banco.deveIgnorar(LID_ANA), true, "o LID voltou a ser decifrado");
    assert.equal(banco.estaBloqueado(pn(BETO)), false, "a troca pôs o Beto na lista");
    assert.deepEqual(banco.lerMensagens(pn(BETO)).map((x) => x.id), ["B1"], "a conversa do Beto foi apagada");
    assert.deepEqual(banco.lerEventos(GRUPO), []);
    assert.deepEqual(banco.lerMensagens(GRUPO), []);
  });
});

describe("conexão: o keep-alive da 7.2.3 fecha a conexão morta com 408 (#3146)", () => {
  it("a Baileys instalada fecha com connectionLost quando o ping não sai ou não tem resposta; a extensão usa o intervalo padrão", async () => {
    const socket = codigoDaBaileys("Socket/socket.js");
    assert.match(socket, /Promise\.all\(\[waitForMessage\(id, keepAliveIntervalMs \+ 5000\), sendNode\(ping\)\]\)/);
    assert.match(socket, /void onConnectionEnd\(new Boom\('Connection was lost', \{ statusCode: DisconnectReason\.connectionLost \}\), 'transport'\)/);
    const { s } = await cenario();
    assert.equal("keepAliveIntervalMs" in s.config, false);
  });

  it("quedas por 408, muitas seguidas, sempre reconectam: não param como a 500, não apagam a sessão nem o banco", async () => {
    const relogio = new RelogioFalso();
    m = await montar({ temporizador: relogio });
    const s0 = await conectar(m);
    s0.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "oi", nome: "Ana" })]);
    await assentar(m);
    for (let i = 0; i < 8; i++) {
      m.socket().fechar(DisconnectReason.connectionLost);
      assert.equal(m.ctx.transporte!.estado().situacao, "reconectando", `queda ${i + 1}`);
      relogio.avancar(relogio.pendentes[0]!);
    }
    m.socket().abrir();
    await assentar(m);
    assert.equal(m.ctx.transporte!.estado().situacao, "conectado");
    assert.equal(m.fabrica.sockets.length, 9);
    const { sessao, banco } = await m.ctx.nucleo();
    assert.equal(await sessao.pareada(), true);
    assert.deepEqual(banco.lerMensagens(pn(ANA)).map((x) => x.id), ["A1"]);
  });
});

describe("primeira sincronização: fixadas e mensagens temporárias (#3152, #3153)", () => {
  it("o chats.update que só traz o temporizador ou a fixação não cria conversa nem muda as não lidas", async () => {
    const { s, banco } = await cenario();
    await anaPeloLid(s);
    banco.bloquear(pn(BETO));
    const antes = banco.entrada(pn(ANA))!.nao_lidas;
    s.emitir("chats.update", [
      { id: pn(ANA), ephemeralExpiration: 86400, ephemeralSettingTimestamp: 1 },
      { id: pn(BETO), ephemeralExpiration: 604800, pinned: 1 },
      { id: "5511900000077@s.whatsapp.net", pinned: 1, archived: false },
    ]);
    await assentar(m!);
    assert.equal(banco.entrada(pn(ANA))!.nao_lidas, antes);
    assert.equal(banco.entrada(pn(BETO)), undefined);
    assert.equal(banco.entrada("5511900000077@s.whatsapp.net"), undefined);
  });
});

describe("login guardado da 7.2.2", () => {
  // test/fixtures/credenciais-baileys-7.2.2.json: as credenciais de um aparelho FALSO, geradas pela Baileys 7.2.2 antes da
  // troca (o `initAuthCreds` dela, mais o `me` e a plataforma que o pareamento grava), serializadas como a extensão grava o
  // slot `creds` (BufferJSON). As chaves nunca foram registradas no WhatsApp.
  const fixture = readFileSync(join(raiz, "test", "fixtures", "credenciais-baileys-7.2.2.json"), "utf8");

  it("as credenciais da 7.2.2 têm todos os campos que a 7.2.3 cria, com os mesmos tipos", () => {
    const antigas = JSON.parse(fixture, BufferJSON.reviver) as Record<string, unknown>;
    assert.equal((antigas.me as { name?: string }).name, "Autoteste");
    assert.equal(antigas.registered, false);
    const novas = initAuthCreds() as unknown as Record<string, unknown>;
    const tipo = (v: unknown) => (v === null ? "null" : Buffer.isBuffer(v) || v instanceof Uint8Array ? "bytes" : typeof v);
    for (const [campo, valor] of Object.entries(novas)) {
      if (valor === undefined) continue;
      assert.ok(campo in antigas, `a 7.2.3 cria "${campo}", que a 7.2.2 não gravava`);
      assert.equal(tipo(antigas[campo]), tipo(valor), campo);
    }
  });

  it("a sessão guardada pela 7.2.2 abre sem pedir pareamento: as mesmas credenciais chegam à Baileys e nada é apagado", async () => {
    m = await montar({ pareada: false });
    const { sessao } = await m.ctx.nucleo();
    await sessao.set({ creds: fixture.trim() });
    const s = await conectar(m);
    await assentar(m);
    const antigas = JSON.parse(fixture, BufferJSON.reviver) as { noiseKey: { public: Buffer }; signedIdentityKey: { public: Buffer }; registrationId: number; me: { id: string } };
    const usadas = s.config.auth!.creds;
    assert.deepEqual(Buffer.from(usadas.noiseKey.public), antigas.noiseKey.public);
    assert.deepEqual(Buffer.from(usadas.signedIdentityKey.public), antigas.signedIdentityKey.public);
    assert.equal(usadas.registrationId, antigas.registrationId);
    assert.equal(usadas.me?.id, antigas.me.id);
    assert.equal(m.fabrica.sockets.length, 1, "um socket só, sem pareamento");
    assert.deepEqual(m.fabrica.pareamento.pedidos, [], "pediu código de pareamento");
    assert.equal(m.ctx.transporte!.estado().situacao, "conectado");
    const guardadas = JSON.parse((await sessao.get("creds"))!, BufferJSON.reviver) as { noiseKey: { public: Buffer } };
    assert.deepEqual(guardadas.noiseKey.public, antigas.noiseKey.public, "a sessão guardada foi trocada");
  });
});
