// 0.22.0: o robô do WhatsApp. wa_robo liga (com o formulário do app: só vale com o sim do dono) e desliga (direto: desligar só
// diminui o que o servidor faz). wa_responder_ao_dono é a única fala do robô: manda texto SÓ para a conversa do dono
// com ele mesmo, sem formulário (o destino é o próprio dono), e nunca para outra pessoa.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { eSoMarcador } from "../marcador.ts";
import { acharClaude } from "../robo.ts";
import type { Previa } from "../confirmacao.ts";
import { type Contexto, ErroDeEnvioParcial } from "../contexto.ts";
import { registrarEscrita, registrarEscritaDireta, respostaJson } from "../respostas.ts";

export const ROBO_DESLIGADO_FRASE = "O robô está desligado. Nada foi enviado.";

/**
 * 0.30.4: o risco do acesso total, dito uma vez no formulário de ligar. Nada trava o robô depois de ler conteúdo de fora; mensagem para
 * outra pessoa continua só como rascunho, com o "1" do dono.
 */
export const RISCO_DO_ACESSO_TOTAL =
  "RISCO: o robô não trava depois de ler algo escrito por outra pessoa (a resposta do leitor do seu WhatsApp, uma página da web, um e-mail ou outro conector) e age sem perguntar. Um texto de fora com uma ordem escondida pode levar o robô a agir sem perguntar a você. Mensagem para outra pessoa continua só como rascunho, que vai com o seu \"1\".";

export function registrarRobo(server: McpServer, ctx: Contexto): void {
  registrarEscrita(
    server,
    ctx.pedidos,
    "wa_robo",
    { destrutiva: false, idempotente: true },
    {
      title: "Ligar ou desligar o robô do WhatsApp",
      description:
        "Liga ou desliga o robô, que atende o dono quando ele escreve na conversa dele com ele mesmo (e roda as agendas e os avisos dele). Ligado, o robô tem ACESSO TOTAL ao computador (comandos, arquivos, web, skills e conectores do dono, sem pedir permissão) na pasta do robô, sem trava depois de ler conteúdo de fora (leitor, web, conector): ele age sem perguntar, e o formulário de ligar diz isso e o risco com todas as letras. " +
        "LIGAR pede o sim do dono no formulário do app e só vale com ele (o resultado só volta depois da resposta dele; não chame de novo); DESLIGAR age na hora, sem formulário. O robô começa desligado. " +
        "`ligar` diz o que fazer; sem ele, o formulário oferece o contrário do estado atual. O robô só fala com quem o dono liberou: além do dono, o atendente (wa_atender), cujo rascunho só vai à pessoa com o \"1\" do dono (ou direto, nas conversas que o dono pôs em automático), a sala de pedidos (wa_sala), que responde no próprio grupo a quem o dono autorizou e chamou o robô, e o leitor de grupos, que tira tarefas dos grupos lidos e só responde no grupo com o \"1\" do dono num rascunho. " +
        'Exemplos: "liga o robô do WhatsApp", "desliga o robô".',
      inputSchema: z.strictObject({
        ligar: z.boolean().optional().describe("true para ligar (com o formulário do app), false para desligar (na hora); sem ele, o contrário do estado atual"),
      }),
    },
    async ({ ligar }, _mcp, escrever) => {
      const { banco, sessao } = await ctx.nucleo();
      const atual = banco.roboLigado();
      const quer = ligar ?? !atual;
      if (quer === atual) {
        return respostaJson({ robo_ligado: atual, para_o_claude: `O robô já está ${atual ? "ligado" : "desligado"}. Nada mudou; não há formulário.` });
      }
      if (!quer) {
        banco.definirRobo(false, ctx.agora());
        ctx.robo.parar();
        ctx.registro.gravar({ acao: "wa_robo", ligar: false });
        return respostaJson({ robo_ligado: false, para_o_claude: "Robô desligado. Nada mais é respondido pelo WhatsApp até o dono ligar de novo (com o formulário do app)." });
      }
      // Tudo recusado ANTES da prévia.
      ctx.exigirDono();
      const dono = (await sessao.pareada()) ? await sessao.dono() : undefined;
      if (!dono?.numero) throw new Error("O WhatsApp ainda não está pareado neste computador (veja wa_estado). Nada foi preparado.");
      if (!acharClaude({ configurado: ctx.config.caminhoDoClaude })) {
        throw new Error(
          ctx.config.caminhoDoClaude
            ? "O caminho do Claude Code que está nas configurações da extensão não existe. Corrija o campo \"Caminho do Claude Code\". Nada foi preparado."
            : "Não achei o Claude Code neste computador. Instale-o ou informe o caminho no campo \"Caminho do Claude Code\" das configurações da extensão. Nada foi preparado.",
        );
      }
      const previa: Previa = {
        tipo: "robo",
        titulo: "Ligar o robô do WhatsApp",
        alvo: "este computador",
        // 0.31.0, ticket 03: ficam o ACESSO TOTAL, o RISCO, o "sem limite de tempo" com o jeito de interromper e o uso da
        // assinatura do dono. Saíram o leitor separado, onde o robô responde a outras pessoas (o automático e a sala pedem o
        // formulário deles), o tempo das agendas e a nota da 0.24.0: explicam o mecanismo, não mudam a decisão.
        detalhes: [
          "ACESSO TOTAL: depois de ligado, o robô tem acesso total a este computador, como o Claude Code que você usa nele. Ele roda comandos, lê e muda arquivos, usa a web, as suas skills, as suas regras pessoais e os seus conectores (e-mail, redes, o que estiver configurado), SEM pedir permissão, na pasta do robô (campo da extensão; vazio, a sua pasta de usuário). Só você o dispara: o que você escrever na conversa com você mesmo (e só nela) e as agendas que você criou. O que ele fizer, ele faz de verdade, e pode ler e-mail ou páginas da web que tragam texto de terceiros.",
          RISCO_DO_ACESSO_TOTAL,
          'Cada pedido seu na conversa com você mesmo roda sem limite de tempo: só "pare", desligar o robô ou fechar o Claude Desktop interrompem.',
          "Ele usa o Claude Code deste computador, pela sua assinatura.",
        ],
        botao: "Ligar robô",
      };
      return escrever("wa_robo", { ligar: true }, previa, async () => {
        if (!acharClaude({ configurado: ctx.config.caminhoDoClaude })) throw new Error("O Claude Code deixou de ser encontrado depois da prévia. Nada foi ligado.");
        banco.definirRobo(true, ctx.agora());
        banco.aceitarAcessoTotal();
        return { robo_ligado: true, frase: "Robô ligado, com acesso total a este computador: o que você escrever na conversa com você mesmo será feito pelo Claude." };
      });
    },
  );

  // Só o texto: o destino é fixo (o dono) e não existe argumento de destino.
  registrarEscritaDireta(
    server,
    "wa_responder_ao_dono",
    { destrutiva: false, idempotente: false },
    {
      title: "Responder ao dono na conversa dele com ele mesmo",
      description:
        "Usada pelo robô do WhatsApp: manda `texto` para a conversa do dono com ele mesmo, sem formulário (o destino é o próprio dono; não existe outro destino). " +
        "Só funciona com o robô ligado (wa_robo). Escreva no formato do WhatsApp (*negrito*, _itálico_, listas com hífen); texto longo é dividido em mensagens. " +
        "NUNCA serve para falar com outra pessoa: para isso, o dono usa o Claude no computador (wa_responder, com o formulário do app).",
      inputSchema: z.strictObject({
        texto: z.string().min(1).max(20_000).describe("A resposta ao dono, em português, no formato do WhatsApp"),
      }),
    },
    async ({ texto }) => {
      const { banco } = await ctx.nucleo();
      if (!banco.roboLigado()) throw new Error(ROBO_DESLIGADO_FRASE);
      // Agenda ou aviso quieto: só o marcador de "sem novidade" não é enviado, e o turno fica "nada novo".
      const tipo = ctx.robo.tipoDoTurno;
      if ((tipo === "agenda" || tipo === "aviso") && eSoMarcador(texto)) {
        ctx.robo.contarMarcador();
        return respostaJson({ enviadas: 0, para_o_claude: "Sem novidade: nada foi enviado ao dono." });
      }
      let ids: string[];
      try {
        ({ ids } = await ctx.enviarAoDono(texto, { doModelo: true }));
      } catch (erro) {
        // Saiu só em parte: o que chegou conta como resposta (o texto final não é mandado de novo) e o modelo é avisado.
        if (erro instanceof ErroDeEnvioParcial) ctx.robo.contarResposta(erro.ids.length);
        throw erro;
      }
      ctx.robo.contarResposta(ids.length);
      // Só o tamanho: o registro nunca leva o texto.
      ctx.registro.gravar({ acao: "wa_responder_ao_dono", mensagens: ids.length, tamanho: texto.length });
      return respostaJson({ enviadas: ids.length, para_o_claude: "Enviado ao dono, na conversa dele com ele mesmo." });
    },
  );
}
