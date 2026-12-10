// 0.24.0, ticket 04: o Claude Code grava em disco, fora do cofre desta extensão, a transcrição de cada sessão contínua da conversa do dono
// com o robô (em claro: o que o dono pediu, o que o robô respondeu e o que o leitor do dono devolveu, que é texto de outras pessoas).
// Fica em `~/.claude/projects/<pasta>/<id>.jsonl` (e, se houver ajudantes, na pasta `<id>/` ao lado). O desconectar apaga a da sessão que
// o robô guarda, e só ela: o arquivo é achado pelo id exato (um UUID, validado antes de tudo), olhando só as pastas diretas de
// `projects/`, sem seguir atalhos (links simbólicos) e sem apagar nada que tenha outro nome.

import { lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const tipo = (caminho: string): "arquivo" | "pasta" | undefined => {
  try {
    const st = lstatSync(caminho); // lstat: um atalho não conta como arquivo nem como pasta
    return st.isFile() ? "arquivo" : st.isDirectory() ? "pasta" : undefined;
  } catch {
    return undefined;
  }
};

const apagarSe = (caminho: string, esperado: "arquivo" | "pasta"): number => {
  if (tipo(caminho) !== esperado) return 0;
  try {
    rmSync(caminho, { recursive: true, force: true });
    return 1;
  } catch {
    return 0;
  }
};

/**
 * Apaga o que o Claude Code guardou da sessão `id` em `<casa>/.claude`. Devolve quantos itens apagou. Nunca lança.
 * Id que não é um UUID não apaga nada.
 */
export function apagarTranscricaoDaSessao(id: string, casaDoClaude: string): number {
  if (!UUID.test(id)) return 0;
  const raiz = join(casaDoClaude, ".claude");
  let apagados = 0;
  const projetos = join(raiz, "projects");
  if (tipo(projetos) === "pasta") {
    let pastas: string[] = [];
    try {
      pastas = readdirSync(projetos);
    } catch {
      /* sem permissão para listar: nada a fazer */
    }
    for (const pasta of pastas) {
      const dir = join(projetos, pasta);
      if (tipo(dir) !== "pasta") continue; // atalho para fora não é seguido
      apagados += apagarSe(join(dir, `${id}.jsonl`), "arquivo");
      apagados += apagarSe(join(dir, id), "pasta");
    }
  }
  apagados += apagarSe(join(raiz, "session-env", id), "pasta");
  apagados += apagarSe(join(raiz, "file-history", id), "pasta");
  return apagados;
}
