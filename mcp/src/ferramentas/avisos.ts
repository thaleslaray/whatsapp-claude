// 0.22.0, ticket 05: ferramentas dos avisos do robô.
// - wa_cobrar_resposta: marca (ou desmarca) uma conversa para o robô avisar quando uma mensagem do dono foi lida e ficou
//   sem resposta; sem `conversa`, lista as marcadas. Ação do dono, sem formulário: não envia nada a ninguém.
// - wa_preferencias_de_aviso: a ferramenta que o ROBÔ usa no turno (e o Claude no computador também) para ver e mudar as
//   preferências de aviso: pausar e retomar avisos, ligar e desligar cada tipo de gatilho, marcar e desmarcar conversa para
//   cobrar, pausar e retomar agendas. NÃO muda horas de silêncio nem limite diário (campos da extensão) e NÃO desliga o
//   alerta de restrição da conta: nem existe parâmetro para isso. Cada mudança vai para o registro, sem conteúdo.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { pausarAgendas, retomarAgendas } from "../agendas-do-robo.ts";
import { nomeDeTerceiros } from "../apresentacao.ts";
import {
  type ConfigDosAvisos,
  conversasParaCobrar,
  dataLocal,
  definirTipoDeAviso,
  desmarcarParaCobrar,
  estadoDosAvisos,
  lerAte,
  marcarParaCobrar,
  MAXIMO_DE_HORAS_DA_PAUSA,
  pausarAvisos,
  retomarAvisos,
  TIPOS_DE_AVISO,
} from "../avisos-do-robo.ts";
import type { Banco } from "../banco.ts";
import type { Config } from "../config.ts";
import type { Contexto } from "../contexto.ts";
import { registrarEscritaDireta, respostaJson } from "../respostas.ts";
import { FRASE_SEM_O_DONO } from "../robo.ts";

export const configDosAvisos = (c: Pick<Config, "horasDeSilencio" | "limiteDeAvisos" | "horasParaCobrar">): ConfigDosAvisos => ({
  silencio: c.horasDeSilencio,
  limite: c.limiteDeAvisos,
  horasParaCobrar: c.horasParaCobrar,
});

const NOME_DOS_TIPOS: Record<(typeof TIPOS_DE_AVISO)[number], string> = {
  lida_sem_resposta: "mensagem minha lida e sem resposta (conversas marcadas para cobrar)",
  compromisso: "compromisso com prazo hoje ou vencido",
  ligacao_perdida: "ligação perdida",
};

/** A conversa individual a marcar: por id, número ou nome. Lança com a frase se for grupo ou não existir. */
function acharConversaIndividual(banco: Banco, ref: string): { jid: string; nome?: string; id: string } {
  const e = banco.resolver(ref);
  if (e.grupo) throw new Error("Só conversa individual pode ser marcada para cobrar (o recibo de leitura de grupo não diz quem leu). Nada foi marcado.");
  const nome = e.nome ?? banco.nomeConhecido(e.jid);
  return { jid: e.jid, ...(nome ? { nome } : {}), id: banco.idPublico(e.jid) };
}

const marcadas = (banco: Banco): Array<Record<string, unknown>> =>
  conversasParaCobrar(banco).map((jid) => ({ id: banco.idPublico(jid), ...nomeDeTerceiros(banco.nomeConhecido(jid)) }));

export function registrarAvisos(server: McpServer, ctx: Contexto): void {
  registrarEscritaDireta(
    server,
    "wa_cobrar_resposta",
    { destrutiva: false, idempotente: true },
    {
      title: "Marcar uma conversa para cobrar resposta",
      description:
        "Marca (padrão) ou desmarca (`desmarcar: true`) uma conversa individual para o robô avisar o dono quando uma mensagem DELE for lida e ficar sem resposta por mais de X horas " +
        "(padrão 24, campo da extensão; só vale com o robô ligado e os avisos ligados). Sem `conversa`, lista as marcadas. Na hora, sem formulário: não envia nada a ninguém. " +
        'Exemplos: "me avisa se a Ana não responder", "para de cobrar a resposta do João".',
      inputSchema: z.strictObject({
        conversa: z.string().min(1).max(200).optional().describe("A conversa individual (id de wa_listar_conversas, número ou nome). Sem ela, lista as marcadas."),
        desmarcar: z.boolean().optional().describe("true tira a marca; sem ele, marca"),
      }),
    },
    async ({ conversa, desmarcar }) => {
      const { banco } = await ctx.nucleo();
      if (conversa === undefined) {
        const lista = marcadas(banco);
        return respostaJson({ conversas: lista, para_o_claude: `${lista.length} conversa(s) marcada(s) para cobrar resposta. Marcar: wa_cobrar_resposta com a conversa; tirar: com desmarcar.` });
      }
      const alvo = acharConversaIndividual(banco, conversa);
      const mudou = desmarcar ? desmarcarParaCobrar(banco, alvo.jid) : marcarParaCobrar(banco, alvo.jid);
      ctx.registro.gravar({ acao: "wa_cobrar_resposta", marcar: !desmarcar, mudou });
      return respostaJson({
        conversa: { id: alvo.id, ...nomeDeTerceiros(alvo.nome) },
        marcada: !desmarcar,
        para_o_claude: desmarcar
          ? mudou
            ? "Conversa desmarcada: o robô não cobra mais a resposta dela."
            : "A conversa já não estava marcada. Nada mudou."
          : mudou
            ? "Conversa marcada: o robô avisa o dono quando uma mensagem dele for lida e ficar sem resposta pelo prazo dos avisos."
            : "A conversa já estava marcada. Nada mudou.",
      });
    },
  );

  const ACOES = ["ver", "pausar_avisos", "retomar_avisos", "desligar_tipo", "ligar_tipo", "marcar_para_cobrar", "desmarcar_para_cobrar", "pausar_agendas", "retomar_agendas"] as const;
  registrarEscritaDireta(
    server,
    "wa_preferencias_de_aviso",
    { destrutiva: false, idempotente: true },
    {
      title: "Ver e mudar as preferências de aviso do robô",
      description:
        "Usada pelo robô do WhatsApp (e pelo Claude no computador) para ver e mudar, na hora e sem formulário, as preferências de aviso do dono. `acao`: " +
        "`ver` (estado dos avisos e a data e hora de agora); `pausar_avisos` (com `horas`, ou `ate`, ou sem prazo até `retomar_avisos`); `retomar_avisos`; " +
        "`desligar_tipo` e `ligar_tipo` (com `tipo`: lida_sem_resposta, compromisso ou ligacao_perdida); `marcar_para_cobrar` e `desmarcar_para_cobrar` (com `conversa`); " +
        "`pausar_agendas` e `retomar_agendas` (todas, ou a de `id`). NÃO muda as horas de silêncio nem o limite de avisos por dia (são campos da extensão) e NÃO desliga o alerta de " +
        "restrição da conta, que sempre avisa: não existe jeito de pedir isso aqui. Cada mudança vai para o registro, sem conteúdo. " +
        'Exemplos: "pausa avisos até amanhã", "para de me avisar", "não me avisa mais de ligação perdida", "volta a me avisar", "pausa minhas agendas".',
      inputSchema: z.strictObject({
        acao: z.enum(ACOES).describe("O que fazer"),
        tipo: z.enum(TIPOS_DE_AVISO).optional().describe("O tipo de gatilho (para desligar_tipo e ligar_tipo)"),
        conversa: z.string().min(1).max(200).optional().describe("A conversa individual (para marcar_para_cobrar e desmarcar_para_cobrar)"),
        horas: z.number().positive().max(MAXIMO_DE_HORAS_DA_PAUSA).optional().describe("Pausar avisos por tantas horas"),
        ate: z.string().min(8).max(20).optional().describe('Pausar avisos até "AAAA-MM-DD" (começo desse dia) ou "AAAA-MM-DDTHH:MM", no relógio do computador (a ação ver mostra agora)'),
        id: z.string().min(1).max(80).optional().describe("A agenda (wa_agendas) para pausar_agendas e retomar_agendas; sem ele, todas"),
      }),
    },
    async ({ acao, tipo, conversa, horas, ate, id }, chamada) => {
      // Revisão M1: turno de agenda ou aviso lê texto de terceiros sem o dono por perto: aqui só lê.
      if (acao !== "ver" && ctx.robo.semODono(chamada.tokenDoTurno)) throw new Error(FRASE_SEM_O_DONO);
      const { banco } = await ctx.nucleo();
      const agora = ctx.agora();
      const cfg = configDosAvisos(ctx.config);
      const saida: Record<string, unknown> = {};
      let frase = "";
      const exigir = (nome: string, valor: unknown) => {
        if (valor === undefined) throw new Error(`A ação ${acao} precisa de \`${nome}\`. Nada mudou.`);
      };
      switch (acao) {
        case "ver":
          frase = "Estado dos avisos. As horas de silêncio e o limite por dia são campos da extensão; o alerta de restrição da conta sempre avisa.";
          break;
        case "pausar_avisos": {
          if (horas !== undefined && ate !== undefined) throw new Error("Use `horas` OU `ate`, não os dois. Nada mudou.");
          const fim = horas !== undefined ? agora + horas * 3_600_000 : ate !== undefined ? lerAte(ate, agora) : undefined;
          pausarAvisos(banco, fim !== undefined ? { ate: fim } : {});
          frase = fim !== undefined ? `Avisos pausados até ${dataLocal(fim)}. O alerta de restrição da conta continua avisando.` : "Avisos pausados até o dono pedir para retomar. O alerta de restrição da conta continua avisando.";
          break;
        }
        case "retomar_avisos":
          frase = retomarAvisos(banco) ? "Avisos retomados." : "Os avisos não estavam pausados. Nada mudou.";
          break;
        case "desligar_tipo":
        case "ligar_tipo": {
          exigir("tipo", tipo);
          definirTipoDeAviso(banco, tipo!, acao === "ligar_tipo");
          frase = `Aviso de ${NOME_DOS_TIPOS[tipo!]}: ${acao === "ligar_tipo" ? "ligado" : "desligado"}.`;
          break;
        }
        case "marcar_para_cobrar":
        case "desmarcar_para_cobrar": {
          exigir("conversa", conversa);
          const alvo = acharConversaIndividual(banco, conversa!);
          const mudou = acao === "marcar_para_cobrar" ? marcarParaCobrar(banco, alvo.jid) : desmarcarParaCobrar(banco, alvo.jid);
          saida.conversa = { id: alvo.id, ...nomeDeTerceiros(alvo.nome) };
          frase = mudou ? (acao === "marcar_para_cobrar" ? "Conversa marcada para cobrar resposta." : "Conversa desmarcada.") : "Nada mudou: a conversa já estava assim.";
          break;
        }
        case "pausar_agendas":
          saida.agendas_pausadas = pausarAgendas(banco, agora, { id, por: "dono" });
          frase = "Agendas pausadas (continuam salvas).";
          break;
        case "retomar_agendas":
          saida.agendas_retomadas = retomarAgendas(banco, agora, { id });
          frase = "Agendas retomadas (voltam a valer a partir da próxima hora de cada uma).";
          break;
      }
      if (acao !== "ver") ctx.registro.gravar({ acao: "wa_preferencias_de_aviso", mudou: acao, ...(tipo ? { tipo } : {}), ...(id ? { agenda: id } : {}) });
      return respostaJson({
        ...saida,
        avisos: estadoDosAvisos(banco, cfg, agora),
        agora: dataLocal(agora),
        conversas_marcadas: acao === "ver" ? marcadas(banco) : undefined,
        para_o_claude: frase,
      });
    },
  );
}
