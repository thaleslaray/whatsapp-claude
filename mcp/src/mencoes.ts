// 0.30.0, ticket 01: como as menções aparecem para a IA. O WhatsApp põe no texto só "@" mais o código de quem foi marcado (os dígitos do
// número ou do LID); a lista de quem foi marcado vem à parte (`mentionedJid`) e a extensão a guarda (`MensagemGuardada.mencoes`). Aqui o
// "@<código>" vira nome:
// - o dono: "@você (o dono)" (pelo LID e pelo número em E.164, como o app do WhatsApp compara);
// - outra pessoa: o nome conhecido (agenda e nomes guardados, pelo número ou pelo LID ligado ao número) ou o nome público que ela usou no
//   grupo; sem nome de verdade, "@alguém". Nunca um número.
// Mensagem antiga (sem `mencoes`): o texto fica como está, menos o "@<dígitos>" do número ou do LID do dono, que vira "@você (o dono)".
// O nome de outra pessoa é conteúdo de terceiros: quem mostra põe em `conteudo_de_terceiros`. No texto do próprio dono (que sai no nível
// de cima), a menção a outra pessoa vira "@pessoa N", o N-ésimo nome de `menciona` (opção `marcadores`).

import { nomeEhNumero, type Banco, type MensagemGuardada } from "./banco.ts";
import { e164, ehLid, normalizar, numeroDe } from "./jid.ts";
import type { Sessao } from "./sessao.ts";

export const VOCE_O_DONO = "você (o dono)";
export const ALGUEM = "alguém";
/** O nome de quem foi mencionado vai cortado neste tamanho. */
const TAMANHO_DO_NOME = 60;
/** No máximo tantos nomes em `menciona`. */
const MAXIMO_NA_LISTA = 20;
/** "@" + o código (só dígitos), sem letra, número, "_" ou "@" colados antes (e-mail, outra menção). */
const MENCAO_NO_TEXTO = /(^|[^\p{L}\p{N}_@])@(\d{5,20})(?!\d)/gu;

/** 0.30.0, ticket 01: como ler as menções (no `para_o_claude` das leituras que as mostram). */
export const FRASE_DAS_MENCOES =
  'Menções: no texto de outra pessoa aparecem com o nome ("@você (o dono)", "@Fulano" ou "@alguém", se não há nome); no texto do dono, a menção a outra pessoa aparece como "@pessoa N", o N-ésimo nome de conteudo_de_terceiros.menciona. `menciona_dono`, `menciona_todos` (o "@todos") e `responde_ao_dono` vêm da própria mensagem do WhatsApp; `responde_a` diz quem escreveu a mensagem respondida.';

/** A mensagem tem dados de menção ou de quem escreveu a citada (a leitura explica como lê-los). */
export const temMencao = (m: Pick<MensagemGuardada, "mencoes" | "menciona_todos" | "citada">): boolean => (m.mencoes?.length ?? 0) > 0 || m.menciona_todos === true || m.citada?.autor !== undefined;

/** A conta do dono: os dígitos do número e o LID (`...@lid`). */
export interface ContaDoDono {
  numero?: string;
  lid?: string;
  /** 0.30.0, ticket 02: o nome da conta (o chamado direto pelo nome, no destino da mensagem). */
  nome?: string;
}

/** A conta do dono pela sessão (número e LID das credenciais). Sem sessão ou com erro: vazia (só os dados guardados valem). */
export async function contaDaSessao(sessao: Pick<Sessao, "pareada" | "dono" | "lidDoDono">): Promise<ContaDoDono> {
  try {
    if (!(await sessao.pareada())) return {};
    const [{ numero, nome }, lid] = await Promise.all([sessao.dono(), sessao.lidDoDono()]);
    return { ...(numero ? { numero } : {}), ...(lid ? { lid } : {}), ...(nome ? { nome } : {}) };
  } catch {
    return {};
  }
}

/** Quem é quem, para trocar as menções: o dono e os nomes. */
export interface NomesDasMencoes {
  /** Este jid (número ou LID) é o dono? */
  ehDono(jid: string): boolean;
  /** Estes dígitos (de um "@<dígitos>" no texto) são o número ou o LID do dono? */
  digitosDoDono(digitos: string): boolean;
  /** O nome de quem tem este jid (e, se guardado, este número); undefined se não há nome de verdade. */
  nome(jid: string, numero?: string): string | undefined;
}

type BancoDosNomes = Pick<Banco, "numeroDoLid" | "nomeConhecido" | "lidDoNumero">;

const pn = (digitos: string): string => `${digitos}@s.whatsapp.net`;

function nomeLimpo(nome: string | undefined): string | undefined {
  const limpo = (nome ?? "").replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim();
  if (limpo === "" || nomeEhNumero(limpo)) return undefined;
  return [...limpo].length > TAMANHO_DO_NOME ? [...limpo].slice(0, TAMANHO_DO_NOME).join("") : limpo;
}

/**
 * Quem é quem nesta leitura: o dono pela conta (o LID da sessão, o LID que o mapa liga ao número dele e o número em E.164, inclusive o
 * que o mapa dá para um LID) e os nomes pelo banco e pelos nomes públicos vistos em `mensagens` (as da conversa lida).
 */
export function nomesDasMencoes(banco: BancoDosNomes, conta: ContaDoDono, mensagens: readonly MensagemGuardada[] = []): NomesDasMencoes {
  const meuNumero = e164(conta.numero);
  const meusLids = new Set<string>();
  if (conta.lid) meusLids.add(normalizar(conta.lid));
  const lidPeloMapa = conta.numero ? banco.lidDoNumero(pn(conta.numero)) : undefined;
  if (lidPeloMapa) meusLids.add(lidPeloMapa);
  const publicos = new Map<string, string>();
  for (const m of mensagens) {
    const nome = m.de_mim ? undefined : m.remetente?.nome;
    if (!nome) continue;
    if (m.remetente?.numero) publicos.set(pn(m.remetente.numero), nome);
    if (m.participante) publicos.set(normalizar(m.participante), nome);
  }
  const numeroDoJid = (j: string): string | undefined => numeroDe(j) ?? (ehLid(j) ? numeroDe(banco.numeroDoLid(j)) : undefined);
  const ehDono = (jid: string): boolean => {
    const j = normalizar(jid);
    if (meusLids.has(j)) return true;
    return meuNumero !== undefined && e164(numeroDoJid(j)) === meuNumero;
  };
  return {
    ehDono,
    digitosDoDono: (d) => ehDono(`${d}@lid`) || ehDono(pn(d)),
    nome(jid, numeroGuardado) {
      const j = normalizar(jid);
      const numero = numeroGuardado ?? numeroDoJid(j);
      const candidatos = [numero ? banco.nomeConhecido(pn(numero)) : undefined, banco.nomeConhecido(j), numero ? publicos.get(pn(numero)) : undefined, publicos.get(j)];
      for (const c of candidatos) {
        const n = nomeLimpo(c);
        if (n) return n;
      }
      return undefined;
    },
  };
}

/** O que a IA vê das menções de uma mensagem. Os nomes (`menciona`, `responde_a`, o texto) são de terceiros. */
export interface MencoesVistas {
  /** O texto com as menções trocadas (undefined sem texto). */
  texto?: string;
  /** O texto da citada, com o "@<dígitos>" do dono trocado. */
  texto_da_citada?: string;
  /** Quem foi mencionado, na ordem: "você (o dono)", o nome ou "alguém". */
  menciona?: string[];
  menciona_dono?: true;
  menciona_todos?: true;
  /** A quem a mensagem responde (o autor da citada): "você (o dono)", o nome ou "alguém". */
  responde_a?: string;
  responde_ao_dono?: true;
}

/**
 * As menções de uma mensagem como a IA as vê. `marcadores`: o texto é do dono e sai no nível de cima, então a menção a outra pessoa vira
 * "@pessoa N" (o N-ésimo de `menciona`) em vez do nome.
 */
export function mencoesVistas(m: Pick<MensagemGuardada, "texto" | "mencoes" | "menciona_dono" | "menciona_todos" | "citada">, nomes: NomesDasMencoes, o: { marcadores?: boolean } = {}): MencoesVistas {
  const lista = (m.mencoes ?? []).map((x) => {
    const dono = x.dono === true || nomes.ehDono(x.jid);
    return { usuario: x.jid.split("@")[0]!, numero: x.numero, dono, rotulo: dono ? VOCE_O_DONO : (nomes.nome(x.jid, x.numero) ?? ALGUEM) };
  });
  const trocar = (texto: string, comLista: boolean): string =>
    texto.replace(MENCAO_NO_TEXTO, (tudo, antes: string, digitos: string) => {
      const i = comLista ? lista.findIndex((l) => l.usuario === digitos || l.numero === digitos) : -1;
      if (i >= 0) return `${antes}@${lista[i]!.dono ? VOCE_O_DONO : o.marcadores ? `pessoa ${i + 1}` : lista[i]!.rotulo}`;
      if (nomes.digitosDoDono(digitos)) return `${antes}@${VOCE_O_DONO}`;
      return tudo;
    });
  const autor = m.citada?.autor;
  const respondeAoDono = autor !== undefined && (m.citada?.do_dono === true || nomes.ehDono(autor));
  return {
    ...(m.texto !== undefined ? { texto: trocar(m.texto, true) } : {}),
    ...(m.citada?.texto !== undefined ? { texto_da_citada: trocar(m.citada.texto, false) } : {}),
    ...(lista.length > 0 ? { menciona: lista.slice(0, MAXIMO_NA_LISTA).map((l) => l.rotulo) } : {}),
    ...(m.menciona_dono === true || lista.some((l) => l.dono) ? { menciona_dono: true as const } : {}),
    ...(m.menciona_todos === true ? { menciona_todos: true as const } : {}),
    ...(autor !== undefined ? { responde_a: respondeAoDono ? VOCE_O_DONO : (nomes.nome(autor) ?? ALGUEM) } : {}),
    ...(respondeAoDono ? { responde_ao_dono: true as const } : {}),
  };
}

/**
 * Os textos de uma mensagem como a IA pode tê-los visto: a citação de um compromisso vale contra eles. De outra pessoa, com os nomes; do
 * dono, só com "@pessoa N" (revisão 06, M1: a citação de uma mensagem do dono sai no nível de cima do wa_memoria, e o nome de outra pessoa
 * não pode subir por ela).
 */
export function textosVistos(m: Pick<MensagemGuardada, "texto" | "mencoes" | "menciona_dono" | "menciona_todos" | "citada" | "de_mim">, nomes: NomesDasMencoes): string[] {
  if (m.texto === undefined) return [];
  const visto = mencoesVistas(m, nomes, { marcadores: m.de_mim }).texto!;
  return visto === m.texto ? [] : [visto];
}
