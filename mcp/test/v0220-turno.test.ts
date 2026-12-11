// 0.22.0, ticket 01: o motor do turno do robô e o robô liga/desliga. O Claude Code é SIMULADO por um executável falso
// (o campo "caminho do Claude Code"): nenhum teste chama o de verdade nem toca a rede.
// Seams: (1) o motor (`ctx.robo.rodar`) contra o executável falso, (2) as ferramentas wa_robo, wa_responder_ao_dono e
// wa_estado pelo cliente MCP, (3) as funções puras de acharClaude e de leitura da saída.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { acharClaude, dividirMensagem, eLimiteDaAssinatura, FERRAMENTAS_DO_AVISO } from "../src/robo.ts";
import { chamar, chamarCru, clicar, conectar, conectarCliente, DONO, formularioDe, montar, pn, textoDe, type Montagem } from "./ajuda.ts";

/** O Claude Code falso: o primeiro texto da entrada (MODO:...) diz o que ele faz; tudo o que viu vai para o log. */
const FALSO = `#!/usr/bin/env node
const fs = require("fs");
const { spawn } = require("child_process");
let entrada = "";
process.stdin.on("data", (d) => (entrada += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const modo = (/MODO:(\\w+)/.exec(entrada) || [])[1] || "ok";
  const i = args.indexOf("--mcp-config");
  let config = null;
  try { config = fs.readFileSync(args[i + 1], "utf8"); } catch {}
  let neto = null;
  if (modo === "dormir") {
    const n = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
    neto = n.pid;
  }
  fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ args, entrada, config, cwd: process.cwd(), chave: process.env.ANTHROPIC_API_KEY ?? null, leituraLocal: process.env.WA_LEITURA_LOCAL ?? null, inicio: Date.now(), neto }) + "\\n");
  const fim = (o, codigo = 0) => { fs.appendFileSync(process.env.WA_FALSO_LOG, JSON.stringify({ fim: Date.now() }) + "\\n"); process.stdout.write(JSON.stringify(o)); process.exit(codigo); };
  if (modo === "dormir") return setInterval(() => {}, 1000);
  if (modo === "lento") return setTimeout(() => fim({ is_error: false, result: "lento" }), 250);
  if (modo === "limite") return fim({ is_error: true, result: "Claude AI usage limit reached|1700000000", api_error_status: 429 }, 1);
  if (modo === "erro") { process.stderr.write("deu ruim"); return process.exit(2); }
  return fim({ type: "result", is_error: false, result: "resposta do falso" });
});
`;

let pasta: string;
let falso: string;
let logFalso: string;
let m: Montagem | undefined;
const antes: Record<string, string | undefined> = {};

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "wa-falso-"));
  falso = join(pasta, "claude-falso");
  logFalso = join(pasta, "log.jsonl");
  writeFileSync(falso, FALSO);
  chmodSync(falso, 0o755);
  for (const k of ["WA_FALSO_LOG", "ANTHROPIC_API_KEY", "WA_LEITURA_LOCAL", "WA_ALGUMA_COISA"]) antes[k] = process.env[k];
  process.env.WA_FALSO_LOG = logFalso;
  process.env.ANTHROPIC_API_KEY = "sk-nao-deve-passar";
  process.env.WA_LEITURA_LOCAL = "1";
  process.env.WA_ALGUMA_COISA = "segue";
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

const vistas = (): Array<Record<string, any>> => (existsSync(logFalso) ? readFileSync(logFalso, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const turnosVistos = () => vistas().filter((v) => v.args);
const registro = (mm: Montagem): Array<Record<string, unknown>> =>
  existsSync(mm.caminhoRegistro) ? readFileSync(mm.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
const enviosAoDono = (mm: Montagem) => mm.socket().chamadas.filter((c) => c.metodo === "sendMessage");

/** Dono conectado, robô ligado e o Claude Code falso no campo da extensão. */
async function cenario(robo: NonNullable<Parameters<typeof montar>[0]>["robo"] = {}, ligado = true): Promise<Montagem> {
  m = await montar({ caminhoDoClaude: falso, robo: { prazoMs: 5_000, servidorMcp: { command: "node", args: ["/pacote/server/index.mjs"] }, ...robo } });
  await conectar(m);
  if (ligado) (await m.ctx.nucleo()).banco.definirRobo(true, Date.now());
  return m;
}

describe("o turno: o Claude Code simulado, com o que ele pode e não pode", () => {
  it("roda o Claude Code com o servidor como leitor, só as ferramentas do turno, o texto pela entrada e sem chave de API", async () => {
    await cenario();
    // 0.24.0: o turno fechado (aviso) é o que mantém estes argumentos; conversa e agenda têm acesso total (v0240-acesso-total).
    const r = await m!.ctx.robo.rodar({ tipo: "aviso", instrucao: "MODO:ok quanto é 2+2?", contexto: "Ana: oi" });
    assert.equal(r.ok, true);
    assert.equal(r.ok && r.texto, "resposta do falso");
    const [v] = turnosVistos();
    assert.ok(v, "o Claude Code falso foi chamado");
    const args = v.args as string[];
    // O conteúdo vai pela entrada padrão, nunca pela linha de comando.
    assert.match(v.entrada, /quanto é 2\+2\?/);
    assert.match(v.entrada, /Ana: oi/);
    assert.ok(!args.some((a) => a.includes("quanto é 2+2")), "nada de conteúdo no argv");
    for (const f of ["-p", "--strict-mcp-config", "--no-session-persistence"]) assert.ok(args.includes(f), f);
    assert.equal(args[args.indexOf("--output-format") + 1], "json");
    assert.equal(args[args.indexOf("--permission-mode") + 1], "dontAsk");
    // Sem ferramentas nativas e sem as configurações do dono.
    assert.equal(args[args.indexOf("--tools") + 1], "");
    assert.equal(args[args.indexOf("--setting-sources") + 1], "");
    // O servidor sobe como mais uma cópia (leitora), só com variáveis WA_ e sem a de leitura local.
    const cfg = JSON.parse(v.config as string).mcpServers.wa as { command: string; args: string[]; env: Record<string, string> };
    assert.deepEqual([cfg.command, cfg.args], ["node", ["/pacote/server/index.mjs"]]);
    assert.equal(cfg.env.WA_ALGUMA_COISA, "segue");
    assert.equal(cfg.env.WA_LEITURA_LOCAL, undefined);
    // Pela assinatura: a chave de API do ambiente não chega ao Claude Code.
    assert.equal(v.chave, null);
    // Roda numa pasta vazia temporária, que some no fim, junto com a configuração.
    assert.ok(!existsSync(v.cwd), "pasta do turno apagada");
  });

  it("as permitidas são só leitura, memória e a de responder ao dono; toda escrita para terceiros vai na lista de negadas", async () => {
    await cenario();
    await m!.ctx.robo.rodar({ tipo: "teste", instrucao: "MODO:ok" });
    const args = turnosVistos()[0]!.args as string[];
    const depois = (flag: string, ate: string[]) => {
      const ini = args.indexOf(flag) + 1;
      const fim = args.findIndex((a, i) => i >= ini && a.startsWith("--"));
      return args.slice(ini, fim === -1 ? undefined : fim);
    };
    const permitidas = depois("--allowedTools", []).map((n) => n.replace("mcp__wa__", ""));
    const negadas = depois("--disallowedTools", []).map((n) => n.replace("mcp__wa__", ""));
    assert.deepEqual([...permitidas].sort(), [...FERRAMENTAS_DO_AVISO].sort());
    for (const escrita of ["wa_responder", "wa_responder_lote", "wa_iniciar_conversa", "wa_enviar_arquivo", "wa_enquete", "wa_reagir", "wa_editar", "wa_apagar", "wa_envio", "wa_robo", "wa_desconectar", "wa_parear", "wa_escolher_grupos", "wa_bloquear_conversas", "wa_abrir_midia"]) {
      assert.ok(!permitidas.includes(escrita), `${escrita} não pode ser permitida`);
      assert.ok(negadas.includes(escrita), `${escrita} tem de estar na lista de negadas`);
    }
    for (const leitura of ["wa_ler_conversa", "wa_buscar", "wa_memoria", "wa_responder_ao_dono"]) assert.ok(permitidas.includes(leitura), leitura);
    // 0.31.0: as ferramentas do cartão do pareamento saíram do servidor: nem permitidas, nem negadas (não existem).
    for (const fora of ["wa_confirmar", "wa_confirmar_tela", "wa_cancelar", "wa_qr"]) assert.ok(!permitidas.includes(fora) && !negadas.includes(fora), fora);
    assert.ok(permitidas.every((p) => !negadas.includes(p)), "nenhuma está nas duas listas");
  });

  it("o último turno e o registro de ações guardam hora, tipo, resultado e duração, nunca o conteúdo", async () => {
    await cenario();
    await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok segredo-do-dono-123" });
    const { banco } = await m!.ctx.nucleo();
    const u = banco.ultimoTurno()!;
    assert.equal(u.ok, true);
    assert.equal(u.tipo, "conversa");
    assert.ok(u.duracao_ms >= 0 && u.em > 0);
    const linhas = registro(m!).filter((l) => l.evento === "turno");
    assert.equal(linhas.length, 1);
    assert.equal(linhas[0]!.resultado, "ok");
    const bruto = readFileSync(m!.caminhoRegistro, "utf8");
    assert.ok(!bruto.includes("segredo-do-dono-123") && !bruto.includes("resposta do falso"), "conteúdo no registro");
  });
});

describe("prazo, limite da assinatura e erro", () => {
  it("prazo estourado encerra o processo (e o filho dele) e o dono recebe um aviso curto", async () => {
    // Prazo com folga para o Claude Code falso subir e anotar o filho dele mesmo sob carga (com 400 ms, o prazo vencia antes
    // de o processo escrever no log), e a morte do filho é esperada até aparecer, não numa espera fixa curta.
    // 0.24.0: a conversa não tem prazo; a agenda tem o dela (30 min em produção, curto aqui).
    await cenario({ prazoDaAgendaMs: 2_500 } as never);
    const r = await m!.ctx.robo.rodar({ tipo: "agenda", instrucao: "MODO:dormir" });
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.motivo, "prazo");
    const neto = turnosVistos()[0]!.neto as number;
    assert.equal(typeof neto, "number", "o Claude Code falso anotou o filho antes de o prazo vencer");
    const vivo = () => {
      try {
        process.kill(neto, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 250 && vivo(); i++) await new Promise((p) => setTimeout(p, 20));
    assert.equal(vivo(), false, "o filho do Claude Code também morreu");
    const avisos = enviosAoDono(m!);
    assert.equal(avisos.length, 1);
    assert.equal(avisos[0]!.args[0], pn(DONO));
    assert.match((avisos[0]!.args[1] as { text: string }).text, /prazo/);
    const { banco } = await m!.ctx.nucleo();
    assert.deepEqual([banco.ultimoTurno()!.ok, banco.ultimoTurno()!.motivo], [false, "prazo"]);
    assert.equal(registro(m!).filter((l) => l.evento === "turno")[0]!.resultado, "prazo");
  });

  it("limite da assinatura vira uma resposta curta ao dono", async () => {
    await cenario();
    const r = await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:limite" });
    assert.equal(!r.ok && r.motivo, "limite_da_assinatura");
    const avisos = enviosAoDono(m!);
    assert.equal(avisos.length, 1);
    assert.match((avisos[0]!.args[1] as { text: string }).text, /limite da assinatura/);
  });

  it("erro do Claude Code vira falha com aviso curto (sem repassar o erro cru)", async () => {
    await cenario();
    const r = await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:erro" });
    assert.equal(!r.ok && r.motivo, "falha");
    const texto = (enviosAoDono(m!)[0]!.args[1] as { text: string }).text;
    assert.ok(!texto.includes("deu ruim"));
  });

  it("Claude Code que não existe: motivo claro, sem processo", async () => {
    await cenario();
    m!.ctx.config.caminhoDoClaude = join(pasta, "nao-existe");
    const r = await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "oi" });
    assert.equal(!r.ok && r.motivo, "claude_nao_encontrado");
    assert.equal(turnosVistos().length, 0);
  });

  it("reconhece a frase de limite do Claude Code e o 429, e não confunde erro comum", () => {
    assert.equal(eLimiteDaAssinatura("Claude AI usage limit reached|1700000000"), true);
    assert.equal(eLimiteDaAssinatura("5-hour limit reached ∙ resets 3pm"), true);
    assert.equal(eLimiteDaAssinatura("qualquer coisa", 429), true);
    assert.equal(eLimiteDaAssinatura("Error: ECONNRESET"), false);
  });
});

describe("fila: um turno por vez", () => {
  it("turnos não rodam em paralelo; o que passa de 50 na fila (aqui 2) é recusado", async () => {
    await cenario({ maximoNaFila: 2 });
    const pedidos = ["a", "b", "c", "d"].map((x) => m!.ctx.robo.rodar({ tipo: "conversa", instrucao: `MODO:lento ${x}` }));
    const rs = await Promise.all(pedidos);
    assert.deepEqual(rs.map((r) => (r.ok ? "ok" : r.motivo)), ["ok", "ok", "ok", "fila_cheia"]);
    const v = vistas();
    const intervalos: Array<[number, number]> = [];
    for (let i = 0; i < v.length; i += 2) intervalos.push([v[i]!.inicio as number, v[i + 1]!.fim as number]);
    assert.equal(intervalos.length, 3);
    for (let i = 1; i < intervalos.length; i++) assert.ok(intervalos[i]![0] >= intervalos[i - 1]![1], "o segundo só começou depois do primeiro acabar");
    // Ordem de chegada.
    assert.deepEqual(turnosVistos().map((t) => /MODO:lento (\w)/.exec(t.entrada)![1]), ["a", "b", "c"]);
  });

  it("desligar o robô encerra o turno que roda e esvazia a fila", async () => {
    await cenario();
    const rodando = m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:dormir" });
    const esperando = m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok" });
    while (turnosVistos().length === 0) await new Promise((p) => setTimeout(p, 20));
    const { banco } = await m!.ctx.nucleo();
    banco.definirRobo(false, Date.now());
    m!.ctx.robo.parar();
    const [a, b] = await Promise.all([rodando, esperando]);
    assert.equal(!a.ok && a.motivo, "robo_desligado");
    assert.equal(!b.ok && b.motivo, "robo_desligado");
    assert.equal(turnosVistos().length, 1, "o da fila nunca rodou");
    assert.equal(enviosAoDono(m!).length, 0, "desligar não manda aviso");
  });
});

describe("só a cópia dona roda turnos, e só com o robô ligado", () => {
  it("robô desligado: nada roda", async () => {
    await cenario({}, false);
    const r = await m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok" });
    assert.equal(!r.ok && r.motivo, "robo_desligado");
    assert.equal(turnosVistos().length, 0);
  });

  it("a cópia leitora recusa, mesmo com o robô ligado no banco", async () => {
    const dono = await cenario();
    const leitor = await montar({ dir: dono.dir, pareada: false, intervaloDoLockMs: 20, caminhoDoClaude: falso });
    try {
      await leitor.ctx.partida();
      assert.equal(leitor.ctx.papel, "leitor");
      const r = await leitor.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:ok" });
      assert.equal(!r.ok && r.motivo, "nao_e_dono");
      assert.equal(turnosVistos().length, 0);
    } finally {
      await leitor.ctx.encerrar();
    }
  });
});

describe("wa_robo: ligar com formulário, desligar na hora", () => {
  async function comCliente(corpo: (c: Awaited<ReturnType<typeof conectarCliente>>["cliente"]) => Promise<void>) {
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      await corpo(cliente);
    } finally {
      await fechar();
    }
  }

  it("começa desligado; ligar abre o formulário e sem o sim nada muda; com o sim liga e o estado mostra", async () => {
    await cenario({}, false);
    await comCliente(async (c) => {
      assert.equal(((await chamar(c, "wa_estado")).robo as { ligado: boolean }).ligado, false);
      const previa = await chamarCru(c, "wa_robo", { ligar: true });
      const f = formularioDe(previa);
      assert.match(f.message, /^Ligar o robô do WhatsApp/);
      assert.equal(f.requestedSchema.properties.confirmo!.title, "Ligar robô");
      assert.equal(((await chamar(c, "wa_estado")).robo as { ligado: boolean }).ligado, false, "sem o sim, desligado");
      const feito = await clicar(c, previa);
      assert.equal(feito.isError, undefined, textoDe(feito));
      const robo = (await chamar(c, "wa_estado")).robo as { ligado: boolean; ligado_em?: string; ultimo_turno: unknown };
      assert.equal(robo.ligado, true);
      assert.ok(robo.ligado_em);
      assert.equal(robo.ultimo_turno, null);
    });
    const acao = registro(m!).filter((l) => l.ferramenta === "wa_robo");
    assert.ok(acao.length > 0, "o pedido fica no registro de ações");
  });

  it("sem o cliente mostrar formulário, ligar fica bloqueado e nada liga", async () => {
    await cenario({}, false);
    const { cliente, fechar } = await conectarCliente(m!.ctx, { comFormulario: false });
    try {
      const r = await chamarCru(cliente, "wa_robo", { ligar: true });
      assert.equal(r.isError, true);
      assert.equal((await m!.ctx.nucleo()).banco.roboLigado(), false);
    } finally {
      await fechar();
    }
  });

  it("recusa ligar sem achar o Claude Code, antes do formulário, dizendo o campo da extensão", async () => {
    await cenario({}, false);
    m!.ctx.config.caminhoDoClaude = join(pasta, "nao-existe");
    await comCliente(async (c) => {
      const r = await chamarCru(c, "wa_robo", { ligar: true });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Caminho do Claude Code/);
      assert.equal(r._meta, undefined, "sem cartão");
    });
  });

  it("desligar age na hora, sem formulário, e para o turno que roda", async () => {
    await cenario();
    await comCliente(async (c) => {
      const rodando = m!.ctx.robo.rodar({ tipo: "conversa", instrucao: "MODO:dormir" });
      while (turnosVistos().length === 0) await new Promise((p) => setTimeout(p, 20));
      const r = await chamarCru(c, "wa_robo", { ligar: false });
      assert.equal(r.isError, undefined);
      assert.equal(r._meta, undefined, "desligar não pede cartão");
      assert.equal((r.structuredContent as { robo_ligado: boolean }).robo_ligado, false);
      assert.equal((await rodando).ok, false);
      assert.equal(((await chamar(c, "wa_estado")).robo as { ligado: boolean }).ligado, false);
    });
  });

  it("o estado mostra o último turno (hora, se deu certo, duração) sem conteúdo", async () => {
    await cenario();
    await m!.ctx.robo.rodar({ tipo: "agenda", instrucao: "MODO:ok conteudo-sigiloso-9" });
    await comCliente(async (c) => {
      const est = await chamar(c, "wa_estado");
      const t = (est.robo as { ultimo_turno: { deu_certo: boolean; tipo: string; duracao_ms: number; em: string } }).ultimo_turno;
      assert.deepEqual([t.deu_certo, t.tipo], [true, "agenda"]);
      assert.ok(t.em && t.duracao_ms >= 0);
      assert.ok(!JSON.stringify(est).includes("conteudo-sigiloso-9"));
    });
  });
});

describe("wa_responder_ao_dono: a única fala do robô", () => {
  it("manda para a conversa do dono com ele mesmo, sem formulário e sem 'digitando', e só o tamanho vai ao registro", async () => {
    await cenario();
    const { cliente, fechar } = await conectarCliente(m!.ctx, { comTela: false });
    try {
      const r = await chamar(cliente, "wa_responder_ao_dono", { texto: "Oi, dono! texto-que-nao-vai-ao-registro" });
      assert.equal(r.enviadas, 1);
      const envios = enviosAoDono(m!);
      assert.equal(envios.length, 1);
      assert.equal(envios[0]!.args[0], pn(DONO));
      assert.equal((envios[0]!.args[1] as { text: string }).text, "Oi, dono! texto-que-nao-vai-ao-registro");
      assert.equal(m!.socket().chamadas.filter((c) => c.metodo === "sendPresenceUpdate").length, 0, "nada de digitando nessa conversa");
      const bruto = readFileSync(m!.caminhoRegistro, "utf8");
      assert.ok(!bruto.includes("texto-que-nao-vai-ao-registro"));
      assert.ok(registro(m!).some((l) => l.acao === "wa_responder_ao_dono" && l.mensagens === 1));
    } finally {
      await fechar();
    }
  });

  it("texto longo é dividido; robô desligado recusa; não existe argumento de destino", async () => {
    await cenario();
    const { cliente, fechar } = await conectarCliente(m!.ctx, { comTela: false });
    try {
      const longo = Array.from({ length: 12 }, (_, i) => `Parágrafo ${i}: ${"palavra ".repeat(60)}`).join("\n\n");
      const r = await chamar(cliente, "wa_responder_ao_dono", { texto: longo });
      assert.ok((r.enviadas as number) >= 2);
      assert.equal(enviosAoDono(m!).length, r.enviadas);
      const esquema = (await cliente.listTools()).tools.find((t) => t.name === "wa_responder_ao_dono")!.inputSchema as { properties: Record<string, unknown> };
      assert.deepEqual(Object.keys(esquema.properties), ["texto"]);
      const outro = await cliente.callTool({ name: "wa_responder_ao_dono", arguments: { texto: "x", conversa: "c_123" } });
      assert.equal(outro.isError, true, "argumento de destino é recusado");
      (await m!.ctx.nucleo()).banco.definirRobo(false, Date.now());
      const antes = enviosAoDono(m!).length;
      const off = await cliente.callTool({ name: "wa_responder_ao_dono", arguments: { texto: "oi" } });
      assert.equal(off.isError, true);
      assert.equal(enviosAoDono(m!).length, antes);
    } finally {
      await fechar();
    }
  });
});

describe("funções puras", () => {
  const existe = (...ok: string[]) => (c: string) => ok.includes(c);
  it("acharClaude: o campo da extensão vale e, sem ele, o PATH e os lugares conhecidos", () => {
    assert.equal(acharClaude({ configurado: "/x/claude", existe: existe("/x/claude") }), "/x/claude");
    assert.equal(acharClaude({ configurado: "/x/claude", existe: existe("/usr/local/bin/claude") }), undefined, "campo errado não cai no PATH");
    assert.equal(acharClaude({ path: "/a:/b", casa: "/c", plataforma: "darwin", existe: existe("/b/claude") }), "/b/claude");
    assert.equal(acharClaude({ path: "/usr/bin", casa: "/c", plataforma: "darwin", existe: existe("/c/.local/bin/claude") }), "/c/.local/bin/claude");
    assert.equal(acharClaude({ path: "", casa: "/c", plataforma: "linux", existe: existe() }), undefined);
    assert.equal(acharClaude({ path: "C:\\bin;C:\\outra", casa: "C:\\Users\\u", plataforma: "win32", existe: existe("C:\\outra\\claude.exe") }), "C:\\outra\\claude.exe");
    assert.equal(acharClaude({ path: "C:\\bin", casa: "C:\\Users\\u", plataforma: "win32", existe: existe("C:\\bin\\claude.cmd") }), undefined, "sem shell, o .cmd do npm não serve: informe o .exe");
  });

  it("dividirMensagem: corta em parágrafo, nunca passa do limite e não perde texto", () => {
    assert.deepEqual(dividirMensagem("curto"), ["curto"]);
    assert.deepEqual(dividirMensagem("  "), []);
    const texto = ["a".repeat(60), "b".repeat(60), "c".repeat(60)].join("\n\n");
    const partes = dividirMensagem(texto, 100);
    assert.deepEqual(partes, ["a".repeat(60), "b".repeat(60), "c".repeat(60)]);
    const semEspaco = dividirMensagem("x".repeat(250), 100);
    assert.deepEqual(semEspaco.map((p) => p.length), [100, 100, 50]);
  });
});
