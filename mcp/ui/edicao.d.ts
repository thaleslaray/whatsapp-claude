export function codigoDeConversa(codigo: string): string;
export function mensagemDeConfirmacao(id: string, codigo: string): string;
export function confirmacaoPeloChat(id: string, codigo: string): string;
export interface AlvoETerceiros {
  alvo?: string;
  conteudo_de_terceiros?: { nome?: string; [campo: string]: unknown };
}
export function destinatario(sc: AlvoETerceiros): string;
export function separarDetalhes(linhas: unknown): { aVista: string[]; recolhidas: string[] };
export function destaqueParaMostrar(sc: { destaque?: unknown } | null | undefined): string;
export function serializarLote(enviar: boolean[], mensagens: string[][]): string;
export function lerLote(texto: string): { enviar: boolean[]; mensagens: string[][] };
