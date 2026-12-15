// 0.29.0: as skills que a extensão entrega pela extensão de skills do protocolo (SEP-2640, `io.modelcontextprotocol/skills`),
// pelo SDK (`SkillsExtension`). Começa com uma só, "primeiros-passos", para os alunos.
// - Os arquivos vêm da pasta do pacote: `server/skills/<skill>/...` ao lado do `server/index.mjs` (copiada no build por
//   scripts/copiar-skills.mjs); nos testes, a fonte em `mcp/skills/`. São lidos UMA vez, na partida: o que o cliente recebe
//   é sempre o que o manifesto (SHA-256) promete.
// - A skill é só leitura de arquivo do pacote: a cópia que o cliente abriu serve direto, sem canal, seja dona ou leitora.
// - As cópias de um turno do robô (`WA_SO_LEITOR=1` ou `WA_TOKEN_DO_TURNO`) não servem skill nenhuma: o turno não ganha nada.
// - 0.32.0: a cópia do plugin do Claude Code (`WA_INSTALACAO=plugin`) também não: o plugin traz as skills dele (plugin/skills/,
//   `whatsapp-pessoal:primeiros-passos`), e a doc do Claude Code avisa que a mesma skill no plugin e no servidor aparece duas
//   vezes. A extensão (`.mcpb`) e a cópia `whatsapp` continuam servindo.
// - Medição (sem conteúdo): cada `skills/list` e cada leitura de um arquivo `skill://` viram uma linha na caixa-preta (nome da
//   skill; a versão já vai em toda linha) e somam no arquivo `uso-das-skills.json` da pasta de logs, o mesmo para todas as
//   cópias deste computador (a do Claude Desktop e a do Claude Code), que soma entre reinícios. O `wa_estado` lê esse arquivo.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SkillsExtension, skillEntry, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import type { McpServer } from "@modelcontextprotocol/server";
import { ehPlugin, soLeitor, tokenDoTurno, type Ambiente } from "./config.ts";
import { protegerPermissao } from "./pasta.ts";

/** O limite do Claude Code para skill de servidor: 100 KB por arquivo e 400 KB por skill. */
export const LIMITES_DA_SKILL = { arquivoBytes: 100 * 1024, skillBytes: 400 * 1024 } as const;
export const ARQUIVO_DO_USO = "uso-das-skills.json";
const NOME_DE_SKILL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Uma skill lida da pasta: o nome (a pasta) e os arquivos, pelo caminho relativo com `/`. */
interface SkillLida {
  nome: string;
  arquivos: Map<string, Uint8Array>;
}

/** O que a medição recebe: nunca conteúdo, só o nome da skill e (na leitura) qual arquivo do pacote. */
export type Medicao = { tipo: "lista_pedida"; skills: string[] } | { tipo: "lida"; skill: string; arquivo: string };

function lerArquivos(base: string, relativo = ""): Array<[string, Uint8Array]> {
  const saida: Array<[string, Uint8Array]> = [];
  for (const entrada of readdirSync(join(base, relativo), { withFileTypes: true })) {
    const caminho = relativo ? `${relativo}/${entrada.name}` : entrada.name;
    if (entrada.name.startsWith(".")) continue;
    if (entrada.isDirectory()) saida.push(...lerArquivos(base, caminho));
    else if (entrada.isFile()) saida.push([caminho, new Uint8Array(readFileSync(join(base, caminho)))]);
  }
  return saida;
}

/** Lê as skills de uma pasta de skills (cada subpasta com um SKILL.md). Lança se uma passar dos limites. */
export function lerPastaDeSkills(pasta: string): SkillLida[] {
  const skills: SkillLida[] = [];
  for (const entrada of readdirSync(pasta, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entrada.isDirectory() || !NOME_DE_SKILL.test(entrada.name)) continue;
    const arquivos = new Map(lerArquivos(join(pasta, entrada.name)));
    if (!arquivos.has("SKILL.md")) continue;
    let total = 0;
    for (const [caminho, bytes] of arquivos) {
      if (bytes.byteLength > LIMITES_DA_SKILL.arquivoBytes) throw new Error(`skill ${entrada.name}: ${caminho} passa de 100 KB`);
      total += bytes.byteLength;
    }
    if (total > LIMITES_DA_SKILL.skillBytes) throw new Error(`skill ${entrada.name}: passa de 400 KB`);
    skills.push({ nome: entrada.name, arquivos });
  }
  return skills;
}

/** A pasta das skills do pacote: `server/skills` ao lado do index.mjs; rodando da fonte (testes), `mcp/skills`. */
export function pastaDasSkillsDoPacote(aqui: string = dirname(fileURLToPath(import.meta.url))): string | undefined {
  for (const candidata of [join(aqui, "skills"), join(aqui, "..", "skills")]) {
    try {
      if (statSync(candidata).isDirectory()) return candidata;
    } catch {
      /* próxima */
    }
  }
  return undefined;
}

/** Esta cópia é de um turno do robô? Então não serve skill (o turno não ganha nada). */
export function copiaDeTurno(env?: Ambiente): boolean {
  // Sem `env`, o soLeitor e o tokenDoTurno leem o ambiente do processo (config.ts).
  return soLeitor(env) || tokenDoTurno(env) !== undefined;
}

const MIME = (caminho: string): string => (caminho.endsWith(".md") ? "text/markdown" : "text/plain");

/**
 * As skills que esta cópia serve. Uma instância por processo; `anexar` liga num McpServer (um por sessão ou por pedido).
 * A medição é chamada a cada `skills/list` e a cada leitura de arquivo `skill://`.
 */
export class SkillsDaExtensao {
  readonly nomes: readonly string[];
  readonly #extensao: SkillsExtension;
  readonly #entradas: Promise<Skill[]>;
  /** URI do arquivo -> skill, caminho e bytes. */
  readonly #arquivos = new Map<string, { skill: string; caminho: string; bytes: Uint8Array }>();

  constructor(skills: readonly SkillLida[], medir: (m: Medicao) => void = () => {}) {
    this.nomes = skills.map((s) => s.nome);
    for (const s of skills) for (const [caminho, bytes] of s.arquivos) this.#arquivos.set(`skill://${s.nome}/${caminho}`, { skill: s.nome, caminho, bytes });
    this.#entradas = Promise.all(skills.map((s) => skillEntry(s.nome, Object.fromEntries(s.arquivos))));
    // Uma entrada inválida (frontmatter quebrado) não pode derrubar a partida: vira lista vazia.
    this.#entradas.catch(() => {});
    const entradas = async (): Promise<Skill[]> => this.#entradas.catch(() => []);
    const fonte: SkillSource = {
      list: async () => {
        const lista = await entradas();
        medir({ tipo: "lista_pedida", skills: lista.map((s) => String(s.frontmatter.name)) });
        return { skills: lista };
      },
      get: async (uri) => (await entradas()).find((s) => s.uri === uri),
      read: async (uri) => {
        const a = this.#arquivos.get(uri);
        if (!a || !(await entradas()).some((s) => s.uri === `skill://${a.skill}/SKILL.md`)) return undefined;
        medir({ tipo: "lida", skill: a.skill, arquivo: a.caminho });
        return { text: new TextDecoder().decode(a.bytes), mimeType: MIME(a.caminho) };
      },
      // Como no laboratório (o que a aba Code usou de verdade): o SKILL.md de cada skill também aparece em resources/list.
      listResources: async () =>
        (await entradas()).map((s) => ({ uri: s.uri, name: String(s.frontmatter.name), description: String(s.frontmatter.description), mimeType: "text/markdown" })),
    };
    this.#extensao = new SkillsExtension({ source: fonte, onWarning: () => {} });
  }

  /** Liga as skills neste servidor (antes de conectar). */
  anexar(server: McpServer): void {
    if (this.nomes.length > 0) this.#extensao.attach(server);
  }
}

/**
 * As skills do pacote, ou nenhuma (cópia de turno, cópia do plugin, pasta que não existe ou skill acima do limite: a extensão sobe
 * sem skill).
 */
export function skillsDoPacote(medir: (m: Medicao) => void, opcoes: { env?: Ambiente; pasta?: string } = {}): SkillsDaExtensao | undefined {
  if (copiaDeTurno(opcoes.env) || ehPlugin(opcoes.env)) return undefined;
  const pasta = opcoes.pasta ?? pastaDasSkillsDoPacote();
  if (!pasta || !existsSync(pasta)) return undefined;
  try {
    const skills = lerPastaDeSkills(pasta);
    return skills.length > 0 ? new SkillsDaExtensao(skills, medir) : undefined;
  } catch {
    return undefined;
  }
}

// ---------- uso (contagem sem conteúdo) ----------

export interface UsoDasSkills {
  lista_pedida: number;
  lida: number;
  ultima_leitura: string | null;
}

const USO_VAZIO: UsoDasSkills = { lista_pedida: 0, lida: 0, ultima_leitura: null };

const contagem = (v: unknown): number => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0);

/**
 * A contagem no arquivo `uso-das-skills.json` da pasta de logs, que todas as cópias deste computador usam: soma entre
 * cópias e entre reinícios. Ler e somar são síncronos (arquivo temporário + rename); duas cópias somando no mesmo instante
 * podem perder uma unidade, o que não muda a medição. Toda falha é engolida: medir nunca derruba nada.
 */
export class ArquivoDeUso {
  readonly caminho: string | undefined;
  readonly #agora: () => number;

  constructor(dir: string | undefined, agora: () => number = Date.now) {
    this.caminho = dir ? join(dir, ARQUIVO_DO_USO) : undefined;
    this.#agora = agora;
  }

  ler(): UsoDasSkills {
    if (!this.caminho) return { ...USO_VAZIO };
    try {
      const j = JSON.parse(readFileSync(this.caminho, "utf8")) as Record<string, unknown>;
      return { lista_pedida: contagem(j.lista_pedida), lida: contagem(j.lida), ultima_leitura: typeof j.ultima_leitura === "string" ? j.ultima_leitura : null };
    } catch {
      return { ...USO_VAZIO };
    }
  }

  somar(tipo: "lista_pedida" | "lida"): void {
    if (!this.caminho) return;
    try {
      const uso = this.ler();
      uso[tipo] += 1;
      if (tipo === "lida") uso.ultima_leitura = new Date(this.#agora()).toISOString();
      mkdirSync(dirname(this.caminho), { recursive: true, mode: 0o700 });
      const temporario = `${this.caminho}.${process.pid}.tmp`;
      writeFileSync(temporario, JSON.stringify(uso), { mode: 0o600 });
      renameSync(temporario, this.caminho);
      protegerPermissao(this.caminho, 0o600);
    } catch {
      /* medir nunca derruba nada */
    }
  }
}
