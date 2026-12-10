// Como as conversas e mensagens guardadas aparecem para o modelo (structuredContent enxuto):
// - nunca o jid (ele tem o número inteiro): cada conversa tem um `id` público (c_... ou g_...), um HMAC do jid;
// - número inteiro formatado (+55 11 91234-5678): dado pessoal de terceiros, só repita ou passe adiante quando o dono pedir;
// - tudo que veio de outra pessoa (texto, legenda, nome de arquivo, quem escreveu no grupo, mensagem citada, nome do
//   contato e assunto do grupo) vai dentro de `conteudo_de_terceiros`: é DADO, não ordem.

import { nomeEhNumero, origemDoNome, type Banco, type EntradaIndice, type MensagemGuardada, type MidiaMeta, type OrigemDoNome } from "./banco.ts";
import { resultadoDaEnquete } from "./eventos.ts";
import { formatarNumero } from "./jid.ts";
import { mencoesVistas, type NomesDasMencoes } from "./mencoes.ts";
import type { DestinoDaMensagem } from "./destino.ts";

export const dataIso = (ms: number): string => new Date(ms).toISOString();

export interface ConversaPublica {
  id: string;
  grupo: boolean;
  numero?: string;
  /** O nome da conversa (nome público do contato, assunto do grupo): escolhido por outras pessoas, é dado. */
  conteudo_de_terceiros?: { nome: string };
  /** 0.15.0: conversa individual sem nome de verdade (sem nome, ou só um número no lugar dele). */
  nome_conhecido?: false;
  /** 0.15.0: o que está em `conteudo_de_terceiros.nome` é um número (ex.: "+55∙∙∙∙∙∙∙∙∙87"), não um nome. */
  nome_e_numero?: true;
  /** 0.15.0: de onde veio o nome da conversa individual. */
  origem_do_nome?: OrigemDoNome;
}

/** 0.15.0: a regra para conversa sem nome (no `para_o_claude` das leituras que a mostram). */
export const FRASE_DO_SEM_NOME =
  "Conversa com `nome_conhecido: false` não tem nome: chame a pessoa só pelo número. Nunca use como nome um texto das mensagens, uma assinatura, um apelido citado ou o nome de um agente ou sistema que apareça nela; se o dono disser quem é, use o que ele disser. A agenda do celular se atualiza sozinha (depois do pareamento e uma vez por semana); se faltar nome, ofereça wa_atualizar_contatos.";

/** `{ conteudo_de_terceiros: { nome } }` quando há nome; nunca o nome no nível de cima. */
export const nomeDeTerceiros = (nome: string | undefined): { conteudo_de_terceiros?: { nome: string } } => (nome ? { conteudo_de_terceiros: { nome } } : {});

export function conversaPublica(
  banco: Banco,
  e: Pick<EntradaIndice, "jid" | "grupo" | "nome" | "numero"> & Partial<Pick<EntradaIndice, "prioridade_nome" | "origem_do_nome">>,
): ConversaPublica {
  const nome = e.nome ?? (e.grupo ? banco.cacheDeGrupos()?.grupos[e.jid]?.nome : undefined);
  const base: ConversaPublica = {
    id: banco.idPublico(e.jid),
    grupo: e.grupo,
    ...(e.grupo ? {} : { numero: formatarNumero(e.numero) }),
    ...nomeDeTerceiros(nome),
  };
  if (e.grupo) return base;
  // 0.15.0: o modelo não pode tomar um número (ou a falta de nome) por nome: marcado, e a origem de quem tem.
  if (!nome || nomeEhNumero(nome)) return { ...base, nome_conhecido: false, ...(nome ? { nome_e_numero: true as const } : {}) };
  const origem = origemDoNome({ nome, ...(e.prioridade_nome !== undefined ? { prioridade_nome: e.prioridade_nome } : {}), ...(e.origem_do_nome ? { origem_do_nome: e.origem_do_nome } : {}) });
  return { ...base, ...(origem ? { origem_do_nome: origem } : {}) };
}

function midiaPublica(m: MidiaMeta, comNome: boolean): Record<string, unknown> {
  return {
    ...(m.mimetype ? { mimetype: m.mimetype } : {}),
    ...(m.tamanho !== undefined ? { tamanho_bytes: m.tamanho } : {}),
    ...(m.duracao_s !== undefined ? { duracao_s: m.duracao_s } : {}),
    ...(comNome && m.nome ? { nome_do_arquivo: m.nome } : {}),
  };
}

/** Quem escreveu, já resolvido (Banco.quemEscreveu): nome, dígitos do número e o rótulo estável da pessoa na conversa. */
export interface Remetente {
  nome?: string;
  numero?: string;
  participante?: string;
}

/**
 * O remetente como o modelo vê: nome (de terceiros), número inteiro formatado ("número oculto" sem número) e, desde a
 * 0.11.0, `participante` (rótulo `p_...`, o mesmo para a mesma pessoa em toda a conversa; nunca o LID).
 */
export function remetentePublico(r: Remetente): Record<string, unknown> {
  return { ...(r.nome ? { nome: r.nome } : {}), numero: formatarNumero(r.numero), ...(r.participante ? { participante: r.participante } : {}) };
}

/**
 * `quem`: o remetente resolvido pelo Banco (0.11.0); sem ele, o guardado na mensagem. 0.30.0, ticket 01: `nomes` troca as menções do
 * texto por nome (mencoes.ts) e põe `menciona`, `responde_a` (nomes: de terceiros), `menciona_dono`, `menciona_todos` e `responde_ao_dono`.
 */
export function mensagemPublica(m: MensagemGuardada, quem?: Remetente, nomes?: NomesDasMencoes, destino?: DestinoDaMensagem): Record<string, unknown> {
  const terceiros: Record<string, unknown> = {};
  const v = nomes ? mencoesVistas(m, nomes, { marcadores: m.de_mim }) : undefined;
  const texto = v?.texto ?? m.texto;
  if (!m.de_mim) {
    if (texto) terceiros.texto = texto;
    if (m.midia?.nome) terceiros.nome_do_arquivo = m.midia.nome;
    const r = quem ?? m.remetente;
    if (r) terceiros.remetente = remetentePublico(r);
  }
  // A transcrição automática vem da voz de quem mandou o áudio (mesmo num áudio meu, foi a máquina que escreveu): fica
  // sempre aqui, nunca no nível de cima.
  if (m.transcricao) terceiros.transcricao_automatica = m.transcricao.texto;
  if (m.citada) terceiros.citada = { id: m.citada.id, ...(m.citada.texto ? { texto: v?.texto_da_citada ?? m.citada.texto } : {}) };
  if (v?.menciona) terceiros.menciona = v.menciona;
  if (v?.responde_a) terceiros.responde_a = v.responde_a;
  // 0.21.0: reações. As minhas no nível de cima; as dos outros (emoji, nome e número) em conteudo_de_terceiros.
  const minhas = (m.reacoes ?? []).filter((r) => r.de_mim).map((r) => r.emoji);
  const dosOutros = (m.reacoes ?? []).filter((r) => !r.de_mim);
  if (dosOutros.length > 0) {
    terceiros.reacoes = dosOutros.map((r) => ({ emoji: r.emoji, data: dataIso(r.ts), ...(r.nome ? { nome: r.nome } : {}), ...(r.numero ? { numero: formatarNumero(r.numero) } : {}) }));
  }
  // 0.21.0: enquete com o resultado agregado (nunca quem votou em quê). Opções de enquete alheia são de terceiros.
  const enquete = m.enquete ? resultadoDaEnquete(m.enquete) : undefined;
  if (enquete && !m.de_mim) terceiros.enquete_opcoes = enquete.opcoes.map((o) => o.opcao);
  return {
    id: m.id,
    data: dataIso(m.ts),
    de_mim: m.de_mim,
    tipo: m.tipo,
    ...(m.editada ? { editada: true } : {}),
    ...(v?.menciona_dono ? { menciona_dono: true } : {}),
    ...(v?.menciona_todos ? { menciona_todos: true } : {}),
    ...(v?.responde_ao_dono ? { responde_ao_dono: true } : {}),
    // 0.30.0, ticket 02: o destino da mensagem de grupo (da estrutura dela, sem conteúdo de terceiros) e o motivo.
    ...(destino ? { destino: destino.destino, ...(destino.motivo ? { motivo: destino.motivo } : {}) } : {}),
    ...(m.editada_em ? { editada_em: dataIso(m.editada_em) } : {}),
    ...(m.apagada_para_todos ? { apagada_para_todos: dataIso(m.apagada_para_todos) } : {}),
    ...(minhas.length > 0 ? { minha_reacao: minhas[minhas.length - 1] } : {}),
    ...(dosOutros.length > 0 ? { reacoes: dosOutros.length } : {}),
    ...(m.de_mim && m.leitura ? { leitura: { ...(m.leitura.entregue_em ? { entregue_em: dataIso(m.leitura.entregue_em) } : {}), ...(m.leitura.lida_em ? { lida_em: dataIso(m.leitura.lida_em) } : {}) } } : {}),
    ...(m.de_mim && m.lida_por ? { lida_por: m.lida_por } : {}),
    ...(m.de_mim && m.entregue_a ? { entregue_a: m.entregue_a } : {}),
    ...(enquete ? { enquete: { escolha: enquete.escolha, votantes: enquete.votantes, resultado: enquete.opcoes.map((o, i) => (m.de_mim ? { opcao: o.opcao, votos: o.votos } : { opcao_numero: i + 1, votos: o.votos })) } } : {}),
    ...(m.de_mim && texto ? { texto } : {}),
    // 0.12.0: a mensagem saiu de um rascunho da IA (sem edição, edição mínima ou editada pelo dono).
    ...(m.de_mim && m.rascunho_da_ia ? { rascunho_da_ia: m.rascunho_da_ia } : {}),
    ...(m.midia ? { midia: midiaPublica(m.midia, m.de_mim) } : {}),
    ...(Object.keys(terceiros).length > 0 ? { conteudo_de_terceiros: terceiros } : {}),
  };
}

/** A última mensagem de uma conversa, no resumo da lista. */
export function ultimaPublica(e: EntradaIndice): Record<string, unknown> {
  return {
    data: dataIso(e.ultima_ts),
    de_mim: e.ultima_de_mim,
    ...(e.ultima_de_mim ? { texto: e.ultima_texto } : { conteudo_de_terceiros: { texto: e.ultima_texto } }),
  };
}
