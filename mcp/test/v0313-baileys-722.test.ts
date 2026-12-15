// 0.31.3 (ticket 01): Baileys 7.2.2, que corrige o GHSA-gr39-hf76-ppfv (crítico): uma oferta de chamada forjada trocava a
// associação LID ↔ número. O que a 7.2.2 muda e toca a extensão, preso aqui (notas:
// https://baileys.wiki/pt-BR/release-notes/v7-2-2; o destino de cada mudança e a decisão da associação estão em
// docs/decisoes.md, "Decisões delegadas no ticket 01 (0.31.3)").
// Nada toca a rede: o socket é o falso.
// Seams: os eventos que chegam pelo socket falso (`call`, `lid-mapping.update`, `contacts.upsert`, `messages.upsert`,
// `messaging-history.set`), o banco, as ferramentas pelo cliente MCP, o código instalado da Baileys e a fixture de
// credenciais falsas.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { BufferJSON, initAuthCreds, NO_MESSAGE_FOUND_ERROR_TEXT, proto, type WAMessage } from "@whiskeysockets/baileys";
import { CofreEmMemoria } from "../src/cofre.ts";
import { converterMensagem } from "../src/conversao.ts";
import { abrir, selar } from "../src/cripto.ts";
import { gravarAtomico } from "../src/pasta.ts";
import { ANA, assentar, BETO, CHAVE_TESTE, chamar, conectar, conectarCliente, GRUPO, montar, pn, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const require = createRequire(import.meta.url);
const raiz = join(import.meta.dirname, "..");
type Obj = Record<string, unknown>;

const LID_ANA = "44444000001@lid";
const LID_X = "66666000003@lid";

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

/** Uma ligação como a Baileys emite (`call`): `chatId` é o `from` da stanza; `callerPn` vem do atributo `caller_pn` da oferta. */
const ligacao = (o: { id: string; de: string; callerPn?: string; grupo?: string; status?: string }) => ({
  id: o.id,
  chatId: o.de,
  from: o.de,
  ...(o.callerPn ? { callerPn: o.callerPn } : {}),
  isGroup: o.grupo !== undefined,
  ...(o.grupo ? { groupJid: o.grupo } : {}),
  isVideo: false,
  date: new Date(),
  offline: false,
  status: o.status ?? "offer",
});

/** A Ana escreve pelo LID, com o número no `remoteJidAlt` (o que o servidor manda): o banco aprende LID_ANA -> Ana. */
async function anaPeloLid(s: SocketFalso, id = "A1"): Promise<void> {
  s.mensagens([msg({ jid: LID_ANA, jidAlt: pn(ANA), id, texto: "oi, aqui é a Ana", nome: "Ana" })]);
  await assentar(m!);
}

describe("versão 7.2.2 e a correção do GHSA-gr39-hf76-ppfv", () => {
  it("a Baileys instalada não grava mais associação nem migra sessão pela oferta de chamada", () => {
    const recv = readFileSync(join(dirname(require.resolve("@whiskeysockets/baileys")), "Socket", "messages-recv.js"), "utf8");
    const inicio = recv.indexOf("const handleCall = async");
    assert.ok(inicio > 0, "handleCall não encontrado");
    const fim = recv.indexOf("\n    const ", inicio + 30);
    const handleCall = recv.slice(inicio, fim);
    assert.doesNotMatch(handleCall, /storeLIDPNMappings/);
    assert.doesNotMatch(handleCall, /migrateSession/);
    // O `caller_pn` continua chegando no evento `call`, como veio na stanza: a extensão não pode usá-lo como associação.
    assert.match(handleCall, /callerPn: infoChild\.attrs\['caller_pn'\]/);
  });
});

describe("ligação com número forjado: a associação que vem de uma oferta de chamada não conta", () => {
  it("LID sem número conhecido, com o caller_pn do Beto: nenhuma associação, e nada entra na conversa do Beto", async () => {
    const { s, banco } = await cenario();
    s.mensagens([msg({ jid: pn(BETO), id: "B1", texto: "oi, aqui é o Beto", nome: "Beto" })]);
    await assentar(m!);
    s.emitir("call", [ligacao({ id: "CALL-F1", de: LID_X, callerPn: pn(BETO) })]);
    s.emitir("call", [ligacao({ id: "CALL-F1", de: LID_X, callerPn: pn(BETO), status: "timeout" })]);
    await assentar(m!);
    assert.equal(banco.numeroDoLid(LID_X), undefined);
    assert.equal(banco.chaveDaConversa(LID_X), LID_X);
    assert.deepEqual(banco.lerEventos(pn(BETO)), []);
    assert.deepEqual(banco.lerMensagens(pn(BETO)).map((x) => x.id), ["B1"]);
  });

  it("LID já conhecido (Ana): o caller_pn do Beto não troca a associação, e a ligação fica na conversa da Ana", async () => {
    const { s, banco } = await cenario();
    await anaPeloLid(s);
    s.emitir("call", [ligacao({ id: "CALL-F2", de: LID_ANA, callerPn: pn(BETO) })]);
    s.emitir("call", [ligacao({ id: "CALL-F2", de: LID_ANA, callerPn: pn(BETO), status: "timeout" })]);
    await assentar(m!);
    assert.equal(banco.numeroDoLid(LID_ANA), pn(ANA));
    assert.equal(banco.lerEventos(pn(ANA)).length, 1);
    assert.deepEqual(banco.lerEventos(pn(BETO)), []);
  });

  it("quem está na lista \"nunca ler\" forja o número do Beto numa ligação: o Beto não é bloqueado e a conversa dele fica", async () => {
    const { s, banco } = await cenario();
    await anaPeloLid(s);
    banco.bloquear(pn(ANA));
    s.mensagens([msg({ jid: pn(BETO), id: "B1", texto: "oi, aqui é o Beto", nome: "Beto" })]);
    await assentar(m!);
    s.emitir("call", [ligacao({ id: "CALL-F3", de: LID_ANA, callerPn: pn(BETO) })]);
    await assentar(m!);
    assert.equal(banco.estaBloqueado(pn(BETO)), false, "a ligação forjada pôs o Beto na lista \"nunca ler\"");
    assert.deepEqual(banco.lerMensagens(pn(BETO)).map((x) => x.id), ["B1"], "a conversa do Beto foi apagada");
    assert.equal(banco.estaBloqueado(LID_ANA), true);
    assert.equal(banco.estaBloqueado(pn(ANA)), true);
    assert.equal(banco.numeroDoLid(LID_ANA), pn(ANA));
  });

  it("ligação num grupo escolhido: quem ligou é o número conhecido do LID, não o caller_pn", async () => {
    const { s, banco } = await cenario();
    await anaPeloLid(s);
    banco.permitirGrupo(GRUPO);
    s.emitir("call", [ligacao({ id: "CALL-G1", de: LID_ANA, callerPn: pn(BETO), grupo: GRUPO })]);
    await assentar(m!);
    const [ev] = banco.lerEventos(GRUPO) as Array<{ quem?: { numero?: string } }>;
    assert.ok(ev, "a ligação do grupo não foi anotada");
    assert.equal(ev.quem?.numero, ANA);
    assert.equal(banco.numeroDoLid(LID_ANA), pn(ANA));
  });
});

/** Simula o `config.enc` de uma versão antiga: a lista "nunca ler" só com o número, embora o mapa já saiba o LID. */
async function listaSoComONumero(numero: string): Promise<void> {
  const chave = await new CofreEmMemoria(CHAVE_TESTE).obterChave();
  const caminho = join(m!.config.dirDados, "config.enc");
  const config = JSON.parse(abrir(chave, "config", readFileSync(caminho, "utf8").trim())) as { bloqueados: string[] };
  config.bloqueados = [numero];
  gravarAtomico(caminho, selar(chave, "config", JSON.stringify(config)));
}

describe("a troca de associação nunca libera ninguém da lista \"nunca ler\"", () => {
  const trocas: Array<[string, (s: SocketFalso, banco: Awaited<ReturnType<typeof cenario>>["banco"]) => void]> = [
    ["lid-mapping.update", (s) => s.emitir("lid-mapping.update", { lid: LID_ANA, pn: pn(BETO) })],
    ["contacts.upsert", (s) => s.emitir("contacts.upsert", [{ id: pn(BETO), lid: LID_ANA, phoneNumber: pn(BETO), notify: "Beto" }])],
    ["mensagem com outro número no remoteJidAlt", (s) => s.mensagens([msg({ jid: LID_ANA, jidAlt: pn(BETO), id: "T1", texto: "mensagem pela troca" })])],
    ["participantes dos grupos (mapearLids)", (_s, banco) => void banco.mapearLids([{ lid: LID_ANA, pn: pn(BETO) }])],
  ];

  for (const [nome, trocar] of trocas) {
    it(`pela ${nome}: o LID e o número já conhecidos continuam barrados`, async () => {
      const { s, banco } = await cenario();
      await anaPeloLid(s);
      banco.bloquear(pn(ANA));
      trocar(s, banco);
      await assentar(m!);
      await new Promise((r) => setTimeout(r, 20));
      await assentar(m!);
      assert.equal(banco.estaBloqueado(LID_ANA), true, "o LID saiu da lista");
      assert.equal(banco.deveIgnorar(LID_ANA), true, "o LID voltou a ser decifrado");
      assert.equal(banco.estaBloqueado(pn(ANA)), true, "o número saiu da lista");
      s.mensagens([msg({ jid: LID_ANA, id: "DEPOIS", texto: "depois da troca" })]);
      await assentar(m!);
      for (const j of [pn(ANA), pn(BETO), LID_ANA]) assert.equal(banco.lerMensagens(j).some((x) => x.id === "DEPOIS" || x.id === "T1"), false, j);
    });

    it(`pela ${nome}, com a lista de uma versão antiga (só o número): o LID que era dele continua barrado`, async () => {
      const { s, banco } = await cenario();
      await anaPeloLid(s);
      banco.bloquear(pn(ANA));
      await listaSoComONumero(pn(ANA));
      assert.deepEqual(banco.bloqueados(), [pn(ANA)]);
      assert.equal(banco.estaBloqueado(LID_ANA), true, "pelo mapa, o LID já estava barrado");
      trocar(s, banco);
      await assentar(m!);
      await new Promise((r) => setTimeout(r, 20));
      await assentar(m!);
      assert.equal(banco.estaBloqueado(LID_ANA), true, "a troca liberou o LID");
      assert.equal(banco.deveIgnorar(LID_ANA), true, "a troca fez o LID voltar a ser decifrado");
      assert.equal(banco.estaBloqueado(pn(ANA)), true, "o número saiu da lista");
      s.mensagens([msg({ jid: LID_ANA, id: "DEPOIS", texto: "depois da troca" })]);
      await assentar(m!);
      for (const j of [pn(ANA), pn(BETO), LID_ANA]) assert.equal(banco.lerMensagens(j).some((x) => x.id === "DEPOIS" || x.id === "T1"), false, j);
    });
  }

  it("as associações guardadas não são apagadas: o mapa do banco segue com o que sabia", async () => {
    const { s, banco } = await cenario();
    await anaPeloLid(s);
    s.mensagens([msg({ jid: LID_X, jidAlt: pn(BETO), id: "B1", texto: "oi", nome: "Beto" })]);
    await assentar(m!);
    assert.equal(banco.numeroDoLid(LID_ANA), pn(ANA));
    assert.equal(banco.numeroDoLid(LID_X), pn(BETO));
  });
});

/** O aviso de conversa restrita como a Baileys 7.2.2 entrega no `messages.upsert`: sem conteúdo, com o motivo. */
const avisoRestrito = (jid: string, id: string, jidAlt?: string): WAMessage =>
  ({
    key: { remoteJid: jid, id, fromMe: false, ...(jidAlt ? { remoteJidAlt: jidAlt } : {}) },
    messageTimestamp: Math.floor(Date.now() / 1000),
    pushName: "Restrita",
    messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
    messageStubParameters: [NO_MESSAGE_FOUND_ERROR_TEXT, "sender_drop"],
  }) as unknown as WAMessage;

describe("conversa restrita: o aviso sender_drop (#3127)", () => {
  it("a Baileys instalada entrega o aviso com o motivo, sem pedir reenvio", () => {
    const recv = readFileSync(join(dirname(require.resolve("@whiskeysockets/baileys")), "Socket", "messages-recv.js"), "utf8");
    assert.match(recv, /unavailableType === 'sender_drop'/);
    assert.match(recv, /msg\.messageStubParameters = \[NO_MESSAGE_FOUND_ERROR_TEXT, unavailableType\]/);
  });

  it("converterMensagem: o aviso sem conteúdo não vira mensagem", () => {
    assert.equal(converterMensagem(avisoRestrito(pn(ANA), "R0"), { ts: Date.now(), grupo: false }), null);
  });

  it("ao vivo e no histórico: nada é guardado, nada conta como não lida, nenhuma conversa nasce, e não vira compromisso", async () => {
    m = await montar();
    const s = await conectar(m);
    const { cliente, fechar } = await conectarCliente(m.ctx);
    fecharCliente = fechar;
    const { banco } = await m.ctx.nucleo();
    s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "oi", nome: "Ana" })]);
    await assentar(m);
    const antes = banco.entrada(pn(ANA))!.nao_lidas;
    s.mensagens([avisoRestrito(pn(ANA), "R1"), avisoRestrito(pn(BETO), "R2"), avisoRestrito(LID_X, "R3", pn(BETO))]);
    s.historico({ messages: [avisoRestrito(pn(ANA), "R4")] });
    await assentar(m);
    assert.deepEqual(banco.lerMensagens(pn(ANA)).map((x) => x.id), ["A1"]);
    assert.equal(banco.entrada(pn(ANA))!.nao_lidas, antes);
    assert.equal(banco.entrada(pn(BETO)), undefined);
    assert.equal(banco.entrada(LID_X), undefined);
    assert.equal(banco.numeroDoLid(LID_X), undefined);
    const lidas = (await chamar(cliente, "wa_ler_conversa", { conversa: pn(ANA) })).mensagens as Obj[];
    assert.deepEqual(lidas.map((x) => x.id), ["A1"]);
    const r = await chamar(cliente, "wa_anotar", { conversa: pn(ANA), compromissos: [{ tipo: "pedido", quem_deve: "dono", o_que: "responder", mensagem_id: "R1", citacao: "Message absent from node" }] });
    const memoria = await chamar(cliente, "wa_memoria", { conversa: pn(ANA) });
    assert.equal(JSON.stringify(memoria).includes("R1"), false, `${JSON.stringify(r)}\n${JSON.stringify(memoria)}`);
  });
});

describe("login guardado da 7.2.1", () => {
  // test/fixtures/credenciais-baileys-7.2.1.json: as credenciais de um aparelho FALSO, geradas pela Baileys 7.2.1 antes da
  // troca (o `initAuthCreds` dela, mais o `me` e a plataforma que o pareamento grava), serializadas como a extensão grava o
  // slot `creds` (BufferJSON). As chaves nunca foram registradas no WhatsApp.
  const fixture = readFileSync(join(raiz, "test", "fixtures", "credenciais-baileys-7.2.1.json"), "utf8");

  it("as credenciais da 7.2.1 têm todos os campos que a 7.2.2 cria, com os mesmos tipos", () => {
    const antigas = JSON.parse(fixture, BufferJSON.reviver) as Record<string, unknown>;
    assert.equal((antigas.me as { name?: string }).name, "Autoteste");
    assert.equal(antigas.registered, false);
    const novas = initAuthCreds() as unknown as Record<string, unknown>;
    const tipo = (v: unknown) => (v === null ? "null" : Buffer.isBuffer(v) || v instanceof Uint8Array ? "bytes" : typeof v);
    for (const [campo, valor] of Object.entries(novas)) {
      if (valor === undefined) continue;
      assert.ok(campo in antigas, `a 7.2.2 cria "${campo}", que a 7.2.1 não gravava`);
      assert.equal(tipo(antigas[campo]), tipo(valor), campo);
    }
  });

  it("a sessão guardada pela 7.2.1 abre sem pedir pareamento: as mesmas credenciais chegam à Baileys e nada é apagado", async () => {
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
