// 0.30.1, ticket 03: escolher QR ou código ao conectar, na conversa (instruções e descrição do wa_parear) e no cartão
// (os botões "Mostrar QR" e "Usar código" antes do aceite do risco). Nada toca a rede: o socket é o falso.
// Seams: as instruções do servidor, a lista de ferramentas, o wa_parear e o wa_confirmar_tela pelo cliente MCP, as
// funções puras do cartão (ui/pareamento.js) e o registro de ações.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { INSTRUCOES } from "../src/servidor.ts";
import { HTML_CONFIRMAR } from "../src/ui-gerada.ts";
import { argumentosDoClique, botaoDoModo, numeroDoPareamento } from "../ui/pareamento.js";
import { confirmarPeloChat, chamarCru, conectarCliente, montar, textoDe, type Montagem } from "./ajuda.ts";
import type { SocketFalso } from "./socket-falso.ts";

type Obj = Record<string, unknown>;

let m: Montagem | undefined;
let fecharCliente: (() => Promise<void>) | undefined;
afterEach(async () => {
  await fecharCliente?.();
  fecharCliente = undefined;
  await m?.fechar();
  m = undefined;
});

async function semSessao() {
  m = await montar({ pareada: false });
  await m.ctx.partida();
  const { cliente, fechar } = await conectarCliente(m.ctx);
  fecharCliente = fechar;
  return cliente;
}

/** Espera o socket nascer (no clique) e responde o pedido de código. */
async function socketComCodigo(pedidos: string[]): Promise<SocketFalso> {
  for (let i = 0; i < 100 && m!.fabrica.sockets.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  const s = m!.socket() as SocketFalso & { requestPairingCode?: (n: string) => Promise<string> };
  s.requestPairingCode = async (n: string) => {
    pedidos.push(n);
    return "ABCD1234";
  };
  return s;
}

describe("na conversa: o Claude pergunta QR ou código quando o pedido não disse", () => {
  it("as instruções mandam perguntar antes de parear, explicam os dois modos e dispensam a pergunta com o modo dito", () => {
    assert.match(INSTRUCOES, /QR ou código pelo número\?/);
    assert.match(INSTRUCOES, /sem dizer o modo, pergunte antes de chamar wa_parear/);
    assert.match(INSTRUCOES, /Conectar com número de telefone/);
    assert.match(INSTRUCOES, /DDI e DDD/);
    assert.match(INSTRUCOES, /Se o pedido já disse o modo, não pergunte/);
  });

  it("o título e a descrição do wa_parear mostram os dois modos", async () => {
    const c = await semSessao();
    const { tools } = await c.listTools();
    const parear = tools.find((t) => t.name === "wa_parear")!;
    assert.equal(parear.title, "Conectar o WhatsApp (QR ou código pelo número)");
    assert.match(parear.description!, /pergunte ao dono: QR ou código pelo número/);
    assert.match(parear.description!, /Usar código/);
  });
});

describe("no cartão: a escolha antes do aceite do risco", () => {
  it("funções do cartão: número conferido como no servidor, rótulo do botão e argumentos do clique", () => {
    assert.equal(numeroDoPareamento("+55 (11) 99999-8888"), "5511999998888");
    for (const ruim of ["", "123", "55 11 abc", "1234567890123456", undefined]) assert.equal(numeroDoPareamento(ruim), null, String(ruim));
    assert.equal(botaoDoModo("qr"), "Entendo o risco, mostrar o QR");
    assert.equal(botaoDoModo("codigo"), "Entendo o risco, mostrar o código");
    const pedido = { id: "p1", codigo: "c1" };
    assert.deepEqual(argumentosDoClique(pedido, "qr", "lixo"), { ok: true, argumentos: { id: "p1", codigo: "c1" } });
    assert.deepEqual(argumentosDoClique(pedido, "codigo", "+55 11 99999-8888"), { ok: true, argumentos: { id: "p1", codigo: "c1", numero: "5511999998888" } });
    const ruim = argumentosDoClique(pedido, "codigo", "12");
    assert.equal(ruim.ok, false);
    assert.match(ruim.erro, /DDI e DDD/);
  });

  it("o cartão montado traz os dois botões, o campo do número e só oferece a escolha com serverTools e pedido sem modo", () => {
    for (const t of ["Mostrar QR", "Usar código", "Como você quer conectar?", "Número do WhatsApp com DDI e DDD", "escolher_modo"]) assert.ok(HTML_CONFIRMAR.includes(t), t);
    assert.match(HTML_CONFIRMAR, /escolher_modo===!0&&\w+\(\)/);
  });

  it("wa_parear sem modo oferece a escolha no cartão; com o modo dito, não", async () => {
    const c = await semSessao();
    const sem = await chamarCru(c, "wa_parear", {});
    assert.equal((sem._meta!.previa as Obj).escolher_modo, true);
    await chamarCru(c, "wa_cancelar_pedido", { id: (sem.structuredContent as Obj).pedido as string });
    const qr = await chamarCru(c, "wa_parear", { metodo: "qr" });
    assert.equal((qr._meta!.previa as Obj).escolher_modo, undefined);
    await chamarCru(c, "wa_cancelar_pedido", { id: (qr.structuredContent as Obj).pedido as string });
    const cod = await chamarCru(c, "wa_parear", { metodo: "codigo", numero: "5511999998888" });
    assert.equal((cod._meta!.previa as Obj).escolher_modo, undefined);
  });

  it("\"Usar código\" no cartão: número inválido é recusado sem conectar e o pedido segue aberto; válido conecta pelo código, e o número não vai ao registro", async () => {
    const c = await semSessao();
    const previa = await chamarCru(c, "wa_parear", {});
    const { pedido: id } = previa.structuredContent as { pedido: string };
    const codigo = previa._meta!.codigo as string;
    const ruim = await chamarCru(c, "wa_confirmar_tela", { id, codigo, numero: "123" });
    assert.equal(ruim.isError, true);
    assert.match(textoDe(ruim), /DDI e DDD/);
    assert.equal(m!.fabrica.sockets.length, 0, "nada conectou");
    const pedidos: string[] = [];
    const clicando = chamarCru(c, "wa_confirmar_tela", { id, codigo, numero: "+55 (21) 98888-7777" });
    const s = await socketComCodigo(pedidos);
    s.qr();
    const clique = await clicando;
    assert.equal(clique.isError, undefined, textoDe(clique));
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(pedidos, ["5521988887777"]);
    const tela = await chamarCru(c, "wa_estado_pareamento_tela", { id });
    assert.equal(tela.structuredContent!.etapa, "codigo");
    const registro = readFileSync(m!.caminhoRegistro, "utf8");
    assert.equal(registro.includes("988887777"), false, "o número não vai ao registro");
  });

  it("\"Mostrar QR\" no cartão (sem número) conecta pelo QR", async () => {
    const c = await semSessao();
    const previa = await chamarCru(c, "wa_parear", {});
    const { pedido: id } = previa.structuredContent as { pedido: string };
    const pedidos: string[] = [];
    const clicando = chamarCru(c, "wa_confirmar_tela", { id, codigo: previa._meta!.codigo as string });
    const s = await socketComCodigo(pedidos);
    s.qr();
    assert.equal((await clicando).isError, undefined);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(pedidos, [], "QR: código nenhum pedido");
  });

  it("o número do cartão só vale num pedido que ofereceu a escolha: com o modo já dito na conversa, é recusado", async () => {
    const c = await semSessao();
    const previa = await chamarCru(c, "wa_parear", { metodo: "qr" });
    const { pedido: id } = previa.structuredContent as { pedido: string };
    const r = await chamarCru(c, "wa_confirmar_tela", { id, codigo: previa._meta!.codigo as string, numero: "5511999998888" });
    assert.equal(r.isError, true);
    assert.equal(m!.fabrica.sockets.length, 0);
  });
});

describe("aba Code: o modo escolhido na conversa vai de ponta a ponta pelo chat", () => {
  it("código: wa_parear com metodo codigo, a mensagem do cartão e o wa_confirmar pedem o código daquele número", async () => {
    const c = await semSessao();
    const previa = await chamarCru(c, "wa_parear", { metodo: "codigo", numero: "5531977776666" });
    const pedidos: string[] = [];
    const confirmando = confirmarPeloChat(c, previa);
    const s = await socketComCodigo(pedidos);
    s.qr();
    const r = await confirmando;
    assert.equal(r.isError, undefined, textoDe(r));
    await new Promise((x) => setTimeout(x, 20));
    assert.deepEqual(pedidos, ["5531977776666"]);
  });

  it("QR: wa_parear com metodo qr e o wa_confirmar desenham o cartão do QR", async () => {
    const c = await semSessao();
    const previa = await chamarCru(c, "wa_parear", { metodo: "qr" });
    const pedidos: string[] = [];
    const confirmando = confirmarPeloChat(c, previa);
    const s = await socketComCodigo(pedidos);
    s.qr();
    const r = await confirmando;
    assert.equal(r.isError, undefined, textoDe(r));
    assert.ok((r._meta as Obj | undefined)?.pareamento, "cartão do QR");
    assert.deepEqual(pedidos, []);
  });
});
