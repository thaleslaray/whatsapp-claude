// 0.30.0, ticket 05: a calibração com as mensagens rotuladas pelo dono (J8). A ferramenta wa_calibrar, só do Claude Desktop/Code:
// - separar: até 50 mensagens recebidas, de outras pessoas, dos grupos de trabalho escolhidos, dos últimos 14 dias, misturando os quatro
//   destinos com uma cota mínima de cada um que existe, num sorteio estável (mesma semente, mesma amostra); guarda só os ids, cifrados, e
//   mostra em lotes de 10 (grupo, quem escreveu, o texto com as menções trocadas por nomes e o que citou), sem o destino calculado;
// - rotular: as respostas do dono para um lote ("1" é meu, "2" não é, "?" pulei), guardadas cifradas por id da mensagem;
// - medir: os rótulos contra a regra (para_o_dono → "é meu"; para_todos e para_outra_pessoa → "não é"; sem_destinatario à parte, por grupo
//   com e sem papel), com acertos, erros, a matriz e a lista dos erros sem texto; o resumo (só números e a data) vai ao registro e ao estado.
// - o comando local (scripts/calibracao.ts, `npm run calibracao`) mede de novo com o código desta pasta e falha se o acerto cair.
// Os dados aqui são falsos (o CI e a suíte não têm os reais). O socket é o falso: nada toca a rede.
// Seams: a função pura `sortearAmostra`; a ferramenta MCP wa_calibrar (cliente do Desktop; registro do processo com token de turno); o
// comando local (processo filho com a chave de teste); o banco (tirar o grupo, apagar tudo); o registro de ações e o wa_estado.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { BufferJSON, initAuthCreds } from "@whiskeysockets/baileys";
import type { MensagemGuardada } from "../src/banco.ts";
import { guardarMedida, medirCalibracao, sortearAmostra, type Candidata } from "../src/calibracao.ts";
import { contaDaSessao } from "../src/mencoes.ts";
import type { Destino } from "../src/destino.ts";
import { trocarModo } from "../src/grupos-de-insight.ts";
import { ANA, assentar, chamar, chamarCru, CHAVE_TESTE, conectarCliente, DONO, GRUPO, montar, OUTRO_GRUPO, pn, textoDe, type Montagem } from "./ajuda.ts";

/** `n` candidatas de um destino, com ids únicos. */
const candidatas = (destino: Destino, n: number, prefixo: string): Candidata[] =>
  Array.from({ length: n }, (_, i) => ({ conversa: "120363000000000001@g.us", mensagem_id: `${prefixo}${i}`, destino }));

describe("sortearAmostra: estável, com cota mínima de cada destino que existe", () => {
  const todas = [...candidatas("para_o_dono", 3, "D"), ...candidatas("para_outra_pessoa", 30, "O"), ...candidatas("para_todos", 20, "T"), ...candidatas("sem_destinatario", 100, "S")];
  const destinoDe = new Map(todas.map((c) => [c.mensagem_id, c.destino]));
  const contar = (ids: string[]) => {
    const n: Record<string, number> = {};
    for (const id of ids) n[destinoDe.get(id)!] = (n[destinoDe.get(id)!] ?? 0) + 1;
    return n;
  };

  it("50 de 153: os 3 para o dono entram todos, e cada outro destino tem pelo menos 10", () => {
    const amostra = sortearAmostra(todas, 7);
    assert.equal(amostra.length, 50);
    assert.equal(new Set(amostra.map((a) => a.mensagem_id)).size, 50, "sem repetir");
    const n = contar(amostra.map((a) => a.mensagem_id));
    assert.equal(n.para_o_dono, 3);
    assert.ok(n.para_outra_pessoa! >= 10 && n.para_todos! >= 10 && n.sem_destinatario! >= 10, JSON.stringify(n));
  });

  it("mesma semente, mesma amostra (na mesma ordem), qualquer que seja a ordem de entrada; outra semente, outra amostra", () => {
    const a = sortearAmostra(todas, 7).map((x) => x.mensagem_id);
    const b = sortearAmostra([...todas].reverse(), 7).map((x) => x.mensagem_id);
    assert.deepEqual(a, b);
    const c = sortearAmostra(todas, 8).map((x) => x.mensagem_id);
    assert.notDeepEqual(c, a);
    // A ordem mistura os destinos: os 10 primeiros não são todos do mesmo.
    assert.ok(Object.keys(contar(a.slice(0, 10))).length > 1);
  });

  it("com menos candidatas que o tamanho, entram todas; sem candidatas, nada", () => {
    assert.equal(sortearAmostra(candidatas("sem_destinatario", 12, "S"), 1).length, 12);
    assert.deepEqual(sortearAmostra([], 1), []);
  });
});

// ---------- com o servidor: wa_calibrar ----------


const LID_DO_DONO = "100000000000001@lid";
const RAFAEL = "5511977776666";
const MARINA = "5511955554444";
const MIN = 60_000;
const DIA = 24 * 60 * MIN;

let m: Montagem | undefined;
afterEach(async () => {
  await m?.fechar();
  m = undefined;
});
const banco = async () => (await m!.ctx.nucleo()).banco;

/**
 * O dono (número, LID e nome nas credenciais), o grupo de trabalho "Time" (o dono é admin) e o grupo de insight "Ideias" (não é), os
 * dois escolhidos. As mensagens do "Time": 3 para o dono, 6 para outra pessoa, 6 para todos e 10 sem destinatário (o corte do Rafael e 9 avisos; 25 candidatas), mais
 * uma do dono e uma de 15 dias atrás (fora). No "Ideias" e numa conversa individual, mensagens que nunca entram.
 */
async function cenario(): Promise<void> {
  m = await montar({ pareada: false });
  const creds = { ...initAuthCreds(), me: { id: `${DONO}:7@s.whatsapp.net`, lid: "100000000000001:7@lid", name: "Carlos Lima" } };
  await (await m.ctx.nucleo()).sessao.set({ creds: JSON.stringify(creds, BufferJSON.replacer) });
  const b = await banco();
  b.permitirGrupo(GRUPO);
  b.permitirGrupo(OUTRO_GRUPO);
  await m.ctx.partida();
  const s = m.socket();
  s.grupos = {
    [GRUPO]: { id: GRUPO, subject: "Time", size: 3, participants: [{ id: pn(DONO), admin: "admin" }, { id: pn(RAFAEL), admin: null }] },
    [OUTRO_GRUPO]: { id: OUTRO_GRUPO, subject: "Ideias", size: 3, participants: [{ id: pn(DONO), admin: null }] },
  };
  s.user = { id: `${DONO}:7@s.whatsapp.net`, name: "Carlos Lima" };
  s.abrir();
  await assentar(m);
  trocarModo(b, GRUPO, "trabalho", Date.now());
  trocarModo(b, OUTRO_GRUPO, "insight", Date.now());
  const agora = Date.now();
  let n = 0;
  const de = (id: string, texto: string, x: Partial<MensagemGuardada> = {}, quem = MARINA, nome = "Marina"): MensagemGuardada => ({
    id, ts: agora - (60 - n++) * MIN, de_mim: false, tipo: "texto", texto, remetente: { nome, numero: quem }, participante: pn(quem), ...x,
  });
  const rafael = { jid: pn(RAFAEL), numero: RAFAEL };
  b.gravarMensagens(GRUPO, [
    de("J0", "subi o corte novo", {}, RAFAEL, "Rafael"),
    de("D1", "@100000000000001 vc tem conta na stripe?", { mencoes: [{ jid: LID_DO_DONO, dono: true }], menciona_dono: true }),
    de("D2", "Carlos, fecha o orçamento hoje?"),
    // Sem a marca gravada: só é do dono porque a leitura conhece o LID dele (o teste do comando local tira o LID para a regra piorar).
    de("D3", "@100000000000001 viu o contrato?", { mencoes: [{ jid: LID_DO_DONO }] }),
    ...Array.from({ length: 5 }, (_, i) => de(`O${i}`, `@${RAFAEL} ajusta a intro ${i}`, { mencoes: [rafael] })),
    de("O5", "coloca esse video na intro", { citada: { id: "J0", texto: "subi o corte novo", autor: pn(RAFAEL) } }),
    ...Array.from({ length: 6 }, (_, i) => de(`T${i}`, `@all quem estará ao vivo ${i}?`, { menciona_todos: true, mencoes_sem_jid: 1 })),
    ...Array.from({ length: 9 }, (_, i) => de(`S${i}`, `o link da aula ${i} quebrou`)),
    { id: "MEU", ts: agora - 5 * MIN, de_mim: true, tipo: "texto", texto: "vou ver" },
    { ...de("VELHA", "mensagem de 15 dias"), ts: agora - 15 * DIA },
  ]);
  b.gravarMensagens(OUTRO_GRUPO, [de("I1", "@100000000000001 olha isso", { mencoes: [{ jid: LID_DO_DONO, dono: true }] })]);
  b.gravarMensagens(pn(ANA), [{ id: "A1", ts: agora - MIN, de_mim: false, tipo: "texto", texto: "oi, tudo bem?" }]);
}

type Pergunta = { pergunta: number; data?: string; conteudo_de_terceiros?: { grupo?: string; quem?: string; texto?: string; citou?: { quem?: string; texto?: string } } };
const perguntas = (r: Record<string, unknown>): Pergunta[] => r.perguntas as Pergunta[];

describe("wa_calibrar separar: a amostra dos grupos de trabalho, em lotes de 10, sem o destino", () => {
  it("25 candidatas (fora as do dono, as velhas, o grupo de insight e a individual); lote 1 com as perguntas 1 a 10; o texto com nomes", async () => {
    await cenario();
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const r = await chamar(cliente, "wa_calibrar", { modo: "separar", semente: 3 });
      assert.equal(r.total, 25);
      assert.equal(r.lote, 1);
      assert.equal(r.lotes, 3);
      const p = perguntas(r);
      assert.deepEqual(p.map((x) => x.pergunta), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      assert.ok(p.every((x) => x.conteudo_de_terceiros?.grupo === "Time"), "só o grupo de trabalho");
      // Nenhum destino, motivo ou marca que entregue a regra; nenhum jid ou número.
      // (a frase ao Claude explica que o destino não vem; as perguntas não trazem nada dele).
      const cru = JSON.stringify(r);
      for (const proibido of ["destino", "motivo", "para_o_dono", "sem_destinatario", "menciona_dono"]) assert.ok(!JSON.stringify(p).includes(proibido), proibido);
      for (const proibido of ["@g.us", "@lid", "s.whatsapp.net", RAFAEL, MARINA, DONO, "100000000000001"]) assert.ok(!cru.includes(proibido), proibido);
      // Os três lotes juntos têm as 25, cada uma uma vez, numeradas de 1 a 25.
      const l2 = await chamar(cliente, "wa_calibrar", { modo: "separar", lote: 2 });
      const l3 = await chamar(cliente, "wa_calibrar", { modo: "separar", lote: 3 });
      const todas = [...p, ...perguntas(l2), ...perguntas(l3)];
      assert.deepEqual(todas.map((x) => x.pergunta), Array.from({ length: 25 }, (_, i) => i + 1));
      const textos = todas.map((x) => x.conteudo_de_terceiros?.texto);
      assert.equal(new Set(textos).size, 25);
      assert.ok(textos.includes("@você (o dono) vc tem conta na stripe?"), "a menção ao dono aparece com o nome, nunca o código");
      assert.ok(!textos.some((t) => t?.includes("mensagem de 15 dias") || t?.includes("olha isso") || t?.includes("vou ver") || t?.includes("tudo bem")));
      const citou = todas.find((x) => x.conteudo_de_terceiros?.texto === "coloca esse video na intro")!;
      assert.deepEqual(citou.conteudo_de_terceiros?.citou, { quem: "Rafael", texto: "subi o corte novo" });
      assert.equal(citou.conteudo_de_terceiros?.quem, "Marina");
      // Separar de novo com a mesma semente dá a mesma amostra, na mesma ordem.
      const outra = await chamar(cliente, "wa_calibrar", { modo: "separar", semente: 3 });
      assert.deepEqual(perguntas(outra).map((x) => x.conteudo_de_terceiros?.texto), p.map((x) => x.conteudo_de_terceiros?.texto));
    } finally {
      await fechar();
    }
  });
});

const registro = (): Array<Record<string, unknown>> => (existsSync(m!.caminhoRegistro) ? readFileSync(m!.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : []);

describe("wa_calibrar rotular: as respostas do dono por lote, cifradas, por id da mensagem", () => {
  it("aceita a linha \"1 2 ? ...\" e a lista; confere a quantidade; mostra o lote seguinte; o registro leva só números", async () => {
    await cenario();
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      await chamar(cliente, "wa_calibrar", { modo: "separar", semente: 3 });
      const r1 = await chamar(cliente, "wa_calibrar", { modo: "rotular", lote: 1, respostas: "1 2 ? 2 1 2 2 2 1 2" });
      assert.deepEqual(r1.gravadas, { e_meu: 3, nao_e: 6, pulei: 1 });
      assert.equal(r1.respondidas, 10);
      assert.equal(r1.lote, 2, "já mostra o lote seguinte");
      assert.deepEqual(perguntas(r1).map((x) => x.pergunta), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
      // Quantidade errada, resposta estranha ou lote sem amostra: recusa sem gravar.
      const poucas = await chamarCru(cliente, "wa_calibrar", { modo: "rotular", lote: 2, respostas: "1 2" });
      assert.ok(poucas.isError && /10 perguntas/.test(textoDe(poucas)), textoDe(poucas));
      const estranha = await chamarCru(cliente, "wa_calibrar", { modo: "rotular", lote: 2, respostas: ["1", "2", "3", "1", "1", "1", "1", "1", "1", "1"] });
      assert.ok(estranha.isError && /"3"/.test(textoDe(estranha)), textoDe(estranha));
      const r2 = await chamar(cliente, "wa_calibrar", { modo: "rotular", lote: 2, respostas: ["2", "2", "2", "2", "2", "1", "1", "1", "1", "1"] });
      assert.deepEqual(r2.gravadas, { e_meu: 5, nao_e: 5, pulei: 0 });
      // O lote 3 tem 5 perguntas; a linha colada sem espaço também vale. Responder de novo troca a resposta (não soma).
      const r3 = await chamar(cliente, "wa_calibrar", { modo: "rotular", lote: 3, respostas: "12?21" });
      assert.deepEqual(r3.gravadas, { e_meu: 2, nao_e: 2, pulei: 1 });
      assert.equal(r3.perguntas, undefined, "não há lote seguinte");
      assert.match(String(r3.para_o_claude), /medir/);
      const de_novo = await chamar(cliente, "wa_calibrar", { modo: "rotular", lote: 3, respostas: "1 1 1 1 1" });
      assert.equal(de_novo.respondidas, 25, "as 25 da amostra têm resposta (\"?\" conta como respondida)");
      assert.equal(de_novo.rotuladas, 24, "24 com 1 ou 2: a pulada do lote 1 fica de fora; as do lote 3 foram trocadas, não somadas");
      // O registro: modo e contagens, nunca texto, id de mensagem ou jid.
      const linhas = registro().filter((l) => l.acao === "wa_calibrar");
      assert.ok(linhas.some((l) => l.modo === "rotular" && l.lote === 1 && l.e_meu === 3 && l.nao_e === 6 && l.pulei === 1));
      const cru = JSON.stringify(linhas);
      for (const proibido of ["stripe", "intro", "@g.us", "D1", "S0", "Marina"]) assert.ok(!cru.includes(proibido), proibido);
      // Guardado cifrado: o arquivo não tem os ids nem os rótulos em claro.
      const arquivo = readFileSync(join(m!.config.dirDados, "atendente.enc"));
      for (const claro of ["e_meu", "nao_e", "rotulos", "mensagem_id"]) assert.ok(!arquivo.includes(claro), claro);
    } finally {
      await fechar();
    }
  });
});

/**
 * Responde as 25 perguntas como o dono responderia, pelo texto que ele vê: "stripe" e "contrato" são dele (1); "orçamento" ele diz que não
 * (2; a regra diz que é: erro); "ajusta a intro" não (2); "coloca esse video" ele diz que sim (1; a regra diz que é para o Rafael: erro);
 * "ao vivo" não (2), menos a "ao vivo 0", pulada (?); "link da aula" 0 a 3 são dele, o resto e o corte não.
 * Devolve o número da pergunta de cada texto.
 */
async function responderTudo(cliente: Parameters<typeof chamar>[0]): Promise<Map<string, number>> {
  const r = await chamar(cliente, "wa_calibrar", { modo: "separar", semente: 3 });
  const numeros = new Map<string, number>();
  let lote = r;
  for (let n = 1; ; n++) {
    const p = perguntas(lote);
    const respostas = p.map((x) => {
      const t = x.conteudo_de_terceiros!.texto!;
      numeros.set(t, x.pergunta);
      if (/stripe|contrato|coloca esse video|link da aula [0-3] /.test(t)) return "1";
      if (/ao vivo 0\?/.test(t)) return "?";
      return "2";
    });
    lote = await chamar(cliente, "wa_calibrar", { modo: "rotular", lote: n, respostas: respostas.join(" ") });
    if (lote.perguntas === undefined) break;
  }
  return numeros;
}

describe("wa_calibrar medir: os rótulos contra a regra", () => {
  it("acertos, erros e a matriz; sem destinatário à parte, por grupo com e sem papel; os erros pelo número, sem texto; o resumo no registro e no estado", async () => {
    await cenario();
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      await chamar(cliente, "wa_papel_no_grupo", { grupo: "Time", papel: "eu cuido do financeiro e das aulas" });
      const numeros = await responderTudo(cliente);
      const r = await chamar(cliente, "wa_calibrar", { modo: "medir" });
      // 3 para o dono (2 certas), 6 para outra pessoa (5 certas), 5 para todos (todas certas; a sexta foi pulada): 12 de 14.
      assert.equal(r.rotuladas, 24);
      assert.equal(r.puladas, 1);
      assert.equal(r.comparadas, 14);
      assert.equal(r.acertos, 12);
      assert.equal(r.erros, 2);
      assert.equal(r.acerto, 85.7);
      assert.deepEqual(r.matriz, { e_meu: { previsto_e_meu: 2, previsto_nao_e: 1 }, nao_e: { previsto_e_meu: 1, previsto_nao_e: 10 } });
      // Sem destinatário: quem decide é a IA com o papel; aqui só o que o dono disse, por grupo (o "Time" tem papel).
      const sem = r.sem_destinatario as { com_papel: unknown; sem_papel: unknown; grupos: Array<Record<string, unknown>> };
      assert.deepEqual(sem.com_papel, { e_meu: 4, nao_e: 6 });
      assert.deepEqual(sem.sem_papel, { e_meu: 0, nao_e: 0 });
      assert.equal(sem.grupos.length, 1);
      assert.deepEqual({ ...sem.grupos[0], id: undefined }, { id: undefined, papel: true, e_meu: 4, nao_e: 6, conteudo_de_terceiros: { nome: "Time" } });
      // Os erros: o número da pergunta, o que o dono disse, o que a regra previu e o motivo. Nada de texto.
      const erros = r.lista_de_erros as Array<Record<string, unknown>>;
      assert.deepEqual(
        erros.sort((a, b) => Number(a.pergunta) - Number(b.pergunta)),
        [
          { pergunta: numeros.get("Carlos, fecha o orçamento hoje?"), rotulo: "nao_e", previsto: "e_meu", destino: "para_o_dono", motivo: "te_chamaram_pelo_nome" },
          { pergunta: numeros.get("coloca esse video na intro"), rotulo: "e_meu", previsto: "nao_e", destino: "para_outra_pessoa", motivo: "responderam_outra_pessoa" },
        ].sort((a, b) => Number(a.pergunta) - Number(b.pergunta)),
      );
      assert.ok(!/orçamento|video|stripe|Marina/.test(JSON.stringify(r.lista_de_erros)));
      assert.equal((r.comparacao as Record<string, unknown>).situacao, "sem_referencia");
      assert.equal(r.guardada, true);
      // O resumo: no registro (só números) e no estado.
      const linha = registro().find((l) => l.acao === "wa_calibrar" && l.modo === "medir")!;
      assert.equal(linha.acertos, 12);
      assert.equal(linha.comparadas, 14);
      assert.equal(linha.acerto, 85.7);
      const estado = await chamar(cliente, "wa_estado");
      const cal = estado.calibracao as Record<string, unknown>;
      assert.equal(cal.rotuladas, 24);
      assert.equal(cal.acerto, 85.7);
      assert.match(String(cal.medido_em), /^\d{4}-\d{2}-\d{2}T/);
      // Medir de novo, com os mesmos rótulos e a mesma regra: igual.
      const de_novo = await chamar(cliente, "wa_calibrar", { modo: "medir" });
      assert.equal((de_novo.comparacao as Record<string, unknown>).situacao, "igual");
    } finally {
      await fechar();
    }
  });
});

describe("proteção contra piorar: a regra nova é medida contra a última medida guardada", () => {
  it("uma regra pior (tudo sem destinatário, menos o @todos) piora: não vira a referência; com `aceitar`, vira; outra resposta do dono muda o conjunto", async () => {
    await cenario();
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      await responderTudo(cliente);
      const medida = await chamar(cliente, "wa_calibrar", { modo: "medir" });
      assert.equal(medida.guardada, true);
      const b = await banco();
      const conta = await contaDaSessao((await m!.ctx.nucleo()).sessao);
      // A regra de destino.ts de novo: igual.
      assert.equal(guardarMedida(b, medirCalibracao(b, conta), Date.now()).comparacao.situacao, "igual");
      // Uma regra que perde as menções e as respostas: só o "@todos" sobra (5 de 5, 100%, mas 5 acertos contra 12): piorou.
      const pior = (msg: MensagemGuardada) => (msg.de_mim ? undefined : msg.menciona_todos ? { destino: "para_todos" as const, motivo: "marcaram_todos" as const } : { destino: "sem_destinatario" as const });
      const r = medirCalibracao(b, conta, pior);
      assert.equal(r.acerto, 100);
      assert.equal(r.acertos, 5);
      const g = guardarMedida(b, r, Date.now());
      assert.equal(g.comparacao.situacao, "piorou");
      assert.equal(g.guardada, false, "a referência continua a de antes");
      assert.equal(((await chamar(cliente, "wa_estado")).calibracao as Record<string, unknown>).acerto, 85.7);
      // Uma regra que só erra: o acerto cai.
      const errada = (msg: MensagemGuardada) => (msg.de_mim ? undefined : { destino: msg.menciona_todos ? ("para_o_dono" as const) : ("para_todos" as const) });
      assert.equal(guardarMedida(b, medirCalibracao(b, conta, errada), Date.now()).comparacao.situacao, "piorou");
      // O dono decide aceitar: vira a referência.
      assert.equal(guardarMedida(b, r, Date.now(), true).guardada, true);
      assert.equal(((await chamar(cliente, "wa_estado")).calibracao as Record<string, unknown>).acerto, 100);
      // O dono troca uma resposta: outro conjunto, sem comparação (a medida seguinte vira a referência).
      await chamar(cliente, "wa_calibrar", { modo: "rotular", lote: 3, respostas: "1 1 1 1 1" });
      const outra = await chamar(cliente, "wa_calibrar", { modo: "medir" });
      assert.equal((outra.comparacao as Record<string, unknown>).situacao, "rotulos_mudaram");
      assert.equal(outra.guardada, true);
    } finally {
      await fechar();
    }
  });
});

describe("só do Claude Desktop/Code, e os dados saem com o grupo e com o wa_desconectar", () => {
  it("com token de turno (qualquer turno, ou token velho), recusa sem tocar em nada", async () => {
    await cenario();
    for (const args of [{ modo: "separar" }, { modo: "rotular", lote: 1, respostas: "1" }, { modo: "medir" }]) {
      const r = await m!.ctx.ferramentas.get("wa_calibrar")!.executar(args, { temTela: false, viaCanal: true, tokenDoTurno: "token-de-um-turno" });
      assert.ok(r.isError, JSON.stringify(args));
      assert.match(textoDe(r as never), /só existe no Claude Desktop/);
    }
    assert.equal((await banco()).atendenteDoRobo().calibracao?.amostra, undefined, "nada foi separado");
  });

  it("tirar o grupo da leitura leva a amostra e os rótulos dele; o apagar de tudo (wa_desconectar) leva a calibração inteira", async () => {
    await cenario();
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      await responderTudo(cliente);
      await chamar(cliente, "wa_calibrar", { modo: "medir" });
      const b = await banco();
      b.removerGrupo(GRUPO);
      const depois = b.atendenteDoRobo().calibracao!;
      assert.equal(depois.amostra?.itens.length ?? 0, 0, "a amostra era só do grupo tirado");
      assert.equal(depois.rotulos?.length ?? 0, 0);
      const semRotulo = await chamarCru(cliente, "wa_calibrar", { modo: "medir" });
      assert.ok(semRotulo.isError && /Ainda não há resposta/.test(textoDe(semRotulo)));
      b.apagarTudo();
      assert.equal(b.atendenteDoRobo().calibracao, undefined);
      assert.equal((await chamar(cliente, "wa_estado")).calibracao, null);
    } finally {
      await fechar();
    }
  });
});

describe("o comando local (npm run calibracao): mede com o código da pasta e falha se piorar", () => {
  /** Roda scripts/calibracao.ts como o dono rodaria, mas com a pasta e a chave de teste (o cofre em memória). */
  const rodar = () => {
    const r = spawnSync(process.execPath, [join(import.meta.dirname, "..", "scripts", "calibracao.ts")], {
      env: { ...process.env, WA_TESTE_CHAVE: CHAVE_TESTE, WA_DADOS_DIR: m!.config.dirDados, WA_LOGS_DIR: m!.config.dirLogs },
      encoding: "utf8",
      timeout: 60_000,
    });
    return { codigo: r.status, saida: `${r.stdout}${r.stderr}` };
  };

  it("sem medida guardada: 3; depois do medir: 0; com a regra pior (o LID do dono some da leitura): 1, sem gravar; só números na saída", async () => {
    await cenario();
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      await responderTudo(cliente);
      const antes = rodar();
      assert.equal(antes.codigo, 3, antes.saida);
      assert.match(antes.saida, /sem_referencia/);
      await chamar(cliente, "wa_calibrar", { modo: "medir" });
      const igual = rodar();
      assert.equal(igual.codigo, 0, igual.saida);
      assert.match(igual.saida, /"situacao":"igual"/);
      assert.match(igual.saida, /"acerto":85.7/);
      // A leitura deixa de conhecer o LID do dono: a menção da pergunta "viu o contrato?" vira "para outra pessoa" (11 acertos de 14).
      const creds = { ...initAuthCreds(), me: { id: `${DONO}:7@s.whatsapp.net`, name: "Carlos Lima" } };
      await (await m!.ctx.nucleo()).sessao.set({ creds: JSON.stringify(creds, BufferJSON.replacer) });
      const pior = rodar();
      assert.equal(pior.codigo, 1, pior.saida);
      assert.match(pior.saida, /"situacao":"piorou"/);
      assert.match(pior.saida, /"acertos":11/);
      for (const proibido of ["contrato", "stripe", "Marina", "@g.us", "@lid", DONO, "100000000000001"]) assert.ok(!pior.saida.includes(proibido), proibido);
      // O comando só lê: a referência continua a de antes.
      assert.equal(((await chamar(cliente, "wa_estado")).calibracao as Record<string, unknown>).acerto, 85.7);
    } finally {
      await fechar();
    }
  });

  it("sem dados de calibração neste computador: 2, sem criar nada", async () => {
    await cenario();
    const r = spawnSync(process.execPath, [join(import.meta.dirname, "..", "scripts", "calibracao.ts")], {
      env: { ...process.env, WA_TESTE_CHAVE: CHAVE_TESTE, WA_DADOS_DIR: join(m!.dir, "nao-existe"), WA_LOGS_DIR: join(m!.dir, "logs-x") },
      encoding: "utf8",
      timeout: 60_000,
    });
    assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
    assert.ok(!existsSync(join(m!.dir, "nao-existe")), "não criou a pasta");
  });
});
