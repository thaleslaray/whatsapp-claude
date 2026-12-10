// Estado compartilhado do servidor: config, cofre, banco, sessão, lock de dono da conexão e transporte.
// O servidor MCP é criado de novo a cada sessão (guia do SDK v2), o Contexto é um só por processo.
//
// Dono da conexão x leitor: só o processo que pega o lock (lock.ts) abre o socket. Os outros leem o banco
// e tentam pegar o lock de novo a cada 30 s (o dono pode ter fechado).
// Sem sessão pareada, nem o dono conecta: `wa_estado` diz "não pareado". O pareamento só começa com o clique no
// cartão do wa_parear (`iniciarPareamento`). Os pedidos de confirmação (cartões) vivem aqui, só em memória.
//
// Cofre que não abre na partida (Keychain trancado no Mac; PowerShell bloqueado ou lento no Windows): o dono do lock
// tenta ligar de novo sozinho, com espera crescente até 60 s, e as ferramentas dizem que o cofre não abriu (e por quê),
// não que outra sessão é a dona.
//
// 0.6.0, o leitor repassa ao dono: o Claude Desktop sobe mais de uma cópia da extensão ao mesmo tempo (conversa comum
// e aba Code). O dono escuta num canal local autenticado (canal.ts), com o endereço gravado no lock; o leitor repassa
// cada chamada de ferramenta inteira e devolve o resultado do dono como veio. Os pedidos de confirmação nascem e vivem
// SÓ no dono: um leitor nunca cria pedido enquanto houver dono. Se o canal não responde, o leitor responde só a
// leitura, localmente; o resto recusa com FRASE_DO_LEITOR, sem executar nada.
//
// 0.7.3: a caixa-preta (caixa-preta.ts) fica aqui: o papel (definido e trocado), o repasse que falhou (com o tipo da
// falha) e as etapas pesadas do motor nativo e do modelo. Só observa: nada do que ela faz muda o resultado.

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { randomBytes } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { pastaDeDownloadsPadrao } from "./midia.ts";
import { apagarCanaisOrfaos, chamarPeloCanal, chaveDoCanal, enderecoDoCanal, ErroDoCanal, ServidorDoCanal, type PedidoDoCanal, type RetornoDoFormulario } from "./canal.ts";
import type { Cofre } from "./cofre.ts";
import { soLeitor, tokenDoTurno, type Config } from "./config.ts";
import { Banco } from "./banco.ts";
import { Pedidos } from "./confirmacao.ts";
import { LockDeConexao, type InicioDe } from "./lock.ts";
import { log } from "./log.ts";
import { limpar } from "./segredos.ts";
import { RegistroAcoes } from "./registro-acoes.ts";
import { Sessao } from "./sessao.ts";
import { unir } from "./pasta.ts";
import { Modelo, type ModeloEsperado } from "./modelo.ts";
import { carregadorNativo, decodificarOggOpus, FilaDeTranscricao, planoDoMotor, type CarregarMotor, type DecodificarAudio } from "./transcricao.ts";
import { CaixaPreta, ETAPAS } from "./caixa-preta.ts";
import { ArquivoDeUso, skillsDoPacote, type Medicao, type SkillsDaExtensao } from "./skills.ts";
import { Busca, type CarregarSqlite } from "./busca.ts";
import { Triagem } from "./triagem.ts";
import { CacheDoJeito } from "./jeito.ts";
import { MAXIMO_POR_PEDIDO, TRABALHOS_EM_PARALELO, TrabalhosDeHistorico } from "./historico-em-lote.ts";
import { Tarefas, type ConsultaDaTarefa, type OpcoesDasTarefas, type RespostaDoDono, type VirarTarefa } from "./tarefas.ts";
import { AgendaAutomatica } from "./agenda.ts";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FERRAMENTAS_DA_FICHA, FERRAMENTAS_DO_TURNO, limparPastasDeTurnosAntigas, MotorDoTurno, type OpcoesDoNode, type PedidoDeTurno, dividirMensagem, TETO_DE_MENSAGENS_POR_DIA, TETO_DE_MENSAGENS_POR_TURNO } from "./robo.ts";
import { definirGuardaDeAusencia, registrarSinalDoDono, RelogioDeAgendas, type OpcoesDasAgendas } from "./agendas-do-robo.ts";
import { VigiaDeAvisos, type OpcoesDosAvisos } from "./avisos-do-robo.ts";
import { PorteiroDoDono, type OpcoesDaConversa } from "./conversa-comigo.ts";
import { Atendente, ErroDeEnvioDescartado, esperaProporcionalMs, restamPoucasRespostas } from "./atendente.ts";
import { SalaDePedidos } from "./sala.ts";
import { LeitorDeGrupos } from "./leitor.ts";
import { contaDaSessao } from "./mencoes.ts";
import { reavaliarCompromissosAbertos } from "./destino.ts";
import { fichasVazias, GeradorDeFichas } from "./fichas-do-robo.ts";
import { montarJeitoDaConversa } from "./jeito-da-conversa.ts";
import { estaNoSilencio } from "./avisos-do-robo.ts";
import { ehGrupo, ehIndividual, jidDoNumero } from "./jid.ts";
import { transcreverAudioDoLead } from "./transcricao-do-lead.ts";
import { criarTransporte, esperaDaReconexao, type Citacao, type CriarSocket, type EstadoDaConexao, type Temporizador, type Transporte } from "./transporte.ts";

export interface Nucleo {
  banco: Banco;
  sessao: Sessao;
  /** Chave do canal leitor -> dono, derivada da chave da instalação (nunca a chave AES direto). */
  chaveDoCanal: Buffer;
}

export interface OpcoesContexto {
  config: Config;
  cofre: Cofre;
  /** Testes: socket falso. */
  criarSocket?: CriarSocket;
  temporizador?: Temporizador;
  registro?: RegistroAcoes;
  /** Testes: PID gravado no lock. */
  pid?: number;
  /** Intervalo da nova tentativa de pegar o lock no modo leitor. */
  intervaloDoLockMs?: number;
  /** Testes: hora de início de outro PID (padrão: `ps`). */
  inicioDe?: InicioDe;
  /** Testes: quanto tempo fica "digitando…" antes de enviar. */
  esperaDigitandoMs?: () => number;
  /** Testes: relógio dos pedidos. */
  agora?: () => number;
  /** Quanto o wa_confirmar do pareamento espera o primeiro QR (padrão 20 s; os testes encurtam). */
  esperaDoQrMs?: number;
  /** Quanto o wa_buscar_historico espera a resposta do celular (padrão 20 s; os testes encurtam). */
  esperaDoHistoricoMs?: number;
  /** 0.7.0, parte 2: onde o wa_abrir_midia grava (padrão: Downloads/WhatsApp Claude na casa). Os testes trocam. */
  pastaDeDownloads?: string;
  /** 0.16.0: a casa do usuário, de onde saem as pastas permitidas do wa_enviar_arquivo (padrão: a de verdade). Os testes trocam. */
  casa?: string;
  /** 0.7.0, parte 2: o `fetch` do download de mídia (padrão: o do Node). Os testes injetam um servidor falso. */
  buscarMidia?: typeof fetch;
  /** 0.7.0, parte 3: carrega o motor de transcrição (padrão: o nativo do pacote, server/nativo). Os testes injetam um falso. */
  carregarMotor?: CarregarMotor;
  /** 0.7.0, parte 3: OGG/Opus -> PCM 16 kHz (padrão: ogg-opus-decoder). Os testes injetam um falso. */
  decodificarAudio?: DecodificarAudio;
  /** 0.7.0, parte 3: o `fetch` do download do modelo (padrão: o do Node). Os testes injetam um servidor falso. */
  buscarModelo?: typeof fetch;
  /** 0.7.0, parte 3: qual modelo baixar e conferir (padrão: o de verdade, 190 MB). Os testes usam um pequeno. */
  modeloEsperado?: ModeloEsperado;
  /** 0.7.0, parte 3: quanto o wa_transcrever espera o texto antes de responder "em andamento" (padrão 20 s). */
  esperaDaTranscricaoMs?: number;
  /** 0.7.3: a caixa-preta do processo (o stdio.ts passa a de verdade; sem ela, uma só na memória, que não grava nada). */
  caixaPreta?: CaixaPreta;
  /**
   * 0.29.0: as skills que esta cópia serve (skills.ts). Padrão: as do pacote (nenhuma numa cópia de turno do robô). `null`:
   * nenhuma (os testes do cliente sem skill). A medição vai sempre para a caixa-preta e para o arquivo de uso da pasta de logs.
   */
  skills?: ((medir: (m: Medicao) => void) => SkillsDaExtensao | undefined) | null;
  /** 0.8.0: carrega o `node:sqlite` para a busca (padrão: o do Node). Os testes injetam uma que nega o módulo. */
  carregarSqlite?: CarregarSqlite;
  /** 0.15.0: quanto o pedido da agenda espera os contatos chegarem do celular (padrão 20 s; os testes encurtam). */
  esperaDosContatosMs?: number;
  /** 0.27.0, ticket 05: os prazos e as esperas das tarefas (padrão: os de tarefas.ts; os testes encurtam). */
  tarefas?: OpcoesDasTarefas;
  /** 0.22.0: o motor do turno do robô (prazo, fila e como o Claude Code sobe o servidor). Os testes encurtam o prazo e trocam o comando. */
  /** 0.23.0, ticket 03: o espaçamento dos envios a terceiros (intervalo mínimo entre dois envios e como esperar). Os testes usam relógio falso. */
  envioALeads?: { intervaloMs?: number; esperar?: (ms: number) => Promise<void> };
  robo?: { prazoMs?: number; prazoDaAgendaMs?: number; prazoDaConversaMs?: number; temporizador?: Pick<Temporizador, "setTimeout" | "clearTimeout">; prazoDoLeitorDoDonoMs?: number; maximoNaFila?: number; maximoDeTerceiros?: number; gracaDoExitMs?: number; servidorMcp?: { command: string; args: string[] }; programaAtual?: OpcoesDoNode; ganchoDoPorteiro?: { command: string; args: string[] }; conversa?: OpcoesDaConversa; agendas?: OpcoesDasAgendas & { temporizador?: Pick<Temporizador, "setTimeout" | "clearTimeout"> }; avisos?: OpcoesDosAvisos & { temporizador?: Pick<Temporizador, "setTimeout" | "clearTimeout"> } };
}

/** 0.24.0, ticket 02: o aviso ao dono que tinha o robô ligado antes da 0.24.0. */
export const FRASE_DO_ACESSO_TOTAL =
  "Atualizei o robô do WhatsApp para a 0.24.0 e ele está DESLIGADO. Agora o robô tem acesso total ao seu computador (comandos, arquivos, web, suas skills e seus conectores, sem pedir permissão; depois de ler algo escrito por outra pessoa, ele pede o seu \"sim\" antes de qualquer ação sem volta), por isso preciso do seu sim de novo. Para ligar, peça ao Claude no computador: \"liga o robô do WhatsApp\" e leia o formulário antes de aceitar.";

/** Quanto o wa_transcrever espera o texto antes de responder "em andamento". */
export const ESPERA_DA_TRANSCRICAO_MS = 20_000;

/** Quanto o wa_confirmar do pareamento espera o primeiro QR antes de devolver o cartão "gerando o QR". */
export const ESPERA_DO_PRIMEIRO_QR_MS = 20_000;
/** Quanto o wa_buscar_historico espera a resposta do celular. */
export const ESPERA_DO_HISTORICO_MS = 20_000;
/** 0.15.0: quanto o pedido da agenda (manual ou automático) espera os contatos chegarem do celular. */
export const ESPERA_DOS_CONTATOS_MS = 20_000;

/** 0.23.0, ticket 03: o intervalo mínimo entre dois envios a terceiros (todas as conversas somadas). (delegada: a spec diz "poucos segundos") */
export const INTERVALO_MINIMO_ENTRE_ENVIOS_A_TERCEIROS_MS = 8_000;

export class ErroDePapel extends Error {
  override name = "ErroDePapel";
}

/** A frase do leitor quando o canal do dono não responde (0.6.0). Nada foi executado. */
export const FRASE_DO_LEITOR = "A conexão está com outra sessão do Claude e não consegui falar com ela agora; tente de novo em instantes.";

/** Como a chamada chegou ao manipulador: o cliente MCP mostra cartões (o do pareamento)? Veio pelo canal de um leitor? */
export interface Chamada {
  temTela: boolean;
  viaCanal: boolean;
  /** 0.27.0: o cliente MCP (o da cópia leitora, se veio pelo canal) declarou formulário (elicitation, modo form). */
  temFormulario?: boolean;
  /** 0.27.0: a volta de um formulário: o `requestState` e as respostas que o cliente devolveu (nunca argumento do modelo). */
  formulario?: RetornoDoFormulario;
  /** Revisão P1: o token do turno do robô de onde a chamada veio (só pelo canal, e só a cópia leitora de um turno o leva). */
  tokenDoTurno?: string;
  /** 0.27.0, ticket 05: o cliente MCP (o da cópia leitora, se veio pelo canal) declarou a extensão de tarefas neste pedido. */
  pedeTarefa?: boolean;
  /**
   * 0.27.0, ticket 05: com `pedeTarefa`, numa ferramenta que vira tarefa (tarefas.ts), o lugar da espera: começa o
   * trabalho em segundo plano e devolve na hora a resposta de tarefa criada. Sem ela, a espera de hoje.
   */
  tarefa?: VirarTarefa;
}

/** Uma ferramenta no registro do processo: o que o canal pode executar (só o que está aqui, validado pelo mesmo zod). */
export interface FerramentaDoRegistro {
  /** Leitura pura: no leitor sem canal, responde localmente. */
  leitura: boolean;
  /** Valida os argumentos com o schema da ferramenta e executa. Erro de validação vira resultado isError. */
  executar(argumentos: unknown, chamada: Chamada): Promise<CallToolResult>;
}

/** Este processo é o dono da conexão, mas o cofre não abriu: é outra coisa, com outra saída. O motivo diz o sistema. */
export const fraseDoCofre = (motivo: string): string =>
  `Não consegui abrir o cofre deste computador: ${motivo} Tento de novo sozinho, com espera de até 60 s.`;

const RELOGIO_REAL: Pick<Temporizador, "setTimeout" | "clearTimeout"> = {
  setTimeout: (f, ms) => setTimeout(f, ms),
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

export type Papel = "dono_da_conexao" | "leitor";

/** O texto ao dono saiu só em parte: `ids` são as mensagens que já foram (para ninguém mandar de novo o que já chegou). */
export class ErroDeEnvioParcial extends Error {
  readonly ids: string[];
  readonly total: number;
  constructor(ids: string[], total: number, motivo: string) {
    super(`Só ${ids.length} de ${total} mensagens chegaram ao dono (${motivo}). Não repita o que já foi enviado.`);
    this.ids = ids;
    this.total = total;
  }
}

export class Contexto {
  readonly config: Config;
  readonly cofre: Cofre;
  readonly registro: RegistroAcoes;
  readonly lock: LockDeConexao;
  readonly pedidos: Pedidos;
  readonly agora: () => number;
  readonly esperaDoQrMs: number;
  readonly esperaDoHistoricoMs: number;
  /** Onde o wa_abrir_midia grava os arquivos abertos (sem cifra, a pedido do dono). */
  readonly pastaDeDownloads: string;
  /** 0.16.0: a casa do usuário (as pastas permitidas do wa_enviar_arquivo ficam nela). */
  readonly casa: string;
  /** Último pedido de histórico de cada conversa (ms): no máximo um a cada 30 s. Só na memória. */
  readonly ultimoHistorico = new Map<string, number>();
  /** 0.13.1: a próxima âncora sintética do rodízio de cada grupo vazio (índice em ANCORAS_SINTETICAS). Só na memória. */
  readonly ancoraSinteticaAuto = new Map<string, number>();
  /** 0.15.0: o último pedido da agenda ao celular (ms, relógio `agora`): no máximo um a cada 10 min. Só na memória do dono. */
  ultimaAtualizacaoDeContatos: number | undefined;
  readonly esperaDosContatosMs: number;
  /** 0.15.1: a agenda pedida sozinha (depois do pareamento e uma vez por semana), no dono da conexão. */
  readonly agendaAutomatica: AgendaAutomatica;
  /** 0.22.0: o motor do turno do robô (Claude Code não interativo, só na cópia dona). */
  readonly robo: MotorDoTurno;
  /** 0.22.0: decide quais mensagens ao vivo disparam um turno (só as do dono, na conversa dele com ele mesmo). */
  readonly porteiro: PorteiroDoDono;
  /** 0.23.0: o atendente em rascunho (mensagem de lead em conversa marcada → rascunho ao dono → "1" envia). */
  readonly atendente: Atendente;
  /** 0.23.0, ticket 04: a sala de pedidos (grupo escolhido, só pessoa autorizada que chama o robô, responde no grupo). */
  readonly sala: SalaDePedidos;
  /** 0.23.0, ticket 05: o leitor de grupos (tira tarefas dos grupos lidos, junto dos avisos; rascunho ao dono, nunca responde sozinho). */
  readonly leitor: LeitorDeGrupos;
  /** 0.26.0, ticket 02: o gerador das fichas de jeito em `pessoas/` (junto dos avisos, depois do leitor de grupos). */
  readonly fichas: GeradorDeFichas;
  /** 0.22.0, ticket 04: o relógio das agendas do robô (só a cópia dona o arma). */
  readonly agendas: RelogioDeAgendas;
  /** 0.22.0, ticket 05: o vigia dos avisos proativos (só a cópia dona o arma). */
  readonly avisos: VigiaDeAvisos;
  /** Os turnos da conversa comigo mesmo em andamento (os testes esperam por eles). */
  readonly turnosDaConversa = new Set<Promise<void>>();
  /** 0.24.0, ticket 03: ids das falas do robô da conversa (para o "1" saber se o robô falou depois do rascunho). */
  readonly #falasDoRobo = new Set<string>();
  /** 0.25.0, ticket 04: os ids da última fala do robô ao dono (a mensagem mais recente que o modelo mandou) e, se ela é a pergunta do porteiro, os mesmos ids. */
  #ultimaFala: readonly string[] | undefined;
  #perguntaDoPorteiro: readonly string[] | undefined;
  /** 0.25.1, ticket 05: a última mensagem do robô ao dono entre as falas (resposta do modelo) e as que mostram rascunho (ou a lista deles). */
  #ultimaDoRobo: { ids: readonly string[]; rascunho: boolean } | undefined;
  /** Endereço do canal deste processo (socket Unix ou named pipe, com parte aleatória a cada partida). */
  readonly enderecoDoCanal: string;
  /** Registro das ferramentas por nome, preenchido pelos registrar* de respostas.ts. */
  readonly ferramentas = new Map<string, FerramentaDoRegistro>();
  readonly #criarSocket: CriarSocket | undefined;
  readonly #esperaDigitando: (() => number) | undefined;
  readonly #buscarMidia: typeof fetch | undefined;
  readonly #envioALeads: OpcoesContexto["envioALeads"];
  /** Mídias já abertas neste processo (wa_abrir_midia): chave "jid|id" -> arquivo gravado e o hash dele (gancho da parte 3). */
  readonly midiasAbertas = new Map<string, { caminho: string; sha256: string }>();
  /** 0.7.0, parte 3: o modelo de transcrição (download e conferência) e a fila única de transcrições. */
  readonly modelo: Modelo;
  readonly fila: FilaDeTranscricao;
  readonly decodificarAudio: DecodificarAudio;
  readonly esperaDaTranscricaoMs: number;
  readonly caixaPreta: CaixaPreta;
  /** 0.29.0: as skills que esta cópia serve (undefined: nenhuma) e a contagem de uso, na pasta de logs, de todas as cópias. */
  readonly skills: SkillsDaExtensao | undefined;
  readonly usoDasSkills: ArquivoDeUso;
  /** 0.8.0: a busca com índice em memória (um por processo; o motor é testado aqui, na partida). */
  readonly busca: Busca;
  /** 0.9.0: a triagem do wa_listar_conversas (cache em memória por conversa, sem texto). */
  readonly triagem = new Triagem();
  /** 0.12.0: as medidas do jeito do dono (cache em memória por conversa, sem texto de mensagem). */
  readonly jeito = new CacheDoJeito();
  /** 0.13.0: os pedidos de histórico em segundo plano (wa_buscar_historico com `ate_total`), só na memória. */
  readonly historicoEmLote: TrabalhosDeHistorico;
  /** 0.13.0: o relógio dos 30 s entre pedidos do `ate_total` (o temporizador dos testes, ou o de verdade). */
  readonly relogio: Temporizador;
  /** 0.27.0, ticket 05: as tarefas (no dono, as que ele executa; na cópia leitora, as que ela repassou), só na memória. */
  readonly tarefas: Tarefas;
  readonly #temporizador: Temporizador | undefined;
  readonly #intervalo: number;
  #nucleo: Promise<Nucleo> | undefined;
  #transporte: Transporte | null = null;
  #retentativa: ReturnType<typeof setInterval> | undefined;
  #encerrado = false;
  /** A frase de por que o último #ligar falhou (o cofre não abriu), já limpa. */
  #erroAoLigar: string | undefined;
  #tentativasDeLigar = 0;
  #canal: ServidorDoCanal | null = null;
  /** A primeira tentativa de pegar o lock (a partida): até ela acabar, não se sabe se este processo é dono ou leitor. */
  #primeiraTentativa: Promise<unknown> | undefined;
  #chaveDoCanal: Buffer | undefined;
  #religar: unknown;
  /** PID do dono quando este processo é leitor. */
  pidDoDono: number | undefined;
  /** 0.11.0: que endereço do cartão o cliente de cada sessão MCP já leu (diagnóstico do cartão; só na memória). */
  readonly #telasLidas = new WeakMap<McpServer, Set<"com_versao" | "fixo">>();

  constructor(opcoes: OpcoesContexto) {
    this.config = opcoes.config;
    this.cofre = opcoes.cofre;
    this.registro = opcoes.registro ?? new RegistroAcoes(unir(opcoes.config.dirLogs, "acoes.jsonl"));
    this.enderecoDoCanal = enderecoDoCanal(process.platform, opcoes.config.dirDados, randomBytes(8).toString("hex"), tmpdir());
    this.lock = new LockDeConexao(opcoes.config.dirDados, {
      canal: this.enderecoDoCanal,
      ...(opcoes.pid !== undefined ? { pid: opcoes.pid } : {}),
      ...(opcoes.inicioDe ? { inicioDe: opcoes.inicioDe } : {}),
    });
    this.agora = opcoes.agora ?? Date.now;
    this.esperaDoQrMs = opcoes.esperaDoQrMs ?? ESPERA_DO_PRIMEIRO_QR_MS;
    this.esperaDoHistoricoMs = opcoes.esperaDoHistoricoMs ?? ESPERA_DO_HISTORICO_MS;
    this.esperaDosContatosMs = opcoes.esperaDosContatosMs ?? ESPERA_DOS_CONTATOS_MS;
    this.casa = opcoes.casa ?? homedir();
    this.pastaDeDownloads = opcoes.pastaDeDownloads ?? pastaDeDownloadsPadrao(process.platform, this.casa);
    this.pedidos = new Pedidos(this.registro, this.agora);
    this.#criarSocket = opcoes.criarSocket;
    this.#esperaDigitando = opcoes.esperaDigitandoMs;
    this.#buscarMidia = opcoes.buscarMidia;
    this.#envioALeads = opcoes.envioALeads;
    this.#temporizador = opcoes.temporizador;
    this.#intervalo = opcoes.intervaloDoLockMs ?? 30_000;
    const cp = (this.caixaPreta = opcoes.caixaPreta ?? new CaixaPreta());
    // 0.29.0: a medição das skills, sem conteúdo: uma linha na caixa-preta e a soma no arquivo de uso.
    this.usoDasSkills = new ArquivoDeUso(opcoes.config.dirLogs, this.agora);
    const medir = (m: Medicao): void => {
      if (m.tipo === "lista_pedida") cp.registrar("skills_lista_pedida", { skills: m.skills });
      else cp.registrar("skill_lida", { skill: m.skill, arquivo: m.arquivo });
      this.usoDasSkills.somar(m.tipo);
    };
    this.skills = opcoes.skills === null ? undefined : (opcoes.skills ?? ((f) => skillsDoPacote(f)))(medir);
    this.relogio = opcoes.temporizador ?? { ...RELOGIO_REAL, agora: () => Date.now() };
    this.agendaAutomatica = new AgendaAutomatica(this);
    this.robo = new MotorDoTurno({
      ehDono: () => this.lock.ehDono,
      ligado: async () => (await this.nucleo()).banco.roboLigado(),
      caminhoConfigurado: () => this.config.caminhoDoClaude,
      registradas: () => this.ferramentas.keys(),
      guardarTurno: async (turno) => (await this.nucleo()).banco.registrarTurno(turno),
      registrar: (evento) => this.registro.gravar(evento),
      avisarDono: async (frase) => {
        await this.enviarAoDono(frase);
      },
      agora: this.agora,
      ...(opcoes.robo?.prazoMs !== undefined ? { prazoMs: opcoes.robo.prazoMs } : {}),
      ...(opcoes.robo?.prazoDaAgendaMs !== undefined ? { prazoDaAgendaMs: opcoes.robo.prazoDaAgendaMs } : {}),
      ...(opcoes.robo?.prazoDaConversaMs !== undefined ? { prazoDaConversaMs: opcoes.robo.prazoDaConversaMs } : {}),
      ...(opcoes.robo?.temporizador ? { temporizador: opcoes.robo.temporizador } : {}),
      pastaDoRobo: () => this.config.pastaDoRobo,
      casa: this.casa,
      avisarAndamento: async (frase) => {
        await this.enviarAoDono(frase, { andamento: true });
      },
      sessaoDoRobo: async () => (await this.nucleo()).banco.sessaoDoRobo(),
      guardarSessaoDoRobo: async (sessao) => (await this.nucleo()).banco.definirSessaoDoRobo(sessao),
      marcarSessaoDoRobo: async (id, origens) => (await this.nucleo()).banco.marcarSessaoDoRobo(id, origens),
      ...(opcoes.robo?.maximoNaFila !== undefined ? { maximoNaFila: opcoes.robo.maximoNaFila } : {}),
      ...(opcoes.robo?.maximoDeTerceiros !== undefined ? { maximoDeTerceiros: opcoes.robo.maximoDeTerceiros } : {}),
      ...(opcoes.robo?.prazoDoLeitorDoDonoMs !== undefined ? { prazoDoLeitorDoDonoMs: opcoes.robo.prazoDoLeitorDoDonoMs } : {}),
      ...(opcoes.robo?.gracaDoExitMs !== undefined ? { gracaDoExitMs: opcoes.robo.gracaDoExitMs } : {}),
      ...(opcoes.robo?.servidorMcp ? { servidorMcp: opcoes.robo.servidorMcp } : {}),
      ...(opcoes.robo?.programaAtual ? { programaAtual: opcoes.robo.programaAtual } : {}),
      ...(opcoes.robo?.ganchoDoPorteiro ? { ganchoDoPorteiro: opcoes.robo.ganchoDoPorteiro } : {}),
    });
    this.leitor = new LeitorDeGrupos({
      ehDono: () => this.lock.ehDono,
      nomeDoDono: async () => {
        const { sessao } = await this.nucleo();
        return (await sessao.pareada()) ? (await sessao.dono()).nome : undefined;
      },
      contaDoDono: async () => contaDaSessao((await this.nucleo()).sessao),
      ligadoEm: async () => (await this.nucleo()).banco.roboLigadoEm(),
      filaCheia: () => this.robo.filaCheiaParaTerceiros,
      // 0.28.0: o pedido do leitor de grupos leva o jeito do dono no grupo do turno.
      rodar: async (pedido) => this.robo.rodar(await this.#comJeito(pedido)),
      enviarAoDono: (texto, o) => this.enviarAoDono(texto, o),
      // 0.28.0, ticket 02: o rascunho criado pede a ficha da pessoa (o do leitor é sempre num grupo, que não tem ficha).
      rascunhoCriado: (banco, conversa) => this.fichas.pedir(banco, conversa),
      registrar: (evento) => this.registro.gravar(evento),
      agora: this.agora,
    });
    this.fichas = new GeradorDeFichas({
      ehDono: () => this.lock.ehDono,
      ligado: async () => (await this.nucleo()).banco.roboLigado(),
      conectado: () => this.#transporte?.estado().situacao === "conectado",
      pastaDoRobo: () => this.robo.pastaDoRobo,
      emSilencio: (agora) => estaNoSilencio(agora, this.config.horasDeSilencio),
      filaCheia: () => this.robo.filaCheiaParaTerceiros,
      rodar: (pedido) => this.robo.rodar(pedido),
      registrar: (evento) => this.registro.gravar(evento),
      agora: this.agora,
      dados: (banco) => banco.atendenteDoRobo().fichas ?? fichasVazias(),
      mudar: (banco, f) => banco.mudarAtendenteDoRobo((d) => f((d.fichas ??= fichasVazias()))),
      // 0.28.0, ticket 02: o histórico antes da ficha pedida é o mesmo trabalho do wa_buscar_historico com `ate_total`.
      historico: (banco, jid, alvo, aoTerminar) => this.#historicoDaFicha(banco, jid, alvo, aoTerminar),
      historicoAndando: (jid) => this.historicoEmLote.andandoEm(jid),
    });
    this.atendente = new Atendente({
      ehDono: () => this.lock.ehDono,
      banco: async () => (await this.nucleo()).banco,
      ligadoEm: async () => (await this.nucleo()).banco.roboLigadoEm(),
      filaCheia: () => this.robo.filaCheiaParaTerceiros,
      limiteDeRespostas: () => this.config.limiteDiario,
      regua: () => this.config.reguaDeCerteza,
      atenderDesconhecidos: () => this.config.atenderDesconhecidos,
      limiteNovas: () => this.config.limiteNovasAtendidas,
      transcrever: async (chave, id) => {
        try {
          return await transcreverAudioDoLead(this, (await this.nucleo()).banco, chave, id);
        } catch {
          return { ok: false, motivo: "falhou", frase: "a transcrição não deu certo" };
        }
      },
      // 0.28.0: o pedido do atendente leva o jeito do dono com a pessoa atendida.
      rodar: async (pedido) => this.robo.rodar(await this.#comJeito(pedido)),
      enviarAoDono: (texto, o) => this.enviarAoDono(texto, o),
      enviarAoLead: (chave, texto, o) => this.enviarAoLead(chave, texto, o),
      enviarNoGrupo: (grupo, texto, citar) => this.enviarNoGrupo(grupo, texto, citar),
      enviarProposta: (chave, texto) => this.enviarProposta(chave, texto),
      refazerDoLeitor: async (r, pedido) => this.leitor.refazer((await this.nucleo()).banco, r, pedido),
      foiEnviadaPorNos: (id) => this.#transporte?.jaEnviei(id) ?? false,
      foiFalaDoRobo: (id) => this.#falasDoRobo.has(id),
      ultimaDoRobo: () => this.#ultimaDoRobo,
      // 0.28.0, ticket 02: o rascunho criado (do atendente ou proposto pelo robô) pede a ficha da pessoa.
      rascunhoCriado: (banco, conversa) => this.fichas.pedir(banco, conversa),
      registrar: (evento) => this.registro.gravar(evento),
      agora: this.agora,
      ...(opcoes.robo?.conversa
        ? { opcoes: { ...(opcoes.robo.conversa.janelaMs !== undefined ? { janelaMs: opcoes.robo.conversa.janelaMs } : {}), ...(opcoes.robo.conversa.temporizador ? { temporizador: opcoes.robo.conversa.temporizador } : {}) } }
        : {}),
    });
    this.sala = new SalaDePedidos({
      ehDono: () => this.lock.ehDono,
      banco: async () => (await this.nucleo()).banco,
      ligadoEm: async () => (await this.nucleo()).banco.roboLigadoEm(),
      filaCheia: () => this.robo.filaCheiaParaTerceiros,
      limiteDeRespostas: () => this.config.limiteDiario,
      rodar: (pedido) => this.robo.rodar(pedido),
      enviarAoDono: (texto) => this.enviarAoDono(texto),
      enviarNaSala: (grupo, texto, citar, o) => this.enviarNaSala(grupo, texto, citar, o),
      registrar: (evento) => this.registro.gravar(evento),
      agora: this.agora,
    });
    this.porteiro = new PorteiroDoDono({
      ehDono: () => this.lock.ehDono,
      ligadoEm: async () => (await this.nucleo()).banco.roboLigadoEm(),
      filaCheia: () => this.robo.filaCheia,
      rodar: (pedido) => this.robo.rodar(pedido),
      mensagensDa: async (chave) => (await this.nucleo()).banco.lerMensagens(chave),
      foiEnviadaPorNos: (id) => this.#transporte?.jaEnviei(id) ?? false,
      reagir: async (jid, id, emoji) => {
        await this.exigirDono().reagir(jid, { id, de_mim: true }, emoji);
      },
      enviarAoDono: (texto, o) => this.enviarAoDono(texto, o),
      registrar: (evento) => this.registro.gravar(evento),
      agora: this.agora,
      interromper: () => this.robo.interromper(),
      aoMensagemDoDono: () => this.robo.mensagemDoDono(),
      novaConversa: async () => {
        this.#perguntaDoPorteiro = undefined;
        await this.robo.novaConversa();
      },
      ocupado: () => this.robo.rodando,
      liberarPorteiro: (mensagens) => this.#liberarPorteiro(mensagens),
      marcarPerguntaDoPorteiro: () => {
        this.#perguntaDoPorteiro = this.#ultimaFala;
      },
      aoSinalDoDono: () => void this.nucleo().then(({ banco }) => registrarSinalDoDono(banco, this.agora())).catch(() => undefined),
      aoNaoPerguntarMais: () => void this.nucleo().then(({ banco }) => definirGuardaDeAusencia(banco, false)).catch(() => undefined),
      listarRascunhos: async () => {
        // 0.25.1, ticket 05: a mensagem não é a resposta à pergunta do porteiro (não libera o turno seguinte).
        this.#perguntaDoPorteiro = undefined;
        await this.atendente.listarRascunhos();
      },
      aprovarRascunho: async (m) => {
        const tratou = await this.atendente.aprovar(m);
        // 0.25.0, ticket 04: a mensagem foi a um rascunho: não responde mais à pergunta do porteiro.
        if (tratou) this.#perguntaDoPorteiro = undefined;
        return tratou;
      },
      ...(opcoes.robo?.conversa ? { opcoes: opcoes.robo.conversa } : {}),
    });
    const { temporizador: temporizadorDasAgendas, ...opcoesDasAgendas } = opcoes.robo?.agendas ?? {};
    this.agendas = new RelogioDeAgendas({
      ehDono: () => this.lock.ehDono,
      ligado: async () => (await this.nucleo()).banco.roboLigado(),
      conectado: () => this.#transporte?.estado().situacao === "conectado",
      banco: async () => (await this.nucleo()).banco,
      rodar: (pedido) => this.robo.rodar(pedido),
      enviarAoDono: (texto) => this.enviarAoDono(texto),
      registrar: (evento) => this.registro.gravar(evento),
      agora: this.agora,
      temporizador: temporizadorDasAgendas ?? RELOGIO_REAL,
      opcoes: opcoesDasAgendas,
    });
    const { temporizador: temporizadorDosAvisos, ...opcoesDosAvisos } = opcoes.robo?.avisos ?? {};
    this.avisos = new VigiaDeAvisos({
      ehDono: () => this.lock.ehDono,
      ligado: async () => (await this.nucleo()).banco.roboLigado(),
      conectado: () => this.#transporte?.estado().situacao === "conectado",
      banco: async () => (await this.nucleo()).banco,
      config: () => ({ silencio: this.config.horasDeSilencio, limite: this.config.limiteDeAvisos, horasParaCobrar: this.config.horasParaCobrar }),
      leitor: this.leitor,
      fichas: this.fichas,
      // Direto no motor: aviso não passa pelo porteiro e por isso não conta no freio da conversa.
      rodar: (pedido) => this.robo.rodar(pedido),
      enviarAoDono: (texto) => this.enviarAoDono(texto),
      registrar: (evento) => this.registro.gravar(evento),
      agora: this.agora,
      temporizador: temporizadorDosAvisos ?? RELOGIO_REAL,
      opcoes: opcoesDosAvisos,
    });
    this.historicoEmLote = new TrabalhosDeHistorico({ relogio: this.relogio, caixaPreta: cp, registro: this.registro });
    // 0.27.0, ticket 05: cada tarefa que termina deixa na caixa-preta só a ferramenta e como acabou.
    this.tarefas = new Tarefas(opcoes.tarefas, (t) => cp.registrar("tarefa", { ferramenta: /^wa_[a-z_]{1,40}$/.test(t.ferramenta) ? t.ferramenta : "wa_outra", fim: t.fim }));
    this.busca = new Busca({ caixaPreta: cp, ...(opcoes.carregarSqlite ? { carregarSqlite: opcoes.carregarSqlite } : {}) });
    this.modelo = new Modelo({
      dirDados: opcoes.config.dirDados,
      ...(opcoes.buscarModelo ? { buscar: opcoes.buscarModelo } : {}),
      ...(opcoes.modeloEsperado ? { esperado: opcoes.modeloEsperado } : {}),
      acompanharDownload: (trabalho) => cp.etapa(ETAPAS.baixarModelo, trabalho),
    });
    // O motor nativo mora ao lado do server/index.mjs do pacote (server/nativo/<sistema>-<arch>/index.node).
    const carregar = opcoes.carregarMotor ?? carregadorNativo(join(dirname(fileURLToPath(import.meta.url)), "nativo"));
    // 0.7.3: cada etapa pesada do nativo fica no arquivo "vivo" da caixa-preta enquanto roda (a conferência do sha256 e
    // a carga contam como "carregando"): se o processo morrer no meio, a próxima cópia sabe em qual.
    this.fila = new FilaDeTranscricao({
      carregar: () =>
        cp.etapa(ETAPAS.carregarModelo, async () => {
          const motor = await carregar(this.modelo.conferir());
          return {
            transcrever: (pcm, o) => cp.etapa(ETAPAS.transcrever, () => motor.transcrever(pcm, o)),
            liberar: () => cp.etapa(ETAPAS.soltarModelo, () => motor.liberar()),
          };
        }),
      ociosoMs: planoDoMotor(process.platform, process.arch, availableParallelism()).ociosoMs,
    });
    const decodificar = opcoes.decodificarAudio ?? decodificarOggOpus;
    this.decodificarAudio = (ogg) => cp.etapa(ETAPAS.decodificar, () => decodificar(ogg));
    this.esperaDaTranscricaoMs = opcoes.esperaDaTranscricaoMs ?? ESPERA_DA_TRANSCRICAO_MS;
  }

  /** 0.11.0: o cliente desta sessão leu o HTML do cartão (resources/read de um dos dois endereços). */
  telaLida(server: McpServer, uri: string): void {
    const lidas = this.#telasLidas.get(server) ?? new Set();
    lidas.add(uri.endsWith("/confirmar.html") ? "fixo" : "com_versao");
    this.#telasLidas.set(server, lidas);
  }

  /**
   * 0.11.0: o cartão apareceu como texto cru (JSON) três vezes no uso real, com causa desconhecida (ver FICHA.md). Cada
   * resposta de ferramenta de cartão deixa na caixa-preta um evento SEM conteúdo: ferramenta, por onde veio (direto, o
   * leitor que repassou ao dono, ou o dono atendendo pelo canal), se o cliente declarou tela, a forma da resposta, se o
   * `_meta` foi junto, se o cliente desta sessão já tinha lido o HTML do cartão (e qual endereço) e o tamanho. Na
   * próxima vez que o cartão não aparecer, a linha da hora diz o que era diferente.
   */
  diagnosticoDoCartao(d: { ferramenta: string; resultado: CallToolResult; temTela: boolean; viaCanal: boolean; repassado: boolean; server: McpServer | undefined }): void {
    try {
      const r = d.resultado as CallToolResult & { _meta?: Record<string, unknown> };
      const sc = r.structuredContent as Record<string, unknown> | undefined;
      // 0.27.0: "formulario" = o `input_required` que abre o formulário do app; "formulario_respondido" = a volta dele.
      const forma = (r as { resultType?: unknown }).resultType === "input_required"
        ? "formulario"
        : r.isError
        ? typeof sc?.erro === "string" && sc.erro.startsWith("Bloqueado") ? "bloqueado" : "erro"
        : sc?.confirmacao === "formulario" || sc?.estado === "recusado" || sc?.estado === "fechado" || sc?.estado === "nada_marcado"
          ? "formulario_respondido"
        : r._meta?.previa !== undefined && typeof sc?.pedido === "string"
          ? "previa"
          : r._meta !== undefined
            ? "cartao_sem_previa"
            : "sem_meta";
      const lidas = d.server ? this.#telasLidas.get(d.server) : undefined;
      this.caixaPreta.registrar("cartao_respondido", {
        ferramenta: /^wa_[a-z_]{1,40}$/.test(d.ferramenta) ? d.ferramenta : "wa_outra",
        via: d.viaCanal ? "pelo_canal" : d.repassado ? "repassado_ao_dono" : "direto",
        com_tela: d.temTela,
        forma,
        meta_na_resposta: r._meta !== undefined,
        // Quem atende pelo canal não fala com o cliente: não sabe o que ele leu.
        tela_lida_nesta_sessao: d.viaCanal ? null : (lidas?.size ?? 0) > 0,
        endereco_lido: d.viaCanal || !lidas || lidas.size === 0 ? null : lidas.size === 2 ? "os_dois" : [...lidas][0],
        tamanho: JSON.stringify(r).length,
      });
    } catch {
      /* diagnóstico nunca muda a resposta */
    }
  }

  /** Banco e sessão, abertos com a chave do cofre (derivada uma vez). */
  nucleo(): Promise<Nucleo> {
    this.#nucleo ??= (async () => {
      const chave = await this.cofre.obterChave();
      const banco = new Banco({ dir: this.config.dirDados, chave, maxMensagens: this.config.maxMensagens, casaDoClaude: this.casa });
      // 0.9.0: o que este processo apaga some da memória na hora (índice da busca e cache da triagem). O que outro
      // processo apaga sai na leitura seguinte, pelo carimbo do arquivo.
      banco.aoApagar(() => {
        this.busca.esvaziar();
        this.triagem.esvaziar();
        this.jeito.esvaziar();
        // 0.13.0: o trabalho de histórico em segundo plano confere se a conversa dele ainda vale (bloquear, tirar o
        // grupo, apagar e desconectar param o trabalho).
        this.historicoEmLote.acordar();
      });
      return {
        banco,
        sessao: new Sessao(this.config.dirDados, chave),
        chaveDoCanal: chaveDoCanal(chave),
      };
    })();
    // Falha (ex.: Keychain trancado, PowerShell bloqueado) não fica guardada: a próxima chamada tenta de novo.
    this.#nucleo.catch(() => {
      this.#nucleo = undefined;
    });
    return this.#nucleo;
  }

  get papel(): Papel {
    return this.lock.ehDono ? "dono_da_conexao" : "leitor";
  }

  /**
   * Espera a partida decidir o papel (dono ou leitor). Uma chamada que chega enquanto o lock ainda está sendo tentado
   * (o stdio aceita pedidos logo, e a partida corre ao lado) não pode ser executada como se não houvesse dono.
   */
  async papelDecidido(): Promise<void> {
    await this.#primeiraTentativa;
  }

  /**
   * 0.24.0, ticket 02: a chamada é do turno PRINCIPAL em andamento (pelo token) e a ferramenta não está na lista dele? Então é recusada
   * aqui, mesmo que o Claude Code a deixasse passar: o principal nunca lê mensagem do WhatsApp por outro caminho que não o leitor do dono.
   */
  negadaAoPrincipal(ferramenta: string, token: string | undefined): boolean {
    return token !== undefined && this.robo.tipoDoPrincipal(token) !== undefined && !FERRAMENTAS_DO_TURNO.includes(ferramenta);
  }

  /** 0.26.0, ticket 02: a chamada é do turno "ficha" (pelo token) e a ferramenta não é do conjunto dele? */
  negadaNaFicha(ferramenta: string, token: string | undefined): boolean {
    return this.robo.eTurnoDaFicha(token) && !FERRAMENTAS_DA_FICHA.includes(ferramenta);
  }

  /** Leitor com dono conhecido: as chamadas vão pelo canal. */
  get ehLeitor(): boolean {
    return !this.lock.ehDono && this.pidDoDono !== undefined;
  }

  async #chave(): Promise<Buffer> {
    this.#chaveDoCanal ??= (await this.nucleo()).chaveDoCanal;
    return this.#chaveDoCanal;
  }

  /**
   * Leitor: repassa a chamada ao dono e devolve o resultado dele como veio. null = o canal não respondeu (lock sem
   * `canal`, dono saindo, chave diferente, tempo): quem chamou decide (leitura local ou FRASE_DO_LEITOR).
   */
  async repassar(ferramenta: string, argumentos: unknown, temTela: boolean, extra: { temFormulario?: boolean; formulario?: RetornoDoFormulario; pedeTarefa?: boolean } = {}): Promise<CallToolResult | null> {
    const endereco = this.lock.canalDoDono();
    if (!endereco) {
      this.caixaPreta.repasseFalhou(ferramenta, "canal_ausente");
      return null;
    }
    try {
      // 0.27.0: vão junto a capacidade de formulário do cliente DESTA cópia e, na volta de um formulário, a resposta e o
      // `requestState` (o pedido do formulário vive no dono, como o do cartão do pareamento).
      const pedido = {
        ferramenta,
        argumentos,
        temTela,
        ...(extra.temFormulario ? { temFormulario: true } : {}),
        ...(extra.formulario ? { formulario: extra.formulario } : {}),
        // 0.27.0, ticket 05: o cliente DESTA cópia declarou tarefas: a tarefa é criada e vive no dono.
        ...(extra.pedeTarefa ? { pedeTarefa: true } : {}),
        ...(tokenDoTurno() ? { token: tokenDoTurno()! } : {}),
      };
      return await chamarPeloCanal({ endereco, chave: await this.#chave(), pedido });
    } catch (erro) {
      // ErroDoCanal: o dono não respondeu. Outro erro: o cofre não abriu, e sem chave não há canal.
      if (!(erro instanceof ErroDoCanal)) log("[whatsapp-claude] não consegui falar com a outra sessão do Claude: o cofre não abriu.");
      this.caixaPreta.repasseFalhou(ferramenta, erro instanceof ErroDoCanal ? erro.tipo : "cofre_nao_abriu");
      return null;
    }
  }

  /**
   * 0.27.0, ticket 05: leitora: a consulta (ou o cancelamento) de uma tarefa que vive no dono, pelo canal. "desconhecida":
   * o dono não tem a tarefa; null: o canal não respondeu agora.
   */
  async consultarTarefaNoDono(metodo: "tasks/get" | "tasks/cancel", taskId: string): Promise<RespostaDoDono> {
    const endereco = this.lock.canalDoDono();
    if (!endereco) return null;
    try {
      const r = await chamarPeloCanal({ endereco, chave: await this.#chave(), pedido: { ferramenta: metodo, argumentos: {}, temTela: false, tarefa: { metodo, taskId } } });
      const sc = r.structuredContent as { tarefa?: ConsultaDaTarefa | null } | undefined;
      if (!sc || !("tarefa" in sc)) return null;
      return sc.tarefa ?? "desconhecida";
    } catch {
      return null;
    }
  }

  /** Dono: executa um pedido que chegou pelo canal, só se a ferramenta está no registro. */
  async #executarPeloCanal(pedido: PedidoDoCanal): Promise<CallToolResult> {
    // 0.27.0, ticket 05: a consulta de uma tarefa (a leitora repassa o tasks/get e o tasks/cancel que o app dela manda).
    if (pedido.tarefa) {
      const t = pedido.tarefa.metodo === "tasks/cancel" ? this.tarefas.cancelar(pedido.tarefa.taskId) : this.tarefas.consultar(pedido.tarefa.taskId);
      return { content: [], structuredContent: { tarefa: t ?? null } };
    }
    const ferramenta = this.ferramentas.get(pedido.ferramenta);
    if (!ferramenta) {
      const texto = "Ferramenta desconhecida.";
      return { isError: true, content: [{ type: "text", text: texto }], structuredContent: { erro: texto } };
    }
    this.registro.gravar({ evento: "chamada_pelo_canal", ferramenta: pedido.ferramenta });
    return ferramenta.executar(pedido.argumentos, {
      temTela: pedido.temTela,
      viaCanal: true,
      ...(pedido.temFormulario ? { temFormulario: true } : {}),
      ...(pedido.formulario ? { formulario: pedido.formulario } : {}),
      ...(pedido.pedeTarefa ? { pedeTarefa: true } : {}),
      ...(pedido.token ? { tokenDoTurno: pedido.token } : {}),
    });
  }

  /** Dono: começa a escutar o canal (uma vez). Falha ao escutar não impede a conexão: o leitor só lê. */
  async #abrirCanal(): Promise<void> {
    if (this.#canal || this.#encerrado || !this.lock.ehDono) return;
    const canal = new ServidorDoCanal({ endereco: this.enderecoDoCanal, chave: await this.#chave(), executar: (p) => this.#executarPeloCanal(p) });
    try {
      await canal.ouvir();
      this.#canal = canal;
    } catch (erro) {
      log(`[whatsapp-claude] não abri o canal para as outras sessões do Claude: ${limpar(erro instanceof Error ? erro.message : String(erro))}`);
    }
  }

  get transporte(): Transporte | null {
    return this.#transporte;
  }

  /** Pega o lock (ou vira leitor) e, se houver sessão pareada, conecta. */
  async partida(): Promise<void> {
    if (this.#encerrado) return;
    const tentativa = this.lock.tentar();
    this.#primeiraTentativa ??= tentativa.catch(() => undefined);
    const r = await tentativa;
    this.caixaPreta.definirPapel(r.dono ? "dono" : "leitor");
    if (!r.dono) {
      this.pidDoDono = r.pid;
      // A cópia leitora do turno do robô (WA_SO_LEITOR=1) nunca vira dona no meio do turno.
      if (!this.#retentativa && !soLeitor()) {
        let tentando = false;
        this.#retentativa = setInterval(() => {
          if (tentando || this.#encerrado) return;
          tentando = true;
          void this.lock
            .tentar()
            .then((nova) => {
              if (!nova.dono || this.#encerrado) return;
              clearInterval(this.#retentativa);
              this.#retentativa = undefined;
              this.pidDoDono = undefined;
              this.caixaPreta.definirPapel("dono");
              limparPastasDeTurnosAntigas(this.agora());
              this.agendas.iniciar();
              this.avisos.iniciar();
              return this.#ligarComRetentativa();
            })
            .catch((erro) => log(`[whatsapp-claude] não liguei: ${erro instanceof Error ? erro.message : String(erro)}`))
            .finally(() => {
              tentando = false;
            });
        }, this.#intervalo);
        this.#retentativa.unref();
      }
      await this.#varrerCanaisOrfaos();
      return;
    }
    this.pidDoDono = undefined;
    limparPastasDeTurnosAntigas(this.agora());
    this.agendas.iniciar();
    this.avisos.iniciar();
    await this.#varrerCanaisOrfaos();
    await this.#ligarComRetentativa();
  }

  /**
   * 0.24.0, ticket 02: quem tinha o robô ligado antes do acesso total encontra o robô desligado, com um aviso (dado quando a conexão
   * abre, uma vez só). Só a cópia dona, ao montar a conexão (depois que o cofre abriu). Nunca lança: o robô fica ligado se o banco não abrir (e o turno não roda sem ele).
   */
  async #migrarParaAcessoTotal(): Promise<void> {
    try {
      const { banco } = await this.nucleo();
      if (banco.migrarRoboParaAcessoTotal(this.agora())) this.registro.gravar({ evento: "robo_desligado_ao_atualizar", motivo: "acesso_total" });
    } catch (erro) {
      this.registro.gravar({ evento: "robo_erro", etapa: "migrar_acesso_total", erro: limpar(erro instanceof Error ? erro.message : String(erro)).slice(0, 200) });
    }
  }

  /**
   * 0.30.0, ticket 02: na partida da versão nova, uma passada só (a marca fica no config): cada compromisso aberto do dono, em grupo, tem o
   * destino da mensagem calculado; o que é para todos ou para outra pessoa sai dos abertos como "não era do dono" (sem apagar; `reabrir`
   * traz de volta) e o sem destinatário fica "a conferir". O registro guarda só as contagens. Nunca lança.
   */
  async #reavaliarCompromissos(): Promise<void> {
    try {
      const { banco, sessao } = await this.nucleo();
      const n = reavaliarCompromissosAbertos(banco, await contaDaSessao(sessao), this.agora());
      if (n) this.registro.gravar({ evento: "compromissos_reavaliados", ...n });
    } catch (erro) {
      this.registro.gravar({ evento: "robo_erro", etapa: "reavaliar_compromissos", erro: limpar(erro instanceof Error ? erro.message : String(erro)).slice(0, 200) });
    }
  }

  #avisandoAcessoTotal = false;
  /** Entrega o aviso do acesso total quando a conexão abre; se ainda não deu, tenta de novo em alguns segundos (até 6 vezes). */
  async #avisarAcessoTotal(tentativa = 0): Promise<void> {
    if (this.#avisandoAcessoTotal || this.#encerrado || !this.lock.ehDono) return;
    this.#avisandoAcessoTotal = true;
    try {
      const { banco } = await this.nucleo();
      if (!banco.avisoDeAcessoTotalPendente()) return;
      try {
        await this.enviarAoDono(FRASE_DO_ACESSO_TOTAL);
        banco.limparAvisoDeAcessoTotal();
      } catch {
        if (tentativa < 6) {
          const t = this.relogio.setTimeout(() => void this.#avisarAcessoTotal(tentativa + 1), 5_000);
          t.unref?.();
        }
      }
    } catch {
      /* o aviso fica pendente para a próxima abertura da conexão */
    } finally {
      this.#avisandoAcessoTotal = false;
    }
  }

  /**
   * 0.11.0: os `canal-*.sock` de cópias que morreram sem fechar o canal saem da pasta de dados (só os que recusam
   * conexão; o do dono vivo fica, e o deste processo ainda nem existe). Depois do lock, com o papel já valendo.
   */
  async #varrerCanaisOrfaos(): Promise<void> {
    const orfaos = await apagarCanaisOrfaos(this.config.dirDados, this.enderecoDoCanal);
    if (orfaos > 0) this.caixaPreta.registrar("canais_orfaos_apagados", { quantos: orfaos });
  }

  /** Liga; se falhar (o cofre não abriu), tenta de novo sozinho com espera crescente até 60 s. */
  async #ligarComRetentativa(): Promise<void> {
    if (this.#encerrado) return;
    try {
      await this.#ligar();
      this.#erroAoLigar = undefined;
      this.#tentativasDeLigar = 0;
    } catch (erro) {
      if (this.#encerrado) return;
      const motivo = limpar(erro instanceof Error ? erro.message : String(erro));
      this.#erroAoLigar = fraseDoCofre(motivo);
      const espera = esperaDaReconexao(this.#tentativasDeLigar++);
      log(`[whatsapp-claude] não liguei (o cofre não abriu): ${motivo} Tento de novo em ${Math.round(espera / 1000)} s.`);
      const relogio = this.#temporizador ?? RELOGIO_REAL;
      const t = relogio.setTimeout(() => void this.#ligarComRetentativa(), espera);
      t.unref?.();
      this.#religar = t;
    }
  }

  async #ligar(): Promise<void> {
    if (this.#encerrado) return;
    await this.#abrirCanal();
    this.#transporte ??= await this.#novoTransporte();
    await this.#transporte.iniciar();
  }

  async #novoTransporte(): Promise<Transporte> {
    const { banco, sessao } = await this.nucleo();
    // 0.24.0, ticket 02: antes de a conexão abrir (e de qualquer turno), o robô que era da 0.23.0 é desligado, com aviso.
    await this.#migrarParaAcessoTotal();
    // 0.30.0, ticket 02: os compromissos abertos passam uma vez pela regra nova do destino.
    await this.#reavaliarCompromissos();
    return criarTransporte({
      banco,
      sessao,
      ...(this.#criarSocket ? { criarSocket: this.#criarSocket } : {}),
      ...(this.#temporizador ? { temporizador: this.#temporizador } : {}),
      ...(this.#esperaDigitando ? { esperaDigitandoMs: this.#esperaDigitando } : {}),
      ...(this.#buscarMidia ? { buscarMidia: this.#buscarMidia } : {}),
      caixaPreta: this.caixaPreta,
      // 0.15.1: a agenda automática fica sabendo da abertura da conexão e do fim do histórico inicial.
      aoAbrirConexao: (aposPareamento) => {
        void this.#avisarAcessoTotal();
        return this.agendaAutomatica.aoAbrir(aposPareamento);
      },
      aoTerminarHistoricoInicial: () => this.agendaAutomatica.aoTerminarHistoricoInicial(),
      // 0.22.0: a mensagem ao vivo chega ao porteiro do robô (conversa comigo mesmo), depois de gravada.
      aoReceberMensagem: (m) => {
        // O dono na conversa comigo mesmo (porteiro) e, 0.23.0, outra pessoa numa conversa marcada para atender (atendente).
        for (const turno of [this.porteiro.ver(m), this.atendente.ver(m), this.sala.ver(m)]) {
          if (!turno) continue;
          const seguido = turno.finally(() => this.turnosDaConversa.delete(seguido));
          this.turnosDaConversa.add(seguido);
        }
      },
      // 0.23.0, ticket 04: entrou alguém num grupo escolhido: a sala daquele grupo (se for uma) pausa e o dono é avisado.
      aoEntrarNoGrupo: (grupo, quantos) => {
        const pausa = this.sala.entrouAlguem(grupo, quantos);
        const seguido = pausa.finally(() => this.turnosDaConversa.delete(seguido));
        this.turnosDaConversa.add(seguido);
      },
      // 0.21.0: alerta da conta (restrição, versão velha, limite): grava, trava o envio e registra, sem conteúdo.
      aoAlertar: (alerta, travar) => {
        const travou = banco.registrarAlerta(alerta, travar);
        this.registro.gravar({ evento: "alerta_da_conta", tipo: alerta.tipo, ...(alerta.codigo ? { codigo: alerta.codigo } : {}), envio_travado: travou });
      },
    });
  }

  /**
   * Só o dono da conexão escreve no WhatsApp (parear, responder, desconectar). O leitor recusa com a frase da ficha;
   * o dono sem transporte (o cofre não abriu, ou ainda está ligando) diz isso, e não que outra sessão é a dona.
   */
  exigirDono(): Transporte {
    if (!this.lock.ehDono) throw new ErroDePapel(FRASE_DO_LEITOR);
    if (!this.#transporte) {
      throw new ErroDePapel(this.#erroAoLigar ?? "A conexão com o WhatsApp ainda está começando neste computador; tente de novo em instantes.");
    }
    return this.#transporte;
  }

  /**
   * 0.22.0: manda texto ao próprio dono, na conversa dele com ele mesmo, SEM formulário (o destino é o dono). Sem "digitando…".
   * Divide o que for longo. Só a cópia dona, conectada. Devolve os ids das mensagens enviadas; se falhar no meio, o erro
   * (`ErroDeEnvioParcial`) leva os ids que já saíram (nada se perde nem se repete às cegas).
   * `doModelo` (a ferramenta que o modelo chama) vale o teto do robô: 20 mensagens por turno e 300 por dia, com registro.
   */
  async enviarAoDono(texto: string, opcoes: { doModelo?: boolean; andamento?: boolean; fala?: boolean; rascunho?: boolean } = {}): Promise<{ ids: string[] }> {
    const t = this.exigirDono();
    if (t.estado().situacao !== "conectado") throw new Error("O WhatsApp não está conectado agora. Nada foi enviado.");
    const { sessao } = await this.nucleo();
    const dono = await sessao.dono();
    const jid = dono.numero ? jidDoNumero(dono.numero) : undefined;
    if (!jid) throw new Error("Não sei o número do dono (o pareamento não o guardou). Nada foi enviado.");
    const partes = dividirMensagem(texto);
    if (partes.length === 0) throw new Error("O texto está vazio. Nada foi enviado.");
    if (opcoes.doModelo) {
      const hoje = new Date(this.agora()).toDateString();
      if (this.#diaDosEnvios !== hoje) {
        this.#diaDosEnvios = hoje;
        this.#enviadasHoje = 0;
      }
      if (this.robo.mensagensNoTurno + partes.length > TETO_DE_MENSAGENS_POR_TURNO) {
        this.registro.gravar({ evento: "robo_teto", teto: "turno", limite: TETO_DE_MENSAGENS_POR_TURNO });
        throw new Error(`Limite do robô: no máximo ${TETO_DE_MENSAGENS_POR_TURNO} mensagens ao dono por turno. Nada foi enviado; junte o resto em uma mensagem curta.`);
      }
      if (this.#enviadasHoje + partes.length > TETO_DE_MENSAGENS_POR_DIA) {
        this.registro.gravar({ evento: "robo_teto", teto: "dia", limite: TETO_DE_MENSAGENS_POR_DIA });
        throw new Error(`Limite do robô: no máximo ${TETO_DE_MENSAGENS_POR_DIA} mensagens ao dono por dia. Nada foi enviado.`);
      }
    }
    // 0.24.0, ticket 02: o aviso de andamento não entra no teto por turno (um pedido longo mandaria dezenas), mas conta no teto do dia.
    if (opcoes.andamento) {
      const hoje = new Date(this.agora()).toDateString();
      if (this.#diaDosEnvios !== hoje) {
        this.#diaDosEnvios = hoje;
        this.#enviadasHoje = 0;
      }
      if (this.#enviadasHoje + partes.length > TETO_DE_MENSAGENS_POR_DIA) {
        this.registro.gravar({ evento: "robo_teto", teto: "dia", limite: TETO_DE_MENSAGENS_POR_DIA, origem: "andamento" });
        throw new Error("Limite do robô ao dono por dia. O aviso de andamento não foi enviado.");
      }
    }
    const ids: string[] = [];
    try {
      for (const parte of partes) ids.push((await t.responder(jid, parte, undefined, { semDigitando: true })).id);
    } catch (erro) {
      if (ids.length > 0) {
        this.#contarEnvios(ids.length);
        this.#lembrarFala(ids, opcoes);
        throw new ErroDeEnvioParcial(ids, partes.length, erro instanceof Error ? erro.message : String(erro));
      }
      throw erro;
    }
    this.#contarEnvios(ids.length);
    this.#lembrarFala(ids, opcoes);
    return { ids };
  }

  /**
   * 0.28.0, ticket 02: o histórico em segundo plano antes de uma ficha pedida: o mesmo trabalho do wa_buscar_historico com `ate_total`
   * (conversa individual, âncora real, 50 por pedido, 30 s entre pedidos da conversa e o limite do dia do campo da extensão). O fim do
   * trabalho que começou aqui chama `aoTerminar`. Nunca lança ("nao_deu": não começou, por exemplo com outra conversa já buscando: a última vaga
   * fica para o dono).
   */
  #historicoDaFicha(banco: Banco, jid: string, alvo: number, aoTerminar: () => void): "andando" | "terminado" | "nao_deu" {
    try {
      const lotes = this.historicoEmLote;
      // Revisão 03, M1: o trabalho que o dono já pediu nesta conversa é dele. Andando, a ficha acompanha; terminado (o dono ainda não viu o
      // resultado), a ficha segue com o que há, sem chamar `pedir`, que entregaria e esqueceria o resultado dele.
      const existente = lotes.progressoDe(jid);
      if (existente) return existente.situacao === "terminado" ? "terminado" : "andando";
      // Revisão 03, M1: a ficha nunca pega a última vaga de trabalhos ao mesmo tempo: ela fica para o dono.
      if (lotes.andando >= TRABALHOS_EM_PARALELO - 1) return "nao_deu";
      const { progresso } = lotes.pedir(jid, alvo, MAXIMO_POR_PEDIDO, "auto", {
        banco,
        transporte: () => this.transporte,
        ancora: (j) => {
          const a = banco.lerMensagens(j)[0];
          return a ? { id: a.id, de_mim: a.de_mim, ts: a.ts } : undefined;
        },
        sinteticas: [],
        ultimoPedido: this.ultimoHistorico,
        limiteDoDia: this.config.pedidosDeHistoricoPorDia,
        agoraDoDia: this.agora,
        esperaMs: this.esperaDoHistoricoMs,
      });
      if (progresso.situacao === "terminado") return "terminado";
      // O trabalho começou aqui: o fim dele chama a passada.
      void lotes.esperarFim(jid).then(aoTerminar, () => {});
      return "andando";
    } catch {
      return "nao_deu";
    }
  }

  /**
   * 0.28.0: o pedido do atendente e do leitor de grupos ganha, no fim do contexto, o jeito do dono com a conversa do turno (a ficha, ou o
   * resumo calculado das mensagens dele; em grupo, das mensagens dele no grupo), marcado como dado de estilo. Outros tipos e pedido sem
   * conversa fixada: como veio. Nunca lança (sem o jeito, o pedido vai como antes).
   */
  async #comJeito(pedido: PedidoDeTurno): Promise<PedidoDeTurno> {
    if ((pedido.tipo !== "atendente" && pedido.tipo !== "leitor") || !pedido.escopo) return pedido;
    try {
      const { banco } = await this.nucleo();
      const jeito = await montarJeitoDaConversa(this, banco, pedido.escopo.conversa);
      return { ...pedido, contexto: pedido.contexto ? `${pedido.contexto}\n\n${jeito}` : jeito };
    } catch {
      return pedido;
    }
  }

  /** 0.24.0, ticket 03: guarda (só na memória) os ids das falas do robô da conversa: resposta do modelo ao dono, pela ferramenta ou pelo texto final. */
  #lembrarFala(ids: readonly string[], opcoes: { doModelo?: boolean; fala?: boolean; rascunho?: boolean }): void {
    // 0.25.1, ticket 05: a última mensagem do robô para o "1" sem citação: fala do modelo ou rascunho mostrado (os avisos do servidor não contam).
    if (opcoes.doModelo || opcoes.fala || opcoes.rascunho) this.#ultimaDoRobo = { ids: [...ids], rascunho: opcoes.rascunho === true };
    if (!opcoes.doModelo && !opcoes.fala) return;
    this.#ultimaFala = [...ids];
    for (const id of ids) this.#falasDoRobo.add(id);
    while (this.#falasDoRobo.size > 500) this.#falasDoRobo.delete(this.#falasDoRobo.values().next().value!);
  }

  /**
   * 0.25.0, ticket 04: o turno que vai abrir é a resposta à pergunta do porteiro? Sim quando é uma mensagem só, "1" ou "sim", sem citação
   * ou citando a própria pergunta, e a pergunta ainda é a última fala do robô (se ele falou depois, o "1" é resposta a outra coisa).
   * Consome a pergunta sempre (a próxima mensagem já não é a resposta dela). Só na memória: depois de reiniciar, o "1" não libera, e o
   * robô pergunta de novo.
   */
  #liberarPorteiro(mensagens: ReadonlyArray<{ texto: string; citacao_id?: string }>): boolean {
    const pergunta = this.#perguntaDoPorteiro;
    this.#perguntaDoPorteiro = undefined;
    if (!pergunta || pergunta !== this.#ultimaFala || mensagens.length !== 1) return false;
    const m = mensagens[0]!;
    if (!/^\s*(1|sim)\s*[.!]?\s*$/i.test(m.texto)) return false;
    return m.citacao_id === undefined || pergunta.includes(m.citacao_id);
  }

  /**
   * 0.23.0: manda o texto aprovado (o "1" do dono) à pessoa da conversa atendida, com "digitando…" e espera proporcional ao
   * tamanho. O destino é a chave da conversa marcada: quem chama não escolhe outro. Respeita o envio ligado (wa_envio), o
   * alerta de restrição que travou o envio, a lista "nunca ler" e o limite de respostas do dia. Lança com a frase se não puder.
   */
  async enviarAoLead(chave: string, texto: string, o: { aindaVale?: () => boolean; automatico?: boolean } = {}): Promise<{ id: string }> {
    // 0.23.0, ticket 03: um envio a terceiros por vez, com um intervalo mínimo entre eles (todas as conversas somadas). As respostas
    // acumuladas (o Mac acordou) e os "1" em seguida saem espaçados. As travas são conferidas DEPOIS da espera, na hora de enviar.
    // Revisão M2: `aindaVale` (conferido depois da espera) e o contador de "pare" também; `automatico` (sem o "1" do dono) respeita os 20% do limite.
    return this.#naVezDeEnviarATerceiros(() => this.#enviarAoLeadAgora(chave, texto, undefined, o.automatico === true), o.aindaVale);
  }

  /**
   * 0.23.0, ticket 04: a resposta da sala de pedidos ao grupo, citando o pedido. NÃO tem caminho próprio: passa pela mesma fila de
   * envios a terceiros (o intervalo mínimo vale para sala e atendente somados) e pelas mesmas travas (robô e envio ligados, alerta de
   * restrição, conexão, limite de respostas do dia). Sem o "1" do dono no meio, o alerta de restrição também barra aqui.
   */
  async enviarNaSala(grupo: string, texto: string, citar: Citacao, o: { aindaVale?: () => boolean } = {}): Promise<{ id: string }> {
    return this.#naVezDeEnviarATerceiros(() => this.#enviarAoLeadAgora(grupo, texto, { sala: true, citar }, true), o.aindaVale);
  }

  /**
   * 0.23.0, ticket 05: a resposta (o "1" do dono) de um rascunho do leitor ao grupo lido, citando a mensagem. NÃO tem caminho próprio:
   * é a mesma fila de envios a terceiros (intervalo mínimo somado ao do atendente e ao da sala) e as mesmas travas (robô e envio
   * ligados, conexão, "nunca ler", limite de respostas do dia). O grupo precisa continuar escolhido e não pode ter virado sala.
   */
  async enviarNoGrupo(grupo: string, texto: string, citar: Citacao): Promise<{ id: string }> {
    return this.#naVezDeEnviarATerceiros(() => this.#enviarAoLeadAgora(grupo, texto, { leitor: true, citar }));
  }

  /**
   * 0.24.0, ticket 01: o "1" do dono num rascunho que o robô principal propôs (wa_propor_mensagem) a outra pessoa. NÃO tem caminho
   * próprio: mesma fila de envios a terceiros (intervalo mínimo somado ao do atendente, da sala e do leitor) e mesmas travas (robô e
   * envio ligados, conexão, "nunca ler", limite de respostas do dia); grupo só se continua escolhido. Lança com a frase se não puder.
   */
  async enviarProposta(chave: string, texto: string): Promise<{ id: string }> {
    return this.#naVezDeEnviarATerceiros(() => this.#enviarAoLeadAgora(chave, texto, { proposta: true }));
  }

  #caudaDosEnviosATerceiros: Promise<unknown> = Promise.resolve();
  #fimDoUltimoEnvioATerceiros: number | undefined;
  #naVezDeEnviarATerceiros<T>(enviar: () => Promise<T>, aindaVale?: () => boolean): Promise<T> {
    // Revisão M2: o contador de "pare" (e de desligar o robô) é lido AGORA, na hora de entrar na fila: se subir enquanto o item espera, ele não sai.
    const geracao = this.robo.geracao;
    const intervalo = this.#envioALeads?.intervaloMs ?? INTERVALO_MINIMO_ENTRE_ENVIOS_A_TERCEIROS_MS;
    const esperar = this.#envioALeads?.esperar ?? ((ms: number) => new Promise<void>((pronto) => setTimeout(pronto, ms)));
    const minha = this.#caudaDosEnviosATerceiros.then(async () => {
      const ultimo = this.#fimDoUltimoEnvioATerceiros;
      const falta = ultimo === undefined ? 0 : ultimo + intervalo - this.agora();
      if (falta > 0) await esperar(falta);
      if (this.robo.geracao !== geracao) throw new ErroDeEnvioDescartado("o dono mandou parar (ou desligou o robô) enquanto a resposta esperava na fila de envio. Nada foi enviado.");
      if (aindaVale && !aindaVale()) throw new ErroDeEnvioDescartado("a conversa mudou enquanto a resposta esperava na fila de envio. Nada foi enviado.");
      try {
        return await enviar();
      } finally {
        this.#fimDoUltimoEnvioATerceiros = this.agora();
      }
    });
    this.#caudaDosEnviosATerceiros = minha.catch(() => undefined);
    return minha;
  }

  async #enviarAoLeadAgora(chave: string, texto: string, sala?: { sala: true; citar: Citacao } | { leitor: true; citar: Citacao } | { proposta: true }, automatico = false): Promise<{ id: string }> {
    const { banco } = await this.nucleo();
    if (!banco.roboLigado()) throw new Error("o robô está desligado.");
    if (!banco.envioLigado()) throw new Error("o envio de respostas está desligado (wa_envio liga, com o sim do dono no formulário do app).");
    if (sala && "proposta" in sala) {
      // Conversa individual qualquer (menos "nunca ler", conferido abaixo) ou grupo que continua escolhido.
      if (ehGrupo(chave) && !banco.grupoPermitido(chave)) throw new Error("o grupo deixou de estar entre os escolhidos para leitura.");
      if (!ehGrupo(chave) && !ehIndividual(chave)) throw new Error("só conversa individual ou grupo escolhido recebe mensagem proposta.");
    } else if (sala && "leitor" in sala) {
      if (!banco.grupoPermitido(chave)) throw new Error("o grupo deixou de estar entre os escolhidos para leitura.");
      if ((banco.atendenteDoRobo().salas ?? []).some((x) => x.grupo === chave)) throw new Error("o grupo virou sala de pedidos: o leitor não responde nele.");
    } else if (sala) {
      const s = (banco.atendenteDoRobo().salas ?? []).find((x) => x.grupo === chave);
      if (!s) throw new Error("a sala deixou de existir.");
      if (s.pausada) throw new Error("a sala está pausada (entrou alguém novo no grupo).");
      // Ninguém aprova a resposta da sala: com alerta de restrição da conta, nada sai sozinho.
      if (banco.alerta()?.tipo === "restricao") throw new Error("há um alerta de restrição da conta: nada sai sozinho.");
    } else if (!banco.atendenteDoRobo().conversas.some((c) => c.chave === chave)) {
      throw new Error("a conversa deixou de estar marcada para atender.");
    }
    if (banco.estaBloqueado(chave)) throw new Error("a conversa entrou na lista \"nunca ler\".");
    const t = this.exigirDono();
    if (t.estado().situacao !== "conectado") throw new Error("o WhatsApp não está conectado agora.");
    const limite = this.config.limiteDiario;
    // Revisão M1(d): o envio sem o "1" do dono (automático do atendente e sala) para quando restam 20% ou menos do limite do dia.
    if (automatico && restamPoucasRespostas(banco.enviosDoDia(this.agora()), limite)) throw new Error("restam poucas respostas no limite do dia (20% ou menos): nada sai sozinho.");
    banco.reservarEnvio(this.agora(), limite);
    const espera = this.#esperaDigitando ? this.#esperaDigitando() : esperaProporcionalMs(texto);
    // 0.26.0, revisão M1: o texto foi escrito pelo robô (atendente, sala, leitor de grupos ou proposta aprovada com o "1"), não pelo dono:
    // fica marcado como rascunho da IA sem edição, fora da medida do jeito, dos exemplos e das frases das fichas (a IA não aprende com ela mesma).
    const r = await t.responder(chave, texto, sala && "citar" in sala ? sala.citar : undefined, { esperaDigitandoMs: espera, rascunho: "sem_edicao" });
    return { id: r.id };
  }

  #diaDosEnvios = "";
  #enviadasHoje = 0;
  #contarEnvios(n: number): void {
    const hoje = new Date(this.agora()).toDateString();
    if (this.#diaDosEnvios !== hoje) {
      this.#diaDosEnvios = hoje;
      this.#enviadasHoje = 0;
    }
    this.#enviadasHoje += n;
  }

  /**
   * Começa o pareamento (só depois do clique no cartão do wa_parear). Sem sessão pareada, sempre com credenciais novas:
   * um transporte novo (o anterior pode ter parado por pareamento vencido ou logout) e a sessão incompleta apagada.
   * Se já há um pareamento em andamento, só devolve o estado dele.
   */
  async iniciarPareamento(opcoes: { numero?: string } = {}): Promise<EstadoDaConexao> {
    if (this.#encerrado) throw new Error("O servidor está fechando.");
    this.exigirDono();
    const { sessao } = await this.nucleo();
    if (await sessao.pareada()) throw new Error("O WhatsApp já está pareado neste computador. Para trocar de número, use wa_desconectar antes.");
    const atual = this.#transporte?.estado();
    if (atual?.pareando && ["conectando", "aguardando_qr", "aguardando_codigo", "reconectando"].includes(atual.situacao)) return atual;
    await this.#transporte?.fechar();
    await sessao.limpar();
    this.#transporte = await this.#novoTransporte();
    await this.#transporte.iniciar({ parear: true, ...(opcoes.numero ? { numero: opcoes.numero } : {}) });
    return this.#transporte.estado();
  }

  /**
   * Espera o pareamento em andamento chegar ao primeiro QR (ou terminar), até `limiteMs`. Só olha: nunca começa um
   * pareamento. Relógio de verdade (não o temporizador do transporte): é o tempo que o modelo fica esperando.
   */
  async esperarQr(limiteMs: number = this.esperaDoQrMs): Promise<EstadoDaConexao | undefined> {
    const fim = Date.now() + limiteMs;
    for (;;) {
      const e = this.#transporte?.estado();
      const andando = e !== undefined && ["conectando", "reconectando", "desligado"].includes(e.situacao) && !e.qr_lido;
      if (!andando || this.#encerrado || Date.now() >= fim) return e;
      await new Promise((pronto) => setTimeout(pronto, Math.min(100, Math.max(1, fim - Date.now()))));
    }
  }

  /** Fecha a conexão e solta o lock. Chamado quando o Claude Desktop fecha o servidor. */
  async encerrar(): Promise<void> {
    if (this.#encerrado) return;
    this.#encerrado = true;
    if (this.#retentativa) clearInterval(this.#retentativa);
    (this.#temporizador ?? RELOGIO_REAL).clearTimeout(this.#religar);
    this.historicoEmLote.encerrar();
    this.tarefas.encerrar();
    this.agendaAutomatica.encerrar();
    this.robo.encerrar();
    this.agendas.encerrar();
    this.avisos.encerrar();
    this.atendente.encerrar();
    this.sala.encerrar();
    this.leitor.encerrar();
    this.fichas.encerrar();
    try {
      await this.#canal?.fechar();
      this.#canal = null;
      await this.#transporte?.fechar();
      await this.fila.liberar();
    } finally {
      this.busca.fechar();
      this.triagem.esvaziar();
      this.jeito.esvaziar();
      this.lock.liberar();
    }
  }
}
