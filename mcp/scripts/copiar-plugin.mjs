// 0.32.0 (postbuild): o plugin do Claude Code (plugin/, na raiz do repositório) leva o MESMO servidor do pacote .mcpb.
// Copia mcpb/server/ inteiro (index.mjs, os motores nativos, o WASM e as skills) para plugin/server/, apagando antes o que
// havia lá, e confere arquivo por arquivo. O plugin sobe esse servidor com `node ${CLAUDE_PLUGIN_ROOT}/server/index.mjs`,
// sem build e sem instalar dependência.
// No projeto de trabalho, plugin/server/ fica fora do git (.gitignore); a publicação versiona a cópia (docs/decisoes.md, 0.32.0).
// O autoteste confere de novo, contra o server/ de dentro do .mcpb.

import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
export const ORIGEM = join(RAIZ, "mcpb", "server");
export const DESTINO = join(RAIZ, "..", "plugin", "server");

/** Os arquivos de uma pasta, com o caminho relativo (sempre com "/"), sem seguir link simbólico. */
function arquivos(pasta) {
  if (!existsSync(pasta)) return [];
  const lista = [];
  const andar = (aqui) => {
    for (const entrada of readdirSync(aqui, { withFileTypes: true })) {
      const caminho = join(aqui, entrada.name);
      if (lstatSync(caminho).isSymbolicLink()) throw new Error(`copiar-plugin: link simbólico em ${caminho}`);
      if (entrada.isDirectory()) andar(caminho);
      else lista.push(relative(pasta, caminho).split(sep).join("/"));
    }
  };
  andar(pasta);
  return lista.sort();
}

const sha256 = (caminho) => createHash("sha256").update(readFileSync(caminho)).digest("hex");

/** O que difere entre a origem e a cópia: "falta: x" (só na origem), "sobra: x" (só na cópia) e "difere: x" (bytes). */
export function diferencas(origem, destino) {
  const daOrigem = arquivos(origem);
  const daCopia = new Set(arquivos(destino));
  const saida = [];
  for (const f of daOrigem) {
    if (!daCopia.has(f)) saida.push(`falta: ${f}`);
    else if (sha256(join(origem, f)) !== sha256(join(destino, f))) saida.push(`difere: ${f}`);
    daCopia.delete(f);
  }
  for (const f of daCopia) saida.push(`sobra: ${f}`);
  return saida;
}

/** Apaga a cópia anterior e copia a pasta inteira. Sem o build (sem index.mjs na origem), para. */
export function copiarServidor(origem = ORIGEM, destino = DESTINO) {
  if (!existsSync(join(origem, "index.mjs"))) throw new Error(`copiar-plugin: sem o servidor pronto em ${origem} (rode o build)`);
  rmSync(destino, { recursive: true, force: true });
  cpSync(origem, destino, { recursive: true, verbatimSymlinks: true });
  const restou = diferencas(origem, destino);
  if (restou.length > 0) throw new Error(`copiar-plugin: a cópia não confere: ${restou.join(", ")}`);
  return arquivos(destino);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const copiados = copiarServidor();
  console.log(`copiar-plugin: ${copiados.length} arquivos de mcpb/server/ em plugin/server/, iguais byte a byte`);
}
