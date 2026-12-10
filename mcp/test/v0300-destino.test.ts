// 0.30.0, ticket 02: o destino de cada mensagem de grupo, decidido no código pela estrutura (para o dono, para outra pessoa, para todos,
// sem destinatário), com o motivo. A IA que lê (o turno do leitor de grupos, wa_leitor_conversa e wa_ler_conversa) recebe isso pronto; o
// leitor só anota como do dono o que é para o dono (o servidor confere e recusa o resto), cada compromisso guarda o motivo, os abertos de
// antes passam uma vez pela regra nova (sem apagar, com volta atrás) e o dono fecha um item como "não é comigo" (o exemplo fica guardado).
// Os casos reais de 05/12 viram mensagens falsas. O socket é o falso: nada toca a rede.
// Seams: a função pura `destinoDaMensagem`; o turno do leitor (claude falso: o contexto que recebe e a saída que dá); as ferramentas MCP
// (wa_ler_conversa, wa_leitor_conversa, wa_memoria, wa_anotar); o banco (compromissos guardados; a reavaliação na partida).

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { BufferJSON, initAuthCreds } from "@whiskeysockets/baileys";
import type { MensagemGuardada } from "../src/banco.ts";
import { destinoDaMensagem, reavaliarCompromissosAbertos, recusaDoLeitor, RECUSA_PARA_OUTRA_PESSOA, RECUSA_PARA_TODOS, RECUSA_SEM_PAPEL, type ODono } from "../src/destino.ts";
import { ANA, assentar, BETO, chamar, chamarCru, conectarCliente, DONO, GRUPO, montar, pn, type Montagem } from "./ajuda.ts";

/** O LID do dono no caso real de 05/12. */
const LID_DO_DONO = "100000000000001@lid";
const NUMERO_DO_DONO = "5511988887777";
const MARINA = "5511955554444";
const RAFAEL = "5511977776666";

/** O dono como a leitura o conhece: o LID e o número da conta, o nome dela e as mensagens guardadas (para a citada antiga). */
function oDono(guardadas: Array<Pick<MensagemGuardada, "id" | "de_mim" | "participante">> = []): ODono {
  const porId = new Map(guardadas.map((m) => [m.id, m]));
  return {
    ehDono: (jid) => jid === LID_DO_DONO || jid === `${NUMERO_DO_DONO}@s.whatsapp.net`,
    digitosDoDono: (d) => d === "100000000000001" || d === NUMERO_DO_DONO,
    nome: "Carlos Lima",
    citadaGuardada: (id) => porId.get(id),
  };
}

/** Uma mensagem de grupo da Marina (ou de quem for), como o transporte a guardaria. */
const doGrupo = (texto: string, x: Partial<MensagemGuardada> = {}, quem = MARINA): MensagemGuardada => ({
  id: "M1",
  ts: 1,
  de_mim: false,
  tipo: "texto",
  texto,
  remetente: { nome: "Marina", numero: quem },
  participante: `${quem}@s.whatsapp.net`,
  ...x,
});

describe("destinoDaMensagem: a estrutura decide, nesta ordem", () => {
  it("caso real de 05/12: \"@<LID do dono> vc tem conta na stripe com o cnpj da empresa?\" é para o dono (te marcaram)", () => {
    const m = doGrupo("@100000000000001 vc tem conta na stripe com o cnpj da empresa?", { mencoes: [{ jid: LID_DO_DONO, dono: true }], menciona_dono: true });
    assert.deepEqual(destinoDaMensagem(m, oDono()), { destino: "para_o_dono", motivo: "te_marcaram" });
    // Sem a marca gravada (o LID foi aprendido depois): a leitura compara de novo, pelo LID e pelo número.
    assert.deepEqual(destinoDaMensagem(doGrupo("@100000000000001 oi", { mencoes: [{ jid: LID_DO_DONO }] }), oDono()), { destino: "para_o_dono", motivo: "te_marcaram" });
    assert.deepEqual(destinoDaMensagem(doGrupo(`@${NUMERO_DO_DONO} oi`, { mencoes: [{ jid: `${NUMERO_DO_DONO}@s.whatsapp.net`, numero: NUMERO_DO_DONO }] }), oDono())?.destino, "para_o_dono");
  });

  it("resposta a uma mensagem do dono é para o dono (responderam sua mensagem); a mensagem antiga acha a citada no banco", () => {
    const nova = doGrupo("pode deixar, faço hoje", { citada: { id: "D1", texto: "alguém revisa a aula 3?", autor: LID_DO_DONO, do_dono: true } });
    assert.deepEqual(destinoDaMensagem(nova, oDono()), { destino: "para_o_dono", motivo: "responderam_sua_mensagem" });
    const antiga = doGrupo("pode deixar", { citada: { id: "D1", texto: "alguém revisa a aula 3?" } });
    assert.deepEqual(destinoDaMensagem(antiga, oDono([{ id: "D1", de_mim: true }])), { destino: "para_o_dono", motivo: "responderam_sua_mensagem" });
  });

  it("o nome do dono no começo é chamado direto (te chamaram pelo nome); o nome no meio não é", () => {
    assert.deepEqual(destinoDaMensagem(doGrupo("Carlos, consegue ver o contrato hoje?"), oDono()), { destino: "para_o_dono", motivo: "te_chamaram_pelo_nome" });
    assert.equal(destinoDaMensagem(doGrupo("falei com o Carlos ontem"), oDono())?.destino, "sem_destinatario");
  });

  it("menção antiga ao dono (só `menciona_dono`) e o \"@dígitos\" do dono no texto de uma mensagem antiga também são \"te marcaram\"", () => {
    assert.deepEqual(destinoDaMensagem(doGrupo("vc viu?", { menciona_dono: true }), oDono()), { destino: "para_o_dono", motivo: "te_marcaram" });
    assert.deepEqual(destinoDaMensagem(doGrupo("@100000000000001 vc viu?"), oDono()), { destino: "para_o_dono", motivo: "te_marcaram" });
  });

  it("menciona ou responde outra pessoa, e não o dono: para outra pessoa; marcar o dono junto vence", () => {
    const rafael = { jid: `${RAFAEL}@s.whatsapp.net`, numero: RAFAEL };
    assert.deepEqual(destinoDaMensagem(doGrupo(`@${RAFAEL} coloca esse video na intro`, { mencoes: [rafael] }), oDono()), { destino: "para_outra_pessoa", motivo: "marcaram_outra_pessoa" });
    const resposta = doGrupo("coloca esse video na intro", { citada: { id: "J1", texto: "subi o corte", autor: `${RAFAEL}@s.whatsapp.net` } });
    assert.deepEqual(destinoDaMensagem(resposta, oDono()), { destino: "para_outra_pessoa", motivo: "responderam_outra_pessoa" });
    const antiga = doGrupo("coloca esse video na intro", { citada: { id: "J1" } });
    assert.deepEqual(destinoDaMensagem(antiga, oDono([{ id: "J1", de_mim: false, participante: `${RAFAEL}@s.whatsapp.net` }])), { destino: "para_outra_pessoa", motivo: "responderam_outra_pessoa" });
    const osDois = doGrupo(`@${RAFAEL} e @100000000000001 vejam`, { mencoes: [rafael, { jid: LID_DO_DONO, dono: true }] });
    assert.deepEqual(destinoDaMensagem(osDois, oDono()), { destino: "para_o_dono", motivo: "te_marcaram" });
  });

  it("responder a si mesma não é falar com outra pessoa", () => {
    const m = doGrupo("e mais isto", { citada: { id: "S1", texto: "coloca esse video na intro", autor: `${MARINA}@s.whatsapp.net` } });
    assert.equal(destinoDaMensagem(m, oDono())?.destino, "sem_destinatario");
  });

  it("caso real de 05/12: \"@all quem estará ao vivo hoje?\" é para todos, pelo campo do protocolo e também só pelo texto", () => {
    assert.deepEqual(destinoDaMensagem(doGrupo("@all quem estará ao vivo hoje?", { menciona_todos: true, mencoes_sem_jid: 1 }), oDono()), { destino: "para_todos", motivo: "marcaram_todos" });
    assert.deepEqual(destinoDaMensagem(doGrupo("@all quem estará ao vivo hoje?"), oDono()), { destino: "para_todos", motivo: "marcaram_todos" });
    assert.equal(destinoDaMensagem(doGrupo("reunião às 15h @todos"), oDono())?.destino, "para_todos");
  });

  it("caso real de 05/12: \"Galera, quem já testou o Muse aqui como Manychat?\" é para todos (pergunta ao grupo sem menção)", () => {
    assert.deepEqual(destinoDaMensagem(doGrupo("Galera, quem já testou o Muse aqui como Manychat?"), oDono()), { destino: "para_todos", motivo: "chamaram_o_grupo" });
    for (const t of ["pessoal, bom dia", "Gente! a placa sumiu", "Alguém sabe onde está a placa?", "alguem tem o link?", "Turma, amanhã não tem aula", "Todos: reunião às 15h", "time, bora?"]) {
      assert.equal(destinoDaMensagem(doGrupo(t), oDono())?.destino, "para_todos", t);
    }
  });

  it("detecção conservadora: \"todos\" e \"time\" sem vírgula, a palavra no meio e e-mail não contam", () => {
    // Revisão 06 (M2): "bom dia pessoal" saiu desta lista de propósito: a saudação no começo não esconde o chamado ao grupo (agora é
    // para todos; test/v0300-revisao.test.ts). A palavra no meio continua não contando.
    for (const t of ["Todos os vídeos estão prontos", "Time de vendas bateu a meta", "o pessoal do comercial pediu o vídeo", "manda pra contato@all.com", "gentem"]) {
      assert.equal(destinoDaMensagem(doGrupo(t), oDono())?.destino, "sem_destinatario", t);
    }
  });

  it("caso real de 05/12: \"coloca esse video na intro\" (Marina, sem menção) não tem destinatário", () => {
    assert.deepEqual(destinoDaMensagem(doGrupo("coloca esse video na intro"), oDono()), { destino: "sem_destinatario" });
  });

  it("mensagem do próprio dono não tem destino", () => {
    assert.equal(destinoDaMensagem({ de_mim: true, texto: "@all reunião" }, oDono()), undefined);
  });
});

describe("recusaDoLeitor: o leitor só anota como do dono o que é para o dono", () => {
  it("para todos e para outra pessoa: nunca; sem destinatário: só com o papel do dono no grupo (ticket 03); para o dono: sim", () => {
    assert.equal(recusaDoLeitor({ destino: "para_o_dono", motivo: "te_marcaram" }, false), undefined);
    assert.equal(recusaDoLeitor({ destino: "para_todos", motivo: "marcaram_todos" }, true), RECUSA_PARA_TODOS);
    assert.equal(recusaDoLeitor({ destino: "para_outra_pessoa", motivo: "marcaram_outra_pessoa" }, true), RECUSA_PARA_OUTRA_PESSOA);
    assert.equal(recusaDoLeitor({ destino: "sem_destinatario" }, false), RECUSA_SEM_PAPEL);
    assert.equal(recusaDoLeitor({ destino: "sem_destinatario" }, true), undefined);
    assert.match(RECUSA_PARA_TODOS, /grupo todo/);
    assert.match(RECUSA_PARA_OUTRA_PESSOA, /outra pessoa/);
  });
});

// ---------- com o servidor: wa_ler_conversa, a reavaliação dos abertos e o "não é comigo" ----------

let m: Montagem | undefined;
afterEach(async () => {
  await m?.fechar();
  m = undefined;
});
const banco = async () => (await m!.ctx.nucleo()).banco;
const MIN = 60_000;

/** O dono com o número, o LID e o nome nas credenciais; o grupo escolhido. `conectar: false` deixa a partida para o teste. */
async function comODono(o: { conectar?: boolean } = {}): Promise<void> {
  m = await montar({ pareada: false });
  const creds = { ...initAuthCreds(), me: { id: `${DONO}:7@s.whatsapp.net`, lid: "100000000000001:7@lid", name: "Carlos Lima" } };
  await (await m.ctx.nucleo()).sessao.set({ creds: JSON.stringify(creds, BufferJSON.replacer) });
  (await banco()).permitirGrupo(GRUPO);
  if (o.conectar ?? true) await partir();
}
async function partir(): Promise<void> {
  await m!.ctx.partida();
  const s = m!.socket();
  s.user = { id: `${DONO}:7@s.whatsapp.net`, name: "Carlos Lima" };
  s.abrir();
  await assentar(m!);
}

/** Os casos de 05/12 no grupo, como o transporte os deixaria (D0 é do dono). */
async function semearCasos(): Promise<void> {
  const agora = Date.now();
  const de = (id: string, minAtras: number, texto: string, x: Partial<MensagemGuardada> = {}, quem = ANA, nome = "Ana"): MensagemGuardada => ({
    id, ts: agora - minAtras * MIN, de_mim: false, tipo: "texto", texto, remetente: { nome, numero: quem }, participante: pn(quem), ...x,
  });
  (await banco()).gravarMensagens(GRUPO, [
    { id: "D0", ts: agora - 9 * MIN, de_mim: true, tipo: "texto", texto: "quem revisa a aula 3 até sexta?" },
    de("J1", 6, "coloca esse video na intro", {}, MARINA, "Marina"),
    de("A1", 5, "@all quem estará ao vivo hoje?", { menciona_todos: true, mencoes_sem_jid: 1 }),
    de("S1", 4, "@100000000000001 vc tem conta na stripe com o cnpj da empresa?", { mencoes: [{ jid: LID_DO_DONO, dono: true }], menciona_dono: true }, BETO, "Beto"),
    de("G1", 3, "Galera, quem já testou o Muse aqui como Manychat?", {}, BETO, "Beto"),
    de("R1", 2, "eu reviso a aula 3, me manda o link?", { citada: { id: "D0", texto: "quem revisa a aula 3 até sexta?" } }),
    de("T1", 1, "Carlos, fecha o orçamento hoje?", {}, BETO, "Beto"),
  ]);
}

describe("wa_ler_conversa: cada mensagem de grupo traz o destino e o motivo", () => {
  it("os casos de 05/12; a mensagem do dono e a conversa individual não têm destino", async () => {
    await comODono();
    await semearCasos();
    (await banco()).gravarMensagens(pn(ANA), [{ id: "I1", ts: Date.now() - MIN, de_mim: false, tipo: "texto", texto: "@all oi" }]);
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const r = await chamar(cliente, "wa_ler_conversa", { conversa: (await banco()).idPublico(GRUPO), limite: 50 });
      const lidas = r.mensagens as Array<Record<string, unknown>>;
      const de = (id: string) => {
        const x = lidas.find((y) => y.id === id);
        assert.ok(x, id);
        return [x.destino, x.motivo];
      };
      assert.deepEqual(de("S1"), ["para_o_dono", "te_marcaram"]);
      assert.deepEqual(de("R1"), ["para_o_dono", "responderam_sua_mensagem"], "mensagem antiga: a citada achada no banco é do dono");
      assert.deepEqual(de("T1"), ["para_o_dono", "te_chamaram_pelo_nome"], "o nome da conta do dono no começo");
      assert.deepEqual(de("A1"), ["para_todos", "marcaram_todos"]);
      assert.deepEqual(de("G1"), ["para_todos", "chamaram_o_grupo"]);
      assert.deepEqual(de("J1"), ["sem_destinatario", undefined]);
      assert.deepEqual(de("D0"), [undefined, undefined]);
      const ind = await chamar(cliente, "wa_ler_conversa", { conversa: (await banco()).idPublico(pn(ANA)) });
      assert.equal((ind.mensagens as Array<Record<string, unknown>>).find((y) => y.id === "I1")?.destino, undefined, "conversa individual não tem destino");
      const volta = await chamar(cliente, "wa_ler_conversa", { conversa: (await banco()).idPublico(GRUPO), em_volta_de: "S1" });
      assert.equal((volta.mensagens as Array<Record<string, unknown>>).find((y) => y.id === "S1")?.motivo, "te_marcaram", "também com em_volta_de");
    } finally {
      await fechar();
    }
  });
});

const registro = (): Array<Record<string, unknown>> =>
  existsSync(m!.caminhoRegistro) ? readFileSync(m!.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];

/** Os compromissos como a versão de antes os deixava (o leitor anotava o que achava do dono, sem destino). */
async function abertosDeAntes(): Promise<void> {
  const b = await banco();
  const r = b.anotar(
    GRUPO,
    {
      compromissos: [
        { tipo: "pedido", quem_deve: "dono", o_que: "colocar o vídeo na intro", mensagem_id: "J1", citacao: "coloca esse video na intro" },
        { tipo: "pergunta", quem_deve: "dono", o_que: "dizer se estará ao vivo", mensagem_id: "A1", citacao: "quem estará ao vivo hoje?" },
        { tipo: "pergunta", quem_deve: "dono", o_que: "dizer se tem conta na Stripe", mensagem_id: "S1", citacao: "vc tem conta na stripe com o cnpj da empresa?" },
        { tipo: "pergunta", quem_deve: "dono", o_que: "dizer se testou o Muse", mensagem_id: "G1", citacao: "quem já testou o Muse aqui como Manychat?" },
        { tipo: "pedido", quem_deve: "dono", o_que: "mandar o link da aula 3", mensagem_id: "R1", citacao: "me manda o link?" },
        { tipo: "pedido", quem_deve: "outro", o_que: "a Marina quer o vídeo na intro", mensagem_id: "J1", citacao: "coloca esse video na intro" },
        { tipo: "promessa", quem_deve: "dono", o_que: "achar quem revisa", mensagem_id: "D0", citacao: "quem revisa a aula 3 até sexta?" },
      ],
    },
    Date.now(),
  );
  assert.equal(r.gravados.length, 7, JSON.stringify(r.recusados));
}
const porMensagem = async (id: string, quem: "dono" | "outro" = "dono") => (await banco()).compromissos(GRUPO).find((c) => c.mensagem_id === id && c.quem_deve === quem)!;

describe("os compromissos abertos passam uma vez pela regra nova, sem apagar e com volta atrás", () => {
  it("na partida: para todos sai como \"não era do dono\"; para o dono fica com o motivo; sem destinatário fica \"a conferir\"; o registro só conta", async () => {
    await comODono({ conectar: false });
    await semearCasos();
    await abertosDeAntes();
    await partir();
    assert.equal((await porMensagem("A1")).estado, "nao_era_do_dono");
    assert.equal((await porMensagem("A1")).destino, "para_todos");
    assert.equal((await porMensagem("G1")).estado, "nao_era_do_dono");
    assert.equal((await porMensagem("S1")).estado, "aberto");
    assert.equal((await porMensagem("S1")).motivo, "te_marcaram");
    assert.equal((await porMensagem("R1")).motivo, "responderam_sua_mensagem");
    assert.equal((await porMensagem("J1")).estado, "aberto");
    assert.equal((await porMensagem("J1")).a_conferir, true);
    assert.equal((await porMensagem("J1", "outro")).destino, undefined, "o compromisso de outra pessoa não passa pela regra");
    assert.equal((await porMensagem("D0")).estado, "aberto", "a promessa do próprio dono fica como estava");
    assert.equal((await banco()).compromissos(GRUPO).length, 7, "nada foi apagado");
    const linha = registro().find((l) => l.evento === "compromissos_reavaliados");
    assert.deepEqual(linha && { ...linha, quando: undefined }, { quando: undefined, evento: "compromissos_reavaliados", reavaliados: 5, nao_era_do_dono: 2, a_conferir: 1, sem_mensagem: 0 });
    // Uma vez só: a segunda passada não faz nada (nem com um aberto novo para todos, gravado pelo Desktop depois).
    (await banco()).anotar(GRUPO, { reabrir: [{ id: (await porMensagem("G1")).id }] }, Date.now());
    assert.equal(reavaliarCompromissosAbertos(await banco(), {}, Date.now()), undefined);
    assert.equal((await porMensagem("G1")).estado, "aberto");
  });

  it("volta atrás: wa_memoria lista os \"não era do dono\" (e conta os a conferir); wa_anotar com `reabrir` traz de volta aos abertos", async () => {
    await comODono({ conectar: false });
    await semearCasos();
    await abertosDeAntes();
    await partir();
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const abertos = await chamar(cliente, "wa_memoria", { quem_deve: "dono" });
      const ids = (abertos.compromissos as Array<Record<string, unknown>>).map((c) => c.mensagem_id);
      assert.ok(!ids.includes("A1") && !ids.includes("G1") && ids.includes("S1"), JSON.stringify(ids));
      assert.equal((abertos.contagens as Record<string, unknown>).nao_era_do_dono, 2);
      assert.equal((abertos.contagens as Record<string, unknown>).a_conferir, 1);
      assert.equal((abertos.compromissos as Array<Record<string, unknown>>).find((c) => c.mensagem_id === "J1")?.a_conferir, true);
      const fora = await chamar(cliente, "wa_memoria", { estado: "nao_era_do_dono" });
      const a1 = (fora.compromissos as Array<Record<string, unknown>>).find((c) => c.mensagem_id === "A1")!;
      assert.equal(a1.estado, "nao_era_do_dono");
      assert.equal(a1.destino, "para_todos");
      assert.equal((fora.compromissos as unknown[]).length, 2);
      const r = await chamar(cliente, "wa_anotar", { conversa: (await banco()).idPublico(GRUPO), reabrir: [{ id: a1.id }] });
      assert.deepEqual(r.reabertos, [{ posicao: 1, id: a1.id, estado: "aberto" }]);
      const depois = await chamar(cliente, "wa_memoria", { quem_deve: "dono" });
      assert.ok((depois.compromissos as Array<Record<string, unknown>>).some((c) => c.mensagem_id === "A1"), "voltou aos abertos");
      const deNovo = await chamarCru(cliente, "wa_anotar", { conversa: (await banco()).idPublico(GRUPO), reabrir: [{ id: a1.id }] });
      assert.match(JSON.stringify(deNovo), /já está aberto/);
    } finally {
      await fechar();
    }
  });
});

describe("\"não é comigo\": o dono fecha um item, ele sai dos abertos e o exemplo fica guardado para a calibração", () => {
  it("wa_anotar com `fechar` nao_e_comigo: sai dos abertos, aparece com `estado`, o exemplo guarda só o id e o destino; o registro só conta", async () => {
    await comODono();
    await semearCasos();
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const conversa = (await banco()).idPublico(GRUPO);
      // Pelo Desktop (com o dono), o compromisso é gravado mesmo para todos (só o leitor é barrado), e guarda o destino.
      const g = await chamar(cliente, "wa_anotar", {
        conversa,
        compromissos: [
          { tipo: "pergunta", quem_deve: "dono", o_que: "dizer se tem conta na Stripe", mensagem_id: "S1", citacao: "vc tem conta na stripe com o cnpj da empresa?" },
          { tipo: "pergunta", quem_deve: "dono", o_que: "dizer se estará ao vivo", mensagem_id: "A1", citacao: "quem estará ao vivo hoje?" },
        ],
      });
      const [s1, a1] = g.compromissos_gravados as Array<{ id: string }>;
      assert.equal((await porMensagem("A1")).destino, "para_todos");
      assert.equal((await porMensagem("S1")).motivo, "te_marcaram");
      const r = await chamar(cliente, "wa_anotar", { conversa, fechar: [{ id: s1!.id, estado: "nao_e_comigo" }] });
      assert.deepEqual(r.fechados, [{ posicao: 1, id: s1!.id, estado: "nao_e_comigo" }]);
      const abertos = (await chamar(cliente, "wa_memoria", {})).compromissos as Array<Record<string, unknown>>;
      assert.deepEqual(abertos.map((c) => c.id), [a1!.id], "saiu dos abertos");
      const fora = (await chamar(cliente, "wa_memoria", { estado: "nao_e_comigo" })).compromissos as Array<Record<string, unknown>>;
      assert.deepEqual(fora.map((c) => [c.id, c.estado]), [[s1!.id, "nao_e_comigo"]]);
      const exemplos = (await banco()).atendenteDoRobo().calibracao?.exemplos ?? [];
      assert.deepEqual(exemplos.map(({ em: _em, ...e }) => e), [{ conversa: GRUPO, mensagem_id: "S1", destino: "para_o_dono", motivo: "te_marcaram", rotulo: "nao_e_comigo" }]);
      assert.ok(!JSON.stringify(exemplos).toLowerCase().includes("stripe"), "sem texto da mensagem");
      const linha = registro().filter((l) => l.acao === "wa_anotar").at(-1);
      assert.equal(linha?.nao_e_comigo, 1);
      assert.ok(!JSON.stringify(registro()).toLowerCase().includes("stripe"), "o registro não guarda conteúdo");
      // Volta atrás: reabrir traz de volta.
      await chamar(cliente, "wa_anotar", { conversa, reabrir: [{ id: s1!.id }] });
      assert.equal((await porMensagem("S1")).estado, "aberto");
    } finally {
      await fechar();
    }
  });

  it("tirar o grupo da leitura leva os exemplos dele junto", async () => {
    await comODono();
    await semearCasos();
    const b = await banco();
    const r = b.anotar(GRUPO, { compromissos: [{ tipo: "pergunta", quem_deve: "dono", o_que: "x", mensagem_id: "S1", citacao: "vc tem conta na stripe com o cnpj da empresa?" }] }, Date.now());
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      await chamar(cliente, "wa_anotar", { conversa: b.idPublico(GRUPO), fechar: [{ id: r.gravados[0]!.compromisso.id, estado: "nao_e_comigo" }] });
    } finally {
      await fechar();
    }
    assert.equal(b.atendenteDoRobo().calibracao?.exemplos.length, 1);
    b.removerGrupo(GRUPO);
    assert.equal(b.atendenteDoRobo().calibracao?.exemplos.length ?? 0, 0);
  });
});
