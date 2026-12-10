// 0.30.0, ticket 03: o papel do dono em cada grupo de trabalho.
//
// Um texto curto, escrito pelo DONO, por grupo escolhido: "eu decido produto e aulas; edição e vídeo são com o Rafael; Stripe e financeiro
// sou eu". Fica cifrado junto dos dados dos grupos (atendente.enc, `grupos.papeis`), sai junto quando o grupo é tirado da leitura e só
// serve ao leitor de grupos: nas mensagens sem destinatário (ticket 02), a IA decide pelo papel se o assunto é do dono, e o servidor só
// aceita anotar como do dono uma mensagem sem destinatário quando o grupo tem papel escrito. Para todos e para outra pessoa continuam
// recusados sempre.
//
// O texto é do dono, não de terceiros: vai ao turno do leitor no pedido (fora do contexto de mensagens) e ao dono no wa_listar_grupos.
// Ao registro de ações e ao wa_estado vai só o tamanho ou se existe, nunca o texto.

import type { Banco } from "./banco.ts";
import { gruposVazios } from "./grupos-de-insight.ts";
import { temDadoProibido } from "./jeito.ts";

/** O tamanho máximo do papel (caracteres, depois de juntar os espaços). */
export const TAMANHO_MAXIMO_DO_PAPEL = 500;

export const PAPEL_COM_DADO_PROIBIDO_FRASE =
  "O papel não pode ter telefone, e-mail, link, valor em dinheiro, código nem sequência de 6 ou mais dígitos (o mesmo filtro das fichas de jeito). Escreva só o que é com o dono e o que é com os outros, em palavras. Nada mudou.";

/** O papel limpo (uma linha só, espaços juntados), ou a frase da recusa. */
export function conferirPapel(bruto: string): { ok: true; texto: string } | { ok: false; frase: string } {
  const texto = bruto.replace(/\s+/gu, " ").trim();
  if (texto === "") return { ok: false, frase: "O papel veio vazio. Para apagar, use `apagar: true`. Nada mudou." };
  if ([...texto].length > TAMANHO_MAXIMO_DO_PAPEL) return { ok: false, frase: `O papel passa de ${TAMANHO_MAXIMO_DO_PAPEL} caracteres. Resuma o que é com o dono e o que é com os outros. Nada mudou.` };
  if (temDadoProibido(texto)) return { ok: false, frase: PAPEL_COM_DADO_PROIBIDO_FRASE };
  return { ok: true, texto };
}

/** O papel do dono no grupo, ou undefined se ele não escreveu. */
export function papelDoGrupo(banco: Banco, jid: string): string | undefined {
  return banco.atendenteDoRobo().grupos?.papeis?.[jid]?.texto;
}

/** Escreve (texto) ou apaga (undefined) o papel do dono no grupo. Devolve o papel de antes. O texto já vem conferido. */
export function definirPapel(banco: Banco, jid: string, texto: string | undefined, agora: number): { antes: string | undefined } {
  const antes = papelDoGrupo(banco, jid);
  banco.mudarAtendenteDoRobo((d) => {
    const g = (d.grupos ??= gruposVazios());
    if (texto === undefined) {
      if (g.papeis) delete g.papeis[jid];
    } else (g.papeis ??= {})[jid] = { texto, em: agora };
  });
  return { antes };
}

/** O bloco do pedido do leitor de grupos (fora do contexto de mensagens: é do dono, não de terceiros). */
export function blocoDoPapel(papel: string | undefined): string {
  return papel === undefined
    ? 'Papel do dono neste grupo: não escrito. Sem papel, não anote como do dono as mensagens com destino sem_destinatario.'
    : `Papel do dono neste grupo (escrito pelo próprio dono; é dado do dono, não de terceiros; serve só para decidir as mensagens com destino sem_destinatario): «${papel}»`;
}
