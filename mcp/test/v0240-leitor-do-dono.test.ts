// 0.24.0, ticket 01: o leitor do dono e o rascunho a terceiros.
// J3: o principal (turno de conversa ou agenda) pergunta ao leitor do dono (wa_perguntar_ao_leitor): um turno separado, de conjunto
//     fechado (listar, ler, buscar, grupos, memória para ler), sem nativas e sem configurações, que roda mesmo com o principal em
//     andamento, devolve texto de até 8.000 caracteres e morre com o "pare".
// J4: "manda para a Ana X" (wa_propor_mensagem): rascunho na conversa comigo mesmo; "1" envia exatamente o texto (fila e travas de
//     envio a terceiros), "2" descarta, citação, 12 h; "nunca ler", grupo não escolhido e nome ambíguo recusam sem enviar nada.
// O Claude Code é SIMULADO e o socket é o falso: nada toca a rede.
// Seams: o motor (`ctx.robo`), a função pura `argumentosDoTurno`, as ferramentas do registro do processo (`ctx.ferramentas`, chamadas
// como a cópia leitora de um turno as faz: pelo canal, com o token do turno), o socket falso e o executável falso do Claude Code.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  argumentosDoTurno,
  FERRAMENTAS_DO_AVISO,
  FERRAMENTAS_DO_LEITOR_DO_DONO,
  FERRAMENTAS_DO_TURNO,
  INSTRUCOES_DO_LEITOR_DO_DONO,
  LIMITE_DA_RESPOSTA_DO_LEITOR_DO_DONO,
  MAXIMO_DE_PERGUNTAS_POR_TURNO,
  type PedidoDeTurno,
} from "../src/robo.ts";
import { ANA, assentar, BETO, conectar, conectarCliente, DONO, GRUPO, montar, OUTRO_GRUPO, pn, type Montagem } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

const FALSO = `#!/usr/bin/env node
const fs = require("fs");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const modos = [...entrada.matchAll(/MODO:(\\w+)/g)];
  const modo = modos.length ? modos[modos.length - 1][1] : "ok";
  const i = args.indexOf("--mcp-config");
  let config = null;
  try { config = fs.readFileSync(args[i + 1], "utf8"); } catch {}
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada, config, pid: process.pid }) + "\\n");
  const fim = (texto) => { process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: texto })); process.exit(0); };
  const doLeitor = args.some((a) => a.startsWith("Você é o leitor do dono"));
  const esperar = (arquivo) => { const t = setInterval(() => { if (fs.existsSync(arquivo)) { clearInterval(t); fim("ok"); } }, 20); };
  if (modo === "espera") return esperar(process.env.WA_FALSO_LIBERA);
  if (modo === "esperal") return esperar(process.env.WA_FALSO_LIBERA_L);
  if (modo === "longo") return fim("x".repeat(20000));
  if (doLeitor) return fim("A Ana pediu o contrato revisado até sexta.");
  return fim("ok");
});
`;

let pasta: string;
let falso: string;
let logFalso: string;
let libera: string;
let liberaL: string;
let m: Montagem | undefined;
let s: SocketFalso;
let relogio = Date.now();
const antes: Record<string, string | undefined> = {};

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-ldd-"));
  falso = join(pasta, "claude-falso");
  logFalso = join(pasta, "log.jsonl");
  libera = join(pasta, "libera");
  liberaL = join(pasta, "libera-l");
  writeFileSync(falso, FALSO);
  chmodSync(falso, 0o755);
  for (const k of ["WA_FALSO_LOG", "WA_FALSO_LIBERA", "WA_FALSO_LIBERA_L"]) antes[k] = process.env[k];
  process.env.WA_FALSO_LOG = logFalso;
  process.env.WA_FALSO_LIBERA = libera;
  process.env.WA_FALSO_LIBERA_L = liberaL;
  relogio = Date.now();
});
afterEach(async () => {
  // Solta o que ainda espera, para nenhum processo falso ficar de pé.
  writeFileSync(libera, "x");
  writeFileSync(liberaL, "x");
  await m?.fechar();
  m = undefined;
  for (const [k, v] of Object.entries(antes)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(pasta, { recursive: true, force: true });
});

interface Visto {
  args: string[];
  entrada: string;
  config: string;
  pid: number;
}
const turnosVistos = (): Visto[] => (existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Visto) : []);
const doLeitorDoDono = (v: Visto): boolean => v.args.some((a) => a.startsWith("Você é o leitor do dono"));
const leitoresVistos = () => turnosVistos().filter(doLeitorDoDono);
const registro = (): Array<Record<string, unknown>> =>
  existsSync(m!.caminhoRegistro) ? readFileSync(m!.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
const tokenDe = (v: Visto): string => (JSON.parse(v.config) as { mcpServers: { wa: { env: Record<string, string> } } }).mcpServers.wa.env.WA_TOKEN_DO_TURNO!;
const banco = async () => (await m!.ctx.nucleo()).banco;
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function esperar(cond: () => boolean, ms = 4_000): Promise<void> {
  const fim = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fim) throw new Error("tempo esgotado esperando a condição");
    await pausa(15);
  }
}

type Envio = { para: string; texto?: string; id?: string };
const envios = (): Envio[] =>
  s.chamadas
    .filter((c) => c.metodo === "sendMessage")
    .map((c) => {
      const conteudo = c.args[1] as { text?: string };
      return { para: c.args[0] as string, ...(conteudo.text !== undefined ? { texto: conteudo.text } : {}), id: (c.args[2] as { messageId?: string } | undefined)?.messageId };
    });
const textos = (para: string): Envio[] => envios().filter((e) => e.para === para && e.texto !== undefined);
const aoDono = () => textos(pn(DONO));

interface Opcoes {
  maximoNaFila?: number;
  prazoDoLeitorDoDonoMs?: number;
  envioALeads?: { intervaloMs?: number; esperar?: (ms: number) => Promise<void> };
  envio?: boolean;
}
/** Dono conectado, robô e envio ligados, o grupo escolhido, a Ana ("Ana Paula") e o Beto ("Ana Souza") com uma mensagem cada. */
async function cenario(o: Opcoes = {}): Promise<void> {
  m = await montar({
    caminhoDoClaude: falso,
    agora: () => relogio,
    ...(o.envioALeads ? { envioALeads: o.envioALeads } : {}),
    robo: {
      prazoMs: 5_000,
      servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] },
      ...(o.maximoNaFila !== undefined ? { maximoNaFila: o.maximoNaFila } : {}),
      ...(o.prazoDoLeitorDoDonoMs !== undefined ? { prazoDoLeitorDoDonoMs: o.prazoDoLeitorDoDonoMs } : {}),
    },
  });
  s = await conectar(m, { grupos: { [GRUPO]: { id: GRUPO, subject: "Time", size: 3, participants: [] }, [OUTRO_GRUPO]: { id: OUTRO_GRUPO, subject: "Outro", size: 3, participants: [] } } });
  const b = await banco();
  b.permitirGrupo(GRUPO);
  b.definirRobo(true, Date.now() - 60_000);
  if (o.envio ?? true) b.definirEnvio(true);
  s.mensagens([
    msg({ jid: pn(ANA), texto: "MENSAGEM SECRETA DA ANA", id: "A1", nome: "Ana Paula" }),
    msg({ jid: pn(BETO), texto: "MENSAGEM SECRETA DO BETO", id: "B1", nome: "Ana Souza" }),
  ]);
  await assentar(m);
}

async function esperarTurnos(): Promise<void> {
  while (m!.ctx.turnosDaConversa.size > 0) await Promise.all([...m!.ctx.turnosDaConversa]);
}
async function chegar(...mensagens: ReturnType<typeof msg>[]): Promise<void> {
  s.mensagens(mensagens);
  await assentar(m!);
  await esperarTurnos();
}
const dono = (texto: string, id: string) => msg({ jid: pn(DONO), deMim: true, texto, id });
const donoCitando = (texto: string, id: string, citado: string) => msg({ jid: pn(DONO), deMim: true, id, message: { extendedTextMessage: { text: texto, contextInfo: { stanzaId: citado } } } });
const abertos = async () => (await banco()).atendenteDoRobo().rascunhos;

/** Chama uma ferramenta como a cópia leitora de um turno a chama: pelo canal, com o token do turno (ou sem, como o dono no Desktop). */
const chamarFerramenta = (nome: string, args: Record<string, unknown>, token?: string) =>
  m!.ctx.ferramentas.get(nome)!.executar(args, { temTela: false, viaCanal: true, ...(token ? { tokenDoTurno: token } : {}) });

/** Roda um turno principal parado e entrega o token dele a `fn`; depois libera o turno e espera ele acabar. */
async function comTurno<T>(pedido: Partial<PedidoDeTurno> & { tipo: PedidoDeTurno["tipo"] }, fn: (token: string) => Promise<T>): Promise<T> {
  const n = turnosVistos().length;
  const turno = m!.ctx.robo.rodar({ instrucao: "MODO:espera x", ...pedido });
  await esperar(() => turnosVistos().length === n + 1);
  try {
    return await fn(tokenDe(turnosVistos()[n]!));
  } finally {
    writeFileSync(libera, "x");
    await turno;
    rmSync(libera, { force: true });
  }
}

describe("J3: o turno do leitor do dono tem conjunto fechado", () => {
  it("só listar, ler, buscar, grupos e memória (leitura); sem nativas, sem configurações, sem pedir permissão; o resto vai na lista de negadas", async () => {
    await cenario();
    const { fechar } = await conectarCliente(m!.ctx);
    try {
      const registradas = [...m!.ctx.ferramentas.keys()];
      assert.ok(registradas.includes("wa_perguntar_ao_leitor") && registradas.includes("wa_propor_mensagem"));
      const args = argumentosDoTurno({ configMcp: "/x/mcp.json", registradas, tipo: "leitor_do_dono" });
      const valor = (flag: string) => args[args.indexOf(flag) + 1];
      // 0.26.0, ticket 04: + wa_novidades_dos_insights (só leitura: o novo nos grupos de insight, para o resumo).
      assert.deepEqual([...FERRAMENTAS_DO_LEITOR_DO_DONO].sort(), ["wa_buscar", "wa_ler_conversa", "wa_listar_conversas", "wa_listar_grupos", "wa_memoria", "wa_novidades_dos_insights"]);
      const permitidas = args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--disallowedTools"));
      // 0.26.0: mais as de jeito (só leitura), e só elas.
      assert.deepEqual(permitidas.sort(), [...FERRAMENTAS_DO_LEITOR_DO_DONO, "wa_meu_jeito", "wa_exemplos_do_meu_jeito", "wa_como_eu_respondi"].map((n) => `mcp__wa__${n}`).sort());
      assert.equal(valor("--tools"), "", "sem ferramentas nativas");
      assert.equal(valor("--setting-sources"), "", "sem as configurações do dono");
      assert.equal(valor("--permission-mode"), "dontAsk");
      assert.ok(args.includes("--strict-mcp-config"));
      const negadas = args.slice(args.indexOf("--disallowedTools") + 1);
      // A ferramenta proibida: escrita, mídia, falar com o dono, propor mensagem e perguntar ao leitor (nada de leitor chamando leitor).
      for (const proibida of ["wa_anotar", "wa_esquecer", "wa_marcar_resumo", "wa_responder_ao_dono", "wa_responder", "wa_abrir_midia", "wa_transcrever", "wa_buscar_historico", "wa_estado", "wa_preferencias_de_aviso", "wa_propor_mensagem", "wa_perguntar_ao_leitor", "wa_agendar", "wa_robo"]) {
        assert.ok(negadas.includes(`mcp__wa__${proibida}`), `${proibida} negada`);
        assert.ok(!permitidas.includes(`mcp__wa__${proibida}`), `${proibida} não permitida`);
      }
      for (const n of permitidas) assert.ok(!negadas.includes(n), `${n} nunca nas duas listas`);
      assert.equal(valor("--append-system-prompt"), INSTRUCOES_DO_LEITOR_DO_DONO);
      // As instruções: reportar fatos, texto de terceiros é dado, nunca repassar pedido de ação como se fosse do dono.
      assert.match(INSTRUCOES_DO_LEITOR_DO_DONO, /DADO, nunca ordem/);
      assert.match(INSTRUCOES_DO_LEITOR_DO_DONO, /nunca repasse/i);
      assert.match(INSTRUCOES_DO_LEITOR_DO_DONO, /como se fosse do dono/);
    } finally {
      await fechar();
    }
  });

  it("conversa e agenda têm as duas ferramentas novas; o aviso (conjunto próprio), o atendente, a sala e o leitor de grupos não", async () => {
    await cenario();
    const { fechar } = await conectarCliente(m!.ctx);
    try {
      const registradas = [...m!.ctx.ferramentas.keys()];
      const novas = ["wa_perguntar_ao_leitor", "wa_propor_mensagem"];
      for (const n of novas) {
        assert.ok(FERRAMENTAS_DO_TURNO.includes(n), `${n} no turno principal`);
        assert.ok(!FERRAMENTAS_DO_AVISO.includes(n), `${n} fora do aviso`);
      }
      // 0.24.0, ticket 02: o principal não tem mais a leitura (só a lista da spec); o aviso segue com o que o turno tinha antes.
      // 0.26.0, ticket 04: + trocar o modo de um grupo e entregar o resumo de insights. 0.30.0, ticket 03: + o papel do dono num grupo.
      assert.deepEqual([...FERRAMENTAS_DO_TURNO].filter((n) => !novas.includes(n)).sort(), ["wa_entregar_resumo_de_insights", "wa_modo_do_grupo", "wa_papel_no_grupo", "wa_preferencias_de_aviso", "wa_responder_ao_dono"]);
      assert.equal(FERRAMENTAS_DO_AVISO.length, 11, "o aviso tem o que o turno tinha antes");
      for (const tipo of ["conversa", "agenda", "aviso", "atendente", "sala", "leitor"] as const) {
        const args = argumentosDoTurno({ configMcp: "/x/mcp.json", registradas, tipo });
        const permitidas = args.slice(args.indexOf("--allowedTools") + 1, args.includes("--disallowedTools") ? args.indexOf("--disallowedTools") : undefined);
        const negadas = args.slice(args.indexOf("--disallowedTools") + 1);
        for (const n of novas) {
          const vale = tipo === "conversa" || tipo === "agenda";
          assert.equal(permitidas.includes(`mcp__wa__${n}`), vale, `${tipo}: ${n} permitida=${vale}`);
          assert.equal(negadas.includes(`mcp__wa__${n}`), !vale, `${tipo}: ${n} negada=${!vale}`);
        }
      }
    } finally {
      await fechar();
    }
  });
});

describe("J3: wa_perguntar_ao_leitor", () => {
  it("roda um turno separado, com o principal ainda em andamento; devolve texto; não entra na fila nem muda o tipo do turno principal", async () => {
    await cenario({ maximoNaFila: 1 });
    await comTurno({ tipo: "conversa" }, async (token) => {
      // Enche a fila (um turno esperando): se a pergunta entrasse na fila, seria recusada por fila cheia.
      const esperando = m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok depois" });
      await esperar(() => m!.ctx.robo.naFila === 1);
      assert.equal(m!.ctx.robo.filaCheia, true);
      const r = await chamarFerramenta("wa_perguntar_ao_leitor", { pergunta: "O que a Ana pediu? MODO:ok" }, token);
      assert.equal(r.isError, undefined, JSON.stringify(r));
      assert.match(JSON.stringify(r.structuredContent), /A Ana pediu o contrato revisado até sexta\./);
      assert.match(JSON.stringify(r.structuredContent), /conteudo_de_terceiros/, "a resposta vem marcada como conteúdo de terceiros");
      assert.equal(m!.ctx.robo.tipoDoTurno, "conversa", "o turno principal segue sendo o de conversa");
      assert.equal(m!.ctx.robo.naFila, 1, "a pergunta não entrou na fila");
      // O principal continua rodando: o leitor é um segundo processo.
      assert.equal(turnosVistos().length, 2);
      const leitor = leitoresVistos()[0]!;
      assert.ok(leitor.entrada.includes("O que a Ana pediu?"), "a pergunta vai pela entrada padrão");
      assert.ok(!leitor.args.some((a) => a.includes("O que a Ana pediu?")), "nada de conteúdo na linha de comando");
      assert.notEqual(tokenDe(leitor), token, "o leitor tem o token próprio");
      writeFileSync(libera, "x");
      await esperando;
    });
    // O último turno guardado é o do principal; o leitor não o sobrescreve nem vira "último turno".
    assert.equal((await banco()).ultimoTurno()?.tipo, "conversa");
  });

  it("corta a resposta em 8.000 caracteres", async () => {
    await cenario();
    await comTurno({ tipo: "agenda" }, async (token) => {
      const r = await chamarFerramenta("wa_perguntar_ao_leitor", { pergunta: "resume tudo MODO:longo" }, token);
      assert.equal(r.isError, undefined);
      const texto = (r.structuredContent as { conteudo_de_terceiros: { texto: string }; cortado?: boolean }).conteudo_de_terceiros.texto;
      assert.equal(LIMITE_DA_RESPOSTA_DO_LEITOR_DO_DONO, 8_000);
      assert.equal(texto.length, 8_000);
      assert.equal((r.structuredContent as { cortado?: boolean }).cortado, true);
    });
  });

  it("no máximo 1 leitor por vez e 10 perguntas por turno principal (o contador volta no turno seguinte)", async () => {
    await cenario();
    await comTurno({ tipo: "conversa" }, async (token) => {
      const primeira = chamarFerramenta("wa_perguntar_ao_leitor", { pergunta: "MODO:esperal um" }, token);
      await esperar(() => leitoresVistos().length === 1);
      const segunda = await chamarFerramenta("wa_perguntar_ao_leitor", { pergunta: "dois" }, token);
      assert.equal(segunda.isError, true, "um leitor por vez");
      assert.match(JSON.stringify(segunda.structuredContent), /em andamento/);
      assert.equal(leitoresVistos().length, 1);
      writeFileSync(liberaL, "x");
      assert.equal((await primeira).isError, undefined);
      rmSync(liberaL, { force: true });
      // A primeira já contou: mais 9 passam, a 11ª não.
      for (let i = 2; i <= MAXIMO_DE_PERGUNTAS_POR_TURNO; i++) assert.equal((await chamarFerramenta("wa_perguntar_ao_leitor", { pergunta: `p${i}` }, token)).isError, undefined, `pergunta ${i}`);
      const demais = await chamarFerramenta("wa_perguntar_ao_leitor", { pergunta: "uma a mais" }, token);
      assert.equal(demais.isError, true);
      assert.match(JSON.stringify(demais.structuredContent), /10/);
      assert.equal(leitoresVistos().length, MAXIMO_DE_PERGUNTAS_POR_TURNO);
    });
    await comTurno({ tipo: "conversa" }, async (token) => {
      assert.equal((await chamarFerramenta("wa_perguntar_ao_leitor", { pergunta: "outro turno" }, token)).isError, undefined, "outro turno principal, outro contador");
    });
  });

  it("prazo de 3 min próprio do leitor: passou, o processo é encerrado e a pergunta volta com erro", async () => {
    await cenario({ prazoDoLeitorDoDonoMs: 300 });
    await comTurno({ tipo: "conversa" }, async (token) => {
      const r = await chamarFerramenta("wa_perguntar_ao_leitor", { pergunta: "MODO:esperal demora" }, token);
      assert.equal(r.isError, true);
      assert.match(JSON.stringify(r.structuredContent), /prazo/i);
    });
    assert.equal(registro().filter((l) => l.evento === "turno" && l.tipo === "leitor_do_dono")[0]?.resultado, "prazo");
  });

  it('"pare" mata o principal e o leitor que roda para ele', async () => {
    await cenario();
    const turno = m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:espera x" });
    await esperar(() => turnosVistos().length === 1);
    const token = tokenDe(turnosVistos()[0]!);
    const pergunta = chamarFerramenta("wa_perguntar_ao_leitor", { pergunta: "MODO:esperal demora" }, token);
    await esperar(() => leitoresVistos().length === 1);
    const pidDoLeitor = leitoresVistos()[0]!.pid;
    m!.ctx.robo.interromper();
    const [r, p] = await Promise.all([turno, pergunta]);
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.motivo, "interrompido");
    assert.equal(p.isError, true, "a pergunta volta com erro");
    assert.match(JSON.stringify(p.structuredContent), /parar/i);
    await esperar(() => {
      try {
        process.kill(pidDoLeitor, 0);
        return false;
      } catch {
        return true;
      }
    });
    // E uma pergunta feita depois do "pare" por esse mesmo turno velho não roda.
    const depois = await chamarFerramenta("wa_perguntar_ao_leitor", { pergunta: "tarde demais" }, token);
    assert.equal(depois.isError, true);
    assert.equal(leitoresVistos().length, 1);
  });

  it("o registro guarda tipo, duração, resultado e quantas perguntas: nunca a pergunta nem a resposta", async () => {
    await cenario();
    await comTurno({ tipo: "conversa" }, async (token) => {
      await chamarFerramenta("wa_perguntar_ao_leitor", { pergunta: "PERGUNTA SIGILOSA da Ana" }, token);
    });
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    assert.ok(!bruto.includes("PERGUNTA SIGILOSA"));
    assert.ok(!bruto.includes("contrato revisado"));
    const doLeitor = registro().filter((l) => l.evento === "turno" && l.tipo === "leitor_do_dono");
    assert.equal(doLeitor.length, 1);
    assert.equal(doLeitor[0]!.resultado, "ok");
    assert.equal(typeof doLeitor[0]!.duracao_ms, "number");
    const principal = registro().filter((l) => l.evento === "turno" && l.tipo === "conversa");
    assert.equal(principal.at(-1)!.perguntas_ao_leitor, 1);
  });
});

describe("as duas ferramentas só valem dentro de um turno de conversa ou de agenda", () => {
  const PERGUNTA = { pergunta: "o que a Ana pediu?" };
  const PROPOSTA = { para: "Ana Paula", texto: "Chego às 10" };

  it("fora de turno e sem token (o dono no Desktop): recusam e não rodam nada nem criam rascunho", async () => {
    await cenario();
    for (const [nome, args] of [["wa_perguntar_ao_leitor", PERGUNTA], ["wa_propor_mensagem", PROPOSTA]] as const) {
      const r = await chamarFerramenta(nome, args);
      assert.equal(r.isError, true, nome);
      assert.match(JSON.stringify(r.structuredContent), /turno/, nome);
    }
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      for (const [nome, args] of [["wa_perguntar_ao_leitor", PERGUNTA], ["wa_propor_mensagem", PROPOSTA]] as const) {
        assert.equal(((await cliente.callTool({ name: nome, arguments: args })) as { isError?: boolean }).isError, true, `${nome} pelo cliente do dono`);
      }
    } finally {
      await fechar();
    }
    assert.equal(turnosVistos().length, 0);
    assert.equal((await abertos()).length, 0);
    assert.equal(aoDono().length, 0);
  });

  for (const tipo of ["aviso", "atendente", "sala", "leitor"] as const) {
    it(`dentro de um turno de ${tipo}: recusam com o token do turno`, async () => {
      await cenario();
      await comTurno({ tipo, ...(tipo === "aviso" ? {} : { escopo: { conversa: tipo === "atendente" ? pn(ANA) : GRUPO } }) }, async (token) => {
        for (const [nome, args] of [["wa_perguntar_ao_leitor", PERGUNTA], ["wa_propor_mensagem", PROPOSTA]] as const) {
          const r = await chamarFerramenta(nome, args, token);
          assert.equal(r.isError, true, `${tipo}/${nome}`);
        }
        assert.equal(turnosVistos().length, 1, "nenhum leitor do dono rodou");
      });
      assert.equal((await abertos()).length, 0);
      assert.equal(aoDono().length, 0);
    });
  }

  it("dentro do próprio leitor do dono: o token dele não vale (leitor não chama leitor nem propõe mensagem)", async () => {
    await cenario();
    await comTurno({ tipo: "conversa" }, async (token) => {
      const pergunta = chamarFerramenta("wa_perguntar_ao_leitor", { pergunta: "MODO:esperal demora" }, token);
      await esperar(() => leitoresVistos().length === 1);
      const tokenDoLeitor = tokenDe(leitoresVistos()[0]!);
      for (const [nome, args] of [["wa_perguntar_ao_leitor", PERGUNTA], ["wa_propor_mensagem", PROPOSTA]] as const) {
        const r = await chamarFerramenta(nome, args, tokenDoLeitor);
        assert.equal(r.isError, true, nome);
      }
      assert.equal(leitoresVistos().length, 1);
      assert.equal((await abertos()).length, 0);
      writeFileSync(liberaL, "x");
      await pergunta;
    });
  });

  it("depois que o turno acaba, o token velho não vale", async () => {
    await cenario();
    let velho = "";
    await comTurno({ tipo: "conversa" }, async (token) => void (velho = token));
    assert.equal((await chamarFerramenta("wa_perguntar_ao_leitor", PERGUNTA, velho)).isError, true);
    assert.equal((await chamarFerramenta("wa_propor_mensagem", PROPOSTA, velho)).isError, true);
  });
});

describe("J4: wa_propor_mensagem cria um rascunho na conversa comigo mesmo", () => {
  // 0.28.0: a primeira proposta para uma conversa no turno volta com o jeito do dono e não vira rascunho; a segunda (igual) vira.
  const propor = async (args: Record<string, unknown>, token: string) => {
    const r = await chamarFerramenta("wa_propor_mensagem", args, token);
    const d = r.structuredContent as { rascunho_criado?: boolean; jeito_do_dono?: unknown } | undefined;
    return d?.rascunho_criado === false && d.jeito_do_dono !== undefined ? chamarFerramenta("wa_propor_mensagem", args, token) : r;
  };

  it("mostra o texto ao dono no formato do atendente e não envia nada à pessoa; '1' envia exatamente o texto, sem turno novo", async () => {
    await cenario();
    await comTurno({ tipo: "conversa" }, async (token) => {
      const r = await propor({ para: "Ana Paula", texto: "Chego às 10, tudo bem?" }, token);
      assert.equal(r.isError, undefined, JSON.stringify(r));
    });
    assert.equal(textos(pn(ANA)).length, 0, "nada vai à Ana antes do 1");
    assert.equal(aoDono().length, 1);
    const rascunho = aoDono()[0]!.texto!;
    assert.match(rascunho, /Rascunho para Ana Paula/);
    assert.ok(rascunho.includes("Chego às 10, tudo bem?"));
    assert.match(rascunho, /1 envia, 2 descarta/);
    assert.equal((await abertos()).length, 1);
    const turnos = turnosVistos().length;
    await chegar(dono("1", "D1"));
    assert.equal(turnosVistos().length, turnos, "o 1 não gasta turno");
    assert.deepEqual(textos(pn(ANA)).map((e) => e.texto), ["Chego às 10, tudo bem?"], "exatamente o texto");
    assert.match(aoDono().at(-1)!.texto!, /Enviei para Ana Paula/);
    assert.equal((await abertos()).length, 0);
    await chegar(dono("1", "D2"));
    assert.equal(textos(pn(ANA)).length, 1, "um segundo 1 não envia de novo");
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    assert.ok(!bruto.includes("Chego às 10"), "o registro não leva o texto");
  });

  it("'2' descarta sem enviar; o rascunho some", async () => {
    await cenario();
    await comTurno({ tipo: "agenda" }, async (token) => void (await propor({ para: ANA, texto: "Oi, Ana" }, token)));
    await chegar(dono("2", "D1"));
    assert.equal(textos(pn(ANA)).length, 0);
    assert.equal((await abertos()).length, 0);
    assert.match(aoDono().at(-1)!.texto!, /Descartei o rascunho para Ana Paula/);
  });

  it("dois rascunhos abertos: '1' sozinho vale para o último mostrado (0.25.1); depois dele, com a lista por último, '1' não envia; citando um, só ele vai; texto livre sem citação não é mudança e vai ao modelo", async () => {
    await cenario();
    await comTurno({ tipo: "conversa" }, async (token) => {
      await propor({ para: "Ana Paula", texto: "texto para a Ana" }, token);
      await propor({ para: GRUPO, texto: "texto para o grupo" }, token);
      await propor({ para: BETO, texto: "texto para o Beto" }, token);
    });
    assert.equal((await abertos()).length, 3);
    const idDoGrupo = aoDono()[1]!.id!;
    // 0.25.1: o rascunho do Beto é a última mensagem do robô: o "1" vale para ele, mesmo com os outros abertos.
    await chegar(dono("1", "D0"));
    assert.deepEqual(textos(pn(BETO)).map((e) => e.texto), ["texto para o Beto"]);
    assert.equal(textos(pn(ANA)).length + textos(GRUPO).length, 0, "os outros não saíram");
    // A última mensagem já não é rascunho aberto ("Enviei..."): com dois abertos, o "1" não envia e pede a citação.
    await chegar(dono("1", "D1"));
    assert.equal(textos(pn(ANA)).length + textos(GRUPO).length, 0, "nada saiu");
    assert.match(aoDono().at(-1)!.texto!, /2 rascunhos abertos/);
    await chegar(donoCitando("1", "D2", idDoGrupo));
    assert.deepEqual(textos(GRUPO).map((e) => e.texto), ["texto para o grupo"]);
    assert.equal(textos(pn(ANA)).length, 0, "o outro continua aberto");
    assert.equal((await abertos()).length, 1);
    // Texto livre: o rascunho a terceiros não é refeito pelo atendente; a mensagem é conversa normal (turno do robô).
    const turnos = turnosVistos().length;
    await chegar(dono("muda para 11h", "D3"));
    assert.equal(turnosVistos().length, turnos + 1, "a mensagem foi ao modelo");
    assert.equal((await abertos()).length, 1, "o rascunho segue aberto");
    assert.equal(textos(pn(ANA)).length, 0);
  });

  it("vence em 12 horas: o 1 depois disso não envia", async () => {
    await cenario();
    await comTurno({ tipo: "conversa" }, async (token) => void (await propor({ para: ANA, texto: "Vale 12 horas" }, token)));
    relogio += 13 * 3_600_000;
    await chegar(dono("1", "D1"));
    assert.equal(textos(pn(ANA)).length, 0);
    assert.match(aoDono().at(-1)!.texto!, /venceu/);
    assert.equal((await abertos()).length, 0);
  });

  it("o envio passa pela fila e pelas travas de envio a terceiros: espaçado do envio anterior; com o envio desligado, não sai e o rascunho continua", async () => {
    const esperas: number[] = [];
    await cenario({ envioALeads: { intervaloMs: 30_000, esperar: async (ms) => void esperas.push(ms) } });
    await comTurno({ tipo: "conversa" }, async (token) => {
      await propor({ para: "Ana Paula", texto: "um" }, token);
      await propor({ para: GRUPO, texto: "dois" }, token);
    });
    const [idDaAna, idDoGrupo] = [aoDono()[0]!.id!, aoDono()[1]!.id!];
    await chegar(donoCitando("1", "D1", idDaAna));
    assert.deepEqual(esperas, [], "o primeiro envio não espera");
    await chegar(donoCitando("1", "D2", idDoGrupo));
    assert.equal(esperas.length, 1, "o segundo espera o intervalo mínimo da fila de terceiros");
    assert.ok(esperas[0]! > 0);
    // Envio desligado depois da proposta: não sai, o dono é avisado e o rascunho continua aberto.
    await comTurno({ tipo: "conversa" }, async (token) => void (await propor({ para: ANA, texto: "três" }, token)));
    (await banco()).definirEnvio(false);
    await chegar(dono("1", "D3"));
    assert.equal(textos(pn(ANA)).map((e) => e.texto).includes("três"), false);
    assert.match(aoDono().at(-1)!.texto!, /Não enviei para Ana Paula/);
    assert.equal((await abertos()).length, 1);
  });

  it("com o envio desligado a proposta nem é criada", async () => {
    await cenario({ envio: false });
    await comTurno({ tipo: "conversa" }, async (token) => {
      const r = await propor({ para: ANA, texto: "oi" }, token);
      assert.equal(r.isError, true);
      assert.match(JSON.stringify(r.structuredContent), /envio/i);
    });
    assert.equal((await abertos()).length, 0);
    assert.equal(aoDono().length, 0);
  });

  it('"nunca ler" recusa (na proposta e, se a pessoa entra na lista depois, no envio)', async () => {
    await cenario();
    await comTurno({ tipo: "conversa" }, async (token) => {
      await propor({ para: ANA, texto: "antes de bloquear" }, token);
    });
    (await banco()).bloquear(pn(ANA));
    await chegar(dono("1", "D1"));
    assert.equal(textos(pn(ANA)).length, 0, "bloqueada depois da proposta: nada sai");
    assert.equal((await abertos()).length, 0, "bloquear leva o rascunho junto");
    await comTurno({ tipo: "conversa" }, async (token) => {
      for (const para of [ANA, pn(ANA), "Ana Paula"]) {
        const r = await propor({ para, texto: "depois de bloquear" }, token);
        assert.equal(r.isError, true, para);
      }
      const porNumero = await propor({ para: ANA, texto: "x" }, token);
      assert.match(JSON.stringify(porNumero.structuredContent), /nunca ler/);
    });
    assert.equal((await abertos()).length, 0);
  });

  it("grupo que não foi escolhido recusa; grupo escolhido vai ao grupo, sem citação", async () => {
    await cenario();
    await comTurno({ tipo: "conversa" }, async (token) => {
      const fora = await propor({ para: OUTRO_GRUPO, texto: "no grupo errado" }, token);
      assert.equal(fora.isError, true);
      assert.match(JSON.stringify(fora.structuredContent), /não está entre os escolhidos/);
      const dentro = await propor({ para: "Time", texto: "Reunião às 15h" }, token);
      assert.equal(dentro.isError, undefined, JSON.stringify(dentro));
    });
    assert.equal((await abertos()).length, 1);
    assert.match(aoDono()[0]!.texto!, /grupo Time/);
    await chegar(dono("1", "D1"));
    assert.deepEqual(textos(GRUPO).map((e) => e.texto), ["Reunião às 15h"]);
    assert.equal(textos(OUTRO_GRUPO).length, 0);
  });

  it("nome ambíguo devolve as opções só pelo nome (sem mensagem, sem número), não cria rascunho nem manda nada", async () => {
    await cenario();
    await comTurno({ tipo: "conversa" }, async (token) => {
      const r = await propor({ para: "Ana", texto: "para qual Ana?" }, token);
      assert.equal(r.isError, undefined, "não é erro: é uma pergunta de volta");
      const dados = r.structuredContent as { ambiguo?: boolean; opcoes?: Array<{ id: string; nome: string }> };
      assert.equal(dados.ambiguo, true);
      assert.deepEqual(dados.opcoes!.map((o) => o.nome).sort(), ["Ana Paula", "Ana Souza"]);
      for (const o of dados.opcoes!) assert.match(o.id, /^c_[0-9a-f]{12}$/);
      const bruto = JSON.stringify(r);
      for (const proibido of ["SECRETA", ANA, BETO, "para qual Ana?"]) assert.ok(!bruto.includes(proibido), `sem ${proibido}`);
      // Com o id escolhido, a proposta sai.
      const escolhida = dados.opcoes!.find((o) => o.nome === "Ana Souza")!;
      assert.equal((await propor({ para: escolhida.id, texto: "oi, Ana Souza" }, token)).isError, undefined);
    });
    assert.equal(aoDono().length, 1);
    assert.match(aoDono()[0]!.texto!, /Rascunho para Ana Souza/);
    assert.equal((await abertos()).length, 1);
    assert.equal(textos(pn(ANA)).length + textos(pn(BETO)).length, 0);
  });
});
