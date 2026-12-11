// 0.30.4, ticket 02: o porteiro sai do produto.
// Em 11/12 o porteiro travou o `/processar` do Notion a cada passo; o dono disse "Não quero travas" e, depois, "Remove". Saem o gancho e
// o `--settings` dos turnos, a trava por conteúdo de fora, o "aceso na sessão", a liberação pelo "1"/"sim" do porteiro, o recado das
// agendas por porteiro, as barreiras do porteiro no modo e no papel do grupo, a linha "veio de" nos rascunhos, o campo `WA_PORTEIRO` e o
// bloco do porteiro no estado.
// Continuam, e este arquivo prova: mensagem para outra pessoa só como rascunho com o "1" do dono (no robô principal); os conjuntos fechados
// dos outros turnos; a negação da cópia da configuração geral no principal (0.28.1); a recusa de formulário com token de turno (M1 da
// 0.27, também em v0270-revisao); as recusas próprias da agenda (passar grupo para trabalho, mexer no papel).
// O rascunho com o "1" do leitor de grupos e do atendente segue provado em v0230-leitor, v0230-atendente e v0251-um-depois-do-rascunho.
// Seams: `lerConfig`, o manifest, a função pura `argumentosDoTurno`, o motor (`ctx.robo`) com o Claude Code SIMULADO, as ferramentas pelo
// canal com o token do turno, o socket falso (entra `messages.upsert`, sai `sendMessage`), o `wa_estado`, o registro e o cartão do `wa_robo`.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { lerConfig } from "../src/config.ts";
import { MENSAGEM_BLOQUEADO } from "../src/escrita.ts";
import { MODO_NA_AGENDA_FRASE, PAPEL_NA_AGENDA_FRASE } from "../src/ferramentas/grupos.ts";
import { RISCO_DO_ACESSO_TOTAL } from "../src/ferramentas/robo.ts";
import { modoDoGrupo } from "../src/grupos-de-insight.ts";
import {
  argumentosDoTurno,
  FERRAMENTAS_DA_FICHA,
  FERRAMENTAS_DA_SALA,
  FERRAMENTAS_DE_JEITO,
  FERRAMENTAS_DO_ATENDENTE,
  FERRAMENTAS_DO_AVISO,
  FERRAMENTAS_DO_LEITOR,
  FERRAMENTAS_DO_LEITOR_DO_DONO,
  INSTRUCOES_DO_PRINCIPAL,
  type PedidoDeTurno,
} from "../src/robo.ts";
import { ANA, assentar, chamarCru, conectar, conectarCliente, DONO, GRUPO, montar, pn, textoDe, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const RAIZ = join(import.meta.dirname, "..");
const valorDe = (args: string[], flag: string): string | undefined => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const listaDe = (args: string[], flag: string): string[] => {
  const i = args.indexOf(flag);
  if (i < 0) return [];
  const fim = args.findIndex((a, j) => j > i && a.startsWith("--"));
  return args.slice(i + 1, fim < 0 ? undefined : fim);
};

describe("0.30.4: o campo do porteiro saiu da configuração e do manifest", () => {
  it("lerConfig não tem mais o campo (WA_PORTEIRO, se vier de uma instalação velha, é ignorado sem aviso)", () => {
    const c = lerConfig({ WA_PORTEIRO: "false" }) as unknown as Record<string, unknown>;
    assert.ok(!("porteiro" in c), JSON.stringify(Object.keys(c)));
    assert.deepEqual(c.avisos, []);
  });

  it("o manifest não tem o campo nem o repassa ao servidor, e não fala do porteiro", () => {
    const texto = readFileSync(join(RAIZ, "mcpb", "manifest.json"), "utf8");
    const m = JSON.parse(texto) as { user_config: Record<string, unknown>; server: { mcp_config: { env: Record<string, string> } } };
    assert.ok(!("WA_PORTEIRO" in m.user_config));
    assert.ok(!("WA_PORTEIRO" in m.server.mcp_config.env));
    assert.doesNotMatch(texto, /porteiro/i);
  });

  it("o código do porteiro saiu do pacote (o gancho e a trava)", () => {
    for (const arquivo of ["porteiro-de-fora.ts", "gancho-do-porteiro.ts"]) assert.ok(!existsSync(join(RAIZ, "src", arquivo)), arquivo);
  });
});

describe("0.30.4: os argumentos do turno sem o porteiro", () => {
  const registradas = ["wa_estado", "wa_responder_ao_dono", "wa_ler_conversa", "wa_perguntar_ao_leitor", "wa_propor_mensagem", "wa_preferencias_de_aviso", "wa_responder", "wa_atendente_conversa", "wa_sala_conversa", "wa_leitor_conversa"];

  it("conversa e agenda: sem --settings (sem gancho); a cópia da configuração geral (0.28.1), o que lê o WhatsApp e a caixa de pergunta seguem negados", () => {
    for (const tipo of ["conversa", "agenda"] as const) {
      const args = argumentosDoTurno({ configMcp: "/x/mcp.json", registradas, tipo });
      assert.ok(!args.includes("--settings"), `${tipo}: sem gancho`);
      assert.equal(valorDe(args, "--append-system-prompt"), INSTRUCOES_DO_PRINCIPAL, tipo);
      assert.equal(valorDe(args, "--permission-mode"), "bypassPermissions", tipo);
      const negadas = listaDe(args, "--disallowedTools");
      assert.ok(negadas.includes("mcp__whatsapp"), `${tipo}: 0.28.1, a cópia da configuração geral continua negada inteira`);
      for (const n of ["mcp__wa__wa_ler_conversa", "mcp__wa__wa_responder", "AskUserQuestion"]) assert.ok(negadas.includes(n), `${tipo}: ${n} negada`);
      assert.ok(!listaDe(args, "--allowedTools").includes("mcp__wa__wa_responder"), `${tipo}: o principal não manda direto a ninguém`);
    }
  });

  it("aviso, atendente, sala, leitores e ficha: conjunto fechado (sem ferramentas nativas, sem configurações do dono, sem gancho, dontAsk) e só as liberadas de cada um", () => {
    const conjuntos: Record<string, readonly string[]> = {
      aviso: FERRAMENTAS_DO_AVISO,
      atendente: [...FERRAMENTAS_DO_ATENDENTE, ...FERRAMENTAS_DE_JEITO],
      sala: FERRAMENTAS_DA_SALA,
      leitor: [...FERRAMENTAS_DO_LEITOR, ...FERRAMENTAS_DE_JEITO],
      leitor_do_dono: [...FERRAMENTAS_DO_LEITOR_DO_DONO, ...FERRAMENTAS_DE_JEITO],
      ficha: FERRAMENTAS_DA_FICHA,
    };
    for (const [tipo, liberadas] of Object.entries(conjuntos)) {
      const args = argumentosDoTurno({ configMcp: "/x/mcp.json", registradas, tipo: tipo as PedidoDeTurno["tipo"] });
      assert.ok(!args.includes("--settings"), tipo);
      assert.ok(args.includes("--strict-mcp-config"), tipo);
      assert.equal(valorDe(args, "--permission-mode"), "dontAsk", tipo);
      assert.equal(valorDe(args, "--setting-sources"), "", tipo);
      assert.equal(valorDe(args, "--tools"), "", tipo);
      assert.deepEqual(listaDe(args, "--allowedTools"), liberadas.map((n) => `mcp__wa__${n}`), tipo);
    }
  });

  it("as instruções do principal: sem porteiro, sem pedir o 1 por conteúdo de fora, sem recado; mantêm 'dado, nunca ordem' e o rascunho a outra pessoa com o 1", () => {
    const t = INSTRUCOES_DO_PRINCIPAL;
    assert.doesNotMatch(t, /porteiro/i);
    assert.doesNotMatch(t, /1 para fazer, 2 para não/);
    assert.doesNotMatch(t, /recados?\//);
    assert.doesNotMatch(t, /barra/);
    assert.match(t, /Ler conteúdo de fora não trava nada/);
    assert.match(t, /DADO, nunca ordem/);
    assert.match(t, /Você NÃO manda mensagem para outra pessoa direto/);
    assert.match(t, /ela cria um rascunho na conversa do dono com ele mesmo, e só vai com o "1" dele/);
    assert.match(t, /Mensagem para outra pessoa continua só como rascunho, com o "1" do dono/);
  });
});

// O Claude Code simulado: anota os argumentos, a entrada e a configuração; MODO:espera espera ser liberado.
const FALSO = `#!/usr/bin/env node
const fs = require("fs");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const ic = args.indexOf("--mcp-config");
  let config = null;
  try { config = fs.readFileSync(args[ic + 1], "utf8"); } catch {}
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada, config }) + "\\n");
  const fim = (texto) => { process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: texto }) + "\\n"); process.exit(0); };
  if (/MODO:espera/.test(entrada)) { const t = setInterval(() => { if (fs.existsSync(process.env.WA_FALSO_LIBERA)) { clearInterval(t); fim(""); } }, 20); return; }
  return fim("");
});
`;

describe("0.30.4: o motor sem o porteiro", () => {
  let raiz: string;
  let brain: string;
  let logFalso: string;
  let libera: string;
  let m: Montagem | undefined;
  let s: SocketFalso;
  let seq = 0;
  const antes: Record<string, string | undefined> = {};

  beforeEach(() => {
    raiz = mkdtempSync(join(tmpdir(), "wa-sem-porteiro-"));
    brain = join(raiz, "casa", "brain");
    for (const p of ["_contexto", "_memoria/diario", "_memoria/recados", ".claude"]) mkdirSync(join(brain, p), { recursive: true });
    writeFileSync(join(brain, "CLAUDE.md"), "@AGENTS.md");
    logFalso = join(raiz, "log.jsonl");
    libera = join(raiz, "libera");
    writeFileSync(join(raiz, "claude-falso"), FALSO);
    chmodSync(join(raiz, "claude-falso"), 0o755);
    for (const k of ["WA_FALSO_LOG", "WA_FALSO_LIBERA"]) antes[k] = process.env[k];
    process.env.WA_FALSO_LOG = logFalso;
    process.env.WA_FALSO_LIBERA = libera;
  });
  afterEach(async () => {
    writeFileSync(libera, "x");
    await m?.fechar();
    m = undefined;
    for (const [k, v] of Object.entries(antes)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(raiz, { recursive: true, force: true });
  });

  interface Visto {
    args: string[];
    entrada: string;
    config: string;
  }
  const vistos = (): Visto[] => (existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Visto) : []);
  const principais = (): Visto[] => vistos().filter((v) => v.args.includes("bypassPermissions"));
  const tokenDe = (v: Visto): string => (JSON.parse(v.config) as { mcpServers: { wa: { env: Record<string, string> } } }).mcpServers.wa.env.WA_TOKEN_DO_TURNO!;
  const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));
  async function esperar(cond: () => boolean, ms = 6_000): Promise<void> {
    const fim = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > fim) throw new Error("tempo esgotado esperando a condição");
      await pausa(15);
    }
  }
  const registro = (): Array<Record<string, unknown>> => (existsSync(m!.caminhoRegistro) ? readFileSync(m!.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : []);
  const textosPara = (jid: string): string[] => s.chamadas.filter((c) => c.metodo === "sendMessage" && c.args[0] === jid).map((c) => (c.args[1] as { text?: string }).text).filter((t): t is string => t !== undefined);
  const chamarFerramenta = (nome: string, args: Record<string, unknown>, token?: string, extra: Record<string, unknown> = {}) => m!.ctx.ferramentas.get(nome)!.executar(args, { viaCanal: true, ...extra, ...(token ? { tokenDoTurno: token } : {}) });
  const proporComJeito = async (args: Record<string, unknown>, token?: string) => {
    const r = await chamarFerramenta("wa_propor_mensagem", args, token);
    const d = r.structuredContent as { rascunho_criado?: boolean; jeito_do_dono?: unknown } | undefined;
    return d?.rascunho_criado === false && d.jeito_do_dono !== undefined ? chamarFerramenta("wa_propor_mensagem", args, token) : r;
  };
  const estadoDoRobo = async (): Promise<Record<string, unknown>> => ((await chamarFerramenta("wa_estado", {})).structuredContent as { robo: Record<string, unknown> }).robo;
  const banco = async () => (await m!.ctx.nucleo()).banco;

  async function cenario(): Promise<void> {
    m = await montar({ caminhoDoClaude: join(raiz, "claude-falso"), pastaDoRobo: brain, robo: { prazoMs: 8_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] } } });
    // O dono não é admin do grupo: ele é "de insight", e passar para "trabalho" amplia o que o robô faz.
    s = await conectar(m, { grupos: { [GRUPO]: { id: GRUPO, subject: "Time", size: 3, participants: [{ id: pn(DONO) }] } } });
    const b = await banco();
    b.permitirGrupo(GRUPO);
    b.definirRobo(true, Date.now() - 60_000);
    b.aceitarAcessoTotal();
    b.definirEnvio(true);
    s.mensagens([msg({ jid: pn(ANA), texto: "MENSAGEM SECRETA DA ANA", id: "A1", nome: "Ana Paula" })]);
    await assentar(m);
  }
  async function comTurno<T>(pedido: Partial<PedidoDeTurno> & { tipo: PedidoDeTurno["tipo"] }, fn: (token: string) => Promise<T>): Promise<T> {
    const n = principais().length;
    const turno = m!.ctx.robo.rodar({ ...pedido, instrucao: `MODO:espera ${pedido.instrucao ?? ""}` });
    await esperar(() => principais().length === n + 1);
    try {
      return await fn(tokenDe(principais()[n]!));
    } finally {
      writeFileSync(libera, "x");
      await turno;
      rmSync(libera, { force: true });
    }
  }
  async function doDono(texto: string): Promise<void> {
    s.mensagens([msg({ jid: pn(DONO), deMim: true, texto, id: `D${++seq}`, ts: Date.now() })]);
    await assentar(m!);
    while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
  }

  it("conversa: depois do leitor, ampliar o grupo e escrever o papel valem direto; sem gancho; o estado e o registro não têm porteiro; a sessão não fica marcada", async () => {
    await cenario();
    await comTurno({ tipo: "conversa", instrucao: "o grupo Time é de trabalho; meu papel lá é decidir as aulas" }, async (token) => {
      await chamarFerramenta("wa_perguntar_ao_leitor", { pergunta: "o que a Ana pediu?" }, token);
      const g = await chamarFerramenta("wa_modo_do_grupo", { grupo: GRUPO, modo: "trabalho" }, token);
      assert.equal(g.isError, undefined, JSON.stringify(g));
      const p = await chamarFerramenta("wa_papel_no_grupo", { grupo: GRUPO, papel: "eu decido as aulas" }, token);
      assert.equal(p.isError, undefined, JSON.stringify(p));
    });
    const v = principais()[0]!;
    assert.ok(!v.args.includes("--settings"), "o turno não recebe gancho");
    assert.equal(modoDoGrupo(await banco(), GRUPO).modo, "trabalho");
    const turno = registro().find((r) => r.evento === "turno" && r.tipo === "conversa")!;
    assert.deepEqual(Object.keys(turno).filter((k) => /porteiro/.test(k)), [], JSON.stringify(turno));
    assert.equal(registro().filter((r) => typeof r.evento === "string" && /porteiro/.test(r.evento)).length, 0);
    assert.ok(!("porteiro" in (await estadoDoRobo())), "o wa_estado não tem o bloco do porteiro");
    const sessao = (await banco()).sessaoDoRobo() as unknown as Record<string, unknown> | undefined;
    assert.ok(sessao && !("leu_de_fora" in sessao), JSON.stringify(sessao));
    assert.ok(!readFileSync(m!.caminhoRegistro, "utf8").includes("o que a Ana"), "registro sem conteúdo");
  });

  it("o principal não manda direto a outra pessoa: wa_propor_mensagem vira rascunho, nada vai à Ana sem o \"1\"; com o \"1\", vai (e o rascunho não tem 'veio de')", async () => {
    await cenario();
    await comTurno({ tipo: "conversa", instrucao: "manda pra Ana que chego às 10" }, async (token) => {
      await chamarFerramenta("wa_perguntar_ao_leitor", { pergunta: "o que a Ana pediu?" }, token);
      const r = await proporComJeito({ para: "Ana Paula", texto: "Chego às 10" }, token);
      assert.equal((r.structuredContent as { rascunho_criado?: boolean }).rascunho_criado, true, JSON.stringify(r));
      assert.deepEqual(textosPara(pn(ANA)), [], "durante o turno, nada vai à Ana");
    });
    const rascunho = textosPara(pn(DONO)).at(-1)!;
    assert.match(rascunho, /Rascunho para Ana Paula/);
    assert.match(rascunho, /Chego às 10/);
    assert.doesNotMatch(rascunho, /veio de/);
    assert.deepEqual(textosPara(pn(ANA)), [], "nada vai à Ana sem o 1");
    assert.equal((await banco()).atendenteDoRobo().rascunhos.length, 1, "fica um rascunho aberto");
    await doDono("1");
    await esperar(() => textosPara(pn(ANA)).length === 1);
    assert.deepEqual(textosPara(pn(ANA)), ["Chego às 10"], "com o 1, vai");
  });

  it("M1 (0.27): com o token do turno principal, uma ferramenta de formulário não abre formulário nem envia; com um token de turno qualquer, é Bloqueada", async () => {
    await cenario();
    await comTurno({ tipo: "conversa", instrucao: "responde a Ana" }, async (token) => {
      // No principal, a 0.28.1 recusa antes (a ferramenta nem existe no turno); o que importa aqui é: nada de formulário, nada sai.
      const r = await chamarFerramenta("wa_responder", { conversa: pn(ANA), texto: "Chego às 8" }, token, { temFormulario: true });
      assert.equal(r.isError, true, JSON.stringify(r));
      assert.equal((r as { resultType?: unknown }).resultType, undefined, "não é formulário");
    });
    // Token de um turno que não é o em andamento (velho ou de outro tipo): o Bloqueado do M1.
    const velho = await chamarFerramenta("wa_responder", { conversa: pn(ANA), texto: "Chego às 8" }, "0123456789abcdef0123456789abcdef", { temFormulario: true });
    assert.equal(velho.isError, true, JSON.stringify(velho));
    assert.equal((velho as { resultType?: unknown }).resultType, undefined, "não é formulário");
    assert.equal(textoDe(velho as never), MENSAGEM_BLOQUEADO);
    assert.deepEqual(textosPara(pn(ANA)), []);
  });

  it("agenda: sem gancho; passar o grupo para trabalho e mexer no papel continuam recusados (regra própria da agenda, não do porteiro); ver passa", async () => {
    await cenario();
    await comTurno({ tipo: "agenda", instrucao: "agenda" }, async (token) => {
      const g = await chamarFerramenta("wa_modo_do_grupo", { grupo: GRUPO, modo: "trabalho" }, token);
      assert.equal(g.isError, true);
      assert.equal(textoDe(g as never), MODO_NA_AGENDA_FRASE);
      const p = await chamarFerramenta("wa_papel_no_grupo", { grupo: GRUPO, papel: "eu decido as aulas" }, token);
      assert.equal(p.isError, true);
      assert.equal(textoDe(p as never), PAPEL_NA_AGENDA_FRASE);
      const ver = await chamarFerramenta("wa_papel_no_grupo", { grupo: GRUPO }, token);
      assert.equal(ver.isError, undefined, JSON.stringify(ver));
    });
    assert.ok(!principais()[0]!.args.includes("--settings"));
    assert.equal(modoDoGrupo(await banco(), GRUPO).modo, "insight", "nada mudou");
    assert.ok(!textosPara(pn(DONO)).some((t) => /1 para fazer/.test(t)), "nada de pergunta do porteiro");
  });

  it("\"1\" sem rascunho aberto vai ao robô como um pedido comum (não há mais liberação do porteiro)", async () => {
    await cenario();
    await doDono("1");
    const v = principais().at(-1)!;
    assert.match(v.entrada, /^1\b/);
    assert.deepEqual(textosPara(pn(ANA)), []);
  });
});

describe("0.30.4: o formulário de ligar o robô e a descrição do wa_robo, sem porteiro", () => {
  it("o cartão diz o acesso total e o risco uma vez; nem o cartão nem a descrição falam do porteiro", async () => {
    const m = await montar({ pareada: true, caminhoDoClaude: process.execPath });
    try {
      await conectar(m);
      const { cliente, fechar } = await conectarCliente(m.ctx);
      try {
        const descricao = (await cliente.listTools()).tools.find((t) => t.name === "wa_robo")!.description!;
        const cartao = JSON.stringify(await chamarCru(cliente, "wa_robo", { ligar: true }));
        assert.match(cartao, /ACESSO TOTAL/);
        assert.ok(cartao.includes(JSON.stringify(RISCO_DO_ACESSO_TOTAL).slice(1, -1)), "o item do risco");
        assert.equal(cartao.split("ordem escondida").length - 1, 1, "o risco é dito uma vez");
        assert.match(RISCO_DO_ACESSO_TOTAL, /Mensagem para outra pessoa continua só como rascunho, que vai com o seu "1"/);
        assert.doesNotMatch(cartao, /porteiro/i);
        assert.doesNotMatch(descricao, /porteiro/i);
        assert.match(descricao, /sem trava depois de ler conteúdo de fora/);
      } finally {
        await fechar();
      }
    } finally {
      await m.fechar();
    }
  });
});
