// 0.22.0, tickets 02 e 03: a conversa comigo mesmo. O porteiro decide, para cada mensagem ao vivo, se ela dispara um turno do
// robô. Só dispara o que o DONO escreveu, NA CONVERSA COM ELE MESMO (por número ou por LID), DEPOIS de o robô ser ligado,
// e que não é eco de mensagem nossa. Tudo o mais é recusado com um motivo, que vai para o registro sem conteúdo, no
// máximo uma vez por minuto por motivo.
//
// Enquanto o turno roda: 👀 na mensagem do dono; no fim a reação vira ✅ (deu certo) ou ❌ (prazo, erro, limite da
// assinatura, "pare"): uma reação substitui a outra na mesma mensagem. A resposta vai sem formulário (destino é o dono) e sem
// "digitando". O texto final do turno só é mandado se o modelo não chamou wa_responder_ao_dono.
//
// Ticket 03: textos do dono com menos de 1,5 s entre si (sem citação) viram um turno só; o freio pausa o robô de conversa
// por 10 min depois de 15 turnos em 10 min ou 60 em 1 h (um aviso por pausa); "pare" sempre passa.

import { eNaoPergunteMais, FRASE_DO_NAO_PERGUNTE_MAIS } from "./agendas-do-robo.ts";
import { ePedidoDaListaDeRascunhos } from "./atendente.ts";
import type { MensagemGuardada } from "./banco.ts";
import type { PedidoDeTurno, ResultadoDoTurno } from "./robo.ts";
import type { MensagemObservada, Temporizador } from "./transporte.ts";

export type MotivoDaRecusa = "eco_do_robo" | "nao_e_a_conversa_comigo_mesmo" | "robo_desligado" | "antes_de_ligar" | "fila_cheia" | "so_texto" | "freio";

export const EMOJI_PENSANDO = "👀";
export const EMOJI_DEU_CERTO = "✅";
export const EMOJI_NAO_DEU_CERTO = "❌";
/** Mensagens de texto com menos que isto entre si viram um turno só. */
export const JANELA_DE_JUNCAO_MS = 1_500;
/** Freio: mais que isto de turnos da conversa nesta janela pausa o robô de conversa. */
export const TURNOS_EM_10_MIN = 15;
export const JANELA_CURTA_DO_FREIO_MS = 10 * 60_000;
export const TURNOS_EM_1_HORA = 60;
export const JANELA_LONGA_DO_FREIO_MS = 60 * 60_000;
export const PAUSA_DO_FREIO_MS = 10 * 60_000;

/** Os números da conversa, injetáveis nos testes (relógio falso: nada dorme de verdade). */
export interface OpcoesDaConversa {
  /** 0 desliga a junção: cada mensagem vira um turno na hora. */
  janelaMs?: number;
  turnosEm10Min?: number;
  turnosEm1Hora?: number;
  janelaCurtaMs?: number;
  janelaLongaMs?: number;
  pausaMs?: number;
  temporizador?: Pick<Temporizador, "setTimeout" | "clearTimeout">;
}

/** "pare" ou "parar", sozinho, sem diferenciar maiúsculas, com ou sem pontuação no fim. */
export function ePedidoDeParar(texto: string): boolean {
  return /^(pare|parar)$/.test(texto.trim().toLowerCase().replace(/[\s.!?…]+$/u, ""));
}
/** "nova conversa", sozinho, sem diferenciar maiúsculas, com ou sem pontuação no fim (0.24.0, ticket 03). */
export function ePedidoDeNovaConversa(texto: string): boolean {
  return /^nova\s+conversa$/.test(texto.trim().toLowerCase().replace(/[\s.!?…]+$/u, ""));
}
/** O que o dono lê ao mandar "nova conversa". */
export const FRASE_DA_NOVA_CONVERSA = "Pronto, começamos uma conversa nova: não lembro do que falamos antes.";
/** O aviso (uma vez por turno) de que a mensagem do dono ficou esperando o turno em andamento. */
export const FRASE_DA_FILA = 'Recebi. Estou no meio de um pedido, então sua mensagem ficou na fila e eu trato assim que terminar. Escreva "pare" se quiser interromper.';
/** Quantas mensagens da conversa vão ao turno como contexto. */
export const MENSAGENS_DE_CONTEXTO = 12;
const TAMANHO_POR_MENSAGEM = 1_000;
const UM_MINUTO_MS = 60_000;
const MAXIMO_DE_IDS_VISTOS = 500;

export interface DependenciasDoPorteiro {
  ehDono: () => boolean;
  /** Quando o robô foi ligado (ms), ou undefined se está desligado. */
  ligadoEm: () => Promise<number | undefined>;
  filaCheia: () => boolean;
  rodar: (pedido: PedidoDeTurno) => Promise<ResultadoDoTurno>;
  /** Mensagens guardadas da conversa (a chave que o transporte deu). */
  mensagensDa: (chave: string) => Promise<MensagemGuardada[]>;
  /** O id é de uma resposta nossa (robô ou Claude)? Só para rotular o contexto. */
  foiEnviadaPorNos: (id: string) => boolean;
  /** Reage (emoji vazio tira). Falha aqui nunca derruba o turno. */
  reagir: (jid: string, id: string, emoji: string) => Promise<void>;
  /** Manda ao dono, na conversa dele com ele mesmo. */
  /** `fala`: é a fala do robô da conversa (resposta do modelo), não um aviso do servidor. */
  enviarAoDono: (texto: string, o?: { fala?: boolean }) => Promise<unknown>;
  registrar: (evento: Record<string, unknown>) => void;
  agora: () => number;
  /** "pare": encerra o turno em andamento e esvazia a fila do motor. */
  interromper: () => void;
  /** 0.22.0, ticket 04: o dono escreveu na conversa (qualquer mensagem que o porteiro aceita): sinal de vida da guarda de ausência. */
  aoSinalDoDono?: () => void;
  /** "não pergunte mais", sozinho na mensagem: desliga a guarda de ausência (não vai ao modelo). */
  aoNaoPerguntarMais?: () => void;
  /**
   * 0.23.0: o dono escreveu na conversa: é resposta a um rascunho do atendente ("1", "2" ou texto de mudança, citando-o ou sem
   * citação quando é o último aberto)? true = o atendente tratou, e o porteiro NÃO vai ao modelo (nem conta no freio).
   */
  aprovarRascunho?: (m: { texto: string; citacao_id?: string; id: string; chave: string }) => Promise<boolean>;
  /** 0.25.1, ticket 05: "rascunhos" (sem citação): lista os rascunhos abertos ao dono. Não vai ao modelo nem envia nada a ninguém. */
  listarRascunhos?: () => Promise<void>;
  /** 0.24.0, ticket 03: o dono escreveu (qualquer mensagem aceita): confere as 12 h da sessão contínua. */
  aoMensagemDoDono?: () => Promise<void>;
  /** 0.24.0, ticket 03: "nova conversa": esquece a sessão contínua. */
  novaConversa?: () => Promise<void>;
  /** 0.24.0, ticket 03: há um turno em andamento no motor (de qualquer tipo)? */
  ocupado?: () => boolean;
  /**
   * 0.25.0, ticket 04: as mensagens que vão abrir este turno são a resposta "1"/"sim" à pergunta do porteiro (a última fala do robô)?
   * true = o turno roda com o porteiro apagado (só ele). Consome a pergunta: chamada uma vez por turno, a resposta só vale uma vez.
   */
  liberarPorteiro?: (mensagens: ReadonlyArray<{ texto: string; citacao_id?: string }>) => boolean;
  /** 0.25.0, ticket 04: o turno barrou alguma ação e terminou falando com o dono: a última fala do robô é a pergunta do porteiro. */
  marcarPerguntaDoPorteiro?: () => void;
  opcoes?: OpcoesDaConversa;
}

interface Lote {
  mensagens: Array<MensagemObservada & { chave: string; texto: string }>;
  timer: { unref?(): unknown } | undefined;
  pronto: Promise<void>;
  resolver: () => void;
  geracao: number;
}

export class PorteiroDoDono {
  readonly #d: DependenciasDoPorteiro;
  readonly #ultimaRecusa = new Map<MotivoDaRecusa, number>();
  readonly #vistas = new Set<string>();
  readonly #o: Required<Omit<OpcoesDaConversa, "temporizador">> & { temporizador: Pick<Temporizador, "setTimeout" | "clearTimeout"> };
  #lote: Lote | undefined;
  /** Sobe a cada "pare": o turno que nasceu antes dele e ainda não começou é descartado (revisão M2). */
  #geracao = 0;
  /** Quando cada turno da conversa começou (só os da conversa comigo mesmo: agenda e aviso não passam por aqui). */
  #turnos: number[] = [];
  #pausadoAte: number | undefined;
  /** 0.24.0, ticket 03: um turno da conversa deste porteiro está em andamento; o que o dono mandar espera aqui (juntando) até ele acabar. */
  #emTurno = false;
  #espera: { mensagens: Array<MensagemObservada & { chave: string; texto: string }>; resolvers: Array<() => void> } | undefined;
  /** O aviso de "ficou na fila" já saiu neste turno. */
  #avisouDaFila = false;
  /** Depois de "nova conversa", o contexto das mensagens de antes não vai à sessão nova. */
  #semContexto = false;

  constructor(dependencias: DependenciasDoPorteiro) {
    this.#d = dependencias;
    const o = dependencias.opcoes ?? {};
    this.#o = {
      janelaMs: o.janelaMs ?? JANELA_DE_JUNCAO_MS,
      turnosEm10Min: o.turnosEm10Min ?? TURNOS_EM_10_MIN,
      turnosEm1Hora: o.turnosEm1Hora ?? TURNOS_EM_1_HORA,
      janelaCurtaMs: o.janelaCurtaMs ?? JANELA_CURTA_DO_FREIO_MS,
      janelaLongaMs: o.janelaLongaMs ?? JANELA_LONGA_DO_FREIO_MS,
      pausaMs: o.pausaMs ?? PAUSA_DO_FREIO_MS,
      temporizador: o.temporizador ?? { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (x) => clearTimeout(x as ReturnType<typeof setTimeout>) },
    };
  }

  /** Até quando o robô de conversa está pausado pelo freio (ms), ou undefined sem pausa. */
  get freioAte(): number | undefined {
    if (this.#pausadoAte !== undefined && this.#d.agora() >= this.#pausadoAte) this.#pausadoAte = undefined;
    return this.#pausadoAte;
  }

  /**
   * Vê uma mensagem ao vivo. Devolve a promessa do turno (para os testes esperarem), ou undefined se não disparou.
   * Nunca lança.
   */
  ver(m: MensagemObservada): Promise<void> | undefined {
    if (!this.#d.ehDono()) return undefined;
    if (m.eco) return void this.#recusar("eco_do_robo");
    if (!m.na_conversa_comigo || !m.de_mim || m.chave === undefined) return void this.#recusar("nao_e_a_conversa_comigo_mesmo");
    if (this.#vistas.has(m.id)) return undefined; // a mesma mensagem chegando de novo (notify e append)
    if (m.texto === undefined) {
      this.#fecharLote(); // o que não é texto não junta: o que veio antes segue sozinho
      this.#recusar("so_texto");
      return this.#sinalSemTexto(m); // áudio ou foto do dono, com o robô ligado, também é sinal de vida (revisão P4)
    }
    this.#vistas.add(m.id);
    while (this.#vistas.size > MAXIMO_DE_IDS_VISTOS) this.#vistas.delete(this.#vistas.values().next().value!);
    return this.#aceitar(m as MensagemObservada & { chave: string; texto: string });
  }

  /** Mensagem do dono que não é texto: não dispara turno, mas com o robô ligado conta como sinal de vida da guarda. */
  async #sinalSemTexto(m: MensagemObservada): Promise<void> {
    try {
      const ligadoEm = await this.#d.ligadoEm();
      if (ligadoEm === undefined || m.ts < Math.floor(ligadoEm / 1000) * 1000) return;
      this.#d.aoSinalDoDono?.();
    } catch {
      this.#d.registrar({ evento: "robo_erro", etapa: "sinal_do_dono" });
    }
  }

  async #aceitar(m: MensagemObservada & { chave: string; texto: string }): Promise<void> {
    const geracao = this.#geracao;
    try {
      const ligadoEm = await this.#d.ligadoEm();
      if (ligadoEm === undefined) return this.#recusar("robo_desligado");
      // O horário da mensagem tem precisão de segundo: vale a mensagem do mesmo segundo em que o robô foi ligado.
      if (m.ts < Math.floor(ligadoEm / 1000) * 1000) return this.#recusar("antes_de_ligar");
      // Qualquer mensagem aceita do dono é sinal de vida para a guarda de ausência das agendas.
      try {
        this.#d.aoSinalDoDono?.();
      } catch {
        this.#d.registrar({ evento: "robo_erro", etapa: "sinal_do_dono" });
      }
      // 0.24.0, ticket 03: a mensagem do dono vale como sinal para as 12 h da sessão contínua (mesmo a que vai esperar na fila).
      await this.#d.aoMensagemDoDono?.();
      // "pare" e "nova conversa" passam sempre: antes do freio e da fila cheia, e não esperam o turno em andamento.
      if (ePedidoDeParar(m.texto)) return await this.#parar();
      if (ePedidoDeNovaConversa(m.texto)) return await this.#novaConversa();
      if (eNaoPergunteMais(m.texto)) return await this.#naoPerguntarMais();
      // 0.25.1, ticket 05: "rascunhos", sem citação, lista os abertos (não gasta turno).
      if (this.#d.listarRascunhos && !m.citacao_id && ePedidoDaListaDeRascunhos(m.texto)) return await this.#d.listarRascunhos();
      // Resposta a um rascunho do atendente: tratada antes do modelo. "1" e "2" não gastam turno.
      if (this.#d.aprovarRascunho && (await this.#d.aprovarRascunho({ texto: m.texto, id: m.id, chave: m.chave, ...(m.citacao_id ? { citacao_id: m.citacao_id } : {}) }))) return;
      if (this.freioAte !== undefined) return this.#recusar("freio");
      if (m.citacao || this.#o.janelaMs <= 0) {
        this.#fecharLote();
        return await this.#disparar([m], geracao);
      }
      return await this.#juntar(m);
    } catch {
      this.#d.registrar({ evento: "robo_erro", etapa: "conversa_comigo" });
    }
  }

  /** Põe a mensagem no lote aberto (ou abre um) e reabre a janela: o turno sai quando passa a janela sem mensagem nova. */
  #juntar(m: MensagemObservada & { chave: string; texto: string }): Promise<void> {
    let lote = this.#lote;
    if (lote) {
      lote.mensagens.push(m);
    } else {
      let resolver!: () => void;
      const pronto = new Promise<void>((r) => (resolver = r));
      lote = { mensagens: [m], timer: undefined, pronto, resolver, geracao: this.#geracao };
      this.#lote = lote;
    }
    if (lote.timer) this.#o.temporizador.clearTimeout(lote.timer);
    lote.timer = this.#o.temporizador.setTimeout(() => this.#fecharLote(), this.#o.janelaMs);
    lote.timer.unref?.();
    return lote.pronto;
  }

  /** Fecha o lote aberto agora e dispara o turno dele. */
  #fecharLote(): void {
    const lote = this.#lote;
    if (!lote) return;
    this.#lote = undefined;
    if (lote.timer) this.#o.temporizador.clearTimeout(lote.timer);
    void this.#disparar(lote.mensagens, lote.geracao).finally(lote.resolver);
  }

  /** Descarta o que espera (na janela de junção e na fila do turno em andamento) e encerra o turno em andamento. */
  #interromperTudo(): void {
    const lote = this.#lote;
    this.#lote = undefined;
    this.#geracao++;
    if (lote) {
      if (lote.timer) this.#o.temporizador.clearTimeout(lote.timer);
      lote.resolver();
    }
    const espera = this.#espera;
    this.#espera = undefined;
    for (const r of espera?.resolvers ?? []) r();
    this.#d.interromper();
  }

  /** "nova conversa": interrompe tudo, esquece a sessão e confirma em uma frase. Não vai ao modelo. */
  async #novaConversa(): Promise<void> {
    this.#interromperTudo();
    await this.#d.novaConversa?.();
    this.#semContexto = true;
    this.#d.registrar({ evento: "robo_nova_conversa" });
    try {
      await this.#d.enviarAoDono(FRASE_DA_NOVA_CONVERSA);
    } catch {
      this.#d.registrar({ evento: "robo_resposta", origem: "nova_conversa", erro: "nao_enviada" });
    }
  }

  /** "pare": descarta o que espera na janela, encerra o turno em andamento, esvazia a fila e responde. Não vai ao modelo. */
  async #parar(): Promise<void> {
    this.#interromperTudo();
    this.#d.registrar({ evento: "robo_pare" });
    try {
      await this.#d.enviarAoDono("Parei. Não tem mais nada em andamento.");
    } catch {
      this.#d.registrar({ evento: "robo_resposta", origem: "pare", erro: "nao_enviada" });
    }
  }

  /** "não pergunte mais": desliga a guarda de ausência e confirma. Não vai ao modelo. */
  async #naoPerguntarMais(): Promise<void> {
    this.#d.aoNaoPerguntarMais?.();
    this.#d.registrar({ evento: "agenda_guarda", acao: "desligada" });
    try {
      await this.#d.enviarAoDono(FRASE_DO_NAO_PERGUNTE_MAIS);
    } catch {
      this.#d.registrar({ evento: "robo_resposta", origem: "nao_pergunte_mais", erro: "nao_enviada" });
    }
  }

  /** O freio: este turno seria o que passa do limite? */
  #estourouOFreio(agora: number): boolean {
    this.#turnos = this.#turnos.filter((t) => agora - t < this.#o.janelaLongaMs);
    const curtos = this.#turnos.filter((t) => agora - t < this.#o.janelaCurtaMs).length;
    return curtos >= this.#o.turnosEm10Min || this.#turnos.length >= this.#o.turnosEm1Hora;
  }

  async #pausar(agora: number): Promise<void> {
    this.#pausadoAte = agora + this.#o.pausaMs;
    this.#turnos = [];
    this.#d.registrar({ evento: "robo_freio", pausa_ms: this.#o.pausaMs });
    const minutos = Math.max(1, Math.round(this.#o.pausaMs / 60_000));
    try {
      await this.#d.enviarAoDono(`Estou respondendo rápido demais, então pauso a conversa por ${minutos} min. Escreva "pare" a qualquer momento para interromper o que eu estiver fazendo.`);
    } catch {
      this.#d.registrar({ evento: "robo_resposta", origem: "freio", erro: "nao_enviada" });
    }
  }

  /**
   * Um turno com as mensagens do lote (na ordem). A reação vai na última; nunca lança. `geracao` é a de quando a mensagem
   * chegou: se um "pare" passou no meio (reação, leitura do contexto), o turno não nasce e a reação vira ❌.
   * ✅ só com entrega: o modelo sem texto e sem ferramenta, ou o envio do texto final que falhou, viram ❌.
   */
  async #disparar(mensagens: Array<MensagemObservada & { chave: string; texto: string }>, geracao: number): Promise<void> {
    // 0.24.0, ticket 03: um turno por vez. O que o dono manda enquanto o turno roda espera (juntando) e sai depois, com um aviso por turno.
    if (this.#emTurno) return this.#esperarOTurno(mensagens);
    this.#emTurno = true;
    this.#avisouDaFila = false;
    try {
      await this.#dispararAgora(mensagens, geracao);
    } finally {
      this.#emTurno = false;
      const espera = this.#espera;
      this.#espera = undefined;
      if (espera) void this.#disparar(espera.mensagens, this.#geracao).finally(() => espera.resolvers.forEach((r) => r()));
    }
  }

  /** A mensagem chegou com um turno em andamento: guarda (juntando às outras) e avisa o dono, uma vez por turno. */
  async #esperarOTurno(mensagens: Array<MensagemObservada & { chave: string; texto: string }>): Promise<void> {
    let resolver!: () => void;
    const pronto = new Promise<void>((r) => (resolver = r));
    const espera = (this.#espera ??= { mensagens: [], resolvers: [] });
    espera.mensagens.push(...mensagens);
    espera.resolvers.push(resolver);
    await this.#avisarDaFila();
    return pronto;
  }

  async #avisarDaFila(): Promise<void> {
    if (this.#avisouDaFila) return;
    this.#avisouDaFila = true;
    this.#d.registrar({ evento: "robo_fila", motivo: "turno_em_andamento" });
    try {
      await this.#d.enviarAoDono(FRASE_DA_FILA);
    } catch {
      this.#d.registrar({ evento: "robo_resposta", origem: "fila", erro: "nao_enviada" });
    }
  }

  async #dispararAgora(mensagens: Array<MensagemObservada & { chave: string; texto: string }>, geracao: number): Promise<void> {
    try {
      // Outro turno do motor (uma agenda, um aviso) está rodando: este espera na fila do motor; o dono sabe disso.
      if (this.#d.ocupado?.()) void this.#avisarDaFila();
      const agora = this.#d.agora();
      if (this.freioAte !== undefined) return this.#recusar("freio");
      if (this.#estourouOFreio(agora)) {
        await this.#pausar(agora);
        return this.#recusar("freio");
      }
      if (this.#d.filaCheia()) return this.#recusar("fila_cheia");
      this.#turnos.push(agora);
      const ultima = mensagens[mensagens.length - 1]!;
      await this.#d.reagir(ultima.jid, ultima.id, EMOJI_PENSANDO).catch(() => undefined);
      let deuCerto = false;
      try {
        if (geracao !== this.#geracao) return void this.#d.registrar({ evento: "robo_recusa", motivo: "interrompido_antes_de_rodar" });
        const contexto = this.#semContexto ? undefined : await this.#contexto(mensagens);
        this.#semContexto = false;
        if (geracao !== this.#geracao) return void this.#d.registrar({ evento: "robo_recusa", motivo: "interrompido_antes_de_rodar" });
        // 0.25.0, ticket 04: o "1"/"sim" à pergunta do porteiro libera só este turno.
        const liberar = this.#d.liberarPorteiro?.(mensagens.map((x) => ({ texto: x.texto, ...(x.citacao_id ? { citacao_id: x.citacao_id } : {}) }))) === true;
        const r = await this.#d.rodar({ tipo: "conversa", instrucao: mensagens.map((x) => x.texto).join("\n"), ...(contexto ? { contexto } : {}), ...(liberar ? { liberarPorteiro: true } : {}) });
        if (r.ok && r.respostas_ao_dono > 0) {
          deuCerto = true;
        } else if (r.ok && r.texto.trim() !== "") {
          // O modelo terminou o turno sem chamar wa_responder_ao_dono: o texto final vira a resposta.
          try {
            await this.#d.enviarAoDono(r.texto, { fala: true });
            deuCerto = true;
            this.#d.registrar({ evento: "robo_resposta", origem: "texto_final", tamanho: r.texto.length });
          } catch {
            this.#d.registrar({ evento: "robo_resposta", origem: "texto_final", erro: "nao_enviada" });
          }
        } else if (r.ok) {
          // Nada foi entregue ao dono: não vale ✅.
          this.#d.registrar({ evento: "robo_resposta", origem: "sem_resposta" });
        }
        // 0.25.0, ticket 04: o porteiro barrou e o robô falou com o dono por último: essa fala é a pergunta do porteiro.
        if (r.ok && r.porteiro_barrou && deuCerto) this.#d.marcarPerguntaDoPorteiro?.();
      } finally {
        // Uma reação substitui a outra na mesma mensagem.
        await this.#d.reagir(ultima.jid, ultima.id, deuCerto ? EMOJI_DEU_CERTO : EMOJI_NAO_DEU_CERTO).catch(() => undefined);
      }
    } catch {
      this.#d.registrar({ evento: "robo_erro", etapa: "conversa_comigo" });
    }
  }

  /** As últimas mensagens da conversa (menos a que disparou), de quem é quem; dado, não ordem. */
  async #contexto(mensagens: Array<MensagemObservada & { chave: string }>): Promise<string | undefined> {
    const ids = new Set(mensagens.map((x) => x.id));
    const todas = (await this.#d.mensagensDa(mensagens[0]!.chave)).filter((x) => !ids.has(x.id) && x.texto);
    const ultimas = todas.slice(-MENSAGENS_DE_CONTEXTO);
    if (ultimas.length === 0) return undefined;
    return (
      "Últimas mensagens da conversa do dono com ele mesmo (as do robô são respostas anteriores):\n" +
      ultimas.map((x) => `- ${x.de_mim && this.#d.foiEnviadaPorNos(x.id) ? "Robô" : "Dono"}: ${(x.texto ?? "").slice(0, TAMANHO_POR_MENSAGEM)}`).join("\n")
    );
  }

  /** Motivo no registro, sem conteúdo, no máximo uma vez por minuto por motivo. */
  #recusar(motivo: MotivoDaRecusa): void {
    const agora = this.#d.agora();
    const ultima = this.#ultimaRecusa.get(motivo);
    if (ultima !== undefined && agora - ultima < UM_MINUTO_MS) return;
    this.#ultimaRecusa.set(motivo, agora);
    this.#d.registrar({ evento: "robo_recusa", motivo });
  }
}
