// 0.28.0, ticket 03: revisão (`.scratch/robo-0.28/revisao-03.md`). Os achados de comportamento (M1, M2 e M4) estão em
// `v0280-ficha-sob-demanda.test.ts` (usam o cenário de lá); aqui, os textos (M3): as instruções do servidor e o manifest diziam a regra
// antiga (o robô principal lê a ficha ou pergunta ao leitor antes de propor; a ficha nasce para quem é "frequente").
// Seams: o texto das instruções (INSTRUCOES) e o manifest do pacote.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { INSTRUCOES } from "../src/servidor.ts";

const manifesto = JSON.parse(readFileSync(new URL("../mcpb/manifest.json", import.meta.url), "utf8")) as {
  long_description: string;
  tools: Array<{ name: string; description: string }>;
};
const linhaDoJeito = INSTRUCOES.split("\n").find((l) => l.startsWith("- Jeito do dono em todos os rascunhos")) ?? "";

describe("M3: as instruções do servidor e o manifest dizem a regra da 0.28.0", () => {
  it("instruções: o jeito vem da wa_propor_mensagem (a primeira proposta volta com ele) e no pedido do atendente e do leitor; a ficha nasce ao escrever", () => {
    assert.notEqual(linhaDoJeito, "");
    assert.doesNotMatch(linhaDoJeito, /lê a ficha da pessoa ou pergunta ao leitor antes de propor/);
    assert.match(linhaDoJeito, /primeira (chamada|proposta)[^.]*wa_propor_mensagem|wa_propor_mensagem[^.]*primeira (chamada|proposta)/);
    assert.match(linhaDoJeito, /no próprio pedido do turno|no pedido do turno/);
    assert.doesNotMatch(INSTRUCOES, /frequentes? sem ficha/);
  });

  it("manifest: o título do robô é da 0.28 e a ficha não é mais \"de quem você conversa com frequência\"", () => {
    // 0.28.1: o título acompanha a versão (o teste da 0.28.1 confere "O robô (0.28.1)"). 0.30.0: e segue em frente quando o robô muda
    // ("O robô (0.30.0)", conferido em v0300-revisao.test.ts).
    assert.match(manifesto.long_description, /\*\*O robô \(0\.(?:28\.\d+|29\.\d+|[3-9]\d\.\d+)\)\*\*/);
    assert.doesNotMatch(manifesto.long_description, /3 dias ou mais na semana/);
    assert.match(manifesto.long_description, /primeira vez que (o robô )?escreve/);
    const propor = manifesto.tools.find((t) => t.name === "wa_propor_mensagem");
    assert.match(propor?.description ?? "", /jeito/);
  });
});
