// 0.32.0 (postbuild): as skills do plugin do Claude Code (plugin/skills/, na raiz do repositório) são CÓPIAS das fontes, nunca
// texto escrito à mão duas vezes:
// - primeiros-passos: de mcp/skills/primeiros-passos/ (a mesma que a extensão serve pelo MCP);
// - rotinas-whatsapp: de skill/rotinas-whatsapp/ (a mesma da skill avulsa da release).
// Apaga a cópia anterior inteira e copia de novo, e confere arquivo por arquivo (`diferencas`, de copiar-plugin.mjs). Para se a
// fonte não tem SKILL.md, tem link simbólico ou arquivo oculto, ou se o `name` do frontmatter não é o nome da pasta: no Claude
// Code a skill aparece como `whatsapp-pessoal:<pasta>`.
// Ao contrário de plugin/server/, a cópia vai no git (é pequena e só muda quando a fonte muda): o plugin roda do repositório sem
// build, e a publicação leva como está. Fonte mudada sem build: a suíte falha (test/v0320-skills.test.ts).

import { cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { diferencas } from "./copiar-plugin.mjs";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DESTINO = join(RAIZ, "..", "plugin", "skills");
export const SKILLS_DO_PLUGIN = [
  { nome: "primeiros-passos", fonte: join(RAIZ, "skills", "primeiros-passos") },
  { nome: "rotinas-whatsapp", fonte: join(RAIZ, "..", "skill", "rotinas-whatsapp") },
];

/** Os arquivos de uma fonte, com o caminho relativo com "/". Para em link simbólico e em arquivo oculto. */
function conferirFonte(pasta, nome, relativo = "") {
  const saida = [];
  for (const entrada of readdirSync(join(pasta, relativo), { withFileTypes: true })) {
    const caminho = relativo ? `${relativo}/${entrada.name}` : entrada.name;
    if (entrada.name.startsWith(".")) throw new Error(`copiar-skills-do-plugin: arquivo oculto em ${nome}: ${caminho}`);
    if (lstatSync(join(pasta, caminho)).isSymbolicLink()) throw new Error(`copiar-skills-do-plugin: link simbólico em ${nome}: ${caminho}`);
    if (entrada.isDirectory()) saida.push(...conferirFonte(pasta, nome, caminho));
    else saida.push(caminho);
  }
  return saida;
}

/** O `name` do frontmatter do SKILL.md. */
function nomeNoFrontmatter(texto) {
  const normal = texto.replace(/\r\n/g, "\n");
  if (!normal.startsWith("---\n")) return undefined;
  const fim = normal.indexOf("\n---", 4);
  return fim < 0 ? undefined : /^name:\s*(\S+)\s*$/m.exec(normal.slice(4, fim))?.[1];
}

/** Copia cada skill para `destino/<nome>/`, apagando antes o destino inteiro. Devolve os arquivos copiados ("<skill>/<arquivo>"). */
export function copiarSkillsDoPlugin(skills = SKILLS_DO_PLUGIN, destino = DESTINO) {
  for (const { nome, fonte } of skills) {
    const arquivos = conferirFonte(fonte, nome);
    if (!arquivos.includes("SKILL.md")) throw new Error(`copiar-skills-do-plugin: ${nome} sem SKILL.md (${fonte})`);
    const doFrontmatter = nomeNoFrontmatter(readFileSync(join(fonte, "SKILL.md"), "utf8"));
    if (doFrontmatter !== nome) throw new Error(`copiar-skills-do-plugin: o name do frontmatter de ${nome} é "${doFrontmatter}"; tem de ser o da pasta`);
  }
  rmSync(destino, { recursive: true, force: true });
  mkdirSync(destino, { recursive: true });
  const copiados = [];
  for (const { nome, fonte } of skills) {
    cpSync(fonte, join(destino, nome), { recursive: true });
    const restou = diferencas(fonte, join(destino, nome));
    if (restou.length > 0) throw new Error(`copiar-skills-do-plugin: a cópia de ${nome} não confere: ${restou.join(", ")}`);
    copiados.push(...conferirFonte(join(destino, nome), nome).map((f) => `${nome}/${f}`));
  }
  return copiados.sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const copiados = copiarSkillsDoPlugin();
  console.log(`copiar-skills-do-plugin: ${SKILLS_DO_PLUGIN.map((s) => s.nome).join(" e ")} em plugin/skills/ (${copiados.length} arquivos, iguais byte a byte à fonte)`);
}
