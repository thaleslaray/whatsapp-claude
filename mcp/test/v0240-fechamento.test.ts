// 0.24.0, ticket 04: fechamento (correções da revisão em `.scratch/robo-0.24/revisao-04.md`).
// - M1: o rascunho proposto pelo robô não pode ser seguido de uma "confirmação" do próprio robô (senão o "1" vai ao robô, não ao rascunho).
// - M2/P1: o desconectar apaga a transcrição da sessão do robô em ~/.claude, só pelo id guardado (nunca outra sessão, nunca fora das pastas certas).
// - P2: nenhum texto voltado ao dono ou ao modelo diz que o robô "não manda nada a terceiros" ou "não tem ferramentas nativas" para conversa e agenda.
// - Versão 0.24.0 e a prova de que a retomada da sessão não congela o contexto (argumentos do turno).
// Seams: o banco (`apagarTudo`, pelo desconectar e pelo loggedOut), o servidor (`INSTRUCOES`), as instruções do principal, o manifest e o README.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Banco } from "../src/banco.ts";
import { INSTRUCOES_DO_PRINCIPAL, argumentosDoTurno } from "../src/robo.ts";
import { INSTRUCOES } from "../src/servidor.ts";
import { ANA, assentar, conectar, montar, pn, type Montagem } from "./ajuda.ts";
import { msg } from "./socket-falso.ts";

const ler = (caminho: string) => readFileSync(new URL(caminho, import.meta.url), "utf8");
const manifesto = JSON.parse(ler("../mcpb/manifest.json")) as { long_description: string; description: string; tools: Array<{ name: string; description: string }> };
// 0.30.2: a referência detalhada saiu do README para docs/recursos.md; o texto ao dono é os dois juntos.
const readme = ler("../../README.md") + "\n" + ler("../../docs/recursos.md");

describe("M1: o rascunho proposto não é seguido de uma confirmação do robô", () => {
  it("as instruções do principal mandam terminar sem texto depois do rascunho (ele já avisa o dono), e não mandam confirmar", () => {
    assert.ok(!/rascunho est[aá] pronto/i.test(INSTRUCOES_DO_PRINCIPAL), "mandar avisar que o rascunho está pronto é uma segunda fala do robô");
    assert.match(INSTRUCOES_DO_PRINCIPAL, /wa_propor_mensagem[^\n]*não escreva mais nada/i);
  });
});

describe("M2: o desconectar apaga a transcrição da sessão do robô, só a dela", () => {
  let casa: string;
  let dados: string;
  beforeEach(() => {
    casa = mkdtempSync(join(tmpdir(), "wa-casa-"));
    dados = mkdtempSync(join(tmpdir(), "wa-dados-"));
  });
  afterEach(() => {
    rmSync(casa, { recursive: true, force: true });
    rmSync(dados, { recursive: true, force: true });
  });
  const claude = (...p: string[]) => join(casa, ".claude", ...p);
  const arquivo = (caminho: string, texto = "texto de terceiros") => {
    mkdirSync(join(caminho, ".."), { recursive: true });
    writeFileSync(caminho, texto);
  };
  const banco = () => new Banco({ dir: dados, chave: Buffer.alloc(32, 5), casaDoClaude: casa });

  it("apaga o .jsonl, a pasta da sessão e o ambiente dela; as outras sessões e arquivos ficam", () => {
    const id = randomUUID();
    const outra = randomUUID();
    const b = banco();
    b.definirSessaoDoRobo({ id, pasta: "/x", ultima_do_dono_em: 1 });
    arquivo(claude("projects", "-Users-dono-brain", `${id}.jsonl`));
    arquivo(claude("projects", "-Users-dono-brain", id, "subagents", "a.jsonl"));
    arquivo(claude("projects", "-Users-dono-outra", `${id}.jsonl`)); // a mesma sessão, aberta de outra pasta
    arquivo(claude("session-env", id, "env"));
    arquivo(claude("projects", "-Users-dono-brain", `${outra}.jsonl`));
    arquivo(claude("session-env", outra, "env"));
    arquivo(claude("history.jsonl"));
    b.apagarTudo();
    for (const sumiu of [claude("projects", "-Users-dono-brain", `${id}.jsonl`), claude("projects", "-Users-dono-brain", id), claude("projects", "-Users-dono-outra", `${id}.jsonl`), claude("session-env", id)]) {
      assert.ok(!existsSync(sumiu), `${sumiu} devia ter sumido`);
    }
    for (const ficou of [claude("projects", "-Users-dono-brain", `${outra}.jsonl`), claude("session-env", outra, "env"), claude("history.jsonl")]) {
      assert.ok(existsSync(ficou), `${ficou} é de outra sessão e devia ficar`);
    }
    assert.equal(b.sessaoDoRobo(), undefined);
  });

  it("sem sessão guardada não apaga nada; id que não é um UUID nunca apaga nada (nem sobe de pasta)", () => {
    arquivo(claude("projects", "-p", `${randomUUID()}.jsonl`));
    arquivo(join(casa, "importante.txt"));
    const b = banco();
    b.apagarTudo();
    b.definirSessaoDoRobo({ id: "../../importante", pasta: "/x", ultima_do_dono_em: 1 });
    b.apagarTudo();
    b.definirSessaoDoRobo({ id: "*", pasta: "/x", ultima_do_dono_em: 1 });
    b.apagarTudo();
    assert.ok(existsSync(join(casa, "importante.txt")));
    assert.ok(existsSync(claude("projects", "-p")));
  });

  it("não segue atalho (link simbólico) para fora de ~/.claude", () => {
    const id = randomUUID();
    const fora = mkdtempSync(join(tmpdir(), "wa-fora-"));
    try {
      arquivo(join(fora, `${id}.jsonl`), "não é do robô");
      mkdirSync(claude("projects"), { recursive: true });
      symlinkSync(fora, claude("projects", "-atalho"));
      const b = banco();
      b.definirSessaoDoRobo({ id, pasta: "/x", ultima_do_dono_em: 1 });
      b.apagarTudo();
      assert.ok(existsSync(join(fora, `${id}.jsonl`)), "o que está atrás do atalho fica");
    } finally {
      rmSync(fora, { recursive: true, force: true });
    }
  });

  it("sem a pasta do Claude (nunca rodou nada) o desconectar segue normal", () => {
    const b = banco();
    b.definirSessaoDoRobo({ id: randomUUID(), pasta: "/x", ultima_do_dono_em: 1 });
    assert.doesNotThrow(() => b.apagarTudo());
    assert.equal(b.sessaoDoRobo(), undefined);
  });
});

describe("M2: o desconectar de verdade (pelo transporte) chega à transcrição", () => {
  let m: Montagem | undefined;
  afterEach(async () => {
    await m?.fechar();
    m = undefined;
  });
  it("desconectar() apaga o banco e a transcrição da sessão do robô na casa do usuário", async () => {
    m = await montar();
    const s = await conectar(m);
    const { banco } = await m.ctx.nucleo();
    s.mensagens([msg({ jid: pn(ANA), texto: "oi", nome: "Ana" })]);
    await assentar(m);
    const id = randomUUID();
    banco.definirSessaoDoRobo({ id, pasta: m.dir, ultima_do_dono_em: Date.now() });
    const transcricao = join(m.dir, ".claude", "projects", "-pasta-do-robo", `${id}.jsonl`);
    mkdirSync(join(transcricao, ".."), { recursive: true });
    writeFileSync(transcricao, "resposta do leitor, texto de terceiros");
    await m.ctx.exigirDono().desconectar();
    assert.ok(!existsSync(transcricao), "a transcrição saiu junto");
  });
});

describe("P2: nenhum texto diz que o robô não faz o que agora faz", () => {
  const proibidas = [/só pelo Claude no computador/i, /isso é pelo Claude no computador/i, /não tem ferramentas nativas/i, /sem ferramentas nativas/i, /Cada turno tem prazo de 3 min/i];
  it("as instruções do servidor, o manifest e o README", () => {
    for (const [onde, texto] of [["INSTRUCOES", INSTRUCOES], ["manifest (long_description)", manifesto.long_description], ["manifest (description)", manifesto.description], ["manifest (wa_robo)", manifesto.tools.find((t) => t.name === "wa_robo")!.description], ["README", readme]] as const) {
      for (const p of proibidas) assert.ok(!p.test(texto), `${onde} ainda diz ${p}`);
    }
  });
  it("os três dizem o que 0.24.0 trouxe: acesso total, pasta do robô, leitor do dono, rascunho a terceiros e conversa contínua", () => {
    for (const [onde, texto] of [["manifest", manifesto.long_description], ["README", readme], ["INSTRUCOES", INSTRUCOES]] as const) {
      assert.match(texto, /acesso total/i, `${onde}: acesso total`);
      assert.match(texto, /leitor/i, `${onde}: leitor do dono`);
      assert.match(texto, /rascunho/i, `${onde}: rascunho a terceiros`);
      assert.match(texto, /nova conversa/i, `${onde}: conversa contínua`);
    }
    for (const [onde, texto] of [["manifest", manifesto.long_description], ["README", readme]] as const) assert.match(texto, /pasta do robô/i, `${onde}: pasta do robô`);
  });
  it("o README diz onde a conversa contínua grava em disco e o que o desconectar faz com ela", () => {
    assert.match(readme, /~\/\.claude\/projects/);
    assert.match(readme, /desconectar[^\n]*(apaga|remove)[^\n]*transcrição|transcrição[^\n]*desconectar/i);
  });
});

describe("a retomada da sessão não congela o contexto (provado com o Claude Code 2.1.333, 04/12)", () => {
  it("o turno da conversa retoma com --resume e sem --system-prompt-snapshot: o padrão do Claude Code já relê o CLAUDE.md e os @imports", () => {
    const args = argumentosDoTurno({ configMcp: "/x/mcp.json", registradas: [], tipo: "conversa", sessao: { id: randomUUID(), retomar: true } });
    assert.ok(args.includes("--resume"));
    assert.ok(!args.includes("--system-prompt-snapshot"));
    assert.ok(args.includes("--setting-sources") && args[args.indexOf("--setting-sources") + 1] === "user,project,local");
  });
});
