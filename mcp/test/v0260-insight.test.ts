// 0.26.0, ticket 04: grupos de insight × grupos de trabalho.
// Defeito real (04/12): o leitor de grupos rascunhou resposta ao Pedro no GRUPO DE OFERTAS, grupo em que o dono não é admin e que
// é só para insights. Agora cada grupo escolhido tem um modo: "insight" (padrão onde o dono não é admin, sem metadado de admin e nos 4
// grupos conhecidos) ou "trabalho" (onde ele é admin). Em grupo de insight o leitor não tira tarefa nem rascunha, salvo chamado direto
// do dono (menção ao número dele ou mensagem que começa com o nome dele): aviso "Te chamaram no <grupo>" + rascunho que só vai com o
// "1". O dono troca o modo (wa_modo_do_grupo). O resumo de insights lê só o novo desde a última marca, a marca anda quando o resumo é
// entregue, e o resumo vira fonte no cérebro (`fontes/AAAA-MM-DD-insights-<grupo ou geral>.md`).
// O Claude Code é SIMULADO (a saída vem de um arquivo que o teste escreve), o socket é o falso e o relógio é falso: nada toca a rede.
// Seams: o vigia (`ctx.avisos`, relógio falso), as ferramentas MCP (Desktop sem token; turno com o token pelo registro do processo),
// o banco (semear mensagens como o transporte as deixaria), o socket falso (grupos com participantes e admins; `messages.upsert`;
// `sendMessage`), o executável falso do Claude Code, o disco (a pasta do robô) e o registro de ações.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ANA, assentar, chamar, conectar, conectarCliente, DONO, GRUPO, montar, OUTRO_GRUPO, pn, RelogioFalso, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";
import { definirGruposDeInsightConhecidos, ehSementeDeInsight, GRUPOS_DE_INSIGHT_CONHECIDOS, modoDoGrupo, trocarModo } from "../src/grupos-de-insight.ts";

// Os grupos de insight conhecidos vêm vazios na versão pública: o teste injeta nomes fictícios.
definirGruposDeInsightConhecidos(["Grupo de Ofertas", "Comunidade Ágora", "Clube dos Agentes", "TurmaMonster"]);

const FALSO = `#!/usr/bin/env node
const fs = require("fs");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada }) + "\\n");
  const texto = fs.existsSync(process.env.WA_FALSO_SAIDA) ? fs.readFileSync(process.env.WA_FALSO_SAIDA, "utf8") : "";
  process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: texto }));
  process.exit(0);
});
`;

const MIN = 60_000;
const HORA = 60 * MIN;
const ONTEM = (h: number, mi = 0): number => {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  d.setHours(h, mi, 0, 0);
  return d.getTime();
};

let pasta: string;
let falso: string;
let logFalso: string;
let arquivoDaSaida: string;
let m: Montagem | undefined;
let s: SocketFalso;
let rel: RelogioFalso;
const antes: Record<string, string | undefined> = {};

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-insight-"));
  falso = join(pasta, "claude-falso");
  logFalso = join(pasta, "log.jsonl");
  arquivoDaSaida = join(pasta, "saida.txt");
  writeFileSync(falso, FALSO);
  chmodSync(falso, 0o755);
  for (const k of ["WA_FALSO_LOG", "WA_FALSO_SAIDA"]) antes[k] = process.env[k];
  process.env.WA_FALSO_LOG = logFalso;
  process.env.WA_FALSO_SAIDA = arquivoDaSaida;
  rel = new RelogioFalso();
  rel.agoraMs = ONTEM(14);
});
afterEach(async () => {
  await m?.fechar();
  m = undefined;
  for (const [k, v] of Object.entries(antes)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(pasta, { recursive: true, force: true });
});

const turnosVistos = (): Array<{ args: string[]; entrada: string }> => (existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const textosPara = (para: string): string[] =>
  s.chamadas.filter((c) => c.metodo === "sendMessage" && c.args[0] === para).map((c) => (c.args[1] as { text?: string }).text ?? "").filter((t) => t !== "");
const aoDono = () => textosPara(pn(DONO));
type Envio = { para: string; texto: string; id?: string; citou?: string };
const envios = (): Envio[] =>
  s.chamadas
    .filter((c) => c.metodo === "sendMessage")
    .map((c) => {
      const opcoes = c.args[2] as { messageId?: string; quoted?: { key?: { id?: string } } } | undefined;
      return { para: c.args[0] as string, texto: (c.args[1] as { text?: string }).text ?? "", id: opcoes?.messageId, ...(opcoes?.quoted?.key?.id ? { citou: opcoes.quoted.key.id } : {}) };
    })
    .filter((e) => e.texto !== "");
async function esperarTurnos(): Promise<void> {
  while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
}
async function chegar(...mensagens: ReturnType<typeof msg>[]): Promise<void> {
  s.mensagens(mensagens);
  await assentar(m!);
  await esperarTurnos();
}
const banco = async () => (await m!.ctx.nucleo()).banco;

/** Como o dono aparece nos participantes do grupo: admin, participante comum, ou fora da lista (sem metadado de admin). */
type Papel = "admin" | "comum" | "desconhecido";
const participantes = (papel: Papel): unknown[] => [
  ...(papel === "desconhecido" ? [] : [{ id: pn(DONO), admin: papel === "admin" ? "admin" : null }]),
  { id: pn(ANA), admin: papel === "admin" ? null : "superadmin" },
];

/** Dono conectado, robô e envio ligados; GRUPO (e OUTRO_GRUPO) escolhidos, com o nome e o papel do dono pedidos. */
async function cenario(o: { nome?: string; papel?: Papel; outro?: { nome: string; papel: Papel } } = {}): Promise<void> {
  m = await montar({
    caminhoDoClaude: falso,
    agora: () => rel.agora(),
    robo: { prazoMs: 5_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, avisos: { temporizador: rel } },
  });
  s = await conectar(m, {
    grupos: {
      [GRUPO]: { id: GRUPO, subject: o.nome ?? "Grupo de Ideias", size: 2, participants: participantes(o.papel ?? "comum") },
      [OUTRO_GRUPO]: { id: OUTRO_GRUPO, subject: o.outro?.nome ?? "Outro", size: 2, participants: participantes(o.outro?.papel ?? "comum") },
    },
  });
  await m.ctx.transporte?.esperar();
  const b = await banco();
  b.permitirGrupo(GRUPO);
  if (o.outro) b.permitirGrupo(OUTRO_GRUPO);
  b.definirRobo(true, rel.agora() - 5 * HORA);
  b.definirEnvio(true);
}

/** Uma mensagem do grupo, como o transporte a guardaria. */
async function noGrupoChega(id: string, texto: string, o: { jid?: string; nome?: string; minAtras?: number; mencionaDono?: boolean } = {}): Promise<void> {
  (await banco()).gravarMensagens(o.jid ?? GRUPO, [
    { id, ts: rel.agora() - (o.minAtras ?? 1) * MIN, de_mim: false, tipo: "texto", texto, remetente: { nome: o.nome ?? "Pedro", numero: ANA }, participante: pn(ANA), ...(o.mencionaDono ? { menciona_dono: true } : {}) },
  ]);
}

const tarefa = (o: { id: string; citacao: string; rascunho?: string }): string =>
  `<tarefa><tipo>pergunta</tipo><mensagem_id>${o.id}</mensagem_id><citacao>${o.citacao}</citacao><o_que>responder</o_que><responder>${o.rascunho ? "sim" : "nao"}</responder>${o.rascunho ? `<rascunho>${o.rascunho}</rascunho>` : ""}</tarefa>`;
const saida = (...tarefas: string[]): void => writeFileSync(arquivoDaSaida, tarefas.join("\n"));

async function passar(ms: number, passo = 15 * MIN): Promise<void> {
  for (let feito = 0; feito < ms; feito += passo) {
    rel.avancar(Math.min(passo, ms - feito));
    await m!.ctx.avisos.ocioso();
  }
}
const verificar = (): Promise<void> => passar(15 * MIN);

describe("caso real: grupo de insight (o dono não é admin), mensagem sem chamado direto", () => {
  it("nenhuma tarefa, nenhum rascunho, nada ao dono e nenhum turno gasto", async () => {
    await cenario({ papel: "comum" });
    await noGrupoChega("C1", "Alguém já testou o n8n novo? Vale a pena migrar?");
    // Se o leitor rodasse, esta saída viraria compromisso e rascunho (o defeito do dia 04/12).
    saida(tarefa({ id: "C1", citacao: "Alguém já testou o n8n novo?", rascunho: "Testei sim, vale muito!" }));
    await verificar();
    assert.equal((await banco()).compromissos(GRUPO).length, 0, "nenhuma tarefa");
    assert.equal((await banco()).atendenteDoRobo().rascunhos.length, 0, "nenhum rascunho");
    assert.equal((await banco()).atendenteDoRobo().leitor?.pendentes.length ?? 0, 0);
    assert.deepEqual(aoDono(), []);
    assert.deepEqual(textosPara(GRUPO), []);
    assert.equal(turnosVistos().length, 0, "sem chamado direto, o grupo de insight não gasta turno");
  });
});

describe("chamado direto do dono num grupo de insight: aviso + rascunho que só vai com o \"1\"", () => {
  it("mensagem que começa com o nome do dono: aviso \"Te chamaram no <grupo>\" com o rascunho; nada vira tarefa; nada vai ao grupo antes do \"1\"", async () => {
    await cenario({ papel: "comum" });
    await noGrupoChega("C0", "bom dia, pessoal");
    await noGrupoChega("C2", "Dono, você pode compartilhar aquele fluxo que mostrou ontem?");
    saida(tarefa({ id: "C2", citacao: "você pode compartilhar aquele fluxo", rascunho: "Posso sim, mando mais tarde!" }));
    await verificar();
    assert.equal(turnosVistos().length, 1, "o chamado direto gasta um turno do leitor");
    // O turno só recebe o chamado (e o resto só como contexto), com a instrução de grupo de insight.
    assert.match(turnosVistos()[0]!.entrada, /grupo de INSIGHT/);
    assert.match(turnosVistos()[0]!.entrada, /\[id C2\]/);
    assert.ok(!/\[id C0\]/.test(turnosVistos()[0]!.entrada), "a mensagem sem chamado não vai como pedido");
    assert.equal((await banco()).compromissos(GRUPO).length, 0, "chamado em grupo de insight não vira tarefa");
    assert.equal(aoDono().length, 1);
    const aviso = aoDono()[0]!;
    assert.match(aviso, /^Te chamaram no Grupo de Ideias: "Dono, você pode compartilhar aquele fluxo que mostrou ontem\?"/);
    assert.match(aviso, /Posso sim, mando mais tarde!/);
    assert.ok(aviso.endsWith("1 envia, 2 descarta, ou me diga o que mudar"));
    assert.deepEqual(textosPara(GRUPO), [], "nunca responde sozinho");
    // O "1" responde no grupo citando a mensagem do chamado.
    await chegar(msg({ jid: pn(DONO), deMim: true, texto: "1", id: "D1" }));
    const noGrupo = envios().filter((e) => e.para === GRUPO);
    assert.deepEqual(noGrupo.map((e) => e.texto), ["Posso sim, mando mais tarde!"]);
    assert.equal(noGrupo[0]!.citou, "C2");
    const estado = (await banco()).atendenteDoRobo().leitor!;
    assert.equal(estado.chamados?.n, 1, "o estado conta o chamado direto de hoje");
  });

  it("menção ao número do dono (vinda do WhatsApp, no metadado da mensagem) também é chamado direto; \"2\" descarta e nada vai ao grupo", async () => {
    await cenario({ papel: "comum" });
    // A mensagem chega pelo socket, com a menção ao dono no contextInfo: o transporte guarda a marca com a mensagem.
    await chegar(
      msg({
        jid: GRUPO,
        id: "M1",
        participante: pn(ANA),
        nome: "Pedro",
        ts: rel.agora() - MIN,
        message: { extendedTextMessage: { text: "@5511988887777 o que acha disso?", contextInfo: { mentionedJid: [pn(DONO)] } } },
      }),
    );
    assert.equal((await banco()).lerMensagens(GRUPO).find((x) => x.id === "M1")?.menciona_dono, true);
    saida(tarefa({ id: "M1", citacao: "o que acha disso?", rascunho: "Acho ótimo." }));
    await verificar();
    assert.equal(aoDono().length, 1);
    assert.match(aoDono()[0]!, /^Te chamaram no Grupo de Ideias/);
    await chegar(msg({ jid: pn(DONO), deMim: true, texto: "2", id: "D2" }));
    assert.deepEqual(textosPara(GRUPO), []);
    assert.equal((await banco()).atendenteDoRobo().rascunhos.length, 0);
  });

  it("o turno não propôs rascunho: o aviso vai sozinho (sem rascunho para aprovar)", async () => {
    await cenario({ papel: "comum" });
    await noGrupoChega("C3", "Dono: valeu pela dica!");
    saida("");
    await verificar();
    assert.equal(aoDono().length, 1);
    assert.match(aoDono()[0]!, /^Te chamaram no Grupo de Ideias: "Dono: valeu pela dica!"/);
    assert.ok(!aoDono()[0]!.includes("1 envia"), "sem rascunho, sem rodapé de aprovação");
    assert.equal((await banco()).atendenteDoRobo().rascunhos.length, 0);
  });

  it("nome no meio da mensagem não é chamado direto (só no começo); outra palavra que começa igual também não", async () => {
    await cenario({ papel: "comum" });
    await noGrupoChega("C4", "falei com o Dono ontem sobre isso");
    await noGrupoChega("C5", "Donovan, cadê você?");
    saida(tarefa({ id: "C4", citacao: "falei com o Dono", rascunho: "x" }));
    await verificar();
    assert.equal(turnosVistos().length, 0);
    assert.deepEqual(aoDono(), []);
  });
});

describe("o modo de cada grupo: padrão pelo admin, semente dos 4 grupos conhecidos, sem metadado = insight", () => {
  it("a lista embutida é vazia na versão pública; a injetada vale até ser trocada", () => {
    assert.deepEqual(GRUPOS_DE_INSIGHT_CONHECIDOS, []);
    const antes = definirGruposDeInsightConhecidos(GRUPOS_DE_INSIGHT_CONHECIDOS);
    try {
      assert.equal(ehSementeDeInsight("Grupo de Ofertas"), false, "sem lista, nenhum grupo é semente");
    } finally {
      definirGruposDeInsightConhecidos(antes);
    }
    assert.equal(ehSementeDeInsight("Grupo de Ofertas"), true);
  });

  it("grupo de trabalho (o dono é admin) segue como antes: tarefa e rascunho", async () => {
    await cenario({ papel: "admin", nome: "Equipe - Suporte" });
    // 0.30.0, ticket 02: o leitor só anota como do dono o que é para o dono (aqui, a menção a ele); sem destinatário e sem papel, não.
    await noGrupoChega("T1", "Pode revisar o contrato até sexta?", { mencionaDono: true });
    saida(tarefa({ id: "T1", citacao: "Pode revisar o contrato até sexta?", rascunho: "Reviso sim." }));
    await verificar();
    assert.equal((await banco()).compromissos(GRUPO).length, 1, "vira tarefa");
    assert.equal(aoDono().length, 1);
    assert.match(aoDono()[0]!, /^\*Rascunho para Pedro, no grupo Equipe - Suporte\*/, "o rascunho de sempre, sem o aviso de chamado");
  });

  it("os 4 grupos conhecidos começam como insight pelo nome (sem diferença de acento, maiúscula ou emoji), mesmo com o dono admin", async () => {
    for (const nome of ["🚀 GRUPO DE OFERTAS", "Comunidade Agora 🔑", "clube dos agentes", "Turma Monster"]) {
      await cenario({ papel: "admin", nome });
      await noGrupoChega("S1", "Alguém tem material sobre agentes?");
      saida(tarefa({ id: "S1", citacao: "Alguém tem material sobre agentes?", rascunho: "Tenho!" }));
      await verificar();
      assert.equal((await banco()).compromissos(GRUPO).length, 0, nome);
      assert.deepEqual(aoDono(), [], nome);
      assert.equal(turnosVistos().length, 0, nome);
      await m!.fechar();
      m = undefined;
    }
  });

  it("sem metadado de admin (o dono não aparece entre os participantes): insight, o lado seguro", async () => {
    await cenario({ papel: "desconhecido", nome: "Comunidade X" });
    await noGrupoChega("U1", "Pode me mandar o link?");
    saida(tarefa({ id: "U1", citacao: "Pode me mandar o link?", rascunho: "Mando." }));
    await verificar();
    assert.equal((await banco()).compromissos(GRUPO).length, 0);
    assert.equal(turnosVistos().length, 0);
  });

  it("o estado mostra, por grupo escolhido, o modo e de onde ele veio", async () => {
    await cenario({ papel: "admin", nome: "Equipe - Comercial", outro: { nome: "Grupo de Ofertas", papel: "comum" } });
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const estado = await chamar(cliente, "wa_estado", {});
      const leitor = (estado.robo as Record<string, unknown>).leitor_de_grupos as Record<string, unknown>;
      const grupos = leitor.grupos as Array<Record<string, unknown>>;
      const porId = new Map(grupos.map((g) => [g.id, g]));
      const b = await banco();
      assert.deepEqual({ modo: porId.get(b.idPublico(GRUPO))!.modo, origem: porId.get(b.idPublico(GRUPO))!.origem_do_modo }, { modo: "trabalho", origem: "admin" });
      assert.deepEqual({ modo: porId.get(b.idPublico(OUTRO_GRUPO))!.modo, origem: porId.get(b.idPublico(OUTRO_GRUPO))!.origem_do_modo }, { modo: "insight", origem: "semente" });
      assert.equal(leitor.chamados_diretos_hoje, 0);
      assert.ok(!JSON.stringify(estado).includes("@g.us"), "só o id público");
    } finally {
      await fechar();
    }
  });
});

describe("a troca de modo vale na hora para o leitor", () => {
  it("grupo de trabalho passado para insight: o rascunho guardado (silêncio) não sai mais e as mensagens novas não viram tarefa", async () => {
    await cenario({ papel: "admin", nome: "Equipe - Suporte" });
    // Um rascunho do tempo em que o grupo era de trabalho, guardado esperando a vez (silêncio, pausa ou limite do dia).
    (await banco()).mudarAtendenteDoRobo((d) => {
      d.leitor = { marcas: {}, pendentes: [{ id: "r_00000001", grupo: GRUPO, texto: "Reviso sim.", trecho: "Pode revisar?", criado_em: rel.agora(), origem: { citar_id: "X1", quem: "Pedro" } }] };
    });
    trocarModo(await banco(), GRUPO, "insight", rel.agora());
    await noGrupoChega("T2", "Pode revisar o contrato até sexta?");
    saida(tarefa({ id: "T2", citacao: "Pode revisar o contrato até sexta?", rascunho: "Reviso sim." }));
    await verificar();
    assert.deepEqual(aoDono(), [], "o rascunho guardado do tempo de trabalho não sai");
    assert.equal((await banco()).atendenteDoRobo().leitor?.pendentes.length, 0);
    assert.equal((await banco()).compromissos(GRUPO).length, 0);
    assert.equal(turnosVistos().length, 0);
  });
});

describe("o metadado de admin chega na atualização", () => {
  it("cache dos grupos guardado antes da 0.26.0 (sem o admin), ainda com menos de 1 h: ao conectar, busca de novo e o modo sai do admin", async () => {
    m = await montar({ caminhoDoClaude: falso, agora: () => rel.agora(), robo: { prazoMs: 5_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, avisos: { temporizador: rel } } });
    const b = await banco();
    // O transporte confere a idade do cache no relógio de verdade.
    b.guardarCacheDeGrupos({ em: Date.now() - 10 * MIN, grupos: { [GRUPO]: { nome: "Equipe - Suporte", participantes: 2 } } });
    b.permitirGrupo(GRUPO);
    s = await conectar(m, { grupos: { [GRUPO]: { id: GRUPO, subject: "Equipe - Suporte", size: 2, participants: participantes("admin") } } });
    await m.ctx.transporte?.esperar();
    assert.deepEqual(modoDoGrupo(b, GRUPO), { modo: "trabalho", origem: "admin" });
  });
});
