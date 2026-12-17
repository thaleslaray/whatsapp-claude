// 0.26.3 (ticket 07): Baileys 7.0.2 e libsignal 6.0.1, versões de segurança. Um bloco por aviso da 7.0.2, conferindo o que a
// extensão faz por conta própria (download e decifragem de mídia, atendimento ao pedido de reenvio, filtro do console, prévia de
// link e o socket dos testes). A revisão ponto a ponto está em .scratch/robo-0.26/revisao-07-baileys.md.
// Nada toca a rede: o fetch da mídia é falso e o socket é o falso.
// Seams: as funções públicas de midia.ts (enderecoParaBaixar, baixarCifrado, decifrarMidia), a configuração que o transporte passa
// à Baileys (o socket falso guarda o `config`), as mensagens que chegam pelo socket falso e os pacotes instalados.

import assert from "node:assert/strict";
import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { generateLinkPreviewIfRequired, getMediaKeys, getUrlInfo } from "@whiskeysockets/baileys";
import { baixarCifrado, decifrarMidia, enderecoParaBaixar, ErroDeMidia } from "../src/midia.ts";
import { ANA, assentar, conectar, montar, pn, type Montagem } from "./ajuda.ts";
import { msg } from "./socket-falso.ts";

const require = createRequire(import.meta.url);
const raiz = join(import.meta.dirname, "..");

let m: Montagem | undefined;
afterEach(async () => {
  await m?.fechar();
  m = undefined;
});

async function cifrar(plano: Buffer) {
  const mediaKey = randomBytes(32);
  const k = await getMediaKeys(mediaKey, "document");
  const c = createCipheriv("aes-256-cbc", k.cipherKey!, k.iv!);
  const enc = Buffer.concat([c.update(plano), c.final()]);
  const mac = createHmac("sha256", k.macKey!).update(k.iv!).update(enc).digest().subarray(0, 10);
  return { chave: mediaKey.toString("base64"), arquivo: Buffer.concat([enc, mac]) };
}

describe("versões instaladas", () => {
  // 0.30.1: a Baileys subiu para a 7.2.0 (e a libsignal para a 7.0.1, que a 7.2.0 pede); o teste segue prendendo a versão
  // exata, agora a nova (.scratch/robo-0.30.1/revisao-01-baileys.md). As correções da 7.0.2 e da 6.0.1 continuam nelas.
  // 0.31.0, ticket 05: a Baileys subiu para a 7.2.1 (a libsignal continua 7.0.1); o resto da 7.2.1 está em
  // test/v0310-baileys-721.test.ts.
  // 0.31.3, ticket 01: a Baileys subiu para a 7.2.2 (a libsignal continua 7.0.1), que corrige o GHSA-gr39-hf76-ppfv; o resto
  // da 7.2.2 está em test/v0313-baileys-722.test.ts.
  // 0.32.2, ticket 01: a Baileys subiu para a 7.2.3 (a libsignal continua 7.0.1), sem aviso de segurança novo; o resto da
  // 7.2.3 está em test/v0322-baileys-723.test.ts.
  it("Baileys 7.2.3 exata no package.json e no lock, com a libsignal 7.0.1", () => {
    const pacote = JSON.parse(readFileSync(join(raiz, "package.json"), "utf8")) as { dependencies: Record<string, string> };
    assert.equal(pacote.dependencies["@whiskeysockets/baileys"], "7.2.3");
    const lock = JSON.parse(readFileSync(join(raiz, "package-lock.json"), "utf8")) as { packages: Record<string, { version: string }> };
    assert.equal(lock.packages["node_modules/@whiskeysockets/baileys"]?.version, "7.2.3");
    assert.equal(lock.packages["node_modules/libsignal"]?.version, "7.0.1");
    assert.equal((require("@whiskeysockets/baileys/package.json") as { version: string }).version, "7.2.3");
    assert.equal((require("libsignal/package.json") as { version: string }).version, "7.0.1");
  });
});

describe("GHSA-j837: mídia só do host do WhatsApp, por https, com o MAC conferido", () => {
  it("url de outro host, sem https, com porta ou usuário não serve de host: nada é baixado", () => {
    for (const url of ["https://atacante.example/x", "http://mmg.whatsapp.net/x", "https://mmg.whatsapp.net:8443/x", "https://u:s@mmg.whatsapp.net/x", "https://a.whatsapp.net/x"]) {
      assert.equal(enderecoParaBaixar("/v/t62/abc", url), undefined, url);
    }
    assert.equal(enderecoParaBaixar("/v/t62/abc", "https://mmg-fna.whatsapp.net/x"), "https://mmg-fna.whatsapp.net/v/t62/abc");
  });

  it("caminho que não começa com UMA barra é recusado; o que vem depois da barra nunca troca o host", () => {
    for (const caminho of ["@atacante.example/x", ".atacante.example/x", "//atacante.example/x", "atacante.example/x"]) {
      assert.equal(enderecoParaBaixar(caminho), undefined, caminho);
    }
    for (const caminho of ["/\\atacante.example/x", "/\t/atacante.example/x", "/@atacante.example/x"]) {
      const endereco = enderecoParaBaixar(caminho);
      assert.ok(endereco, caminho);
      assert.equal(new URL(endereco).host, "mmg.whatsapp.net", caminho);
    }
  });

  it("o download não segue redirecionamento nenhum (mais estrito que os 5 da 7.0.2)", async () => {
    const pedidos: RequestInit[] = [];
    const buscar = (async (_url: string | URL | Request, init?: RequestInit) => {
      pedidos.push(init ?? {});
      throw new TypeError("redirect mode is set to error");
    }) as typeof fetch;
    await assert.rejects(baixarCifrado("https://mmg.whatsapp.net/v/x", buscar, 1024));
    assert.equal(pedidos[0]?.redirect, "error");
  });

  it("MAC errado ou arquivo cortado: recusa antes de entregar qualquer byte", async () => {
    const { chave, arquivo } = await cifrar(Buffer.from("conteúdo do documento"));
    assert.deepEqual(await decifrarMidia(arquivo, chave, "document"), Buffer.from("conteúdo do documento"));
    const adulterado = Buffer.from(arquivo);
    adulterado[0]! ^= 1;
    await assert.rejects(decifrarMidia(adulterado, chave, "document"), ErroDeMidia);
    await assert.rejects(decifrarMidia(arquivo.subarray(0, arquivo.length - 1), chave, "document"), ErroDeMidia);
    await assert.rejects(decifrarMidia(arquivo.subarray(0, arquivo.length - 10), chave, "document"), ErroDeMidia);
  });
});

describe("GHSA-mpch: conexão que cai no meio do download não derruba o processo", () => {
  it("o erro chega como promessa rejeitada para quem chamou, sem exceção solta", async () => {
    const soltos: unknown[] = [];
    const aoSoltar = (e: unknown) => soltos.push(e);
    process.on("uncaughtException", aoSoltar);
    process.on("unhandledRejection", aoSoltar);
    try {
      const buscar = (async () => {
        let enviado = false;
        const corpo = new ReadableStream<Uint8Array>({
          pull(c) {
            if (!enviado) {
              enviado = true;
              c.enqueue(new Uint8Array(64));
            } else c.error(new TypeError("terminated"));
          },
        });
        return new Response(corpo, { status: 200 });
      }) as typeof fetch;
      await assert.rejects(baixarCifrado("https://mmg.whatsapp.net/v/x", buscar, 1024), /terminated/);
      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(soltos, []);
    } finally {
      process.off("uncaughtException", aoSoltar);
      process.off("unhandledRejection", aoSoltar);
    }
  });
});

describe("GHSA-mchp: pedido de reenvio só com mensagem que o próprio aparelho mandou", () => {
  it("mensagem recebida nunca volta pelo getMessage, nem com fromMe forjado; o cache da Baileys segue desligado", async () => {
    m = await montar();
    const s = await conectar(m);
    await assentar(m);
    s.mensagens([msg({ jid: pn(ANA), id: "RECEBIDA1", texto: "texto da Ana", nome: "Ana" })]);
    await assentar(m);
    assert.equal(s.config.enableRecentMessageCache, false);
    const getMessage = s.config.getMessage!;
    assert.equal(await getMessage({ remoteJid: pn(ANA), id: "RECEBIDA1", fromMe: true }), undefined);
    assert.equal(await getMessage({ remoteJid: pn(ANA), id: "RECEBIDA1", fromMe: false }), undefined);
    assert.equal(await getMessage({ remoteJid: pn(ANA), id: "RECEBIDA1" }), undefined);
  });
});

describe("GHSA-xq6x: o handshake confere o certificado do WhatsApp", () => {
  it("o transporte não troca a raiz do certificado nem o endereço do servidor (a raiz é só para servidor de teste)", async () => {
    m = await montar();
    await m.ctx.partida();
    const config = m.socket().config as Record<string, unknown>;
    assert.equal("noiseCertificateRoot" in config, false);
    assert.equal("waWebSocketUrl" in config, false);
  });
});

describe("GHSA-cwvh: a extensão não gera prévia de link", () => {
  it("link-preview-js não está instalado nem vai no pacote: a Baileys não busca a página e a mensagem sai sem prévia", async () => {
    const pacote = JSON.parse(readFileSync(join(raiz, "package.json"), "utf8")) as { dependencies: Record<string, string>; scripts: Record<string, string> };
    assert.equal("link-preview-js" in pacote.dependencies, false);
    assert.match(pacote.scripts.build!, /--external:link-preview-js/);
    await assert.rejects(import("link-preview-js" as string), { code: "ERR_MODULE_NOT_FOUND" });
    // A Baileys tenta carregar o pacote antes de qualquer requisição: sem ele, nem chega a buscar o endereço.
    await assert.rejects(getUrlInfo("http://169.254.169.254/latest/meta-data"), { code: "ERR_MODULE_NOT_FOUND" });
    assert.equal(await generateLinkPreviewIfRequired("veja http://169.254.169.254/latest/meta-data", (t) => getUrlInfo(t), undefined), undefined);
    m = await montar();
    await m.ctx.partida();
    const config = m.socket().config as Record<string, unknown>;
    assert.equal("generateHighQualityLinkPreview" in config, false);
  });
});

describe("libsignal (GHSA-26m9): a sessão não aparece no registro", () => {
  // 0.30.1: a libsignal 7 é outra (reescrita sobre o baileys-core) e não tem mais `SessionRecord`: o teste da 6.0.1
  // (util.inspect da entrada de sessão) não tem mais o que inspecionar. O que ele prendia, a sessão não ir para o console,
  // passa a ser conferido na fonte: a libsignal 7 não chama o console em lugar nenhum (registra pelo logger que recebe).
  // O filtro próprio do console continua provado em revisao.test.ts (A2).
  it("o código da libsignal instalada não escreve no console", () => {
    const pasta = join(dirname(require.resolve("libsignal")), "..");
    const arquivos = [join(pasta, "esm"), join(pasta, "cjs")].flatMap((p) => readdirSync(p).filter((f) => f.endsWith(".js")).map((f) => join(p, f)));
    assert.ok(arquivos.length > 10, "a libsignal não está onde o teste procura");
    for (const f of arquivos) assert.doesNotMatch(readFileSync(f, "utf8"), /\bconsole\s*\./, f);
  });
});
