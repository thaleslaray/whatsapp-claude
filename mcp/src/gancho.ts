// 0.32.0, ticket 02: o gancho do plugin que libera só as leituras (spec 0.32.0, "O gancho das leituras").
// O plugin do Claude Code traz um gancho PreToolUse (`plugin/hooks/hooks.json`, script `plugin/hooks/liberar-leituras.mjs`) que
// devolve `allow` só para as ferramentas desta lista, nos três nomes do servidor. O script não depende do build nem deste código:
// ele lê `plugin/hooks/leituras.json`, que o build gera daqui (scripts/gerar-gancho.ts) a partir do `tools/list` do servidor pronto.
// Um teste (test/v0320-gancho.test.ts) prova que o arquivo é igual às leituras registradas.

import { FERRAMENTAS_COM_FORMULARIO } from "./escrita.ts";
import {
  FERRAMENTA_DA_CONVERSA_DA_FICHA,
  FERRAMENTA_ENTREGAR_RESUMO,
  FERRAMENTA_PERGUNTAR_AO_LEITOR,
  FERRAMENTA_PROPOR_MENSAGEM,
  FERRAMENTAS_DA_SALA,
  FERRAMENTAS_DO_ATENDENTE,
  FERRAMENTAS_DO_LEITOR,
  NOME_DA_EXTENSAO_NA_ABA_CODE,
  NOME_DO_SERVIDOR_DO_PLUGIN,
  NOME_NA_CONFIGURACAO_GERAL,
} from "./robo.ts";

/**
 * Os três nomes com que o Claude Code chama o servidor (`mcp__<nome>__wa_…`): o do plugin, a cópia `whatsapp` da configuração do
 * Claude Code (0.28.1, enquanto existir) e a extensão do Desktop dentro da aba Code. O servidor do turno do robô (`wa`) nunca.
 */
export const SERVIDORES_DO_GANCHO: readonly string[] = [NOME_DO_SERVIDOR_DO_PLUGIN, NOME_NA_CONFIGURACAO_GERAL, NOME_DA_EXTENSAO_NA_ABA_CODE];

/**
 * As ferramentas que só existem dentro dos turnos do robô (spec: "não entram no gancho"). As leituras: as do atendente, da sala, do
 * leitor de grupos e a conversa da ficha de jeito, que fora do turno recusam ("só existe dentro de um turno"). As outras (perguntar ao
 * leitor, propor mensagem, responder ao dono, entregar o resumo de insights) são do turno principal e não são leituras: ficam fora de
 * qualquer jeito, e estão aqui para a lista não depender só da marca.
 * Ficam DENTRO as de jeito (wa_meu_jeito, wa_exemplos_do_meu_jeito, wa_como_eu_respondi) e wa_novidades_dos_insights: os turnos as
 * usam, mas elas valem também para o dono na aba Code, sem turno (docs/decisoes.md, ticket 02 da 0.32.0).
 */
export const SO_NOS_TURNOS_FECHADOS: ReadonlySet<string> = new Set([
  ...FERRAMENTAS_DO_ATENDENTE,
  ...FERRAMENTAS_DA_SALA,
  ...FERRAMENTAS_DO_LEITOR,
  FERRAMENTA_DA_CONVERSA_DA_FICHA,
  FERRAMENTA_PERGUNTAR_AO_LEITOR,
  FERRAMENTA_PROPOR_MENSAGEM,
  "wa_responder_ao_dono",
  FERRAMENTA_ENTREGAR_RESUMO,
]);

/** Uma ferramenta como o `tools/list` a descreve (só o que a lista usa). */
export interface FerramentaListada {
  name: string;
  annotations?: { readOnlyHint?: boolean | undefined } | undefined;
}

/**
 * As leituras do gancho, em ordem: as marcadas como só leitura (`readOnlyHint: true`, o que `registrarLeitura` põe), menos as dos
 * turnos fechados. Sem a marca, com a marca falsa ou na lista do formulário: fora. Uma escrita nova nunca entra sem querer.
 */
export function leiturasDoGancho(ferramentas: readonly FerramentaListada[]): string[] {
  return [...new Set(ferramentas.filter((f) => f.annotations?.readOnlyHint === true).map((f) => f.name))]
    .filter((n) => n.startsWith("wa_") && !SO_NOS_TURNOS_FECHADOS.has(n) && !FERRAMENTAS_COM_FORMULARIO.has(n))
    .sort();
}

/** O conteúdo de `plugin/hooks/leituras.json`, que o script do gancho lê. */
export function listaDoGancho(ferramentas: readonly FerramentaListada[]): { gerado: string; servidores: string[]; leituras: string[] } {
  return {
    gerado: "Gerado por `npm run build` (mcp/scripts/gerar-gancho.ts): as ferramentas marcadas como só leitura, menos as dos turnos fechados do robô. Não edite à mão.",
    servidores: [...SERVIDORES_DO_GANCHO],
    leituras: leiturasDoGancho(ferramentas),
  };
}

/**
 * O matcher do `hooks.json`: só os três nomes, e só as ferramentas `wa_` (o Claude Code testa com `RegExp.test`, sem âncora; daí o
 * `^`). Quem decide é o script, pela lista; o matcher só evita subir o node para as outras ferramentas.
 */
export const MATCHER_DO_GANCHO = `^mcp__(${SERVIDORES_DO_GANCHO.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})__wa_`;
