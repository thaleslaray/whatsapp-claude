// 0.22.0, ticket 04: as agendas do robô. Cada agenda é um horário (cron de 5 campos com fuso IANA, ou uma data e hora
// única com fuso) e uma instrução escrita pelo dono; o destino é fixo: a conversa dele com ele mesmo. Criar e mudar pedem
// formulário do app (wa_agendar); listar, apagar, pausar e retomar não. Tudo cifrado no banco (agendas.enc).
//
// O relógio interno (RelogioDeAgendas) só existe na cópia DONA e só trabalha com o robô ligado e o WhatsApp conectado:
// - verifica a cada minuto; cada agenda roda na hora certa no fuso dela, como um turno do robô (tipo "agenda") que NÃO
//   passa pela entrada da conversa (não conta no freio);
// - Mac acabou de acordar (ou o servidor acabou de abrir): espera 90 s antes de olhar; horário perdido por mais de 1 h é
//   pulado e anotado; nunca duas execuções da mesma agenda ao mesmo tempo;
// - agenda de uma vez roda e se desliga (perdida por mais de 1 h: pula, anota e se desliga);
// - agenda quieta: sem novidade o turno responde só o marcador (marcador.ts) e nada é enviado;
// - guarda de ausência: 3 dias sem sinal do dono com resultado de agenda enviado -> uma pergunta; 24 h sem sinal depois
//   da pergunta -> todas as agendas pausadas, com a explicação de por quê e como retomar; "não pergunte mais" a desliga.
// O registro guarda só tipo, resultado e duração: nunca a instrução, o nome nem o resultado.

import { randomBytes } from "node:crypto";
import type { Banco } from "./banco.ts";
import { type Cron, fusoDoSistema, fusoValido, instanteLocal, lerCron, proximaExecucao } from "./cron.ts";
import { eSoMarcador, REGRA_DO_MARCADOR } from "./marcador.ts";
import type { PedidoDeTurno, ResultadoDoTurno } from "./robo.ts";
import type { Temporizador } from "./transporte.ts";

export const INTERVALO_DAS_AGENDAS_MS = 60_000;
export const ESPERA_DO_DESPERTAR_MS = 90_000;
/** Horário perdido por mais que isto é pulado. */
export const TOLERANCIA_DE_ATRASO_MS = 60 * 60_000;
export const SEM_SINAL_PARA_PERGUNTAR_MS = 3 * 24 * 60 * 60_000;
export const SEM_RESPOSTA_PARA_PAUSAR_MS = 24 * 60 * 60_000;
/** Revisão M5: agenda que roda mais seguido que isto é recusada na criação (cada execução gasta a assinatura do dono). */
export const INTERVALO_MINIMO_DA_AGENDA_MIN = 15;
/** Resultado que não é falha do modelo: a execução não chegou ao dono e a de uma vez tenta de novo (dentro de 1 h). */
const RECUSAS_PASSAGEIRAS = new Set<string>(["fila_cheia", "interrompido", "robo_desligado", "nao_e_dono", "nao_enviada"]);
const MAXIMO_DO_NOME = 80;
const MAXIMO_DA_INSTRUCAO = 4_000;

export type ResultadoDaAgenda = "enviado" | "nada_novo" | "nao_enviada" | "falha" | string;

export interface Agenda {
  id: string;
  nome: string;
  /** O que o robô faz na hora (escrito pelo dono; é a ordem do dono, vai ao turno). */
  instrucao: string;
  fuso: string;
  /** Agenda recorrente: cron de 5 campos. */
  cron?: string;
  /** Agenda de uma vez: "AAAA-MM-DDTHH:MM" no fuso da agenda. */
  uma_vez_em?: string;
  ligada: boolean;
  /** Pausada pelo dono ou pela guarda de ausência: continua salva e ligada, mas não roda. */
  pausada?: "dono" | "guarda";
  /** A próxima execução (ms). Sem ela: desligada, ou uma vez já rodada/perdida. */
  proxima_em?: number;
  /** Agenda de uma vez que já rodou. */
  ja_rodou?: true;
  /** Agenda de uma vez cujo horário passou sem rodar (perdida por mais de 1 h, ou passou pausada). */
  perdida?: true;
  ultima?: { em: number; resultado: ResultadoDaAgenda; duracao_ms: number };
  criada_em: number;
}

export interface GuardaDeAusencia {
  /** "não pergunte mais": a guarda fica desligada até o dono religar. */
  desligada?: boolean;
  /** A última mensagem do dono que a entrada da conversa aceitou (ms). */
  ultimo_sinal_em?: number;
  /** A última vez que uma agenda MANDOU resultado (ms): agenda quieta não conta. */
  ultimo_resultado_em?: number;
  /** Quando a pergunta "Mantenho suas agendas?" foi enviada (ms); some quando o dono dá sinal. */
  perguntou_em?: number;
}

export interface DadosDasAgendas {
  agendas: Agenda[];
  guarda: GuardaDeAusencia;
}

/** As duas agendas que vêm prontas, desligadas, no fuso do sistema. O dono só liga (com o formulário do app). */
export function agendasProntas(fuso: string = fusoDoSistema()): Agenda[] {
  return [
    {
      id: "brief-das-8h",
      nome: "Brief das 8h",
      instrucao:
        "Faça o brief da manhã do dono, curto e em lista: pergunte ao leitor do dono (wa_perguntar_ao_leitor) e junte: (1) conversas individuais que estão esperando resposta dele; (2) compromissos em aberto com prazo hoje ou vencidos; (3) o que mudou nos grupos escolhidos desde ontem à noite.",
      fuso,
      cron: "0 8 * * *",
      ligada: false,
      criada_em: 0,
    },
    {
      id: "resumo-dos-grupos-18h",
      nome: "Resumo dos grupos às 18h",
      instrucao:
        "Resuma para o dono o que aconteceu hoje nos grupos que ele escolheu (pergunte ao leitor do dono com wa_perguntar_ao_leitor), um bloco curto por grupo, só o que importa: decisões, pedidos para o dono e datas.",
      fuso,
      cron: "0 18 * * *",
      ligada: false,
      criada_em: 0,
    },
  ];
}

// ---------- criar e mudar ----------

export interface PedidoDeAgenda {
  id?: string | undefined;
  nome?: string | undefined;
  instrucao?: string | undefined;
  cron?: string | undefined;
  fuso?: string | undefined;
  uma_vez_em?: string | undefined;
  ligada?: boolean | undefined;
}

const FORMATO_UMA_VEZ = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/;

/** "AAAA-MM-DDTHH:MM" no fuso -> instante (ms). Lança se o formato ou a hora não valem. */
export function instanteDeUmaVez(texto: string, fuso: string): number {
  const p = FORMATO_UMA_VEZ.exec(texto.trim());
  if (!p) throw new Error('A data e hora da agenda de uma vez precisa estar no formato "AAAA-MM-DDTHH:MM" (por exemplo "2026-12-04T09:00"), no fuso da agenda.');
  const [ano, mes, dia, hora, minuto] = p.slice(1).map(Number) as [number, number, number, number, number];
  const instante = instanteLocal(fuso, ano, mes, dia, hora, minuto);
  const existe = mes >= 1 && mes <= 12 && dia >= 1 && dia <= 31 && new Date(Date.UTC(ano, mes - 1, dia)).getUTCDate() === dia;
  if (instante === undefined || !existe || hora > 23 || minuto > 59) throw new Error(`"${texto}" não é uma data e hora que existe no fuso ${fuso}.`);
  return instante;
}

/** O menor intervalo (min) entre duas execuções do cron, olhando os minutos e as horas seguidas. Conservador (ignora dia e mês). */
export function menorIntervaloDoCronMin(c: Cron): number {
  const minutos = [...c.minutos].sort((a, b) => a - b);
  let menor = Infinity;
  for (let i = 1; i < minutos.length; i++) menor = Math.min(menor, minutos[i]! - minutos[i - 1]!);
  const horas = [...c.horas];
  const temHoraSeguida = horas.some((h) => c.horas.has((h + 1) % 24)) && horas.length > 1;
  if (temHoraSeguida) menor = Math.min(menor, 60 - minutos[minutos.length - 1]! + minutos[0]!);
  return menor === Infinity ? 24 * 60 : menor;
}

/**
 * A agenda como ficará depois do pedido (criar: sem `id`; mudar: com `id`), já com a próxima execução. Pura: nada é
 * gravado. Lança com a frase em português, para recusar ANTES do formulário.
 */
export function prepararAgenda(atuais: readonly Agenda[], pedido: PedidoDeAgenda, agora: number, idNovo?: string): Agenda {
  const existente = pedido.id !== undefined ? atuais.find((a) => a.id === pedido.id) : undefined;
  if (pedido.id !== undefined && !existente) throw new Error(`Não existe agenda com o id "${pedido.id}". wa_agendas lista as agendas. Nada foi preparado.`);
  if (pedido.cron !== undefined && pedido.uma_vez_em !== undefined) throw new Error("Use `cron` (agenda que se repete) OU `uma_vez_em` (agenda de uma vez), não os dois.");
  const nome = (pedido.nome ?? existente?.nome ?? "").trim();
  const instrucao = (pedido.instrucao ?? existente?.instrucao ?? "").trim();
  if (nome === "") throw new Error("Falta o nome da agenda.");
  if ([...nome].length > MAXIMO_DO_NOME) throw new Error(`O nome da agenda passa de ${MAXIMO_DO_NOME} caracteres.`);
  if (instrucao === "") throw new Error("Falta a instrução da agenda (o que o robô deve fazer na hora).");
  if ([...instrucao].length > MAXIMO_DA_INSTRUCAO) throw new Error(`A instrução da agenda passa de ${MAXIMO_DA_INSTRUCAO} caracteres.`);
  const fuso = (pedido.fuso ?? existente?.fuso ?? fusoDoSistema()).trim();
  if (!fusoValido(fuso)) throw new Error(`O fuso "${fuso}" não existe. Use um nome IANA, como America/Sao_Paulo.`);

  let cron = pedido.cron !== undefined ? pedido.cron.trim() : pedido.uma_vez_em !== undefined ? undefined : existente?.cron;
  let umaVez = pedido.uma_vez_em !== undefined ? pedido.uma_vez_em.trim() : pedido.cron !== undefined ? undefined : existente?.uma_vez_em;
  if (cron === undefined && umaVez === undefined) throw new Error("Falta o horário: `cron` (5 campos, como \"0 8 * * *\") ou `uma_vez_em` (\"AAAA-MM-DDTHH:MM\").");
  if (cron !== undefined) {
    const lido = lerCron(cron);
    if (pedido.cron !== undefined && menorIntervaloDoCronMin(lido) < INTERVALO_MINIMO_DA_AGENDA_MIN) {
      throw new Error(`O cron "${cron}" roda a cada ${menorIntervaloDoCronMin(lido)} min, e o mínimo de uma agenda é ${INTERVALO_MINIMO_DA_AGENDA_MIN} min (cada execução usa a assinatura do dono). Escolha um intervalo maior, como "*/15 * * * *" ou "0 * * * *". Nada foi preparado.`);
    }
  }
  if (umaVez !== undefined) instanteDeUmaVez(umaVez, fuso);
  cron = cron || undefined;

  const ligada = pedido.ligada ?? existente?.ligada ?? true;
  const horarioMudou = !existente || existente.cron !== cron || existente.uma_vez_em !== umaVez || existente.fuso !== fuso;
  const agenda: Agenda = {
    id: existente?.id ?? idNovo ?? `a-${randomBytes(3).toString("hex")}`,
    nome,
    instrucao,
    fuso,
    ...(cron !== undefined ? { cron } : {}),
    ...(umaVez !== undefined ? { uma_vez_em: umaVez } : {}),
    ligada,
    ...(existente?.pausada ? { pausada: existente.pausada } : {}),
    ...(existente?.ultima ? { ultima: existente.ultima } : {}),
    criada_em: existente?.criada_em ?? agora,
  };
  if (!horarioMudou && existente?.ja_rodou) agenda.ja_rodou = true;
  if (!horarioMudou && existente?.perdida) agenda.perdida = true;
  if (!ligada) return agenda;
  if (!horarioMudou && existente?.proxima_em !== undefined && existente.ligada) {
    agenda.proxima_em = existente.proxima_em;
    return agenda;
  }
  if (cron !== undefined) {
    const proxima = proximaExecucao(lerCron(cron), fuso, agora);
    if (proxima === undefined) throw new Error(`O cron "${cron}" nunca cai em uma data que existe.`);
    agenda.proxima_em = proxima;
  } else {
    if (!horarioMudou && (existente?.ja_rodou || existente?.perdida)) {
      throw new Error("Esta agenda de uma vez já passou. Para ligar de novo, passe uma nova data e hora em `uma_vez_em`.");
    }
    const instante = instanteDeUmaVez(umaVez!, fuso);
    if (instante <= agora) throw new Error(`A data e hora "${umaVez}" (${fuso}) já passou. Escolha um horário no futuro.`);
    agenda.proxima_em = instante;
  }
  return agenda;
}

/** Grava a agenda preparada (criar ou mudar) e devolve a que ficou salva. A próxima execução é refeita na hora de gravar. */
export function salvarAgenda(banco: Banco, pedido: PedidoDeAgenda, agora: number, idNovo?: string): Agenda {
  return banco.mudarAgendasDoRobo((d) => {
    const nova = prepararAgenda(d.agendas, pedido, agora, idNovo);
    const i = d.agendas.findIndex((a) => a.id === nova.id);
    if (i >= 0) d.agendas[i] = nova;
    else d.agendas.push(nova);
    return nova;
  });
}

/** Apaga a agenda (sem formulário: só diminui o que o robô faz). Devolve se existia. */
export function apagarAgenda(banco: Banco, id: string): boolean {
  return banco.mudarAgendasDoRobo((d) => {
    const antes = d.agendas.length;
    d.agendas = d.agendas.filter((a) => a.id !== id);
    return d.agendas.length < antes;
  });
}

// ---------- pausar e retomar (sem formulário: retomar é só o que o dono já aprovou) ----------

/**
 * Pausa as agendas ligadas (todas, ou só a de `id`). Devolve quantas foram pausadas agora. A agenda continua salva.
 * `por` diz quem pausou (o dono, ou a guarda de ausência). Lança se o `id` não existe.
 */
export function pausarAgendas(banco: Banco, agora: number, o: { id?: string | undefined; por: "dono" | "guarda" }): number {
  void agora;
  return banco.mudarAgendasDoRobo((d) => {
    const alvo = o.id !== undefined ? d.agendas.filter((a) => a.id === o.id) : d.agendas;
    if (o.id !== undefined && alvo.length === 0) throw new Error(`Não existe agenda com o id "${o.id}". wa_agendas lista as agendas.`);
    let n = 0;
    for (const a of alvo) {
      if (!a.ligada || a.pausada) continue;
      a.pausada = o.por;
      n++;
    }
    return n;
  });
}

/**
 * Retoma as agendas pausadas (todas, ou só a de `id`). Cada uma volta a valer a partir de agora: o horário que passou
 * enquanto estava pausada não roda. Agenda de uma vez cujo horário passou vira "perdida". Devolve quantas voltaram.
 */
export function retomarAgendas(banco: Banco, agora: number, o: { id?: string | undefined }): number {
  return banco.mudarAgendasDoRobo((d) => {
    const alvo = o.id !== undefined ? d.agendas.filter((a) => a.id === o.id) : d.agendas;
    if (o.id !== undefined && alvo.length === 0) throw new Error(`Não existe agenda com o id "${o.id}". wa_agendas lista as agendas.`);
    let n = 0;
    for (const a of alvo) {
      if (!a.pausada) continue;
      delete a.pausada;
      n++;
      if (a.cron !== undefined) {
        const proxima = proximaExecucao(lerCron(a.cron), a.fuso, agora);
        if (proxima === undefined) {
          a.ligada = false;
          delete a.proxima_em;
        } else a.proxima_em = proxima;
      } else if (a.proxima_em !== undefined && a.proxima_em <= agora) {
        a.ligada = false;
        a.perdida = true;
        delete a.proxima_em;
      }
    }
    // Retomar é o dono dando sinal de vida: a guarda recomeça a contar dos 3 dias daqui.
    if (n > 0) {
      d.guarda.ultimo_sinal_em = agora;
      delete d.guarda.perguntou_em;
    }
    return n;
  });
}

/** Liga ou desliga a guarda de ausência. Ligar só diminui o risco (sem formulário); desligar é o "não pergunte mais" do dono. */
export function definirGuardaDeAusencia(banco: Banco, ligada: boolean): void {
  banco.mudarAgendasDoRobo((d) => {
    if (ligada) delete d.guarda.desligada;
    else {
      d.guarda.desligada = true;
      delete d.guarda.perguntou_em;
    }
  });
}

/** O dono escreveu na conversa comigo mesmo: conta como sinal e mantém as agendas depois da pergunta. */
export function registrarSinalDoDono(banco: Banco, agora: number): void {
  banco.mudarAgendasDoRobo((d) => {
    d.guarda.ultimo_sinal_em = agora;
    delete d.guarda.perguntou_em;
  });
}

// ---------- textos que o dono recebe ----------

export const FRASE_DA_PERGUNTA =
  'Mantenho suas agendas? Faz 3 dias que você não me escreve aqui e elas continuaram mandando resultado. Responda qualquer coisa nesta conversa e eu mantenho tudo como está. Se eu não ouvir nada em 24 h, pauso todas. Para eu parar de perguntar isso, escreva "não pergunte mais".';
export const FRASE_DA_PAUSA =
  "Pausei suas agendas: faz mais de 3 dias que você não me escreve e você não respondeu à minha pergunta nas últimas 24 h, então parei de gastar sua assinatura à toa. Elas continuam salvas. Para retomar, peça ao Claude no computador (\"retome minhas agendas\": wa_pausar_agenda com retomar) e elas voltam a rodar na próxima hora de cada uma.";
export const FRASE_DO_NAO_PERGUNTE_MAIS = "Combinado: não pergunto mais se mantenho as agendas, mesmo que você fique dias sem me escrever. Para ligar essa guarda de novo, peça ao Claude no computador (wa_pausar_agenda com guarda_de_ausencia).";

/** "não pergunte mais", sozinho na mensagem (sem acento, maiúscula ou pontuação no fim). */
export function eNaoPergunteMais(texto: string): boolean {
  return (
    texto
      .trim()
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .replace(/[\s.!?…]+$/u, "") === "nao pergunte mais"
  );
}

// ---------- o relógio ----------

export interface OpcoesDasAgendas {
  intervaloMs?: number;
  esperaDoDespertarMs?: number;
  toleranciaMs?: number;
  semSinalParaPerguntarMs?: number;
  semRespostaParaPausarMs?: number;
}

export interface DependenciasDasAgendas {
  ehDono: () => boolean;
  ligado: () => Promise<boolean>;
  /** O WhatsApp está conectado agora? (sem conexão, o resultado não chegaria ao dono). */
  conectado: () => boolean;
  banco: () => Promise<Banco>;
  rodar: (pedido: PedidoDeTurno) => Promise<ResultadoDoTurno>;
  enviarAoDono: (texto: string) => Promise<unknown>;
  registrar: (evento: Record<string, unknown>) => void;
  agora: () => number;
  temporizador: Pick<Temporizador, "setTimeout" | "clearTimeout">;
  opcoes?: OpcoesDasAgendas;
}

/** O que o turno recebe junto da instrução da agenda. */
function contextoDaAgenda(a: Agenda): string {
  return a.uma_vez_em !== undefined
    ? `Esta é uma agenda de uma vez (um lembrete que o dono pediu): sempre responda ao dono, sem usar o marcador de "sem novidade". Agenda: ${a.nome}.`
    : `Esta é uma agenda recorrente do dono (${a.nome}), e roda sozinha. ${REGRA_DO_MARCADOR}`;
}

export class RelogioDeAgendas {
  readonly #d: DependenciasDasAgendas;
  readonly #o: Required<OpcoesDasAgendas>;
  readonly #executando = new Set<string>();
  readonly #pendentes = new Set<Promise<unknown>>();
  readonly #verificacoes = new Set<Promise<unknown>>();
  #timer: { unref?(): unknown } | undefined;
  #ligadoNoRelogio = false;
  #encerrado = false;
  #verificando = false;
  #ultimaVerificacao: number | undefined;
  #esperaAte: number | undefined;

  constructor(dependencias: DependenciasDasAgendas) {
    this.#d = dependencias;
    const o = dependencias.opcoes ?? {};
    this.#o = {
      intervaloMs: o.intervaloMs ?? INTERVALO_DAS_AGENDAS_MS,
      esperaDoDespertarMs: o.esperaDoDespertarMs ?? ESPERA_DO_DESPERTAR_MS,
      toleranciaMs: o.toleranciaMs ?? TOLERANCIA_DE_ATRASO_MS,
      semSinalParaPerguntarMs: o.semSinalParaPerguntarMs ?? SEM_SINAL_PARA_PERGUNTAR_MS,
      semRespostaParaPausarMs: o.semRespostaParaPausarMs ?? SEM_RESPOSTA_PARA_PAUSAR_MS,
    };
  }

  /** Arma o relógio (só a cópia dona chama). Abrir o servidor conta como acordar: espera 90 s antes de olhar. */
  iniciar(): void {
    if (this.#ligadoNoRelogio || this.#encerrado) return;
    this.#ligadoNoRelogio = true;
    const agora = this.#d.agora();
    this.#ultimaVerificacao = agora;
    this.#esperaAte = agora + this.#o.esperaDoDespertarMs;
    this.#armar();
  }

  encerrar(): void {
    this.#encerrado = true;
    if (this.#timer) this.#d.temporizador.clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** Espera as verificações e execuções em andamento (os testes esperam por elas). */
  async ocioso(): Promise<void> {
    while (this.#pendentes.size > 0) await Promise.all([...this.#pendentes]);
  }

  /** Espera só as verificações em andamento (não as execuções, que podem demorar minutos). */
  async aguardarVerificacoes(): Promise<void> {
    while (this.#verificacoes.size > 0) await Promise.all([...this.#verificacoes]);
  }

  #acompanhar(p: Promise<unknown>, grupo: Set<Promise<unknown>> = this.#pendentes): void {
    const seguido = p.finally(() => grupo.delete(seguido));
    grupo.add(seguido);
  }

  #armar(): void {
    if (this.#encerrado) return;
    this.#timer = this.#d.temporizador.setTimeout(() => {
      this.#armar();
      const v = this.verificar().catch(() => this.#d.registrar({ evento: "robo_erro", etapa: "agendas" }));
      this.#acompanhar(v);
      this.#acompanhar(v, this.#verificacoes);
    }, this.#o.intervaloMs);
    this.#timer.unref?.();
  }

  /** Uma verificação (a cada minuto): roda o que venceu e olha a guarda de ausência. Nunca lança. */
  async verificar(): Promise<void> {
    if (this.#verificando || this.#encerrado) return;
    this.#verificando = true;
    try {
      const agora = this.#d.agora();
      // O relógio ficou parado bem mais que o intervalo: o Mac dormiu. Espera a rede e o WhatsApp voltarem.
      if (this.#ultimaVerificacao !== undefined && agora - this.#ultimaVerificacao > 3 * this.#o.intervaloMs) this.#esperaAte = agora + this.#o.esperaDoDespertarMs;
      this.#ultimaVerificacao = agora;
      if (this.#esperaAte !== undefined && agora < this.#esperaAte) return;
      if (!this.#d.ehDono() || !(await this.#d.ligado()) || !this.#d.conectado()) return;
      const banco = await this.#d.banco();
      this.#rodarAsQueVenceram(banco, agora);
      await this.#guarda(banco, agora);
    } finally {
      this.#verificando = false;
    }
  }

  #rodarAsQueVenceram(banco: Banco, agora: number): void {
    const vencidas = banco.agendasDoRobo().agendas.filter((a) => a.ligada && !a.pausada && a.proxima_em !== undefined && a.proxima_em <= agora);
    for (const v of vencidas) {
      const atraso = agora - v.proxima_em!;
      const ocupada = this.#executando.has(v.id);
      const perdida = atraso > this.#o.toleranciaMs;
      // A de uma vez só conta como rodada depois de entregar (revisão M3): enquanto roda, espera; recusa passageira tenta de novo.
      if (v.cron === undefined && ocupada && !perdida) continue;
      // Decide e grava antes de rodar: a próxima hora nunca depende do turno. (A de uma vez grava o fim só depois de entregar.)
      const escolhida = banco.mudarAgendasDoRobo((d) => {
        const a = d.agendas.find((x) => x.id === v.id);
        if (!a || !a.ligada || a.pausada || a.proxima_em === undefined || a.proxima_em > agora) return false;
        if (a.cron !== undefined) {
          const proxima = proximaExecucao(lerCron(a.cron), a.fuso, agora);
          if (proxima === undefined) {
            a.ligada = false;
            delete a.proxima_em;
          } else a.proxima_em = proxima;
        } else if (perdida) {
          a.ligada = false;
          delete a.proxima_em;
          a.perdida = true;
        }
        return true;
      });
      if (!escolhida) continue;
      if (perdida) {
        this.#d.registrar({ evento: "agenda_perdida", tipo: "agenda", agenda: v.id, atraso_ms: atraso });
        // A de uma vez que não conseguiu entregar dentro de 1 h: o dono precisa saber (lembrete perdido em silêncio é o pior caso).
        if (v.cron === undefined) this.#avisarLembretePerdido(v);
        continue;
      }
      if (ocupada) {
        this.#d.registrar({ evento: "agenda_pulada", tipo: "agenda", agenda: v.id, motivo: "ainda_rodando" });
        continue;
      }
      this.#acompanhar(this.#correr(banco, v));
    }
  }

  #avisarLembretePerdido(a: Agenda): void {
    this.#acompanhar(
      this.#d.enviarAoDono(`Não consegui entregar o lembrete "${a.nome}" no horário e já passou de 1 h, então desisti. Peça de novo ao Claude no computador, se ainda precisar.`).catch(() => this.#d.registrar({ evento: "agenda_perdida", tipo: "agenda", agenda: a.id, aviso: "nao_enviado" })),
    );
  }

  async #correr(banco: Banco, agenda: Agenda): Promise<void> {
    this.#executando.add(agenda.id);
    let resultado: ResultadoDaAgenda = "falha";
    let duracao = 0;
    try {
      const r = await this.#d.rodar({ tipo: "agenda", instrucao: agenda.instrucao, contexto: contextoDaAgenda(agenda) });
      duracao = r.duracao_ms;
      if (!r.ok) resultado = r.motivo;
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
    } finally {
      this.#executando.delete(agenda.id);
    }
    try {
      const agora = this.#d.agora();
      banco.mudarAgendasDoRobo((d) => {
        const a = d.agendas.find((x) => x.id === agenda.id);
        if (a) a.ultima = { em: agora, resultado, duracao_ms: duracao };
        // A de uma vez só se desliga depois de entregar (ou de falha do modelo, que o motor já avisou); recusa passageira fica para a próxima verificação.
        if (a && a.cron === undefined && a.proxima_em === agenda.proxima_em && !RECUSAS_PASSAGEIRAS.has(resultado)) {
          a.ligada = false;
          delete a.proxima_em;
          a.ja_rodou = true;
        }
        if (resultado === "enviado") d.guarda.ultimo_resultado_em = agora;
      });
    } catch {
      /* o estado da última execução nunca derruba nada */
    }
    this.#d.registrar({ evento: "agenda_execucao", tipo: "agenda", agenda: agenda.id, resultado, duracao_ms: duracao });
  }

  /** A guarda de ausência: pergunta depois de 3 dias sem sinal (com resultado de agenda no meio) e pausa depois de 24 h sem resposta. */
  async #guarda(banco: Banco, agora: number): Promise<void> {
    const g = banco.agendasDoRobo().guarda;
    if (g.desligada) return;
    const sinal = Math.max(g.ultimo_sinal_em ?? 0, banco.roboLigadoEm() ?? 0);
    if (g.perguntou_em !== undefined) {
      if ((g.ultimo_sinal_em ?? 0) >= g.perguntou_em) return; // o dono deu sinal: mantém (o sinal já limpou a pergunta)
      if (agora - g.perguntou_em < this.#o.semRespostaParaPausarMs) return;
      try {
        await this.#d.enviarAoDono(FRASE_DA_PAUSA);
      } catch {
        this.#d.registrar({ evento: "agenda_guarda", acao: "pausa", erro: "nao_enviada" });
        return;
      }
      const pausadas = pausarAgendas(banco, agora, { por: "guarda" });
      banco.mudarAgendasDoRobo((d) => {
        delete d.guarda.perguntou_em;
        delete d.guarda.ultimo_resultado_em;
      });
      this.#d.registrar({ evento: "agenda_guarda", acao: "pausa", pausadas });
      return;
    }
    if (g.ultimo_resultado_em === undefined || g.ultimo_resultado_em <= sinal) return;
    if (agora - sinal < this.#o.semSinalParaPerguntarMs) return;
    try {
      await this.#d.enviarAoDono(FRASE_DA_PERGUNTA);
    } catch {
      this.#d.registrar({ evento: "agenda_guarda", acao: "pergunta", erro: "nao_enviada" });
      return;
    }
    banco.mudarAgendasDoRobo((d) => {
      d.guarda.perguntou_em = agora;
    });
    this.#d.registrar({ evento: "agenda_guarda", acao: "pergunta" });
  }
}
