// 0.22.0, ticket 04: as agendas do robô. wa_agendar cria ou muda (com o formulário do app: só vale com o sim do dono);
// wa_agendas lista; wa_desagendar apaga; wa_pausar_agenda pausa e retoma (e liga e desliga a guarda de ausência). Listar,
// apagar, pausar e retomar não pedem formulário: só diminuem o que o robô faz ou devolvem o que o dono já aprovou.
// O destino de toda agenda é fixo: a conversa do dono com ele mesmo. Nada aqui entra no turno do robô (não estão em
// FERRAMENTAS_DO_TURNO): quem cria e muda agenda é o Claude no computador, com o formulário.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { type Agenda, apagarAgenda, definirGuardaDeAusencia, pausarAgendas, prepararAgenda, retomarAgendas, salvarAgenda } from "../agendas-do-robo.ts";
import { dataIso } from "../apresentacao.ts";
import type { Banco } from "../banco.ts";
import type { Previa } from "../confirmacao.ts";
import type { Contexto } from "../contexto.ts";
import { registrarEscrita, registrarEscritaDireta, registrarLeitura, respostaJson } from "../respostas.ts";

/** Como a agenda aparece para o Claude (id, horário, estado e a última execução; o instante vai em ISO). */
export function agendaParaOClaude(a: Agenda): Record<string, unknown> {
  return {
    id: a.id,
    nome: a.nome,
    instrucao: a.instrucao,
    tipo: a.uma_vez_em !== undefined ? "uma_vez" : "recorrente",
    ...(a.cron !== undefined ? { cron: a.cron } : {}),
    ...(a.uma_vez_em !== undefined ? { uma_vez_em: a.uma_vez_em } : {}),
    fuso: a.fuso,
    ligada: a.ligada,
    ...(a.pausada ? { pausada: a.pausada } : {}),
    ...(a.proxima_em !== undefined ? { proxima_em: dataIso(a.proxima_em) } : {}),
    ...(a.ja_rodou ? { ja_rodou: true } : {}),
    ...(a.perdida ? { perdida: true } : {}),
    ...(a.ultima ? { ultima: { em: dataIso(a.ultima.em), resultado: a.ultima.resultado, duracao_ms: a.ultima.duracao_ms } } : {}),
  };
}

/** O que o wa_estado mostra das agendas: as próximas (nome e hora), as pausadas e a guarda de ausência. */
export function estadoDasAgendas(banco: Banco): Record<string, unknown> {
  const { agendas, guarda } = banco.agendasDoRobo();
  const proximas = agendas
    .filter((a) => a.ligada && !a.pausada && a.proxima_em !== undefined)
    .sort((a, b) => a.proxima_em! - b.proxima_em!)
    .map((a) => ({ nome: a.nome, em: dataIso(a.proxima_em!) }));
  const pausadas = agendas.filter((a) => a.pausada).map((a) => ({ nome: a.nome, por: a.pausada }));
  return {
    total: agendas.length,
    ligadas: agendas.filter((a) => a.ligada).length,
    proximas,
    pausadas,
    guarda_de_ausencia: {
      ligada: guarda.desligada !== true,
      ultimo_sinal_do_dono: guarda.ultimo_sinal_em !== undefined ? dataIso(guarda.ultimo_sinal_em) : null,
      pergunta_enviada_em: guarda.perguntou_em !== undefined ? dataIso(guarda.perguntou_em) : null,
    },
  };
}

const quando = (ms: number, fuso: string): string => new Date(ms).toLocaleString("pt-BR", { timeZone: fuso, dateStyle: "full", timeStyle: "short" });

export function registrarAgendas(server: McpServer, ctx: Contexto): void {
  registrarEscrita(
    server,
    ctx.pedidos,
    "wa_agendar",
    { destrutiva: false, idempotente: true },
    {
      title: "Criar ou mudar uma agenda do robô",
      description:
        "Cria (sem `id`) ou muda (com `id`, de wa_agendas) uma agenda do robô: na hora certa ele faz o que a `instrucao` pede e manda o resultado ao dono, na conversa dele com ele mesmo. " +
        'Pede o sim do dono no formulário do app e só vale com ele (o resultado só volta depois da resposta dele; não chame de novo). Horário: `cron` de 5 campos (minuto hora dia-do-mês mês dia-da-semana, como "0 8 * * *" = todo dia às 8h) com `fuso` IANA (padrão: o do computador), ' +
        'OU `uma_vez_em` ("AAAA-MM-DDTHH:MM" no fuso, para "me lembra amanhã às 9h"): roda uma vez e se desliga. `ligada: false` deixa salva sem rodar; ligar uma das duas agendas prontas ' +
        "(brief das 8h, resumo dos grupos às 18h) é mudar com `ligada: true`. Sem novidade, a agenda recorrente não manda nada. Só o robô ligado roda agendas. O intervalo mínimo entre execuções é de 15 min: cron mais seguido é recusado antes do formulário. " +
        'Exemplos: "agenda um brief todo dia às 7h30", "me lembra amanhã às 9h de ligar para o contador", "liga o brief das 8h".',
      inputSchema: z.strictObject({
        id: z.string().min(1).max(80).optional().describe("O id da agenda a mudar (wa_agendas). Sem ele, cria uma nova."),
        nome: z.string().min(1).max(200).optional().describe("Nome curto da agenda (obrigatório ao criar)"),
        instrucao: z.string().min(1).max(8_000).optional().describe("O que o robô deve fazer na hora (obrigatório ao criar)"),
        cron: z.string().min(1).max(100).optional().describe('Cron de 5 campos, como "0 8 * * *". Não use junto com uma_vez_em.'),
        fuso: z.string().min(1).max(100).optional().describe("Fuso IANA da agenda, como America/Sao_Paulo (padrão: o do computador)"),
        uma_vez_em: z.string().min(1).max(40).optional().describe('Agenda de uma vez: "AAAA-MM-DDTHH:MM" no fuso da agenda. Não use junto com cron.'),
        ligada: z.boolean().optional().describe("true liga, false desliga (padrão ao criar: ligada)"),
      }),
    },
    async (args, _mcp, escrever) => {
      const { banco } = await ctx.nucleo();
      // Tudo recusado ANTES da prévia (cron ruim, fuso que não existe, horário no passado, id que não existe).
      const pronta = prepararAgenda(banco.agendasDoRobo().agendas, args, ctx.agora());
      const idNovo = pronta.id;
      const mudando = args.id !== undefined;
      const horario = pronta.cron !== undefined ? `Repete: ${pronta.cron} (fuso ${pronta.fuso})` : `Uma vez só: ${pronta.uma_vez_em} (fuso ${pronta.fuso})`;
      // 0.31.0, ticket 03: o nome no título; saiu o "sem novidade, não manda nada" (mecanismo). "Só roda com o robô ligado"
      // virou aviso, só quando o robô está desligado.
      const previa: Previa = {
        tipo: "agenda",
        titulo: `${mudando ? "Mudar uma agenda do robô" : "Criar uma agenda do robô"}: ${pronta.nome}`,
        alvo: "a conversa com você mesmo",
        detalhes: [
          horario,
          pronta.ligada
            ? pronta.proxima_em !== undefined
              ? `Próxima vez: ${quando(pronta.proxima_em, pronta.fuso)}`
              : "Ligada"
            : "Fica desligada (salva, sem rodar)",
          `O robô faz isto na hora e manda o resultado só para você: ${pronta.instrucao}`,
          ...(pronta.ligada && !banco.roboLigado() ? ["Aviso: o robô está desligado; a agenda só roda com ele ligado."] : []),
        ],
        botao: mudando ? "Salvar mudança" : "Criar agenda",
      };
      // O id de uma agenda nova é escolhido agora: o sim salva exatamente o que o formulário mostrou.
      const corpo = { ...args, id_novo: idNovo };
      return escrever(
        "wa_agendar",
        corpo,
        previa,
        async (c) => {
          const { id_novo, ...pedido } = c;
          const salva = salvarAgenda(banco, pedido, ctx.agora(), id_novo);
          ctx.registro.gravar({ acao: "wa_agendar", agenda: salva.id, tipo: salva.cron !== undefined ? "recorrente" : "uma_vez", ligada: salva.ligada, ...(mudando ? { mudou: true } : {}) });
          // O resultado vai para o registro de ações: nada de nome nem de instrução aqui.
          return { id: salva.id, ligada: salva.ligada, ...(salva.proxima_em !== undefined ? { proxima_em: dataIso(salva.proxima_em) } : {}), frase: "Agenda salva." };
        },
        undefined,
        { registro: { agenda: pronta.id } },
      );
    },
  );

  registrarLeitura(
    server,
    "wa_agendas",
    {
      title: "Listar as agendas do robô",
      description:
        "Lista as agendas do robô: id, nome, instrução, horário (cron ou data de uma vez, com fuso), se está ligada, pausada (pelo dono ou pela guarda de ausência), a próxima hora, " +
        "se a de uma vez já rodou ou foi perdida e o resultado da última execução (enviado, nada_novo, ou o motivo da falha). Mostra também a guarda de ausência. Sem formulário.",
      inputSchema: z.strictObject({}),
    },
    async () => {
      const { banco } = await ctx.nucleo();
      const { agendas } = banco.agendasDoRobo();
      const estado = estadoDasAgendas(banco);
      return respostaJson({
        agendas: agendas.map(agendaParaOClaude),
        guarda_de_ausencia: estado.guarda_de_ausencia,
        para_o_claude: `${agendas.length} agenda(s). Criar ou mudar: wa_agendar (com o formulário do app). Apagar: wa_desagendar. Pausar e retomar: wa_pausar_agenda. Só o robô ligado roda agendas (wa_robo).`,
      });
    },
  );

  registrarEscritaDireta(
    server,
    "wa_desagendar",
    { destrutiva: true, idempotente: true },
    {
      title: "Apagar uma agenda do robô",
      description: "Apaga a agenda `id` (de wa_agendas) na hora, sem formulário: só diminui o que o robô faz. Para só parar por um tempo e manter a agenda salva, use wa_pausar_agenda.",
      inputSchema: z.strictObject({ id: z.string().min(1).max(80).describe("O id da agenda (wa_agendas)") }),
    },
    async ({ id }) => {
      const { banco } = await ctx.nucleo();
      if (!apagarAgenda(banco, id)) throw new Error(`Não existe agenda com o id "${id}". wa_agendas lista as agendas.`);
      ctx.registro.gravar({ acao: "wa_desagendar", agenda: id });
      return respostaJson({ apagada: id, para_o_claude: "Agenda apagada." });
    },
  );

  registrarEscritaDireta(
    server,
    "wa_pausar_agenda",
    { destrutiva: false, idempotente: true },
    {
      title: "Pausar ou retomar agendas do robô",
      description:
        "Pausa (padrão) ou retoma (`retomar: true`) a agenda `id`, ou todas se `id` não vier. Na hora, sem formulário: a agenda continua salva e retomar só devolve o que o dono já aprovou " +
        "(volta a valer a partir da próxima hora dela; a que passou pausada não roda). É também como se retomam as agendas pausadas pela guarda de ausência. " +
        "`guarda_de_ausencia: true` liga de novo a guarda (o dono a desligou com \"não pergunte mais\"); `false` a desliga. Sozinho, `guarda_de_ausencia` não pausa nem retoma nada.",
      inputSchema: z.strictObject({
        id: z.string().min(1).max(80).optional().describe("A agenda (wa_agendas); sem ele, todas"),
        retomar: z.boolean().optional().describe("true retoma as pausadas; sem ele, pausa"),
        guarda_de_ausencia: z.boolean().optional().describe("true liga a guarda de ausência, false desliga"),
      }),
    },
    async ({ id, retomar, guarda_de_ausencia }) => {
      const { banco } = await ctx.nucleo();
      const saida: Record<string, unknown> = {};
      if (guarda_de_ausencia !== undefined) {
        definirGuardaDeAusencia(banco, guarda_de_ausencia);
        saida.guarda_de_ausencia = guarda_de_ausencia;
        ctx.registro.gravar({ acao: "wa_pausar_agenda", guarda_de_ausencia });
      }
      if (guarda_de_ausencia === undefined || id !== undefined || retomar !== undefined) {
        if (retomar) {
          saida.retomadas = retomarAgendas(banco, ctx.agora(), { id });
          ctx.registro.gravar({ acao: "wa_pausar_agenda", retomadas: saida.retomadas });
        } else {
          saida.pausadas = pausarAgendas(banco, ctx.agora(), { id, por: "dono" });
          ctx.registro.gravar({ acao: "wa_pausar_agenda", pausadas: saida.pausadas });
        }
      }
      return respostaJson({ ...saida, para_o_claude: "Feito. A agenda continua salva; wa_agendas mostra o estado." });
    },
  );
}
