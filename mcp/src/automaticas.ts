// 0.30.0, ticket 04: o provável automático nas conversas individuais (wa_listar_conversas). Muita conversa "esperando
// resposta" é atendimento de robô que já encerrou, confirmação de agendamento ou propaganda. Sem IA, por sinais:
// - `numero_de_empresa`: os números nacionais de empresa no Brasil (3003, 3004, 4003, 4004, com ou sem DDD; 0800 e 0300);
// - `encerramento_automatico`: a última mensagem é da pessoa e é fim de atendimento de robô ("vou encerrar nossa conversa",
//   "atendimento encerrado por inatividade", "avalie nosso atendimento");
// - `confirmacao_automatica`: a última mensagem é da pessoa e é confirmação automática ("o seu agendamento está confirmado",
//   código de verificação), sem pergunta;
// - `propaganda`: conservador, mais de um sinal: conta fora da agenda e a última mensagem com marcas de propaganda (frases
//   típicas, link, emoji de presente, texto longo, foto ou vídeo com legenda): de empresa verificada, 2 marcas; de nome
//   público ou sem nome, 3 marcas, o dono nunca ter escrito na conversa e a mensagem sem pergunta (revisão 06).
// Os sinais de texto não valem para contato da agenda do dono (nem para o nome da conversa, que pode ser da agenda): na
// dúvida, a conversa fica na lista principal. O número de empresa vale sempre.
// O texto só é lido aqui; a triagem (triagem.ts) guarda em cache só o veredito, nunca o texto.

import { origemDoNome, type EntradaIndice } from "./banco.ts";

export const MOTIVOS_AUTOMATICOS = ["numero_de_empresa", "encerramento_automatico", "confirmacao_automatica", "propaganda"] as const;
export type MotivoAutomatico = (typeof MOTIVOS_AUTOMATICOS)[number];
export type MotivoDoTexto = "encerramento_automatico" | "confirmacao_automatica";

/** Marcas de propaganda que a última mensagem precisa ter, no mínimo: de empresa verificada e de quem não é. */
export const MARCAS_MINIMAS_DE_EMPRESA = 2;
export const MARCAS_MINIMAS_SEM_AGENDA = 3;
/** Texto a partir deste tamanho conta como uma marca de propaganda (a propaganda costuma ser longa). */
export const TAMANHO_DE_TEXTO_LONGO = 200;

/**
 * Número de empresa (dígitos em E.164, sem o +): 55 + DDD opcional + 3003/3004/4003/4004 + 4 dígitos; 55 + 800 ou 300
 * (com ou sem o 0) + 6 ou 7 dígitos. Não há DDD 30 nem 80, então não se confunde com fixo ou celular.
 */
export function numeroDeEmpresa(numero: string | undefined): boolean {
  if (!numero) return false;
  return /^55(?:[1-9]{2})?(?:3003|3004|4003|4004)\d{4}$/.test(numero) || /^550?(?:800|300)\d{6,7}$/.test(numero);
}

/** Sem acento, minúsculo, espaços juntos. */
const normalizar = (texto: string): string => texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/gu, " ");

const ENCERRAMENTO = [
  /\bvou (?:encerrar|finalizar) (?:a nossa|nossa|o nosso|nosso|esta|este|essa|esse|a|o) (?:conversa|atendimento|chat|contato)\b/,
  /\b(?:atendimento|conversa|chat|sessao|protocolo) (?:foi |sera |esta sendo |esta )?(?:encerrad|finalizad)[oa]\b/,
  /\b(?:encerrad|finalizad)[oa] por (?:inatividade|falta de (?:interacao|resposta))\b/,
  /\b(?:avalie|avaliar|como voce avalia|de uma nota (?:para|ao)) (?:o |nosso |este |esse |meu |seu )?atendimento\b/,
  /\bpesquisa de satisfacao\b/,
];

const CONFIRMACAO = [
  /\b(?:o |a )?(?:seu|sua) (?:agendamento|consulta|reserva|pedido|pagamento|horario|compra|inscricao|cadastro|exame)(?: [\p{L}\d/]+){0,3}? (?:esta|foi|ja esta|ja foi) (?:confirmad|aprovad|recebid|realizad|agendad)[oa]\b/u,
  /\b(?:agendamento|consulta|reserva|pedido|pagamento|inscricao) (?:confirmad|aprovad)[oa]\b/,
  /\bcodigo de (?:verificacao|confirmacao|acesso|seguranca)\b/,
];

/** A última mensagem da pessoa é fim de atendimento de robô ou confirmação automática (esta, só sem "?")? */
export function motivoDoTexto(texto: string | undefined): MotivoDoTexto | undefined {
  if (!texto) return undefined;
  const t = normalizar(texto);
  if (ENCERRAMENTO.some((r) => r.test(t))) return "encerramento_automatico";
  if (!t.includes("?") && CONFIRMACAO.some((r) => r.test(t))) return "confirmacao_automatica";
  return undefined;
}

const MARCAS_DE_PROPAGANDA = [
  /\bpresente especial\b/,
  /\bconvite especial\b/,
  /\bcondic(?:ao|oes) especia(?:l|is)\b/,
  /\bofertas?\b/,
  /\bpromoc(?:ao|oes)\b/,
  /\bdescontos?\b/,
  /\d+ ?% ?off\b/,
  /\bcupo(?:m|ns)\b/,
  /\bfrete gratis\b/,
  /\baproveite\b/,
  /\bimperdive(?:l|is)\b/,
  /\b(?:so|somente|apenas) hoje\b/,
  /\b(?:ultimas vagas|vagas limitadas)\b/,
  /\bgaranta (?:ja )?(?:o |a )?(?:seu|sua)\b/,
  /\b(?:clique|toque) (?:no link|aqui)\b/,
  /\b(?:baixe|baixar|no) o? ?app\b/,
  /\bpensei em voce\b/,
  /\b(?:black friday|cyber monday)\b/,
  /\bcashback\b/,
  /\b(?:colecao nova|nova colecao|lancamento)\b/,
  /\b(?:para nao receber|para sair da lista|descadastr|digite sair|responda sair)/,
  /https?:\/\//,
  /[🎁🔥💥🛍🎉💰🤑]/u,
];

/** Quantas marcas de propaganda diferentes a mensagem tem (texto longo conta uma; foto ou vídeo com legenda, outra). */
export function marcasDePropaganda(m: { tipo: string; texto?: string | undefined }): number {
  const texto = m.texto;
  if (!texto) return 0;
  const t = normalizar(texto);
  return (
    MARCAS_DE_PROPAGANDA.filter((r) => r.test(t)).length +
    ([...texto].length >= TAMANHO_DE_TEXTO_LONGO ? 1 : 0) +
    (m.tipo === "imagem" || m.tipo === "video" ? 1 : 0)
  );
}

/** O que a triagem diz da conversa (sem texto). */
export interface SinaisDaTriagem {
  /** O veredito do texto da última mensagem, quando ela é da pessoa. */
  automatica_pelo_texto?: MotivoDoTexto;
  /** Marcas de propaganda da última mensagem, quando ela é da pessoa. */
  marcas_de_propaganda: number;
  /** O dono escreveu alguma vez nesta conversa (entre as mensagens guardadas). */
  dono_escreveu: boolean;
  /** Revisão 06, M3: a última mensagem, da pessoa, tem pergunta ("?"). Só quando tem. */
  pergunta_na_ultima?: true;
}

/** O motivo do provável automático de uma conversa individual, ou undefined (pessoa, ou na dúvida). */
export function provavelAutomatico(
  e: Pick<EntradaIndice, "grupo" | "numero" | "nome"> & Partial<Pick<EntradaIndice, "prioridade_nome" | "origem_do_nome">>,
  sinais: SinaisDaTriagem,
): MotivoAutomatico | undefined {
  if (e.grupo) return undefined;
  if (numeroDeEmpresa(e.numero)) return "numero_de_empresa";
  const origem = origemDoNome(e);
  if (origem === "agenda_do_whatsapp" || origem === "nome_da_conversa") return undefined;
  if (sinais.automatica_pelo_texto) return sinais.automatica_pelo_texto;
  if (origem === "empresa" && sinais.marcas_de_propaganda >= MARCAS_MINIMAS_DE_EMPRESA) return "propaganda";
  // Revisão 06, M3: quem não é empresa e pergunta ("ainda está valendo?") espera resposta: nunca é propaganda.
  if (origem !== "empresa" && !sinais.dono_escreveu && !sinais.pergunta_na_ultima && sinais.marcas_de_propaganda >= MARCAS_MINIMAS_SEM_AGENDA) return "propaganda";
  return undefined;
}
