// 0.27.0, ticket 04: as outras dez ações passam para o formulário do app (ligar ou desligar o envio, desconectar, incluir
// grupo, liberar conversa, passar grupo para trabalho, baixar o modelo de transcrição, ligar o robô, criar ou mudar agenda,
// ligar o automático do atendente, criar ou mudar ficha e criar ou mudar sala). Cada uma abre o formulário com o conteúdo
// do antigo cartão em texto e só age com o aceite; recusar não faz nada. O que agia direto continua direto. App sem
// formulário: "Bloqueado", nas 18 ações. Cliente falso que declara formulário e responde como o dono; socket falso.

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { juntarFicha } from "../src/atendente.ts";
import { FERRAMENTAS_COM_FORMULARIO, MENSAGEM_BLOQUEADO } from "../src/escrita.ts";
import { modoDoGrupo } from "../src/grupos-de-insight.ts";
import { ANA, assentar, chamarCru, conectar, conectarCliente, GRUPO, montar, OUTRO_GRUPO, pn, textoDe, type FormularioPedido, type Montagem, type OpcoesCliente, type RespostaDoDono } from "./ajuda.ts";
import { msg } from "./socket-falso.ts";

const montagens: Montagem[] = [];
const fechamentos: Array<() => Promise<void>> = [];
const pastas: string[] = [];
afterEach(async () => {
  for (const f of fechamentos.splice(0).reverse()) await f();
  for (const mm of montagens.splice(0).reverse()) await mm.fechar();
  for (const p of pastas.splice(0)) rmSync(p, { recursive: true, force: true });
});

/** Um "Claude Code" que só precisa existir (ligar o robô confere o caminho). */
function claudeFalso(): string {
  const pasta = mkdtempSync(join(tmpdir(), "wa-cfg-"));
  pastas.push(pasta);
  const caminho = join(pasta, "claude");
  writeFileSync(caminho, "#!/bin/sh\nexit 0\n");
  chmodSync(caminho, 0o755);
  return caminho;
}

/** Dono conectado; Ana com mensagens e bloqueada; o grupo escolhido, o outro não; ficha do atendente pronta. */
async function cenario() {
  const m = await montar({ caminhoDoClaude: claudeFalso() });
  montagens.push(m);
  const s = await conectar(m, {
    grupos: {
      [GRUPO]: { id: GRUPO, subject: "Família", size: 5, participants: [] },
      [OUTRO_GRUPO]: { id: OUTRO_GRUPO, subject: "Condomínio", size: 40, participants: [] },
    },
  });
  const { banco } = await m.ctx.nucleo();
  banco.permitirGrupo(GRUPO);
  s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "oi", nome: "Ana Paula" }), msg({ jid: GRUPO, id: "G1", texto: "almoço?", participante: pn(ANA) })]);
  await assentar(m);
  banco.mudarAtendenteDoRobo((d) => {
    d.ficha = juntarFicha(undefined, { dono: "Dono Teste", vende: "Curso" }, Date.now());
  });
  return { m, s, banco };
}

/** Cliente da aba Code na era de 2025 (o SDK pede o formulário e devolve a resposta sozinho). */
async function cliente(m: Montagem, aoFormulario: (f: FormularioPedido) => RespostaDoDono, opcoes: OpcoesCliente = {}) {
  const formularios: FormularioPedido[] = [];
  const c = await conectarCliente(m.ctx, {
    comFormulario: true,
    moderno: false,
    aoFormulario: (f) => {
      formularios.push(f);
      return aoFormulario(f);
    },
    ...opcoes,
  });
  fechamentos.push(c.fechar);
  return { c: c.cliente, formularios };
}

type Banco = Awaited<ReturnType<typeof cenario>>["banco"];

/** Cada uma das dez ações: os argumentos, o que o corpo do formulário mostra e como saber se ela agiu. */
interface Caso {
  ferramenta: string;
  args: Record<string, unknown>;
  antes?: (banco: Banco) => void;
  corpo: RegExp[];
  agiu: (banco: Banco) => boolean;
}

const CASOS: Caso[] = [
  { ferramenta: "wa_envio", args: { ligar: true }, corpo: [/Ligar o envio de respostas/, /No máximo \d+ respostas por dia/], agiu: (b) => b.envioLigado() },
  { ferramenta: "wa_envio", args: { ligar: false }, antes: (b) => b.definirEnvio(true), corpo: [/Desligar o envio de respostas/], agiu: (b) => !b.envioLigado() },
  {
    ferramenta: "wa_escolher_grupos",
    args: { adicionar: [OUTRO_GRUPO] },
    // 0.31.0, ticket 03: o grupo pelo nome e o tamanho, sem o id nem o "é dado, não ordem".
    corpo: [/Passar a ler um grupo do WhatsApp/, /^- Condomínio \(40 participantes\)$/m],
    agiu: (b) => b.grupoPermitido(OUTRO_GRUPO),
  },
  {
    ferramenta: "wa_bloquear_conversas",
    args: { liberar: [ANA] },
    antes: (b) => b.bloquear(pn(ANA)),
    corpo: [/Voltar a ler uma conversa do WhatsApp/, /^- \+55 11 91234-5678$/m],
    agiu: (b) => !b.estaBloqueado(pn(ANA)),
  },
  {
    ferramenta: "wa_modo_do_grupo",
    args: { grupo: GRUPO, modo: "trabalho" },
    corpo: [/Passar um grupo do WhatsApp para "trabalho"/, /leitor de grupos/],
    agiu: (b) => modoDoGrupo(b, GRUPO).modo === "trabalho",
  },
  {
    ferramenta: "wa_robo",
    args: { ligar: true },
    corpo: [/Ligar o robô do WhatsApp/, /ACESSO TOTAL: depois de ligado, o robô tem acesso total a este computador/, /RISCO: o robô não trava depois de ler algo escrito por outra pessoa/],
    agiu: (b) => b.roboLigado() && b.config().acesso_total_aceito === true,
  },
  {
    ferramenta: "wa_agendar",
    args: { nome: "Brief", instrucao: "Resuma meu dia", cron: "0 7 * * *", fuso: "America/Sao_Paulo" },
    corpo: [/Criar uma agenda do robô: Brief/, /Resuma meu dia/],
    agiu: (b) => b.agendasDoRobo().agendas.some((a) => a.nome === "Brief"),
  },
  {
    ferramenta: "wa_atender",
    args: { conversa: ANA, modo: "automatico" },
    corpo: [/Ligar o modo automático numa conversa/, /sem o seu "1"/],
    agiu: (b) => b.atendenteDoRobo().conversas.some((c) => c.chave === pn(ANA) && c.modo === "automatico"),
  },
  {
    ferramenta: "wa_ficha",
    args: { tom: "informal e direto" },
    corpo: [/Mudar a ficha do atendente/, /informal e direto/],
    agiu: (b) => b.atendenteDoRobo().ficha?.tom === "informal e direto",
  },
  {
    ferramenta: "wa_sala",
    args: { grupo: GRUPO, autorizados: [ANA] },
    corpo: [/Criar uma sala de pedidos/, /Palavra de chamada/],
    agiu: (b) => (b.atendenteDoRobo().salas ?? []).some((s) => s.grupo === GRUPO),
  },
];

describe("0.27.0, ticket 04: as configurações pedem o \"sim\" no formulário do app", () => {
  for (const caso of CASOS) {
    it(`${caso.ferramenta} ${JSON.stringify(caso.args)}: abre o formulário com o conteúdo certo; recusar não faz nada; aceitar faz, uma vez`, async () => {
      const { m, banco } = await cenario();
      caso.antes?.(banco);
      assert.equal(caso.agiu(banco), false, "antes de tudo, nada feito");

      const recusa = await cliente(m, () => ({ acao: "recusar" }));
      const r1 = await chamarCru(recusa.c, caso.ferramenta, caso.args);
      assert.equal(r1.isError, undefined, textoDe(r1));
      assert.equal(r1.structuredContent?.estado, "recusado");
      assert.match(textoDe(r1), /Nada foi enviado/);
      assert.equal(caso.agiu(banco), false, "recusar não faz nada");
      assert.equal(recusa.formularios.length, 1, "um formulário");
      const f = recusa.formularios[0]!;
      for (const re of caso.corpo) assert.match(f.message, re);
      // 0.31.0, ticket 03: sem a linha "Vale por N minutos. Recusar ou fechar não faz nada." e sem id cru.
      assert.doesNotMatch(f.message, /Vale por|Recusar ou fechar/);
      assert.doesNotMatch(f.message, /\b[cg]_[0-9a-f]{12}\b/);
      assert.deepEqual(Object.keys(f.requestedSchema.properties), ["confirmo"], "uma caixa de confirmação");
      assert.equal(f.requestedSchema.properties.confirmo!.default, true, "aceitar já confirma (não é ação sem volta)");

      const aceite = await cliente(m, () => ({ acao: "aceitar" }));
      const r2 = await chamarCru(aceite.c, caso.ferramenta, caso.args);
      assert.equal(r2.isError, undefined, textoDe(r2));
      assert.equal(r2.structuredContent?.estado, "feito");
      assert.equal(r2.structuredContent?.confirmacao, "formulario");
      assert.ok(caso.agiu(banco), "o aceite fez");
      assert.equal(m.ctx.pedidos.situacao(String(r2.structuredContent?.pedido)).estado, "usado");
    });
  }

  it("wa_desconectar: \"NÃO TEM VOLTA\" e a lista do que é apagado; a caixa começa desmarcada; aceitar sem marcar não apaga nada", async () => {
    const { m } = await cenario();
    const { sessao } = await m.ctx.nucleo();
    const sem = await cliente(m, () => ({ acao: "aceitar" }));
    const r1 = await chamarCru(sem.c, "wa_desconectar", {});
    assert.equal(r1.isError, true, textoDe(r1));
    assert.match(textoDe(r1), /sem marcar/);
    assert.ok(await sessao.pareada(), "nada foi apagado");
    const f = sem.formularios[0]!;
    assert.match(f.message, /^NÃO TEM VOLTA\./);
    assert.match(f.message, /Apaga a sessão, 1 conversa\(s\) e 1 grupo\(s\) guardados, a lista de grupos escolhidos e a lista "nunca ler"/);
    assert.match(f.message, /Para usar de novo, será preciso parear/);
    assert.equal(f.requestedSchema.properties.confirmo!.default, false);
    assert.match(String(f.requestedSchema.properties.confirmo!.title), /não tem volta/);

    const com = await cliente(m, () => ({ acao: "aceitar", conteudo: { confirmo: true } }));
    const r2 = await chamarCru(com.c, "wa_desconectar", {});
    assert.equal(r2.isError, undefined, textoDe(r2));
    assert.equal((r2.structuredContent?.resultado as Record<string, unknown>).desconectado, true);
    assert.equal(await sessao.pareada(), false, "a sessão foi apagada");
  });

  it("wa_robo: o aceite do acesso total só é gravado pela resposta do dono no formulário", async () => {
    const { m, banco } = await cenario();
    const fechado = await cliente(m, () => ({ acao: "fechar" }));
    const r = await chamarCru(fechado.c, "wa_robo", { ligar: true });
    assert.equal(r.structuredContent?.estado, "fechado");
    assert.equal(banco.config().acesso_total_aceito, undefined);
    assert.equal(banco.roboLigado(), false);
    // 0.31.0: não existe mais confirmação por código (o wa_confirmar saiu com a tela).
    const pedido = String(r.structuredContent?.pedido);
    await assert.rejects(chamarCru(fechado.c, "wa_confirmar", { id: pedido, codigo: "0".repeat(32) }), /not found/);
    assert.equal(banco.config().acesso_total_aceito, undefined);
  });

  it("o que agia direto continua direto: tirar grupo, bloquear conversa, desligar o robô, voltar o grupo a insight, desmarcar no atendente, tirar da sala", async () => {
    const { m, banco } = await cenario();
    banco.definirRobo(true, Date.now());
    banco.mudarAtendenteDoRobo((d) => {
      d.conversas.push({ chave: pn(ANA), desde: Date.now(), modo: "rascunho" });
      d.salas = [{ grupo: GRUPO, autorizados: [ANA], chamada: "Claude", desde: Date.now() }];
    });
    const { c, formularios } = await cliente(m, () => ({ acao: "recusar" }));
    const diretos: Array<[string, Record<string, unknown>, () => boolean]> = [
      ["wa_sala", { grupo: GRUPO, tirar: [ANA] }, () => banco.atendenteDoRobo().salas![0]!.autorizados.length === 0],
      ["wa_atender", { conversa: ANA, desmarcar: true }, () => banco.atendenteDoRobo().conversas.length === 0],
      ["wa_modo_do_grupo", { grupo: GRUPO, modo: "insight" }, () => modoDoGrupo(banco, GRUPO).modo === "insight"],
      ["wa_robo", { ligar: false }, () => !banco.roboLigado()],
      ["wa_bloquear_conversas", { bloquear: [ANA] }, () => banco.estaBloqueado(pn(ANA))],
      ["wa_escolher_grupos", { remover: [GRUPO] }, () => !banco.grupoPermitido(GRUPO)],
    ];
    for (const [ferramenta, args, feito] of diretos) {
      const r = await chamarCru(c, ferramenta, args);
      assert.equal(r.isError, undefined, `${ferramenta}: ${textoDe(r)}`);
      assert.ok(feito(), `${ferramenta} agiu na hora`);
    }
    assert.equal(formularios.length, 0, "nenhum formulário");
  });

  it("tirar e incluir na mesma chamada: tirar vale na hora e o resultado do formulário conta o que já foi feito", async () => {
    const { m, banco } = await cenario();
    const { c } = await cliente(m, () => ({ acao: "recusar" }));
    const r = await chamarCru(c, "wa_escolher_grupos", { adicionar: [OUTRO_GRUPO], remover: [GRUPO] });
    assert.equal(r.structuredContent?.estado, "recusado");
    assert.equal(banco.grupoPermitido(GRUPO), false, "tirar valeu na hora");
    assert.equal(banco.grupoPermitido(OUTRO_GRUPO), false, "incluir foi recusado");
    assert.ok(Array.isArray(r.structuredContent?.removidos), JSON.stringify(r.structuredContent));
  });
});

describe("0.27.0, ticket 04: app sem formulário = Bloqueado (0.31.0: o cartão saiu, também do pareamento)", () => {
  it("as 18 ações da spec e o pareamento (0.31.0); nenhuma anuncia cartão", async () => {
    assert.deepEqual([...FERRAMENTAS_COM_FORMULARIO].sort(), [
      "wa_agendar", "wa_apagar", "wa_atender", "wa_bloquear_conversas", "wa_desconectar", "wa_editar", "wa_enquete", "wa_enviar_arquivo", "wa_envio",
      "wa_escolher_grupos", "wa_ficha", "wa_iniciar_conversa", "wa_modo_do_grupo", "wa_parear", "wa_responder", "wa_responder_lote", "wa_robo", "wa_sala", "wa_transcrever",
    ]);
    const { m } = await cenario();
    const { c } = await cliente(m, () => ({ acao: "recusar" }));
    const { tools } = await c.listTools();
    for (const t of tools) {
      if (FERRAMENTAS_COM_FORMULARIO.has(t.name)) assert.equal((t._meta as { ui?: unknown } | undefined)?.ui, undefined, `${t.name} não anuncia o cartão`);
    }
    assert.equal((tools.find((t) => t.name === "wa_parear")!._meta as { ui?: unknown } | undefined)?.ui, undefined, "0.31.0: o pareamento também não");
  });

  it("app com cartão e sem formulário: Bloqueado nas dez ações, e nada acontece", async () => {
    for (const caso of [...CASOS, { ferramenta: "wa_desconectar", args: {}, corpo: [], agiu: () => false } as Caso]) {
      const { m, banco } = await cenario();
      const { c, formularios } = await cliente(m, () => ({ acao: "aceitar" }), { comFormulario: false, comTela: true });
      caso.antes?.(banco);
      const r = await chamarCru(c, caso.ferramenta, caso.args);
      assert.equal(r.isError, true, `${caso.ferramenta}: ${textoDe(r)}`);
      assert.equal(r.structuredContent?.erro, MENSAGEM_BLOQUEADO, caso.ferramenta);
      assert.equal(caso.agiu(banco), false, `${caso.ferramenta}: nada feito`);
      assert.equal(formularios.length, 0);
    }
    assert.match(MENSAGEM_BLOQUEADO, /^Bloqueado: .*formulário.*Claude Desktop \(aba Code\)/);
    assert.doesNotMatch(MENSAGEM_BLOQUEADO, /cartão/);
  });
});
