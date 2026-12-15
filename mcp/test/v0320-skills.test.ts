// 0.32.0, ticket 03: as skills vêm no plugin, e o "Primeiros passos" ganha os passos do plugin.
// - `plugin/skills/primeiros-passos/` (fonte: `mcp/skills/primeiros-passos/`) e `plugin/skills/rotinas-whatsapp/` (fonte:
//   `skill/rotinas-whatsapp/`) são cópias geradas pelo build (scripts/copiar-skills-do-plugin.mjs) e vão no git, como a lista do
//   gancho: o plugin roda do repositório sem build. Um teste confere, arquivo por arquivo, que a cópia é a fonte.
// - Os nomes no Claude Code: `whatsapp-pessoal:primeiros-passos` e `whatsapp-pessoal:rotinas-whatsapp` (`/<plugin>:<pasta>`, e o
//   `name` do frontmatter igual à pasta).
// - O servidor do plugin (`WA_INSTALACAO=plugin`) não serve a skill pelo MCP: o plugin já traz a dele, e a doc avisa que a skill
//   nos dois lugares aparece duas vezes. A extensão (`.mcpb`) e a cópia `whatsapp` continuam servindo.
// - A ordem nova da skill: instalar o plugin, ligar a atualização automática, as leituras liberadas, tirar a cópia antiga, parear e
//   o resto como antes. Cada passo que muda algo pede o sim do aluno.
// Seams: as pastas (fonte e cópia, com `diferencas` de scripts/copiar-plugin.mjs), o script de cópia (pastas temporárias), o
// `skillsDoPacote` com o ambiente, o `montar` com `WA_INSTALACAO`, o texto do SKILL.md e os textos do servidor.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "node:test";
import { SEM_FORMULARIO_NESTE_APP } from "../src/ferramentas/leitura.ts";
import { INSTRUCOES } from "../src/servidor.ts";
import { skillsDoPacote } from "../src/skills.ts";
import { montar } from "./ajuda.ts";
// @ts-expect-error: script .mjs sem tipos (o mesmo do postbuild)
import { diferencas } from "../scripts/copiar-plugin.mjs";
// @ts-expect-error: script .mjs sem tipos (o mesmo do postbuild)
import { copiarSkillsDoPlugin, SKILLS_DO_PLUGIN } from "../scripts/copiar-skills-do-plugin.mjs";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(RAIZ, "..");
const PASTA_DAS_SKILLS = join(REPO, "plugin", "skills");
const plugin = JSON.parse(readFileSync(join(REPO, "plugin", ".claude-plugin", "plugin.json"), "utf8")) as { name: string; skills?: unknown };
const mercado = JSON.parse(readFileSync(join(REPO, ".claude-plugin", "marketplace.json"), "utf8")) as { name: string };
const gancho = JSON.parse(readFileSync(join(REPO, "plugin", "hooks", "leituras.json"), "utf8")) as { leituras: string[] };
const SKILL_MD = readFileSync(join(RAIZ, "skills", "primeiros-passos", "SKILL.md"), "utf8");

/** O `name` do frontmatter de um SKILL.md. */
function nomeNoFrontmatter(texto: string): string | undefined {
  const frontmatter = texto.startsWith("---\n") ? texto.slice(4, texto.indexOf("\n---", 4)) : "";
  return /^name:\s*(\S+)\s*$/m.exec(frontmatter)?.[1];
}

/** Os passos do SKILL.md: o número, o título e o texto até o próximo passo. */
function passos(texto: string): Array<{ n: number; titulo: string; bloco: string }> {
  const partes = texto.split(/^### Passo (\d+)\. (.+)$/m);
  const saida: Array<{ n: number; titulo: string; bloco: string }> = [];
  for (let i = 1; i < partes.length; i += 3) saida.push({ n: Number(partes[i]), titulo: partes[i + 1]!, bloco: (partes[i + 2] ?? "").split(/^## /m)[0]! });
  return saida;
}

describe("0.32.0: as duas skills vêm no plugin, iguais à fonte", () => {
  it("a lista de skills do plugin: primeiros-passos (de mcp/skills) e rotinas-whatsapp (de skill/), e mais nenhuma", () => {
    assert.deepEqual(
      (SKILLS_DO_PLUGIN as Array<{ nome: string; fonte: string }>).map((s) => [s.nome, s.fonte]),
      [
        ["primeiros-passos", join(RAIZ, "skills", "primeiros-passos")],
        ["rotinas-whatsapp", join(REPO, "skill", "rotinas-whatsapp")],
      ],
    );
    assert.deepEqual(readdirSync(PASTA_DAS_SKILLS).filter((n) => !n.startsWith(".")).sort(), ["primeiros-passos", "rotinas-whatsapp"]);
  });

  for (const nome of ["primeiros-passos", "rotinas-whatsapp"]) {
    it(`${nome}: a cópia do plugin é a fonte, arquivo por arquivo (se não for, rode \`npm run build\`)`, () => {
      const { fonte } = (SKILLS_DO_PLUGIN as Array<{ nome: string; fonte: string }>).find((s) => s.nome === nome)!;
      const restou = diferencas(fonte, join(PASTA_DAS_SKILLS, nome)) as string[];
      assert.deepEqual(restou, [], `plugin/skills/${nome} difere da fonte: ${restou.join(", ")} (rode \`npm run build\`)`);
    });
  }

  it("os nomes no Claude Code: whatsapp-pessoal:primeiros-passos e whatsapp-pessoal:rotinas-whatsapp (o name do frontmatter é o da pasta)", () => {
    // Doc (plugins/components, Skills): o comando é `/<plugin>:<pasta>`, e o `name` do frontmatter troca só o último pedaço.
    assert.equal(plugin.name, "whatsapp-pessoal");
    assert.equal(plugin.skills, undefined, "a pasta padrão `skills/` basta; a chave `skills` do plugin.json só somaria outras");
    const nomes = readdirSync(PASTA_DAS_SKILLS)
      .sort()
      .map((pasta) => {
        const nome = nomeNoFrontmatter(readFileSync(join(PASTA_DAS_SKILLS, pasta, "SKILL.md"), "utf8"));
        assert.equal(nome, pasta, `o name do frontmatter de ${pasta}`);
        return `${plugin.name}:${nome}`;
      });
    assert.deepEqual(nomes, ["whatsapp-pessoal:primeiros-passos", "whatsapp-pessoal:rotinas-whatsapp"]);
  });

  it("a cópia vai no git (não está no .gitignore, ao contrário de plugin/server) e o build a gera", () => {
    const ignorados = readFileSync(join(REPO, ".gitignore"), "utf8").split("\n").map((l) => l.trim());
    for (const padrao of ["plugin/skills/", "plugin/skills", "plugin/", "plugin"]) assert.ok(!ignorados.includes(padrao), padrao);
    const scripts = (JSON.parse(readFileSync(join(RAIZ, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
    assert.match(scripts.postbuild ?? "", /node scripts\/copiar-skills-do-plugin\.mjs/);
  });
});

describe("0.32.0: o script que copia as skills para o plugin (scripts/copiar-skills-do-plugin.mjs)", () => {
  const pastas: string[] = [];
  afterEach(() => {
    for (const p of pastas.splice(0)) rmSync(p, { recursive: true, force: true });
  });
  const pasta = () => {
    const p = mkdtempSync(join(tmpdir(), "wa-skills-plugin-"));
    pastas.push(p);
    return p;
  };

  it("copia cada skill inteira, apaga a skill e o arquivo que sobraram da cópia anterior, e a conferência fecha", () => {
    const base = pasta();
    const a = join(base, "fonte-a");
    const b = join(base, "fonte-b");
    mkdirSync(join(b, "references"), { recursive: true });
    mkdirSync(a, { recursive: true });
    writeFileSync(join(a, "SKILL.md"), "---\nname: a\n---\nA");
    writeFileSync(join(b, "SKILL.md"), "---\nname: b\n---\nB");
    writeFileSync(join(b, "references", "x.md"), "x");
    const destino = join(base, "plugin", "skills");
    mkdirSync(join(destino, "a"), { recursive: true });
    mkdirSync(join(destino, "velha"), { recursive: true });
    writeFileSync(join(destino, "a", "sobrou.md"), "sobrou");
    writeFileSync(join(destino, "velha", "SKILL.md"), "velha");
    const copiadas = copiarSkillsDoPlugin(
      [
        { nome: "a", fonte: a },
        { nome: "b", fonte: b },
      ],
      destino,
    ) as string[];
    assert.deepEqual(copiadas, ["a/SKILL.md", "b/SKILL.md", "b/references/x.md"]);
    assert.deepEqual(readdirSync(destino).sort(), ["a", "b"]);
    assert.ok(!existsSync(join(destino, "a", "sobrou.md")));
    assert.deepEqual(diferencas(b, join(destino, "b")), []);
  });

  it("para e diz por quê: fonte sem SKILL.md, ou o name do frontmatter diferente da pasta", () => {
    const base = pasta();
    mkdirSync(join(base, "sem"), { recursive: true });
    writeFileSync(join(base, "sem", "LEIA.md"), "nada");
    assert.throws(() => copiarSkillsDoPlugin([{ nome: "sem", fonte: join(base, "sem") }], join(base, "destino")), /sem SKILL\.md/);
    mkdirSync(join(base, "outra"), { recursive: true });
    writeFileSync(join(base, "outra", "SKILL.md"), "---\nname: diferente\n---\n");
    assert.throws(() => copiarSkillsDoPlugin([{ nome: "outra", fonte: join(base, "outra") }], join(base, "destino")), /name/);
  });
});

describe("0.32.0: quem serve a skill pelo MCP (a extensão sim; o servidor do plugin não, para ela não aparecer duas vezes)", () => {
  it("o ambiente do plugin (WA_INSTALACAO=plugin) não serve skill; o da extensão e o da cópia whatsapp servem primeiros-passos", () => {
    assert.equal(skillsDoPacote(() => {}, { env: { WA_INSTALACAO: "plugin" } }), undefined);
    assert.equal(skillsDoPacote(() => {}, { env: { WA_INSTALACAO: "PLUGIN" } }), undefined);
    assert.deepEqual(skillsDoPacote(() => {}, { env: { WA_INSTALACAO: "extensao" } })?.nomes, ["primeiros-passos"]);
    assert.deepEqual(skillsDoPacote(() => {}, { env: {} })?.nomes, ["primeiros-passos"]);
  });

  it("o servidor montado com WA_INSTALACAO=plugin no ambiente sobe sem skill, e as ferramentas continuam as mesmas", async () => {
    const antes = process.env.WA_INSTALACAO;
    process.env.WA_INSTALACAO = "plugin";
    try {
      const m = await montar();
      try {
        assert.equal(m.ctx.skills, undefined);
      } finally {
        await m.fechar();
      }
    } finally {
      if (antes === undefined) delete process.env.WA_INSTALACAO;
      else process.env.WA_INSTALACAO = antes;
    }
  });
});

describe("0.32.0: o Primeiros passos novo", () => {
  const lista = passos(SKILL_MD);
  const passo = (palavra: RegExp) => {
    const achado = lista.find((p) => palavra.test(p.titulo));
    assert.ok(achado, `sem o passo ${palavra}`);
    return achado.bloco;
  };

  it("a ordem nova: instalar o plugin, ligar a atualização, as leituras, tirar a cópia antiga, parear e o resto como antes", () => {
    assert.deepEqual(lista.map((p) => p.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const titulos = lista.map((p) => p.titulo.toLowerCase());
    for (const [i, palavra] of ["plugin", "atualização automática", "leituras", "cópia antiga", "código", "grupos", "envio", "teste", "robô", "pedidos"].entries()) {
      assert.ok(titulos[i]!.includes(palavra), `passo ${i + 1}: ${titulos[i]}`);
    }
    for (const { n, bloco } of lista) assert.match(bloco, /\*\*Como conferir:\*\*/, `passo ${n} sem "Como conferir"`);
  });

  it("os passos que mudam algo no computador do aluno pedem o sim dele antes (instalar, atualização, cópia antiga)", () => {
    for (const palavra of [/plugin/, /atualização automática/, /cópia antiga/]) assert.match(passo(palavra), /\*\*Só com o sim do aluno/, `${palavra}`);
    assert.match(SKILL_MD, /cada passo que muda alguma coisa no computador do aluno/i);
  });

  it("passo 1: confere se o plugin já está e ensina a instalar pela aba Code (os dois caminhos), com o marketplace thaleslaray/whatsapp-claude", () => {
    const p = passo(/plugin/);
    assert.equal(mercado.name, "whatsapp-claude");
    for (const trecho of [
      "mcp__plugin_whatsapp-pessoal_whatsapp__",
      "whatsapp-pessoal:primeiros-passos",
      "claude plugin list",
      "whatsapp-pessoal@whatsapp-claude",
      "/plugin marketplace add thaleslaray/whatsapp-claude",
      "/plugin install whatsapp-pessoal@whatsapp-claude",
      "claude plugin install whatsapp-pessoal --marketplace thaleslaray/whatsapp-claude",
      "/reload-plugins",
      "Add plugins",
      "Node 22",
    ]) {
      assert.ok(p.includes(trecho), `o passo 1 não tem "${trecho}"`);
    }
    assert.ok(!SKILL_MD.includes("add-json"), "a cópia manual (claude mcp add-json) não é mais ensinada");
  });

  it("passo 2: liga a atualização automática pelo jeito documentado, mostrando antes o que muda, e ensina o clique se não der", () => {
    const p = passo(/atualização automática/);
    for (const trecho of ["extraKnownMarketplaces", '"autoUpdate": true', '"whatsapp-claude"', '"repo": "thaleslaray/whatsapp-claude"', "settings.json", "known_marketplaces.json", "/plugin", "**Marketplaces**", "Plugin updated", "/reload-plugins"]) {
      assert.ok(p.includes(trecho), `o passo 2 não tem "${trecho}"`);
    }
    assert.match(p, /mostre[^.]*exatamente/i);
    assert.match(p, /nada mais (no arquivo )?muda/i);
  });

  it("passo 3: as leituras vêm liberadas e mandar, editar e apagar pedem o sim no formulário (as citadas batem com a lista do gancho)", () => {
    const p = passo(/leituras/);
    for (const leitura of ["wa_estado", "wa_ler_conversa", "wa_buscar", "wa_listar_conversas"]) {
      assert.ok(p.includes(`\`${leitura}\``), leitura);
      assert.ok(gancho.leituras.includes(leitura), `${leitura} não está na lista do gancho`);
    }
    for (const escrita of ["wa_responder", "wa_editar", "wa_apagar"]) {
      assert.ok(p.includes(`\`${escrita}\``), escrita);
      assert.ok(!gancho.leituras.includes(escrita), `${escrita} está na lista do gancho`);
    }
    assert.match(p, /formulário/);
    assert.match(p, /permissão do Claude Code/);
  });

  it("passo 4: tira a cópia whatsapp (escopo user) com o sim, ensina a desativar a extensão, e diz que os dados e o login não mudam", () => {
    const p = passo(/cópia antiga/);
    for (const trecho of ["claude mcp get whatsapp", "claude mcp remove whatsapp -s user", "mcp__whatsapp__", "mcp__WhatsApp_pessoal__", "Configurações > Extensões", "pasta do sistema", "~/Library/Application Support/whatsapp-claude", "%LOCALAPPDATA%\\whatsapp-claude"]) {
      assert.ok(p.includes(trecho), `o passo 4 não tem "${trecho}"`);
    }
    assert.match(p, /os dados e o login não mudam/i);
  });

  it("a tabela de onde o aluno está leva a cada passo novo, e o parear vem depois", () => {
    const tabela = SKILL_MD.slice(SKILL_MD.indexOf("## Onde o aluno está"), SKILL_MD.indexOf("## Os passos"));
    for (let n = 1; n <= 10; n++) assert.match(tabela, new RegExp(`Passo ${n}\\b`), `a tabela não leva ao passo ${n}`);
    assert.ok(tabela.indexOf("Passo 1") < tabela.indexOf("Passo 5"));
  });

  it("a descrição dispara com as frases de antes e fala do plugin e da atualização", () => {
    const frontmatter = SKILL_MD.split("---")[1] ?? "";
    for (const frase of ["me ajuda a começar com o WhatsApp", "primeiros passos", "plugin", "atualização automática", "cópia antiga"]) assert.ok(frontmatter.includes(frase), frase);
  });
});

describe("0.32.0: os textos do servidor ensinam o plugin como caminho principal", () => {
  it("o app sem formulário: confirmar pela cópia do plugin; a cópia whatsapp fica como alternativa; sem o comando do README", () => {
    for (const texto of [SEM_FORMULARIO_NESTE_APP, INSTRUCOES.split("\n").find((l) => l.startsWith("- App sem formulário")) ?? ""]) {
      assert.match(texto, /plugin whatsapp-pessoal/);
      assert.match(texto, /thaleslaray\/whatsapp-claude/);
      assert.ok(texto.indexOf("plugin whatsapp-pessoal") < texto.indexOf("nome whatsapp"), "o plugin vem antes da cópia antiga");
      assert.doesNotMatch(texto, /comando do README/);
    }
  });

  it("a linha da skill nas instruções: o plugin traz a skill (whatsapp-pessoal:primeiros-passos) e a extensão continua entregando", () => {
    const linha = INSTRUCOES.split("\n").find((l) => l.includes("primeiros-passos")) ?? "";
    assert.match(linha, /whatsapp-pessoal:primeiros-passos/);
    assert.match(linha, /instalar o plugin/);
    assert.match(linha, /atualização automática/);
  });
});
