// Fase 2: wa_parear (aviso de risco, "Conectado como …"), wa_desconectar e loggedOut.
// 0.31.0, ticket 01: o pareamento é só por código, pelo formulário do app (o QR e o cartão saíram): o sim do dono gera o
// código de 8 letras, que volta na resposta. Socket falso e relógio falso: nada conecta ao WhatsApp; o QR que a Baileys
// manda antes de pedir o código é uma string de teste, e o código também.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { DisconnectReason } from "@whiskeysockets/baileys";
import { trocarSaidaDoLog } from "../src/log.ts";
import { PRAZO_DO_PAREAMENTO_MS } from "../src/transporte.ts";
import { ANA, assentar, chamarCru, clicar, conectar, conectarCliente, DONO, fechar, formularioDe, GRUPO, ligarEnvio, montar, pn, recusar, RelogioFalso, textoDe, type Montagem } from "./ajuda.ts";
import { msg } from "./socket-falso.ts";

type Cliente = Awaited<ReturnType<typeof conectarCliente>>["cliente"];
let m: Montagem | undefined;
let fecharCliente: (() => Promise<void>) | undefined;
let restaurarLog: (() => void) | undefined;
afterEach(async () => {
  restaurarLog?.();
  restaurarLog = undefined;
  await fecharCliente?.();
  fecharCliente = undefined;
  await m?.fechar();
  m = undefined;
});

const QR = "2@QR-DE-TESTE-NAO-REAL,chave-publica-falsa,identidade-falsa,segredo-falso";
const CODIGO = "ABCD1234";
const NUMERO = "5511988887777";

/** Sem sessão, com relógio falso e o cliente da aba Code (com formulário). */
async function semSessao(): Promise<{ c: Cliente; relogio: RelogioFalso; linhas: string[] }> {
  const relogio = new RelogioFalso();
  const linhas: string[] = [];
  restaurarLog = trocarSaidaDoLog((l) => linhas.push(l));
  m = await montar({ pareada: false, temporizador: relogio, agora: () => relogio.agora(), esperaDoCodigoMs: 2_000 });
  await m.ctx.partida();
  const { cliente, fechar } = await conectarCliente(m.ctx);
  fecharCliente = fechar;
  return { c: cliente, relogio, linhas };
}

describe("wa_parear", () => {
  it("etapa 1: formulário com o aviso de risco e o número; sem o sim nada conecta (recusar e fechar também não)", async () => {
    const { c } = await semSessao();
    const previa = await chamarCru(c, "wa_parear", { numero: NUMERO });
    const f = formularioDe(previa);
    for (const trecho of [/não oficial/i, /viola os Termos/, /restringir ou banir/, /número secundário/]) assert.match(f.message, trecho);
    // 0.31.0, ticket 03: enxuto. Onde digitar e o prazo de 5 minutos vêm na resposta, com o código (etapa 2).
    assert.doesNotMatch(f.message, /Conectar com número de telefone|5 minutos|Vale por/);
    assert.equal(f.requestedSchema.properties.numero!.default, NUMERO, "o número do argumento já vem no campo");
    assert.deepEqual(f.requestedSchema.required, ["numero"]);
    assert.equal(m!.fabrica.sockets.length, 0, "sem o sim, nenhum socket");

    assert.equal((await recusar(previa)).isError, undefined);
    const fechada = await chamarCru(c, "wa_parear", { numero: NUMERO });
    assert.equal((await fechar(fechada)).isError, undefined);
    assert.equal(m!.fabrica.sockets.length, 0);
    // A mesma resposta de novo não vale: o pedido acabou.
    assert.equal((await clicar(c, previa)).isError, true);
    assert.equal(m!.fabrica.sockets.length, 0);
    assert.equal((await m!.ctx.nucleo()).sessao.temArquivos(), false, "nem credenciais foram criadas");
  });

  it("etapa 2 e 3: o sim conecta e pede o código do número do campo; a resposta traz o código, onde digitar e os segundos; depois \"Conectado como\"", async () => {
    const { c, relogio, linhas } = await semSessao();
    const visiveis: string[] = []; // tudo o que o modelo poderia ler
    const previa = await chamarCru(c, "wa_parear", { numero: "+55 (11) 98888-7777" });
    visiveis.push(JSON.stringify(previa));
    m!.fabrica.pareamento.proximo = CODIGO;
    const sim = await clicar(c, previa);
    assert.equal(sim.isError, undefined, textoDe(sim));
    visiveis.push(JSON.stringify(sim.structuredContent), textoDe(sim));
    assert.deepEqual(m!.fabrica.pareamento.pedidos, [NUMERO], "o código foi pedido para o número, só dígitos");
    assert.equal(m!.fabrica.sockets.length, 1, "o sim abriu o socket");
    const s = m!.socket();
    assert.equal(s.config.markOnlineOnConnect, false);
    const resultado = sim.structuredContent!.resultado as Record<string, unknown>;
    assert.equal(resultado.codigo_de_pareamento, CODIGO);
    assert.equal(resultado.segundos_restantes, PRAZO_DO_PAREAMENTO_MS / 1000);
    assert.match(String(resultado.onde_digitar), /Aparelhos conectados > Conectar um aparelho > Conectar com número de telefone/);
    assert.match(textoDe(sim), new RegExp(`Código de pareamento: ${CODIGO}`));
    assert.match(textoDe(sim), /Conectar com número de telefone/);

    // O andamento, sem tela: o wa_estado diz o código e os segundos que faltam.
    relogio.avancar(20_000);
    const estado = await chamarCru(c, "wa_estado");
    assert.equal(estado.structuredContent!.situacao, "aguardando_codigo");
    assert.deepEqual(estado.structuredContent!.pareamento, { codigo_de_pareamento: CODIGO, segundos_restantes: PRAZO_DO_PAREAMENTO_MS / 1000 - 20, onde_digitar: resultado.onde_digitar });
    assert.match(String(estado.structuredContent!.para_o_claude), new RegExp(`o código é ${CODIGO}`));
    for (const nome of ["wa_estado", "wa_listar_conversas", "wa_listar_grupos"]) visiveis.push(JSON.stringify(await chamarCru(c, nome)));

    // O dono digita o código no celular: a Baileys grava o `me`, reinicia (515) e conecta.
    s.emitir("connection.update", { isNewLogin: true });
    assert.equal((await chamarCru(c, "wa_estado")).structuredContent!.situacao, "conectando");
    s.emitir("creds.update", { me: { id: `${DONO}:9@s.whatsapp.net`, name: "Dono Teste" } });
    s.fechar(DisconnectReason.restartRequired);
    relogio.avancar(1_000);
    assert.equal(m!.fabrica.sockets.length, 2, "reconectou com as credenciais novas");
    m!.socket().abrir();
    await assentar(m!);
    const pronto = await chamarCru(c, "wa_estado");
    assert.equal(pronto.structuredContent!.situacao, "conectado");
    assert.equal(pronto.structuredContent!.pareamento, undefined, "conectado, sem código");
    assert.deepEqual(pronto.structuredContent!.dono, { numero: "+55 11 98888-7777", nome: "Dono Teste" });
    relogio.avancar(PRAZO_DO_PAREAMENTO_MS);
    assert.equal(m!.ctx.transporte!.estado().situacao, "conectado", "o prazo de 5 min foi cancelado ao conectar");
    const { sessao } = await m!.ctx.nucleo();
    await sessao.esperar();
    assert.equal(await sessao.pareada(), true);
    const depois = await chamarCru(c, "wa_parear", { numero: NUMERO });
    assert.equal(depois.isError, true, "com sessão salva, wa_parear recusa");
    assert.match(String(depois.structuredContent!.erro), /já está pareado/);

    // Nada do que o modelo pode ler, nem o log, nem o registro de ações, tem o QR; o registro também não tem o código.
    const registro = existsSync(m!.caminhoRegistro) ? readFileSync(m!.caminhoRegistro, "utf8") : "";
    for (const t of [...visiveis, ...linhas, registro]) {
      assert.ok(!t.includes(QR) && !t.includes("QR-DE-TESTE"), `o QR vazou: ${t.slice(0, 120)}`);
    }
    assert.ok(!registro.includes(CODIGO), "o código não vai ao registro de ações");
    assert.match(registro, /"ferramenta":"wa_parear"/);
    assert.ok(!registro.includes(NUMERO), "nem o número");
  });

  it("pareamento não concluído em 5 minutos apaga a sessão; dá para começar de novo", async () => {
    const { c, relogio } = await semSessao();
    m!.fabrica.pareamento.proximo = CODIGO;
    assert.equal((await clicar(c, await chamarCru(c, "wa_parear", { numero: NUMERO }))).isError, undefined);
    const { sessao } = await m!.ctx.nucleo();
    await m!.ctx.transporte!.esperar();
    assert.ok(sessao.temArquivos(), "credenciais provisórias gravadas");
    relogio.avancar(PRAZO_DO_PAREAMENTO_MS);
    await m!.ctx.transporte!.esperar();
    await sessao.esperar();
    assert.equal(sessao.temArquivos(), false);
    const estado = await chamarCru(c, "wa_estado");
    assert.equal(estado.structuredContent!.situacao, "expirado");
    assert.equal(estado.structuredContent!.pareamento, undefined);
    assert.match(String(estado.structuredContent!.para_o_claude), /wa_parear/);

    // De novo: transporte novo, credenciais novas, código novo.
    m!.fabrica.pareamento.proximo = "WXYZ9876";
    const outra = await clicar(c, await chamarCru(c, "wa_parear", { numero: NUMERO }));
    assert.equal(outra.isError, undefined, textoDe(outra));
    assert.equal(m!.fabrica.sockets.length, 2);
    assert.equal((outra.structuredContent!.resultado as Record<string, unknown>).codigo_de_pareamento, "WXYZ9876");
  });
});

describe("wa_desconectar e loggedOut apagam tudo (menos a contagem de envios do dia)", () => {
  async function comDados(): Promise<Cliente> {
    m = await montar();
    const s = await conectar(m);
    const { banco } = await m.ctx.nucleo();
    banco.permitirGrupo(GRUPO);
    s.mensagens([msg({ jid: pn(ANA), texto: "oi", nome: "Ana" }), msg({ jid: GRUPO, texto: "grupo", participante: pn(ANA) })]);
    await assentar(m);
    banco.bloquear("5531999990000@s.whatsapp.net");
    banco.guardarMarcaDoResumo(GRUPO, Date.now());
    const { cliente, fechar } = await conectarCliente(m.ctx);
    fecharCliente = fechar;
    await ligarEnvio(cliente);
    await clicar(cliente, await chamarCru(cliente, "wa_responder", { conversa: ANA, texto: "resposta" }));
    return cliente;
  }

  async function conferirTudoApagado(): Promise<void> {
    const { banco, sessao } = await m!.ctx.nucleo();
    await sessao.esperar();
    assert.equal(sessao.temArquivos(), false, "sessão apagada");
    assert.equal(await sessao.pareada(), false);
    assert.deepEqual(banco.listarConversas(), [], "conversas apagadas");
    assert.deepEqual(banco.gruposPermitidos(), [], "lista de grupos apagada");
    assert.deepEqual(banco.bloqueados(), [], "lista \"nunca ler\" apagada");
    assert.equal(banco.envioLigado(), false, "envio volta a desligado");
    // Decisão da Fase 3: a contagem do dia sobrevive (só dia e número, sem dado de conversa).
    assert.equal(banco.enviosDoDia(Date.now()), 1, "a contagem do dia continua");
    assert.equal(banco.marcaDoResumo(GRUPO), undefined, "marcas apagadas");
    assert.equal(banco.cacheDeGrupos(), null);
    const dados = m!.config.dirDados;
    // O socket do canal do dono (0.6.0) fica enquanto o processo é dono: não guarda dado nenhum.
    const restantes = readdirSync(dados).filter((f) => !["conversas", "conexao.lock", "envios.enc"].includes(f) && !/^canal-[0-9a-f]{16}\.sock$/.test(f));
    assert.deepEqual(restantes, [], `sobrou ${restantes.join(", ")}`);
    assert.deepEqual(readdirSync(join(dados, "conversas")), []);
  }

  it("wa_desconectar: formulário sem volta; sem o sim nada muda; com o sim, logout de verdade e tudo apagado", async () => {
    const c = await comDados();
    const s = m!.socket();
    const previa = await chamarCru(c, "wa_desconectar");
    const f = formularioDe(previa);
    assert.match(f.message, /^NÃO TEM VOLTA\./);
    assert.match(f.message, /Apaga a sessão/);
    assert.equal(f.requestedSchema.properties.confirmo!.default, false);
    assert.equal(s.chamadas.filter((x) => x.metodo === "logout").length, 0, "sem o sim, sem logout");
    assert.equal((await m!.ctx.nucleo()).banco.listarConversas().length, 2);

    const r = await clicar(c, previa);
    assert.equal(r.isError, undefined, textoDe(r));
    assert.equal((r.structuredContent!.resultado as { logout_no_whatsapp: boolean }).logout_no_whatsapp, true);
    assert.equal(s.chamadas.filter((x) => x.metodo === "logout").length, 1);
    await m!.ctx.transporte!.esperar();
    await conferirTudoApagado();
    assert.equal(m!.ctx.transporte!.estado().situacao, "sessao_encerrada");
    const estado = await chamarCru(c, "wa_estado");
    assert.equal(estado.structuredContent!.situacao, "sessao_encerrada");
    assert.match(String(estado.structuredContent!.para_o_claude), /wa_parear/);
    const nada = await chamarCru(c, "wa_desconectar");
    assert.match(String(nada.structuredContent!.para_o_claude), /não há o que desconectar/);
    // Dá para parear de novo.
    const outra = await chamarCru(c, "wa_parear");
    assert.equal(outra.isError, undefined, textoDe(outra));
  });

  it("loggedOut (o celular tirou o aparelho) apaga a sessão, o banco e as listas, sem reconectar", async () => {
    await comDados();
    const s = m!.socket();
    s.fechar(DisconnectReason.loggedOut);
    await m!.ctx.transporte!.esperar();
    await conferirTudoApagado();
    assert.equal(m!.ctx.transporte!.estado().situacao, "sessao_encerrada");
    assert.equal(m!.fabrica.sockets.length, 1);
  });

  // 0.30.1, ticket 02 (decisão do dono, 10/12): a Baileys 7.2.0 manda como 401 o <conflict> que não é troca de aparelho e o
  // code="516". Esses dois param sem apagar nada e sem reconectar; o celular (device_removed) e o nó failure apagam tudo.
  function quedaPeloFluxo(s: ReturnType<Montagem["socket"]>, no: Record<string, unknown>, data: unknown): void {
    s.ws!.emit("frame", no);
    s.emitir("connection.update", {
      connection: "close",
      lastDisconnect: { error: Object.assign(new Error("Stream Errored (x)"), { output: { statusCode: DisconnectReason.loggedOut }, data }), date: new Date() },
    });
  }

  async function conferirNadaApagado(): Promise<void> {
    const { banco, sessao } = await m!.ctx.nucleo();
    await sessao.esperar();
    assert.equal(sessao.temArquivos(), true, "sessão continua");
    assert.equal(await sessao.pareada(), true);
    assert.ok(banco.listarConversas().length >= 2, "conversas continuam");
    assert.deepEqual(banco.gruposPermitidos(), [GRUPO]);
    assert.equal(banco.bloqueados().length, 1);
  }

  for (const [nome, no, data, motivo] of [
    ["<conflict> de outro tipo", { tag: "stream:error", attrs: {}, content: [{ tag: "conflict", attrs: { type: "outro" } }] }, { tag: "conflict", attrs: { type: "outro" } }, /conflito/],
    ["code=516 sem filho", { tag: "stream:error", attrs: { code: "516" } }, { tag: "stream:error", attrs: { code: "516" } }, /516/],
    ["code=516 com filho", { tag: "stream:error", attrs: { code: "516" }, content: [{ tag: "x", attrs: {} }] }, { tag: "x", attrs: {} }, /516/],
  ] as const) {
    it(`401 do stream:error (${nome}) para sem apagar nada e sem reconectar, com o motivo no estado`, async () => {
      await comDados();
      const s = m!.socket();
      quedaPeloFluxo(s, no, data);
      await m!.ctx.transporte!.esperar();
      await conferirNadaApagado();
      const estado = m!.ctx.transporte!.estado();
      assert.equal(estado.situacao, "parado");
      assert.match(String(estado.motivo), motivo);
      assert.match(String(estado.motivo), /sem apagar nada/);
      assert.equal(m!.fabrica.sockets.length, 1, "sem reconexão");
    });
  }

  it("401 do stream:error com <conflict type=\"device_removed\"> (o celular tirou o aparelho) apaga tudo, como antes", async () => {
    await comDados();
    const s = m!.socket();
    quedaPeloFluxo(s, { tag: "stream:error", attrs: { code: "401" }, content: [{ tag: "conflict", attrs: { type: "device_removed" } }] }, { tag: "conflict", attrs: { type: "device_removed" } });
    await m!.ctx.transporte!.esperar();
    await conferirTudoApagado();
    assert.equal(m!.ctx.transporte!.estado().situacao, "sessao_encerrada");
  });

  it("401 do nó failure (recusa ao entrar) apaga tudo, como antes", async () => {
    await comDados();
    const s = m!.socket();
    s.emitir("connection.update", {
      connection: "close",
      lastDisconnect: { error: Object.assign(new Error("Connection Failure"), { output: { statusCode: DisconnectReason.loggedOut }, data: { reason: "401" } }), date: new Date() },
    });
    await m!.ctx.transporte!.esperar();
    // O failure com `reason` também grava o alerta da conta (0.21.0, alerta.enc): por isso não uso conferirTudoApagado aqui.
    const { banco, sessao } = await m!.ctx.nucleo();
    await sessao.esperar();
    assert.equal(sessao.temArquivos(), false, "sessão apagada");
    assert.deepEqual(banco.listarConversas(), [], "conversas apagadas");
    assert.deepEqual(banco.gruposPermitidos(), []);
    assert.equal(m!.ctx.transporte!.estado().situacao, "sessao_encerrada");
  });
});
