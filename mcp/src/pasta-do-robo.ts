// 0.24.0, ticket 02: a "Pasta do robô" (campo da extensão, `WA_PASTA_DO_ROBO`) e o que o turno com acesso total faz com ela.
//
// - Vazia: a pasta de usuário (a casa). Preenchida e existente: o turno da conversa e das agendas roda nela (o Claude Code carrega
//   as regras do projeto que estiverem lá, como CLAUDE.md e AGENTS.md). Inexistente ou não é pasta: roda na pasta de usuário, o
//   estado mostra o motivo e o dono é avisado uma vez por dia (quem avisa é o motor).
// - O WhatsApp pessoal que o dono já tenha configurado no Claude Code dele, sob qualquer nome, é achado aqui para ser desligado
//   no turno (`--disallowedTools mcp__<nome>`): o principal não pode ler mensagem por um caminho que não seja o leitor do dono.

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, normalize, resolve } from "node:path";

export type MotivoDaPasta = "nao_existe" | "nao_e_pasta";

export interface PastaEmUso {
  /** A pasta onde o turno com acesso total roda. */
  pasta: string;
  /** O campo da extensão tem uma pasta preenchida? */
  configurada: boolean;
  /** Só quando a pasta preenchida não serve: por que o turno roda na pasta de usuário. */
  motivo?: MotivoDaPasta;
}

/** O que o dono lê no aviso (uma vez por dia) quando a pasta preenchida não serve. */
export const FRASES_DA_PASTA: Record<MotivoDaPasta, string> = {
  nao_existe: 'Não achei a pasta que está no campo "Pasta do robô" das configurações da extensão. Enquanto isso, trabalho na sua pasta de usuário. Corrija o campo (ou deixe em branco) e reinicie o Claude Desktop.',
  nao_e_pasta: 'O que está no campo "Pasta do robô" das configurações da extensão não é uma pasta (ou não é um caminho completo). Enquanto isso, trabalho na sua pasta de usuário. Corrija o campo (ou deixe em branco) e reinicie o Claude Desktop.',
};

export interface OpcoesDaPasta {
  casa?: string;
  /** O que existe nesse caminho (padrão: o disco). Os testes trocam. */
  tipoDe?: (caminho: string) => "pasta" | "outro" | "nada";
}

const tipoNoDisco = (caminho: string): "pasta" | "outro" | "nada" => {
  try {
    return statSync(caminho).isDirectory() ? "pasta" : "outro";
  } catch {
    return "nada";
  }
};

/** `~` e `~/x` valem a casa (o dono escreve assim no campo). */
function expandirCasa(valor: string, casa: string): string {
  if (valor === "~") return casa;
  if (/^~[\\/]/.test(valor)) return join(casa, valor.slice(2));
  return valor;
}

/** Decide onde o turno com acesso total roda. Sempre devolve uma pasta; nunca lança. */
export function resolverPastaDoRobo(configurada: string | undefined, o: OpcoesDaPasta = {}): PastaEmUso {
  const casa = o.casa ?? homedir();
  const valor = configurada?.trim() ?? "";
  if (valor === "") return { pasta: casa, configurada: false };
  const caminho = expandirCasa(valor, casa);
  // Caminho relativo dependeria da pasta onde o Claude Desktop foi aberto: não vale.
  if (!isAbsolute(caminho)) return { pasta: casa, configurada: true, motivo: "nao_e_pasta" };
  const tipo = (o.tipoDe ?? tipoNoDisco)(resolve(caminho));
  if (tipo === "nada") return { pasta: casa, configurada: true, motivo: "nao_existe" };
  if (tipo === "outro") return { pasta: casa, configurada: true, motivo: "nao_e_pasta" };
  return { pasta: resolve(caminho), configurada: true };
}

const lerJson = (caminho: string): unknown => {
  try {
    return JSON.parse(readFileSync(caminho, "utf8")) as unknown;
  } catch {
    return undefined;
  }
};

const servidoresDe = (j: unknown): Record<string, unknown> => {
  const s = (j as { mcpServers?: unknown } | undefined)?.mcpServers;
  return s && typeof s === "object" && !Array.isArray(s) ? (s as Record<string, unknown>) : {};
};

/** Parece o WhatsApp pessoal (o nosso, instalado por outro caminho, ou outro servidor de WhatsApp)? Pelo nome ou pela configuração. */
const PARECE_WHATSAPP = /whats|baileys|\bWA_(?:DADOS_DIR|CAMINHO_DO_CLAUDE|LIMITE_DIARIO|INSTALACAO|SO_LEITOR|PASTA_DO_ROBO|PROTOCOLO)\b/i;

/** 0.28.1: o servidor sobe o mesmo arquivo de entrada (o comando ou um dos argumentos), com qualquer nome? */
function apontaPara(config: unknown, entrada: string | undefined): boolean {
  if (!entrada || !config || typeof config !== "object") return false;
  const c = config as { command?: unknown; args?: unknown };
  const partes = [c.command, ...(Array.isArray(c.args) ? c.args : [])].filter((x): x is string => typeof x === "string" && x !== "");
  const igual = (a: string) => (process.platform === "win32" ? normalize(a).toLowerCase() === normalize(entrada).toLowerCase() : normalize(a) === normalize(entrada));
  return partes.some(igual);
}

/**
 * Os nomes (já no formato das regras do Claude Code) dos servidores MCP de WhatsApp que o dono configurou no Claude Code dele: o
 * escopo de usuário e o do projeto da pasta (`~/.claude.json`) e o `.mcp.json` da pasta. `nomeDoNosso` (o servidor do próprio turno) nunca entra.
 * 0.28.1: `entrada` (o arquivo de entrada do servidor do turno, isto é, desta extensão): um servidor de qualquer nome que sobe esse
 * arquivo também entra, mesmo sem "whats" no nome, no caminho ou nos campos.
 */
export function servidoresDoWhatsAppDoDono(o: { casa?: string; pasta: string; nomeDoNosso: string; ler?: (caminho: string) => unknown; entrada?: string }): string[] {
  const casa = o.casa ?? homedir();
  const ler = o.ler ?? lerJson;
  const claudeJson = ler(join(casa, ".claude.json"));
  const projetos = (claudeJson as { projects?: Record<string, unknown> } | undefined)?.projects;
  const doProjeto = projetos && typeof projetos === "object" ? projetos[o.pasta] : undefined;
  const todos = { ...servidoresDe(claudeJson), ...servidoresDe(doProjeto), ...servidoresDe(ler(join(o.pasta, ".mcp.json"))) };
  const nomes = new Set<string>();
  for (const [nome, config] of Object.entries(todos)) {
    if (!PARECE_WHATSAPP.test(nome) && !PARECE_WHATSAPP.test(JSON.stringify(config) ?? "") && !apontaPara(config, o.entrada)) continue;
    // O Claude Code troca o que não é letra, número, "_" ou "-" por "_" no nome da ferramenta.
    const normal = nome.replace(/[^A-Za-z0-9_-]/g, "_");
    if (normal !== "" && normal !== o.nomeDoNosso) nomes.add(normal);
  }
  return [...nomes].sort();
}
