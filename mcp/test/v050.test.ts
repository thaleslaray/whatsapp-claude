// 0.5.0: Windows e aba Code. Um teste por mudança de comportamento, escrito antes da mudança.
// - cofre automático do sistema (Keychain no Mac, DPAPI no Windows; os detalhes em cofre.test.ts), sem campo na
//   instalação: a "Senha do cofre" foi tentada e descartada pelo dono;
// - pastas, lock e gravação atômica que funcionam no Windows (plataforma injetada: não há Windows aqui);
// 0.31.0, ticket 01: saíram os testes do pareamento pela aba Code com o cartão (wa_confirmar e wa_qr) e do QR desenhado
// no cartão: o pareamento é só por código, pelo formulário (pareamento.test.ts e v0310-sem-tela.test.ts).
// Socket falso, relógio falso, pastas temporárias e rede bloqueada: nada conecta ao WhatsApp, nenhum QR real.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "node:test";
import { ARQUIVO_DPAPI, escolherCofre } from "../src/cofre.ts";
import { lerConfig, pastasPadrao } from "../src/config.ts";
import { inicioPeloSistema } from "../src/lock.ts";
import { trocarSaidaDoLog } from "../src/log.ts";
import { protegerPermissao, renomearComTentativas } from "../src/pasta.ts";
import { INSTRUCOES } from "../src/servidor.ts";
import type { Executor } from "../src/sistema.ts";
import { chamarCru, conectarCliente, formularioDe, montar, RelogioFalso, textoDe, type Montagem } from "./ajuda.ts";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
type Cliente = Awaited<ReturnType<typeof conectarCliente>>["cliente"];

let m: Montagem | undefined;
let fecharCliente: (() => Promise<void>) | undefined;
let restaurarLog: (() => void) | undefined;
const pastas: string[] = [];
afterEach(async () => {
  restaurarLog?.();
  restaurarLog = undefined;
  await fecharCliente?.();
  fecharCliente = undefined;
  await m?.fechar();
  m = undefined;
  for (const p of pastas.splice(0)) rmSync(p, { recursive: true, force: true });
});
const pasta = () => {
  const p = mkdtempSync(join(tmpdir(), "wa-050-"));
  pastas.push(p);
  return p;
};

// ---------------------------------------------------------------------------------------------------------------
describe("cofre automático do sistema: sem campo na instalação, e o contexto sabe lidar com ele", () => {
  it("a senha do cofre saiu de tudo: manifest, código e instruções", () => {
    const manifesto = readFileSync(join(RAIZ, "mcpb", "manifest.json"), "utf8");
    assert.ok(!/WA_SENHA|\b[Ss]enha/.test(manifesto), "o manifest não fala em senha");
    // 0.31.0: a pasta ui/ (a tela) saiu do produto; sobra o código do servidor.
    const arquivos = ["src"].flatMap((d) =>
      readdirSync(join(RAIZ, d), { recursive: true })
        .map(String)
        .filter((f) => /\.(ts|js|html)$/.test(f))
        .map((f) => join(RAIZ, d, f)),
    );
    for (const f of arquivos) {
      const fonte = readFileSync(f, "utf8");
      assert.ok(!/WA_SENHA|sem_senha|[Ss]enha do cofre|cofre-sal|scrypt/.test(fonte), `${f} ainda fala na senha do cofre`);
      assert.ok(!/(neste|deste|este) Mac\b/.test(fonte), `${f} ainda fala em "este Mac"`);
    }
    assert.ok(!/\b[Ss]enha/.test(INSTRUCOES));
  });

  it("Windows sem PowerShell (caso a): o servidor sobe, tenta de novo com espera crescente e a frase diz o motivo", async () => {
    const relogio = new RelogioFalso();
    restaurarLog = trocarSaidaDoLog(() => {});
    const dir = pasta();
    const cofre = escolherCofre(dir, {}, "win32", async () => Promise.reject(new Error("Não consegui rodar o comando powershell.exe (ENOENT).")));
    m = await montar({ pareada: false, cofre, temporizador: relogio });
    await m.ctx.partida();
    assert.deepEqual(relogio.pendentes, [1_000], "nova tentativa, como no M6");
    assert.throws(
      () => m!.ctx.exigirDono(),
      (e: Error) => /cofre deste computador/.test(e.message) && /proteção de dados do Windows/.test(e.message) && !/Outra sessão/.test(e.message),
    );
    assert.ok(!existsSync(join(dir, ARQUIVO_DPAPI)), "nada criado");
  });

  it("chave do cofre perdida depois de pareado: wa_desconectar abre o formulário com frase que serve aos dois sistemas", async () => {
    const dir = pasta();
    const primeira = await montar({ dir });
    await primeira.ctx.partida();
    (await primeira.ctx.nucleo()).banco.definirEnvio(true);
    await primeira.ctx.encerrar();
    m = await montar({ dir, pareada: false, chaveHex: "e".repeat(64) });
    await m.ctx.partida();
    const { cliente, fechar } = await conectarCliente(m.ctx);
    fecharCliente = fechar;
    const previa = await chamarCru(cliente, "wa_desconectar");
    const detalhes = formularioDe(previa).message;
    assert.match(detalhes, /a chave do cofre deste computador se perdeu \(ou um arquivo foi alterado\)/);
    assert.ok(!/Keychain|senha/i.test(detalhes));
    const listar = await chamarCru(cliente, "wa_estado");
    assert.match(textoDe(listar), /chave do cofre deste computador se perdeu/);
    assert.equal((await chamarCru(cliente, "wa_parear")).isError, undefined, "e o wa_parear segue");
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("Windows: pastas, lock e gravação atômica (plataforma injetada)", () => {
  it("pasta de dados e de logs por sistema", () => {
    assert.deepEqual(pastasPadrao("darwin", {}, "/Users/ana"), {
      dados: "/Users/ana/Library/Application Support/whatsapp-claude",
      logs: "/Users/ana/Library/Logs/whatsapp-claude",
    });
    assert.deepEqual(pastasPadrao("win32", { LOCALAPPDATA: "C:\\Users\\Ana\\AppData\\Local" }, "C:\\Users\\Ana"), {
      dados: "C:\\Users\\Ana\\AppData\\Local\\whatsapp-claude",
      logs: "C:\\Users\\Ana\\AppData\\Local\\whatsapp-claude\\logs",
    });
    assert.deepEqual(pastasPadrao("win32", {}, "C:\\Users\\Ana"), {
      dados: "C:\\Users\\Ana\\AppData\\Local\\whatsapp-claude",
      logs: "C:\\Users\\Ana\\AppData\\Local\\whatsapp-claude\\logs",
    });
    assert.deepEqual(pastasPadrao("win32", { LOCALAPPDATA: "${user_config.X}" }, "C:\\Users\\Ana").dados, "C:\\Users\\Ana\\AppData\\Local\\whatsapp-claude");
    assert.deepEqual(pastasPadrao("linux", {}, "/home/ana"), { dados: "/home/ana/.local/share/whatsapp-claude", logs: "/home/ana/.local/state/whatsapp-claude" });
    // A frase de erro não cita só a pasta do Mac.
    assert.throws(() => lerConfig({ WA_DADOS_DIR: "/x" }), (e: Error) => /LOCALAPPDATA/.test(e.message) && /Library/.test(e.message));
  });

  it("lock no Windows: a hora de início do outro processo vem do PowerShell, sem ps e sem shell", async () => {
    const chamadas: Array<{ comando: string; args: readonly string[] }> = [];
    const responder = (stdout: string, codigo = 0): Executor => async (comando, args) => {
      chamadas.push({ comando, args });
      return { codigo, stdout, stderr: "" };
    };
    const inicio = await inicioPeloSistema("win32", responder("1763040000123\r\n"))(4321);
    assert.equal(inicio, 1763040000123);
    const c = chamadas[0]!;
    assert.equal(c.comando, "powershell.exe");
    assert.deepEqual(c.args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
    assert.match(c.args[3]!, /Get-Process -Id 4321\b/);
    assert.match(c.args[3]!, /ToUnixTimeMilliseconds/, "número puro: independe do idioma do Windows");
    assert.ok(!chamadas.some((x) => x.comando === "ps"));
    // Não deu para saber: undefined (o lock trata como dono vivo, na dúvida).
    assert.equal(await inicioPeloSistema("win32", responder("", 1))(1), undefined);
    assert.equal(await inicioPeloSistema("win32", responder("quarta-feira, 12 de novembro"))(1), undefined);
    assert.equal(await inicioPeloSistema("win32", async () => Promise.reject(new Error("não achei powershell.exe")))(1), undefined);
    // No Mac (e no Linux) continua o ps.
    chamadas.length = 0;
    await inicioPeloSistema("darwin", responder("01:00\n"))(7);
    assert.equal(chamadas[0]!.comando, "ps");
  });

  it("rename com poucas tentativas curtas no Windows (antivírus, outro leitor); no Mac, igual a antes", () => {
    const erro = (code: string) => Object.assign(new Error(code), { code });
    let vezes = 0;
    const falhaDuas = () => {
      if (++vezes <= 2) throw erro("EPERM");
    };
    renomearComTentativas("a", "b", { plataforma: "win32", renomear: falhaDuas, esperar: () => {} });
    assert.equal(vezes, 3);
    for (const code of ["EACCES", "EBUSY"]) {
      vezes = 0;
      renomearComTentativas("a", "b", { plataforma: "win32", renomear: () => { if (++vezes === 1) throw erro(code); }, esperar: () => {} });
      assert.equal(vezes, 2, code);
    }
    // No Mac: a primeira falha sobe (sem mudar o comportamento).
    vezes = 0;
    assert.throws(() => renomearComTentativas("a", "b", { plataforma: "darwin", renomear: falhaDuas, esperar: () => {} }), /EPERM/);
    assert.equal(vezes, 1);
    // Erro que não é passageiro sobe na hora; o passageiro que não passa sobe depois de poucas tentativas.
    vezes = 0;
    assert.throws(() => renomearComTentativas("a", "b", { plataforma: "win32", renomear: () => { vezes++; throw erro("ENOENT"); }, esperar: () => {} }), /ENOENT/);
    assert.equal(vezes, 1);
    vezes = 0;
    const esperas: number[] = [];
    assert.throws(() => renomearComTentativas("a", "b", { plataforma: "win32", renomear: () => { vezes++; throw erro("EBUSY"); }, esperar: (ms) => esperas.push(ms) }), /EBUSY/);
    assert.ok(vezes >= 3 && vezes <= 6, `${vezes} tentativas`);
    assert.ok(esperas.reduce((a, b) => a + b, 0) <= 500, "esperas curtas");
  });

  it("chmod no Windows não protege e não é chamado (nem pode quebrar)", () => {
    const chamados: string[] = [];
    const chmod = (c: string) => {
      chamados.push(c);
    };
    protegerPermissao("x", 0o600, "win32", chmod);
    assert.deepEqual(chamados, []);
    protegerPermissao("x", 0o600, "darwin", chmod);
    assert.deepEqual(chamados, ["x"]);
    protegerPermissao("y", 0o600, "win32", () => {
      throw new Error("não devia chamar");
    });
  });
});
