// O cartão, que desde a 0.27.0 é só do pareamento: endereços (com versão e o apelido fixo), as duas chaves do
// resourceUri, a visibilidade das ferramentas da tela, o HTML (rodapé com a versão, "Ver detalhes", sem o texto editável
// nem o lote, que saíram com o cartão das mensagens), e a lógica da tela sem DOM: a mensagem do chat, cartão recriado
// que se ajusta e acompanhamento do QR.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "node:test";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { URI_TELA, URI_TELA_FIXA } from "../src/escrita.ts";
import { HTML_CONFIRMAR } from "../src/ui-gerada.ts";
import { VERSAO_SERVIDOR } from "../src/versao.ts";
import { confirmacaoPeloChat, destinatario, mensagemDeConfirmacao, separarDetalhes } from "../ui/edicao.js";
import { acompanharPareamento, etapaFinal, fraseDaEtapa, INSTRUCAO_DO_CELULAR, lerEtapa, rotuloDaContagem, segundosQueFaltam } from "../ui/pareamento.js";
import { aguardarEnvio, planoDaSituacao } from "../ui/situacao.js";
import { ANA, assentar, chamarCru, conectar, conectarCliente, ligarEnvio, montar, pedidoDa, pn, type Montagem } from "./ajuda.ts";
import { msg } from "./socket-falso.ts";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
let m: Montagem | undefined;
let fecharCliente: (() => Promise<void>) | undefined;
afterEach(async () => {
  await fecharCliente?.();
  fecharCliente = undefined;
  await m?.fechar();
  m = undefined;
});

async function cliente() {
  m = await montar();
  const s = await conectar(m);
  s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "oi", nome: "Ana" })]);
  await assentar(m);
  const { cliente: c, fechar } = await conectarCliente(m.ctx);
  fecharCliente = fechar;
  return c;
}

describe("endereço e registro do cartão", () => {
  it("versão no endereço (sem pontos no caminho) e o apelido fixo para sempre", () => {
    assert.equal(URI_TELA, `ui://whatsapp/confirmar-v${VERSAO_SERVIDOR.replaceAll(".", "-")}.html`);
    assert.match(URI_TELA.slice("ui://whatsapp/".length), /^confirmar-v[0-9-]+\.html$/);
    assert.equal(URI_TELA_FIXA, "ui://whatsapp/confirmar.html");
  });

  it("a versão do servidor é a do package.json (a do rodapé do cartão)", () => {
    const pacote = JSON.parse(readFileSync(join(RAIZ, "package.json"), "utf8")) as { version: string };
    assert.equal(VERSAO_SERVIDOR, pacote.version);
    assert.ok(HTML_CONFIRMAR.includes(`v${VERSAO_SERVIDOR}</p>`), "rodapé com a versão");
  });

  it("só o pareamento tem cartão: ele manda as duas chaves (_meta.ui.resourceUri e ui/resourceUri); as da tela ficam escondidas do modelo; as do formulário não anunciam cartão", async () => {
    const c = await cliente();
    const ferramentas = (await c.listTools()).tools as Array<{ name: string; _meta?: Record<string, unknown> }>;
    const comCartao = ["wa_parear", "wa_confirmar", "wa_qr"];
    for (const nome of ["wa_envio", "wa_responder", "wa_desconectar", "wa_responder_lote", "wa_robo", "wa_cancelar"]) {
      assert.equal(ferramentas.find((x) => x.name === nome)!._meta?.ui, undefined, `${nome}: sem cartão`);
    }
    const daTela = ["wa_confirmar_tela", "wa_cancelar_pedido", "wa_estado_pedido_tela", "wa_estado_pareamento_tela"];
    for (const nome of [...comCartao, ...daTela]) {
      const f = ferramentas.find((x) => x.name === nome)!;
      assert.equal((f._meta?.ui as { resourceUri?: string }).resourceUri, URI_TELA, `${nome}: _meta.ui.resourceUri`);
      assert.equal(f._meta?.["ui/resourceUri"], URI_TELA, `${nome}: chave antiga`);
    }
    const visiveis = ferramentas.filter((f) => ((f._meta?.ui as { visibility?: string[] } | undefined)?.visibility ?? ["model", "app"]).includes("model")).map((f) => f.name);
    for (const nome of daTela) {
      assert.ok(!visiveis.includes(nome), `${nome} não pode ser visível ao modelo`);
      assert.deepEqual((ferramentas.find((x) => x.name === nome)!._meta?.ui as { visibility: string[] }).visibility, ["app"]);
    }
    for (const nome of [...comCartao, "wa_confirmar", "wa_cancelar", "wa_estado"]) assert.ok(visiveis.includes(nome), `${nome} deveria estar visível`);
  });

  it("o cartão é servido nos dois endereços, igual, como MCP App", async () => {
    const c = await cliente();
    const uris = (await c.listResources()).resources.map((r) => r.uri);
    assert.ok(uris.includes(URI_TELA) && uris.includes(URI_TELA_FIXA));
    const novo = (await c.readResource({ uri: URI_TELA })).contents as Array<{ mimeType?: string; text?: string; _meta?: unknown }>;
    const fixo = (await c.readResource({ uri: URI_TELA_FIXA })).contents as Array<{ mimeType?: string; text?: string; _meta?: unknown }>;
    assert.equal(novo[0]?.mimeType, RESOURCE_MIME_TYPE);
    assert.equal(fixo[0]?.text, novo[0]?.text);
    assert.deepEqual(fixo[0]?._meta, novo[0]?._meta);
    const html = novo[0]?.text ?? "";
    for (const trecho of [
      "wa_confirmar_tela", "wa_cancelar_pedido", "wa_estado_pedido_tela", "wa_estado_pareamento_tela", "serverTools",
      "Confirmo o pedido ", "Cancelo o pedido ", "Ver detalhes", "Clique uma vez e espere", "Mostrar novo QR", "Já escaneei",
      "Aparelhos conectados > Conectar aparelho", "prefers-color-scheme: dark", "--color-background-primary",
    ]) {
      assert.ok(html.includes(trecho), `o cartão não contém "${trecho}"`);
    }
    // 0.27.0: o cartão das mensagens saiu (texto editável, lote, arquivo, "De outra pessoa").
    for (const fora of ["você pode editar", "Enviar todas", "campo-texto", "com este texto", "Últimas mensagens que você recebeu"]) {
      assert.ok(!html.includes(fora), `o cartão ainda contém "${fora}"`);
    }
  });
});

describe("o que o cartão do pareamento manda e mostra", () => {
  it("mensagem da aba Code (sem serverTools): só o id e o código de conversa, nunca texto", () => {
    assert.equal(mensagemDeConfirmacao("ab12", "c0d1"), "Confirmo o pedido ab12, código c0d1.");
    assert.doesNotMatch(confirmacaoPeloChat("ab12", "0".repeat(32)), /com este texto|0{32}/);
  });

  it("para quem (o resumo do registro) e \"Ver detalhes\"", () => {
    assert.equal(destinatario({ alvo: "+55 11 91234-5678 · c_1", conteudo_de_terceiros: { nome: "Ana" } }), "Ana (+55 11 91234-5678 · c_1)");
    assert.equal(destinatario({ alvo: "este Mac" }), "este Mac");
    assert.deepEqual(separarDetalhes(["Aviso: cuidado", "a", "b"]), { aVista: ["Aviso: cuidado"], recolhidas: ["a", "b"] });
    assert.deepEqual(separarDetalhes(["só uma"]), { aVista: ["só uma"], recolhidas: [] });
  });
});

describe("o cartão recriado pelo app se ajusta", () => {
  it("pergunta o estado do pedido de pareamento e decide: pendente fica; cancelado, inexistente e pedido do formulário travam", async () => {
    m = await montar({ pareada: false });
    await m.ctx.partida();
    const { cliente: c, fechar } = await conectarCliente(m.ctx);
    fecharCliente = fechar;
    const previa = await chamarCru(c, "wa_parear", {});
    const { id } = pedidoDa(previa);
    const consultar = (pedido: string) => chamarCru(c, "wa_estado_pedido_tela", { id: pedido });

    assert.equal(planoDaSituacao(await consultar(id), "parear").acao, "nada", "pendente: o cartão fica como está");
    await chamarCru(c, "wa_cancelar_pedido", { id });
    assert.equal(planoDaSituacao(await consultar(id), "parear").acao, "travar");
    assert.equal(planoDaSituacao(await consultar("naoexiste"), "parear").acao, "travar");
  });

  it("o pedido do formulário não existe para o cartão (wa_estado_pedido_tela diz inexistente)", async () => {
    const c = await cliente();
    await ligarEnvio(c);
    const formulario = await chamarCru(c, "wa_responder", { conversa: ANA, texto: "oi" });
    const estado = await chamarCru(c, "wa_estado_pedido_tela", { id: pedidoDa(formulario).id });
    assert.equal(estado.structuredContent?.estado, "inexistente");
  });

  it("pareamento já confirmado: o cartão recriado volta a acompanhar o QR", () => {
    const plano = planoDaSituacao({ structuredContent: { estado: "usado", tipo: "parear", resultado: {} } }, "parear");
    assert.equal(plano.acao, "parear");
    assert.equal(planoDaSituacao({ isError: true }).acao, "nada", "consulta que falhou: o cartão fica como está");
  });

  it("\"enviando\": espera de 2 em 2 s até voltar", async () => {
    let agora = 0;
    const respostas = [{ structuredContent: { estado: "enviando" } }, { structuredContent: { estado: "usado", tipo: "responder" } }];
    let i = 0;
    const fim = await aguardarEnvio({ consultar: async () => respostas[i++], esperar: async (ms) => void (agora += ms), agora: () => agora });
    assert.equal((fim as { structuredContent: { estado: string } }).structuredContent.estado, "usado");
    assert.equal(agora, 4000);
  });
});

describe("acompanhamento do QR no cartão", () => {
  it("lê a etapa, a matriz do QR (validada) e a contagem", () => {
    const matriz = { tamanho: 21, linhas: Array.from({ length: 21 }, (_, i) => (i % 2 ? "1" : "0").repeat(21)) };
    const e = lerEtapa({ structuredContent: { etapa: "qr", segundos_restantes: 42.7 }, _meta: { qr_matriz: matriz } })!;
    assert.deepEqual(e, { etapa: "qr", matriz, segundos: 42, conectadoComo: "", mensagem: "" });
    assert.equal(lerEtapa({ structuredContent: { etapa: "qr" }, _meta: { qr_imagem: "data:image/svg+xml;base64,PHN2Zy8+" } })!.matriz, null, "imagem não vale mais");
    assert.equal(lerEtapa({ structuredContent: { etapa: "qr" }, _meta: { qr_matriz: { tamanho: 21, linhas: ["x"] } } })!.matriz, null, "matriz inválida");
    assert.equal(lerEtapa({ structuredContent: { etapa: "outra" } }), null);
    assert.equal(segundosQueFaltam(60, 1_000, 21_500), 40);
    assert.equal(segundosQueFaltam(5, 0, 10_000), 0);
    assert.equal(rotuloDaContagem(40), "Este QR vale mais 40 s; depois aparece outro sozinho.");
    assert.equal(fraseDaEtapa(e), INSTRUCAO_DO_CELULAR);
    assert.match(INSTRUCAO_DO_CELULAR, /WhatsApp > Configurações > Aparelhos conectados > Conectar aparelho/);
    assert.equal(fraseDaEtapa({ etapa: "conectado", matriz: null, segundos: 0, conectadoComo: "+55 11 98888-7777 (Dono)", mensagem: "" }), "Conectado como +55 11 98888-7777 (Dono).");
    assert.ok(etapaFinal("conectado") && etapaFinal("expirado") && !etapaFinal("qr"));
  });

  it("consulta de 2 em 2 s até conectar, mostrando cada etapa", async () => {
    let agora = 0;
    const etapas = ["gerando_qr", "qr", "qr", "conectando", "conectado"];
    let i = 0;
    const vistas: string[] = [];
    const fim = await acompanharPareamento({
      consultar: async () => ({ structuredContent: { etapa: etapas[i++] }, _meta: {} }),
      mostrar: (e) => vistas.push(e.etapa),
      esperar: async (ms) => void (agora += ms),
      agora: () => agora,
    });
    assert.equal(fim!.etapa, "conectado");
    assert.deepEqual(vistas, etapas);
    assert.equal(agora, 8000);
  });

  it("para depois de 5 falhas seguidas ou quando o cartão é recriado", async () => {
    let n = 0;
    const fim = await acompanharPareamento({
      consultar: async () => {
        n++;
        throw new Error("sem servidor");
      },
      mostrar: () => {},
      esperar: async () => {},
      agora: () => 0,
    });
    assert.equal(fim, null);
    assert.equal(n, 5);
    let cancelado = false;
    let consultas = 0;
    await acompanharPareamento({
      consultar: async () => {
        consultas++;
        cancelado = true;
        return { structuredContent: { etapa: "qr" } };
      },
      mostrar: () => {},
      esperar: async () => {},
      agora: () => 0,
      cancelado: () => cancelado,
    });
    assert.equal(consultas, 1);
  });
});
