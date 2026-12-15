// 0.31.0, ticket 04: o que a revisão do código da 0.31.0 achou e corrigiu (ver .scratch/robo-0.31/revisao.md).
// - R1: dois formulários do wa_parear abertos ao mesmo tempo, com números diferentes. O sim do segundo, com o primeiro
//   pareamento em andamento, devolvia o código do PRIMEIRO número como se fosse do segundo. Agora recusa, sem conectar
//   nada novo; com o mesmo número, devolve o mesmo código (nada mudou).
// - R2: o "pareamento em andamento" (as situações em que o transporte ainda está pareando) era a mesma lista em dois
//   lugares; agora é uma função só, `pareamentoEmAndamento`.
// - R3: os textos fora do código (README, INSTALL, SECURITY, CONTRIBUTING, docs/recursos.md, o roteiro de teste e a skill
//   `skill/rotinas-whatsapp`) ainda falavam do QR, do cartão, do `wa_confirmar` e dos 10 minutos do pedido.
// Socket falso: nada conecta ao WhatsApp; o código de pareamento é uma string de teste.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "node:test";
import { pareamentoEmAndamento } from "../src/pareamento.ts";
import { chamarCru, conectarCliente, montar, responderAoFormulario, textoDe, type Montagem } from "./ajuda.ts";

const CODIGO = "ABCD1234";
const NUMERO = "5511988887777";
const OUTRO = "5521987654321";

type Cliente = Awaited<ReturnType<typeof conectarCliente>>["cliente"];
const montagens: Montagem[] = [];
const fechamentos: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const f of fechamentos.splice(0).reverse()) await f();
  for (const mm of montagens.splice(0).reverse()) await mm.fechar();
});

async function semSessao(): Promise<{ mm: Montagem; c: Cliente }> {
  const mm = await montar({ pareada: false, esperaDoCodigoMs: 2_000 });
  montagens.push(mm);
  await mm.ctx.partida();
  const { cliente, fechar } = await conectarCliente(mm.ctx);
  fechamentos.push(fechar);
  return { mm, c: cliente };
}

describe("R1: dois formulários do wa_parear abertos ao mesmo tempo", () => {
  it("o sim do segundo, com outro número, não devolve o código do primeiro: recusa, e nada novo conecta", async () => {
    const { mm, c } = await semSessao();
    // Os dois formulários abrem antes de qualquer sim (nenhum pareamento em andamento ainda).
    const primeiro = await chamarCru(c, "wa_parear", { numero: NUMERO });
    const segundo = await chamarCru(c, "wa_parear", { numero: OUTRO });
    mm.fabrica.pareamento.proximo = CODIGO;
    const sim1 = await responderAoFormulario(primeiro, { action: "accept", content: { numero: NUMERO } });
    assert.equal(sim1.isError, undefined, textoDe(sim1));
    assert.equal((sim1.structuredContent!.resultado as Record<string, unknown>).codigo_de_pareamento, CODIGO);

    const sim2 = await responderAoFormulario(segundo, { action: "accept", content: { numero: OUTRO } });
    assert.equal(sim2.isError, true, `o código do primeiro número não pode voltar como se fosse do segundo: ${JSON.stringify(sim2)}`);
    assert.ok(!JSON.stringify(sim2).includes(CODIGO), "nem o código do primeiro vai junto");
    assert.match(textoDe(sim2), /outro número/);
    assert.match(textoDe(sim2), /Nada novo foi conectado/);
    assert.deepEqual(mm.fabrica.pareamento.pedidos, [NUMERO], "o código só foi pedido para o primeiro número");
    assert.equal(mm.fabrica.sockets.length, 1, "nenhum pareamento novo");
    // O primeiro continua valendo.
    assert.equal(mm.ctx.transporte!.estado().codigo_de_pareamento, CODIGO);
  });

  it("o sim do segundo, com o mesmo número: devolve o mesmo código (é o mesmo pareamento)", async () => {
    const { mm, c } = await semSessao();
    const primeiro = await chamarCru(c, "wa_parear", { numero: NUMERO });
    const segundo = await chamarCru(c, "wa_parear", { numero: NUMERO });
    mm.fabrica.pareamento.proximo = CODIGO;
    assert.equal((await responderAoFormulario(primeiro, { action: "accept", content: { numero: NUMERO } })).isError, undefined);
    const sim2 = await responderAoFormulario(segundo, { action: "accept", content: { numero: "+55 11 98888-7777" } });
    assert.equal(sim2.isError, undefined, textoDe(sim2));
    assert.equal((sim2.structuredContent!.resultado as Record<string, unknown>).codigo_de_pareamento, CODIGO);
    assert.equal(mm.fabrica.sockets.length, 1);
  });
});

describe("R2: o pareamento em andamento, numa função só", () => {
  it("pareando e numa das etapas do pareamento: em andamento; fora disso, não", () => {
    for (const situacao of ["conectando", "aguardando_qr", "aguardando_codigo", "reconectando"] as const) {
      assert.equal(pareamentoEmAndamento({ situacao, pareando: true }), true, situacao);
      assert.equal(pareamentoEmAndamento({ situacao }), false, `${situacao} sem pareando`);
    }
    for (const situacao of ["conectado", "parado", "expirado", "sessao_encerrada", "fechado", "desligado"] as const) {
      assert.equal(pareamentoEmAndamento({ situacao, pareando: true }), false, situacao);
    }
    assert.equal(pareamentoEmAndamento(undefined), false);
  });
});

describe("R3: os textos fora do código falam da 0.31.0", () => {
  const raiz = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const ler = (caminho: string): string => readFileSync(join(raiz, caminho), "utf8");
  const daPasta = (pasta: string): string[] =>
    readdirSync(join(raiz, pasta)).flatMap((n) => (statSync(join(raiz, pasta, n)).isDirectory() ? daPasta(join(pasta, n)) : [join(pasta, n)]));

  it("README, INSTALL, SECURITY, CONTRIBUTING, recursos e a skill de rotinas: nada de QR, cartão de confirmação, wa_confirmar, wa_cancelar ou wa_qr", () => {
    const textos = ["README.md", "INSTALL.md", "SECURITY.md", "CONTRIBUTING.md", "docs/recursos.md", ...daPasta("skill/rotinas-whatsapp")];
    for (const arquivo of textos) {
      const t = ler(arquivo);
      for (const fora of [/\bQR\b/, /wa_confirmar/, /wa_cancelar\b/, /wa_qr\b/, /esperar-cartao/, /cartão de confirmação|cartão do pareamento|no cartão|o cartão\b/i]) {
        assert.doesNotMatch(t, fora, `${arquivo}: ${fora}`);
      }
    }
  });

  it("o pedido vale 30 minutos nos textos que dizem o prazo; o pareamento é pelo código", () => {
    assert.match(ler("README.md"), /em até 30 minutos/);
    assert.match(ler("docs/recursos.md"), /Você tem 30 minutos para responder/);
    assert.match(ler("docs/recursos.md"), /código de 8 letras/);
    assert.match(ler("INSTALL.md"), /código de 8 letras/);
    assert.match(ler("skill/rotinas-whatsapp/references/limites.md"), /vale por 30 minutos/);
  });

  // O roteiro de teste é documento interno: não vai na cópia publicada (liberar.json), e lá este teste pula.
  const semRoteiro = !existsSync(join(raiz, "docs/roteiro-de-teste.md")) && "o roteiro de teste é interno e não vai na cópia publicada";
  it("o roteiro de teste tem a seção da 0.31: o código, o formulário enxuto com 30 minutos, a Baileys 7.2.1 e as notificações com a conta offline", { skip: semRoteiro }, () => {
    const roteiro = ler("docs/roteiro-de-teste.md");
    const secao = roteiro.slice(roteiro.indexOf("## 15. A 0.31.0"));
    assert.ok(roteiro.includes("## 15. A 0.31.0"), "sem a seção 15");
    for (const trecho of [/código de 8 letras/, /Formulário enxuto/, /30 minutos/, /Baileys 7\.2\.1/, /celular notifica/, /Instalar o pacote 0\.3\d\.\d/]) {
      assert.match(trecho.source.startsWith("Instalar") ? roteiro : secao, trecho);
    }
  });
});
