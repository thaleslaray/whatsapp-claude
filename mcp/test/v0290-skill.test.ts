// 0.29.0, ticket 01: a skill "Primeiros passos" entregue pela extensão de skills do protocolo (SEP-2640), com a medição
// de listagem e leitura e a contagem no wa_estado. Cliente falso (o app) e socket falso.
// Seams: `skills/list`, `skills/get` e `resources/read skill://` pelo cliente MCP (SkillsClient do SDK, que confere o
// manifesto com SHA-256; era de 2026, de 2025 e só 2025; cliente que não conhece skills), o texto do SKILL.md (J2), a
// caixa-preta e o arquivo de uso na pasta de logs, e o `wa_estado` (na dona e pela cópia leitora).

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, type Dirent } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { CaixaPreta } from "../src/caixa-preta.ts";
import { INSTRUCOES } from "../src/servidor.ts";
import { VERSAO_SERVIDOR } from "../src/versao.ts";
import { conectar, conectarCliente, montar, type Montagem, type OpcoesCliente } from "./ajuda.ts";

const montagens: Montagem[] = [];
const fechamentos: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const f of fechamentos.splice(0).reverse()) await f();
  for (const m of montagens.splice(0).reverse()) await m.fechar();
});

async function cliente(m: Montagem, opcoes: OpcoesCliente = {}) {
  const c = await conectarCliente(m.ctx, opcoes);
  fechamentos.push(c.fechar);
  return c;
}

async function montagem(): Promise<Montagem> {
  const m = await montar();
  montagens.push(m);
  return m;
}

describe("J1: a skill Primeiros passos chega a um cliente que conhece skills", () => {
  for (const [era, opcoes] of [
    ["2026", { moderno: true }],
    ["2025, servida com a de 2026", { moderno: false }],
    ["só 2025", { so2025: true }],
  ] as Array<[string, OpcoesCliente]>) {
    it(`era ${era}: skills/list traz primeiros-passos e o SKILL.md confere com o manifesto (SHA-256)`, async () => {
      const m = await montagem();
      const { cliente: c } = await cliente(m, opcoes);
      const skills = new SkillsClient(c);
      assert.equal(skills.supported, true, "o servidor não declarou a extensão de skills");
      const { skills: lista } = await skills.list();
      assert.deepEqual(
        lista.map((s) => s.frontmatter.name),
        ["primeiros-passos"],
      );
      const arquivo = await skills.read(lista[0]!);
      assert.equal(arquivo.verified, true);
      assert.equal(arquivo.uri, "skill://primeiros-passos/SKILL.md");
      assert.match(arquivo.body ?? "", /# Primeiros passos com o WhatsApp/);
    });
  }
});

describe("J1: quem não conhece skills não quebra, e o turno do robô não ganha nada", () => {
  it("um cliente que não fala de skills vê as mesmas ferramentas e roteiros de um servidor sem skill, e o wa_estado responde", async () => {
    const com = await montagem();
    const sem = await montar({ skills: null });
    montagens.push(sem);
    for (const opcoes of [{ moderno: true }, { so2025: true }] as OpcoesCliente[]) {
      const { cliente: a } = await cliente(com, opcoes);
      const { cliente: b } = await cliente(sem, opcoes);
      const nomes = async (c: typeof a) => (await c.listTools()).tools.map((t) => t.name).sort();
      assert.deepEqual(await nomes(a), await nomes(b));
      assert.deepEqual((await a.listPrompts()).prompts.map((p) => p.name).sort(), (await b.listPrompts()).prompts.map((p) => p.name).sort());
      const estado = await a.callTool({ name: "wa_estado", arguments: {} });
      assert.ok(!estado.isError, JSON.stringify(estado.content));
    }
  });

  it("sem skill (null), o servidor não declara a extensão e a lista vem vazia", async () => {
    const m = await montar({ skills: null });
    montagens.push(m);
    const { cliente: c } = await cliente(m, { moderno: true });
    const skills = new SkillsClient(c);
    assert.equal(skills.supported, false);
    assert.deepEqual((await skills.list()).skills, []);
  });

  for (const [nome, valor] of [
    ["WA_TOKEN_DO_TURNO", "0123456789abcdef0123456789abcdef"],
    ["WA_SO_LEITOR", "1"],
  ] as Array<[string, string]>) {
    it(`a cópia de um turno do robô (${nome} no ambiente) não serve skill`, async () => {
      const antes = process.env[nome];
      process.env[nome] = valor;
      try {
        const m = await montagem();
        assert.equal(m.ctx.skills, undefined);
      } finally {
        if (antes === undefined) delete process.env[nome];
        else process.env[nome] = antes;
      }
    });
  }
});

// ---------- J2: o conteúdo, sem dado nenhum do dono ----------

const PASTA_DA_SKILL = new URL("../skills/primeiros-passos/", import.meta.url);
/** Todos os arquivos da skill (SKILL.md e os de apoio), com o caminho relativo. */
function arquivosDaSkill(): Array<[string, string]> {
  return (readdirSync(PASTA_DA_SKILL, { recursive: true, withFileTypes: true }) as Dirent[])
    .filter((d) => d.isFile())
    .map((d) => {
      const caminho = join(d.parentPath, d.name);
      return [caminho, readFileSync(caminho, "utf8")] as [string, string];
    });
}
const SKILL_MD = readFileSync(new URL("SKILL.md", PASTA_DA_SKILL), "utf8");

/** 0.32.0: o repositório público do marketplace, que o "Primeiros passos" ensina a adicionar. */
const MARKETPLACE = "thaleslaray/whatsapp-claude";

describe("J2: a skill não tem nenhum dado do dono", () => {
  // O número do dono em qualquer formato: com ou sem +55, DDD entre parênteses, espaço, ponto ou hífen entre os dígitos.
  const NUMERO = /(?:\+?\s*55[\s.()-]*)?\(?\s*21\s*\)?[\s.-]*9[\s.-]*9[\s.-]*0[\s.-]*0[\s.-]*0[\s.-]*1[\s.-]*2[\s.-]*3[\s.-]*4/;
  const SO_O_CELULAR = /9[\s.-]*9[\s.-]*0[\s.-]*0[\s.-]*0[\s.-]*1[\s.-]*2[\s.-]*3[\s.-]*4/;
  const PROIBIDOS: Array<[string, RegExp]> = [
    ["número do dono", NUMERO],
    ["celular do dono sem DDD", SO_O_CELULAR],
    ["nome do dono", /thales/i],
    ["sobrenome do dono", /laray/i],
    ["grupos do dono (prefixo EA -)", /\bEA\s+-/],
    ["pasta de usuário do dono", /\/Users\/[a-z]/i],
    ["pasta do cérebro do dono", /~\/workspace\//i],
    ["e-mail do dono", /@exemplo\.com\.br/i],
  ];

  it("o detector pega o número do dono nos formatos comuns (fonte independente: os formatos escritos à mão)", () => {
    for (const formato of ["+55 21 99000-1234", "5521990001234", "(21) 99000-1234", "21990001234", "+55 (21) 9 9000-1234", "99000-1234", "990001234", "21 99000 1234"]) {
      assert.ok(NUMERO.test(formato) || SO_O_CELULAR.test(formato), formato);
    }
  });

  it("nenhum arquivo da skill traz número, nome, grupos, pastas ou e-mail do dono", () => {
    const arquivos = arquivosDaSkill();
    assert.ok(arquivos.length >= 1);
    for (const [caminho, texto] of arquivos) {
      // 0.32.0: o endereço público do marketplace (o repositório no GitHub) é do produto, não dado do dono; ele sai antes da busca.
      const semOMarketplace = texto.replaceAll(MARKETPLACE, "");
      for (const [o_que, padrao] of PROIBIDOS) assert.doesNotMatch(semOMarketplace, padrao, `${o_que} em ${caminho}`);
    }
  });

  it("0.32.0: o único nome do dono que fica é o do repositório público do marketplace, e é o do plugin.json", () => {
    const plugin = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "plugin", ".claude-plugin", "plugin.json"), "utf8")) as { repository: string };
    assert.equal(plugin.repository, `https://github.com/${MARKETPLACE}.git`);
    assert.ok(SKILL_MD.includes(MARKETPLACE));
  });

  it("dentro dos limites do Claude Code para skill de servidor: 100 KB por arquivo e 400 KB por skill", () => {
    let total = 0;
    for (const [caminho, texto] of arquivosDaSkill()) {
      const bytes = Buffer.byteLength(texto);
      assert.ok(bytes <= 100 * 1024, `${caminho}: ${bytes} bytes`);
      total += bytes;
    }
    assert.ok(total <= 400 * 1024, `skill com ${total} bytes`);
  });
});

describe("o conteúdo da skill segue a spec 0.29.0", () => {
  const frontmatter = SKILL_MD.split("---")[1] ?? "";

  it("nome curto primeiros-passos e uma descrição que dispara com as frases do aluno", () => {
    assert.match(frontmatter, /^name: primeiros-passos$/m);
    for (const frase of ["me ajuda a começar com o WhatsApp", "como configuro o WhatsApp", "primeiros passos", "o que faço depois de instalar"]) {
      assert.ok(frontmatter.includes(frase), `a descrição não tem "${frase}"`);
    }
  });

  it("os passos da spec, em ordem, cada um com o seu \"Como conferir\"", () => {
    const passos = [...SKILL_MD.matchAll(/^### Passo (\d+)\. (.+)$/gm)].map((m) => [Number(m[1]), m[2]!] as const);
    // 0.32.0: os 7 passos de antes seguem, na mesma ordem, depois dos 4 do plugin (instalar, atualização, leituras, cópia
    // antiga; test/v0320-skills.test.ts); o "ligar no Claude Code" virou instalar o plugin.
    assert.deepEqual(passos.map(([n]) => n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const titulos = passos.map(([, t]) => t.toLowerCase());
    // 0.31.0: o pareamento é pelo código (antes, pelo QR).
    for (const [i, palavra] of ["plugin", "atualização", "leituras", "cópia antiga", "código", "grupos", "envio", "teste", "robô", "pedidos"].entries()) assert.ok(titulos[i]!.includes(palavra), `passo ${i + 1}: ${titulos[i]}`);
    const blocos = SKILL_MD.split(/^### Passo \d+\. /m).slice(1);
    for (const [i, bloco] of blocos.entries()) assert.match(bloco, /\*\*Como conferir:\*\*/, `passo ${i + 1} sem "Como conferir"`);
  });

  it("confere pelos campos reais do wa_estado", () => {
    for (const campo of ["situacao", "conectado", "grupos_escolhidos", "envio_ligado", "robo.ligado", "robo.pasta_do_robo", "este_app.formulario", "respostas_hoje", "dono.numero"]) {
      assert.ok(SKILL_MD.includes(`\`${campo}\``), `a skill não usa o campo ${campo}`);
    }
  });

  it("regra 1: lê o wa_estado primeiro e começa pelo primeiro passo que falta", () => {
    assert.match(SKILL_MD, /\*\*Leia o estado primeiro\.\*\*[^\n]*`wa_estado`[^\n]*primeiro passo que ainda falta/);
  });

  it("regra 2: nada muda sem o formulário (0.31.0: o pareamento também; sem cartão, QR nem wa_confirmar)", () => {
    assert.match(SKILL_MD, /\*\*Nunca contorne uma confirmação\.\*\*/);
    assert.match(SKILL_MD, /passa pelo formulário do app, e quem decide é o aluno/);
    assert.match(SKILL_MD, /Não existe frase de confirmação pelo chat: nunca confirme no lugar dele/);
    // Nenhuma ferramenta do cartão (que saiu com a tela) é ensinada ao modelo.
    for (const so_do_cartao of ["wa_confirmar", "wa_cancelar", "wa_qr", "_tela", "aguardando_qr", "este_app.cartao"]) assert.ok(!SKILL_MD.includes(so_do_cartao), so_do_cartao);
    // O QR e o cartão só aparecem na frase que diz que não existem.
    assert.doesNotMatch(SKILL_MD.replace("Não existe QR nem cartão.", ""), /\bQR\b|cartão/);
  });

  it("o passo do pareamento (0.31.0; o 5 desde a 0.32.0): pelo código, com o número no formulário e o código na resposta", () => {
    const passo2 = SKILL_MD.split(/^### Passo \d+\. /m).find((b) => b.startsWith("Parear pelo código"))!;
    assert.match(passo2, /^Parear pelo código/);
    assert.match(passo2, /`wa_parear`/);
    assert.match(passo2, /passe em `numero`/);
    assert.match(passo2, /código de 8 letras/);
    assert.match(passo2, /Conectar com número de telefone/);
    assert.match(passo2, /5 minutos/);
    assert.match(passo2, /`pareamento`/);
  });

  it("regra 3: riscos honestos e curtos (não oficial, acesso total, ordem escondida em texto de fora; 0.30.4: sem porteiro)", () => {
    assert.match(SKILL_MD, /\*\*não oficial\*\*/);
    assert.match(SKILL_MD, /banimento/);
    assert.match(SKILL_MD, /\*\*acesso total ao computador\*\*/);
    assert.match(SKILL_MD, /\*\*ordem escondida\*\*/);
    assert.ok(!/porteiro/i.test(SKILL_MD), "0.30.4: o porteiro saiu do produto");
  });
});

// ---------- J3: a medição (sem conteúdo) e a contagem no wa_estado ----------

const estadoDe = async (c: Awaited<ReturnType<typeof cliente>>["cliente"]): Promise<Record<string, unknown>> => {
  const r = await c.callTool({ name: "wa_estado", arguments: {} });
  assert.ok(!r.isError, JSON.stringify(r.content));
  return r.structuredContent as Record<string, unknown>;
};

async function listarELer(c: Awaited<ReturnType<typeof cliente>>["cliente"]): Promise<void> {
  const skills = new SkillsClient(c);
  const { skills: lista } = await skills.list();
  await skills.read(lista[0]!);
}

describe("J3: a extensão conta listagem e leitura, sem conteúdo, e o wa_estado mostra", () => {
  const pastas: string[] = [];
  afterEach(() => {
    for (const p of pastas.splice(0)) rmSync(p, { recursive: true, force: true });
  });

  it("antes de qualquer pedido, o wa_estado mostra a contagem zerada", async () => {
    const m = await montagem();
    const { cliente: c } = await cliente(m, { moderno: true });
    assert.deepEqual((await estadoDe(c)).skills, { lista_pedida: 0, lida: 0, ultima_leitura: null });
  });

  it("listar e ler: a caixa-preta registra o nome da skill e a versão, sem conteúdo, e o wa_estado conta", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wa-skill-"));
    pastas.push(dir);
    const caixaPreta = new CaixaPreta({ dir: join(dir, "logs"), saida: () => {} });
    const m = await montar({ dir, caixaPreta, agora: () => Date.parse("2026-12-05T20:00:00.000Z") });
    montagens.push(m);
    const { cliente: c } = await cliente(m, { moderno: true });
    await listarELer(c);
    assert.deepEqual((await estadoDe(c)).skills, { lista_pedida: 1, lida: 1, ultima_leitura: "2026-12-05T20:00:00.000Z" });
    const linhas = readFileSync(join(dir, "logs", "caixa-preta.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    const lista = linhas.filter((l) => l.evento === "skills_lista_pedida");
    const lida = linhas.filter((l) => l.evento === "skill_lida");
    assert.equal(lista.length, 1);
    assert.deepEqual(lista[0]!.skills, ["primeiros-passos"]);
    assert.equal(lista[0]!.versao, VERSAO_SERVIDOR);
    assert.equal(lida.length, 1);
    assert.equal(lida[0]!.skill, "primeiros-passos");
    assert.equal(lida[0]!.arquivo, "SKILL.md");
    assert.equal(lida[0]!.versao, VERSAO_SERVIDOR);
    // Nada do texto da skill nos registros (nem na caixa-preta, nem no arquivo de uso).
    const registros = readFileSync(join(dir, "logs", "caixa-preta.jsonl"), "utf8") + readFileSync(join(dir, "logs", "uso-das-skills.json"), "utf8");
    for (const trecho of ["Primeiros passos com o WhatsApp", "Leia o estado primeiro", "me ajuda a começar"]) assert.ok(!registros.includes(trecho), trecho);
  });

  it("a contagem soma entre reinícios (fica no arquivo de uso da pasta de logs)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wa-skill-"));
    pastas.push(dir);
    const primeira = await montar({ dir });
    const a = await conectarCliente(primeira.ctx, { moderno: true });
    await listarELer(a.cliente);
    await a.fechar();
    await primeira.fechar();
    const segunda = await montar({ dir });
    montagens.push(segunda);
    const { cliente: b } = await cliente(segunda, { so2025: true });
    await listarELer(b);
    const uso = (await estadoDe(b)).skills as Record<string, unknown>;
    assert.equal(uso.lista_pedida, 2);
    assert.equal(uso.lida, 2);
  });

  it("o pedido chega à cópia leitora (a que o cliente abriu) e o wa_estado da dona mostra o total", async () => {
    const m = await montagem();
    await conectar(m);
    const { cliente: doDono } = await cliente(m, { moderno: true });
    await listarELer(doDono);
    const leitor = await montar({ dir: m.dir, pareada: false });
    montagens.push(leitor);
    await leitor.ctx.partida();
    const { cliente: daLeitora } = await cliente(leitor, { moderno: true });
    await listarELer(daLeitora);
    const peloDono = await estadoDe(doDono);
    assert.equal(peloDono.papel, "dono_da_conexao");
    assert.deepEqual([(peloDono.skills as Record<string, unknown>).lista_pedida, (peloDono.skills as Record<string, unknown>).lida], [2, 2]);
    const pelaLeitora = await estadoDe(daLeitora);
    assert.equal(pelaLeitora.por_outra_sessao_do_claude, true, "o wa_estado da leitora vem da dona");
    assert.deepEqual([(pelaLeitora.skills as Record<string, unknown>).lista_pedida, (pelaLeitora.skills as Record<string, unknown>).lida], [2, 2]);
  });
});

// ---------- textos e versão ----------

describe("textos da 0.29.0", () => {
  const raiz = join(import.meta.dirname, "..", "..");
  // 0.30.2: a referência detalhada saiu do README para docs/recursos.md; o texto ao dono é os dois juntos.
  const README = readFileSync(join(raiz, "README.md"), "utf8") + "\n" + readFileSync(join(raiz, "docs", "recursos.md"), "utf8");
  const manifesto = JSON.parse(readFileSync(join(import.meta.dirname, "..", "mcpb", "manifest.json"), "utf8")) as { version: string; long_description: string };

  it("versão 0.29.0 ou mais nova; o título do robô não volta para trás", () => {
    // 0.30.0: a versão seguiu em frente e o robô mudou (ganhou o papel no grupo): o título é "O robô (0.30.0)", conferido em
    // v0300-revisao.test.ts. Aqui fica só que a versão é a mesma nos dois lugares e não é menor que a 0.29.0.
    const [maior, menor] = manifesto.version.split(".").map(Number) as [number, number];
    assert.ok(maior > 0 || menor >= 29, manifesto.version);
    assert.equal(VERSAO_SERVIDOR, manifesto.version);
    assert.match(manifesto.long_description, /\*\*O robô \(0\.(?:28\.1|29\.\d+|[3-9]\d\.\d+)\)\*\*/);
  });

  it("instruções do servidor: a skill primeiros-passos, quando ela aparece, e que ela não muda a regra do formulário", () => {
    const linha = INSTRUCOES.split("\n").find((l) => l.includes("primeiros-passos")) ?? "";
    assert.match(linha, /Claude Code/);
    assert.match(linha, /wa_estado/);
    assert.match(linha, /formulário/);
  });

  it("README: seção da skill, com o nome, as frases que disparam, quando aparece (só pelo Claude Code) e a contagem no estado", () => {
    const inicio = README.indexOf("### Primeiros passos: a skill que guia o aluno (0.29.0)");
    assert.ok(inicio > 0, "sem a seção da skill no README");
    const secao = README.slice(inicio, README.indexOf("\n## ", inicio) > 0 ? Math.min(README.indexOf("\n## ", inicio), README.indexOf("\n### ", inicio + 10)) : undefined);
    for (const trecho of ["primeiros-passos", "me ajuda a começar com o WhatsApp", "Claude Code", "Claude Desktop", "`skills`", "lista_pedida", "não aparece"]) assert.ok(secao.includes(trecho), `a seção não tem "${trecho}"`);
  });

  it("FICHA: seção 0.29.0 com o que não foi provado e o que foi testado", () => {
    const ficha = readFileSync(join(raiz, "FICHA.md"), "utf8");
    const secao = ficha.slice(ficha.indexOf("## 0.29.0"));
    assert.ok(ficha.includes("## 0.29.0"));
    assert.match(secao, /\*\*Não provado:\*\*/);
    assert.match(secao, /\*\*Testado:\*\*/);
    assert.match(secao, /primeiros-passos/);
  });

  it("manifest: o \"Para começar\" fala da skill", () => {
    const paraComecar = manifesto.long_description.slice(manifesto.long_description.indexOf("**Para começar**"));
    assert.match(paraComecar, /primeiros passos/i);
  });
});
