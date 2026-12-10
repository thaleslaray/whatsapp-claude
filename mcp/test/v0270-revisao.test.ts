// 0.27.0, ticket 06: correções da revisão (`.scratch/robo-0.27/revisao-06.md`).
// - M1: chamada de um turno do robô (com token, pelo canal) nunca abre nem responde formulário, mesmo que o cliente do
//   turno declare formulário (o `claude -p` declara, e um gancho "Elicitation" das configurações poderia responder).
// - M2: o que a mesma chamada já fez direto (o que não foi achado, o que já estava) chega ao Claude também quando nada foi
//   tirado antes, e também quando o envio do formulário falha.
// - P: o transporte das tarefas só mexe na resposta de tarefa criada; o número inteiro de uma conversa nova não aparece
//   nas respostas "recusado" e "fechado".

import assert from "node:assert/strict";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import type { JSONRPCMessage } from "@modelcontextprotocol/server";
import { Pedidos, type Previa } from "../src/confirmacao.ts";
import { MENSAGEM_BLOQUEADO, responderFormulario } from "../src/escrita.ts";
import { RegistroAcoes } from "../src/registro-acoes.ts";
import { paraOFio } from "../src/tarefas.ts";
import { ANA, assentar, chamarCru, conectar, conectarCliente, GRUPO, montar, OUTRO_GRUPO, pn, textoDe, type Montagem, type OpcoesCliente } from "./ajuda.ts";
import { msg, type SocketFalso } from "./socket-falso.ts";

type Cliente = Awaited<ReturnType<typeof conectarCliente>>["cliente"];

const montagens: Montagem[] = [];
const fechamentos: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const f of fechamentos.splice(0).reverse()) await f();
  for (const mm of montagens.splice(0).reverse()) await mm.fechar();
});

/** Um token de turno no formato certo, de um turno que não está rodando (velho, ou de um turno fechado). */
const TOKEN = "0123456789abcdef0123456789abcdef";
const NOVO = "5531999990000";

const envios = (s: SocketFalso) => s.chamadas.filter((c) => c.metodo === "sendMessage");

async function cenario() {
  const m = await montar();
  montagens.push(m);
  const s = await conectar(m, {
    grupos: {
      [GRUPO]: { id: GRUPO, subject: "Família", size: 5, participants: [] },
      [OUTRO_GRUPO]: { id: OUTRO_GRUPO, subject: "Condomínio", size: 40, participants: [] },
    },
  });
  const { banco } = await m.ctx.nucleo();
  banco.permitirGrupo(GRUPO);
  banco.definirEnvio(true);
  s.mensagens([msg({ jid: pn(ANA), id: "A1", texto: "Que horas você chega?", nome: "Ana Paula", ts: Date.now() - 60_000 })]);
  await assentar(m);
  return { m, s, banco };
}

async function cliente(m: Montagem, opcoes: OpcoesCliente = {}): Promise<Cliente> {
  const c = await conectarCliente(m.ctx, { comFormulario: true, ...opcoes });
  fechamentos.push(c.fechar);
  return c.cliente;
}

/** Uma chamada crua de tools/call no protocolo de 2026 (o teste no papel do app). */
async function chamadaCrua(c: Cliente, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  return (await (c as unknown as { request(r: unknown, o?: unknown): Promise<Record<string, unknown>> }).request({ method: "tools/call", params }, { allowInputRequired: true })) as Record<string, unknown>;
}
const aceitar = (conteudo: Record<string, unknown>) => ({ confirmar: { action: "accept", content: conteudo } });

describe("M1: turno do robô nunca abre nem responde formulário", () => {
  it("pelo canal, com token de turno e cliente que declara formulário: Bloqueado, nenhum pedido criado, nada vai", async () => {
    const { m, s } = await cenario();
    const executar = m.ctx.ferramentas.get("wa_responder")!.executar;
    const r = await executar({ conversa: ANA, texto: "Chego às 8" }, { temTela: false, viaCanal: true, temFormulario: true, tokenDoTurno: TOKEN });
    assert.equal(r.isError, true, JSON.stringify(r));
    assert.equal((r as { resultType?: unknown }).resultType, undefined, "não é formulário");
    assert.equal(textoDe(r as never), MENSAGEM_BLOQUEADO);
    assert.equal(envios(s).length, 0);
  });

  it("a volta de um formulário que chega com token de turno é recusada; o pedido do dono continua e só a volta do dono envia", async () => {
    const { m, s } = await cenario();
    const c = await cliente(m, { moderno: true, manual: true });
    const args = { conversa: ANA, texto: "Chego às 8" };
    const primeira = await chamadaCrua(c, { name: "wa_responder", arguments: args });
    assert.equal(primeira.resultType, "input_required");
    const estado = String(primeira.requestState);
    const id = /^wa1\.([0-9a-f]{8})\./.exec(estado)![1]!;

    const executar = m.ctx.ferramentas.get("wa_responder")!.executar;
    const doTurno = await executar(args, {
      temTela: false,
      viaCanal: true,
      temFormulario: true,
      tokenDoTurno: TOKEN,
      formulario: { estado, respostas: aceitar({ texto: "Chego às 8" }) },
    });
    assert.equal(doTurno.isError, true, JSON.stringify(doTurno));
    assert.match(textoDe(doTurno as never), /turno do robô/);
    assert.equal(envios(s).length, 0, "nada foi enviado pela volta do turno");
    assert.equal(m.ctx.pedidos.situacao(id).estado, "pendente", "a volta do turno não mexe no pedido do dono");

    const doDono = await chamadaCrua(c, { name: "wa_responder", arguments: args, requestState: estado, inputResponses: aceitar({ texto: "Chego às 8" }) });
    assert.equal(doDono.isError, undefined, JSON.stringify(doDono));
    assert.equal(envios(s).length, 1);
  });
});

describe("M2: o que a mesma chamada já fez direto chega ao Claude no formulário", () => {
  it("wa_escolher_grupos só com `adicionar`: o grupo que não foi achado volta na resposta do formulário", async () => {
    const { m } = await cenario();
    const c = await cliente(m, { aoFormulario: () => ({ acao: "recusar" }) });
    const r = await chamarCru(c, "wa_escolher_grupos", { adicionar: [OUTRO_GRUPO, "Grupo Que Não Existe"] });
    assert.equal(r.structuredContent?.estado, "recusado", textoDe(r));
    const naoAchados = r.structuredContent?.nao_achados as Array<Record<string, unknown>> | undefined;
    assert.ok(Array.isArray(naoAchados) && naoAchados.length === 1, JSON.stringify(r.structuredContent));
    assert.equal(naoAchados[0]!.lista, "adicionar");
  });

  it("wa_bloquear_conversas só com `liberar`: quem não foi achado volta na resposta do formulário", async () => {
    const { m, banco } = await cenario();
    banco.bloquear(pn(ANA));
    const c = await cliente(m, { aoFormulario: () => ({ acao: "fechar" }) });
    const r = await chamarCru(c, "wa_bloquear_conversas", { liberar: [ANA, "Fulano Que Não Existe"] });
    assert.equal(r.structuredContent?.estado, "fechado", textoDe(r));
    const naoAchadas = r.structuredContent?.nao_achadas as Array<Record<string, unknown>> | undefined;
    assert.ok(Array.isArray(naoAchadas) && naoAchadas.length === 1, JSON.stringify(r.structuredContent));
    assert.equal(banco.estaBloqueado(pn(ANA)), true, "fechar não liberou");
  });

  it("o envio do formulário falha: a resposta é um erro claro e ainda conta o que já foi feito antes", async () => {
    const pedidos = new Pedidos(new RegistroAcoes(join("/nao/existe", "acoes.jsonl"), () => {}));
    const previa: Previa = { tipo: "listas", titulo: "Passar a ler um grupo do WhatsApp", alvo: "este computador", botao: "Passar a ler" };
    const argumentos = "a".repeat(64);
    const { estadoDoFormulario } = pedidos.criar(
      "wa_escolher_grupos",
      { adicionar: ["x"] },
      previa,
      async () => {
        throw new Error("O disco não deixou gravar. Nada mudou.");
      },
      undefined,
      { formulario: { argumentos }, feitoAntes: { removidos: [{ id: "g_000000000001", mensagens_apagadas: 3 }] } },
    );
    const r = await responderFormulario(pedidos, "wa_escolher_grupos", { argumentos }, { estado: estadoDoFormulario!, respostas: aceitar({ confirmo: true }) });
    const sc = r.structuredContent as Record<string, unknown> | undefined;
    assert.equal(r.isError, true, JSON.stringify(r));
    assert.match(String(sc?.erro), /O disco não deixou gravar/);
    assert.ok(Array.isArray(sc?.removidos), JSON.stringify(sc));
  });
});

describe("P: provas da revisão", () => {
  it("o transporte das tarefas só tira o `content` da resposta de tarefa criada; o resto passa como veio", () => {
    const tarefa = { jsonrpc: "2.0", id: 1, result: { resultType: "task", content: [], task: { taskId: "t" }, taskId: "t" } } as unknown as JSONRPCMessage;
    assert.deepEqual(paraOFio(tarefa), { jsonrpc: "2.0", id: 1, result: { resultType: "task", task: { taskId: "t" }, taskId: "t" } });
    const outras = [
      { jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "oi" }], structuredContent: { a: 1 } } },
      { jsonrpc: "2.0", id: 3, result: { resultType: "complete", taskId: "t", result: { content: [{ type: "text", text: "pronto" }] } } },
      { jsonrpc: "2.0", id: 4, result: { resultType: "input_required", requestState: "wa1.x", inputRequests: {} } },
      { jsonrpc: "2.0", id: 5, method: "elicitation/create", params: { message: "m", resultType: "task", content: [] } },
      { jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } },
      { jsonrpc: "2.0", id: 6, error: { code: -32602, message: "Tarefa desconhecida" } },
    ] as unknown as JSONRPCMessage[];
    for (const m of outras) assert.equal(paraOFio(m), m, JSON.stringify(m));
  });

  it("wa_iniciar_conversa recusado ou fechado: o número inteiro fica só no formulário, nunca no que o Claude lê", async () => {
    for (const acao of ["recusar", "fechar"] as const) {
      const { m, s } = await cenario();
      const mensagens: string[] = [];
      const c = await cliente(m, {
        aoFormulario: (f) => {
          mensagens.push(f.message);
          return { acao };
        },
      });
      const r = await chamarCru(c, "wa_iniciar_conversa", { numero: "+55 (31) 99999-0000", texto: "Oi" });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.match(mensagens[0]!, new RegExp(`CONVERSA NOVA com \\+${NOVO}`), "o dono vê o número no formulário");
      assert.ok(!JSON.stringify(r).includes(NOVO), `${acao}: o resultado não traz o número inteiro`);
      assert.ok(!JSON.stringify(r).includes("99999-0000"), `${acao}: nem formatado`);
      assert.equal(envios(s).length, 0);
    }
  });
});
