// 0.30.0, ticket 04: nas conversas individuais, o wa_listar_conversas marca o provável automático (`provavel_automatico` e
// `motivo_automatico`: número de empresa, encerramento de atendimento de robô, confirmação automática, propaganda) e, com
// `esperando_resposta: true`, tira essas conversas da lista principal para o bloco `automaticas` (com a contagem e o motivo).
// `incluir_automaticas: true` as traz de volta. Pessoa de verdade continua na lista: na dúvida, fica.
// Os casos reais de 05/12 viram testes com dados falsos (números e nomes inventados, textos parecidos).
// Seams: a ferramenta MCP wa_listar_conversas (banco montado com mensagens) e a função pura `numeroDeEmpresa`.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { type Banco, type MensagemGuardada, PRIORIDADE } from "../src/banco.ts";
import { numeroDeEmpresa } from "../src/automaticas.ts";
import { textoDaCaixaDoDia } from "../src/roteiros.ts";
import { chamar, conectarCliente, montar, pn, type Montagem } from "./ajuda.ts";

type Cliente = Awaited<ReturnType<typeof conectarCliente>>["cliente"];
type Obj = Record<string, unknown>;
let m: Montagem | undefined;
let fecharCliente: (() => Promise<void>) | undefined;
afterEach(async () => {
  await fecharCliente?.();
  fecharCliente = undefined;
  await m?.fechar();
  m = undefined;
});

const BASE = Date.now() - 3_600_000;
const MIN = 60_000;
let seq = 0;
function rec(texto: string, o: Partial<MensagemGuardada> = {}): MensagemGuardada {
  seq++;
  return { id: `M${seq}`, ts: BASE + seq * MIN, de_mim: false, tipo: "texto", texto, ...o };
}
const meu = (texto: string): MensagemGuardada => rec(texto, { de_mim: true });

// Atendimento automático (números de empresa, inventados, com os prefixos do caso real).
const EMPRESA_3004 = "551130040001";
const EMPRESA_4004 = "551140040002";
const ENCERRA = "Vou encerrar nossa conversa por aqui. Sempre que precisar, é só me procurar! 😉";
// Encerramento de robô num celular comum, sem nome.
const ROBO_CELULAR = "5511955550010";
// Confirmação automática, sem nome.
const CONFIRMA = "5511955550001";
// Propaganda: nome público, texto longo promocional com 🎁.
const PROPAGANDA = "5511955550002";
const TEXTO_PROPAGANDA =
  "Ei, tenho um presente especial pra você! 🎁 No app da Farmácia Exemplo você faz desde a prescrição até a entrega em casa, com condições especiais para clientes. Aproveite, é só baixar o app e usar o cupom BEMVINDO.";
// Convite comercial de loja: imagem com legenda, nome público.
const LOJA = "5511955550003";
const TEXTO_LOJA = "Oi, pensei em você e queria te fazer um convite especial! Entre os dias 30/11 e 02/12, teremos uma apresentação na loja.";
// Pessoas de verdade.
const SUPORTE = "5511955550004";
const GRAVACOES = "5511955550005";
const AVISA = "5511955550006";
const INTERESSANTE = "5511955550007";

async function cenario(): Promise<{ c: Cliente; banco: Banco }> {
  m = await montar();
  const { banco } = await m.ctx.nucleo();
  banco.gravarMensagens(pn(EMPRESA_3004), [meu("oi, preciso da segunda via"), rec(ENCERRA)]);
  banco.gravarMensagens(pn(EMPRESA_4004), [meu("quero falar com atendente"), rec(ENCERRA)]);
  banco.gravarMensagens(pn(ROBO_CELULAR), [meu("ok, obrigado"), rec("Atendimento encerrado por inatividade. Sempre que precisar, é só chamar!")]);
  banco.gravarMensagens(pn(CONFIRMA), [rec("Obrigado, o seu agendamento está confirmado. Até breve.")]);
  banco.gravarMensagens(pn(PROPAGANDA), [rec(TEXTO_PROPAGANDA)]);
  banco.definirNome(pn(PROPAGANDA), "Farmácia Exemplo", PRIORIDADE.publico, "publico");
  banco.gravarMensagens(pn(LOJA), [rec(TEXTO_LOJA, { tipo: "imagem", midia: { baixavel: false } })]);
  banco.definirNome(pn(LOJA), "Moda Exemplo", PRIORIDADE.publico, "publico");
  banco.gravarMensagens(pn(SUPORTE), [rec("Esse é o contato do suporte da escola?")]);
  banco.gravarMensagens(pn(GRAVACOES), [rec("Eu estava tentando ver as gravações do curso e aparece isto.")]);
  banco.gravarMensagens(pn(AVISA), [meu("posso fazer na terça"), rec("me avisa quando quiser fazer")]);
  banco.definirNome(pn(AVISA), "Paula Teste", PRIORIDADE.contato, "agenda_do_whatsapp");
  banco.gravarMensagens(pn(INTERESSANTE), [rec("Isso é interessante para você")]);
  banco.definirNome(pn(INTERESSANTE), "Rui Público", PRIORIDADE.publico, "publico");
  const { cliente, fechar } = await conectarCliente(m.ctx);
  fecharCliente = fechar;
  return { c: cliente, banco };
}

const listar = (c: Cliente, args: Obj = {}) => chamar(c, "wa_listar_conversas", args);
const conversas = (r: Obj) => r.conversas as Obj[];
const AUTOMATICOS: Record<string, string> = {
  [EMPRESA_3004]: "numero_de_empresa",
  [EMPRESA_4004]: "numero_de_empresa",
  [ROBO_CELULAR]: "encerramento_automatico",
  [CONFIRMA]: "confirmacao_automatica",
  [PROPAGANDA]: "propaganda",
  [LOJA]: "propaganda",
};
const PESSOAS = [SUPORTE, GRAVACOES, AVISA, INTERESSANTE];
const ids = (banco: Banco, numeros: string[]) => numeros.map((n) => banco.idPublico(pn(n))).sort();

describe("0.30.0: provável automático nas conversas individuais", () => {
  it("cada conversa automática ganha provavel_automatico e o motivo; as pessoas de verdade, não", async () => {
    const { c, banco } = await cenario();
    const r = await listar(c);
    const por = (n: string) => conversas(r).find((x) => x.id === banco.idPublico(pn(n)))!;
    for (const [numero, motivo] of Object.entries(AUTOMATICOS)) {
      assert.equal(por(numero).provavel_automatico, true, numero);
      assert.equal(por(numero).motivo_automatico, motivo, numero);
    }
    for (const numero of PESSOAS) {
      assert.equal(por(numero).provavel_automatico, undefined, numero);
      assert.equal(por(numero).motivo_automatico, undefined, numero);
    }
    assert.equal(r.total, 10, "sem esperando_resposta, nada sai da lista");
    assert.equal(r.automaticas, undefined);
  });

  it("esperando_resposta: as automáticas vão para o bloco à parte, com contagem e motivo; as 4 pessoas ficam", async () => {
    const { c, banco } = await cenario();
    const r = await listar(c, { esperando_resposta: true });
    assert.deepEqual(conversas(r).map((x) => x.id).sort(), ids(banco, PESSOAS));
    assert.equal(r.total, 4, "total conta a lista principal");
    assert.equal(r.automaticas_a_parte, 6);
    const bloco = r.automaticas as Obj[];
    assert.deepEqual(bloco.map((x) => x.id).sort(), ids(banco, Object.keys(AUTOMATICOS)));
    for (const x of bloco) {
      const numero = Object.keys(AUTOMATICOS).find((n) => banco.idPublico(pn(n)) === x.id)!;
      assert.equal(x.motivo_automatico, AUTOMATICOS[numero]);
      assert.ok("esperando_resposta_desde" in x);
    }
    assert.match(String(r.para_o_claude), /6 prováveis automáticas/);
    assert.match(String(r.para_o_claude), /incluir_automaticas/);
  });

  it("incluir_automaticas: true traz de volta para a lista, marcadas; sem bloco", async () => {
    const { c, banco } = await cenario();
    const r = await listar(c, { esperando_resposta: true, incluir_automaticas: true });
    assert.deepEqual(conversas(r).map((x) => x.id).sort(), ids(banco, [...PESSOAS, ...Object.keys(AUTOMATICOS)]).sort());
    assert.equal(r.total, 10);
    assert.equal(r.automaticas, undefined);
    assert.equal(r.automaticas_a_parte, undefined);
    assert.equal(conversas(r).find((x) => x.id === banco.idPublico(pn(CONFIRMA)))!.motivo_automatico, "confirmacao_automatica");
  });

  it("o bloco vem só na primeira página; a contagem, em todas", async () => {
    const { c } = await cenario();
    const p1 = await listar(c, { esperando_resposta: true, limite: 2 });
    assert.equal(conversas(p1).length, 2);
    assert.equal((p1.automaticas as Obj[]).length, 6);
    const p2 = await listar(c, { esperando_resposta: true, limite: 2, cursor: String(p1.proximo) });
    assert.equal(conversas(p2).length, 2);
    assert.equal(p2.automaticas, undefined);
    assert.equal(p2.automaticas_a_parte, 6);
    assert.equal(p2.proximo, null);
  });

  it("na dúvida, fica: contato da agenda com propaganda, um sinal só de propaganda, confirmação com pergunta", async () => {
    m = await montar();
    const { banco } = await m.ctx.nucleo();
    const AGENDA = "5511955550020";
    const UM_SINAL = "5511955550021";
    const PERGUNTA = "5511955550022";
    const ENCAMINHOU = "5511955550023";
    const ANIVERSARIO = "5511955550024";
    banco.gravarMensagens(pn(AGENDA), [rec(TEXTO_PROPAGANDA)]);
    banco.definirNome(pn(AGENDA), "Tia Teste", PRIORIDADE.contato, "agenda_do_whatsapp");
    banco.gravarMensagens(pn(UM_SINAL), [rec("Oi, pensei em você! Vamos tomar um café essa semana?")]);
    banco.gravarMensagens(pn(PERGUNTA), [rec("Seu agendamento está confirmado? Preciso saber até amanhã")]);
    banco.gravarMensagens(pn(ENCAMINHOU), [meu("me manda o link"), rec("olha a promoção que te falei: https://exemplo.com.br")]);
    banco.definirNome(pn(ENCAMINHOU), "Gil Público", PRIORIDADE.publico, "publico");
    // O mesmo começo do convite da loja, mas só texto e de uma pessoa: 2 marcas, não 3.
    banco.gravarMensagens(pn(ANIVERSARIO), [rec("Oi, pensei em você e queria te fazer um convite especial pro meu aniversário no sábado!")]);
    const { cliente, fechar } = await conectarCliente(m.ctx);
    fecharCliente = fechar;
    const r = await listar(cliente, { esperando_resposta: true });
    assert.deepEqual(conversas(r).map((x) => x.id).sort(), ids(banco, [AGENDA, UM_SINAL, PERGUNTA, ENCAMINHOU, ANIVERSARIO]));
    for (const x of conversas(r)) assert.equal(x.provavel_automatico, undefined, String(x.id));
    assert.equal(r.automaticas, undefined, "sem automáticas, sem bloco");
    assert.equal(r.automaticas_a_parte, undefined);
  });

  it("propaganda de empresa verificada conta mesmo depois de o dono ter escrito; de nome público com quem o dono falou, não", async () => {
    m = await montar();
    const { banco } = await m.ctx.nucleo();
    const VERIFICADA = "5511955550040";
    const CONHECIDO = "5511955550041";
    banco.gravarMensagens(pn(VERIFICADA), [meu("quero o meu pedido"), rec(TEXTO_LOJA)]);
    banco.definirNome(pn(VERIFICADA), "Loja Verificada", PRIORIDADE.conversa, "empresa");
    banco.gravarMensagens(pn(CONHECIDO), [meu("e aí, vai ter evento?"), rec(TEXTO_LOJA)]);
    banco.definirNome(pn(CONHECIDO), "Bia Pública", PRIORIDADE.publico, "publico");
    const { cliente, fechar } = await conectarCliente(m.ctx);
    fecharCliente = fechar;
    const r = await listar(cliente);
    const por = (n: string) => conversas(r).find((x) => x.id === banco.idPublico(pn(n)))!;
    assert.equal(por(VERIFICADA).motivo_automatico, "propaganda");
    assert.equal(por(CONHECIDO).provavel_automatico, undefined);
  });

  it("número de empresa conta mesmo com a última mensagem do dono; o texto da pessoa só conta se for a última", async () => {
    m = await montar();
    const { banco } = await m.ctx.nucleo();
    const RESPONDIDA = "5511955550030";
    banco.gravarMensagens(pn(EMPRESA_3004), [rec(ENCERRA), meu("obrigado")]);
    banco.gravarMensagens(pn(RESPONDIDA), [rec(ENCERRA), meu("valeu")]);
    const { cliente, fechar } = await conectarCliente(m.ctx);
    fecharCliente = fechar;
    const r = await listar(cliente);
    const por = (n: string) => conversas(r).find((x) => x.id === banco.idPublico(pn(n)))!;
    assert.equal(por(EMPRESA_3004).motivo_automatico, "numero_de_empresa");
    assert.equal(por(RESPONDIDA).provavel_automatico, undefined);
  });

  it("todas no bloco: a lista principal vazia explica que só sobraram automáticas", async () => {
    m = await montar();
    const { banco } = await m.ctx.nucleo();
    banco.gravarMensagens(pn(CONFIRMA), [rec("Obrigado, o seu agendamento está confirmado. Até breve.")]);
    const { cliente, fechar } = await conectarCliente(m.ctx);
    fecharCliente = fechar;
    const r = await listar(cliente, { esperando_resposta: true });
    assert.deepEqual(conversas(r), []);
    assert.equal(r.total, 0);
    assert.equal(r.automaticas_a_parte, 1);
    assert.match(String(r.para_o_claude), /1 provável automática/);
  });
});

describe("0.30.0: número de empresa (função pura)", () => {
  it("prefixos 3003, 3004, 4003, 4004 (com ou sem DDD), 0800 e 0300, em E.164 sem o +", () => {
    for (const n of ["551130040001", "551140040002", "552130030000", "554140030000", "5530040000", "5540041234", "558001234567", "55800123456", "553001234567", "5508001234567"]) {
      assert.equal(numeroDeEmpresa(n), true, n);
    }
  });

  it("celular, fixo comum, número de outro país e sem número não são", () => {
    for (const n of [undefined, "", "5511955550001", "551132104004", "551130051234", "5511940041234", "13004000000", "4930040000", "551180012345"]) {
      assert.equal(numeroDeEmpresa(n), false, String(n));
    }
  });
});

describe("0.30.0: a descrição e o roteiro citam as automáticas", () => {
  it("a descrição do wa_listar_conversas explica o bloco e o filtro; a caixa do dia manda dizer quantas ficaram de fora", async () => {
    m = await montar({ pareada: false });
    const { cliente, fechar } = await conectarCliente(m.ctx);
    fecharCliente = fechar;
    const ferramenta = (await cliente.listTools()).tools.find((t) => t.name === "wa_listar_conversas")!;
    for (const t of ["provavel_automatico", "motivo_automatico", "automaticas", "automaticas_a_parte", "incluir_automaticas"]) assert.ok(String(ferramenta.description).includes(t), t);
    assert.ok("incluir_automaticas" in (ferramenta.inputSchema.properties ?? {}));
    assert.match(textoDaCaixaDoDia(24), /`automaticas`.*deixei de fora/);
  });
});
