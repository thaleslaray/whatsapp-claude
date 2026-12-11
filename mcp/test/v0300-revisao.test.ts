// 0.30.0, ticket 06: a revisão da 0.30.0 (.scratch/robo-0.30/revisao-06.md). Cada achado médio virou um teste, visto falhar antes da
// correção; mais a prova da reavaliação única com dois processos no mesmo banco e os textos da versão.
// Seams: a função pura `destinoDaMensagem`; as ferramentas MCP (wa_anotar, wa_memoria, wa_listar_conversas); o banco (dois `Banco` na
// mesma pasta, como dois processos); os arquivos de texto (FICHA, README, manifest) e a versão.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "node:test";
import { BufferJSON, initAuthCreds } from "@whiskeysockets/baileys";
import { Banco, type MensagemGuardada, PRIORIDADE } from "../src/banco.ts";
import { destinoDaMensagem, reavaliarCompromissosAbertos, type ODono } from "../src/destino.ts";
import { VERSAO_SERVIDOR } from "../src/versao.ts";
import { ANA, CHAVE_TESTE, chamar, conectarCliente, DONO, GRUPO, montar, pn, type Montagem } from "./ajuda.ts";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const RAFAEL = "5511977776666";

let m: Montagem | undefined;
afterEach(async () => {
  await m?.fechar();
  m = undefined;
});
const banco = async () => (await m!.ctx.nucleo()).banco;

/** O dono com número, LID e nome nas credenciais (sem conectar); o grupo escolhido. */
async function comODono(): Promise<void> {
  m = await montar({ pareada: false });
  const creds = { ...initAuthCreds(), me: { id: `${DONO}:7@s.whatsapp.net`, lid: "100000000000001:7@lid", name: "Carlos Lima" } };
  await (await m.ctx.nucleo()).sessao.set({ creds: JSON.stringify(creds, BufferJSON.replacer) });
  (await banco()).permitirGrupo(GRUPO);
}

// ---------- M1: o nome de outra pessoa não sobe para o nível de cima pela citação de uma mensagem do dono ----------

describe("revisão M1: a citação de uma mensagem do dono só vale como a IA a vê no nível de cima (\"@pessoa N\")", () => {
  it("com o nome de outra pessoa no lugar do \"@pessoa 1\", a citação é recusada; com o marcador, grava e o wa_memoria não mostra o nome", async () => {
    await comODono();
    const b = await banco();
    b.definirNome(pn(RAFAEL), "Rafael Editor", PRIORIDADE.contato, "agenda_do_whatsapp");
    b.gravarMensagens(GRUPO, [
      { id: "D1", ts: Date.now() - 60_000, de_mim: true, tipo: "texto", texto: `@${RAFAEL} eu mando o corte hoje`, mencoes: [{ jid: pn(RAFAEL), numero: RAFAEL }] },
    ]);
    const { cliente, fechar } = await conectarCliente(m!.ctx);
    try {
      const conversa = b.idPublico(GRUPO);
      const comNome = await chamar(cliente, "wa_anotar", {
        conversa,
        compromissos: [{ tipo: "promessa", quem_deve: "dono", o_que: "mandar o corte", mensagem_id: "D1", citacao: "@Rafael Editor eu mando o corte hoje" }],
      });
      assert.equal(((comNome.recusados as unknown[] | undefined) ?? []).length, 1, JSON.stringify(comNome));
      const comMarcador = await chamar(cliente, "wa_anotar", {
        conversa,
        compromissos: [{ tipo: "promessa", quem_deve: "dono", o_que: "mandar o corte", mensagem_id: "D1", citacao: "@pessoa 1 eu mando o corte hoje" }],
      });
      assert.equal((comMarcador.compromissos_gravados as unknown[]).length, 1, JSON.stringify(comMarcador));
      const memoria = await chamar(cliente, "wa_memoria", { conversa });
      const c = (memoria.compromissos as Array<Record<string, unknown>>)[0]!;
      assert.equal(c.citacao, "@pessoa 1 eu mando o corte hoje", "a citação do dono fica no nível de cima, com o marcador");
      assert.ok(!JSON.stringify(memoria).includes("Rafael"), "o nome de outra pessoa não aparece");
    } finally {
      await fechar();
    }
  });
});

// ---------- M2: a saudação no começo não esconde o chamado pelo nome nem o chamado ao grupo ----------

const LID_DO_DONO = "100000000000001@lid";
const dono: ODono = {
  ehDono: (jid) => jid === LID_DO_DONO || jid === pn(DONO),
  digitosDoDono: (d) => d === "100000000000001" || d === DONO,
  nome: "Carlos Lima",
};
const doGrupo = (texto: string, x: Partial<MensagemGuardada> = {}): MensagemGuardada => ({
  id: "M1", ts: 1, de_mim: false, tipo: "texto", texto, remetente: { nome: "Ana", numero: ANA }, participante: pn(ANA), ...x,
});
const destino = (texto: string, x: Partial<MensagemGuardada> = {}) => destinoDaMensagem(doGrupo(texto, x), dono);

describe("revisão M2: \"Bom dia, Carlos\" e \"Bom dia, pessoal\" contam como o começo da mensagem", () => {
  it("saudação + o nome do dono é chamado direto (para o dono)", () => {
    for (const t of ["Bom dia Carlos, consegue ver o contrato hoje?", "Oi, Carlos! Pode revisar?", "Boa noite, Carlos Lima: fecha o orçamento?", "Fala Carlos, me manda o link?", "Olá Carlos, tudo certo?"]) {
      assert.deepEqual(destino(t), { destino: "para_o_dono", motivo: "te_chamaram_pelo_nome" }, t);
    }
  });

  it("saudação + pessoal, galera, gente, alguém ou \"a todos\" é chamado ao grupo (para todos)", () => {
    for (const t of ["Bom dia, pessoal! Quem já testou o Muse?", "Boa tarde galera, alguém tem o link da aula?", "Oi gente, a placa sumiu?", "Bom dia a todos! Quem estará ao vivo?", "Bom dia todos, quem pode cobrir hoje?", "Oi, alguém sabe do contrato?"]) {
      assert.deepEqual(destino(t), { destino: "para_todos", motivo: "chamaram_o_grupo" }, t);
    }
  });

  it("conservador: só a saudação, a saudação com outra coisa, o nome no meio e a ordem da regra continuam como eram", () => {
    for (const t of ["Bom dia", "Bom dia, tudo bem?", "Bom dia! Coloca esse vídeo na intro", "Oi, o Carlos pediu o vídeo", "Falando nisso, quem viu?", "Oie"]) {
      assert.deepEqual(destino(t), { destino: "sem_destinatario" }, t);
    }
    // Resposta a outra pessoa com "Bom dia, pessoal" continua para outra pessoa (a ordem da spec), e o nome do dono vence a resposta a outro.
    const outra = { citada: { id: "X", autor: pn(RAFAEL) } };
    assert.deepEqual(destino("Bom dia, pessoal, segue o link", outra), { destino: "para_outra_pessoa", motivo: "responderam_outra_pessoa" });
    assert.deepEqual(destino("Bom dia Carlos, segue o link", outra), { destino: "para_o_dono", motivo: "te_chamaram_pelo_nome" });
  });
});

// ---------- M3: quem pergunta não vai para o bloco das automáticas como propaganda ----------

describe("revisão M3: mensagem com pergunta, de quem não é empresa, nunca é propaganda", () => {
  it("o lead novo que pergunta da promoção com link e texto longo fica na lista de quem espera resposta; a propaganda sem pergunta continua à parte", async () => {
    m = await montar();
    const b = await banco();
    const LEAD = "5511955550020";
    const LOJA = "5511955550021";
    const base = Date.now() - 3_600_000;
    b.gravarMensagens(pn(LEAD), [
      {
        id: "L1", ts: base, de_mim: false, tipo: "texto",
        texto: "Oi! Vi a promoção do curso no Instagram e queria entender melhor antes de comprar. Ainda está valendo para quem entrar hoje? Segue o link do anúncio que eu vi: https://instagram.com/p/exemplo123 obrigado!",
      },
    ]);
    b.definirNome(pn(LEAD), "Carla Lead", PRIORIDADE.publico, "publico");
    b.gravarMensagens(pn(LOJA), [
      {
        id: "P1", ts: base + 60_000, de_mim: false, tipo: "texto",
        texto: "Ei, tenho um presente especial pra você! 🎁 No app da Farmácia Exemplo você faz desde a prescrição até a entrega em casa, com condições especiais. Aproveite, é só baixar o app e usar o cupom BEMVINDO.",
      },
    ]);
    b.definirNome(pn(LOJA), "Farmácia Exemplo", PRIORIDADE.publico, "publico");
    const { cliente, fechar } = await conectarCliente(m.ctx);
    try {
      const r = await chamar(cliente, "wa_listar_conversas", { esperando_resposta: true });
      const principais = (r.conversas as Array<Record<string, unknown>>).map((c) => c.id);
      const aParte = ((r.automaticas as Array<Record<string, unknown>> | undefined) ?? []).map((c) => c.id);
      assert.ok(principais.includes(b.idPublico(pn(LEAD))), `o lead fica na lista: ${JSON.stringify(r)}`);
      assert.ok(!aParte.includes(b.idPublico(pn(LEAD))));
      assert.ok(aParte.includes(b.idPublico(pn(LOJA))), "a propaganda sem pergunta continua à parte");
    } finally {
      await fechar();
    }
  });
});

// ---------- conferido: a reavaliação única com dois processos no mesmo banco ----------

describe("revisão: a reavaliação única com outro processo gravando no mesmo banco", () => {
  it("vê o compromisso que o outro processo gravou depois de esta cópia ler a memória, não perde nada e roda uma vez só entre os dois", async () => {
    await comODono();
    const b = await banco();
    const agora = Date.now();
    b.gravarMensagens(GRUPO, [
      { id: "A1", ts: agora - 120_000, de_mim: false, tipo: "texto", texto: "@all quem estará ao vivo hoje?", menciona_todos: true, remetente: { nome: "Ana", numero: ANA }, participante: pn(ANA) },
      { id: "G1", ts: agora - 60_000, de_mim: false, tipo: "texto", texto: "Galera, quem já testou o Muse?", remetente: { nome: "Ana", numero: ANA }, participante: pn(ANA) },
    ]);
    b.anotar(GRUPO, { compromissos: [{ tipo: "pergunta", quem_deve: "dono", o_que: "ao vivo", mensagem_id: "A1", citacao: "quem estará ao vivo hoje?" }] }, agora);
    assert.equal(b.compromissos(GRUPO).length, 1, "esta cópia leu a memória (fica em cache)");
    // O outro processo (o leitor de outra cópia, por exemplo) grava um aberto novo no mesmo banco.
    const outro = new Banco({ dir: m!.config.dirDados, chave: Buffer.from(CHAVE_TESTE, "hex") });
    outro.anotar(GRUPO, { compromissos: [{ tipo: "pergunta", quem_deve: "dono", o_que: "Muse", mensagem_id: "G1", citacao: "quem já testou o Muse?" }] }, agora + 1);
    const n = reavaliarCompromissosAbertos(b, { numero: DONO, lid: LID_DO_DONO, nome: "Carlos Lima" }, agora + 2);
    assert.deepEqual(n, { reavaliados: 2, nao_era_do_dono: 2, a_conferir: 0, sem_mensagem: 0 }, "a passada viu os dois");
    assert.deepEqual(outro.compromissos(GRUPO).map((c) => c.estado).sort(), ["nao_era_do_dono", "nao_era_do_dono"], "nada se perdeu e o outro processo vê o resultado");
    assert.equal(reavaliarCompromissosAbertos(outro, {}, agora + 3), undefined, "o outro processo não passa de novo");
  });
});

// ---------- textos e versão ----------

describe("textos da 0.30.0", () => {
  const manifesto = JSON.parse(readFileSync(join(raiz, "mcp", "mcpb", "manifest.json"), "utf8")) as { version: string; long_description: string; tools: Array<{ name: string; description: string }> };

  it("versão 0.30.0 ou mais nova; o robô mudou (ganhou o papel no grupo), então o título é \"O robô (0.30.0)\"", () => {
    // 0.30.1: a versão seguiu (Baileys 7.2.0) e o robô não mudou: o título fica "O robô (0.30.0)". Aqui fica que a versão é a
    // mesma nos dois lugares e não é menor que a 0.30.0 (a versão exata é conferida em manifest.test.ts).
    assert.equal(VERSAO_SERVIDOR, manifesto.version);
    // 0.31.0, ticket 04: "não menor que a 0.30.0" (antes a conta aceitava só 0.30.x).
    const [maior, menor] = manifesto.version.split(".").map(Number) as [number, number];
    assert.ok(/^\d+\.\d+\.\d+$/.test(manifesto.version) && (maior > 0 || menor >= 30), manifesto.version);
    assert.ok(manifesto.long_description.includes("**O robô (0.30.0)**"));
    assert.match(manifesto.long_description, /para você/i);
    assert.match(manifesto.long_description, /papel/);
    assert.match(manifesto.long_description, /automátic/);
  });

  it("manifest: as descrições das ferramentas que mudaram dizem o que é novo", () => {
    const d = (nome: string) => manifesto.tools.find((t) => t.name === nome)?.description ?? "";
    assert.match(d("wa_ler_conversa"), /para quem/);
    assert.match(d("wa_listar_conversas"), /automátic/);
    assert.match(d("wa_anotar"), /não é comigo/);
    assert.match(d("wa_memoria"), /por que/);
  });

  it("README: o que é para você, o papel no grupo, o \"não é comigo\", as automáticas e a calibração", () => {
    // 0.30.2: a referência detalhada saiu do README para docs/recursos.md; o texto ao dono é os dois juntos.
    const readme = readFileSync(join(raiz, "README.md"), "utf8") + "\n" + readFileSync(join(raiz, "docs", "recursos.md"), "utf8");
    const inicio = readme.indexOf("### O que é para você nos grupos (0.30.0)");
    assert.ok(inicio > 0);
    const secao = readme.slice(inicio, readme.indexOf("\n### ", inicio + 5));
    for (const t of [/papel/, /não é comigo/i, /automátic/, /calibra/, /1/]) assert.match(secao, t);
  });

  it("FICHA: seção 0.30.0 com o que não foi provado (a calibração real é a próxima etapa) e o que foi testado", () => {
    const ficha = readFileSync(join(raiz, "FICHA.md"), "utf8");
    const secao = ficha.slice(ficha.indexOf("## 0.30.0"));
    assert.ok(ficha.includes("## 0.30.0"));
    assert.match(secao, /\*\*Não provado:\*\*/);
    assert.match(secao, /\*\*Testado:\*\*/);
    assert.match(secao, /calibração real/i);
  });
});

