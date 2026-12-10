// 0.26.2 (ticket 06, pendência do ticket 05): a menção ao dono num grupo é reconhecida pelo número em E.164, como o admin desde a
// 0.26.1. Contas antigas do Brasil vêm sem o nono dígito: menção ao número com o 9 (ou sem ele) passa a valer, também pelo LID que a
// extensão liga a um número. Sem falso positivo: outra pessoa, fixo (não ganha 9) e número de outro país continuam de fora.
// O socket é o falso: nada toca a rede.
// Seams: o socket falso (`messages.upsert` com `contextInfo.mentionedJid`, `user` da conta), o banco (a mensagem guardada com
// `menciona_dono`, o mapa LID → número) e a função pura `ehChamadoDireto` (a marca vira chamado direto).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { BufferJSON, initAuthCreds } from "@whiskeysockets/baileys";
import { ehChamadoDireto } from "../src/grupos-de-insight.ts";
import { ANA, assentar, DONO, GRUPO, montar, pn, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

/** O número do dono sem o nono dígito (conta antiga do Brasil): mesmo E.164 que DONO. */
const DONO_SEM_9 = "551188887777";
const LID = "99887766554433@lid";

let m: Montagem | undefined;
let s: SocketFalso;

afterEach(async () => {
  await m?.fechar();
  m = undefined;
});

const banco = async () => (await m!.ctx.nucleo()).banco;

/** Conecta com a conta do dono no número pedido; o grupo está escolhido; `lidLigadoA`: o mapa da extensão liga o LID a esse número. */
async function conectarComConta(conta: string, o: { lidLigadoA?: string } = {}): Promise<void> {
  m = await montar({ pareada: false });
  const b = await banco();
  // A sessão pareada com a conta pedida (o `me` que o pair-success grava) e o `user` do socket no mesmo número.
  const creds = { ...initAuthCreds(), me: { id: `${conta}:7@s.whatsapp.net`, name: "Dono Teste" } };
  await (await m.ctx.nucleo()).sessao.set({ creds: JSON.stringify(creds, BufferJSON.replacer) });
  if (o.lidLigadoA) b.mapearLid(LID, pn(o.lidLigadoA));
  b.permitirGrupo(GRUPO);
  await m.ctx.partida();
  s = m.socket();
  s.user = { id: `${conta}:7@s.whatsapp.net`, name: "Dono Teste" };
  s.abrir();
  await assentar(m);
}

/** Chega no grupo uma mensagem da Ana que menciona estes jids; devolve a mensagem como ficou guardada. */
async function mencao(id: string, mencionados: string[]) {
  s.mensagens([
    msg({
      jid: GRUPO,
      id,
      participante: pn(ANA),
      nome: "Ana",
      message: { extendedTextMessage: { text: "@alguem o que acha disso?", contextInfo: { mentionedJid: mencionados } } },
    }),
  ]);
  await assentar(m!);
  const guardada = (await banco()).lerMensagens(GRUPO).find((x) => x.id === id);
  assert.ok(guardada, `a mensagem ${id} foi guardada`);
  return guardada;
}

describe("menção ao dono pelo número em E.164", () => {
  it("conta sem o nono dígito e menção ao número com o 9: menção ao dono, vira chamado direto", async () => {
    await conectarComConta(DONO_SEM_9);
    const g = await mencao("M1", [pn(DONO)]);
    assert.equal(g.menciona_dono, true);
    assert.equal(ehChamadoDireto(g, undefined), true);
  });

  it("conta com o 9 e menção ao número sem ele: menção ao dono", async () => {
    await conectarComConta(DONO);
    const g = await mencao("M2", [pn(DONO_SEM_9)]);
    assert.equal(g.menciona_dono, true);
  });

  it("menção por LID que a extensão liga ao número do dono, nas duas formas: menção ao dono", async () => {
    await conectarComConta(DONO, { lidLigadoA: DONO_SEM_9 });
    assert.equal((await mencao("L1", [LID])).menciona_dono, true, "conta com 9, LID ligado ao número sem 9");
    await m!.fechar();
    m = undefined;
    await conectarComConta(DONO_SEM_9, { lidLigadoA: DONO });
    assert.equal((await mencao("L2", [LID])).menciona_dono, true, "conta sem 9, LID ligado ao número com 9");
  });

  it("menção a outra pessoa (por número ou por LID ligado a ela): não é menção ao dono", async () => {
    await conectarComConta(DONO_SEM_9, { lidLigadoA: ANA });
    const g = await mencao("O1", [pn(ANA), LID]);
    assert.equal(g.menciona_dono, undefined);
    assert.equal(ehChamadoDireto(g, undefined), false);
  });

  it("fixo não ganha o 9: conta num fixo e menção ao celular com os mesmos dígitos mais o 9 não é menção ao dono", async () => {
    await conectarComConta("551133334444");
    assert.equal((await mencao("F1", [pn("5511933334444")])).menciona_dono, undefined);
  });

  it("outro país não ganha o 9: conta de Portugal e menção ao número com um 9 a mais não é menção ao dono", async () => {
    await conectarComConta("351912345678");
    assert.equal((await mencao("P1", [pn("3519912345678")])).menciona_dono, undefined);
  });
});

describe("textos ao dono: FICHA diz o que a 0.26.2 mudou", () => {
  const raiz = join(import.meta.dirname, "..", "..");
  const ficha = readFileSync(join(raiz, "FICHA.md"), "utf8");

  it("FICHA: entrada 0.26.2 com E.164, menção e \"Não provado\"", () => {
    const i = ficha.indexOf("## 0.26.2");
    assert.ok(i >= 0, "FICHA tem a seção 0.26.2");
    const fim = ficha.indexOf("\n## ", i + 1);
    const secao = ficha.slice(i, fim < 0 ? undefined : fim);
    for (const p of [/E\.164/, /menç/i, /\*\*Não provado:\*\*/, /\*\*Testado:\*\*/]) assert.match(secao, p, `FICHA 0.26.2: ${p}`);
  });
});
