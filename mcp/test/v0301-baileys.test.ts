// 0.30.1 (ticket 01): Baileys 7.2.0. O que mudou na biblioteca e toca a extensão, preso aqui
// (.scratch/robo-0.30.1/revisao-01-baileys.md). Nada toca a rede: o socket é o falso.
// Seams: as mensagens que chegam pelo socket falso, a config que o transporte passa à Baileys (o socket falso guarda o
// `config`), o banco e o pacote montado (scripts/copiar-wasm.mjs).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { getMessageSecretKeyId } from "@whiskeysockets/baileys";
import { conversaDoSegredo, ehStatus } from "../src/transporte.ts";
import { ANA, assentar, BETO, conectar, DONO, GRUPO, montar, OUTRO_GRUPO, pn, type Montagem } from "./ajuda.ts";
import { msg } from "./socket-falso.ts";

const require = createRequire(import.meta.url);
const raiz = join(import.meta.dirname, "..");

let m: Montagem | undefined;
afterEach(async () => {
  await m?.fechar();
  m = undefined;
});

describe("status de grupo (a 7.2.0 decifra o <status> de grupo e o entrega no messages.upsert)", () => {
  it("ehStatus reconhece isGroupStatus e statusKind; mensagem comum não é status", () => {
    assert.equal(ehStatus({ isGroupStatus: true }), true);
    assert.equal(ehStatus({ statusKind: "group" }), true);
    assert.equal(ehStatus({ statusKind: "personal" }), true);
    assert.equal(ehStatus({ statusKind: "channel" }), true);
    assert.equal(ehStatus({ key: {} }), false);
    assert.equal(ehStatus({ isGroupStatus: false, statusKind: undefined }), false);
    assert.equal(ehStatus(undefined), false);
  });

  it("status postado num grupo escolhido não é guardado; a mensagem comum do mesmo lote é", async () => {
    m = await montar();
    const s = await conectar(m);
    await assentar(m);
    const banco = (await m.ctx.nucleo()).banco;
    banco.permitirGrupo(GRUPO);
    s.mensagens([
      { ...msg({ jid: GRUPO, id: "STATUS1", texto: "status do grupo", participante: pn(BETO), nome: "Beto" }), isGroupStatus: true, statusKind: "group" } as never,
      { ...msg({ jid: GRUPO, id: "STATUS2", texto: "status do grupo pelo embrulho", participante: pn(BETO), nome: "Beto" }), isGroupStatus: true } as never,
      msg({ jid: GRUPO, id: "COMUM1", texto: "mensagem comum", participante: pn(BETO), nome: "Beto" }),
      msg({ jid: pn(ANA), id: "COMUM2", texto: "oi", nome: "Ana" }),
    ]);
    await assentar(m);
    const ids = banco.lerMensagens(GRUPO).map((x) => x.id);
    assert.ok(ids.includes("COMUM1"));
    assert.equal(ids.includes("STATUS1"), false);
    assert.equal(ids.includes("STATUS2"), false);
    assert.ok(banco.lerMensagens(pn(ANA)).some((x) => x.id === "COMUM2"));
  });
});

describe("message-secret (a 7.2.0 guarda o segredo de cada mensagem no armazenamento de chaves)", () => {
  it("conversaDoSegredo tira a conversa do id da Baileys, com os escapes", () => {
    const id = getMessageSecretKeyId({ remoteJid: GRUPO, participant: pn(BETO), id: "AB_C%1", fromMe: false }, pn(DONO))!;
    assert.equal(conversaDoSegredo(id), GRUPO);
    assert.equal(conversaDoSegredo(getMessageSecretKeyId({ remoteJid: pn(ANA), id: "X1", fromMe: true }, pn(DONO))!), pn(ANA));
    assert.equal(conversaDoSegredo("sem-formato"), undefined);
    assert.equal(conversaDoSegredo("a_b_c_d"), undefined);
    assert.equal(conversaDoSegredo("%zz_b_c"), undefined);
  });

  it("o armazenamento cifrado aceita o tipo novo e devolve o segredo igual; de grupo não escolhido ou contato \"nunca ler\", nada é gravado", async () => {
    m = await montar();
    const s = await conectar(m);
    await assentar(m);
    const banco = (await m.ctx.nucleo()).banco;
    banco.permitirGrupo(GRUPO);
    banco.bloquear(pn(BETO));
    const chaves = s.config.auth!.keys;
    const idDe = (remoteJid: string, participant?: string) => getMessageSecretKeyId({ remoteJid, id: "ID1", fromMe: false, ...(participant ? { participant } : {}) }, pn(DONO))!;
    const secret = new Uint8Array(32).map((_, i) => i);
    const registro = { secret, timestampS: 1_765_000_000 };
    const permitidos = [idDe(GRUPO, pn(BETO)), idDe(pn(ANA))];
    const recusados = [idDe(OUTRO_GRUPO, pn(ANA)), idDe(pn(BETO)), idDe("status@broadcast", pn(ANA)), "sem-formato"];
    await chaves.set({ "message-secret": Object.fromEntries([...permitidos, ...recusados].map((id) => [id, registro])) });
    const lido = await chaves.get("message-secret", [...permitidos, ...recusados, "nao-existe"]);
    assert.deepEqual(Object.keys(lido).sort(), [...permitidos].sort());
    assert.deepEqual(Buffer.from(lido[permitidos[0]!]!.secret), Buffer.from(secret));
    assert.equal(lido[permitidos[0]!]!.timestampS, 1_765_000_000);
    await chaves.set({ "message-secret": { [permitidos[0]!]: null } });
    assert.equal(permitidos[0]! in (await chaves.get("message-secret", [permitidos[0]!])), false);
  });
});

describe("pacote: o WASM do baileys-core vai ao lado do servidor", () => {
  it("o baileys-core lê o .wasm por import.meta.url; o prebuild copia simd e nosimd para mcpb/server/wasm/", () => {
    const pacote = JSON.parse(readFileSync(join(raiz, "package.json"), "utf8")) as { scripts: Record<string, string> };
    assert.match(pacote.scripts.prebuild!, /copiar-wasm\.mjs/);
    const fonte = readFileSync(join(dirname(require.resolve("baileys-core")), "index.js"), "utf8");
    assert.match(fonte, /new URL\("\.\/wasm\/simd\.wasm", import\.meta\.url\)/);
    assert.match(fonte, /new URL\("\.\/wasm\/nosimd\.wasm", import\.meta\.url\)/);
    execFileSync(process.execPath, [join(raiz, "scripts", "copiar-wasm.mjs")], { stdio: "ignore" });
    const origem = join(dirname(require.resolve("baileys-core")), "wasm");
    for (const f of ["simd.wasm", "nosimd.wasm"]) {
      assert.ok(readFileSync(join(raiz, "mcpb", "server", "wasm", f)).equals(readFileSync(join(origem, f))), f);
    }
  });

  it("partes opcionais da Baileys seguem fora: sharp, jimp, link-preview-js e better-sqlite3 não estão nas dependências", () => {
    const pacote = JSON.parse(readFileSync(join(raiz, "package.json"), "utf8")) as { dependencies: Record<string, string> };
    for (const p of ["sharp", "jimp", "link-preview-js", "better-sqlite3"]) assert.equal(p in pacote.dependencies, false, p);
  });
});
