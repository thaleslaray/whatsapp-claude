// 0.31.0, ticket 03: o limite maior de leitura. A conta de quais leituras podem passar de 50.000 caracteres (em
// src/respostas.ts, LEITURAS_LONGAS) provada nas duas pontas: uma marcada passa de 50 mil com uma mensagem só (o teto de
// 25.000 nunca corta uma mensagem), e uma não marcada, no pior caso dos limites dela, fica abaixo de 50 mil.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { LEITURAS_LONGAS, LIMITE_CARACTERES } from "../src/respostas.ts";
import { ANA, assentar, chamarCru, conectar, conectarCliente, GRUPO, montar, pn, type Montagem } from "./ajuda.ts";
import { msg } from "./socket-falso.ts";

const montagens: Montagem[] = [];
const fechamentos: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const f of fechamentos.splice(0).reverse()) await f();
  for (const m of montagens.splice(0).reverse()) await m.fechar();
});

const tamanho = (r: { content?: Array<{ text?: string }> }) => (r.content ?? []).reduce((n, b) => n + (b.text ?? "").length, 0);

describe("0.31.0, ticket 03: quais leituras passam de 50 mil", () => {
  it("as marcadas são as seis da conta", () => {
    assert.deepEqual([...LEITURAS_LONGAS].sort(), ["wa_atendente_memoria", "wa_jeito_conversa", "wa_leitor_conversa", "wa_ler_conversa", "wa_sala_conversa", "wa_sala_memoria"]);
    assert.equal(LIMITE_CARACTERES, 25_000, "a conta das não marcadas parte do teto de 25.000");
  });

  it("wa_ler_conversa (marcada): uma mensagem só passa de 50 mil (o texto guardado vai a 20.000, e as reações não têm teto além de uma por pessoa)", async () => {
    const m = await montar();
    montagens.push(m);
    const s = await conectar(m, { grupos: { [GRUPO]: { id: GRUPO, subject: "Família", size: 400, participants: [] } } });
    (await m.ctx.nucleo()).banco.permitirGrupo(GRUPO);
    const texto = "fim de linha\n".repeat(1_500);
    s.mensagens([msg({ jid: GRUPO, id: "G1", texto, participante: pn(ANA), nome: "Ana Paula" })]);
    const reacoes = Array.from({ length: 300 }, (_, i) => {
      const pessoa = pn(`55219${String(i).padStart(8, "0")}`);
      return msg({ jid: GRUPO, participante: pessoa, nome: `Pessoa ${"X".repeat(80)} ${i}`, message: { reactionMessage: { key: { remoteJid: GRUPO, fromMe: false, id: "G1", participant: pn(ANA) }, text: "👍", senderTimestampMs: Date.now() } } });
    });
    s.mensagens(reacoes);
    await assentar(m);
    const { cliente, fechar } = await conectarCliente(m.ctx);
    fechamentos.push(fechar);
    const r = await chamarCru(cliente, "wa_ler_conversa", { conversa: GRUPO });
    assert.equal(r.isError, undefined, JSON.stringify(r).slice(0, 300));
    const sc = r.structuredContent as { mensagens: Array<{ conteudo_de_terceiros?: { reacoes?: unknown[] } }> };
    assert.equal(sc.mensagens.length, 1, "uma mensagem só, que o teto de 25.000 não corta");
    assert.equal(sc.mensagens[0]!.conteudo_de_terceiros?.reacoes?.length, 300);
    assert.ok(tamanho(r) > 50_000, `tamanho ${tamanho(r)}`);
  });

  it("wa_listar_conversas (não marcada): 100 conversas com nome e última mensagem no máximo ficam abaixo de 50 mil", async () => {
    const m = await montar();
    montagens.push(m);
    const s = await conectar(m);
    const nome = "N".repeat(100);
    const texto = "\"".repeat(400); // a última mensagem é cortada em 200; aspas dobram no JSON
    s.mensagens(Array.from({ length: 100 }, (_, i) => msg({ jid: pn(`55119${String(i).padStart(8, "0")}`), id: `X${i}`, texto, nome })));
    await assentar(m);
    const { cliente, fechar } = await conectarCliente(m.ctx);
    fechamentos.push(fechar);
    const r = await chamarCru(cliente, "wa_listar_conversas", { limite: 100 });
    assert.equal(r.isError, undefined);
    assert.ok(tamanho(r) < 50_000, `tamanho ${tamanho(r)}`);
  });
});
