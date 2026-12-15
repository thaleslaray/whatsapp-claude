// 0.32.0, ticket 04: a publicação leva o plugin.
// - A lista da publicação (`liberar.json`, que só existe no projeto de trabalho) leva o marketplace (`.claude-plugin/`) e o plugin
//   (`plugin/`: o gancho, as skills e o servidor pronto que as provas geram no build).
// - O servidor pronto (`plugin/server/`) fica fora do git do projeto de trabalho. Na cópia, uma troca tira a linha dele do
//   `.gitignore`, e o commit da publicação (`git add -A` no modelo) passa a versioná-lo. Os outros gerados continuam ignorados.
// - As travas de senha e de palavra proibida da publicação correm na cópia ANTES das provas, quando o `plugin/server/` ainda não
//   existe. Por isso uma prova empacota o plugin pronto (`plugin-whatsapp-pessoal.zip`), e o pacote passa pelas mesmas travas;
//   o zip não vai ao modelo. A exceção do gitleaks é só a regra `gcp-api-key` no `server/index.mjs` de dentro dele, a mesma do
//   `.mcpb`: um texto do dicionário do protocolo binário do WhatsApp (da Baileys), não uma chave.
// - A release continua trazendo o `.mcpb`, o `.sha256` e a skill avulsa, e confere que a versão do plugin é a do manifest e a
//   da marca.
// - README e INSTALL ensinam o plugin como caminho principal; o `.mcpb` continua documentado para a conversa comum do Desktop.
// Seams: os arquivos (liberar.json, .gitignore, release.yml, README, INSTALL, manifest) e o git de verdade, num repositório
// temporário, para o que o `.gitignore` da cópia ignora.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(RAIZ, "..");
const ler = (rel: string) => readFileSync(join(REPO, rel), "utf8");
const manifesto = JSON.parse(ler("mcp/mcpb/manifest.json")) as { version: string; long_description: string };
const plugin = JSON.parse(ler("plugin/.claude-plugin/plugin.json")) as { name: string; version: string };

type Troca = { de: string; para: string; regex?: boolean; arquivo?: string };
type Lista = {
  versao: string;
  levar: string[];
  naoLevar?: string[];
  trocas?: Troca[];
  segredosPermitidos?: string[];
  segredosExcecoes: Array<{ regra: string; caminho: string }>;
  provas: string[];
  pacotes: string[];
  limparDepoisDasProvas: string[];
};

// O liberar.json nunca vai para a cópia publicada: lá estes testes pulam (como o do roteiro de teste, em v0310-revisao).
const semLista = !existsSync(join(REPO, "liberar.json")) && "o liberar.json é do projeto de trabalho e não vai na cópia publicada";
const lista = (): Lista => JSON.parse(ler("liberar.json")) as Lista;

/** O glob da lista, como a doc da liberar descreve: `pasta/` leva a pasta inteira, `*` dentro de um nível, `**` atravessa pastas. */
const globRe = (g: string) =>
  new RegExp(
    "^" +
      g
        .split("**")
        .map((s) => s.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*"))
        .join(".*") +
      "(/.*)?$",
  );

/** Se um caminho da cópia entra pela lista: está em `levar`, não está num `!` de `levar` nem em `naoLevar`. */
function entra(l: Lista, caminho: string): boolean {
  const sim = l.levar.filter((g) => !g.startsWith("!")).map((g) => globRe(g.replace(/\/$/, "")));
  const nao = l.levar.filter((g) => g.startsWith("!")).flatMap((g) => [globRe("**/" + g.slice(1)), globRe(g.slice(1))]);
  const fora = ["liberar.json", ...(l.naoLevar ?? [])].map((g) => globRe(g.replace(/\/$/, "")));
  return sim.some((re) => re.test(caminho)) && !nao.some((re) => re.test(caminho)) && !fora.some((re) => re.test(caminho));
}

/** As trocas da lista aplicadas a um arquivo (com `^` e `$` por linha, como a liberar). */
function trocar(l: Lista, caminho: string, texto: string): { texto: string; vezes: number } {
  let vezes = 0;
  for (const t of l.trocas ?? []) {
    if (t.arquivo && !globRe(t.arquivo).test(caminho)) continue;
    const re = new RegExp(t.regex ? t.de : t.de.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), t.regex ? "gm" : "g");
    texto = texto.replace(re, () => {
      vezes++;
      return t.para;
    });
  }
  return { texto, vezes };
}

const pastas: string[] = [];
after(() => {
  for (const p of pastas.splice(0)) rmSync(p, { recursive: true, force: true });
});

/** Um repositório git temporário com um `.gitignore` e os arquivos dados; devolve quais o git ignora. */
function ignoradosPeloGit(gitignore: string, arquivos: string[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "wa-publicacao-"));
  pastas.push(dir);
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: dir }).status, 0, "git init");
  writeFileSync(join(dir, ".gitignore"), gitignore);
  for (const a of arquivos) {
    mkdirSync(dirname(join(dir, a)), { recursive: true });
    writeFileSync(join(dir, a), "x");
  }
  const r = spawnSync("git", ["check-ignore", "--", ...arquivos], { cwd: dir, encoding: "utf8" });
  assert.ok(r.status === 0 || r.status === 1, `git check-ignore: ${r.stderr}`);
  return r.stdout.split("\n").filter(Boolean).sort();
}

describe("0.32.0: o que a publicação leva", { skip: semLista }, () => {
  it("a lista leva o marketplace e o plugin inteiro (gancho, skills e o servidor pronto que as provas geram)", () => {
    const l = lista();
    assert.ok(l.levar.includes(".claude-plugin/"), "o marketplace");
    assert.ok(l.levar.includes("plugin/"), "o plugin");
    for (const caminho of [
      ".claude-plugin/marketplace.json",
      "plugin/.claude-plugin/plugin.json",
      "plugin/hooks/hooks.json",
      "plugin/hooks/leituras.json",
      "plugin/hooks/liberar-leituras.mjs",
      "plugin/skills/primeiros-passos/SKILL.md",
      "plugin/skills/rotinas-whatsapp/SKILL.md",
      "plugin/server/index.mjs",
      "plugin/server/wasm/x.wasm",
      "plugin/server/nativo/darwin-arm64/x.node",
      "mcp/src/stdio.ts",
      "skill/rotinas-whatsapp/SKILL.md",
      ".github/workflows/release.yml",
    ]) {
      assert.ok(entra(l, caminho), `${caminho} entra na cópia`);
    }
    for (const caminho of ["liberar.json", "docs/decisoes.md", ".scratch/robo-0.32/spec.md", "mcp/whatsapp-pessoal.mcpb", "rotinas-whatsapp.skill"]) {
      assert.ok(!entra(l, caminho), `${caminho} fica de fora`);
    }
    // O que vai no git do projeto de trabalho, e por isso chega à cópia pelo git archive (o servidor pronto vem do build).
    for (const caminho of [".claude-plugin/marketplace.json", "plugin/.claude-plugin/plugin.json", "plugin/hooks/leituras.json", "plugin/skills/primeiros-passos/SKILL.md"]) {
      assert.ok(existsSync(join(REPO, caminho)), caminho);
    }
  });

  it("o .gitignore da cópia deixa o plugin/server/ passar (a troca acha a linha uma vez) e continua ignorando os outros gerados", () => {
    const l = lista();
    const original = ler(".gitignore");
    const { texto: daCopia, vezes } = trocar(l, ".gitignore", original);
    assert.equal(vezes, 1, "a troca do .gitignore acha a linha plugin/server/ uma vez (lista desatualizada?)");
    assert.equal(trocar(l, "README.md", "plugin/server/\n").vezes, 0, "a troca vale só no .gitignore");
    const gerados = ["plugin/server/index.mjs", "plugin/server/nativo/darwin-arm64/x.node", "mcp/mcpb/server/index.mjs", "mcp/nativo/x.node", "mcp/src/ui-gerada.ts", "mcp/node_modules/x/index.js", "mcp/whatsapp-pessoal.mcpb"];
    const versionados = ["plugin/hooks/leituras.json", "plugin/skills/primeiros-passos/SKILL.md", ".claude-plugin/marketplace.json"];
    // No projeto de trabalho, o git não versiona a cópia do servidor (decisões do ticket 01).
    assert.deepEqual(ignoradosPeloGit(original, [...gerados, ...versionados]), [...gerados].sort());
    // Na cópia, o commit da publicação (`git add -A`) versiona o servidor pronto, e só ele dos gerados.
    assert.deepEqual(ignoradosPeloGit(daCopia, [...gerados, ...versionados]), gerados.filter((g) => !g.startsWith("plugin/")).sort());
    assert.match(daCopia, /^# plugin\/server\/ vai versionado aqui/m, "a cópia diz por que a linha saiu");
  });

  it("uma prova empacota o plugin pronto, depois do build, e o pacote passa pelas travas; o zip não vai ao modelo", () => {
    const l = lista();
    const zip = "plugin-whatsapp-pessoal.zip";
    const iCheck = l.provas.indexOf("cd mcp && npm run check");
    const iZip = l.provas.findIndex((p) => p.startsWith(`zip -qrX ${zip} plugin `));
    assert.ok(iCheck >= 0 && iZip > iCheck, "o zip vem depois do build (o npm run check gera plugin/server)");
    assert.ok(l.pacotes.includes(zip), "o zip é um pacote: segredo e palavra proibida conferidos dentro dele");
    assert.ok(l.limparDepoisDasProvas.includes(zip), "o zip não vai ao modelo");
    for (const p of ["mcp/whatsapp-pessoal.mcpb", "rotinas-whatsapp.skill"]) assert.ok(l.pacotes.includes(p), `${p} continua conferido`);
  });

  it("a exceção do gitleaks no plugin é só a regra gcp-api-key no index.mjs, como no .mcpb, e não há caminho liberado para qualquer regra", () => {
    const l = lista();
    assert.equal(l.segredosPermitidos, undefined, "nada de segredosPermitidos (qualquer regra)");
    const doPlugin = l.segredosExcecoes.filter((x) => x.caminho.startsWith("plugin"));
    assert.deepEqual(doPlugin, [{ regra: "gcp-api-key", caminho: "plugin-whatsapp-pessoal.zip!/plugin/server/index.mjs" }]);
    assert.ok(l.segredosExcecoes.some((x) => x.regra === "gcp-api-key" && x.caminho === "mcp/whatsapp-pessoal.mcpb!/server/index.mjs"), "a do .mcpb");
    for (const x of l.segredosExcecoes) assert.ok(!x.caminho.includes("**") && x.caminho !== "*", `exceção larga demais: ${x.caminho}`);
  });

  it("a versão da lista é a do manifest e a do plugin (o ticket 05 muda as três juntas)", () => {
    assert.equal(lista().versao, manifesto.version);
    assert.equal(plugin.version, manifesto.version);
  });
});

describe("0.32.0: a release", () => {
  const release = ler(".github/workflows/release.yml");

  it("confere que a versão do plugin é a do manifest e a da marca, antes de testar", () => {
    assert.match(release, /require\('\.\/plugin\/\.claude-plugin\/plugin\.json'\)\.version/);
    assert.match(release, /if \[ "\$marca" != "\$manifest" \]/);
    assert.match(release, /if \[ "\$plugin" != "\$manifest" \]/);
    assert.ok(release.indexOf('"$plugin" != "$manifest"') < release.indexOf("npm ci"), "a conferência vem antes de instalar");
    assert.match(release, /plugin\/server\/index\.mjs/, "e que o plugin traz o servidor pronto");
  });

  it("continua trazendo o .mcpb, o resumo de conferência e a skill avulsa", () => {
    for (const anexo of ["dist/whatsapp-pessoal.mcpb", "dist/whatsapp-pessoal.mcpb.sha256", "dist/rotinas-whatsapp.skill"]) {
      assert.ok(release.includes(`            ${anexo}\n`), `anexo ${anexo}`);
    }
    assert.match(release, /npm run pack/);
    assert.match(release, /zip -qrX \.\.\/dist\/rotinas-whatsapp\.skill rotinas-whatsapp/);
  });
});

describe("0.32.0: README, INSTALL e o manifest ensinam o plugin", () => {
  const readme = ler("README.md");
  const install = ler("INSTALL.md");

  it("README: o plugin é o caminho principal, com o marketplace, a instalação, a atualização automática e o Node 22", () => {
    const ini = readme.indexOf("### Pelo plugin do Claude Code (0.32.0)");
    assert.ok(ini > 0 && ini < readme.indexOf("### Pela extensão do Claude Desktop"), "o plugin vem antes da extensão");
    const secao = readme.slice(ini, readme.indexOf("\n### ", ini + 10));
    for (const trecho of [
      "/plugin marketplace add thaleslaray/whatsapp-claude",
      "/plugin install whatsapp-pessoal@whatsapp-claude",
      "claude plugin marketplace add thaleslaray/whatsapp-claude",
      "claude plugin install whatsapp-pessoal@whatsapp-claude --scope user",
      "**Marketplaces**",
      "atualização automática",
      "Node 22 ou mais novo",
      "whatsapp-pessoal:primeiros-passos",
    ]) {
      assert.ok(secao.includes(trecho), `a seção do plugin não tem "${trecho}"`);
    }
    const mercado = secao.indexOf("claude plugin marketplace update whatsapp-claude");
    const doPlugin = secao.indexOf("claude plugin update whatsapp-pessoal@whatsapp-claude");
    assert.ok(mercado > 0 && doPlugin > mercado, "à mão, o marketplace antes do plugin");
    assert.match(secao, /primeiro o marketplace e depois o plugin/);
    assert.match(readme, /Node 22 ou mais novo/);
    assert.doesNotMatch(readme, /\| Node \| Não precisa/, "o plugin precisa do Node do computador");
  });

  it("README: o .mcpb continua documentado, para a conversa comum do Desktop", () => {
    const ini = readme.indexOf("### Pela extensão do Claude Desktop (`.mcpb`), para a conversa comum");
    assert.ok(ini > 0);
    const secao = readme.slice(ini, readme.indexOf("\n## ", ini));
    for (const trecho of ["#### Instalação manual", "whatsapp-pessoal.mcpb", "releases/latest", "conversa comum"]) assert.ok(secao.includes(trecho), trecho);
  });

  it("INSTALL: o agente instala o plugin (marketplace e plugin), confere o Node 22, não tira a cópia antiga sozinho e deixa a extensão como opção", () => {
    for (const trecho of [
      "claude plugin marketplace add thaleslaray/whatsapp-claude && claude plugin install whatsapp-pessoal@whatsapp-claude",
      "/plugin marketplace add thaleslaray/whatsapp-claude",
      "/plugin install whatsapp-pessoal@whatsapp-claude",
      "Node 22 ou mais novo",
      "**Marketplaces**",
      "a skill Primeiros passos tira a cópia antiga",
      "whatsapp-pessoal.mcpb.sha256",
      "código de 8 letras",
    ]) {
      assert.ok(install.includes(trecho), `o INSTALL não tem "${trecho}"`);
    }
    const mercado = install.indexOf("claude plugin marketplace update whatsapp-claude");
    assert.ok(mercado > 0 && install.indexOf("claude plugin update whatsapp-pessoal@whatsapp-claude") > mercado, "à mão, o marketplace antes do plugin");
    assert.ok(!install.includes("claude mcp add-json --scope user"), "o comando antigo não é mais ensinado");
    assert.ok(!install.includes("claude mcp remove"), "quem tira a cópia antiga é a skill, com o sim");
    assert.ok(!/cp -R "\$TMP\/rotinas-whatsapp" ~\/\.claude\/skills/.test(install), "com o plugin, a skill avulsa apareceria duas vezes");
  });

  it("manifest: o long_description não manda mais rodar o comando; ensina o plugin e a migração", () => {
    const ld = manifesto.long_description;
    assert.doesNotMatch(ld, /README traz o comando|o comando está no README|ligue a extensão também no Claude Code/);
    assert.match(ld, /plugin whatsapp-pessoal/);
    assert.match(ld, /thaleslaray\/whatsapp-claude/);
    assert.match(ld, /Node 22 ou mais novo/);
    assert.match(ld, /tira a cópia antiga/);
  });
});
