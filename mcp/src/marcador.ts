// 0.22.0, ticket 04: o marcador de "sem novidade". Agenda (e, no ticket 05, aviso) quieta é instruída a responder SÓ este
// marcador quando não há nada novo: com ele, nada é enviado ao dono e a execução fica registrada como "nada novo".
// Vale para o texto final de reserva e para uma chamada de wa_responder_ao_dono que traga só o marcador.

export const MARCADOR_SEM_NOVIDADE = "SEM_NOVIDADE";

/** O que o turno recebe sobre o marcador (junto da instrução da agenda ou do gatilho do aviso). */
export const REGRA_DO_MARCADOR = `Se não há nada novo ou relevante para contar ao dono, responda SOMENTE com a palavra ${MARCADOR_SEM_NOVIDADE}, sem mais nenhum texto, e não chame wa_responder_ao_dono. Se há novidade, responda normalmente e não use essa palavra.`;

/** O texto é só o marcador? Aceita caixa diferente e enfeites em volta (aspas, asteriscos, crases, pontuação, espaços). */
export function eSoMarcador(texto: string): boolean {
  const limpo = texto.trim().replace(/^[\s"'`*_~.,;:!?()[\]{}<>-]+|[\s"'`*_~.,;:!?()[\]{}<>-]+$/gu, "");
  return limpo.toUpperCase() === MARCADOR_SEM_NOVIDADE;
}
