// 0.29.0 (prebuild): copia as skills da extensão (mcp/skills/<skill>/...) para o pacote, em mcpb/server/skills/, ao lado
// do server/index.mjs (o servidor procura ali; src/skills.ts). Confere antes de copiar: cada skill tem SKILL.md, nada de
// link simbólico nem arquivo oculto, e os limites do Claude Code para skill de servidor (100 KB por arquivo, 400 KB por
// skill). Não confere: o build para.

import { cpSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const FONTE = join(RAIZ, "skills");
const DESTINO = join(RAIZ, "mcpb", "server", "skills");
const POR_ARQUIVO = 100 * 1024;
const POR_SKILL = 400 * 1024;

function conferir(pasta, nome) {
  let total = 0;
  for (const entrada of readdirSync(pasta, { withFileTypes: true })) {
    const caminho = join(pasta, entrada.name);
    if (entrada.name.startsWith(".")) throw new Error(`copiar-skills: arquivo oculto em ${nome}: ${entrada.name}`);
    if (lstatSync(caminho).isSymbolicLink()) throw new Error(`copiar-skills: link simbólico em ${nome}: ${entrada.name}`);
    if (entrada.isDirectory()) total += conferir(caminho, nome);
    else {
      const tamanho = lstatSync(caminho).size;
      if (tamanho > POR_ARQUIVO) throw new Error(`copiar-skills: ${nome}/${entrada.name} passa de 100 KB (${tamanho} bytes)`);
      total += tamanho;
    }
  }
  return total;
}

rmSync(DESTINO, { recursive: true, force: true });
const skills = readdirSync(FONTE, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
if (skills.length === 0) throw new Error("copiar-skills: nenhuma skill em mcp/skills");
for (const nome of skills) {
  const pasta = join(FONTE, nome);
  if (!readdirSync(pasta).includes("SKILL.md")) throw new Error(`copiar-skills: ${nome} sem SKILL.md`);
  const total = conferir(pasta, nome);
  if (total > POR_SKILL) throw new Error(`copiar-skills: ${nome} passa de 400 KB (${total} bytes)`);
  mkdirSync(DESTINO, { recursive: true });
  cpSync(pasta, join(DESTINO, nome), { recursive: true });
  console.log(`copiar-skills: ${nome} (${total} bytes)`);
}
