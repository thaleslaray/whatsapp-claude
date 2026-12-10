// Execução de comandos do sistema (o cofre: `security` no Mac e o Windows PowerShell para a DPAPI; o lock: `ps` ou
// PowerShell para a hora de início de outro processo), sempre por `execFile`: sem shell, argumentos em lista. O que deve
// ficar fora da lista de processos (o valor de um segredo) segue pela ENTRADA PADRÃO, no parâmetro `entrada`.
// Todo código que roda comando recebe um `Executor`, para os testes trocarem por um falso.

import { execFile, spawn, type ChildProcess } from "node:child_process";

export interface ResultadoComando {
  /** Código de saída do comando. */
  codigo: number;
  stdout: string;
  stderr: string;
}

/** `tempoLimiteMs` troca o limite padrão (a janela de confirmação espera até 120 s). */
export type Executor = (comando: string, args: readonly string[], entrada?: string, tempoLimiteMs?: number) => Promise<ResultadoComando>;

/** Tempo máximo de um comando do sistema (o Keychain pode abrir um pedido de senha; o PowerShell demora a abrir). */
const TEMPO_LIMITE_MS = 30_000;

/**
 * Executor de verdade. Código de saída diferente de zero NÃO é exceção (o chamador decide);
 * comando que não existe ou estoura o tempo é exceção, com mensagem sem argumentos.
 */
export const executarReal: Executor = (comando, args, entrada, tempoLimiteMs = TEMPO_LIMITE_MS) =>
  new Promise((resolver, rejeitar) => {
    const filho = execFile(comando, [...args], { encoding: "utf8", timeout: tempoLimiteMs, maxBuffer: 1024 * 1024 }, (erro, stdout, stderr) => {
      if (erro === null) return resolver({ codigo: 0, stdout, stderr });
      const codigo = (erro as NodeJS.ErrnoException).code;
      if (typeof codigo === "number") return resolver({ codigo, stdout, stderr });
      if (filho.killed) return rejeitar(new Error(`O comando ${comando} não terminou em ${tempoLimiteMs / 1000} s.`));
      rejeitar(new Error(`Não consegui rodar o comando ${comando} (${String(codigo ?? "erro desconhecido")}).`));
    });
    // Um comando que fecha a entrada antes de ler (EPIPE) não pode derrubar o processo.
    filho.stdin?.on("error", () => {});
    filho.stdin?.end(entrada ?? "");
  });

/**
 * 0.22.0: sobe um processo que fica rodando (o Claude Code de um turno do robô), sempre sem shell e com os argumentos em
 * lista. Fora do Windows vira líder de um grupo de processos, para o prazo poder encerrar o processo e os filhos dele.
 * Quem chama lê a entrada e a saída padrão e decide quando matar.
 */
export type Processo = ChildProcess;

export function lancarProcesso(comando: string, args: readonly string[], opcoes: { cwd: string; env: NodeJS.ProcessEnv }): Processo {
  return spawn(comando, [...args], { cwd: opcoes.cwd, env: opcoes.env, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32", windowsHide: true });
}
