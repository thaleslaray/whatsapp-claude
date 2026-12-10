// 0.21.0: o que chega do WhatsApp além das mensagens, só para guardar (nada é enviado, nada vira pedido de confirmação):
// - ligações (`call`): recebida, perdida, recusada ou atendida, voz ou vídeo, de quem (conversa individual ou grupo
//   escolhido). NUNCA rejeita nem atende: só anota;
// - entradas e saídas dos grupos escolhidos (`group-participants.update`): add, remove, promote, demote;
// - reações (guardadas na mensagem alvo), recibos das mensagens DO DONO (individual: entregue e lida com hora; grupo: só
//   a contagem, NUNCA quem leu) e votos de enquete (guardados por votante, cifrados; o modelo só vê o total por opção).
// - alertas da conta (restrição, versão velha, limite de conversas novas): travam o envio (banco.registrarAlerta).
// Os eventos de ligação e de grupo ficam num arquivo cifrado por conversa, separado das mensagens (banco.ts), para não
// mexer em contagem, triagem, busca nem aprendizado. Tudo aqui é puro (sem disco e sem socket), para testar sem rede.

import { createHash } from "node:crypto";
import { decryptPollVote, type proto } from "@whiskeysockets/baileys";
import { formatarNumero } from "./jid.ts";

const dataIso = (ms: number): string => new Date(ms).toISOString();

/** Uma reação guardada na mensagem alvo. Em grupo, quem reagiu (jid interno, nunca sai para o modelo) e o nome público. */
export interface ReacaoGuardada {
  emoji: string;
  de_mim: boolean;
  ts: number;
  /** Só em grupo e só de outra pessoa: o jid de quem reagiu, como veio (número ou LID). */
  participante?: string;
  nome?: string;
  numero?: string;
}

/** O recibo de uma mensagem do dono numa conversa INDIVIDUAL. */
export interface LeituraGuardada {
  entregue_em?: number;
  lida_em?: number;
}

/** A enquete guardada na mensagem (criada pelo dono ou recebida). */
export interface EnqueteGuardada {
  opcoes: string[];
  /** 1 = escolha única; 0 = quantas quiser (como a Baileys: `selectableCount`). */
  escolhas: number;
  /** O `messageSecret` da enquete (base64): sem ele os votos não abrem. Só no disco cifrado; nunca sai para o modelo. */
  segredo?: string;
  /** Votos por votante (jid interno -> opções escolhidas). Lista vazia = tirou o voto. Nunca sai para o modelo. */
  votos?: Record<string, string[]>;
}

export type SituacaoDaLigacao = "recebida" | "perdida" | "recusada" | "atendida";

/** Um evento guardado de uma conversa (arquivo de eventos, separado das mensagens). */
export type EventoGuardado =
  | { id: string; ts: number; tipo: "ligacao"; situacao: SituacaoDaLigacao; video: boolean; em_grupo: boolean; quem?: { numero?: string }; atualizada_em: number }
  | {
      id: string;
      ts: number;
      tipo: "grupo";
      acao: "add" | "remove" | "promote" | "demote";
      participantes: Array<{ numero?: string; participante?: string }>;
      autor?: { numero?: string; participante?: string };
    };

/** No máximo tantos eventos por conversa (saem os mais antigos). */
export const MAXIMO_DE_EVENTOS_POR_CONVERSA = 1_000;

/**
 * A situação de uma ligação depois de um status novo da Baileys (`WACallUpdateType`). `offer`/`ringing` = recebida;
 * `accept` (atendida em outro aparelho do dono) = atendida; `reject` = recusada; `timeout` = perdida; `terminate` sem
 * atender antes = perdida (quem ligou desistiu), depois de atender continua atendida. undefined = status que não muda nada.
 */
export function situacaoDaLigacao(anterior: SituacaoDaLigacao | undefined, status: string): SituacaoDaLigacao | undefined {
  switch (status) {
    case "offer":
    case "ringing":
    case "preaccept":
      return anterior ?? "recebida";
    case "accept":
      return "atendida";
    case "reject":
      return anterior === "atendida" ? "atendida" : "recusada";
    case "timeout":
      return anterior === "atendida" ? "atendida" : "perdida";
    case "terminate":
      return anterior === "atendida" || anterior === "recusada" ? anterior : "perdida";
    default:
      return undefined;
  }
}

/** O evento como o modelo vê: hora, tipo e, do que veio de outras pessoas (números), dentro de `conteudo_de_terceiros`. */
export function eventoPublico(e: EventoGuardado): Record<string, unknown> {
  if (e.tipo === "ligacao") {
    return {
      tipo: "evento",
      evento: "ligacao",
      data: dataIso(e.ts),
      situacao: e.situacao,
      video: e.video,
      ...(e.em_grupo ? { ligacao_em_grupo: true } : {}),
      ...(e.em_grupo && e.quem?.numero ? { conteudo_de_terceiros: { quem_ligou: formatarNumero(e.quem.numero) } } : {}),
    };
  }
  return {
    tipo: "evento",
    evento: "grupo",
    data: dataIso(e.ts),
    acao: ({ add: "entrou", remove: "saiu", promote: "virou_admin", demote: "deixou_de_ser_admin" } as const)[e.acao],
    participantes: e.participantes.length,
    conteudo_de_terceiros: {
      numeros: e.participantes.map((p) => formatarNumero(p.numero)),
      ...(e.autor ? { quem_fez: formatarNumero(e.autor.numero) } : {}),
    },
  };
}

/** O hash de uma opção, como o voto da enquete a traz (SHA-256 do nome da opção). */
export const hashDaOpcao = (opcao: string): string => createHash("sha256").update(Buffer.from(opcao)).digest("hex");

/**
 * Abre um voto de enquete. A chave depende do jid de quem criou e de quem votou, e a Baileys 7 pode trazer cada um pelo
 * número ou pelo LID: tenta as combinações (no máximo 4) e fica com a primeira que o AES-GCM aceita (as outras falham na
 * autenticação). Devolve as opções escolhidas (lista vazia = tirou o voto) ou undefined se nenhuma combinação abriu.
 */
export function abrirVoto(
  voto: { encPayload?: Uint8Array | null; encIv?: Uint8Array | null } | null | undefined,
  contexto: { segredo: string; idDaEnquete: string; criadores: readonly string[]; votantes: readonly string[]; opcoes: readonly string[] },
): string[] | undefined {
  if (!voto?.encPayload || !voto.encIv) return undefined;
  const chave = Buffer.from(contexto.segredo, "base64");
  for (const criador of new Set(contexto.criadores)) {
    for (const votante of new Set(contexto.votantes)) {
      let aberto: proto.Message.PollVoteMessage;
      try {
        aberto = decryptPollVote({ encPayload: voto.encPayload, encIv: voto.encIv }, { pollCreatorJid: criador, pollMsgId: contexto.idDaEnquete, pollEncKey: chave, voterJid: votante });
      } catch {
        continue;
      }
      const porHash = new Map(contexto.opcoes.map((o) => [hashDaOpcao(o), o]));
      return (aberto.selectedOptions ?? []).map((h) => porHash.get(Buffer.from(h).toString("hex"))).filter((o): o is string => o !== undefined);
    }
  }
  return undefined;
}

/** O resultado agregado de uma enquete (nunca quem votou em quê). */
export function resultadoDaEnquete(e: EnqueteGuardada): { opcoes: Array<{ opcao: string; votos: number }>; votantes: number; escolha: "unica" | "multipla" } {
  const contagem = new Map(e.opcoes.map((o) => [o, 0]));
  let votantes = 0;
  for (const escolhidas of Object.values(e.votos ?? {})) {
    if (escolhidas.length === 0) continue;
    votantes++;
    for (const o of escolhidas) if (contagem.has(o)) contagem.set(o, contagem.get(o)! + 1);
  }
  return { opcoes: e.opcoes.map((o) => ({ opcao: o, votos: contagem.get(o) ?? 0 })), votantes, escolha: e.escolhas === 1 ? "unica" : "multipla" };
}

// ---------- alertas da conta (B: proteção) ----------

export type TipoDoAlerta = "restricao" | "versao_velha" | "limite_de_conversas_novas" | "sessao_encerrada_pelo_whatsapp";

/** O alerta guardado (alerta.enc): só tipo, data, código e prazo. Nada de conversa: sobrevive ao wa_desconectar. */
export interface AlertaDaConta {
  tipo: TipoDoAlerta;
  em: number;
  codigo?: number;
  /** Até quando o WhatsApp disse que a restrição vale (ms), quando disse. */
  ate?: number;
  /** O envio foi travado por este alerta. */
  envio_travado: boolean;
}

const dataCurta = (ms: number): string => new Date(ms).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

/** A frase clara do alerta, para o wa_estado. */
export function fraseDoAlerta(a: AlertaDaConta): string {
  const quando = dataCurta(a.em);
  const trava = a.envio_travado ? " O envio foi travado; para religar, use wa_envio (com o sim do dono no formulário do app)." : "";
  switch (a.tipo) {
    case "restricao":
      return `O WhatsApp restringiu o número em ${quando}${a.codigo ? ` (código ${a.codigo})` : ""}${a.ate ? `, até ${dataCurta(a.ate)}` : ""}.${trava}`;
    case "versao_velha":
      return `A versão do WhatsApp da extensão ficou velha (o WhatsApp recusou a conexão em ${quando}, código ${a.codigo ?? 405}): atualize a extensão.${trava}`;
    case "limite_de_conversas_novas":
      return `O WhatsApp avisou em ${quando} que o número chegou perto (ou passou) do limite de conversas novas.${trava}`;
    case "sessao_encerrada_pelo_whatsapp":
      return `O WhatsApp encerrou a sessão deste aparelho em ${quando} (código ${a.codigo ?? 401}); pode ser restrição do número. Confira no celular antes de parear de novo.${trava}`;
  }
}
