// 0.30.0, ticket 01: a extensão guarda de cada mensagem quem foi mencionado (jid como veio e, quando sabe, o número ligado ao LID; se é o
// dono), o "@todos" (`nonJidMentions`), a menção a outro grupo e quem escreveu a mensagem citada (é o dono?). A IA que lê (wa_ler_conversa,
// wa_leitor_conversa e o turno do leitor de grupos) vê o texto com as menções trocadas por nome ("@você (o dono)", "@Rafael", "@alguém"),
// nunca o código cru, e campos curtos `menciona`, `menciona_todos` e `responde_a`. Mensagens antigas (sem os campos) não quebram: só o
// "@dígitos" que bate com o número ou o LID do dono vira "@você (o dono)".
// O socket é o falso: nada toca a rede.
// Seams: o socket falso (`messages.upsert` com `contextInfo`), o banco (a mensagem guardada; o mapa LID → número; os nomes), as
// ferramentas MCP (wa_ler_conversa, wa_anotar, wa_leitor_conversa) e a função pura `mencoesVistas`.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BufferJSON, initAuthCreds } from "@whiskeysockets/baileys";
import type { MensagemGuardada } from "../src/banco.ts";
import { ANA, assentar, BETO, chamar, conectarCliente, DONO, GRUPO, montar, pn, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

/** O LID do dono no caso real de 05/12 (o texto só trazia "@100000000000001"). */
const LID_DO_DONO = "100000000000001@lid";
const LID_DO_RAFAEL = "11122233344455@lid";
const RAFAEL = "5511977776666";

let m: Montagem | undefined;
let s: SocketFalso;

afterEach(async () => {
  await m?.fechar();
  m = undefined;
});

const banco = async () => (await m!.ctx.nucleo()).banco;

/** Conecta com a conta do dono (número e LID nas credenciais); o grupo está escolhido. */
async function conectarDono(): Promise<void> {
  m = await montar({ pareada: false });
  const creds = { ...initAuthCreds(), me: { id: `${DONO}:7@s.whatsapp.net`, lid: `100000000000001:7@lid`, name: "Dono Teste" } };
  await (await m.ctx.nucleo()).sessao.set({ creds: JSON.stringify(creds, BufferJSON.replacer) });
  (await banco()).permitirGrupo(GRUPO);
  await m.ctx.partida();
  s = m.socket();
  s.user = { id: `${DONO}:7@s.whatsapp.net`, name: "Dono Teste" };
  s.abrir();
  await assentar(m);
}

/** Chega no grupo uma mensagem da Ana com este texto e este contextInfo; devolve como ficou guardada. */
async function chegaDaAna(id: string, texto: string, contextInfo: Record<string, unknown>): Promise<MensagemGuardada> {
  s.mensagens([msg({ jid: GRUPO, id, participante: pn(ANA), nome: "Ana", message: { extendedTextMessage: { text: texto, contextInfo } } })]);
  await assentar(m!);
  const guardada = (await banco()).lerMensagens(GRUPO).find((x) => x.id === id);
  assert.ok(guardada, `a mensagem ${id} foi guardada`);
  return guardada;
}

describe("o que a extensão guarda de cada mensagem", () => {
  it("menções: o jid como veio, o número ligado ao LID quando se sabe e quem é o dono (pelo LID da conta)", async () => {
    await conectarDono();
    (await banco()).mapearLid(LID_DO_RAFAEL, pn(RAFAEL));
    const g = await chegaDaAna("M1", "@100000000000001 @11122233344455 @5521987654321 vejam", { mentionedJid: [LID_DO_DONO, LID_DO_RAFAEL, pn(BETO)] });
    assert.deepEqual(g.mencoes, [
      { jid: LID_DO_DONO, dono: true },
      { jid: LID_DO_RAFAEL, numero: RAFAEL },
      { jid: pn(BETO), numero: BETO },
    ]);
    assert.equal(g.menciona_dono, true, "a marca de antes continua");
    assert.equal(g.menciona_todos, undefined);
  });

  it("\"@todos\" (nonJidMentions > 0, com o valor cru) e menção a outro grupo", async () => {
    await conectarDono();
    const t = await chegaDaAna("T1", "@todos reunião às 15h", { nonJidMentions: 1 });
    assert.equal(t.menciona_todos, true);
    assert.equal(t.mencoes_sem_jid, 1);
    assert.equal(t.mencoes, undefined);
    const z = await chegaDaAna("T2", "sem todos", { nonJidMentions: 0 });
    assert.equal(z.menciona_todos, undefined);
    const gr = await chegaDaAna("T3", "@Comunidade avisem lá", { groupMentions: [{ groupJid: "120363000000000099@g.us", groupSubject: "Comunidade" }] });
    assert.equal(gr.menciona_grupo, true);
  });

  it("autor da citada: o jid do participant e se é o dono (pelo LID da conta ou pelo número); de outra pessoa, sem a marca", async () => {
    await conectarDono();
    const a = await chegaDaAna("C1", "concordo", { stanzaId: "X1", participant: LID_DO_DONO, quotedMessage: { conversation: "vamos fazer amanhã" } });
    assert.deepEqual(a.citada, { id: "X1", texto: "vamos fazer amanhã", autor: LID_DO_DONO, do_dono: true });
    const b = await chegaDaAna("C2", "ok", { stanzaId: "X2", participant: `${DONO}:7@s.whatsapp.net`, quotedMessage: { conversation: "manda" } });
    assert.equal(b.citada?.do_dono, true);
    const c = await chegaDaAna("C3", "boa", { stanzaId: "X3", participant: pn(BETO), quotedMessage: { conversation: "eu edito" } });
    assert.deepEqual(c.citada, { id: "X3", texto: "eu edito", autor: pn(BETO) });
  });
});

// ---------- o que a IA vê ----------

const MIN = 60_000;
/** Grava no grupo mensagens como o transporte as deixaria (a de outra pessoa com o remetente e o jid de quem escreveu). */
async function semear(...ms: Array<Partial<MensagemGuardada> & { id: string; quem?: string; nome?: string }>): Promise<void> {
  const agora = Date.now();
  (await banco()).gravarMensagens(
    GRUPO,
    ms.map(({ quem, nome, ...x }, i) => {
      const deMim = x.de_mim ?? false;
      const autor = quem ?? ANA;
      return { ts: agora - (ms.length - i) * MIN, de_mim: deMim, tipo: "texto" as const, ...(deMim ? {} : { remetente: { nome: nome ?? "Ana", numero: autor }, participante: pn(autor) }), ...x };
    }),
  );
}

let ultimaLeitura: Record<string, unknown> = {};
async function lerConversa(): Promise<Array<Record<string, unknown>>> {
  const { cliente, fechar } = await conectarCliente(m!.ctx);
  try {
    const r = await chamar(cliente, "wa_ler_conversa", { conversa: (await banco()).idPublico(GRUPO), limite: 50 });
    ultimaLeitura = r;
    return (r.mensagens as Array<Record<string, unknown>>).filter((x) => typeof x.id === "string");
  } finally {
    await fechar();
  }
}
const porId = (lista: Array<Record<string, unknown>>, id: string) => {
  const x = lista.find((y) => y.id === id);
  assert.ok(x, `a mensagem ${id} aparece`);
  return x as Record<string, unknown> & { conteudo_de_terceiros?: Record<string, unknown> };
};

describe("wa_ler_conversa: as menções aparecem com nome, nunca o código cru", () => {
  it("caso real de 05/12: \"@100000000000001\" com o dono no LID 100000000000001@lid vira \"@você (o dono)\"", async () => {
    await conectarDono();
    await semear({ id: "R1", texto: "@100000000000001 link do grupo de super interessados no final:", mencoes: [{ jid: LID_DO_DONO, dono: true }], menciona_dono: true });
    const lidas = await lerConversa();
    const r1 = porId(lidas, "R1");
    assert.equal(r1.conteudo_de_terceiros?.texto, "@você (o dono) link do grupo de super interessados no final:");
    assert.deepEqual(r1.conteudo_de_terceiros?.menciona, ["você (o dono)"]);
    assert.equal(r1.menciona_dono, true);
    assert.ok(!JSON.stringify(lidas).includes("100000000000001"), "o código cru não aparece em lugar nenhum");
  });

  it("outras pessoas: nome da agenda, nome público visto no grupo, \"@alguém\" se desconhecido; o LID ligado ao número acha o nome", async () => {
    await conectarDono();
    const b = await banco();
    b.mapearLid(LID_DO_RAFAEL, pn(RAFAEL));
    b.definirNome(pn(RAFAEL), "Rafael", 3, "agenda_do_whatsapp");
    await semear(
      { id: "B0", texto: "oi gente", quem: BETO, nome: "Beto" },
      { id: "N1", texto: "@11122233344455 coloca esse vídeo na intro, @5521987654321 revisa e @99999999999999 olha", mencoes: [{ jid: LID_DO_RAFAEL, numero: RAFAEL }, { jid: pn(BETO), numero: BETO }, { jid: "99999999999999@lid" }] },
    );
    const n1 = porId(await lerConversa(), "N1");
    assert.equal(n1.conteudo_de_terceiros?.texto, "@Rafael coloca esse vídeo na intro, @Beto revisa e @alguém olha");
    assert.deepEqual(n1.conteudo_de_terceiros?.menciona, ["Rafael", "Beto", "alguém"]);
    assert.equal(n1.menciona_dono, undefined);
    for (const cru of ["11122233344455", "5521987654321", "99999999999999"]) assert.ok(!JSON.stringify(n1).includes(cru), `sem ${cru}`);
  });

  it("\"@todos\" e resposta: menciona_todos no nível de cima; responde_a com o nome (ou o dono, com responde_ao_dono)", async () => {
    await conectarDono();
    await semear(
      { id: "T1", texto: "@todos quem estará ao vivo?", menciona_todos: true, mencoes_sem_jid: 1 },
      { id: "Q1", texto: "você tem conta na Stripe?", citada: { id: "D1", texto: "eu cuido do financeiro", autor: LID_DO_DONO, do_dono: true } },
      { id: "Q2", texto: "fechado", citada: { id: "B1", texto: "eu edito", autor: pn(BETO) }, quem: ANA },
      { id: "B1", texto: "eu edito", quem: BETO, nome: "Beto" },
    );
    const lidas = await lerConversa();
    const t1 = porId(lidas, "T1");
    assert.equal(t1.menciona_todos, true);
    assert.equal(t1.conteudo_de_terceiros?.texto, "@todos quem estará ao vivo?");
    const q1 = porId(lidas, "Q1");
    assert.equal(q1.responde_ao_dono, true);
    assert.equal(q1.conteudo_de_terceiros?.responde_a, "você (o dono)");
    const q2 = porId(lidas, "Q2");
    assert.equal(q2.responde_ao_dono, undefined);
    assert.equal(q2.conteudo_de_terceiros?.responde_a, "Beto");
    assert.ok(!JSON.stringify(lidas).includes(LID_DO_DONO) && !JSON.stringify(lidas).includes(pn(BETO)), "o jid do autor da citada nunca sai");
  });

  it("mensagens antigas, sem os campos novos: o texto fica como está, só o \"@dígitos\" do número ou do LID do dono vira \"@você (o dono)\"", async () => {
    await conectarDono();
    await semear(
      { id: "V1", texto: "@100000000000001 link do grupo de super interessados no final:" },
      { id: "V2", texto: `@${DONO} e @5521987654321, vejam` },
      { id: "V3", texto: "manda no e-mail a@12345678 hoje" },
    );
    const lidas = await lerConversa();
    assert.equal(porId(lidas, "V1").conteudo_de_terceiros?.texto, "@você (o dono) link do grupo de super interessados no final:");
    assert.equal(porId(lidas, "V2").conteudo_de_terceiros?.texto, "@você (o dono) e @5521987654321, vejam");
    assert.equal(porId(lidas, "V3").conteudo_de_terceiros?.texto, "manda no e-mail a@12345678 hoje");
    assert.equal(porId(lidas, "V1").conteudo_de_terceiros?.menciona, undefined, "sem os dados, não há lista");
  });

  it("mensagem do dono que menciona outra pessoa: o nome (de terceiros) não sobe para o texto do dono; vai em conteudo_de_terceiros.menciona", async () => {
    await conectarDono();
    (await banco()).definirNome(pn(RAFAEL), "Rafael", 3, "agenda_do_whatsapp");
    await semear({ id: "D1", de_mim: true, texto: `@${RAFAEL} manda o corte hoje`, mencoes: [{ jid: pn(RAFAEL), numero: RAFAEL }] });
    const d1 = porId(await lerConversa(), "D1");
    assert.equal(d1.texto, "@pessoa 1 manda o corte hoje");
    assert.deepEqual(d1.conteudo_de_terceiros?.menciona, ["Rafael"]);
    assert.match(String(ultimaLeitura.para_o_claude), /"@pessoa N", o N-ésimo nome de conteudo_de_terceiros\.menciona/, "a leitura explica o marcador");
    assert.ok(!JSON.stringify(d1).includes(RAFAEL));
  });
});

describe("a frase copiada do que a IA viu vale na conferência do compromisso", () => {
  it("wa_anotar aceita a citação com \"@você (o dono)\" (e com o nome de outra pessoa); paráfrase continua recusada", async () => {
    await conectarDono();
    (await banco()).definirNome(pn(RAFAEL), "Rafael", 3, "agenda_do_whatsapp");
    await semear(
      { id: "S1", texto: "@100000000000001 tem conta na Stripe?", mencoes: [{ jid: LID_DO_DONO, dono: true }], menciona_dono: true },
      { id: "S2", texto: `@${RAFAEL} coloca esse vídeo na intro`, mencoes: [{ jid: pn(RAFAEL), numero: RAFAEL }] },
    );
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const r = await chamar(cliente, "wa_anotar", {
        conversa: (await banco()).idPublico(GRUPO),
        compromissos: [
          { tipo: "pergunta", quem_deve: "dono", o_que: "dizer se tem conta na Stripe", mensagem_id: "S1", citacao: "@você (o dono) tem conta na Stripe?" },
          { tipo: "pedido", quem_deve: "outro", o_que: "colocar o vídeo na intro", mensagem_id: "S2", citacao: "@Rafael coloca esse vídeo na intro" },
          { tipo: "pergunta", quem_deve: "dono", o_que: "x", mensagem_id: "S1", citacao: "@você tem conta no Stripe?" },
        ],
      });
      assert.equal((r.compromissos_gravados as unknown[]).length, 2, JSON.stringify(r));
      assert.equal((r.recusados as unknown[]).length, 1);
    } finally {
      await fechar();
    }
    const citacoes = (await banco()).compromissos(GRUPO).map((c) => c.citacao);
    assert.ok(citacoes.includes("@você (o dono) tem conta na Stripe?"), "fica guardada como a IA viu, sem o código cru");
  });
});
