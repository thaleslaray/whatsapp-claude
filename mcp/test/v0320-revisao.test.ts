// 0.32.0, ticket 05: o que a revisão do código da 0.32.0 achou e corrigiu (ver .scratch/robo-0.32/revisao.md).
// - R1 (o gancho e a lista velha): o gancho do plugin libera as leituras também para a cópia `whatsapp` e para a extensão do
//   Desktop, que podem estar em OUTRA versão (o plugin se atualiza sozinho; a cópia e a extensão, não). Se uma versão futura
//   reusasse o nome de uma leitura já liberada para uma ferramenta que escreve, o gancho de um plugin parado numa versão velha
//   liberaria essa escrita numa extensão nova. Agora há uma lista congelada das leituras que algum gancho publicado já liberou:
//   o nome que está nela nunca pode ser registrado como escrita, e uma leitura nova só entra no gancho junto com ela.
// - R2 (a skill e o settings.json): o passo 2 do "Primeiros passos" mandava "ler de novo para conferir que o JSON continua
//   válido", sem dizer como, e não falava da entrada que já tem `"autoUpdate"` (escrever outro deixaria a chave repetida: o
//   JSON continua "válido", mas o valor que vale fica ambíguo). Agora: troca só o valor, guarda o texto de antes, confere pelo
//   Node (um comando que só lê e que falha com arquivo estragado ou sem a entrada) e, se der erro, põe de volta o texto de antes.
// - R3 (a skill e a cópia antiga): o critério para reconhecer a cópia `whatsapp` dizia "uma pasta `whatsapp-pessoal`", mas a
//   pasta de verdade da extensão se chama `local.mcpb.<autor>.whatsapp-pessoal`: o Claude podia achar que não era a dele e não
//   oferecer tirar. Agora o critério é o que o `claude mcp get whatsapp` mostra (medido no Claude Code 2.1.346): `Args` com
//   `server/index.mjs` numa pasta cujo nome termina em `whatsapp-pessoal`, `WA_INSTALACAO` em `Environment` e `Scope`.
// Seams: o registro do servidor (montar), plugin/hooks/leituras.json, o script do gancho (`decidir`), o texto do SKILL.md e o
// comando de conferência do passo 2, rodado de verdade pelo shell contra arquivos temporários.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { SERVIDORES_DO_GANCHO } from "../src/gancho.ts";
import { montar, type Montagem } from "./ajuda.ts";
// @ts-expect-error: script .mjs do plugin, sem tipos (o mesmo que o Claude Code roda)
import { decidir } from "../../plugin/hooks/liberar-leituras.mjs";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(RAIZ, "..");
const lista = JSON.parse(readFileSync(join(REPO, "plugin", "hooks", "leituras.json"), "utf8")) as { servidores: string[]; leituras: string[] };
const SKILL_MD = readFileSync(join(RAIZ, "skills", "primeiros-passos", "SKILL.md"), "utf8");

/**
 * As leituras que algum gancho publicado já liberou (a 0.32.0 é a primeira com o gancho). Só cresce: uma leitura nova entra aqui
 * junto com a lista do gancho, e nenhum nome daqui pode virar escrita, nem sumir e voltar como escrita. Para mudar uma delas para
 * escrita, a ferramenta tem de ganhar outro nome.
 * Conferido em 15/12, no histórico do git desde a 0.16.1: nenhuma destas 14 foi registrada como escrita em versão nenhuma, então o
 * gancho da 0.32.0 também não libera escrita numa cópia `whatsapp` ou numa extensão mais velha.
 */
const JA_LIBERADAS_POR_UM_GANCHO_PUBLICADO: readonly string[] = [
  "wa_agendas",
  "wa_buscar",
  "wa_como_eu_respondi",
  "wa_conferir_rascunho",
  "wa_edicoes_dos_rascunhos",
  "wa_estado",
  "wa_exemplos_do_meu_jeito",
  "wa_ler_conversa",
  "wa_listar_conversas",
  "wa_listar_grupos",
  "wa_memoria",
  "wa_meu_jeito",
  "wa_novidades_dos_insights",
  "wa_ver_ficha",
];

let m: Montagem;
before(async () => {
  m = await montar();
});
after(async () => {
  await m.fechar();
});

describe("R1: o gancho e a lista velha (um plugin parado numa versão, com a cópia ou a extensão em outra)", () => {
  it("toda leitura do gancho está na lista congelada (leitura nova: acrescente lá, de propósito)", () => {
    for (const n of lista.leituras) {
      assert.ok(JA_LIBERADAS_POR_UM_GANCHO_PUBLICADO.includes(n), `${n} entrou no gancho: acrescente-a em JA_LIBERADAS_POR_UM_GANCHO_PUBLICADO (e ela nunca mais pode virar escrita)`);
    }
  });

  it("nenhum nome que um gancho publicado já liberou está registrado como escrita", () => {
    for (const n of JA_LIBERADAS_POR_UM_GANCHO_PUBLICADO) {
      const f = m.ctx.ferramentas.get(n);
      if (f === undefined) continue; // saiu do servidor: o gancho velho liberaria uma ferramenta que não existe, o que não faz nada
      assert.equal(f.leitura, true, `${n} já foi liberada por um gancho publicado e não pode virar escrita: dê outro nome à ferramenta nova`);
    }
  });

  it("o gancho de hoje libera exatamente a lista congelada que ainda existe, nos três nomes, e nada mais", () => {
    const existentes = JA_LIBERADAS_POR_UM_GANCHO_PUBLICADO.filter((n) => m.ctx.ferramentas.has(n));
    assert.deepEqual([...lista.leituras].sort(), [...existentes].sort());
    const l = { servidores: new Set(lista.servidores), leituras: new Set(lista.leituras) };
    for (const s of SERVIDORES_DO_GANCHO) {
      for (const [nome, f] of m.ctx.ferramentas.entries()) {
        const r = decidir({ hook_event_name: "PreToolUse", tool_name: `mcp__${s}__${nome}`, tool_input: {} }, l);
        if (r !== undefined) assert.equal(f.leitura, true, `o gancho libera ${s} ${nome}, que escreve`);
      }
    }
  });
});

describe("R2: a skill só grava o autoUpdate de um jeito que não estraga o settings.json", () => {
  const passo2 = SKILL_MD.slice(SKILL_MD.indexOf("### Passo 2."), SKILL_MD.indexOf("### Passo 3."));
  const comando = passo2.split("\n").map((l) => l.trim()).find((l) => l.startsWith('node -e "')) ?? "";

  it("troca só o valor de um autoUpdate que já existe, guarda o texto de antes, confere pelo Node e desfaz se der erro", () => {
    assert.match(passo2, /nunca escreva um segundo `"autoUpdate"`/);
    assert.match(passo2, /guarde o texto que você leu antes/);
    assert.match(passo2, /confira pelo Node/);
    assert.match(passo2, /ponha de volta o texto que você leu antes/);
    assert.match(passo2, /\*\*Não grave\*\* se o arquivo não abre como JSON válido/);
    assert.ok(comando.endsWith(" ~/.claude/settings.json"), "o comando confere o arquivo de configurações do usuário");
  });

  const rodar = (arquivo: string) => spawnSync("/bin/sh", ["-c", comando.replace(/ ~\/\.claude\/settings\.json$/, ` '${arquivo}'`)], { encoding: "utf8", timeout: 20_000 });

  it("o comando de conferência, rodado de verdade: passa com o arquivo certo e mostra as chaves e o autoUpdate", () => {
    const pasta = mkdtempSync(join(tmpdir(), "wa-autoupdate-"));
    try {
      const arquivo = join(pasta, "settings.json");
      // Como o Claude Code escreve depois do `claude plugin marketplace add` (medido), mais o autoUpdate e outras chaves do aluno.
      writeFileSync(
        arquivo,
        `${JSON.stringify({ permissions: { allow: ["Bash(ls:*)"] }, extraKnownMarketplaces: { "whatsapp-claude": { source: { source: "github", repo: "thaleslaray/whatsapp-claude" }, autoUpdate: true } }, model: "opus" }, null, 2)}\n`,
      );
      const r = rodar(arquivo);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /^chaves: permissions, extraKnownMarketplaces, model$/m);
      assert.match(r.stdout, /^autoUpdate: true$/m);
      // Desligado: o comando mostra, e o "Tem de sair ... autoUpdate: true" da skill não fecha.
      writeFileSync(arquivo, JSON.stringify({ extraKnownMarketplaces: { "whatsapp-claude": { source: { source: "github", repo: "thaleslaray/whatsapp-claude" }, autoUpdate: false } } }));
      assert.match(rodar(arquivo).stdout, /^autoUpdate: false$/m);
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  });

  it("o comando de conferência falha (saída diferente de 0) com o arquivo estragado, sem a entrada ou sem o arquivo", () => {
    const pasta = mkdtempSync(join(tmpdir(), "wa-autoupdate-"));
    try {
      const arquivo = join(pasta, "settings.json");
      for (const ruim of ['{"extraKnownMarketplaces": {"whatsapp-claude": {"autoUpdate": true},}}', '{"extraKnownMarketplaces": {"whatsapp-claude": {"autoUpdate": true}}', "", '{"model": "opus"}', '{"extraKnownMarketplaces": {"outro": {"autoUpdate": true}}}']) {
        writeFileSync(arquivo, ruim);
        assert.notEqual(rodar(arquivo).status, 0, ruim);
      }
      assert.notEqual(rodar(join(pasta, "nao-existe.json")).status, 0);
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  });
});

describe("R3: a skill reconhece a cópia antiga pelo que o `claude mcp get whatsapp` mostra", () => {
  const passo4 = SKILL_MD.slice(SKILL_MD.indexOf("### Passo 4."), SKILL_MD.indexOf("### Passo 5."));

  it("Args com server/index.mjs numa pasta que termina em whatsapp-pessoal, WA_INSTALACAO no Environment e o Scope", () => {
    for (const trecho of ["`Args`", "`server/index.mjs`", "termina em `whatsapp-pessoal`", "Claude Extensions", "`Environment`", "`WA_INSTALACAO`", "`Scope`", "`User config`"]) {
      assert.ok(passo4.includes(trecho), `o passo 4 não tem ${trecho}`);
    }
    assert.ok(!passo4.includes("de uma pasta `whatsapp-pessoal`"), "o critério antigo (o nome exato da pasta) não vale: a pasta é local.mcpb.<autor>.whatsapp-pessoal");
    assert.match(passo4, /Se for outro programa com esse nome, não mexa/);
  });
});
