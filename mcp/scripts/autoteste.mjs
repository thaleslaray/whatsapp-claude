// Autoteste do PACOTE (npm run autoteste, depois de npm run pack): o mesmo caminho do Claude Desktop, sem rede e sem WhatsApp.
//  1. Extrai whatsapp-pessoal.mcpb numa pasta temporária e confere o que vai dentro.
//  2. Sobe o servidor extraído por stdio como o Claude Desktop sobe (comando e env do manifest, com o padrão do campo
//     do limite), mais a trava de teste: WA_TESTE_CHAVE (cofre em memória, nunca o Keychain), WA_DADOS_DIR/WA_LOGS_DIR
//     (pasta temporária, nunca a de verdade) e WA_TESTE_SOCKET=falso (socket inerte no lugar da Baileys).
//     HOME também aponta para a pasta temporária, por garantia.
//  3. O processo do servidor roda com scripts/sem-rede.mjs (`node --import`): toda tentativa de rede é bloqueada e anotada.
//  4. Confere: ferramentas e roteiros, que não há tela (0.31.0: nenhum recurso ui:// e nenhuma ferramenta anuncia cartão),
//     wa_estado "não pareado", a Baileys e o WASM carregados (o servidor compara md5/hkdf da ponte em WASM com o node:crypto
//     e diz no stderr), que o cliente sem formulário nem vê o pareamento (chamado, "Bloqueado") e que nada tentou sair
//     para a rede.
//  5. 0.6.0: sobe uma SEGUNDA cópia do servidor na mesma pasta e com a mesma chave (como o Claude Desktop faz com a
//     conversa comum e a aba Code). Ela vira leitora e repassa ao dono pelo canal local: pela leitora, prova o
//     pareamento (0.31.0: só por código, pelo formulário: o código FALSO na resposta, o celular "digitando" o código
//     simulado pelo socket de teste) e uma resposta, sem rede. 0.27.0: a leitora fala a
//     era de 2026 do protocolo, como a aba Code, e o dono a de 2025 (o pacote serve as duas por padrão). Ticket 04: a
//     leitora é um cliente falso que declara formulário, como a aba Code, e responde como o dono: ligar o envio, a
//     resposta (com o texto editado no campo), o arquivo e o modelo de transcrição (recusado) passam pelo formulário do
//     app; o dono, que não declara formulário, recebe "Bloqueado". 0.28.1: na lista do dono (sem formulário) as ações que
//     precisam do formulário não aparecem (0.31.0: 19, com o pareamento); na da leitora (com formulário), aparecem todas.
//     Ticket 05: pela leitora, um cliente falso que declara formulário e tarefas prova o caminho da tarefa
//     (wa_atualizar_contatos vira tarefa no dono; os tasks/get vão ao dono pelo canal até o resultado pronto).
//  6. Confere que WA_TESTE_SOCKET é recusado fora da trava.
//  7. 0.7.0, parte 3: o motor de transcrição nativo DESTA máquina carrega de dentro do pacote (sha256 conferido, nada no
//     stdout) e o wa_transcrever sem o modelo pede o formulário de baixar (recusado: nada é baixado). Com
//     WA_TESTE_MODELO=<caminho do ggml-small-q5_1.bin> (e o áudio em WA_TESTE_AUDIO, ou <pasta do modelo>/../audio/a60.ogg),
//     transcreve de ponta a ponta um OGG de verdade pelo pacote, servido cifrado pela pasta de teste, e confere palavras.
//  8. 0.7.3: depois de derrubar as duas cópias, a caixa-preta (WA_LOGS_DIR) tem a saída de cada uma e nenhum arquivo
//     "vivo" sobrou.
//  0.29.0: o pacote leva a pasta das skills (server/skills); a leitora (era de 2026, como a cópia do Claude Code) lista e lê a
//     skill primeiros-passos com o manifesto conferido, o wa_estado conta, e a caixa-preta registra sem conteúdo.
//  0.31.0, ticket 05: o music-metadata não está no servidor do pacote, e uma terceira cópia sobe numa pasta com o login
//     guardado pela Baileys 7.2.0 (credenciais de um aparelho falso) e conecta sozinha, sem pareamento.
//  0.31.3, ticket 01: mais uma cópia, com o login guardado pela Baileys 7.2.1 (também de um aparelho falso), conecta sozinha
//     com a 7.2.2 do pacote.
//  0.32.2, ticket 01: mais uma cópia, com o login guardado pela Baileys 7.2.2 (também de um aparelho falso), conecta sozinha
//     com a 7.2.3 do pacote.
//  0.32.0, ticket 01: o servidor do plugin do Claude Code (plugin/server) é igual, arquivo por arquivo, ao server/ do pacote (e,
//     onde o git versiona a cópia, ela é a do build); e três cópias na mesma pasta, o plugin (comando e env do plugin.json),
//     a extensão e a cópia `whatsapp` do README, fazem uma conexão só: o plugin é o dono, e as outras duas, leitoras.
//  0.32.0, ticket 03: as skills do plugin (plugin/skills) são as da fonte, e o servidor do plugin não serve skill pelo MCP.
//  0.32.0, ticket 02: a lista do gancho do plugin (plugin/hooks/leituras.json) é a das leituras do servidor do pacote, e o script do
//     gancho libera a leitura e cala na escrita, nos três nomes do servidor.
// Nunca conecta ao WhatsApp, nunca gera QR nem código de pareamento de verdade e não toca na pasta de dados nem no Keychain
// de verdade.

import { strict as assert } from "node:assert";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createCipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { diferencas } from "./copiar-plugin.mjs";
import { DESTINO as SKILLS_NO_PLUGIN, SKILLS_DO_PLUGIN } from "./copiar-skills-do-plugin.mjs";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
/** A Baileys que o pacote leva (a versão exata do package.json). */
const BAILEYS_DO_PACOTE = JSON.parse(readFileSync(join(RAIZ, "package.json"), "utf8")).dependencies["@whiskeysockets/baileys"];
const PACOTE = join(RAIZ, "whatsapp-pessoal.mcpb");
const SEM_REDE = pathToFileURL(join(RAIZ, "scripts", "sem-rede.mjs")).href;
const VERSAO = JSON.parse(readFileSync(join(RAIZ, "package.json"), "utf8")).version;
// 0.32.0: o plugin do Claude Code, na raiz do repositório (o servidor pronto vem do build, por scripts/copiar-plugin.mjs).
const PLUGIN = join(RAIZ, "..", "plugin");
// O Claude Desktop declara MCP Apps; desde a 0.31.0 o servidor não tem tela, e declarar não muda nada.
const CAPACIDADE_DE_TELA = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } };
// 0.27.0, ticket 04: a capacidade de formulário que a aba Code declara (elicitation, modo form).
const CAPACIDADE_DE_FORMULARIO = { elicitation: { form: {} } };

const DO_MODELO = [
  "wa_abrir_midia", "wa_anotar", "wa_apagar", "wa_aprender", "wa_atualizar_contatos", "wa_bloquear_conversas", "wa_buscar", "wa_buscar_historico", "wa_como_eu_respondi", "wa_conferir_rascunho", "wa_desconectar", "wa_editar",
  "wa_edicoes_dos_rascunhos", "wa_enquete", "wa_enviar_arquivo", "wa_envio", "wa_escolher_grupos", "wa_esquecer", "wa_estado", "wa_exemplos_do_meu_jeito", "wa_iniciar_conversa", "wa_ler_conversa", "wa_listar_conversas", "wa_listar_grupos",
  "wa_marcar_resumo", "wa_memoria", "wa_meu_jeito", "wa_parear", "wa_reagir", "wa_responder", "wa_responder_lote", "wa_transcrever",
  // 0.22.0: robô, agendas, avisos e a fala do robô com o dono.
  "wa_robo", "wa_responder_ao_dono", "wa_agendar", "wa_agendas", "wa_desagendar", "wa_pausar_agenda", "wa_cobrar_resposta", "wa_preferencias_de_aviso",
  // 0.23.0: atendente em rascunho (as duas últimas só funcionam dentro do turno do atendente).
  "wa_atender", "wa_ficha", "wa_ver_ficha", "wa_atendente_conversa", "wa_atendente_memoria",
  // 0.23.0, ticket 04: sala de pedidos (as duas últimas só funcionam dentro do turno da sala).
  "wa_sala", "wa_sala_conversa", "wa_sala_memoria",
  // 0.23.0, ticket 05: leitor de grupos (só funciona dentro do turno do leitor).
  "wa_leitor_conversa",
  // 0.24.0, ticket 01: do robô principal (só funcionam dentro de um turno de conversa ou de agenda).
  "wa_perguntar_ao_leitor", "wa_propor_mensagem",
  // 0.26.0, ticket 02: a leitura da conversa do turno da ficha de jeito (só funciona dentro dele).
  "wa_jeito_conversa",
  // 0.26.0, ticket 04: o modo dos grupos (insight × trabalho), as novidades dos grupos de insight e a entrega do resumo (só no turno do robô).
  "wa_modo_do_grupo", "wa_novidades_dos_insights", "wa_entregar_resumo_de_insights",
  // 0.30.0, ticket 03: o papel do dono num grupo de trabalho.
  "wa_papel_no_grupo",
  // 0.30.0, ticket 05: a calibração (só do Claude Desktop/Code).
  "wa_calibrar",
];
const NATIVOS = ["darwin-arm64", "darwin-x64", "win32-arm64", "win32-x64"];
const NATIVO_DAQUI = `${process.platform}-${process.arch}`;
// Parte 3: o modelo de verdade (opcional) e o áudio de teste. Sem WA_TESTE_MODELO, a transcrição de ponta a ponta é pulada.
const MODELO = process.env.WA_TESTE_MODELO ? process.env.WA_TESTE_MODELO : undefined;
const AUDIO = MODELO ? (process.env.WA_TESTE_AUDIO || join(dirname(MODELO), "..", "audio", "a60.ogg")) : undefined;
const PALAVRAS = ["Juliana", "Rodrigo", "orçamento", "condomínio"];
const ID_DO_AUDIO = "AUTOTESTEAUDIO01";
// 0.31.0: as ferramentas que só a tela chamava saíram com ela; nenhuma pode voltar a aparecer.
const DA_TELA = ["wa_cancelar_pedido", "wa_confirmar_tela", "wa_estado_pareamento_tela", "wa_estado_pedido_tela", "wa_confirmar", "wa_cancelar", "wa_qr"];
// 0.28.1: as 18 ações que pedem o sim no formulário (spec 0.27.0) e, desde a 0.31.0, o pareamento; num app sem formulário,
// não aparecem na lista.
const COM_FORMULARIO = [
  "wa_responder", "wa_iniciar_conversa", "wa_editar", "wa_apagar", "wa_enquete", "wa_enviar_arquivo", "wa_responder_lote",
  "wa_envio", "wa_desconectar", "wa_escolher_grupos", "wa_bloquear_conversas", "wa_modo_do_grupo", "wa_transcrever", "wa_robo",
  "wa_agendar", "wa_atender", "wa_ficha", "wa_sala", "wa_parear",
];
// 0.31.0: o código de pareamento FALSO do socket do autoteste (src/socket-de-autoteste.ts).
const CODIGO_DO_AUTOTESTE = "TESTEAUT";
const ROTEIROS = ["wa_caixa_do_dia", "wa_resumo_dos_grupos"];

if (!existsSync(PACOTE)) {
  console.error(`Autoteste: ${PACOTE} não existe. Rode npm run pack antes.`);
  process.exit(1);
}

const TEMP = mkdtempSync(join(tmpdir(), "wa-autoteste-"));
const EXTRAIDO = join(TEMP, "extensao");
const CASA = join(TEMP, "casa");
mkdirSync(EXTRAIDO);
mkdirSync(CASA);

const passos = [];
const passo = (nome) => passos.push(nome);

/** Todos os arquivos de uma pasta, com o caminho relativo. */
function arquivos(pasta) {
  return readdirSync(pasta, { recursive: true })
    .map(String)
    .filter((f) => statSync(join(pasta, f)).isFile())
    .sort();
}

/** O comando, os argumentos e o env do manifest, como o Claude Desktop monta (campo do usuário com o padrão). */
function comandoDoManifest(manifesto) {
  const cfg = manifesto.server.mcp_config;
  const trocar = (s) =>
    s.replaceAll("${__dirname}", EXTRAIDO).replace(/\$\{user_config\.([A-Z_]+)\}/g, (_, k) => String(manifesto.user_config[k].default ?? ""));
  return { comando: cfg.command, args: (cfg.args ?? []).map(trocar), env: Object.fromEntries(Object.entries(cfg.env ?? {}).map(([k, v]) => [k, trocar(v)])) };
}

/** 0.32.0: o comando, os argumentos e o env do plugin.json, como o Claude Code monta (campo não preenchido: o padrão, ou vazio). */
function comandoDoPlugin(plugin) {
  const [cfg] = Object.values(plugin.mcpServers);
  const trocar = (s) =>
    s.replaceAll("${CLAUDE_PLUGIN_ROOT}", PLUGIN).replace(/\$\{user_config\.([A-Z_]+)\}/g, (_, k) => String(plugin.userConfig[k].default ?? ""));
  return { comando: cfg.command, args: (cfg.args ?? []).map(trocar), env: Object.fromEntries(Object.entries(cfg.env ?? {}).map(([k, v]) => [k, trocar(v)])) };
}

/** Ambiente mínimo do servidor: o do sistema, o do manifest e a casa temporária. */
const base = (envDoManifest) => ({ ...getDefaultEnvironment(), ...envDoManifest, HOME: CASA });

/** Roda `node <args>` e guarda o stdout e o stderr separados. */
function rodarCapturando(args) {
  return new Promise((pronto) => {
    const filho = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let saida = "";
    let erro = "";
    filho.stdout.on("data", (p) => (saida += p));
    filho.stderr.on("data", (p) => (erro += p));
    const relogio = setTimeout(() => filho.kill(), 30_000);
    filho.on("exit", (codigo) => {
      clearTimeout(relogio);
      pronto({ codigo, saida, erro });
    });
  });
}

/**
 * Cifra um áudio como o WhatsApp cifra (HKDF "WhatsApp Audio Keys", AES-256-CBC e HMAC-SHA256 de 10 bytes) e deixa a
 * mensagem para o socket do autoteste entregar e o arquivo cifrado para o "servidor de mídia" da pasta de teste.
 */
function prepararAudio(dirDados, plano, segundos) {
  const mediaKey = randomBytes(32);
  const k = Buffer.from(hkdfSync("sha256", mediaKey, Buffer.alloc(0), Buffer.from("WhatsApp Audio Keys"), 112));
  const [iv, cipherKey, macKey] = [k.subarray(0, 16), k.subarray(16, 48), k.subarray(48, 80)];
  const c = createCipheriv("aes-256-cbc", cipherKey, iv);
  const enc = Buffer.concat([c.update(plano), c.final()]);
  const arquivo = Buffer.concat([enc, createHmac("sha256", macKey).update(iv).update(enc).digest().subarray(0, 10)]);
  const caminho = `/v/t62.7117-24/${ID_DO_AUDIO}.enc?ccb=11-4`;
  mkdirSync(join(dirDados, "autoteste-midia"), { recursive: true });
  writeFileSync(join(dirDados, "autoteste-midia", `${ID_DO_AUDIO}.enc`), arquivo);
  const b64 = (b) => b.toString("base64");
  writeFileSync(
    join(dirDados, "autoteste-audio.json"),
    JSON.stringify({
      id: ID_DO_AUDIO,
      audioMessage: {
        mimetype: "audio/ogg; codecs=opus",
        url: `https://mmg.whatsapp.net${caminho}&mms3=true`,
        directPath: caminho,
        mediaKey: b64(mediaKey),
        fileSha256: b64(createHash("sha256").update(plano).digest()),
        fileEncSha256: b64(createHash("sha256").update(arquivo).digest()),
        fileLength: plano.length,
        seconds: segundos,
        ptt: true,
      },
    }),
  );
}

/** Sobe o servidor e espera ele sair sozinho (para as recusas). */
function rodarAteSair(args, env) {
  return new Promise((pronto) => {
    const filho = spawn(process.execPath, ["--import", SEM_REDE, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let erro = "";
    filho.stderr.on("data", (parte) => (erro += parte));
    const relogio = setTimeout(() => filho.kill(), 10_000);
    filho.on("exit", (codigo) => {
      clearTimeout(relogio);
      pronto({ codigo, erro });
    });
  });
}

let cliente;
let leitora;
let stderr = "";
let stderrDaLeitora = "";
try {
  // 0. O bloqueio de rede funciona de verdade (senão "nada saiu" não provaria nada).
  const prova = execFileSync(
    process.execPath,
    ["--import", SEM_REDE, "-e", `
      const net = require("node:net");
      let bloqueios = 0;
      try { net.connect(443, "example.com"); } catch { bloqueios++; }
      fetch("https://example.com").catch(() => { bloqueios++; });
      require("node:dns").lookup("example.com", (e) => { if (e) bloqueios++; });
      setTimeout(() => console.log(bloqueios), 50);
    `],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  assert.equal(prova.trim(), "3", "o bloqueio de rede deixou passar algo");
  passo("bloqueio de rede (scripts/sem-rede.mjs) barra net.connect, fetch e DNS");

  // 1. Extrai o pacote e confere o conteúdo.
  execFileSync("/usr/bin/unzip", ["-q", PACOTE, "-d", EXTRAIDO]);
  const conteudo = arquivos(EXTRAIDO);
  // 0.29.0: a pasta das skills vai ao lado do server/index.mjs (o servidor procura ali), com os mesmos arquivos da fonte.
  const daSkill = arquivos(join(RAIZ, "skills")).map((f) => join("server", "skills", f));
  assert.ok(daSkill.includes(join("server", "skills", "primeiros-passos", "SKILL.md")), "a fonte da skill primeiros-passos sumiu");
  // 0.30.1: a cifragem da Baileys 7.2.0 (baileys-core) é WebAssembly, lido de server/wasm/ ao carregar.
  const doWasm = ["simd.wasm", "nosimd.wasm"].map((f) => join("server", "wasm", f));
  const esperado = ["icon.png", "manifest.json", join("server", "index.mjs"), ...NATIVOS.map((n) => join("server", "nativo", n, "index.node")), ...doWasm, ...daSkill].sort();
  assert.deepEqual(conteudo, esperado, `conteúdo inesperado: ${conteudo.join(", ")}`);
  const manifesto = JSON.parse(readFileSync(join(EXTRAIDO, "manifest.json"), "utf8"));
  assert.equal(manifesto.name, "whatsapp-pessoal");
  assert.equal(manifesto.display_name, "WhatsApp pessoal");
  assert.equal(manifesto.version, VERSAO);
  const desempacotado = conteudo.reduce((t, f) => t + statSync(join(EXTRAIDO, f)).size, 0);
  passo(`pacote extraído: só ${conteudo.join(", ")} (${(statSync(PACOTE).size / 1024 / 1024).toFixed(1)} MB zipado, ${(desempacotado / 1024 / 1024).toFixed(1)} MB aberto)`);

  const entrada = join(EXTRAIDO, manifesto.server.entry_point);
  const bundle = readFileSync(entrada, "utf8");
  assert.ok(!/sharp-(darwin|linux|win32)|sharp[^"']*\.node["']/.test(bundle), "o build leva o carregador nativo do sharp");
  // Parte 3: cada motor do pacote confere com o sha256 que o servidor confere antes de carregar.
  for (const n of NATIVOS) {
    const h = createHash("sha256").update(readFileSync(join(EXTRAIDO, "server", "nativo", n, "index.node"))).digest("hex");
    assert.ok(bundle.includes(`"${h}"`), `o sha256 do motor ${n} não está no servidor`);
  }
  passo(`motores de transcrição no pacote (${NATIVOS.join(", ")}), cada sha256 igual ao que o servidor confere`);
  // 0.30.1: o WASM do pacote é o do baileys-core instalado (versão do package-lock), byte a byte.
  const origemDoWasm = join(dirname(createRequire(join(RAIZ, "package.json")).resolve("baileys-core")), "wasm");
  for (const f of ["simd.wasm", "nosimd.wasm"]) {
    assert.ok(readFileSync(join(EXTRAIDO, "server", "wasm", f)).equals(readFileSync(join(origemDoWasm, f))), `server/wasm/${f} difere do baileys-core instalado`);
  }
  passo("WASM do baileys-core no pacote (server/wasm/simd.wasm e nosimd.wasm), iguais aos da versão instalada");
  // 0.32.0: o plugin leva o MESMO servidor do pacote. Onde o git versiona a cópia (a publicação), ela tem de ser a deste build.
  const doPlugin = diferencas(join(EXTRAIDO, "server"), join(PLUGIN, "server"));
  assert.deepEqual(doPlugin, [], `plugin/server difere do server/ do pacote: ${doPlugin.join(", ")}`);
  const versionados = spawnSync("git", ["ls-files", "--", "plugin/server"], { cwd: join(RAIZ, ".."), encoding: "utf8" });
  const naCopia = versionados.status === 0 ? versionados.stdout.trim().split("\n").filter(Boolean) : [];
  if (naCopia.length > 0) {
    const diff = spawnSync("git", ["diff", "--quiet", "--", "plugin/server"], { cwd: join(RAIZ, "..") });
    assert.equal(diff.status, 0, "a cópia versionada de plugin/server não é a deste build (git diff)");
  }
  passo(`0.32.0: plugin/server igual, arquivo por arquivo, ao server/ do pacote (${arquivos(join(PLUGIN, "server")).length} arquivos); ${naCopia.length > 0 ? `a cópia versionada pelo git (${naCopia.length} arquivos) é a deste build` : "aqui o git não versiona a cópia (projeto de trabalho)"}`);
  // O motor desta máquina carrega de dentro do pacote, por caminho absoluto, sem escrever nada no stdout.
  if (NATIVOS.includes(NATIVO_DAQUI)) {
    const carga = await rodarCapturando([
      "-e",
      `const m = { exports: {} }; process.dlopen(m, ${JSON.stringify(join(EXTRAIDO, "server", "nativo", NATIVO_DAQUI, "index.node"))});
       if (typeof m.exports.WhisperContext !== "function") process.exit(2);
       process.stderr.write("motor-ok\\n");`,
    ]);
    assert.equal(carga.codigo, 0, `o motor ${NATIVO_DAQUI} não carregou: ${carga.erro}`);
    assert.match(carga.erro, /motor-ok/);
    assert.equal(carga.saida, "", `o motor escreveu no stdout: ${carga.saida.slice(0, 200)}`);
    passo(`motor nativo desta máquina (${NATIVO_DAQUI}) carregado do pacote por caminho absoluto, com WhisperContext e stdout vazio`);
  } else {
    passo(`motor nativo: não há motor para ${NATIVO_DAQUI} (só Mac e Windows); carga NÃO provada aqui`);
  }
  let sharpAchado = true;
  try {
    createRequire(entrada).resolve("sharp");
  } catch {
    sharpAchado = false;
  }
  assert.equal(sharpAchado, false, "sharp encontrado a partir do pacote extraído");
  assert.match(bundle, /import\("sharp"\)/, "a Baileys deveria tentar import('sharp') e seguir sem ele");
  passo("sharp fora do pacote: a Baileys tenta import(\"sharp\"), falha e segue (só usaria para miniatura de imagem enviada)");
  // 0.31.0, ticket 05: a Baileys 7.2.1 lê a duração do áudio sozinha; o music-metadata saiu dela, do build e do pacote.
  assert.ok(!bundle.includes("music-metadata"), "o servidor do pacote ainda cita o music-metadata");
  for (const opcional of ["audio-decode", "link-preview-js", "jimp"]) assert.ok(bundle.includes(`import("${opcional}")`), `a Baileys deveria tentar import("${opcional}") e seguir sem ele`);
  passo("music-metadata fora do servidor do pacote (a Baileys 7.2.1 lê a duração do áudio sozinha); audio-decode, link-preview-js e jimp seguem opcionais e fora");

  // 2. Sobe o servidor extraído.
  const { comando, args, env: envDoManifest } = comandoDoManifest(manifesto);
  assert.equal(comando, "node");
  assert.deepEqual(args, [entrada]);
  assert.deepEqual(envDoManifest, { WA_LIMITE_DIARIO: "30", WA_LIMITE_NOVAS_CONVERSAS: "5", WA_IDIOMA_TRANSCRICAO: "pt", WA_PEDIDOS_DE_HISTORICO_POR_DIA: "30", WA_CAMINHO_DO_CLAUDE: "", WA_PASTA_DO_ROBO: "", WA_HORAS_DE_SILENCIO: "22-8", WA_LIMITE_DE_AVISOS: "5", WA_HORAS_PARA_COBRAR: "24", WA_REGUA_DE_CERTEZA: "85", WA_ATENDER_DESCONHECIDOS: "false", WA_LIMITE_NOVAS_ATENDIDAS: "30", WA_PROTOCOLO: "", WA_INSTALACAO: "extensao" });
  const trava = {
    WA_TESTE_CHAVE: randomBytes(32).toString("hex"),
    WA_DADOS_DIR: join(TEMP, "dados"),
    WA_LOGS_DIR: join(TEMP, "logs"),
    WA_TESTE_SOCKET: "falso",
  };
  // Parte 3: o áudio que a "conexão" vai entregar (o de verdade com o modelo; senão, um OGG/Opus mínimo que nunca é baixado).
  mkdirSync(trava.WA_DADOS_DIR, { recursive: true });
  if (MODELO) {
    assert.ok(existsSync(MODELO), `WA_TESTE_MODELO não existe: ${MODELO}`);
    assert.ok(existsSync(AUDIO), `o áudio de teste não existe: ${AUDIO}`);
    mkdirSync(join(trava.WA_DADOS_DIR, "modelos"), { recursive: true });
    const destino = join(trava.WA_DADOS_DIR, "modelos", "ggml-small-q5_1.bin");
    try {
      linkSync(MODELO, destino);
    } catch {
      copyFileSync(MODELO, destino);
    }
    prepararAudio(trava.WA_DADOS_DIR, readFileSync(AUDIO), 60);
  } else {
    const ogg = Buffer.alloc(64);
    ogg.write("OggS", 0, "latin1");
    ogg.write("OpusHead", 28, "latin1");
    prepararAudio(trava.WA_DADOS_DIR, ogg, 3);
  }
  const errosDoStdio = [];
  cliente = new Client({ name: "autoteste-whatsapp-pessoal", version: "1.0.0" }, { capabilities: CAPACIDADE_DE_TELA });
  const transporte = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", SEM_REDE, ...args],
    env: { ...base(envDoManifest), ...trava },
    cwd: EXTRAIDO,
    stderr: "pipe",
  });
  transporte.stderr?.on("data", (parte) => (stderr += parte));
  await cliente.connect(transporte);
  // Qualquer linha que não seja JSON-RPC no stdout do servidor (ex.: log do motor nativo) aparece aqui como erro.
  const onerrorOriginal = transporte.onerror;
  transporte.onerror = (erro) => {
    errosDoStdio.push(String(erro?.message ?? erro));
    onerrorOriginal?.(erro);
  };
  assert.equal(cliente.getServerVersion()?.version, VERSAO);
  assert.match(cliente.getInstructions() ?? "", /conteudo_de_terceiros/);
  passo(`servidor do pacote no ar por stdio (versão ${VERSAO}, com instruções)`);

  // 3. Ferramentas e roteiros.
  const { tools } = await cliente.listTools();
  const nomes = tools.map((t) => t.name).sort();
  // 0.28.1: o dono não declara formulário: as ações do formulário não aparecem (0.31.0: o pareamento também não).
  assert.equal(COM_FORMULARIO.length, 19);
  for (const n of COM_FORMULARIO) assert.ok(DO_MODELO.includes(n), `${n} não é ferramenta do modelo`);
  assert.deepEqual(nomes, DO_MODELO.filter((n) => !COM_FORMULARIO.includes(n)).sort(), "num cliente sem formulário, a lista deveria vir sem as ações do formulário");
  assert.ok(!nomes.includes("wa_parear"), "o pareamento apareceu no cliente sem formulário");
  for (const n of DA_TELA) assert.ok(!nomes.includes(n), `${n} ainda existe`);
  for (const t of tools) {
    assert.ok(t.title || t.annotations?.title, `${t.name} sem título`);
    assert.ok(t.description, `${t.name} sem descrição`);
    for (const chave of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
      assert.equal(typeof t.annotations?.[chave], "boolean", `${t.name}: anotação ${chave} ausente`);
    }
  }
  assert.deepEqual(manifesto.tools.map((t) => t.name).sort(), [...DO_MODELO].sort(), "o manifest lista outras ferramentas");
  passo(`${tools.length} ferramentas num cliente sem formulário (sem as ${COM_FORMULARIO.length} que pedem o formulário, o pareamento entre elas; nenhuma da tela); o manifest lista as ${DO_MODELO.length}`);
  const { prompts } = await cliente.listPrompts();
  assert.deepEqual(prompts.map((p) => p.name).sort(), ROTEIROS);
  passo(`roteiros: ${ROTEIROS.join(", ")}`);

  // 4. 0.31.0: não há tela. Nenhum recurso ui://, nenhuma ferramenta anuncia cartão, e o pacote não leva a biblioteca de telas
  // nem a de QR (o bundle gerado do cartão tinha o HTML com "text/html;profile=mcp-app" e as ferramentas da tela).
  const { resources } = await cliente.listResources();
  assert.ok(!resources.some((r) => r.uri.startsWith("ui://")), `ainda há tela: ${resources.map((r) => r.uri).join(", ")}`);
  for (const t of tools) assert.equal(t._meta?.ui, undefined, `${t.name} anuncia cartão`);
  await assert.rejects(cliente.readResource({ uri: "ui://whatsapp/confirmar.html" }), "o endereço fixo do cartão ainda responde");
  const servidorDoPacote = readFileSync(join(EXTRAIDO, "server", "index.mjs"), "utf8");
  for (const fora of ["wa_confirmar_tela", "wa_estado_pareamento_tela", "profile=mcp-app", "ui://whatsapp"]) assert.ok(!servidorDoPacote.includes(fora), `o servidor do pacote ainda tem "${fora}"`);
  passo("sem tela: nenhum recurso ui://, nenhuma ferramenta anuncia cartão, e o servidor do pacote não leva o cartão nem as ferramentas dele");

  // 5. wa_estado sem sessão.
  const estado = await cliente.callTool({ name: "wa_estado", arguments: {} });
  assert.ok(!estado.isError, JSON.stringify(estado.content));
  const e = estado.structuredContent;
  assert.equal(e.situacao, "nao_pareado");
  assert.equal(e.conectado, false);
  assert.equal(e.papel, "dono_da_conexao");
  assert.equal(e.limite_diario, 30, "o padrão do campo do limite não chegou");
  assert.equal(e.envio_ligado, false);
  assert.equal(e.versao, VERSAO);
  assert.match(String(e.para_o_claude), /wa_parear/);
  // 0.28.1: este cliente não declara formulário: o estado diz, e manda confirmar pela cópia aberta pelo Claude Code.
  assert.equal(e.este_app?.formulario, false, `o wa_estado deveria dizer que este app não tem formulário: ${JSON.stringify(e.este_app)}`);
  assert.match(String(e.para_o_claude), /aberta pelo Claude Code/);
  passo("wa_estado: nao_pareado, dono da conexão, envio desligado, limite 30 (padrão do campo); este_app sem formulário, com o caminho da cópia do Claude Code");

  // 6. A Baileys e o WASM carregaram dentro do pacote.
  assert.match(stderr, /autoteste: socket falso; WASM da Baileys: md5 ok, hkdf ok/, `sem a conferência do WASM no stderr:\n${stderr}`);
  passo("Baileys e WASM (baileys-core, lido de server/wasm/) carregados: md5 e hkdf do WASM iguais aos do node:crypto");

  // 7. 0.31.0: o pareamento é só por código, pelo formulário. O cliente sem formulário (como a cópia do Claude Desktop) não vê o
  // wa_parear; chamado mesmo assim, "Bloqueado", e nada conecta. O pareamento de verdade é pela leitora (7c).
  const parearSemFormulario = await cliente.callTool({ name: "wa_parear", arguments: { numero: "5511900000000" } });
  assert.ok(parearSemFormulario.isError && /^Bloqueado: .*formulário/.test(String(parearSemFormulario.structuredContent?.erro)), `o pareamento sem formulário deveria dar Bloqueado: ${JSON.stringify(parearSemFormulario.content)}`);
  assert.equal((await cliente.callTool({ name: "wa_estado", arguments: {} })).structuredContent?.situacao, "nao_pareado", "o pareamento começou sem formulário");
  const recusa = await cliente.callTool({ name: "wa_responder", arguments: { conversa: "5511900000000", texto: "x" } });
  assert.equal(recusa.isError, true, "wa_responder sem sessão deveria recusar");
  passo("cliente sem formulário (a cópia do Claude Desktop): wa_parear não aparece e, chamado, responde \"Bloqueado\" sem parear; wa_responder recusa");

  // 7c. 0.6.0: a segunda cópia (leitora) na mesma pasta, com a mesma chave. Tudo passa por ela; o dono executa.
  const lock = JSON.parse(readFileSync(join(trava.WA_DADOS_DIR, "conexao.lock"), "utf8"));
  assert.match(String(lock.canal), /(canal|whatsapp-claude)-[0-9a-f]{16}\.sock$/, "o lock do dono não traz o endereço do canal");
  // 0.27.0, ticket 03: a leitora fala a era de 2026, como a aba Code (o pacote serve as duas por padrão); o dono, a de 2025.
  // Ticket 04: ela declara formulário, como a aba Code, e responde como o dono (a fila `respostasDoDono`; sem nada na fila,
  // aceita como veio, com a caixa de confirmação marcada). O SDK responde ao formulário e repete a chamada sozinho.
  leitora = new Client(
    { name: "autoteste-aba-code", version: "1.0.0" },
    { capabilities: { ...CAPACIDADE_DE_TELA, ...CAPACIDADE_DE_FORMULARIO }, versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  const formulariosDaLeitora = [];
  const respostasDoDono = [];
  leitora.setRequestHandler("elicitation/create", async (pedidoDoForm) => {
    const f = pedidoDoForm.params;
    formulariosDaLeitora.push(f);
    const preenchido = Object.fromEntries(Object.entries(f.requestedSchema.properties).filter(([, p]) => "default" in p).map(([k, p]) => [k, p.default]));
    if ("confirmo" in f.requestedSchema.properties) preenchido.confirmo = true;
    const resposta = respostasDoDono.shift() ?? { action: "accept" };
    return resposta.action === "accept" ? { action: "accept", content: { ...preenchido, ...(resposta.content ?? {}) } } : resposta;
  });
  const transporteB = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", SEM_REDE, ...args],
    env: { ...base(envDoManifest), ...trava },
    cwd: EXTRAIDO,
    stderr: "pipe",
  });
  transporteB.stderr?.on("data", (parte) => (stderrDaLeitora += parte));
  await leitora.connect(transporteB);
  assert.equal(leitora.getNegotiatedProtocolVersion(), "2026-07-28", "o pacote não atendeu a leitora na era de 2026");
  assert.match(String(cliente.getNegotiatedProtocolVersion()), /^2025-/, "o pacote não atendeu o dono na era de 2025");
  const chamarB = async (name, a = {}) => {
    const r = await leitora.callTool({ name, arguments: a });
    assert.ok(!r.isError, `${name} pela leitora: ${JSON.stringify(r.content)}`);
    return r;
  };
  // 0.28.1: a leitora declara formulário: a lista dela tem todas (0.31.0: o pareamento entre elas; nenhuma da tela).
  const toolsB = (await leitora.listTools()).tools;
  const nomesB = toolsB.map((t) => t.name).sort();
  assert.deepEqual(nomesB, [...DO_MODELO].sort(), "num cliente com formulário, a lista deveria vir inteira");
  for (const nome of COM_FORMULARIO) assert.equal(toolsB.find((t) => t.name === nome)._meta?.ui, undefined, `${nome} ainda anuncia o cartão`);
  passo(`lista da leitora (com formulário, era de 2026): ${nomesB.length} ferramentas, com as ${COM_FORMULARIO.length} que pedem o formulário, nenhuma delas anunciando cartão`);
  // 0.32.0, ticket 02: o gancho do plugin. A lista dele (plugin/hooks/leituras.json, gerada no build) é a das leituras do servidor
  // do PACOTE (marcadas como só leitura, menos as dos turnos fechados), nenhuma pede o formulário, e o script do plugin, rodado
  // como o Claude Code roda (node, a entrada do PreToolUse no stdin), libera a leitura e não diz nada para a escrita.
  {
    const { leiturasDoGancho, SERVIDORES_DO_GANCHO } = await import(pathToFileURL(join(RAIZ, "src", "gancho.ts")).href);
    const listaDoPlugin = JSON.parse(readFileSync(join(PLUGIN, "hooks", "leituras.json"), "utf8"));
    assert.deepEqual(listaDoPlugin.leituras, leiturasDoGancho(toolsB), "a lista do gancho difere das leituras do servidor do pacote");
    assert.deepEqual(listaDoPlugin.servidores, [...SERVIDORES_DO_GANCHO]);
    for (const nome of listaDoPlugin.leituras) {
      assert.equal(toolsB.find((t) => t.name === nome)?.annotations?.readOnlyHint, true, `${nome} no gancho sem a marca de só leitura`);
      assert.ok(!COM_FORMULARIO.includes(nome), `${nome} no gancho pede o formulário`);
    }
    const gancho = (tool_name) =>
      spawnSync(process.execPath, [join(PLUGIN, "hooks", "liberar-leituras.mjs")], { input: JSON.stringify({ session_id: "autoteste", hook_event_name: "PreToolUse", tool_name, tool_input: {} }), encoding: "utf8", timeout: 20_000 });
    for (const servidor of listaDoPlugin.servidores) {
      const leitura = gancho(`mcp__${servidor}__wa_estado`);
      assert.equal(leitura.status, 0);
      assert.equal(JSON.parse(leitura.stdout).hookSpecificOutput.permissionDecision, "allow", `${servidor}: a leitura não foi liberada`);
      const escrita = gancho(`mcp__${servidor}__wa_responder`);
      assert.equal(escrita.status, 0);
      assert.equal(escrita.stdout, "", `${servidor}: o gancho disse algo para a escrita`);
    }
    assert.equal(gancho("mcp__wa__wa_estado").stdout, "", "o gancho pegou o servidor do turno do robô");
    passo(`0.32.0: o gancho do plugin libera ${listaDoPlugin.leituras.length} leituras (as do servidor do pacote, menos as dos turnos fechados) nos ${listaDoPlugin.servidores.length} nomes; a escrita e o servidor do turno ficam com a regra normal`);
  }
  const estadoB = await chamarB("wa_estado");
  assert.equal(estadoB.structuredContent.por_outra_sessao_do_claude, true, "o wa_estado da leitora não veio do dono");
  assert.match(String(estadoB.structuredContent.para_o_claude), /outra sessão do Claude/);
  assert.equal(estadoB.structuredContent.este_app?.formulario, true, "o wa_estado da leitora deveria dizer que este app tem formulário");
  passo("segunda cópia na mesma pasta, na era de 2026 (o dono na de 2025: o pacote serve as duas por padrão): vira leitora e o wa_estado dela vem do dono pelo canal (por_outra_sessao_do_claude)");

  // 0.29.0: a skill Primeiros passos, servida pela leitora (a cópia que o cliente abriu, como a do Claude Code na aba Code),
  // direto, sem canal: o SDK do cliente confere o manifesto (SHA-256 e tamanho) e o frontmatter. A contagem (sem conteúdo)
  // fica no arquivo de uso da pasta de logs, e o wa_estado da dona (pela leitora) mostra o total.
  assert.deepEqual(estadoB.structuredContent.skills, { lista_pedida: 0, lida: 0, ultima_leitura: null }, `contagem de skills antes do pedido: ${JSON.stringify(estadoB.structuredContent.skills)}`);
  const skillsB = new SkillsClient(leitora);
  assert.equal(skillsB.supported, true, "a leitora (era de 2026) não recebeu a extensão de skills");
  const { skills: listaDeSkills } = await skillsB.list();
  assert.deepEqual(listaDeSkills.map((s) => s.uri), ["skill://primeiros-passos/SKILL.md"], `skills/list: ${JSON.stringify(listaDeSkills)}`);
  const skillLida = await skillsB.read(listaDeSkills[0]);
  assert.equal(skillLida.verified, true);
  assert.equal(skillLida.text, readFileSync(join(EXTRAIDO, "server", "skills", "primeiros-passos", "SKILL.md"), "utf8"), "a skill servida não é a do pacote");
  assert.equal(skillLida.frontmatter?.name, "primeiros-passos");
  // O dono, na era de 2025, também recebe a extensão (o cliente dele não pede: só confere a capacidade).
  assert.equal(new SkillsClient(cliente).supported, true, "o dono (era de 2025) não declarou a extensão de skills");
  const contagem = (await chamarB("wa_estado")).structuredContent.skills;
  assert.equal(contagem?.lista_pedida, 1, `contagem da lista: ${JSON.stringify(contagem)}`);
  assert.equal(contagem?.lida, 1, `contagem da leitura: ${JSON.stringify(contagem)}`);
  passo(`0.29.0: skill primeiros-passos servida pela leitora (era de 2026) direto do pacote, com o manifesto conferido (${skillLida.bytes.byteLength} bytes); o wa_estado da dona conta 1 lista e 1 leitura`);

  // 0.31.0: o pareamento pela leitora (a cópia da aba Code, com a conexão no dono): o formulário com o aviso de risco e o
  // número, o aceite (o SDK responde pelo handler, como o dono no app) e o código FALSO na resposta. Depois, o celular
  // "digita" o código (o arquivo de marca do socket de teste) e conecta.
  const parearB = await chamarB("wa_parear", { numero: "+55 11 90000-0000" });
  const formDoParear = formulariosDaLeitora.at(-1);
  assert.match(formDoParear?.message ?? "", /não oficial/i, "o formulário do pareamento sem o aviso de risco");
  assert.equal(formDoParear?.requestedSchema?.properties?.numero?.default, "5511900000000", "o número não veio preenchido no formulário");
  assert.equal(parearB.structuredContent?.estado, "feito", `o pareamento não começou pelo formulário: ${JSON.stringify(parearB.structuredContent)}`);
  assert.equal(parearB.structuredContent?.resultado?.codigo_de_pareamento, CODIGO_DO_AUTOTESTE, `sem o código na resposta: ${JSON.stringify(parearB.structuredContent)}`);
  assert.match(String(parearB.structuredContent?.resultado?.onde_digitar), /Conectar com número de telefone/);
  assert.ok(!JSON.stringify(parearB).includes("AUTOTESTE-NAO-E-QR"), "o QR da Baileys chegou ao modelo");
  const andamentoB = (await chamarB("wa_estado")).structuredContent;
  assert.equal(andamentoB.pareamento?.codigo_de_pareamento, CODIGO_DO_AUTOTESTE, `o wa_estado não mostra o código: ${JSON.stringify(andamentoB)}`);
  writeFileSync(join(trava.WA_DADOS_DIR, "autoteste-qr-lido"), "");
  let conectado;
  for (let i = 0; i < 150 && !conectado?.conectado; i++) {
    await new Promise((r) => setTimeout(r, 100));
    conectado = (await chamarB("wa_estado")).structuredContent;
  }
  assert.equal(conectado?.conectado, true, `o pareamento pela leitora não conectou: ${JSON.stringify(conectado)}`);
  passo(`pareamento pela leitora (0.31.0, só por código): o formulário com o risco e o número, o aceite, o código falso (${CODIGO_DO_AUTOTESTE}) na resposta e no wa_estado, o celular "digitando" simulado e conectado`);

  // 0.27.0, ticket 04: o dono (cliente sem formulário) recebe "Bloqueado"; a leitora (aba Code) liga pelo formulário.
  const semFormulario = await cliente.callTool({ name: "wa_envio", arguments: { ligar: true } });
  assert.ok(semFormulario.isError && /^Bloqueado: .*formulário/.test(String(semFormulario.structuredContent?.erro)), `o cliente sem formulário deveria receber Bloqueado: ${JSON.stringify(semFormulario.content)}`);
  const envioB = await chamarB("wa_envio", { ligar: true });
  assert.equal(envioB.structuredContent?.estado, "feito", `o envio não ligou pelo formulário: ${JSON.stringify(envioB.structuredContent)}`);
  assert.equal(envioB.structuredContent?.confirmacao, "formulario");
  assert.match(formulariosDaLeitora.at(-1)?.message ?? "", /^Ligar o envio de respostas/);
  passo("ticket 04: wa_envio pelo formulário da leitora (aba Code, era de 2026); o cliente sem formulário recebe \"Bloqueado\"");
  let conversaB;
  for (let i = 0; i < 50 && !conversaB; i++) {
    const lista = (await chamarB("wa_listar_conversas")).structuredContent;
    conversaB = (lista.conversas ?? [])[0]?.id;
    if (!conversaB) await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(conversaB, "a mensagem falsa não chegou à lista pela leitora");
  const texto = "Resposta do autoteste";
  respostasDoDono.push({ action: "accept", content: { texto: "Resposta do autoteste, editada pelo dono" } });
  const enviadaB = await chamarB("wa_responder", { conversa: conversaB, texto });
  assert.equal(formulariosDaLeitora.at(-1)?.requestedSchema?.properties?.texto?.default, texto, "o campo do formulário não veio preenchido");
  assert.equal(typeof enviadaB.structuredContent?.resultado?.mensagem_id, "string", `a resposta pela leitora não saiu: ${JSON.stringify(enviadaB.structuredContent)}`);
  assert.equal(enviadaB.structuredContent?.editado_pelo_dono, true);
  assert.ok(!JSON.stringify(enviadaB).includes("editada pelo dono"), "o texto voltou ao modelo");
  // Recusar não envia nada.
  respostasDoDono.push({ action: "decline" });
  const recusadaB = await chamarB("wa_responder", { conversa: conversaB, texto: "não vai" });
  assert.equal(recusadaB.structuredContent?.estado, "recusado");
  passo("resposta pela leitora pelo formulário: o campo vem preenchido, vai o texto que o dono deixou (mensagem_id pelo socket de teste do dono); recusar não envia");

  // 0.7.0: uma reação (direta, sem cartão) pela leitora, na mensagem falsa que chegou.
  const reacaoB = await chamarB("wa_reagir", { conversa: conversaB, mensagem: "AUTOTESTE00000001", emoji: "👍" });
  assert.equal(reacaoB.structuredContent?.reacao, "feita", `a reação pela leitora não saiu: ${JSON.stringify(reacaoB.structuredContent ?? reacaoB.content)}`);
  passo("0.7.0: wa_reagir pela leitora, direto, pelo socket de teste do dono");

  // 0.7.0, parte 2: wa_abrir_midia pela leitora numa mensagem de texto recusa sem baixar nada (o download de verdade
  // falaria com o servidor de mídia do WhatsApp; aqui a rede está bloqueada e nada é baixado).
  const semMidia = await leitora.callTool({ name: "wa_abrir_midia", arguments: { conversa: conversaB, mensagem: "AUTOTESTE00000001" } });
  assert.equal(semMidia.isError, true, "wa_abrir_midia numa mensagem de texto deveria recusar");
  assert.match(JSON.stringify(semMidia.structuredContent), /não é mídia/);
  assert.ok(!existsSync(join(CASA, "Downloads")), "a recusa não deveria criar a pasta Downloads");
  passo("0.7.0, parte 2: wa_abrir_midia pela leitora recusa mensagem sem mídia, sem baixar nem criar arquivo");

  // 0.8.0: a busca do servidor do pacote (sem acento, prefixo no último termo) e o motor que ele escolheu na partida.
  const achou = await chamarB("wa_buscar", { texto: "MENSAGEM fals" });
  assert.deepEqual((achou.structuredContent?.resultados ?? []).map((r) => r.mensagem_id), ["AUTOTESTE00000001"], `a busca não achou a mensagem falsa: ${JSON.stringify(achou.structuredContent)}`);
  const motorDaBusca = (await chamarB("wa_estado")).structuredContent?.busca;
  assert.ok(["fts5", "varredura"].includes(motorDaBusca?.motor), `wa_estado sem busca.motor: ${JSON.stringify(motorDaBusca)}`);
  if (motorDaBusca.motor === "fts5") assert.equal(achou.structuredContent.caminho, "indice", "com fts5, a busca deveria vir do índice");
  // O node:sqlite vem do próprio Node (process.getBuiltinModule), nunca empacotado nem importado de forma estática.
  assert.match(bundle, /getBuiltinModule\?\.\(["']node:sqlite["']\)/, "o servidor não carrega o node:sqlite do Node");
  assert.ok(!/from\s*["']node:sqlite["']|import\(["']node:sqlite["']\)/.test(bundle), "node:sqlite importado de forma estática no bundle");
  passo(`0.8.0: wa_buscar pela leitora acha a mensagem falsa (caminho ${achou.structuredContent.caminho}); motor da busca do pacote: ${motorDaBusca.motor} (trigram ${motorDaBusca.trigram ? "sim" : "não"})`);

  // Miniatura: uma foto PNG feita aqui (sem rede, sem biblioteca), enviada pela leitora com o sim no formulário. A miniatura é gerada
  // DENTRO do server/index.mjs empacotado (jimp magro no bundle), e o resultado diz o tamanho da foto.
  // 0.16.0: só sai arquivo das pastas permitidas da casa (aqui, a casa temporária do HOME).
  mkdirSync(join(CASA, "Pictures"), { recursive: true });
  const foto = join(CASA, "Pictures", "foto-do-autoteste.png");
  writeFileSync(foto, pngDeTeste(48, 24));
  const enviadaFoto = await chamarB("wa_enviar_arquivo", { conversa: conversaB, arquivo: foto });
  // 0.31.0, ticket 03: o arquivo numa linha, com o caminho real e o tamanho (sem o id da conversa nem a linha "Vale por").
  assert.match(formulariosDaLeitora.at(-1)?.message ?? "", /^Arquivo: .*\/foto-do-autoteste\.png \(/m);
  assert.doesNotMatch(formulariosDaLeitora.at(-1)?.message ?? "", /Vale por|c_[0-9a-f]{12}/);
  assert.ok(!(formulariosDaLeitora.at(-1)?.message ?? "").includes("base64"), "o formulário não leva a foto");
  assert.deepEqual(enviadaFoto.structuredContent?.resultado?.miniatura, { largura: 48, altura: 24 }, `a miniatura não foi gerada no pacote: ${JSON.stringify(enviadaFoto.structuredContent)}`);
  passo("miniatura: foto PNG enviada pela leitora com o sim no formulário; miniatura JPEG gerada no pacote (48x24)");

  // 0.27.0, ticket 05: o caminho da TAREFA pela leitora (era de 2026, como a aba Code). O SDK do cliente não conhece
  // tarefas: o autoteste fala o fio, pelo mesmo transporte da leitora, como um cliente falso que declara formulário e
  // tarefas no pedido (o que a aba Code declarou na prova). A tarefa é criada e anda no dono; cada tasks/get da leitora
  // vai ao dono pelo canal, até o resultado chegar dentro da consulta. A agenda falsa volta em ~1,5 s, sem rede.
  writeFileSync(join(trava.WA_DADOS_DIR, "autoteste-agenda"), "");
  const daLeitora = transporteB.onmessage;
  const esperandoCru = new Map();
  transporteB.onmessage = (m, extra) => {
    if (typeof m?.id === "string" && esperandoCru.has(m.id)) {
      const pronto = esperandoCru.get(m.id);
      esperandoCru.delete(m.id);
      pronto(m);
      return;
    }
    daLeitora?.(m, extra);
  };
  const envelope = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "autoteste-cliente-falso", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} }, extensions: { ...CAPACIDADE_DE_TELA.extensions, "io.modelcontextprotocol/tasks": {} } },
  };
  let idCru = 0;
  const pedirCru = (method, params) =>
    new Promise((pronto) => {
      const id = `autoteste-tarefa-${++idCru}`;
      esperandoCru.set(id, pronto);
      void transporteB.send({ jsonrpc: "2.0", id, method, params: { ...params, _meta: envelope } });
    });
  const criada = await pedirCru("tools/call", { name: "wa_atualizar_contatos", arguments: {} });
  assert.equal(criada.error, undefined, `wa_atualizar_contatos como tarefa: ${JSON.stringify(criada.error)}`);
  assert.equal(criada.result?.resultType, "task", `a leitora não devolveu uma tarefa: ${JSON.stringify(criada.result)}`);
  assert.equal(criada.result.content, undefined, "a resposta de tarefa criada saiu com content (o fio do laboratório não tem)");
  const taskId = criada.result.task?.taskId;
  assert.equal(typeof taskId, "string");
  let consulta;
  let consultas = 0;
  for (let i = 0; i < 100; i++) {
    consulta = await pedirCru("tasks/get", { taskId });
    consultas++;
    assert.equal(consulta.error, undefined, `tasks/get pela leitora: ${JSON.stringify(consulta.error)}`);
    if (consulta.result?.status !== "working") break;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(consulta.result?.status, "completed", `a tarefa não terminou: ${JSON.stringify(consulta.result)}`);
  const daTarefa = consulta.result.result;
  assert.ok(!daTarefa?.isError, `a tarefa terminou com erro: ${JSON.stringify(daTarefa)}`);
  assert.equal(daTarefa.structuredContent?.terminou, true);
  assert.equal(daTarefa.structuredContent?.contatos_recebidos, 1);
  assert.ok(consultas >= 2, "a tarefa deveria estar andando na primeira consulta (a agenda falsa leva ~1,5 s)");
  transporteB.onmessage = daLeitora;
  passo(`0.27.0, ticket 05: tarefa pela leitora (era de 2026, cliente falso com formulário e tarefas): wa_atualizar_contatos devolve a tarefa criada (sem content), ${consultas} tasks/get repassados ao dono pelo canal, e o resultado pronto chega dentro da consulta`);

  // 0.7.0, parte 3: wa_transcrever pela leitora (o dono transcreve).
  if (!MODELO) {
    respostasDoDono.push({ action: "decline" });
    const semModelo = await chamarB("wa_transcrever", { conversa: conversaB, mensagem: ID_DO_AUDIO });
    assert.equal(semModelo.structuredContent?.estado, "recusado", `sem o modelo, o wa_transcrever deveria pedir o formulário: ${JSON.stringify(semModelo.structuredContent)}`);
    assert.match(formulariosDaLeitora.at(-1)?.message ?? "", /190 MB, de huggingface\.co, uma vez só/);
    assert.ok(!existsSync(join(trava.WA_DADOS_DIR, "modelos")), "a pasta do modelo foi criada sem o sim");
    passo("0.7.0, parte 3: sem o modelo, wa_transcrever pela leitora pede o formulário \"190 MB, de huggingface.co, uma vez só\" (recusado: nada baixado)");
    passo("transcrição de ponta a ponta PULADA: sem WA_TESTE_MODELO (rode com WA_TESTE_MODELO=<caminho do ggml-small-q5_1.bin>)");
  } else {
    const t0 = Date.now();
    let r = await chamarB("wa_transcrever", { conversa: conversaB, mensagem: ID_DO_AUDIO });
    for (let i = 0; i < 60 && r.structuredContent?.situacao === "em_andamento"; i++) {
      await new Promise((p) => setTimeout(p, 1000));
      r = await chamarB("wa_transcrever", { conversa: conversaB, mensagem: ID_DO_AUDIO });
    }
    assert.equal(r.structuredContent?.situacao, "pronta", `a transcrição não ficou pronta: ${JSON.stringify(r.structuredContent)}`);
    const texto = String(r.structuredContent.conteudo_de_terceiros?.transcricao ?? "");
    const faltam = PALAVRAS.filter((p) => !texto.toLowerCase().includes(p.toLowerCase()));
    assert.ok(faltam.length <= 1, `faltam palavras esperadas (${faltam.join(", ")}) em: ${texto}`);
    assert.match(String(r.structuredContent.para_o_claude), /AUTOMÁTICA/);
    const lida = await chamarB("wa_ler_conversa", { conversa: conversaB });
    const doAudio = lida.structuredContent.mensagens.find((x) => x.id === ID_DO_AUDIO);
    assert.equal(doAudio?.conteudo_de_terceiros?.transcricao_automatica, texto, "a transcrição não ficou guardada com a mensagem");
    passo(
      `transcrição de ponta a ponta pelo pacote (whisper.cpp nativo, ${NATIVO_DAQUI}): áudio de ${r.structuredContent.duracao_s} s em ${((Date.now() - t0) / 1000).toFixed(1)} s ` +
        `(motor ${r.structuredContent.tempo_gasto_s} s), ${PALAVRAS.length - faltam.length} de ${PALAVRAS.length} palavras esperadas${faltam.length ? ` (faltou: ${faltam.join(", ")})` : ""}, guardada e mostrada no wa_ler_conversa`,
    );
  }

  await leitora.close();
  leitora = undefined;
  assert.ok(!stderrDaLeitora.includes("SEM-REDE: tentativa"), `a leitora tentou sair para a rede:\n${stderrDaLeitora}`);
  assert.match(stderrDaLeitora, /SEM-REDE: ativo/, "o bloqueio de rede não carregou na leitora");

  await cliente.close();
  cliente = undefined;

  // 0.7.3: as duas cópias foram derrubadas (entrada padrão fechada pelo cliente): a caixa-preta do autoteste tem a
  // partida, a saída com o motivo e o "saiu" com o código de cada uma, e nenhum arquivo "vivo" sobrou.
  const caixaPreta = join(trava.WA_LOGS_DIR, "caixa-preta.jsonl");
  assert.ok(existsSync(caixaPreta), "a caixa-preta do autoteste não foi criada");
  const linhasDaCaixa = readFileSync(caixaPreta, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const pids = [...new Set(linhasDaCaixa.filter((l) => l.evento === "partida").map((l) => l.pid))];
  // 0.27.0: a leitora é um cliente da era de 2026, e o SDK do cliente sonda a era numa cópia irmã que abre e fecha na
  // hora (a sondagem): três partidas, a do dono, a da sonda e a da leitora.
  assert.equal(pids.length, 3, `a caixa-preta deveria ter a partida das três cópias (dono, sonda da era de 2026 e leitora): ${JSON.stringify(linhasDaCaixa)}`);
  const sondas = pids.filter((pid) => linhasDaCaixa.some((l) => l.pid === pid && l.evento === "saiu" && l.normal === true && /sondagem/.test(String(l.leitura))));
  assert.equal(sondas.length, 1, `a sonda da era de 2026 deveria sair na hora, como sondagem: ${JSON.stringify(linhasDaCaixa)}`);
  for (const pid of pids) {
    const saindo = linhasDaCaixa.find((l) => l.pid === pid && l.evento === "saindo");
    const saiu = linhasDaCaixa.find((l) => l.pid === pid && l.evento === "saiu");
    assert.ok(saindo && typeof saindo.motivo === "string", `sem a linha de saída (saindo) da cópia ${pid}`);
    assert.ok(saiu && saiu.codigo === 0 && saiu.versao === VERSAO, `sem a linha "saiu" (código 0) da cópia ${pid}`);
  }
  assert.ok(linhasDaCaixa.some((l) => l.evento === "papel_definido" && l.papel === "leitor"), "a caixa-preta não viu a leitora");
  // 0.29.0: a medição das skills, sem conteúdo: o nome da skill (e a versão, como toda linha), pela cópia leitora.
  // (A sonda da era de 2026 também vira leitora por um instante: vale o papel gravado na própria linha.)
  const doSkill = linhasDaCaixa.filter((l) => l.evento === "skills_lista_pedida" || l.evento === "skill_lida");
  assert.deepEqual(doSkill.map((l) => [l.evento, l.papel, l.versao]), [["skills_lista_pedida", "leitor", VERSAO], ["skill_lida", "leitor", VERSAO]], `linhas das skills: ${JSON.stringify(doSkill)}`);
  assert.equal(doSkill[0].pid, doSkill[1].pid, "a lista e a leitura vieram de cópias diferentes");
  assert.deepEqual([doSkill[0].skills, doSkill[1].skill, doSkill[1].arquivo], [["primeiros-passos"], "primeiros-passos", "SKILL.md"]);
  assert.ok(!readFileSync(caixaPreta, "utf8").includes("Primeiros passos com o WhatsApp"), "o texto da skill foi parar na caixa-preta");
  assert.deepEqual(readdirSync(trava.WA_LOGS_DIR).filter((n) => n.startsWith("vivo-")), [], "sobrou arquivo vivo depois da saída limpa");
  const motivos = pids.map((pid) => linhasDaCaixa.find((l) => l.pid === pid && l.evento === "saindo").motivo).join(", ");
  passo(`0.7.3: caixa-preta do autoteste com a partida, a saída (${motivos}) e o "saiu" com código 0 das três cópias (dono, sonda da era de 2026 e leitora); nenhum arquivo vivo sobrou; 0.29.0: a lista e a leitura da skill, pela leitora, sem conteúdo`);

  assert.deepEqual(errosDoStdio, [], `o stdout do servidor teve algo que não é JSON-RPC: ${errosDoStdio.join(" | ")}`);
  passo(`stdout do servidor só com JSON-RPC${MODELO ? " (inclusive com o motor nativo transcrevendo)" : ""}`);

  // 8. Nada saiu para a rede.
  assert.match(stderr, /SEM-REDE: ativo/, "o bloqueio de rede não carregou no servidor");
  assert.ok(!stderr.includes("SEM-REDE: tentativa"), `o servidor tentou sair para a rede:\n${stderr}`);
  passo("nenhuma tentativa de rede (net, DNS, fetch, WebSocket) durante todo o teste");

  // 9. As pastas de verdade não foram tocadas: tudo ficou na pasta temporária.
  assert.ok(existsSync(join(TEMP, "dados")), "a pasta de dados de teste não foi criada");
  assert.ok(!existsSync(join(CASA, "Library")), "algo foi gravado na casa (pasta de dados padrão)");
  passo("dados só na pasta temporária");

  // 9a. 0.32.0, ticket 01: coexistência. O plugin (comando e env do plugin.json, servidor em plugin/server), a extensão (o do
  // manifest, servidor extraído do .mcpb) e a cópia `whatsapp` do README (o mesmo arquivo da extensão, com o env do README) sobem
  // na mesma pasta, com a mesma chave. O plugin, primeiro, fica com o trinco e a conexão (e carrega o WASM de plugin/server/wasm);
  // as outras duas viram leitoras e respondem pela dona, pelo canal. Uma conexão só.
  {
    const plugin = JSON.parse(readFileSync(join(PLUGIN, ".claude-plugin", "plugin.json"), "utf8"));
    assert.equal(plugin.version, VERSAO, "a versão do plugin difere da do pacote");
    const doPluginJson = comandoDoPlugin(plugin);
    assert.equal(doPluginJson.comando, "node");
    assert.deepEqual(doPluginJson.args, [join(PLUGIN, "server", "index.mjs")]);
    assert.deepEqual(doPluginJson.env, { ...envDoManifest, WA_INSTALACAO: "plugin" }, "o env do plugin difere do do manifest");
    const junta = { ...trava, WA_TESTE_CHAVE: randomBytes(32).toString("hex"), WA_DADOS_DIR: join(TEMP, "dados-coexistencia"), WA_LOGS_DIR: join(TEMP, "logs-coexistencia") };
    // Uma sessão já pareada (as credenciais do aparelho FALSO da fixture 7.2.1, gravadas como a extensão grava) e a marca de que o
    // "celular" aceitou: o dono conecta sozinho, e dá para ver quem abriu a conexão.
    const { Sessao } = await import(pathToFileURL(join(RAIZ, "src", "sessao.ts")).href);
    await new Sessao(junta.WA_DADOS_DIR, Buffer.from(junta.WA_TESTE_CHAVE, "hex")).set({ creds: readFileSync(join(RAIZ, "test", "fixtures", "credenciais-baileys-7.2.1.json"), "utf8").trim() });
    writeFileSync(join(junta.WA_DADOS_DIR, "autoteste-qr-lido"), "");
    const copias = [
      ["plugin", doPluginJson.args, doPluginJson.env, PLUGIN],
      ["extensao", args, envDoManifest, EXTRAIDO],
      ["whatsapp", [entrada], { WA_INSTALACAO: "extensao", WA_PASTA_DO_ROBO: "" }, EXTRAIDO],
    ];
    const abertas = [];
    try {
      for (const [nome, argsDaCopia, envDaCopia, cwd] of copias) {
        const c = new Client({ name: `autoteste-coexistencia-${nome}`, version: "1.0.0" }, { capabilities: CAPACIDADE_DE_FORMULARIO });
        const t = new StdioClientTransport({ command: process.execPath, args: ["--import", SEM_REDE, ...argsDaCopia], env: { ...base(envDaCopia), ...junta }, cwd, stderr: "pipe" });
        const copia = { nome, cliente: c, stderr: "" };
        t.stderr?.on("data", (parte) => (copia.stderr += parte));
        await c.connect(t);
        abertas.push(copia);
        assert.equal(c.getServerVersion()?.version, VERSAO, `${nome}: outra versão`);
        assert.equal((await c.callTool({ name: "wa_estado", arguments: {} })).isError, undefined, `${nome}: wa_estado`);
      }
      // 0.32.0, ticket 03: o plugin traz as skills dele (plugin/skills, iguais à fonte); o servidor do plugin não serve a skill
      // pelo MCP (ela apareceria duas vezes), e a extensão e a cópia whatsapp continuam servindo.
      for (const { nome, fonte } of SKILLS_DO_PLUGIN) {
        const restou = diferencas(fonte, join(SKILLS_NO_PLUGIN, nome));
        assert.deepEqual(restou, [], `plugin/skills/${nome} difere da fonte: ${restou.join(", ")}`);
      }
      assert.deepEqual(abertas.map(({ cliente: c }) => new SkillsClient(c).supported), [false, true, true], "quem serve a skill pelo MCP: só a extensão e a cópia whatsapp");
      let estados = [];
      for (let i = 0; i < 150 && !(estados.length === 3 && estados.every((e) => e?.conectado)); i++) {
        if (i > 0) await new Promise((r) => setTimeout(r, 100));
        estados = [];
        for (const { cliente: c } of abertas) estados.push((await c.callTool({ name: "wa_estado", arguments: {} })).structuredContent);
      }
      for (const [i, e] of estados.entries()) assert.equal(e.conectado, true, `${abertas[i].nome}: não vê a conexão: ${JSON.stringify(e)}`);
      assert.equal(estados[0].papel, "dono_da_conexao");
      assert.equal(estados[0].por_outra_sessao_do_claude, undefined, "o plugin, primeiro, deveria ser o dono");
      for (const e of estados.slice(1)) assert.equal(e.por_outra_sessao_do_claude, true, "a extensão e a cópia whatsapp deveriam responder pelo dono");
      const linhas = readFileSync(join(junta.WA_LOGS_DIR, "caixa-preta.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
      const definidos = linhas.filter((l) => l.evento === "papel_definido");
      assert.deepEqual(definidos.map((l) => l.papel), ["dono", "leitor", "leitor"], `papéis: ${JSON.stringify(definidos)}`);
      assert.equal(JSON.parse(readFileSync(join(junta.WA_DADOS_DIR, "conexao.lock"), "utf8")).pid, definidos[0].pid, "o trinco não é do plugin");
      const abriram = [...new Set(linhas.filter((l) => l.evento === "conexao_abriu").map((l) => l.pid))];
      assert.deepEqual(abriram, [definidos[0].pid], `quem abriu a conexão: ${JSON.stringify(abriram)} (só o plugin deveria)`);
      assert.match(abertas[0].stderr, /autoteste: socket falso; WASM da Baileys: md5 ok, hkdf ok/, `o servidor do plugin não carregou o WASM:\n${abertas[0].stderr}`);
      for (const { nome, stderr: e } of abertas) {
        assert.match(e, /SEM-REDE: ativo/, `${nome}: o bloqueio de rede não carregou`);
        assert.ok(!e.includes("SEM-REDE: tentativa"), `${nome} tentou sair para a rede`);
      }
    } finally {
      for (const { cliente: c } of abertas.reverse()) await c.close().catch(() => {});
    }
    passo(`0.32.0: as skills do plugin (${SKILLS_DO_PLUGIN.map((s) => s.nome).join(" e ")}) são iguais à fonte; o servidor do plugin não serve skill pelo MCP, a extensão e a cópia whatsapp servem`);
    passo("0.32.0: coexistência na mesma pasta, com uma sessão pareada: o plugin (comando e env do plugin.json, servidor de plugin/server, WASM carregado) fica com o trinco e é o único que abre a conexão; a extensão e a cópia whatsapp do README viram leitoras, veem a conexão e respondem pelo dono; nada na rede");
  }

  // 9b. 0.31.0, ticket 05: o login guardado pela Baileys 7.2.0 continua valendo no pacote (Baileys 7.2.1). Uma pasta de
  // dados nova recebe a sessão como a extensão a gravava na 7.2.0: o slot `creds` cifrado, com as credenciais de um
  // aparelho FALSO geradas pela 7.2.0 (test/fixtures/credenciais-baileys-7.2.0.json), gravado pela mesma Sessao do
  // servidor. O servidor do pacote sobe nela e conecta sozinho, sem pareamento (nem formulário, nem código) e sem trocar
  // as credenciais. O socket do autoteste não confere as chaves com o WhatsApp: isso só o uso real prova.
  // 0.31.3, ticket 01: o mesmo para o login guardado pela Baileys 7.2.1 (test/fixtures/credenciais-baileys-7.2.1.json,
  // também de um aparelho FALSO), agora com a 7.2.2 no pacote. Uma cópia por versão, cada uma na sua pasta.
  // 0.32.2, ticket 01: e para o login guardado pela Baileys 7.2.2 (test/fixtures/credenciais-baileys-7.2.2.json, também de um
  // aparelho FALSO), com a 7.2.3 no pacote.
  const TICKET_DO_LOGIN = { "7.2.0": "0.31.0, ticket 05", "7.2.1": "0.31.3, ticket 01", "7.2.2": "0.32.2, ticket 01" };
  for (const versaoDoLogin of ["7.2.0", "7.2.1", "7.2.2"]) {
    const login = { ...trava, WA_TESTE_CHAVE: randomBytes(32).toString("hex"), WA_DADOS_DIR: join(TEMP, `dados-login-${versaoDoLogin}`), WA_LOGS_DIR: join(TEMP, `logs-login-${versaoDoLogin}`) };
    const daFixture = readFileSync(join(RAIZ, "test", "fixtures", `credenciais-baileys-${versaoDoLogin}.json`), "utf8").trim();
    const { Sessao } = await import(pathToFileURL(join(RAIZ, "src", "sessao.ts")).href);
    const gravada = new Sessao(login.WA_DADOS_DIR, Buffer.from(login.WA_TESTE_CHAVE, "hex"));
    await gravada.set({ creds: daFixture });
    // O "celular" já tinha aceitado este aparelho: com a marca, o socket do autoteste abre a conexão em vez de pedir pareamento.
    writeFileSync(join(login.WA_DADOS_DIR, "autoteste-qr-lido"), "");
    let stderrDoLogin = "";
    const formulariosDoLogin = [];
    const clienteDoLogin = new Client({ name: "autoteste-login-guardado", version: "1.0.0" }, { capabilities: CAPACIDADE_DE_FORMULARIO });
    clienteDoLogin.setRequestHandler("elicitation/create", async (pedido) => {
      formulariosDoLogin.push(pedido.params);
      return { action: "decline" };
    });
    const transporteDoLogin = new StdioClientTransport({ command: process.execPath, args: ["--import", SEM_REDE, ...args], env: { ...base(envDoManifest), ...login }, cwd: EXTRAIDO, stderr: "pipe" });
    transporteDoLogin.stderr?.on("data", (parte) => (stderrDoLogin += parte));
    try {
      await clienteDoLogin.connect(transporteDoLogin);
      let estadoDoLogin;
      for (let i = 0; i < 150 && !estadoDoLogin?.conectado; i++) {
        await new Promise((r) => setTimeout(r, 100));
        estadoDoLogin = (await clienteDoLogin.callTool({ name: "wa_estado", arguments: {} })).structuredContent;
      }
      assert.equal(estadoDoLogin?.conectado, true, `a sessão da ${versaoDoLogin} não conectou sozinha: ${JSON.stringify(estadoDoLogin)}\n${stderrDoLogin}`);
      assert.equal(estadoDoLogin.situacao, "conectado");
      assert.equal(estadoDoLogin.pareamento, undefined, "o servidor começou um pareamento");
      assert.deepEqual(formulariosDoLogin, [], "o servidor pediu formulário para uma sessão já pareada");
    } finally {
      await clienteDoLogin.close().catch(() => {});
    }
    const antigas = JSON.parse(daFixture);
    const depois = JSON.parse(await new Sessao(login.WA_DADOS_DIR, Buffer.from(login.WA_TESTE_CHAVE, "hex")).get("creds"));
    for (const campo of ["noiseKey", "signedIdentityKey", "signedPreKey", "registrationId", "advSecretKey", "me"]) {
      assert.deepEqual(depois[campo], antigas[campo], `as credenciais guardadas mudaram (${campo}): o login da ${versaoDoLogin} foi trocado`);
    }
    assert.match(stderrDoLogin, /SEM-REDE: ativo/, "o bloqueio de rede não carregou na cópia do login guardado");
    assert.ok(!stderrDoLogin.includes("SEM-REDE: tentativa"), `a cópia do login guardado tentou sair para a rede:\n${stderrDoLogin}`);
    passo(`${TICKET_DO_LOGIN[versaoDoLogin]}: login guardado pela Baileys ${versaoDoLogin} (credenciais de um aparelho falso, gravadas como a extensão grava) abre no pacote com a ${BAILEYS_DO_PACOTE}: conecta sozinho, sem formulário nem código de pareamento, e as credenciais ficam as mesmas`);
  }

  // 10. WA_TESTE_SOCKET fora da trava: o servidor não sobe.
  for (const [nome, extra] of [
    ["sem a trava", { WA_TESTE_SOCKET: "falso" }],
    ["sem WA_DADOS_DIR", { WA_TESTE_SOCKET: "falso", WA_TESTE_CHAVE: trava.WA_TESTE_CHAVE }],
    ["com outro valor", { ...trava, WA_TESTE_SOCKET: "real" }],
  ]) {
    const r = await rodarAteSair(args, { ...base(envDoManifest), ...extra });
    assert.equal(r.codigo, 1, `${nome}: deveria sair com código 1`);
    assert.match(r.erro, /WA_TESTE_SOCKET só vale no autoteste/, nome);
    assert.ok(!r.erro.includes("SEM-REDE: tentativa"), nome);
  }
  passo("WA_TESTE_SOCKET recusado fora da trava (sem a trava, sem WA_DADOS_DIR, valor diferente de \"falso\")");


  for (const nome of passos) console.error(`  ok  ${nome}`);
  console.error(`Autoteste do pacote passou (${passos.length} verificações).`);
} catch (erro) {
  for (const nome of passos) console.error(`  ok  ${nome}`);
  console.error(`Autoteste FALHOU: ${erro instanceof Error ? erro.message : String(erro)}`);
  if (stderr) console.error(`--- stderr do servidor ---\n${stderr}`);
  if (stderrDaLeitora) console.error(`--- stderr da leitora ---\n${stderrDaLeitora}`);
  process.exitCode = 1;
} finally {
  await leitora?.close().catch(() => {});
  await cliente?.close().catch(() => {});
  rmSync(TEMP, { recursive: true, force: true });
}

/** Um PNG RGB de `l` x `a` pixels, feito à mão (zlib do Node): sem biblioteca de imagem no autoteste. */
function pngDeTeste(l, a) {
  const bloco = (tipo, dados) => {
    const t = Buffer.from(tipo, "latin1");
    const tam = Buffer.alloc(4);
    tam.writeUInt32BE(dados.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, dados])) >>> 0);
    return Buffer.concat([tam, t, dados, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(l, 0);
  ihdr.writeUInt32BE(a, 4);
  ihdr[8] = 8; // bits
  ihdr[9] = 2; // RGB
  const linhas = [];
  for (let y = 0; y < a; y++) {
    const linha = Buffer.alloc(1 + l * 3);
    for (let x = 0; x < l; x++) linha.set([x * 5, y * 10, 128], 1 + x * 3);
    linhas.push(linha);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), bloco("IHDR", ihdr), bloco("IDAT", deflateSync(Buffer.concat(linhas))), bloco("IEND", Buffer.alloc(0))]);
}
