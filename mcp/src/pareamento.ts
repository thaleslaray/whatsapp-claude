// O pareamento por código (wa_parear e wa_estado). 0.31.0, ticket 01: o pareamento é só por código; o número chega pelo
// argumento do wa_parear ou pelo campo do formulário, e o código de 8 letras volta na resposta do sim (e no wa_estado
// enquanto vale). `numeroDoPareamento` e `ERRO_DO_NUMERO` vieram de `ui/pareamento.js`, a pasta da tela, que saiu do
// produto com a última tela (o QR).

import type { EstadoDaConexao } from "./transporte.ts";

export const ERRO_DO_NUMERO = "Digite o número do WhatsApp com DDI e DDD (de 10 a 15 dígitos, ex.: 5511999998888).";

/** O número do pareamento por código, só dígitos, ou null. Aceita espaços, parênteses, "+", ponto e hífen. */
export function numeroDoPareamento(texto: string | undefined | null): string | null {
  const d = String(texto ?? "").trim().replace(/[\s()+.-]/g, "");
  return /^\d{10,15}$/.test(d) ? d : null;
}

/** Onde o dono digita o código, no celular. */
export const ONDE_DIGITAR = "WhatsApp > Configurações > Aparelhos conectados > Conectar um aparelho > Conectar com número de telefone";

/**
 * 0.31.0, ticket 04 (revisão): o transporte está pareando e ainda não terminou (nem conectou, nem parou). Antes, a mesma
 * lista de situações estava no `iniciarPareamento` e no wa_parear.
 */
export function pareamentoEmAndamento(e: Pick<EstadoDaConexao, "situacao" | "pareando"> | undefined): boolean {
  return e?.pareando === true && ["conectando", "aguardando_qr", "aguardando_codigo", "reconectando"].includes(e.situacao);
}

/** O código que vale agora, com os segundos que faltam e onde digitar; undefined fora da espera do código. */
export function codigoEmAndamento(e: EstadoDaConexao | undefined, agora: number): { codigo_de_pareamento: string; segundos_restantes: number; onde_digitar: string } | undefined {
  if (e?.situacao !== "aguardando_codigo" || !e.codigo_de_pareamento) return undefined;
  const segundos = e.expira_em ? Math.max(0, Math.ceil((new Date(e.expira_em).getTime() - agora) / 1000)) : 0;
  return { codigo_de_pareamento: e.codigo_de_pareamento, segundos_restantes: segundos, onde_digitar: ONDE_DIGITAR };
}
