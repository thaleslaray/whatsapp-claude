// Ferramentas com formulário (Fase 2): wa_parear, wa_envio, wa_responder e wa_desconectar.
// Nenhuma age antes do sim do dono no formulário. Tudo que dá para recusar é recusado ANTES da prévia (envio
// desligado, grupo não escolhido, conversa desconhecida ou na lista "nunca ler", limite do dia, leitor, sem conexão) e
// conferido de novo no sim (o formulário pode ter ficado até 30 minutos aberto).
// 0.7.0: wa_responder também envia para grupo ESCOLHIDO (decisão do dono, 13/11/2026). O formulário mostra, bem à vista,
// quantos participantes recebem: é o dado que evita mandar para o grupo errado.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { dataIso } from "../apresentacao.ts";
import { descricaoCurta, ErroDeBanco, type Banco, type EntradaIndice } from "../banco.ts";
import type { EdicaoDeTexto, Previa } from "../confirmacao.ts";
import type { Contexto } from "../contexto.ts";
import { ehGrupo, ehIndividual, formatarNumero } from "../jid.ts";
import { marcaDoRascunho } from "../jeito.ts";
import { codigoEmAndamento, ERRO_DO_NUMERO, numeroDoPareamento, ONDE_DIGITAR, pareamentoEmAndamento } from "../pareamento.ts";
import { registrarEscrita, respostaJson } from "../respostas.ts";
import { aprenderComOEnvio, contarDesistencia } from "./jeito.ts";
import type { Citacao } from "../transporte.ts";

export const LIMITE_DO_TEXTO = 4_096;

export const ENVIO_DESLIGADO =
  "O envio de respostas está desligado (ele começa desligado). Nada foi preparado. Para ligar, chame wa_envio: o dono liga no formulário do app.";

export const RISCOS_DO_PAREAMENTO = [
  "Este é um cliente NÃO OFICIAL do WhatsApp (aparelho vinculado pela biblioteca Baileys). Usá-lo viola os Termos de Serviço do WhatsApp.",
  "O WhatsApp pode restringir ou banir o número, sem aviso e sem recurso por aqui.",
  "Recomendação: comece por um número secundário, não pelo seu número principal.",
  "Depois de conectado, o Claude lê as suas conversas individuais (menos as da lista \"nunca ler\") e só os grupos que você escolher. Tudo fica cifrado neste computador.",
];

/** Conta caracteres como a pessoa conta (emoji = 1). */
const caracteres = (t: string): number => [...t].length;

export function validarTexto(texto: string): string {
  if (texto.trim() === "") throw new Error("O texto da resposta está vazio. Nada foi enviado.");
  if (caracteres(texto) > LIMITE_DO_TEXTO) throw new Error(`O texto tem ${caracteres(texto)} caracteres; o máximo é ${LIMITE_DO_TEXTO}. Nada foi enviado.`);
  return texto;
}

export function alvoDe(banco: Banco, e: EntradaIndice): string {
  if (e.grupo) return `grupo ${banco.idPublico(e.jid)}`;
  return e.numero ? `${formatarNumero(e.numero)} · ${banco.idPublico(e.jid)}` : `conversa ${banco.idPublico(e.jid)}`;
}

/** 0.31.0, ticket 03: o "para quem" do formulário, sem id: o número formatado, ou a marca de grupo (o nome vem à parte). */
export function paraDe(e: EntradaIndice, rotulo?: string): NonNullable<Previa["para"]> {
  return { ...(rotulo ? { rotulo } : {}), ...(e.grupo ? { grupo: true } : e.numero ? { numero: formatarNumero(e.numero) } : {}) };
}

/** 0.31.0, ticket 03: o aviso de limite, só quando muda a decisão: depois deste envio, 80% ou mais do limite do dia usado. */
export function pertoDoLimite(depois: number, limite: number, de = "respostas"): string[] {
  return limite > 0 && depois >= Math.ceil(limite * 0.8) ? [`Aviso: perto do limite do dia, ${depois} de ${limite} ${de} com este envio.`] : [];
}

/** O texto que situa o envio a um grupo: quantos recebem (o aviso que evita mandar ao grupo errado). */
export const paraOGrupo = (participantes: number | undefined, oQue: string, oQueVai = "ENVIO"): string =>
  `${oQueVai} PARA GRUPO: ${participantes ? `${participantes} participantes vão receber` : "todos os participantes vão receber (não consegui saber quantos)"}${oQue}.`;

/** Quem escreveu uma mensagem de grupo, para a chave dela (citar, reagir): o participante guardado ou o número. */
export function participanteDe(m: { de_mim: boolean; participante?: string; remetente?: { numero?: string } }): string | undefined {
  if (m.de_mim) return undefined;
  return m.participante ?? (m.remetente?.numero ? `${m.remetente.numero}@s.whatsapp.net` : undefined);
}

/** Frase do grupo fora da lista, que ensina a incluir. */
export const GRUPO_NAO_ESCOLHIDO =
  "Esse grupo não está entre os escolhidos: o Claude não lê nem envia para ele. Para incluir, o dono pede e você chama wa_escolher_grupos com `adicionar` (vale com o sim dele no formulário do app). Nada foi preparado.";

/** Quantos participantes um grupo tem: do cache (1 h) e, se não houver, do WhatsApp. undefined se não deu para saber. */
export async function participantesDoGrupo(ctx: Contexto, banco: Banco, jid: string): Promise<number | undefined> {
  let n = banco.cacheDeGrupos()?.grupos[jid]?.participantes;
  if (n === undefined && ctx.transporte) {
    try {
      n = (await ctx.transporte.buscarGrupos()).grupos[jid]?.participantes;
    } catch {
      /* sem conexão: fica desconhecido */
    }
  }
  return n && n > 0 ? n : undefined;
}

/**
 * A conversa onde escrever: guardada, individual ou grupo escolhido. Grupo conhecido mas fora da lista recusa com a frase
 * que ensina a incluir; "nunca ler" e desconhecida, com as frases do banco.
 * 0.11.0: `grupoEscolhidoVazio` (wa_responder e wa_enviar_arquivo) aceita grupo que o dono ESCOLHEU mesmo sem mensagem
 * guardada ainda; conversa individual continua exigindo conversa existente (número novo é o wa_iniciar_conversa).
 */
export function resolverParaEscrever(banco: Banco, conversa: string, opcoes: { grupoEscolhidoVazio?: boolean } = {}): EntradaIndice {
  let e: EntradaIndice;
  try {
    e = banco.resolver(conversa, opcoes);
  } catch (erro) {
    if (erro instanceof ErroDeBanco && /não está entre os escolhidos/.test(erro.message)) throw new Error(GRUPO_NAO_ESCOLHIDO);
    throw erro;
  }
  if (e.grupo ? !banco.grupoPermitido(e.jid) : !ehIndividual(e.jid)) throw new Error(GRUPO_NAO_ESCOLHIDO);
  return e;
}

/** 0.31.0: o corpo do pareamento: o número, só dígitos (vazio até o dono preencher o campo). */
interface CorpoDoPareamento {
  numero: string;
}

interface CorpoResposta {
  jid: string;
  texto: string;
  citar?: Citacao;
}

export function registrarEscritas(server: McpServer, ctx: Contexto): void {
  // 0.31.0, ticket 01: o pareamento é só por código e pede o sim no formulário do app, como as outras ações. O número vem do
  // argumento (o campo já vem preenchido) ou do campo do formulário; o sim gera o código, que volta na resposta.
  registrarEscrita(
    server,
    ctx.pedidos,
    "wa_parear",
    { destrutiva: false, idempotente: false },
    {
      title: "Conectar o WhatsApp (código pelo número)",
      description:
        "Pede ao dono, no formulário do app, o sim para conectar o WhatsApp dele a este computador, com o aviso de risco (cliente não oficial, pode levar a restrição ou banimento do número) " +
        "e o campo do número do WhatsApp com DDI e DDD (já preenchido se você passar `numero`; sem ele, o dono digita no formulário). Nada conecta antes do sim. " +
        "O resultado só volta depois da resposta dele e traz o código de 8 letras, onde digitar no celular " +
        `(${ONDE_DIGITAR}) e os segundos que faltam: diga isso ao dono. ` +
        "Não chame de novo para confirmar. Depois, wa_estado mostra o andamento (o código enquanto vale, conectando, conectado ou expirado). " +
        "Só funciona sem sessão salva (veja wa_estado). Se o dono disser o número no pedido, passe em `numero`. " +
        'Exemplos: "conecta o meu WhatsApp", "quero parear o WhatsApp", "pareia o número 5511999998888".',
      inputSchema: z.strictObject({
        numero: z.string().trim().min(1).max(30).optional().describe("O número do WhatsApp a conectar, com DDI e DDD (ex.: 5511999998888). Sem ele, o dono digita no formulário"),
      }),
    },
    async ({ numero }, _mcp, escrever) => {
      let digitos: string | undefined;
      if (numero !== undefined) {
        digitos = numeroDoPareamento(numero) ?? undefined;
        if (!digitos) throw new Error(`${ERRO_DO_NUMERO} Nada foi preparado.`);
      }
      const { sessao } = await ctx.nucleo();
      if (await sessao.pareada()) throw new Error("O WhatsApp já está pareado neste computador (veja wa_estado). Para trocar de número, use wa_desconectar antes.");
      ctx.exigirDono();
      // Um pareamento já em andamento: o sim de um formulário novo só devolveria o mesmo (ver iniciarPareamento). Diz o
      // código que vale (ele já saiu com o sim do dono) ou manda conferir, sem abrir formulário.
      const atual = ctx.transporte?.estado();
      if (pareamentoEmAndamento(atual)) {
        const codigo = codigoEmAndamento(atual, ctx.agora());
        const frase = codigo
          ? `Já há um pareamento em andamento, com o código ${codigo.codigo_de_pareamento} (faltam ${codigo.segundos_restantes} s). No celular: ${ONDE_DIGITAR}, e digite o código. Para outro número, espere este vencer (5 minutos). Nada novo foi preparado.`
          : "Já há um pareamento em andamento. Chame wa_estado daqui a alguns segundos para ver como está. Nada novo foi preparado.";
        return respostaJson({ pareamento: "em_andamento", ...(codigo ?? {}), para_o_claude: frase });
      }
      const previa: Previa = {
        tipo: "parear",
        titulo: "Conectar o WhatsApp a este computador",
        alvo: "este computador",
        // 0.31.0, ticket 03: só os riscos. Saíram o "como" (o código e onde digitar vêm na resposta), o prazo de 5 minutos e
        // o "envio começa desligado" (não mudam a decisão).
        riscos: RISCOS_DO_PAREAMENTO,
        botao: "Entendo o risco, gerar o código",
      };
      // O campo do número: o que o dono deixar nele é o número que vai (conferido como o argumento).
      const edicao: EdicaoDeTexto<CorpoDoPareamento> = {
        limite: 30,
        unidade: "caracteres",
        comTexto: (novo) => ({ numero: novo }),
        formulario: {
          campos: {
            type: "object",
            properties: {
              numero: {
                type: "string",
                title: "Número do WhatsApp (com DDI e DDD)",
                description: "Ex.: 5511999998888",
                minLength: 10,
                maxLength: 30,
                ...(digitos ? { default: digitos } : {}),
              },
            },
            required: ["numero"],
          },
          ler: (campos) => {
            const n = numeroDoPareamento(typeof campos.numero === "string" ? campos.numero : "");
            if (!n) throw new Error(`${ERRO_DO_NUMERO} Nada foi conectado.`);
            return { texto: n, conferir: [] };
          },
        },
      };
      return escrever(
        "wa_parear",
        { numero: digitos ?? "" },
        previa,
        async (c: CorpoDoPareamento) => {
          // Banco que a chave atual não abre (chave do cofre perdida ou arquivo alterado): não serve para nada e travaria as
          // outras ferramentas. Só depois do sim (o aceite do risco) ele é apagado, antes de parear.
          const { banco } = await ctx.nucleo();
          if (!banco.legivel()) banco.apagarTudo();
          await ctx.iniciarPareamento({ numero: c.numero });
          const e = await ctx.esperarCodigo();
          const codigo = codigoEmAndamento(e, ctx.agora());
          if (codigo) {
            return {
              pareamento: "iniciado",
              ...codigo,
              frase:
                `Código de pareamento: ${codigo.codigo_de_pareamento}. Diga ao dono para abrir no celular ${ONDE_DIGITAR} e digitar esse código ` +
                `em até ${codigo.segundos_restantes} s. Depois, chame wa_estado para conferir se conectou. Não chame wa_parear de novo.`,
            };
          }
          if (e?.situacao === "conectado") return { pareamento: "conectado", frase: "O WhatsApp já conectou. O envio de respostas começa desligado." };
          if (e && ["parado", "expirado", "sessao_encerrada", "fechado"].includes(e.situacao)) {
            throw new Error(`${e.motivo ?? "O pareamento parou."} Nada ficou salvo. Se o dono quiser tentar de novo, chame wa_parear.`);
          }
          return {
            pareamento: "iniciado",
            frase: "O pareamento começou, mas o código ainda não chegou. Chame wa_estado daqui a alguns segundos: ele traz o código, onde digitar e os segundos que faltam. Não chame wa_parear de novo.",
          };
        },
        edicao,
        // O código vai ao Claude na resposta, mas não fica no registro de ações (só vale 5 minutos e só no celular do dono).
        { semNoRegistro: ["codigo_de_pareamento"] },
      );
    },
  );

  registrarEscrita(
    server,
    ctx.pedidos,
    "wa_envio",
    { destrutiva: false, idempotente: true },
    {
      title: "Ligar ou desligar o envio de respostas",
      description:
        "Pede ao dono, no formulário do app, o sim para ligar ou desligar o envio de respostas (wa_responder). O envio começa desligado e só muda com esse sim. " +
        "`ligar` diz o que fazer; sem ele, o formulário oferece o contrário do estado atual. " +
        "O dono confirma no formulário do próprio app (aba Code); o resultado só volta depois da resposta dele e já diz o que aconteceu: não chame de novo para confirmar. " +
        'Exemplos: "liga o envio do WhatsApp", "desliga as respostas pelo Claude".',
      inputSchema: z.strictObject({
        ligar: z.boolean().optional().describe("true para ligar, false para desligar; sem ele, o contrário do estado atual"),
      }),
    },
    async ({ ligar }, _mcp, escrever) => {
      const { banco } = await ctx.nucleo();
      const atual = banco.envioLigado();
      const quer = ligar ?? !atual;
      if (quer === atual) {
        return respostaJson({ envio_ligado: atual, para_o_claude: `O envio já está ${atual ? "ligado" : "desligado"}. Nada mudou; não há formulário.` });
      }
      const limite = ctx.config.limiteDiario;
      const previa: Previa = {
        tipo: "envio",
        titulo: quer ? "Ligar o envio de respostas" : "Desligar o envio de respostas",
        alvo: "este computador",
        detalhes: quer
          ? [
              `O Claude passa a poder preparar respostas, edições e exclusões, cada uma com o seu sim; reações saem direto. No máximo ${limite} respostas por dia.`,
              "Aviso: responder por um cliente não oficial aumenta o risco de restrição do número.",
            ]
          : ["O Claude deixa de preparar respostas, reações, edições e exclusões. Ler continua igual."],
        botao: quer ? "Ligar envio" : "Desligar envio",
      };
      return escrever("wa_envio", { ligar: quer }, previa, async (c) => {
        banco.definirEnvio(c.ligar);
        return { envio_ligado: c.ligar, frase: c.ligar ? "Envio ligado: o Claude já pode preparar respostas (cada uma com o seu sim no formulário)." : "Envio desligado." };
      });
    },
  );

  registrarEscrita(
    server,
    ctx.pedidos,
    "wa_responder",
    { destrutiva: false, idempotente: false },
    {
      title: "Responder no WhatsApp (com o sim do dono)",
      description:
        "Prepara uma resposta numa conversa que já existe (individual ou grupo ESCOLHIDO; id de wa_listar_conversas, nome único ou número) e pede o sim do dono no formulário do app, " +
        "com as últimas mensagens recebidas e o texto já preenchido, que o dono pode editar. Num grupo, o formulário mostra quantos participantes recebem. Envia SÓ depois do sim dele. " +
        "O dono confirma no formulário do próprio app (aba Code); o resultado só volta depois da resposta dele e já diz o que aconteceu: não chame de novo para confirmar. " +
        `Texto de até ${LIMITE_DO_TEXTO} caracteres. \`citar\` (opcional) é o id de uma mensagem da conversa (de wa_ler_conversa) para responder citando. ` +
        "Grupo escolhido vale mesmo sem mensagem guardada ainda (id de wa_listar_grupos). " +
        "Recusa grupo fora da lista (wa_escolher_grupos), conversa desconhecida ou da lista \"nunca ler\", envio desligado (veja wa_envio) e o limite do dia. " +
        "Para um número que nunca falou com o dono, use wa_iniciar_conversa. " +
        'Exemplos: "responde à Ana que eu chego às 8", "manda no grupo da família que eu levo o bolo".',
      inputSchema: z.strictObject({
        conversa: z.string().trim().min(1).max(200).describe("id (c_... ou g_...), nome único ou número da conversa"),
        texto: z.string().min(1).max(20_000).describe(`O texto da resposta (até ${LIMITE_DO_TEXTO} caracteres)`),
        citar: z.string().trim().min(1).max(100).optional().describe("id de uma mensagem desta conversa para citar"),
      }),
    },
    async ({ conversa, texto, citar }, _mcp, escrever) => {
      const { banco } = await ctx.nucleo();
      // Tudo recusado ANTES da prévia.
      if (!banco.envioLigado()) throw new Error(ENVIO_DESLIGADO);
      // Desconhecida, "nunca ler" e grupo fora da lista já lançam aqui; grupo escolhido sem mensagem guardada passa.
      const e = resolverParaEscrever(banco, conversa, { grupoEscolhidoVazio: true });
      const t = ctx.exigirDono();
      if (t.estado().situacao !== "conectado") throw new Error("O WhatsApp não está conectado agora (veja wa_estado). Nada foi preparado.");
      const limite = ctx.config.limiteDiario;
      const hoje = banco.enviosDoDia(ctx.agora());
      if (hoje >= limite) throw new Error(`O limite de ${limite} respostas por dia foi atingido (${hoje} hoje). Nada foi preparado; o limite volta amanhã.`);
      validarTexto(texto);

      const mensagens = banco.lerMensagens(e.jid);
      let citacao: Citacao | undefined;
      if (citar) {
        const m = mensagens.find((x) => x.id === citar);
        if (!m) throw new Error("Não achei essa mensagem para citar nesta conversa (use o id de wa_ler_conversa). Nada foi preparado.");
        const participante = e.grupo ? participanteDe(m) : undefined;
        if (e.grupo && !m.de_mim && !participante) throw new Error("Não sei quem escreveu essa mensagem do grupo, e a citação precisa disso. Responda sem citar. Nada foi preparado.");
        citacao = { id: m.id, de_mim: m.de_mim, ...(m.texto ? { texto: m.texto } : {}), ...(participante ? { participante } : {}) };
      }
      const participantes = e.grupo ? await participantesDoGrupo(ctx, banco, e.jid) : undefined;
      const nomeDoGrupo = e.grupo ? (e.nome ?? banco.cacheDeGrupos()?.grupos[e.jid]?.nome) : undefined;
      // 0.31.0, ticket 03: só a última recebida (a citada, quando há, toma o lugar dela no formulário).
      const ultimas = mensagens.filter((m) => !m.de_mim).slice(-1).map((m) => ({ data: dataIso(m.ts), texto: descricaoCurta(m) }));
      const idPublico = banco.idPublico(e.jid);
      const previa: Previa = {
        tipo: "responder",
        titulo: "Responder no WhatsApp",
        alvo: alvoDe(banco, e),
        para: paraDe(e),
        texto,
        ...(e.grupo ? { destaque: paraOGrupo(participantes, " esta mensagem") } : {}),
        conteudo_de_terceiros: {
          ...(e.nome ?? nomeDoGrupo ? { nome: (e.nome ?? nomeDoGrupo)! } : {}),
          ...(ultimas.length > 0 ? { ultimas_recebidas: ultimas } : {}),
          ...(citacao ? { citada: citacao.texto ? citacao.texto.slice(0, 500) : "[mensagem sem texto]" } : {}),
        },
        detalhes: pertoDoLimite(hoje + 1, limite),
        botao: "Enviar",
      };
      const corpo: CorpoResposta = { jid: e.jid, texto, ...(citacao ? { citar: citacao } : {}) };
      return escrever(
        "wa_responder",
        corpo,
        previa,
        async (c) => {
          // Conferido de novo no sim.
          if (!banco.envioLigado()) throw new Error("O envio foi desligado depois da prévia. Nada foi enviado.");
          if (banco.estaBloqueado(c.jid)) throw new Error("Essa conversa entrou na lista \"nunca ler\" depois da prévia. Nada foi enviado.");
          if (ehGrupo(c.jid) && !banco.grupoPermitido(c.jid)) throw new Error("Esse grupo saiu da lista de escolhidos depois da prévia. Nada foi enviado.");
          const tr = ctx.exigirDono();
          if (tr.estado().situacao !== "conectado") throw new Error("O WhatsApp não está conectado agora. Nada foi enviado.");
          const contadas = banco.reservarEnvio(ctx.agora(), limite);
          // 0.12.0: o texto proposto (o da prévia, `texto`) contra o que sai (`c.texto`, talvez editado no formulário): a
          // mensagem guardada leva a marca e o par vai para o aprendizado.
          const r = await tr.responder(c.jid, c.texto, c.citar, { rascunho: marcaDoRascunho(texto, c.texto) });
          aprenderComOEnvio(banco, { conversa: c.jid, mensagem_id: r.id, ferramenta: "wa_responder", rascunho: texto, enviado: c.texto, em: r.ts });
          return {
            mensagem_id: r.id,
            conversa: idPublico,
            enviada_em: dataIso(r.ts),
            respostas_hoje: contadas,
            limite_diario: limite,
            frase: `Resposta enviada na conversa ${idPublico}. Respostas hoje: ${contadas} de ${limite}.`,
          };
        },
        { limite: LIMITE_DO_TEXTO, unidade: "caracteres", comTexto: (novo) => ({ ...corpo, texto: validarTexto(novo) }) },
        // O registro de ações fica mesmo depois do wa_desconectar: só o id público, nunca o número.
        { registro: { conversa: idPublico, alvo: idPublico }, aoDesistir: contarDesistencia(banco) },
      );
    },
  );

  // 0.21.0: enquete, com formulário. Conta no limite do dia como uma resposta e exige o envio ligado.
  registrarEscrita(
    server,
    ctx.pedidos,
    "wa_enquete",
    { destrutiva: false, idempotente: false },
    {
      title: "Mandar enquete no WhatsApp (com o sim do dono)",
      description:
        "Prepara uma enquete numa conversa que já existe (individual ou grupo ESCOLHIDO) e pede o sim do dono no formulário do app, com a pergunta e as opções. Envia SÓ depois do sim dele. " +
        "O dono confirma no formulário do próprio app (aba Code); o resultado só volta depois da resposta dele e já diz o que aconteceu: não chame de novo para confirmar. " +
        "De 2 a 12 opções, sem repetir; `multipla: true` deixa escolher mais de uma. Conta no limite do dia como uma resposta e precisa do envio ligado (wa_envio). " +
        "Os votos que chegarem aparecem somados por opção em wa_ler_conversa (nunca quem votou em quê). " +
        'Exemplos: "faz uma enquete no grupo: sexta ou sábado?", "pergunta para a Ana com opções: pizza, sushi ou hambúrguer".',
      inputSchema: z.strictObject({
        conversa: z.string().trim().min(1).max(200).describe("id (c_... ou g_...), nome único ou número da conversa"),
        pergunta: z.string().trim().min(1).max(255).describe("A pergunta da enquete (até 255 caracteres)"),
        opcoes: z.array(z.string().trim().min(1).max(100)).min(2).max(12).describe("De 2 a 12 opções (até 100 caracteres cada)"),
        multipla: z.boolean().default(false).describe("true: cada pessoa pode escolher mais de uma opção"),
      }),
    },
    async ({ conversa, pergunta, opcoes, multipla }, _mcp, escrever) => {
      const { banco } = await ctx.nucleo();
      if (!banco.envioLigado()) throw new Error(ENVIO_DESLIGADO);
      if (new Set(opcoes.map((o) => o.toLocaleLowerCase("pt-BR"))).size !== opcoes.length) throw new Error("A enquete tem opções repetidas. Nada foi preparado.");
      const e = resolverParaEscrever(banco, conversa, { grupoEscolhidoVazio: true });
      const t = ctx.exigirDono();
      if (t.estado().situacao !== "conectado") throw new Error("O WhatsApp não está conectado agora (veja wa_estado). Nada foi preparado.");
      const limite = ctx.config.limiteDiario;
      const hoje = banco.enviosDoDia(ctx.agora());
      if (hoje >= limite) throw new Error(`O limite de ${limite} respostas por dia foi atingido (${hoje} hoje). Nada foi preparado; o limite volta amanhã.`);
      const participantes = e.grupo ? await participantesDoGrupo(ctx, banco, e.jid) : undefined;
      const nomeDoGrupo = e.grupo ? (e.nome ?? banco.cacheDeGrupos()?.grupos[e.jid]?.nome) : undefined;
      const idPublico = banco.idPublico(e.jid);
      const previa: Previa = {
        tipo: "enquete",
        titulo: "Mandar enquete no WhatsApp",
        alvo: alvoDe(banco, e),
        para: paraDe(e),
        enquete: { pergunta, opcoes: [...opcoes], multipla },
        ...(e.grupo ? { destaque: paraOGrupo(participantes, "", "ENQUETE") } : {}),
        conteudo_de_terceiros: { ...(e.nome ?? nomeDoGrupo ? { nome: (e.nome ?? nomeDoGrupo)! } : {}) },
        detalhes: pertoDoLimite(hoje + 1, limite),
        botao: "Enviar enquete",
      };
      const corpo = { jid: e.jid, pergunta, opcoes: [...opcoes], multipla };
      return escrever(
        "wa_enquete",
        corpo,
        previa,
        async (c) => {
          if (!banco.envioLigado()) throw new Error("O envio foi desligado depois da prévia. Nada foi enviado.");
          if (banco.estaBloqueado(c.jid)) throw new Error("Essa conversa entrou na lista \"nunca ler\" depois da prévia. Nada foi enviado.");
          if (ehGrupo(c.jid) && !banco.grupoPermitido(c.jid)) throw new Error("Esse grupo saiu da lista de escolhidos depois da prévia. Nada foi enviado.");
          const tr = ctx.exigirDono();
          if (tr.estado().situacao !== "conectado") throw new Error("O WhatsApp não está conectado agora. Nada foi enviado.");
          const contadas = banco.reservarEnvio(ctx.agora(), limite);
          const r = await tr.enquete(c.jid, c.pergunta, c.opcoes, c.multipla);
          return {
            mensagem_id: r.id,
            conversa: idPublico,
            enviada_em: dataIso(r.ts),
            respostas_hoje: contadas,
            limite_diario: limite,
            frase: `Enquete enviada na conversa ${idPublico}. Respostas hoje: ${contadas} de ${limite}.`,
          };
        },
        undefined,
        { registro: { conversa: idPublico, alvo: idPublico }, aoDesistir: contarDesistencia(banco) },
      );
    },
  );

  registrarEscrita(
    server,
    ctx.pedidos,
    "wa_desconectar",
    { destrutiva: true, idempotente: false },
    {
      title: "Desconectar o WhatsApp e apagar tudo",
      description:
        "Pede ao dono, no formulário do app, o sim para desconectar o WhatsApp deste computador: logout de verdade (o aparelho sai de Aparelhos conectados no celular) e apaga a sessão, " +
        "as mensagens guardadas e as listas (grupos escolhidos e \"nunca ler\"); o envio volta a desligado; apaga também a transcrição da sessão atual do robô que o Claude Code guardou em ~/.claude. A contagem de respostas de hoje continua valendo. Não tem volta: o formulário diz \"NÃO TEM VOLTA\" e a caixa começa desmarcada; só acontece com o sim. " +
        "O dono confirma no formulário do próprio app (aba Code); o resultado só volta depois da resposta dele e já diz o que aconteceu: não chame de novo para confirmar. " +
        'Exemplos: "desconecta o WhatsApp", "apaga tudo do WhatsApp deste computador".',
      inputSchema: z.strictObject({}),
    },
    async (_args, _mcp, escrever) => {
      ctx.exigirDono();
      const { banco, sessao } = await ctx.nucleo();
      // Banco ilegível (a chave do cofre se perdeu ou um arquivo foi alterado): a prévia aparece mesmo assim, para haver saída.
      let s: ReturnType<Banco["estatisticas"]> | undefined;
      let ligado = false;
      let comSessaoDoRobo = false;
      try {
        s = banco.estatisticas();
        ligado = banco.envioLigado();
        comSessaoDoRobo = banco.sessaoDoRobo() !== undefined;
      } catch (erro) {
        if (!(erro instanceof ErroDeBanco)) throw erro;
        s = undefined;
      }
      const temDados = s === undefined || s.conversas + s.grupos + s.bloqueadas + s.grupos_permitidos > 0 || ligado;
      if (!sessao.temArquivos() && !temDados) {
        return respostaJson({ para_o_claude: "Não há sessão nem dados guardados neste computador: não há o que desconectar." });
      }
      const conectado = ctx.transporte?.estado().situacao === "conectado";
      const oQue = s ? `${s.conversas} conversa(s) e ${s.grupos} grupo(s) guardados` : "as conversas guardadas";
      const previa: Previa = {
        tipo: "desconectar",
        titulo: "Desconectar o WhatsApp deste computador",
        alvo: "este computador",
        irreversivel: true,
        // 0.31.0, ticket 03: saíram a contagem de respostas de hoje (que continua valendo) e o modelo de transcrição (um
        // arquivo público, que não é apagado): não mudam a decisão. Os avisos do que fica sem cifra continuam.
        detalhes: [
          ...(s ? [] : ["Aviso: o banco guardado está ilegível (a chave do cofre deste computador se perdeu (ou um arquivo foi alterado)). Apago tudo o que conseguir."]),
          `Apaga a sessão, ${oQue}, a lista de grupos escolhidos e a lista "nunca ler". O envio volta a desligado.`,
          conectado ? "O aparelho sai da lista de Aparelhos conectados do celular." : "Aviso: o WhatsApp não está conectado agora; apago tudo aqui, e o aparelho pode continuar em Aparelhos conectados no celular (tire por lá).",
          "Para usar de novo, será preciso parear outra vez.",
          "Aviso: os arquivos que você abriu, em Downloads/WhatsApp Claude (sem cifra), não são apagados; apague-os você, se quiser.",
          ...(comSessaoDoRobo ? ["Aviso: apago a transcrição da sessão atual do robô, que o Claude Code guardou sem cifra em ~/.claude/projects, mas não as sessões antigas; apague-as você, se quiser."] : []),
        ],
        botao: "Desconectar e apagar",
      };
      return escrever("wa_desconectar", {}, previa, async () => {
        const r = await ctx.exigirDono().desconectar();
        return {
          desconectado: true,
          logout_no_whatsapp: r.logout_no_whatsapp,
          frase: r.logout_no_whatsapp
            ? "Desconectado: o aparelho saiu do WhatsApp e tudo foi apagado deste computador."
            : "Tudo foi apagado deste computador. O WhatsApp não confirmou o logout: confira em Aparelhos conectados no celular.",
        };
      });
    },
  );
}
