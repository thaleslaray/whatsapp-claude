// 0.22.0, ticket 05: os avisos proativos do robô. A cada 15 min a cópia DONA olha, sem modelo, se há gatilho; só quando há,
// o turno do robô (tipo "aviso") redige e o aviso vai ao dono, na conversa dele com ele mesmo. Tudo cifrado no banco
// (avisos.enc: só jids, ids e horas; nenhum texto de conversa).
//
// Gatilhos (todos conferidos aqui, por código):
// - lida_sem_resposta: a última mensagem da conversa é minha, foi lida há mais de X h (padrão 24, campo da extensão), sem
//   resposta nem reação, numa conversa que o dono marcou para cobrar;
// - compromisso: compromisso aberto da memória com prazo hoje ou vencido (até 7 dias);
// - ligacao_perdida: ligação perdida (nas últimas 24 h) de contato com conversa nos últimos 30 dias;
// - restricao: o alerta de restrição da conta (ignora silêncio, limite e pausa; avisa uma vez por alerta).
// Freios: horas de silêncio (o gatilho fica GUARDADO e sai junto, num aviso só, quando o silêncio acaba), até N por dia (o
// aviso com vários gatilhos conta um), o mesmo assunto não repete em 24 h (vale para os guardados), pausa (com prazo ou
// não) e tipos desligados. Aviso sem novidade (o marcador) não sai nem conta. Aviso não passa pela entrada da conversa: não conta no
// freio da conversa. O registro guarda só tipos, resultado e duração, nunca o conteúdo.

import type { Banco } from "./banco.ts";
import type { HorasDeSilencio } from "./config.ts";
import { ESPERA_DO_DESPERTAR_MS } from "./agendas-do-robo.ts";
import { fraseDoAlerta } from "./eventos.ts";
import { eSoMarcador, REGRA_DO_MARCADOR } from "./marcador.ts";
import { comecoDoDia, dataDoDia, diasDeCalendario, situacaoDoPrazo } from "./memoria.ts";
import type { LeitorDeGrupos } from "./leitor.ts";
import type { GeradorDeFichas } from "./fichas-do-robo.ts";
import type { PedidoDeTurno, ResultadoDoTurno } from "./robo.ts";
import type { Temporizador } from "./transporte.ts";

export const INTERVALO_DOS_AVISOS_MS = 15 * 60_000;
const HORA_MS = 3_600_000;
/** O mesmo assunto não repete antes disto. */
export const REPETICAO_DO_ASSUNTO_MS = 24 * HORA_MS;
/** A ligação perdida só vira aviso nas primeiras horas depois dela. */
export const JANELA_DA_LIGACAO_MS = 24 * HORA_MS;
export const DIAS_DE_CONVERSA_PARA_LIGACAO = 30;
export const DIAS_DE_COMPROMISSO_VENCIDO = 7;
export const MAXIMO_DE_HORAS_DA_PAUSA = 720;
/** O mesmo aviso de "lida sem resposta" para depois de tantas vezes (revisão P9): o dono já sabe. */
export const MAXIMO_DE_REPETICOES_DA_COBRANCA = 3;

export const TIPOS_DE_AVISO = ["lida_sem_resposta", "compromisso", "ligacao_perdida"] as const;
export type TipoDeAviso = (typeof TIPOS_DE_AVISO)[number];
export type TipoDeGatilho = TipoDeAviso | "restricao";

export interface Gatilho {
  tipo: TipoDeGatilho;
  /** O assunto (para não repetir): estável enquanto o motivo é o mesmo. */
  chave: string;
  /** A conversa (jid; nunca sai para o modelo). */
  conversa?: string;
  /** Quando o motivo aconteceu (lida_em, prazo, hora da ligação, hora do alerta). */
  em: number;
  /** O id do compromisso. */
  ref?: string;
}

export interface Guardado {
  tipo: TipoDeGatilho;
  chave: string;
  conversa?: string;
  em: number;
  ref?: string;
  guardado_em: number;
}

export interface DadosDosAvisos {
  /** Avisos pausados: sem `ate`, até o dono retomar. */
  pausa?: { ate?: number };
  tipos_desligados: TipoDeAviso[];
  /** As conversas (jid) marcadas para cobrar resposta. */
  cobrar: string[];
  /** O dia (AAAA-MM-DD local) da contagem e quantos avisos saíram nele. */
  dia?: string;
  enviados?: number;
  guardados: Guardado[];
  /** Assunto -> quando foi avisado, tentado ou achado sem novidade (ms). */
  vistos: Record<string, number>;
  /** O `em` do último alerta de restrição que já foi avisado. */
  restricao_avisada_em?: number;
  /** Quantas vezes cada aviso de "lida sem resposta" já saiu (assunto -> vezes). Some quando o gatilho acaba. */
  repeticoes?: Record<string, number>;
}

export const avisosVazios = (): DadosDosAvisos => ({ tipos_desligados: [], cobrar: [], guardados: [], vistos: {} });

export interface ConfigDosAvisos {
  silencio: HorasDeSilencio | null;
  limite: number;
  horasParaCobrar: number;
}

// ---------- silêncio, pausa, contagem ----------

/** A hora local está nas horas de silêncio? `inicio` vale, `fim` não (22-8: das 22h00 às 7h59). */
export function estaNoSilencio(agora: number, silencio: HorasDeSilencio | null): boolean {
  if (!silencio) return false;
  const h = new Date(agora).getHours();
  return silencio.inicio < silencio.fim ? h >= silencio.inicio && h < silencio.fim : h >= silencio.inicio || h < silencio.fim;
}

export function fraseDoSilencio(silencio: HorasDeSilencio | null): string {
  return silencio ? `${silencio.inicio}h às ${silencio.fim}h` : "nenhuma";
}

export const pausaAtiva = (d: DadosDosAvisos, agora: number): boolean => d.pausa !== undefined && (d.pausa.ate === undefined || d.pausa.ate > agora);

export const avisosDeHoje = (d: DadosDosAvisos, agora: number): number => (d.dia === dataDoDia(agora) ? (d.enviados ?? 0) : 0);

// ---------- preferências (o que o dono e o robô podem mudar; sem formulário: só diminuem o que o robô faz) ----------

export function pausarAvisos(banco: Banco, o: { ate?: number }): void {
  banco.mudarAvisosDoRobo((d) => {
    d.pausa = o.ate !== undefined ? { ate: o.ate } : {};
  });
}

/** Devolve se havia pausa. */
export function retomarAvisos(banco: Banco): boolean {
  return banco.mudarAvisosDoRobo((d) => {
    const havia = d.pausa !== undefined;
    delete d.pausa;
    return havia;
  });
}

export function definirTipoDeAviso(banco: Banco, tipo: TipoDeAviso, ligado: boolean): void {
  banco.mudarAvisosDoRobo((d) => {
    const sem = d.tipos_desligados.filter((t) => t !== tipo);
    d.tipos_desligados = ligado ? sem : [...sem, tipo];
    // O que ficou guardado desse tipo sai (desligar vale também para o que já está esperando).
    if (!ligado) d.guardados = d.guardados.filter((g) => g.tipo !== tipo);
  });
}

/** A chave da conversa (o número, quando o LID já é conhecido): o que fica guardado em `cobrar`. */
export function conversaParaCobrar(banco: Banco, jid: string): string {
  return banco.chaveDaConversa(jid);
}

export function marcarParaCobrar(banco: Banco, jid: string): boolean {
  const chave = conversaParaCobrar(banco, jid);
  return banco.mudarAvisosDoRobo((d) => {
    if (d.cobrar.includes(chave)) return false;
    d.cobrar.push(chave);
    return true;
  });
}

export function desmarcarParaCobrar(banco: Banco, jid: string): boolean {
  const chave = conversaParaCobrar(banco, jid);
  return banco.mudarAvisosDoRobo((d) => {
    const antes = d.cobrar.length;
    d.cobrar = d.cobrar.filter((x) => x !== chave && banco.chaveDaConversa(x) !== chave);
    d.guardados = d.guardados.filter((g) => g.tipo !== "lida_sem_resposta" || g.conversa === undefined || banco.chaveDaConversa(g.conversa) !== chave);
    return d.cobrar.length < antes;
  });
}

/** As conversas marcadas que ainda existem (a marca de conversa apagada ou bloqueada não conta). */
export function conversasParaCobrar(banco: Banco): string[] {
  const vistas = new Set<string>();
  for (const j of banco.avisosDoRobo().cobrar) {
    const chave = banco.chaveDaConversa(j);
    if (banco.entrada(chave) !== undefined) vistas.add(chave);
  }
  return [...vistas];
}

const AAAA_MM_DD = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/;

/** "AAAA-MM-DD" (começo do dia) ou "AAAA-MM-DDTHH:MM", no relógio deste computador, no futuro e em até 30 dias. Lança com a frase. */
export function lerAte(texto: string, agora: number): number {
  const p = AAAA_MM_DD.exec(texto.trim());
  const erro = new Error('O prazo da pausa precisa ser "AAAA-MM-DD" (começo desse dia) ou "AAAA-MM-DDTHH:MM", no relógio do computador (a ferramenta mostra a data e hora de agora). Ou use `horas`.');
  if (!p) throw erro;
  const [a, mes, d, h, mi] = [Number(p[1]), Number(p[2]), Number(p[3]), Number(p[4] ?? 0), Number(p[5] ?? 0)];
  const data = new Date(a, mes - 1, d, h, mi);
  if (data.getFullYear() !== a || data.getMonth() !== mes - 1 || data.getDate() !== d || h > 23 || mi > 59) throw erro;
  const ms = data.getTime();
  if (ms <= agora) throw new Error(`"${texto}" já passou. Escolha um prazo no futuro (agora são ${dataLocal(agora)}).`);
  if (ms - agora > MAXIMO_DE_HORAS_DA_PAUSA * HORA_MS) throw new Error(`A pausa vai até ${MAXIMO_DE_HORAS_DA_PAUSA / 24} dias; para mais que isso, pause sem prazo e retome depois.`);
  return ms;
}

/** "AAAA-MM-DDTHH:MM" no relógio local. */
export function dataLocal(ms: number): string {
  const d = new Date(ms);
  return `${dataDoDia(ms)}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// ---------- detecção (sem modelo) ----------

/**
 * Tudo o que pede aviso agora (menos o que o dono desligou), sem olhar o que já foi avisado. A restrição vem à parte:
 * nunca é desligada. Pura sobre o banco: nada é gravado.
 */
export function detectarGatilhos(banco: Banco, agora: number, cfg: Pick<ConfigDosAvisos, "horasParaCobrar">, dados: DadosDosAvisos): Gatilho[] {
  const achados: Gatilho[] = [];
  const ligado = (t: TipoDeAviso) => !dados.tipos_desligados.includes(t);

  if (ligado("lida_sem_resposta")) {
    for (const jid of conversasParaCobrar(banco)) {
      const ultima = banco.lerMensagens(jid).at(-1);
      const lida = ultima?.leitura?.lida_em;
      if (!ultima || !ultima.de_mim || ultima.apagada_para_todos !== undefined || lida === undefined) continue;
      if ((ultima.reacoes ?? []).some((r) => !r.de_mim)) continue; // a pessoa reagiu: respondeu à sua maneira
      if (agora - lida < cfg.horasParaCobrar * HORA_MS) continue;
      achados.push({ tipo: "lida_sem_resposta", chave: `lida:${jid}:${ultima.id}`, conversa: jid, em: lida });
    }
  }

  if (ligado("compromisso")) {
    const hoje = comecoDoDia(agora);
    for (const c of banco.compromissos()) {
      if (c.estado !== "aberto" || c.prazo === undefined || c.prazo > hoje) continue;
      if (diasDeCalendario(c.prazo, agora) > DIAS_DE_COMPROMISSO_VENCIDO) continue;
      achados.push({ tipo: "compromisso", chave: `comp:${c.id}`, conversa: c.conversa, em: c.prazo, ref: c.id });
    }
  }

  const ligadoEm = banco.roboLigadoEm();
  if (ligado("ligacao_perdida") && ligadoEm !== undefined) {
    const corte = agora - DIAS_DE_CONVERSA_PARA_LIGACAO * 24 * HORA_MS;
    for (const e of banco.listarConversas()) {
      if (e.grupo || e.ultima_ts < corte) continue;
      for (const ev of banco.lerEventos(e.jid)) {
        if (ev.tipo !== "ligacao" || ev.situacao !== "perdida" || ev.em_grupo) continue;
        if (ev.ts < ligadoEm || agora - ev.ts > JANELA_DA_LIGACAO_MS) continue;
        achados.push({ tipo: "ligacao_perdida", chave: `lig:${e.jid}:${ev.id}`, conversa: e.jid, em: ev.ts });
      }
    }
  }
  return achados;
}

/** O alerta de restrição que ainda não foi avisado. */
export function gatilhoDeRestricao(banco: Banco, dados: DadosDosAvisos): Gatilho | undefined {
  const a = banco.alerta();
  if (!a || a.tipo !== "restricao" || a.em === dados.restricao_avisada_em) return undefined;
  return { tipo: "restricao", chave: `restricao:${a.em}`, em: a.em };
}

const umaLinha = (s: string | undefined, max = 60): string => (s ?? "").replace(/\s+/gu, " ").trim().slice(0, max);

/** Os gatilhos como o turno os recebe (dado, não ordem; nunca o número nem o texto das mensagens). */
export function descreverGatilhos(banco: Banco, gatilhos: readonly Gatilho[], agora: number): string {
  return gatilhos
    .map((g) => {
      if (g.tipo === "restricao") {
        const a = banco.alerta();
        return `- tipo: restricao | ${a ? fraseDoAlerta(a) : "o WhatsApp restringiu o número"}`;
      }
      const onde = g.conversa ? `conversa: ${umaLinha(banco.nomeConhecido(g.conversa)) || "sem nome"} (id ${banco.idPublico(g.conversa)})` : "conversa: ?";
      if (g.tipo === "lida_sem_resposta") return `- tipo: lida_sem_resposta | ${onde} | a última mensagem do dono foi lida em ${dataLocal(g.em)} e a pessoa não respondeu`;
      if (g.tipo === "compromisso") return `- tipo: compromisso | ${onde} | id do compromisso: ${g.ref} (wa_memoria) | prazo ${dataDoDia(g.em)}: ${situacaoDoPrazo(g.em, agora)}`;
      return `- tipo: ligacao_perdida | ${onde} | ligação perdida em ${dataLocal(g.em)}`;
    })
    .join("\n");
}

export const INSTRUCAO_DO_AVISO =
  "Escreva UM aviso curto para o dono (formato do WhatsApp, em português), juntando os gatilhos listados no contexto. Antes de avisar, confira na conversa (wa_ler_conversa) ou na memória (wa_memoria) se o gatilho ainda vale (a pessoa pode ter respondido, o compromisso pode ter sido cumprido). Diga o que é, de quem e o que sugere fazer; não invente nada. Mande com wa_responder_ao_dono. Você não fala com ninguém além do dono.";

// ---------- estado (wa_estado e a ferramenta de preferências) ----------

export function estadoDosAvisos(banco: Banco, cfg: ConfigDosAvisos, agora: number): Record<string, unknown> {
  const d = banco.avisosDoRobo();
  return {
    hoje: avisosDeHoje(d, agora),
    limite_por_dia: cfg.limite,
    horas_de_silencio: fraseDoSilencio(cfg.silencio),
    em_silencio_agora: estaNoSilencio(agora, cfg.silencio),
    guardados_no_silencio: d.guardados.length,
    pausa: { ativa: pausaAtiva(d, agora), ate: pausaAtiva(d, agora) && d.pausa?.ate !== undefined ? new Date(d.pausa.ate).toISOString() : null },
    tipos_desligados: [...d.tipos_desligados],
    conversas_para_cobrar: conversasParaCobrar(banco).length,
    horas_para_cobrar: cfg.horasParaCobrar,
  };
}

// ---------- o vigia ----------

export interface OpcoesDosAvisos {
  intervaloMs?: number;
  esperaDoDespertarMs?: number;
}

export interface DependenciasDosAvisos {
  ehDono: () => boolean;
  ligado: () => Promise<boolean>;
  /** O WhatsApp está conectado agora? (sem conexão, o aviso não chegaria ao dono). */
  conectado: () => boolean;
  banco: () => Promise<Banco>;
  config: () => ConfigDosAvisos;
  /** 0.23.0, ticket 05: o leitor de grupos roda junto da verificação; seus rascunhos contam no limite do dia e respeitam silêncio e pausa. */
  leitor?: Pick<LeitorDeGrupos, "ler" | "entregarProxima">;
  /** 0.26.0, ticket 02: as fichas de jeito, depois do leitor de grupos (o gerador confere pasta, silêncio, teto e fila). */
  fichas?: Pick<GeradorDeFichas, "passada">;
  rodar: (pedido: PedidoDeTurno) => Promise<ResultadoDoTurno>;
  enviarAoDono: (texto: string) => Promise<unknown>;
  registrar: (evento: Record<string, unknown>) => void;
  agora: () => number;
  temporizador: Pick<Temporizador, "setTimeout" | "clearTimeout">;
  opcoes?: OpcoesDosAvisos;
}

/** `adiado`: o turno nem rodou (fila cheia, "pare", robô desligado): o assunto não fica "visto" e tenta na verificação seguinte. */
type ResultadoDoAviso = "enviado" | "nada_novo" | "nao_enviada" | "falha" | "adiado";
/** Motivos de turno que não são falha do modelo (revisão M4): o aviso não saiu, mas o assunto continua valendo. */
const RECUSAS_PASSAGEIRAS = new Set<string>(["fila_cheia", "interrompido", "robo_desligado", "nao_e_dono", "claude_nao_encontrado", "node_nao_encontrado"]);

export class VigiaDeAvisos {
  readonly #d: DependenciasDosAvisos;
  readonly #intervalo: number;
  readonly #espera: number;
  readonly #pendentes = new Set<Promise<unknown>>();
  #timer: { unref?(): unknown } | undefined;
  #ligadoNoRelogio = false;
  #encerrado = false;
  #verificando = false;
  /** Revisão P5: uma passada do leitor de grupos em andamento (não segura os avisos da verificação seguinte). */
  #lendoGrupos = false;
  #ultimaVerificacao: number | undefined;
  #esperaAte: number | undefined;

  constructor(dependencias: DependenciasDosAvisos) {
    this.#d = dependencias;
    this.#intervalo = dependencias.opcoes?.intervaloMs ?? INTERVALO_DOS_AVISOS_MS;
    this.#espera = dependencias.opcoes?.esperaDoDespertarMs ?? ESPERA_DO_DESPERTAR_MS;
  }

  /** Arma o relógio (só a cópia dona chama). Abrir o servidor conta como acordar: espera 90 s antes de olhar. */
  iniciar(): void {
    if (this.#ligadoNoRelogio || this.#encerrado) return;
    this.#ligadoNoRelogio = true;
    const agora = this.#d.agora();
    this.#ultimaVerificacao = agora;
    this.#esperaAte = agora + this.#espera;
    this.#armar();
  }

  encerrar(): void {
    this.#encerrado = true;
    if (this.#timer) this.#d.temporizador.clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** Espera as verificações em andamento (os testes esperam por elas). */
  async ocioso(): Promise<void> {
    while (this.#pendentes.size > 0) await Promise.all([...this.#pendentes]);
  }

  #armar(): void {
    if (this.#encerrado) return;
    this.#timer = this.#d.temporizador.setTimeout(() => {
      this.#armar();
      const v = this.verificar().catch(() => this.#d.registrar({ evento: "robo_erro", etapa: "avisos" }));
      const seguido = v.finally(() => this.#pendentes.delete(seguido));
      this.#pendentes.add(seguido);
    }, this.#intervalo);
    this.#timer.unref?.();
  }

  /** Uma verificação (a cada 15 min). Nunca lança. */
  async verificar(): Promise<void> {
    if (this.#verificando || this.#encerrado) return;
    this.#verificando = true;
    let banco: Banco | undefined;
    try {
      const agora = this.#d.agora();
      // O relógio ficou parado bem mais que o intervalo: o Mac dormiu. Espera a rede e o WhatsApp voltarem.
      if (this.#ultimaVerificacao !== undefined && agora - this.#ultimaVerificacao > 3 * this.#intervalo) this.#esperaAte = agora + this.#espera;
      this.#ultimaVerificacao = agora;
      if (this.#esperaAte !== undefined && agora < this.#esperaAte) return;
      if (!this.#d.ehDono() || !(await this.#d.ligado()) || !this.#d.conectado()) return;
      banco = await this.#d.banco();
      await this.#olhar(banco, agora);
    } finally {
      this.#verificando = false;
    }
    // Revisão P5: o leitor roda DEPOIS dos avisos e fora da trava deles: o aviso de restrição e os comuns da verificação seguinte não
    // esperam por ele. Se uma passada do leitor ainda está rodando, esta verificação fez só os avisos.
    if (banco && !this.#lendoGrupos && !this.#encerrado) {
      this.#lendoGrupos = true;
      try {
        await this.#olharGrupos(banco);
        // 0.26.0, ticket 02: depois do leitor, as fichas de jeito (nunca lança).
        if (!this.#encerrado) await this.#d.fichas?.passada(banco);
      } finally {
        this.#lendoGrupos = false;
      }
    }
  }

  async #olhar(banco: Banco, agora: number): Promise<void> {
    const cfg = this.#d.config();
    // Limpeza: pausa que acabou, assuntos antigos e marcas de conversa que não existe mais.
    banco.mudarAvisosDoRobo((d) => {
      if (d.pausa?.ate !== undefined && d.pausa.ate <= agora) delete d.pausa;
      for (const [k, em] of Object.entries(d.vistos)) if (agora - em >= 2 * REPETICAO_DO_ASSUNTO_MS) delete d.vistos[k];
      d.cobrar = d.cobrar.filter((j) => banco.entrada(banco.chaveDaConversa(j)) !== undefined);
    });
    let dados = banco.avisosDoRobo();

    // A restrição da conta: sempre, na hora, no silêncio, fora do limite e com os avisos pausados.
    const restricao = gatilhoDeRestricao(banco, dados);
    if (restricao) await this.#avisar(banco, [restricao], agora);

    dados = banco.avisosDoRobo();
    if (pausaAtiva(dados, agora)) return;
    const todos = detectarGatilhos(banco, agora, cfg, dados);
    // Contagem de repetições só dos gatilhos que ainda existem.
    if (dados.repeticoes && Object.keys(dados.repeticoes).some((k) => !todos.some((g) => g.chave === k))) {
      banco.mudarAvisosDoRobo((d) => {
        for (const k of Object.keys(d.repeticoes ?? {})) if (!todos.some((g) => g.chave === k)) delete d.repeticoes![k];
      });
      dados = banco.avisosDoRobo();
    }
    const novos = todos.filter((g) => {
      if (g.tipo === "lida_sem_resposta" && (dados.repeticoes?.[g.chave] ?? 0) >= MAXIMO_DE_REPETICOES_DA_COBRANCA) return false;
      const visto = dados.vistos[g.chave];
      return visto === undefined || agora - visto >= REPETICAO_DO_ASSUNTO_MS;
    });
    const noSilencio = estaNoSilencio(agora, cfg.silencio);

    if (noSilencio) {
      // Guarda, não descarta: sai junto quando o silêncio acabar. Só vale o que ainda é gatilho (o resto se resolveu).
      const guardou = banco.mudarAvisosDoRobo((d) => {
        const ainda = new Set(novos.map((g) => g.chave));
        d.guardados = d.guardados.filter((g) => ainda.has(g.chave));
        let n = 0;
        for (const g of novos) {
          if (d.guardados.some((x) => x.chave === g.chave)) continue;
          d.guardados.push({ ...g, guardado_em: agora });
          n++;
        }
        return n;
      });
      if (guardou > 0) this.#d.registrar({ evento: "aviso_guardado", tipo: "aviso", gatilhos: guardou });
      return;
    }

    // Fora do silêncio: `novos` já traz os guardados que ainda valem (o gatilho continua de pé) e tira os avisados há menos
    // de 24 h; os que se resolveram saem da lista.
    if (novos.length === 0) {
      if (dados.guardados.length > 0) banco.mudarAvisosDoRobo((d) => void (d.guardados = []));
      return;
    }
    if (avisosDeHoje(dados, agora) >= cfg.limite) return; // o limite do dia: o que sobrou espera (o gatilho continua valendo amanhã)
    await this.#avisar(banco, novos, agora);
  }

  /**
   * 0.23.0, ticket 05: o leitor de grupos, depois dos avisos comuns (que têm a vez no limite do dia). Lê o que chegou nos grupos
   * (compromissos, sem incomodar o dono) e entrega os rascunhos que esperam: um por vez, só fora do silêncio, com os avisos ativos e
   * abaixo do limite do dia; cada um entregue conta um no limite (o mesmo dos avisos). Nunca lança.
   */
  async #olharGrupos(banco: Banco): Promise<void> {
    const leitor = this.#d.leitor;
    if (!leitor || this.#encerrado) return;
    try {
      await leitor.ler(banco, this.#d.agora());
      for (;;) {
        const agora = this.#d.agora();
        const cfg = this.#d.config();
        const dados = banco.avisosDoRobo();
        if (this.#encerrado || estaNoSilencio(agora, cfg.silencio) || pausaAtiva(dados, agora) || avisosDeHoje(dados, agora) >= cfg.limite) return;
        if ((await leitor.entregarProxima(banco)) !== "entregue") return;
        banco.mudarAvisosDoRobo((d) => {
          const hoje = dataDoDia(agora);
          d.enviados = (d.dia === hoje ? (d.enviados ?? 0) : 0) + 1;
          d.dia = hoje;
        });
      }
    } catch {
      this.#d.registrar({ evento: "robo_erro", etapa: "leitor" });
    }
  }

  /** Um aviso: o turno redige, o resultado vai ao dono. Registra e marca os assuntos como vistos. */
  async #avisar(banco: Banco, gatilhos: readonly Gatilho[], agora: number): Promise<void> {
    const ehRestricao = gatilhos.length === 1 && gatilhos[0]!.tipo === "restricao";
    const tipos = [...new Set(gatilhos.map((g) => g.tipo))];
    let resultado: ResultadoDoAviso = "falha";
    let duracao = 0;
    try {
      const contexto = `${descreverGatilhos(banco, gatilhos, agora)}\n\n${ehRestricao ? "Este aviso é sempre enviado (é sobre a conta): não use o marcador de \"sem novidade\"." : REGRA_DO_MARCADOR}`;
      const r = await this.#d.rodar({ tipo: "aviso", instrucao: INSTRUCAO_DO_AVISO, contexto });
      duracao = r.duracao_ms;
      if (!r.ok) resultado = RECUSAS_PASSAGEIRAS.has(r.motivo) ? "adiado" : "falha";
      else if (r.quieto) resultado = "nada_novo";
      else if (r.respostas_ao_dono > 0) resultado = "enviado";
      else if (r.texto.trim() === "" || eSoMarcador(r.texto)) resultado = "nada_novo";
      else {
        try {
          await this.#d.enviarAoDono(r.texto);
          resultado = "enviado";
        } catch {
          resultado = "nao_enviada";
        }
      }
    } catch {
      resultado = "falha";
    }
    // A restrição não pode depender do modelo: sem aviso redigido, vai a frase do próprio alerta.
    if (ehRestricao && resultado !== "enviado") {
      const a = banco.alerta();
      if (a) {
        try {
          await this.#d.enviarAoDono(fraseDoAlerta(a));
          resultado = "enviado";
        } catch {
          resultado = "nao_enviada";
        }
      }
    }
    if (resultado !== "nao_enviada" && resultado !== "adiado") {
      // Marca como visto (também o sem novidade e a falha: o mesmo assunto só volta em 24 h) e limpa os guardados.
      banco.mudarAvisosDoRobo((d) => {
        const chaves = new Set(gatilhos.map((g) => g.chave));
        for (const g of gatilhos) {
          if (g.tipo === "restricao") d.restricao_avisada_em = g.em;
          else d.vistos[g.chave] = agora;
          if (resultado === "enviado" && g.tipo === "lida_sem_resposta") {
            d.repeticoes ??= {};
            d.repeticoes[g.chave] = (d.repeticoes[g.chave] ?? 0) + 1;
          }
        }
        d.guardados = d.guardados.filter((g) => !chaves.has(g.chave));
        if (resultado === "enviado" && !ehRestricao) {
          const hoje = dataDoDia(agora);
          d.enviados = (d.dia === hoje ? (d.enviados ?? 0) : 0) + 1;
          d.dia = hoje;
        }
      });
    }
    this.#d.registrar({ evento: "aviso_execucao", tipo: "aviso", tipos, gatilhos: gatilhos.length, resultado, duracao_ms: duracao });
  }
}
