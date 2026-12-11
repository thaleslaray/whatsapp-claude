// 0.31.0 (ticket 05): Baileys 7.2.1. O que a 7.2.1 muda e toca a extensão, preso aqui
// (notas: https://baileys.wiki/pt-BR/release-notes/v7-2-1; o destino de cada mudança está em docs/decisoes.md, "Decisões
// delegadas no ticket 05 (0.31.0)").
// Nada toca a rede: o socket é o falso.
// Seams: a config e as credenciais que o transporte passa à Baileys (o socket falso guarda o `config`), as mensagens que
// chegam pelo socket falso, o que o transporte entrega ao `sendMessage`, o banco, o package.json e o lock.

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { BufferJSON, generateWAMessage, initAuthCreds, nodeMessageSecretCrypto, proto, type WAMessage } from "@whiskeysockets/baileys";
import { converterMensagem } from "../src/conversao.ts";
import { ANA, assentar, BETO, chamar, chamarCru, clicar, conectar, conectarCliente, DONO, GRUPO, ligarEnvio, montar, pn, textoDe, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const require = createRequire(import.meta.url);
const raiz = join(import.meta.dirname, "..");
type Obj = Record<string, unknown>;

let m: Montagem | undefined;
let fecharCliente: (() => Promise<void>) | undefined;
afterEach(async () => {
  await fecharCliente?.();
  fecharCliente = undefined;
  await m?.fechar();
  m = undefined;
});

const lerJson = <T>(caminho: string): T => JSON.parse(readFileSync(caminho, "utf8")) as T;
const pacote = () => lerJson<{ dependencies: Record<string, string>; scripts: Record<string, string> }>(join(raiz, "package.json"));
const lock = () => lerJson<{ packages: Record<string, { version: string; dependencies?: Record<string, string> }> }>(join(raiz, "package-lock.json"));

describe("versões e dependências da 7.2.1", () => {
  it("baileys-core 0.6.1, libsignal 7.0.1 e protococktail da faixa nova (3.1058448691 ou mais), como a 7.2.1 pede", () => {
    const l = lock();
    assert.equal(l.packages["node_modules/baileys-core"]?.version, "0.6.1");
    assert.equal(l.packages["node_modules/libsignal"]?.version, "7.0.1");
    const [maior, menor] = l.packages["node_modules/protococktail"]!.version.split(".").map(Number);
    assert.equal(maior, 3);
    assert.ok(menor! >= 1058448691, `protococktail ${l.packages["node_modules/protococktail"]!.version}`);
  });

  it("music-metadata saiu: não é dependência da Baileys, não está no lock nem instalado, e o build não o marca mais como externo", async () => {
    const daBaileys = lerJson<{ dependencies: Record<string, string>; peerDependencies?: Record<string, string> }>(require.resolve("@whiskeysockets/baileys/package.json"));
    assert.equal("music-metadata" in daBaileys.dependencies, false);
    assert.equal("music-metadata" in (daBaileys.peerDependencies ?? {}), false);
    assert.equal("node_modules/music-metadata" in lock().packages, false);
    await assert.rejects(import("music-metadata" as string), { code: "ERR_MODULE_NOT_FOUND" });
    const build = pacote().scripts.build!;
    assert.doesNotMatch(build, /music-metadata/);
    // Os opcionais que a 7.2.1 ainda tenta carregar seguem fora do pacote (externos no build).
    for (const p of ["sharp", "jimp", "audio-decode", "link-preview-js"]) assert.match(build, new RegExp(`--external:${p}(\\s|$)`), p);
  });

  it("a Baileys lê a duração do áudio sozinha: o código instalado não carrega mais o music-metadata", () => {
    const pasta = dirname(require.resolve("@whiskeysockets/baileys"));
    const media = readFileSync(join(pasta, "Utils", "messages-media.js"), "utf8");
    assert.doesNotMatch(media, /music-metadata/);
    assert.match(readFileSync(join(pasta, "Utils", "audio-duration.js"), "utf8"), /export/);
  });
});

describe("nunca aparecer online (#3088)", () => {
  it("a config chega à Baileys com markOnlineOnConnect false, e a 7.2.1 só manda presença no creds.update quando chega um nome novo", async () => {
    m = await montar();
    const s = await conectar(m);
    assert.equal(s.config.markOnlineOnConnect, false);
    // A correção da 7.2.1 (lib/Socket/socket.js): um creds.update sem nome mandava <presence/> sem atributo, que o
    // servidor lê como "disponível"; a conta aparecia online e o celular parava de notificar.
    const socket = readFileSync(join(dirname(require.resolve("@whiskeysockets/baileys")), "Socket", "socket.js"), "utf8");
    const trecho = socket.slice(socket.indexOf("ev.on('creds.update'"), socket.indexOf("ev.on('creds.update'") + 600);
    assert.match(trecho, /if \(name && creds\.me\?\.name !== name\)/);
    assert.match(trecho, /tag: 'presence'/);
  });
});

/** O voto cifrado como o celular manda (AES-GCM com a chave derivada do segredo da enquete), pelo código da Baileys. */
function votoCifrado(o: { segredo: Buffer; idDaEnquete: string; criador: string; votante: string; opcoes: string[] }): { encPayload: Uint8Array; encIv: Uint8Array } {
  const texto = proto.Message.PollVoteMessage.encode({ selectedOptions: o.opcoes.map((x) => createHash("sha256").update(Buffer.from(x)).digest()) }).finish();
  const encIv = randomBytes(12);
  const encPayload = nodeMessageSecretCrypto.encryptAddon(texto, o.segredo, encIv, o.idDaEnquete, { originalSender: o.criador, addonSender: o.votante }, "Poll Vote");
  return { encPayload: Uint8Array.from(encPayload as Uint8Array), encIv };
}

const enqueteV6 = (o: { pergunta: string; opcoes: string[]; segredo: Buffer; escolhas?: number; ocultos?: boolean }) => ({
  messageContextInfo: { messageSecret: o.segredo },
  pollCreationMessageV6: {
    name: o.pergunta,
    options: o.opcoes.map((optionName) => ({ optionName })),
    selectableOptionsCount: o.escolhas ?? 1,
    endTime: Math.floor(Date.now() / 1000) + 86_400,
    ...(o.ocultos ? { hideParticipantName: true } : {}),
  },
});

const voto = (de: { jid: string; deMim?: boolean; participante?: string }, enquete: { jid: string; id: string; fromMe: boolean; participante?: string }, v: { encPayload: Uint8Array; encIv: Uint8Array }) =>
  msg({
    jid: de.jid,
    ...(de.deMim ? { deMim: true } : {}),
    ...(de.participante ? { participante: de.participante } : {}),
    message: {
      pollUpdateMessage: {
        pollCreationMessageKey: { remoteJid: enquete.jid, id: enquete.id, fromMe: enquete.fromMe, ...(enquete.participante ? { participant: enquete.participante } : {}) },
        vote: v,
        senderTimestampMs: Date.now(),
      },
    },
  });

async function cenario(): Promise<{ c: Awaited<ReturnType<typeof conectarCliente>>["cliente"]; s: SocketFalso }> {
  m = await montar();
  const s = await conectar(m);
  const { cliente, fechar } = await conectarCliente(m.ctx);
  fecharCliente = fechar;
  return { c: cliente, s };
}

describe("enquete da versão nova, com data de término ou votantes ocultos (#3068)", () => {
  it("converterMensagem lê a V6 e a V5 como as outras: pergunta, opções, escolhas e segredo", () => {
    const segredo = randomBytes(32);
    for (const versao of ["pollCreationMessageV6", "pollCreationMessageV5"] as const) {
      const { pollCreationMessageV6: corpo, ...resto } = enqueteV6({ pergunta: "Qual dia?", opcoes: ["Sábado", "Domingo"], segredo, escolhas: 1, ocultos: true });
      const m = converterMensagem(msg({ jid: pn(ANA), id: `E-${versao}`, message: { ...resto, [versao]: corpo } }), { ts: 1, grupo: false });
      assert.equal(m?.tipo, "enquete", versao);
      assert.equal(m?.texto, "Qual dia?");
      assert.deepEqual(m?.enquete, { opcoes: ["Sábado", "Domingo"], escolhas: 1, segredo: segredo.toString("base64") }, versao);
    }
  });

  it("conversa individual: a V6 recebida é guardada e os votos (da pessoa e do dono) são abertos e somados", async () => {
    const { c, s } = await cenario();
    const segredo = randomBytes(32);
    s.mensagens([msg({ jid: pn(ANA), id: "ENQ6", nome: "Ana", message: enqueteV6({ pergunta: "Pizza ou sushi?", opcoes: ["Pizza", "Sushi"], segredo, escolhas: 0 }) })]);
    await assentar(m!);
    const enquete = { jid: pn(ANA), id: "ENQ6", fromMe: false };
    s.mensagens([
      voto({ jid: pn(ANA) }, enquete, votoCifrado({ segredo, idDaEnquete: "ENQ6", criador: pn(ANA), votante: pn(ANA), opcoes: ["Pizza", "Sushi"] })),
      voto({ jid: pn(ANA), deMim: true }, enquete, votoCifrado({ segredo, idDaEnquete: "ENQ6", criador: pn(ANA), votante: pn(DONO), opcoes: ["Sushi"] })),
    ]);
    await assentar(m!);
    const lidas = (await chamar(c, "wa_ler_conversa", { conversa: pn(ANA) })).mensagens as Obj[];
    const e = lidas.find((x) => x.tipo === "enquete")!;
    assert.ok(e, JSON.stringify(lidas));
    assert.deepEqual(e.enquete, { escolha: "multipla", votantes: 2, resultado: [{ opcao_numero: 1, votos: 1 }, { opcao_numero: 2, votos: 2 }] });
    assert.deepEqual((e.conteudo_de_terceiros as Obj).enquete_opcoes, ["Pizza", "Sushi"]);
    assert.equal((e.conteudo_de_terceiros as Obj).texto, "Pizza ou sushi?");
    // Nunca quem votou em quê, nem o segredo.
    const tudo = JSON.stringify(lidas);
    assert.ok(!tudo.includes(segredo.toString("base64")));
  });

  it("grupo escolhido, V6 com votantes ocultos: o voto troca o anterior da mesma pessoa e o resultado é só o total", async () => {
    const { c, s } = await cenario();
    (await m!.ctx.nucleo()).banco.permitirGrupo(GRUPO);
    const segredo = randomBytes(32);
    s.mensagens([msg({ jid: GRUPO, id: "ENQ6G", participante: pn(BETO), nome: "Beto", message: enqueteV6({ pergunta: "Reunião?", opcoes: ["Sim", "Não"], segredo, ocultos: true }) })]);
    await assentar(m!);
    const enquete = { jid: GRUPO, id: "ENQ6G", fromMe: false, participante: pn(BETO) };
    const cifrar = (votante: string, opcoes: string[]) => votoCifrado({ segredo, idDaEnquete: "ENQ6G", criador: pn(BETO), votante, opcoes });
    s.mensagens([
      voto({ jid: GRUPO, participante: pn(ANA) }, enquete, cifrar(pn(ANA), ["Não"])),
      voto({ jid: GRUPO, participante: pn(BETO) }, enquete, cifrar(pn(BETO), ["Sim"])),
      voto({ jid: GRUPO, participante: pn(ANA) }, enquete, cifrar(pn(ANA), ["Sim"])),
    ]);
    await assentar(m!);
    const e = ((await chamar(c, "wa_ler_conversa", { conversa: GRUPO })).mensagens as Obj[]).find((x) => x.tipo === "enquete")!;
    assert.deepEqual(e.enquete, { escolha: "unica", votantes: 2, resultado: [{ opcao_numero: 1, votos: 2 }, { opcao_numero: 2, votos: 0 }] });
  });
});

describe("figurinha com som (#3064)", () => {
  it("chega como figurinha, com a mídia para abrir (na 7.2.0 era um audioStickerMessage desconhecido, que se perdia)", async () => {
    const { c, s } = await cenario();
    const sticker = {
      url: "https://mmg.whatsapp.net/v/t62.15575-24/figurinha.enc",
      directPath: "/v/t62.15575-24/figurinha.enc",
      mediaKey: randomBytes(32),
      fileSha256: randomBytes(32),
      fileEncSha256: randomBytes(32),
      mimetype: "image/webp",
      fileLength: 20_000,
      audioMessage: { mimetype: "audio/ogg; codecs=opus", seconds: 2 },
    };
    s.mensagens([msg({ jid: pn(ANA), id: "FIGSOM", nome: "Ana", message: { audioStickerMessage: { message: { stickerMessage: sticker } } } })]);
    await assentar(m!);
    const f = ((await chamar(c, "wa_ler_conversa", { conversa: pn(ANA) })).mensagens as Obj[]).find((x) => x.id === "FIGSOM");
    assert.ok(f, "a figurinha com som não foi guardada");
    assert.equal(f.tipo, "figurinha");
    const guardada = (await m!.ctx.nucleo()).banco.lerMensagens(pn(ANA)).find((x) => x.id === "FIGSOM")!;
    assert.equal(guardada.midia?.baixavel, true);
    assert.equal(guardada.midia?.mimetype, "image/webp");
  });
});

describe("citação em conversa individual (#3091)", () => {
  it("a resposta citando sai sem remoteJid na citação, inclusive quando a chave citada traz o aparelho", async () => {
    const { c, s } = await cenario();
    s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "oi", nome: "Ana" })]);
    await assentar(m!);
    await ligarEnvio(c);
    const r = await clicar(c, await chamarCru(c, "wa_responder", { conversa: ANA, texto: "resposta", citar: "A1" }));
    assert.equal(r.isError, undefined, textoDe(r));
    const [jid, conteudo, opcoes] = s.chamadas.find((x) => x.metodo === "sendMessage")!.args as [string, { text: string }, { quoted: WAMessage; messageId: string }];
    // O que a Baileys instalada monta com o que o transporte passou.
    const montada = await generateWAMessage(jid, conteudo, { userJid: `${DONO}:7@s.whatsapp.net`, quoted: opcoes.quoted, messageId: opcoes.messageId } as never);
    const contexto = montada.message?.extendedTextMessage?.contextInfo;
    assert.equal(contexto?.stanzaId, "A1");
    assert.equal(contexto?.remoteJid ?? undefined, undefined);
    // A correção da 7.2.1: a mesma conversa com o sufixo do aparelho não é "outra conversa" (os celulares escondiam a citação).
    const comAparelho = { ...opcoes.quoted, key: { ...opcoes.quoted.key, remoteJid: `${ANA}:3@s.whatsapp.net` } };
    const montada2 = await generateWAMessage(jid, conteudo, { userJid: `${DONO}:7@s.whatsapp.net`, quoted: comAparelho, messageId: "X2" } as never);
    assert.equal(montada2.message?.extendedTextMessage?.contextInfo?.remoteJid ?? undefined, undefined);
  });
});

describe("login guardado da 7.2.0", () => {
  // test/fixtures/credenciais-baileys-7.2.0.json: as credenciais de um aparelho FALSO, geradas pela Baileys 7.2.0 (o
  // `initAuthCreds` dela, mais o `me` e a plataforma que o pareamento grava) e serializadas como a extensão grava o slot
  // `creds` (BufferJSON). As chaves nunca foram registradas no WhatsApp.
  const fixture = readFileSync(join(raiz, "test", "fixtures", "credenciais-baileys-7.2.0.json"), "utf8");

  it("as credenciais da 7.2.0 têm todos os campos que a 7.2.1 cria, com os mesmos tipos", () => {
    const antigas = JSON.parse(fixture, BufferJSON.reviver) as Record<string, unknown>;
    const novas = initAuthCreds() as unknown as Record<string, unknown>;
    const tipo = (v: unknown) => (v === null ? "null" : Buffer.isBuffer(v) || v instanceof Uint8Array ? "bytes" : typeof v);
    for (const [campo, valor] of Object.entries(novas)) {
      // Campo que nasce vazio (`pairingCode`) não vai para o JSON gravado, nem na 7.2.0 nem na 7.2.1.
      if (valor === undefined) continue;
      assert.ok(campo in antigas, `a 7.2.1 cria "${campo}", que a 7.2.0 não gravava`);
      assert.equal(tipo(antigas[campo]), tipo(valor), campo);
    }
  });

  it("a sessão guardada pela 7.2.0 abre sem pedir pareamento: as mesmas credenciais chegam à Baileys e nada é apagado", async () => {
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
    const estado = m.ctx.transporte!.estado();
    assert.equal(estado.situacao, "conectado", JSON.stringify(estado));
    const guardadas = JSON.parse((await sessao.get("creds"))!, BufferJSON.reviver) as { noiseKey: { public: Buffer } };
    assert.deepEqual(guardadas.noiseKey.public, antigas.noiseKey.public, "a sessão guardada foi trocada");
  });
});
