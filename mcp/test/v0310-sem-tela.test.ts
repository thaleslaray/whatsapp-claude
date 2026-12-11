// 0.31.0, ticket 01: a última tela (MCP App, o QR do pareamento) sai do produto, e o pareamento passa a ser só por
// código, pelo formulário do app, como as outras ações. Aqui:
// - nada de tela: nenhum recurso `ui://`, nenhuma ferramenta anuncia cartão, as ferramentas que só a tela chamava não
//   existem, e o pacote não leva a biblioteca de telas, a de QR nem a geração do bundle;
// - as duas peças da pasta da tela que o servidor usa (o resumo do destinatário; o número do pareamento) com os testes
//   de antes, agora no código do servidor;
// - o wa_parear pelo formulário: número do argumento ou do campo, o código na resposta, sem formulário a regra das outras
//   ações, o pareamento em andamento e a cópia da aba Code com a conexão na cópia do Desktop.
// Socket falso: nada conecta ao WhatsApp; o código de pareamento é uma string de teste.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "node:test";
import { destinatario } from "../src/edicao.ts";
import { FERRAMENTAS_COM_FORMULARIO, MENSAGEM_BLOQUEADO } from "../src/escrita.ts";
import { INSTRUCOES } from "../src/servidor.ts";
import { ERRO_DO_NUMERO, numeroDoPareamento } from "../src/pareamento.ts";
import { VERSAO_SERVIDOR } from "../src/versao.ts";
import { chamarCru, clicar, conectarCliente, ehFormularioDoApp, formularioDe, montar, pedidoDa, responderAoFormulario, textoDe, type Montagem } from "./ajuda.ts";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const CODIGO = "ABCD1234";
const NUMERO = "5511988887777";
/** As ferramentas que só a tela chamava (ou que só existiam por causa dela). */
const SO_DA_TELA = ["wa_confirmar", "wa_cancelar", "wa_qr", "wa_confirmar_tela", "wa_cancelar_pedido", "wa_estado_pedido_tela", "wa_estado_pareamento_tela"];

type Cliente = Awaited<ReturnType<typeof conectarCliente>>["cliente"];
const montagens: Montagem[] = [];
const fechamentos: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const f of fechamentos.splice(0).reverse()) await f();
  for (const mm of montagens.splice(0).reverse()) await mm.fechar();
});

async function cliente(mm: Montagem, opcoes: Parameters<typeof conectarCliente>[1] = {}): Promise<Cliente> {
  const { cliente: c, fechar } = await conectarCliente(mm.ctx, opcoes);
  fechamentos.push(fechar);
  return c;
}

/** Sem sessão, partida feita: esta cópia é a dona da conexão. */
async function semSessao(opcoes: Parameters<typeof montar>[0] = {}): Promise<Montagem> {
  const mm = await montar({ pareada: false, esperaDoCodigoMs: 2_000, ...opcoes });
  montagens.push(mm);
  await mm.ctx.partida();
  return mm;
}

describe("a tela saiu do produto", () => {
  it("nenhum recurso ui://, nenhuma ferramenta anuncia cartão, e as que só a tela chamava não existem (mesmo com o cliente declarando tela)", async () => {
    const mm = await semSessao();
    const c = await cliente(mm, { comTela: true });
    const ferramentas = (await c.listTools()).tools as Array<{ name: string; _meta?: Record<string, unknown> }>;
    const nomes = ferramentas.map((f) => f.name);
    for (const nome of SO_DA_TELA) assert.ok(!nomes.includes(nome), `${nome} ainda existe`);
    for (const f of ferramentas) {
      assert.equal(f._meta?.ui, undefined, `${f.name} anuncia tela`);
      assert.equal(f._meta?.["ui/resourceUri"], undefined, `${f.name} anuncia tela (chave antiga)`);
    }
    const recursos = (await c.listResources()).resources.map((r) => r.uri);
    assert.ok(!recursos.some((u) => u.startsWith("ui://")), `ainda há tela: ${recursos.join(", ")}`);
    await assert.rejects(c.readResource({ uri: "ui://whatsapp/confirmar.html" }));
    // Chamar uma delas (um app que guardou a lista antiga): não existe.
    await assert.rejects(chamarCru(c, "wa_confirmar", { id: "00000000", codigo: "0".repeat(32) }), /not found/);
    assert.equal(mm.fabrica.sockets.length, 0);
  });

  it("o pacote não leva a tela: sem a biblioteca de telas, a de QR, a pasta ui/ e a geração do bundle", () => {
    const pacote = JSON.parse(readFileSync(join(RAIZ, "package.json"), "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string>; scripts: Record<string, string> };
    for (const dep of ["@modelcontextprotocol/ext-apps", "qrcode", "@types/qrcode"]) {
      assert.equal(pacote.dependencies[dep] ?? pacote.devDependencies[dep], undefined, `${dep} ainda é dependência`);
    }
    assert.ok(!JSON.stringify(pacote.scripts).includes("gerar-ui"), "a geração do bundle ainda está nos scripts");
    assert.equal(existsSync(join(RAIZ, "ui")), false, "a pasta ui/ ainda existe");
    assert.equal(existsSync(join(RAIZ, "scripts", "gerar-ui.mjs")), false);
    assert.equal(existsSync(join(RAIZ, "src", "ui-gerada.ts")), false);
    const fontes = (pasta: string): string[] =>
      readdirSync(pasta, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? fontes(join(pasta, e.name)) : e.name.endsWith(".ts") ? [join(pasta, e.name)] : []));
    for (const arquivo of fontes(join(RAIZ, "src"))) {
      const texto = readFileSync(arquivo, "utf8");
      assert.doesNotMatch(texto, /from "(?:@modelcontextprotocol\/ext-apps[^"]*|qrcode)"/, `${arquivo} importa a tela ou o QR`);
      assert.doesNotMatch(texto, /\/ui\/[a-z]+\.js"/, `${arquivo} importa da pasta ui/`);
    }
  });

  it("a versão do servidor é a do package.json", () => {
    const pacote = JSON.parse(readFileSync(join(RAIZ, "package.json"), "utf8")) as { version: string };
    assert.equal(VERSAO_SERVIDOR, pacote.version);
  });

  it("as instruções do servidor falam só do código: nada de QR, cartão, wa_confirmar ou wa_qr", () => {
    // A única menção ao QR e ao cartão: a frase que diz que eles não existem (para o pedido "mostra o QR").
    assert.match(INSTRUCOES, /Não existe QR nem cartão\./);
    const semAFrase = INSTRUCOES.replace("Não existe QR nem cartão.", "");
    for (const fora of [/\bQR\b/, /cartão/i, /wa_confirmar/, /wa_cancelar\b/, /wa_qr\b/, /_tela\b/]) assert.doesNotMatch(semAFrase, fora);
    assert.match(INSTRUCOES, /Pareamento \(0\.31\.0: só por código, pelo formulário\)/);
    assert.match(INSTRUCOES, /código de 8 letras/);
    assert.match(INSTRUCOES, /Conectar com número de telefone/);
  });
});

describe("as peças da pasta da tela que o servidor usa, agora no servidor (os testes de antes)", () => {
  it("para quem (o resumo do registro)", () => {
    assert.equal(destinatario({ alvo: "+55 11 91234-5678 · c_1", conteudo_de_terceiros: { nome: "Ana" } }), "Ana (+55 11 91234-5678 · c_1)");
    assert.equal(destinatario({ alvo: "este Mac" }), "este Mac");
  });

  it("o número do pareamento, conferido como antes", () => {
    assert.equal(numeroDoPareamento("+55 (11) 99999-8888"), "5511999998888");
    for (const ruim of ["", "123", "55 11 abc", "1234567890123456", undefined]) assert.equal(numeroDoPareamento(ruim), null, String(ruim));
    assert.match(ERRO_DO_NUMERO, /DDI e DDD/);
  });
});

describe("wa_parear pelo formulário, só por código", () => {
  it("o schema só tem `numero` (sem `metodo`); número inválido é recusado antes do formulário, sem nada criado", async () => {
    const mm = await semSessao();
    const c = await cliente(mm);
    const parear = (await c.listTools()).tools.find((t) => t.name === "wa_parear")!;
    assert.deepEqual(Object.keys((parear.inputSchema as { properties: Record<string, unknown> }).properties), ["numero"]);
    assert.equal(parear.title, "Conectar o WhatsApp (código pelo número)");
    assert.doesNotMatch(parear.description!, /\bQR\b|cartão|wa_confirmar/);
    assert.match(parear.description!, /código de 8 letras/);
    assert.equal((await chamarCru(c, "wa_parear", { metodo: "codigo", numero: NUMERO })).isError, true, "`metodo` não existe mais");
    const ruim = await chamarCru(c, "wa_parear", { numero: "123" });
    assert.equal(ruim.isError, true);
    assert.match(textoDe(ruim), /DDI e DDD/);
    assert.equal(mm.fabrica.sockets.length, 0);
  });

  it("o resultado da primeira chamada é só o formulário (nada que confirme fica com o modelo)", async () => {
    const mm = await semSessao();
    const c = await cliente(mm);
    const r = await chamarCru(c, "wa_parear", { numero: NUMERO });
    assert.ok(ehFormularioDoApp(r), JSON.stringify(r));
    assert.deepEqual(Object.keys(r).sort(), ["inputRequests", "requestState", "resultType"]);
  });

  it("sem número no argumento: o dono digita no campo, e vale o número dele; número ruim no campo encerra sem conectar", async () => {
    const mm = await semSessao();
    const c = await cliente(mm);
    const previa = await chamarCru(c, "wa_parear");
    const f = formularioDe(previa);
    assert.equal(f.requestedSchema.properties.numero!.default, undefined, "sem número, o campo vem vazio");
    // Aceitar com o campo vazio: nada conecta, o pedido acaba.
    const vazio = await clicar(c, previa);
    assert.equal(vazio.isError, true);
    assert.match(textoDe(vazio), /DDI e DDD/);
    // O app manda o que o dono digitou: um número que não serve.
    const comRuim = await responderAoFormulario(await chamarCru(c, "wa_parear"), { action: "accept", content: { numero: "12 3" } });
    assert.equal(comRuim.isError, true);
    assert.match(textoDe(comRuim), /DDI e DDD/);
    assert.equal(mm.fabrica.sockets.length, 0, "número ruim no campo não conecta");

    mm.fabrica.pareamento.proximo = CODIGO;
    const bom = await responderAoFormulario(await chamarCru(c, "wa_parear"), { action: "accept", content: { numero: "+55 31 99999-0000" } });
    assert.equal(bom.isError, undefined, textoDe(bom));
    assert.deepEqual(mm.fabrica.pareamento.pedidos, ["5531999990000"]);
    assert.equal((bom.structuredContent!.resultado as Record<string, unknown>).codigo_de_pareamento, CODIGO);
    assert.equal(bom.structuredContent!.editado_pelo_dono, undefined, "o número não é texto editado");
  });

  it("o dono troca o número que veio preenchido: vale o do campo", async () => {
    const mm = await semSessao();
    const c = await cliente(mm);
    mm.fabrica.pareamento.proximo = CODIGO;
    const r = await responderAoFormulario(await chamarCru(c, "wa_parear", { numero: NUMERO }), { action: "accept", content: { numero: "5521987654321" } });
    assert.equal(r.isError, undefined, textoDe(r));
    assert.deepEqual(mm.fabrica.pareamento.pedidos, ["5521987654321"]);
  });

  it("com um pareamento em andamento, wa_parear não abre outro formulário: diz o código que vale", async () => {
    const mm = await semSessao();
    const c = await cliente(mm);
    mm.fabrica.pareamento.proximo = CODIGO;
    assert.equal((await clicar(c, await chamarCru(c, "wa_parear", { numero: NUMERO }))).isError, undefined);
    const de_novo = await chamarCru(c, "wa_parear", { numero: "5521987654321" });
    assert.equal(ehFormularioDoApp(de_novo), false);
    assert.equal(de_novo.isError, undefined, textoDe(de_novo));
    assert.equal(de_novo.structuredContent!.pareamento, "em_andamento");
    assert.equal(de_novo.structuredContent!.codigo_de_pareamento, CODIGO);
    assert.equal(mm.fabrica.sockets.length, 1, "nenhum pareamento novo");
  });

  it("o código que não chega no prazo curto: a resposta manda conferir no wa_estado; o WhatsApp que não devolve o código: erro claro, nada salvo", async () => {
    const mm = await semSessao({ esperaDoCodigoMs: 50 });
    const c = await cliente(mm);
    // Sem `proximo`: o socket não manda QR, o código não chega.
    const r = await clicar(c, await chamarCru(c, "wa_parear", { numero: NUMERO }));
    assert.equal(r.isError, undefined, textoDe(r));
    assert.match(textoDe(r), /o código ainda não chegou\. Chame wa_estado/);
    // Agora o WhatsApp manda o QR e recusa o pedido do código: o pareamento para.
    const s = mm.socket() as ReturnType<Montagem["socket"]> & { requestPairingCode?: (n: string) => Promise<string> };
    s.requestPairingCode = async () => {
      throw new Error("recusado");
    };
    s.qr();
    for (let i = 0; i < 50 && mm.ctx.transporte!.estado().situacao !== "parado"; i++) await new Promise((p) => setTimeout(p, 10));
    const estado = await chamarCru(c, "wa_estado");
    assert.equal(estado.structuredContent!.situacao, "parado");
    assert.match(String(estado.structuredContent!.para_o_claude), /O pareamento parou: O WhatsApp não devolveu o código de pareamento\..*Nada ficou salvo.*wa_parear/);
    assert.doesNotMatch(String(estado.structuredContent!.para_o_claude), /\bQR\b/);
  });

  it("sem formulário no app: wa_parear some da lista e, chamado mesmo assim, responde \"Bloqueado\" sem criar nada", async () => {
    assert.ok(FERRAMENTAS_COM_FORMULARIO.has("wa_parear"));
    const mm = await semSessao();
    const c = await cliente(mm, { comFormulario: false, moderno: false });
    const nomes = (await c.listTools()).tools.map((t) => t.name);
    assert.ok(!nomes.includes("wa_parear"));
    assert.ok(nomes.includes("wa_estado"));
    const r = await chamarCru(c, "wa_parear", { numero: NUMERO });
    assert.equal(r.isError, true);
    assert.equal(textoDe(r), MENSAGEM_BLOQUEADO);
    assert.equal(mm.fabrica.sockets.length, 0);
    const estado = await chamarCru(c, "wa_estado");
    assert.deepEqual(estado.structuredContent!.este_app, { formulario: false, tarefas: false }, "sem `cartao`");
  });
});

describe("pela cópia da aba Code, com a conexão na cópia do Claude Desktop", () => {
  it("a leitora (com formulário) pede o pareamento: o formulário vem da dona, o sim volta a ela e o código chega na resposta; a dona (sem formulário) nem mostra o wa_parear", async () => {
    // A cópia do Claude Desktop: dona da conexão, sem sessão; o cliente dela não declara formulário.
    const dona = await semSessao();
    const doDesktop = await cliente(dona, { comFormulario: false, moderno: false });
    assert.ok(!(await doDesktop.listTools()).tools.some((t) => t.name === "wa_parear"));
    // A cópia `whatsapp` do Claude Code: leitora na mesma pasta; o cliente dela (a aba Code) declara formulário.
    const leitora = await montar({ dir: dona.dir, pareada: false });
    montagens.push(leitora); // fecha antes da dona (que apaga a pasta)
    await leitora.ctx.partida();
    assert.equal(leitora.ctx.papel, "leitor");
    const daAbaCode = await cliente(leitora);
    assert.ok((await daAbaCode.listTools()).tools.some((t) => t.name === "wa_parear"));

    const previa = await chamarCru(daAbaCode, "wa_parear", { numero: NUMERO });
    const f = formularioDe(previa);
    assert.match(f.message, /não oficial/i);
    assert.equal(f.requestedSchema.properties.numero!.default, NUMERO);
    const { id } = pedidoDa(previa);
    assert.equal(dona.ctx.pedidos.situacao(id).estado, "pendente", "o pedido nasce na dona");
    assert.equal(leitora.ctx.pedidos.situacao(id).estado, "inexistente", "e nunca na leitora");
    assert.equal(dona.fabrica.sockets.length, 0, "sem o sim, nada conecta");

    dona.fabrica.pareamento.proximo = CODIGO;
    const sim = await clicar(daAbaCode, previa);
    assert.equal(sim.isError, undefined, textoDe(sim));
    assert.equal((sim.structuredContent!.resultado as Record<string, unknown>).codigo_de_pareamento, CODIGO);
    assert.match(textoDe(sim), /Conectar com número de telefone/);
    assert.deepEqual(dona.fabrica.pareamento.pedidos, [NUMERO]);
    assert.equal(dona.fabrica.sockets.length, 1, "quem conecta é a dona");
    assert.equal(leitora.fabrica.sockets.length, 0, "a leitora não abre socket");
    assert.equal(dona.ctx.pedidos.situacao(id).estado, "usado");

    // O andamento, pela leitora: vem da dona.
    const estado = await chamarCru(daAbaCode, "wa_estado");
    assert.equal(estado.structuredContent!.situacao, "aguardando_codigo");
    assert.equal((estado.structuredContent!.pareamento as Record<string, unknown>).codigo_de_pareamento, CODIGO);
    assert.equal(estado.structuredContent!.por_outra_sessao_do_claude, true);
  });
});
