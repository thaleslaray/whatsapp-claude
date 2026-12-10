// 0.30.1 (prebuild): a Baileys 7.2.0 e a libsignal 7 fazem a cifragem no baileys-core, em WebAssembly. O baileys-core lê o
// .wasm do disco ao carregar, por `new URL("./wasm/<variante>.wasm", import.meta.url)`; no pacote, o import.meta.url é o do
// server/index.mjs, então as duas variantes (simd e, para processador sem SIMD, nosimd) vão em mcpb/server/wasm/.
// Copia da versão instalada (fixada pelo package-lock) e confere que o arquivo é WebAssembly válido. Não confere: o build para.

import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const DESTINO = join(RAIZ, "mcpb", "server", "wasm");
const require = createRequire(join(RAIZ, "package.json"));
const ORIGEM = join(dirname(require.resolve("baileys-core")), "wasm");

rmSync(DESTINO, { recursive: true, force: true });
mkdirSync(DESTINO, { recursive: true });
for (const variante of ["simd", "nosimd"]) {
  const fonte = join(ORIGEM, `${variante}.wasm`);
  const bytes = readFileSync(fonte);
  if (!WebAssembly.validate(bytes) && variante === "nosimd") throw new Error(`copiar-wasm: ${variante}.wasm não é WebAssembly válido`);
  if (bytes.subarray(0, 4).toString("hex") !== "0061736d") throw new Error(`copiar-wasm: ${variante}.wasm sem o cabeçalho do WebAssembly`);
  copyFileSync(fonte, join(DESTINO, `${variante}.wasm`));
}
console.log(`copiar-wasm: simd.wasm e nosimd.wasm do baileys-core em mcpb/server/wasm/`);
