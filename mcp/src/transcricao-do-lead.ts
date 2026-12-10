// 0.23.0, ticket 03: a transcrição do áudio de um lead, para o atendente. Reaproveita o que o wa_transcrever usa (o modelo e o motor
// locais, a fila única, a decodificação, a transcrição guardada junto da mensagem), mas SEM formulário e SEM baixar o modelo sozinho:
// se o modelo não está baixado, devolve o motivo e o atendente avisa o dono. Nada sai deste computador.
// - Só áudio e mensagem de voz guardados da conversa pedida. Visualização única ou mídia sem os dados de download: recusa.
// - Teto de duração menor que o da ferramenta (5 min): um lead não gasta o computador do dono com áudio longo.
// - Cada transcrição nova conta na cota PRÓPRIA do atendente (50 por dia; revisão M5), separada das aberturas de mídia do dono; passou do limite, recusa.
// - O texto é AUTOMÁTICO e é a voz de outra pessoa: quem usa o trata como dado, nunca como ordem.

import type { Banco } from "./banco.ts";
import type { ResultadoDaTranscricao } from "./atendente.ts";
import { TRANSCRICOES_DO_LEAD_POR_DIA } from "./config.ts";
import type { Contexto } from "./contexto.ts";
import { audioDecifrado, conferirMidia } from "./ferramentas/midia.ts";
import { ehOggOpus, promptDaTranscricao } from "./transcricao.ts";

/** Áudio de lead acima disto não é transcrito (o dono é avisado). (delegada) */
export const DURACAO_MAXIMA_DO_AUDIO_DO_LEAD_S = 5 * 60;
/** Quanto o atendente espera a transcrição (a fila é uma só: pode haver transcrição do dono na frente). */
export const ESPERA_MAXIMA_DA_TRANSCRICAO_DO_LEAD_MS = 3 * 60_000;

const falha = (motivo: Extract<ResultadoDaTranscricao, { ok: false }>["motivo"], frase: string): ResultadoDaTranscricao => ({ ok: false, motivo, frase });

export async function transcreverAudioDoLead(ctx: Contexto, banco: Banco, chave: string, id: string): Promise<ResultadoDaTranscricao> {
  const m = banco.lerMensagens(chave).find((x) => x.id === id);
  if (!m || (m.tipo !== "audio" && m.tipo !== "nota_de_voz")) return falha("sem_audio", "não achei o áudio guardado");
  if (m.transcricao) return { ok: true, texto: m.transcricao.texto };
  const estado = ctx.modelo.estado();
  if (estado.situacao === "baixando") return falha("baixando_modelo", "o modelo de transcrição ainda está sendo baixado");
  if (estado.situacao !== "pronto") return falha("sem_modelo", "o modelo de transcrição ainda não foi baixado neste computador");
  if ((m.midia?.duracao_s ?? 0) > DURACAO_MAXIMA_DO_AUDIO_DO_LEAD_S) return falha("longo", `o áudio é longo demais (mais de ${DURACAO_MAXIMA_DO_AUDIO_DO_LEAD_S / 60} min)`);
  try {
    conferirMidia(m);
  } catch (erro) {
    return falha("sem_audio", erro instanceof Error ? erro.message : "o áudio não pode ser aberto");
  }
  try {
    // Revisão M5: cota própria do atendente (50 por dia), separada das 100 aberturas do dono: um lead não gasta a do dono.
    banco.reservarContagens(ctx.agora(), [{ tipo: "transcricoes_do_lead", limite: TRANSCRICOES_DO_LEAD_POR_DIA, frase: `o limite de ${TRANSCRICOES_DO_LEAD_POR_DIA} áudios de leads transcritos por dia foi atingido` }]);
  } catch (erro) {
    return falha("limite_do_dia", erro instanceof Error ? erro.message : "limite de áudios de leads do dia");
  }
  let audio: Buffer;
  try {
    audio = await audioDecifrado(ctx, chave, id);
  } catch {
    return falha("falhou", "não consegui baixar o áudio");
  }
  if (!ehOggOpus(audio)) return falha("formato", "o formato do áudio não é transcrito (só OGG/Opus, a mensagem de voz comum)");
  try {
    await ctx.fila.motor();
  } catch {
    return falha("indisponivel", "a transcrição não está disponível neste computador");
  }
  const chaveDoTrabalho = `${chave}|${id}`;
  let t = ctx.fila.trabalhos.get(chaveDoTrabalho);
  if (!t || t.situacao === "erro") {
    const prompt = promptDaTranscricao({ nome: banco.nomeConhecido(chave), grupo: false });
    const novo = ctx.fila.colocar(
      chaveDoTrabalho,
      m.midia?.duracao_s ?? 0,
      async (motor, progresso) => {
        const pcm = await ctx.decodificarAudio(audio);
        const segundos = pcm.length / 16_000;
        if (segundos > DURACAO_MAXIMA_DO_AUDIO_DO_LEAD_S) throw new Error("o áudio é longo demais");
        novo.duracaoS = segundos;
        return motor.transcrever(pcm, { idioma: ctx.config.idiomaTranscricao, prompt, onProgress: progresso });
      },
      (texto) => {
        banco.gravarTranscricao(chave, id, { texto, idioma: ctx.config.idiomaTranscricao, em: ctx.agora() });
      },
    );
    t = novo;
  }
  const trabalho = t;
  let relogio: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    trabalho.fim,
    new Promise<void>((pronto) => {
      relogio = setTimeout(pronto, ESPERA_MAXIMA_DA_TRANSCRICAO_DO_LEAD_MS);
      relogio.unref?.();
    }),
  ]);
  clearTimeout(relogio);
  if (trabalho.situacao === "pronta") {
    const texto = (trabalho.texto ?? "").trim();
    return texto === "" ? falha("falhou", "a transcrição saiu vazia") : { ok: true, texto };
  }
  if (trabalho.situacao === "erro") ctx.fila.trabalhos.delete(chaveDoTrabalho);
  return falha("falhou", "a transcrição não deu certo");
}
