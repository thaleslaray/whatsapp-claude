// Conferência inofensiva do WASM da Baileys, sem rede.
// Até a 0.30.0 (Baileys 7.0.2) o WASM vinha da ponte `whatsapp-rust-bridge`, embutido no próprio JavaScript (base64).
// Desde a 0.30.1 (Baileys 7.2.0) vem do `baileys-core`, que lê o .wasm do disco ao ser importado, por
// `new URL("./wasm/<variante>.wasm", import.meta.url)`: no pacote, server/wasm/ (scripts/copiar-wasm.mjs). A Baileys
// reexporta `md5` e `hkdf` dele (lib/Utils/crypto.js:4). Aqui o resultado é comparado com o do node:crypto: se o WASM
// não tivesse carregado, a importação ou a chamada falharia.

import { createHash, hkdfSync } from "node:crypto";
import { hkdf, md5 } from "@whiskeysockets/baileys";

export interface ConferenciaDoWasm {
  md5: boolean;
  hkdf: boolean;
}

export function conferirWasm(): ConferenciaDoWasm {
  const entrada = Buffer.from("whatsapp-claude autoteste");
  const sal = Buffer.from("sal-do-autoteste");
  const info = "info-do-autoteste";
  const doWasm = Buffer.from(hkdf(entrada, 32, { salt: sal, info }));
  const doNode = Buffer.from(hkdfSync("sha256", entrada, sal, Buffer.from(info), 32));
  return {
    md5: Buffer.from(md5(entrada)).equals(createHash("md5").update(entrada).digest()),
    hkdf: doWasm.equals(doNode),
  };
}
