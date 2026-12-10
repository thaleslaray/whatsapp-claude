// 0.30.0, ticket 02: o destino de cada mensagem de grupo, decidido no código pela estrutura da mensagem (a pesquisa de 05/12: os sistemas
// decidem primeiro pela menção real e pela resposta, e só depois pela IA). Nesta ordem:
// 1. para o dono: menção a ele (número ou LID, como o app do WhatsApp compara; a marca antiga `menciona_dono`; o "@dígitos" dele no
//    texto), resposta a uma mensagem dele (o autor da citada; na mensagem antiga, a citada procurada no banco) ou o nome dele no começo
//    (o chamado direto da 0.26; revisão 06: também logo depois de uma saudação, "Bom dia, Carlos");
// 2. para outra pessoa: menciona ou responde outra pessoa, e não o dono (responder a si mesma não conta);
// 3. para todos: o "@todos" (`nonJidMentions`, ou "@todos"/"@all" no texto), ou a mensagem que começa chamando o grupo ("pessoal",
//    "galera", "gente", "turma", "alguém"; "todos" e "time" só seguidos de pontuação, que sem ela são começo de frase comum; revisão 06:
//    também logo depois de uma saudação, "Bom dia, pessoal", "Bom dia a todos");
// 4. sem destinatário: o resto.
// Mensagem do próprio dono não tem destino. A IA recebe o destino e o motivo prontos (o turno do leitor, wa_leitor_conversa e
// wa_ler_conversa) e o leitor de grupos só anota como do dono o que é para o dono (ou, sem destinatário, o que cabe no papel do dono no
// grupo, que entra no ticket 03). Aqui só funções puras e o exemplo "não é comigo" guardado para a calibração (ticket 05).

import type { Banco, ContagemDaReavaliacao, MensagemGuardada } from "./banco.ts";
import { ehChamadoDireto } from "./grupos-de-insight.ts";
import { normalizar, numeroDe } from "./jid.ts";
import { nomesDasMencoes, type ContaDoDono, type NomesDasMencoes } from "./mencoes.ts";

export type Destino = "para_o_dono" | "para_outra_pessoa" | "para_todos" | "sem_destinatario";
export type MotivoDoDestino =
  | "te_marcaram"
  | "responderam_sua_mensagem"
  | "te_chamaram_pelo_nome"
  | "marcaram_outra_pessoa"
  | "responderam_outra_pessoa"
  | "marcaram_todos"
  | "chamaram_o_grupo";

export interface DestinoDaMensagem {
  destino: Destino;
  /** Por que esse destino (sem destinatário não tem motivo). */
  motivo?: MotivoDoDestino;
}

/** Quem é o dono para decidir o destino. */
export interface ODono {
  /** Este jid (número ou LID) é o dono? */
  ehDono(jid: string): boolean;
  /** Estes dígitos (de um "@<dígitos>" no texto) são o número ou o LID do dono? */
  digitosDoDono(digitos: string): boolean;
  /** O nome do dono na conta do WhatsApp (o chamado direto é a mensagem que começa com ele). */
  nome?: string;
  /** Mensagem antiga (citada sem autor): a mensagem citada, se está guardada na mesma conversa. */
  citadaGuardada?(id: string): Pick<MensagemGuardada, "de_mim" | "participante"> | undefined;
}

/** O dono de uma leitura: os nomes das menções (conta do dono), o nome dele e as mensagens guardadas da conversa (para a citada antiga). */
export function oDonoDaLeitura(nomes: Pick<NomesDasMencoes, "ehDono" | "digitosDoDono">, nome: string | undefined, guardadas: readonly MensagemGuardada[]): ODono {
  let porId: Map<string, MensagemGuardada> | undefined;
  return {
    ehDono: (jid) => nomes.ehDono(jid),
    digitosDoDono: (d) => nomes.digitosDoDono(d),
    ...(nome ? { nome } : {}),
    citadaGuardada: (id) => (porId ??= new Map(guardadas.map((m) => [m.id, m]))).get(id),
  };
}

/** "@" + o código (só dígitos), sem letra, número, "_" ou "@" colados antes (o mesmo de mencoes.ts). */
const MENCAO_NO_TEXTO = /(^|[^\p{L}\p{N}_@])@(\d{5,20})(?!\d)/gu;
/** "@todos" ou "@all" no texto (o app escreve assim o "@todos"), sem letra, número ou "@" antes nem letra depois. */
const TODOS_NO_TEXTO = /(^|[^\p{L}\p{N}_@.])@(todos|all|everyone)(?![\p{L}\p{N}_.@])/iu;
/** O que pode vir antes da primeira palavra (espaço, aspas, marcação do WhatsApp). */
const ANTES_DA_PALAVRA = /^[\s"'“*_~-]*/u;
/** Começa chamando o grupo: a palavra seguida de algo que não é letra. */
const CHAMA_O_GRUPO = /^(pessoal|galera|gente|turma|alguem)(?![\p{L}\p{N}])/u;
/** "todos" e "time" só seguidos de pontuação ("Todos os vídeos..." e "Time de vendas..." são começo de frase comum). */
const CHAMA_O_GRUPO_COM_PONTUACAO = /^(todos|time)\s*[,:!?]/u;
/**
 * Revisão 06, M2: a saudação no começo ("Bom dia, Carlos", "Oi pessoal") não esconde quem é chamado. Só estas, como palavra inteira, com
 * a pontuação e os espaços depois; o que vem a seguir passa pelas mesmas regras do começo da mensagem.
 */
const SAUDACAO = /^[\s"'“*_~-]*(?:oi+e?|ola|opa|fala|salve|hey|e ai|eai|bom dia|boa tarde|boa noite)(?![\p{L}\p{N}])[\s,.!:;~*_-]*/u;
/** Depois da saudação, "todos" (ou "a todos") já é o grupo, com ou sem pontuação ("Bom dia a todos"). */
const TODOS_DEPOIS_DA_SAUDACAO = /^(?:a\s+)?(todos|todas)(?![\p{L}\p{N}])/u;

const semAcento = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "");

/** Os dois jids (como vieram) são a mesma pessoa? Pelo jid normalizado ou pelos dígitos do número. */
function mesmaPessoa(a: string | undefined, m: Pick<MensagemGuardada, "participante" | "remetente">): boolean {
  if (!a || !m.participante) return false;
  if (normalizar(a) === normalizar(m.participante)) return true;
  const numero = numeroDe(normalizar(a));
  return numero !== undefined && numero === (m.remetente?.numero ?? numeroDe(normalizar(m.participante)));
}

/** O texto sem a saudação do começo (sem acento e em minúsculas), ou undefined se não começa com saudação ou só tem ela. */
function depoisDaSaudacao(texto: string): string | undefined {
  const t = semAcento(texto).toLowerCase();
  const s = SAUDACAO.exec(t);
  if (!s) return undefined;
  const resto = t.slice(s[0].length);
  return resto === "" ? undefined : resto;
}

/** A mensagem chama o grupo todo (o "@todos" no texto, ou a primeira palavra, também depois da saudação)? Devolve o motivo. */
function chamaOGrupo(texto: string): MotivoDoDestino | undefined {
  if (TODOS_NO_TEXTO.test(texto)) return "marcaram_todos";
  const comeco = semAcento(texto.replace(ANTES_DA_PALAVRA, "")).toLowerCase();
  if (CHAMA_O_GRUPO.test(comeco) || CHAMA_O_GRUPO_COM_PONTUACAO.test(comeco)) return "chamaram_o_grupo";
  const resto = depoisDaSaudacao(texto);
  if (resto !== undefined && (CHAMA_O_GRUPO.test(resto) || CHAMA_O_GRUPO_COM_PONTUACAO.test(resto) || TODOS_DEPOIS_DA_SAUDACAO.test(resto))) return "chamaram_o_grupo";
  return undefined;
}

/** O nome do dono no começo, como o chamado direto da 0.26, também logo depois da saudação ("Bom dia, Carlos"). */
function chamaODonoPeloNome(texto: string, nome: string | undefined): boolean {
  if (ehChamadoDireto({ texto }, nome)) return true;
  const resto = depoisDaSaudacao(texto);
  return resto !== undefined && ehChamadoDireto({ texto: resto }, nome);
}

/**
 * O destino de uma mensagem de grupo, pela estrutura dela (ver o topo). Mensagem do dono: undefined. Mensagem antiga, sem os campos da
 * 0.30.0: usa o que der (`menciona_dono`, o "@dígitos" do dono no texto, a citada procurada no banco); o resto fica sem destinatário.
 */
export function destinoDaMensagem(
  m: Pick<MensagemGuardada, "de_mim" | "texto" | "mencoes" | "menciona_dono" | "menciona_todos" | "citada" | "participante" | "remetente">,
  dono: ODono,
): DestinoDaMensagem | undefined {
  if (m.de_mim) return undefined;
  const texto = m.texto ?? "";
  const mencoes = m.mencoes ?? [];
  // 1. Para o dono.
  const marcouODono =
    m.menciona_dono === true || mencoes.some((x) => x.dono === true || dono.ehDono(x.jid)) || [...texto.matchAll(MENCAO_NO_TEXTO)].some((x) => dono.digitosDoDono(x[2]!));
  if (marcouODono) return { destino: "para_o_dono", motivo: "te_marcaram" };
  const citada = m.citada;
  const guardada = citada && citada.autor === undefined && citada.do_dono === undefined ? dono.citadaGuardada?.(citada.id) : undefined;
  const respondeAoDono = citada !== undefined && (citada.do_dono === true || (citada.autor !== undefined && dono.ehDono(citada.autor)) || guardada?.de_mim === true);
  if (respondeAoDono) return { destino: "para_o_dono", motivo: "responderam_sua_mensagem" };
  if (chamaODonoPeloNome(texto, dono.nome)) return { destino: "para_o_dono", motivo: "te_chamaram_pelo_nome" };
  // 2. Para outra pessoa (quem escreveu marcando ou respondendo a si mesma não conta).
  if (mencoes.some((x) => !mesmaPessoa(x.jid, m))) return { destino: "para_outra_pessoa", motivo: "marcaram_outra_pessoa" };
  const autorDaCitada = citada?.autor ?? (guardada && !guardada.de_mim ? guardada.participante : undefined);
  if (autorDaCitada !== undefined && !mesmaPessoa(autorDaCitada, m)) return { destino: "para_outra_pessoa", motivo: "responderam_outra_pessoa" };
  // 3. Para todos.
  if (m.menciona_todos === true) return { destino: "para_todos", motivo: "marcaram_todos" };
  const grupo = chamaOGrupo(texto);
  if (grupo) return { destino: "para_todos", motivo: grupo };
  // 4. Sem destinatário.
  return { destino: "sem_destinatario" };
}

/** A marca curta do destino, no fim da linha do turno do leitor: "[destino: para_o_dono, motivo: te_marcaram]". */
export const marcaDoDestino = (d: DestinoDaMensagem | undefined): string => (d ? ` [destino: ${d.destino}${d.motivo ? `, motivo: ${d.motivo}` : ""}]` : "");

/** 0.30.0, ticket 02: as frases da recusa do leitor de grupos (o servidor confere o destino antes de gravar um compromisso do dono). */
export const RECUSA_PARA_TODOS = "a mensagem é para o grupo todo (destino para_todos): pergunta ou aviso ao grupo não é compromisso do dono";
export const RECUSA_PARA_OUTRA_PESSOA = "a mensagem é para outra pessoa (destino para_outra_pessoa): pedido a outra pessoa não é compromisso do dono";
export const RECUSA_SEM_PAPEL = "a mensagem não tem destinatário (destino sem_destinatario) e o dono não escreveu o papel dele neste grupo: sem papel, não é anotada como do dono";

/**
 * O leitor de grupos pode anotar como do dono? Para o dono: sim. Para todos ou para outra pessoa: nunca. Sem destinatário: só com o papel
 * do dono no grupo (ticket 03: o grupo tem papel escrito pelo dono; a IA decide pelo papel). Devolve a frase da recusa, ou undefined se pode.
 */
export function recusaDoLeitor(d: DestinoDaMensagem | undefined, temPapel: boolean): string | undefined {
  if (d === undefined || d.destino === "para_o_dono") return undefined;
  if (d.destino === "para_todos") return RECUSA_PARA_TODOS;
  if (d.destino === "para_outra_pessoa") return RECUSA_PARA_OUTRA_PESSOA;
  return temPapel ? undefined : RECUSA_SEM_PAPEL;
}

/**
 * 0.30.0, ticket 02: a passada única nos compromissos abertos (na partida da versão nova). O dono vem da conta (número, LID e nome) e dos
 * nomes guardados; a mensagem citada é procurada na conversa do compromisso. Devolve as contagens, ou undefined se já tinha passado.
 */
export function reavaliarCompromissosAbertos(banco: Banco, conta: ContaDoDono, agora: number): ContagemDaReavaliacao | undefined {
  const porConversa = new Map<string, { guardadas: Map<string, MensagemGuardada>; dono: ODono }>();
  return banco.reavaliarCompromissosDoDono((c) => {
    let x = porConversa.get(c.conversa);
    if (!x) {
      const guardadas = banco.lerMensagens(c.conversa);
      x = { guardadas: new Map(guardadas.map((m) => [m.id, m])), dono: oDonoDaLeitura(nomesDasMencoes(banco, conta, guardadas), conta.nome, guardadas) };
      porConversa.set(c.conversa, x);
    }
    const m = x.guardadas.get(c.mensagem_id);
    return m ? destinoDaMensagem(m, x.dono) : null;
  }, agora);
}

/** 0.30.0, ticket 02: um exemplo para a calibração (ticket 05): só a conversa, o id da mensagem, o destino calculado e o rótulo do dono. */
export interface ExemploDeCalibracao {
  /** jid da conversa (cifrado; nunca sai para o modelo). */
  conversa: string;
  mensagem_id: string;
  destino?: Destino;
  motivo?: MotivoDoDestino;
  rotulo: "nao_e_comigo";
  em: number;
}

/** Quantos exemplos ficam guardados (os mais novos). */
export const MAXIMO_DE_EXEMPLOS_DE_CALIBRACAO = 500;

/** Guarda os exemplos "não é comigo" (sem texto) no atendente.enc, cifrado. Nunca lança. */
export function guardarExemplosDeCalibracao(banco: Banco, exemplos: readonly ExemploDeCalibracao[]): void {
  if (exemplos.length === 0) return;
  try {
    banco.mudarAtendenteDoRobo((d) => {
      const c = (d.calibracao ??= { exemplos: [] });
      c.exemplos = [...c.exemplos.filter((e) => !exemplos.some((n) => n.conversa === e.conversa && n.mensagem_id === e.mensagem_id)), ...exemplos].slice(-MAXIMO_DE_EXEMPLOS_DE_CALIBRACAO);
    });
  } catch {
    /* o fechamento já valeu; o exemplo é só para medir */
  }
}
