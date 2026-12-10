// 0.16.0, item 5 da revisão de segurança: o código de confirmação não pode chegar ao modelo em nada que o wa_confirmar
// aceite. Antes, o `_meta.codigo` (para o cartão) era o MESMO código que o wa_confirmar aceitava cru nos pedidos sem
// texto (ligar envio, desconectar, listas, arquivo sem legenda): um cliente que repassasse o `_meta` ao modelo o deixaria
// confirmar sozinho. Agora há dois códigos:
// - o código DE TELA (`_meta.codigo`): só o wa_confirmar_tela (visível só ao cartão, `visibility: ["app"]`) aceita;
// - o código DE CONVERSA: SHA-256("conversa\n" + código de tela), 32 hex, calculado pelo CARTÃO só na hora do clique,
//   para a mensagem que ele manda no chat (aba Code). Só o wa_confirmar aceita; nunca vai em `content`,
//   `structuredContent` nem `_meta`.
// 0.27.0, ticket 04: o código ficou só no pareamento (o único pedido de cartão). As outras 18 ações se confirmam no
// formulário do app: nenhum código (nem o de tela, nem o de conversa) confirma um pedido que não é de pareamento, e o
// formulário não leva nada que o wa_confirmar aceite.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { codigoDeConversa, Pedidos } from "../src/confirmacao.ts";
import { RegistroAcoes } from "../src/registro-acoes.ts";
import { codigoDeConversa as codigoDeConversaDoCartao, confirmacaoPeloChat } from "../ui/edicao.js";
import {
  ANA,
  assentar,
  chamarCru,
  clicar,
  confirmarPeloChat,
  conectar,
  conectarCliente,
  ehFormularioDoApp,
  GRUPO,
  ligarEnvio,
  montar,
  pedidoDa,
  pn,
  textoDe,
  type Montagem,
  type Resultado,
} from "./ajuda.ts";
import { msg } from "./socket-falso.ts";

const C = "0123456789abcdef0123456789abcdef";
const BLOQUEADO = "5511955554444";

describe("0.16.0: dois códigos, o da tela e o da conversa", () => {
  it("o código de conversa do servidor é o mesmo que o cartão calcula, e é diferente do código de tela", () => {
    const k = codigoDeConversa(C);
    assert.match(k, /^[0-9a-f]{32}$/);
    assert.notEqual(k, C);
    assert.equal(codigoDeConversaDoCartao(C), k);
  });

  it("a mensagem que o cartão manda no chat leva só o código de conversa, nunca o de tela", () => {
    const k = codigoDeConversa(C);
    const mensagem = confirmacaoPeloChat("ab12cd34", C);
    assert.equal(mensagem, `Confirmo o pedido ab12cd34, código ${k}.`);
    assert.ok(!mensagem.includes(C));
  });

  function pedidos() {
    const p = new Pedidos(new RegistroAcoes(join("/nao/existe", "acoes.jsonl"), () => {}));
    const previa = { tipo: "parear" as const, titulo: "t", alvo: "este computador", botao: "b" };
    const pareamento = () => p.criar("wa_parear", {}, previa, async () => ({ frase: "ok" }));
    // 0.27.0: um pedido de outra ação (criado sem o formulário, que nem existe mais fora do pareamento).
    const outro = () => p.criar("wa_envio", { ligar: true }, { ...previa, tipo: "envio" as const }, async () => ({ frase: "ok" }));
    return { p, pareamento, outro };
  }

  it("pareamento: wa_confirmar recusa o código de tela e aceita o de conversa; wa_confirmar_tela, o contrário", async () => {
    const { p, pareamento } = pedidos();
    const a = pareamento();
    assert.equal((await p.confirmar(a.id, a.codigo, "wa_confirmar")).ok, false, "código de tela pelo wa_confirmar");
    assert.equal((await p.confirmar(a.id, codigoDeConversa(a.codigo), "wa_confirmar")).ok, true);
    const b = pareamento();
    assert.equal((await p.confirmar(b.id, codigoDeConversa(b.codigo), "wa_confirmar_tela")).ok, false, "código de conversa pelo wa_confirmar_tela");
    assert.equal((await p.confirmar(b.id, b.codigo, "wa_confirmar_tela")).ok, true);
  });

  it("0.27.0: pedido que não é de pareamento não se confirma por código nenhum (nem com o certo), nem se cancela pelo wa_cancelar", async () => {
    const { p, outro } = pedidos();
    const a = outro();
    for (const [codigo, caminho] of [[codigoDeConversa(a.codigo), "wa_confirmar"], [a.codigo, "wa_confirmar_tela"]] as const) {
      const r = await p.confirmar(a.id, codigo, caminho);
      assert.equal(r.ok, false, caminho);
      assert.match(r.ok ? "" : r.motivo, /formulário do app/);
    }
    assert.equal((await p.cancelar(a.id, "teste")).ok, false);
    assert.equal(p.situacao(a.id).estado, "pendente", "duas tentativas: o pedido segue (a terceira o cancela)");
  });
});

// ---- as ferramentas de cartão, de ponta a ponta ----

let m: Montagem | undefined;
let fecharCliente: (() => Promise<void>) | undefined;
afterEach(async () => {
  await fecharCliente?.();
  fecharCliente = undefined;
  await m?.fechar();
  m = undefined;
});

async function cenario(pareada = true) {
  m = await montar({ pareada });
  if (!pareada) {
    await m.ctx.partida();
    const { cliente, fechar } = await conectarCliente(m.ctx);
    fecharCliente = fechar;
    return { c: cliente, m, s: undefined };
  }
  const s = await conectar(m, { grupos: { [GRUPO]: { id: GRUPO, subject: "Família", size: 5, participants: [] } } });
  await assentar(m);
  s.mensagens([msg({ jid: pn(ANA), id: "T1", texto: "oi", nome: "Ana" })]);
  await assentar(m);
  const { cliente, fechar } = await conectarCliente(m.ctx);
  fecharCliente = fechar;
  return { c: cliente, m, s };
}

/** Confere que o resultado inteiro não leva nada que o wa_confirmar aceite e que o código de tela é recusado por ele. */
async function conferirResultado(c: Awaited<ReturnType<typeof cenario>>["c"], nome: string, r: Resultado): Promise<void> {
  assert.equal(r.isError, undefined, `${nome}: ${textoDe(r)}`);
  const { id, codigo } = pedidoDa(r);
  const serial = JSON.stringify(r);
  const k = codigoDeConversa(codigo);
  assert.ok(!serial.includes(k), `${nome}: o código de conversa não pode estar no resultado`);
  // O único código no resultado (o de tela) não vale pelo wa_confirmar.
  const cru = await chamarCru(c, "wa_confirmar", { id, codigo });
  assert.equal(cru.isError, true, `${nome}: código de tela cru pelo wa_confirmar`);
}

describe("0.16.0 e 0.27.0: nada do que o modelo recebe confirma um pedido", () => {
  it("as ações do formulário: o resultado é o formulário (só id e segredo no requestState), e o wa_confirmar e o wa_confirmar_tela recusam o pedido com qualquer código", async () => {
    const { c, m, s } = await cenario();
    (await m.ctx.nucleo()).banco.bloquear(pn(BLOQUEADO)); // liberar pede o formulário (amplia o que é lido)
    await ligarEnvio(c);
    mkdirSync(join(m.dir, "Documents"), { recursive: true });
    const arquivo = join(m.dir, "Documents", "a.pdf");
    writeFileSync(arquivo, "%PDF-1.4 x");
    const casos: Array<[string, Record<string, unknown>]> = [
      ["wa_envio", { ligar: false }],
      ["wa_responder", { conversa: ANA, texto: "Chego às 8" }],
      ["wa_enviar_arquivo", { conversa: ANA, arquivo }],
      ["wa_escolher_grupos", { adicionar: [GRUPO] }],
      ["wa_bloquear_conversas", { liberar: [pn(BLOQUEADO)] }],
      ["wa_iniciar_conversa", { numero: "5531999990000", texto: "oi" }],
      ["wa_desconectar", {}],
    ];
    for (const [nome, args] of casos) {
      const r = await chamarCru(c, nome, args);
      assert.ok(ehFormularioDoApp(r), `${nome}: ${JSON.stringify(r)}`);
      assert.deepEqual(Object.keys(r).sort(), ["inputRequests", "requestState", "resultType"], `${nome}: só o formulário`);
      const { id } = pedidoDa(r);
      const segredo = String(r.requestState).split(".")[2]!;
      for (const ferramenta of ["wa_confirmar", "wa_confirmar_tela"]) {
        for (const codigo of [segredo, codigoDeConversa(segredo), "0".repeat(32)]) {
          assert.equal((await chamarCru(c, ferramenta, { id, codigo })).isError, true, `${nome} por ${ferramenta}`);
        }
      }
      assert.notEqual(m.ctx.pedidos.situacao(id).estado, "usado", `${nome}: nada confirmado`);
    }
    assert.equal(s!.chamadas.filter((x) => x.metodo === "sendMessage").length, 0);
    assert.equal((await m.ctx.nucleo()).banco.envioLigado(), true, "o wa_envio de desligar não valeu");
  });

  it("wa_parear (sem sessão): o resultado não leva o código de conversa, e o caminho do chat continua funcionando", async () => {
    const { c } = await cenario(false);
    const r = await chamarCru(c, "wa_parear");
    await conferirResultado(c, "wa_parear", r);
  });

  it("o aceite no formulário (o caminho da aba Code) confirma, uma vez", async () => {
    const { c, s } = await cenario();
    await ligarEnvio(c);
    const previa = await chamarCru(c, "wa_responder", { conversa: ANA, texto: "pelo formulário" });
    const r = await confirmarPeloChat(c, previa);
    assert.equal(r.isError, undefined, textoDe(r));
    assert.equal((await clicar(c, previa)).isError, true, "a mesma resposta de novo é recusada");
    assert.equal(s!.chamadas.filter((x) => x.metodo === "sendMessage").length, 1);
  });

  it("pareamento: wa_confirmar com o código de tela é recusado e conta como tentativa (na terceira, cancela)", async () => {
    const { c } = await cenario(false);
    const previa = await chamarCru(c, "wa_parear");
    const { id, codigo } = pedidoDa(previa);
    for (let i = 1; i <= 3; i++) assert.equal((await chamarCru(c, "wa_confirmar", { id, codigo })).isError, true);
    const depois = await confirmarPeloChat(c, previa);
    assert.equal(depois.isError, true);
    assert.match(textoDe(depois), /cancelado/);
  });

  it("wa_confirmar_tela não aparece para o modelo (visibility [\"app\"]); wa_confirmar aparece", async () => {
    const { c } = await cenario();
    const ferramentas = (await c.listTools()).tools as Array<{ name: string; _meta?: Record<string, unknown> }>;
    const visivel = (nome: string) => {
      const f = ferramentas.find((x) => x.name === nome)!;
      return ((f._meta?.ui as { visibility?: string[] } | undefined)?.visibility ?? ["model", "app"]).includes("model");
    };
    assert.equal(visivel("wa_confirmar_tela"), false);
    assert.deepEqual((ferramentas.find((x) => x.name === "wa_confirmar_tela")!._meta?.ui as { visibility: string[] }).visibility, ["app"]);
    assert.equal(visivel("wa_confirmar"), true);
  });
});
