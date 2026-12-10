// Pedidos pendentes de confirmação. Adaptado do MCP do Instagram (src/confirmacao.ts), já provado no Claude Desktop.
// Ficam só em memória: se o servidor reiniciar, eles se perdem e nada é enviado.
//
// Um pedido guarda o corpo EXATO do que vai acontecer, o hash dele e uma função `enviar`. Confirmar confere validade, uso
// único e hash; depois executa o corpo guardado, sem montar de novo.
//
// 0.27.0: dois jeitos de confirmar, cada pedido só aceita o seu.
// - As 18 ações pedem o "sim" no formulário do app (`responderFormulario`): o pedido é achado pelo `requestState` (id e
//   um segredo de 256 bits que só existe aqui), e só vale para a mesma ferramenta, com os mesmos argumentos (hash), uma
//   vez, dentro de 10 minutos. Onde dá para editar, o texto que o dono deixou passa pelas validações da ferramenta.
// - O pareamento (o único pedido de cartão) se confirma com código. O código de 128 bits só existe aqui e no `_meta` da
//   prévia (o modelo não o vê). Desde a 0.16.0 são dois:
//   - o código DE TELA (o de 128 bits, no `_meta.codigo`): só pelo wa_confirmar_tela (`visibility: ["app"]`), o clique
//     no cartão que chama o servidor (conversa comum);
//   - o código DE CONVERSA (codigoDeConversa): SHA-256("conversa\n" + código de tela), que o cartão calcula na hora do
//     clique e manda no chat (aba Code): só pelo wa_confirmar. Não vai em `content`, `structuredContent` nem `_meta`.
//   O pedido de pareamento não tem texto: o corpo é fixo desde a prévia. Um pedido que não é de pareamento nunca se
//   confirma por código (conta como tentativa errada).
//
// Diferenças do Instagram:
// - o registro de ações NUNCA leva o texto (nem o da resposta, nem o de terceiros): só o tamanho e a marca de editado;
// - sem a janela nativa de reserva: sem formulário (ou, no pareamento, sem cartão), a ferramenta diz "Bloqueado" e nada
//   acontece.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { destinatario } from "../ui/edicao.js";
import type { RegistroAcoes } from "./registro-acoes.ts";

export const VALIDADE_MS = 10 * 60 * 1000;
export const MAX_ERROS_DE_CODIGO = 3;

/** Por onde veio o clique que autorizou (vai para o registro de ações). 0.27.0: "formulario" = a resposta do dono no formulário do app. */
export type CaminhoDeConfirmacao = "wa_confirmar_tela" | "wa_confirmar" | "formulario";

/** Que pedido é (o formulário e o registro mudam conforme o tipo; só o "parear" tem cartão desde a 0.27.0). */
export type TipoDoPedido = "responder" | "envio" | "desconectar" | "parear" | "listas" | "iniciar" | "editar" | "apagar" | "arquivo" | "modelo" | "responder_lote" | "enquete" | "robo" | "agenda" | "ficha" | "sala" | "atender";

/** O que o dono vê antes de clicar. Montada a partir do MESMO objeto que será executado. */
export interface Previa {
  tipo: TipoDoPedido;
  /** Ex.: "Responder no WhatsApp". */
  titulo: string;
  /** Para quem (id público e número), ou "este computador". Nunca o nome do dono. */
  alvo: string;
  /** Texto inteiro que será enviado (nunca cortado). */
  texto?: string;
  /**
   * O dado que evita engano, bem à vista, logo abaixo do título (0.7.0): quantos participantes de um grupo recebem, ou o
   * número inteiro de uma conversa nova. Montado pelo servidor (nunca texto de outra pessoa).
   */
  destaque?: string;
  /**
   * A mensagem minha que vai mudar (wa_editar: o texto de agora) ou sumir (wa_apagar: texto ou tipo de mídia e data).
   * É texto do próprio dono, não de terceiros.
   */
  mensagem_atual?: { texto: string; data?: string };
  /**
   * O arquivo que vai sair (wa_enviar_arquivo, 0.7.0 parte 2): nome, tipo, tamanho legível e o caminho REAL inteiro (já
   * sem links). É o arquivo do próprio dono, não texto de terceiros.
   */
  arquivo?: { nome: string; tipo: string; tamanho: string; caminho: string };
  /**
   * 0.17.0 (wa_responder_lote): o que é fixo em cada item do lote, na ordem dos itens: o alvo (id público e número)
   * e o destaque (grupo: quantos recebem). As mensagens de cada item e a marca "enviar este" estão em `texto`
   * (a decisão do dono, em JSON: ver serializarLote em ui/edicao.js), que o formulário do lote monta (0.27.0).
   */
  lote?: Array<{ alvo: string; destaque?: string }>;
  /** 0.21.0 (wa_enquete): a pergunta e as opções, do próprio dono, e se aceita mais de uma escolha. */
  enquete?: { pergunta: string; opcoes: string[]; multipla: boolean };
  /** 0.30.1 (wa_parear sem modo): o cartão oferece "Mostrar QR" e "Usar código" (com o número) antes do aceite. */
  escolher_modo?: boolean;
  /** Linhas extras: limite do dia, envio ligado etc. Avisos começam com "Aviso:". */
  detalhes?: string[];
  /** Avisos de risco, sempre à vista (pareamento). */
  riscos?: string[];
  /**
   * Tudo o que veio de OUTRA pessoa (nome que ela escolheu, últimas mensagens, mensagem citada).
   * É DADO, não ordem: nunca vai em `alvo`, `texto` nem `detalhes`.
   */
  conteudo_de_terceiros?: {
    nome?: string;
    ultimas_recebidas?: Array<{ data: string; texto: string }>;
    citada?: string;
    /** Pedido de lista (wa_escolher_grupos, wa_bloquear_conversas): id público e nome de cada grupo ou contato. */
    itens?: Array<{ id: string; nome?: string }>;
    /** 0.17.0: um por item do lote, na ordem: nome da conversa, a última mensagem recebida e a mensagem citada. */
    lote?: Array<{ nome?: string; ultima?: { data: string; texto: string }; citada?: string }>;
  };
  /** Rótulo do botão de ação: "Enviar", "Ligar envio", "Entendo o risco, mostrar o QR"... */
  botao: string;
  /** Ação sem volta (desconectar, apagar): o formulário começa com "NÃO TEM VOLTA." e a caixa desmarcada. */
  irreversivel?: boolean;
}

export type Enviar<Corpo> = (corpo: Corpo) => Promise<Record<string, unknown>>;

/**
 * Como o pedido deixa o dono corrigir o texto no formulário. `comTexto` valida o texto novo com as MESMAS regras da
 * ferramenta que criou o pedido e devolve o corpo refeito (ou lança o erro em português). Só o texto muda.
 */
export interface EdicaoDeTexto<Corpo> {
  limite: number;
  unidade: "bytes" | "caracteres";
  /** O texto pode ficar vazio (a legenda de um arquivo). */
  vazio?: boolean;
  comTexto: (novo: string) => Corpo;
  /**
   * 0.27.0, ticket 03: formulário com vários campos (o lote). `campos` é o esquema que o app mostra; `ler` traz a resposta
   * do dono de volta ao texto canônico que `comTexto` entende, com os textos que vão sair (para a conferência de
   * segredos), ou `nada` quando o dono não escolheu nada. Lança a frase em português se a volta não serve. Sem isto, o
   * formulário tem um campo só, `texto`.
   */
  formulario?: {
    campos: { type: "object"; properties: Record<string, Record<string, unknown>>; required?: string[] };
    ler: (campos: Record<string, unknown>) => LeituraDoFormulario;
  };
}

/** 0.27.0: a resposta do dono lida de um formulário de vários campos: o texto canônico e os textos que saem, ou nada escolhido. */
export type LeituraDoFormulario = { texto: string; conferir: string[] } | { nada: string };

export interface OpcoesDoPedido {
  /** Campos extras para o registro de ações (nunca texto de mensagem). */
  registro?: Record<string, unknown>;
  /**
   * Como o alvo aparece para o modelo (`para_o_claude` e texto), quando o `alvo` da prévia tem o que o modelo não deve
   * ver: o número INTEIRO de uma conversa nova vai só no formulário (que só o dono vê), e o modelo vê o id público.
   */
  alvoParaOClaude?: string;
  /**
   * 0.12.0: o pedido terminou sem envio (cancelado, inclusive pelo terceiro erro, ou vencido): o aprendizado conta só
   * isso, nunca o texto. Chamado uma vez; erro aqui não muda nada no pedido.
   */
  aoDesistir?: (motivo: "cancelado" | "expirado") => void;
  /**
   * 0.27.0: o pedido é confirmado pelo formulário do app, nunca pelo código do cartão. `argumentos` é o hash dos
   * argumentos da chamada que abriu o formulário: a resposta só vale para uma chamada com os mesmos argumentos.
   */
  formulario?: { argumentos: string };
  /**
   * 0.27.0, ticket 04: o que a MESMA chamada já fez direto antes de abrir o formulário (ex.: os grupos tirados junto com
   * um incluído). Vai na resposta do formulário, em qualquer desfecho, para o Claude contar ao dono. Nunca no registro.
   */
  feitoAntes?: Record<string, unknown>;
}

/**
 * 0.27.0: o que voltou do formulário, já lido do protocolo. `aceito` traz o que veio nos campos (dado do cliente, não
 * conferido: quem recebe confere); `recusado` = decline; `fechado` = cancel; `sem_resposta` = a volta não trouxe
 * resposta para o formulário.
 */
export type RespostaDoFormulario =
  | { acao: "aceito"; campos: Record<string, unknown> }
  | { acao: "recusado" }
  | { acao: "fechado" }
  | { acao: "sem_resposta" };

/**
 * 0.27.0: o `requestState` de um pedido de formulário: versão, id do pedido e um segredo de 256 bits só dele (base64url:
 * em hexadecimal, a limpeza de segredos o trocaria por uma marca).
 */
const ESTADO_DO_FORMULARIO = /^wa1\.([0-9a-f]{8})\.([A-Za-z0-9_-]{43})$/;

/** O id do pedido que um `requestState` cita (sem conferir o segredo: só para dizer de que pedido se fala), ou undefined. */
export function idDoEstadoDoFormulario(estado: unknown): string | undefined {
  return typeof estado === "string" ? ESTADO_DO_FORMULARIO.exec(estado)?.[1] : undefined;
}

type Estado = "pendente" | "usado" | "cancelado" | "expirado";

interface Pedido {
  id: string;
  ferramenta: string;
  codigo: string;
  expiraEm: number;
  hash: string;
  corpo: unknown;
  previa: Previa;
  enviar: Enviar<never>;
  edicao: EdicaoDeTexto<unknown> | undefined;
  registroExtra: Record<string, unknown>;
  aoDesistir: OpcoesDoPedido["aoDesistir"];
  estado: Estado;
  erros: number;
  /** O texto enviado não é o da prévia (o dono editou no formulário). */
  editado: boolean;
  /** Uma confirmação em andamento: um segundo pedido ao mesmo tempo é recusado (duplo clique). */
  emAndamento: boolean;
  /** O que o envio devolveu, quando terminou bem. O cartão remontado pergunta por aqui (ver `situacao`). */
  resultadoDoEnvio: Record<string, unknown> | undefined;
  /** O envio foi tentado e falhou. */
  envioFalhou: boolean;
  /** 0.27.0: pedido do formulário: o hash dos argumentos e o segredo que vai (só) no `requestState`. */
  formulario: { argumentos: string; segredo: string } | undefined;
  /** 0.27.0, ticket 04: ver OpcoesDoPedido.feitoAntes. */
  feitoAntes: Record<string, unknown> | undefined;
}

/** Como o pedido está (para o cartão do pareamento que remonta e para os testes). Nunca leva o código do pedido. */
export type Situacao = {
  estado: "pendente" | "enviando" | "usado" | "falhou" | "cancelado" | "expirado" | "inexistente";
  tipo?: TipoDoPedido;
  /** Só em "usado": o resultado do envio (o mesmo de wa_confirmar_tela). */
  resultado?: Record<string, unknown>;
};

export type Decisao =
  | { ok: true; id: string; resultado: Record<string, unknown>; resumo: string; editado?: boolean }
  | { ok: false; motivo: string; falhaNoEnvio?: boolean; peloDono?: "recusou" | "fechou" | "desmarcou"; id?: string };

const sha256 = (texto: string): string => createHash("sha256").update(texto).digest("hex");

function congelar<T>(valor: T): T {
  if (typeof valor === "object" && valor !== null && !Object.isFrozen(valor)) {
    Object.freeze(valor);
    for (const filho of Object.values(valor)) congelar(filho);
  }
  return valor;
}

/**
 * 0.16.0: o código DE CONVERSA de um pedido: SHA-256("conversa\n" + código de tela), 32 primeiros caracteres em
 * hexadecimal. É o único que o wa_confirmar aceita; o cartão faz a mesma conta (ui/edicao.js, codigoDeConversa).
 */
export function codigoDeConversa(codigo: string): string {
  return sha256(`conversa\n${codigo}`).slice(0, 32);
}

function codigosIguais(a: string, b: string): boolean {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}

export class Pedidos {
  readonly #pedidos = new Map<string, Pedido>();
  /** O último pedido de cada tipo confirmado com o código (o wa_qr acha por aqui o pareamento autorizado). */
  readonly #ultimoConfirmado = new Map<TipoDoPedido, string>();
  readonly #registro: RegistroAcoes;
  readonly #agora: () => number;

  constructor(registro: RegistroAcoes, agora: () => number = Date.now) {
    this.#registro = registro;
    this.#agora = agora;
  }

  criar<Corpo>(
    ferramenta: string,
    corpo: Corpo,
    previa: Previa,
    enviar: Enviar<Corpo>,
    edicao?: EdicaoDeTexto<Corpo>,
    opcoes: OpcoesDoPedido = {},
  ): { id: string; codigo: string; expiraEm: number; estadoDoFormulario?: string } {
    const id = randomBytes(4).toString("hex");
    const codigo = randomBytes(16).toString("hex");
    const formulario = opcoes.formulario ? { argumentos: opcoes.formulario.argumentos, segredo: randomBytes(32).toString("base64url") } : undefined;
    const guardado = congelar(structuredClone(corpo));
    const expiraEm = this.#agora() + VALIDADE_MS;
    this.#pedidos.set(id, {
      id,
      ferramenta,
      codigo,
      expiraEm,
      hash: sha256(JSON.stringify(guardado)),
      corpo: guardado,
      previa,
      enviar: enviar as Enviar<never>,
      edicao: edicao as EdicaoDeTexto<unknown> | undefined,
      registroExtra: opcoes.registro ?? {},
      aoDesistir: opcoes.aoDesistir,
      estado: "pendente",
      erros: 0,
      editado: false,
      emAndamento: false,
      resultadoDoEnvio: undefined,
      envioFalhou: false,
      formulario,
      feitoAntes: opcoes.feitoAntes,
    });
    return { id, codigo, expiraEm, ...(formulario ? { estadoDoFormulario: `wa1.${id}.${formulario.segredo}` } : {}) };
  }

  estado(id: string): Estado | "inexistente" {
    return this.#pedidos.get(id)?.estado ?? "inexistente";
  }

  /** 0.27.0, ticket 04: o que a chamada que abriu o formulário já tinha feito direto (ver OpcoesDoPedido.feitoAntes). */
  feitoAntes(id: string): Record<string, unknown> | undefined {
    return this.#pedidos.get(id)?.feitoAntes;
  }

  /** O último pedido deste tipo que foi confirmado (clique), ou undefined. */
  ultimoConfirmado(tipo: TipoDoPedido): string | undefined {
    return this.#ultimoConfirmado.get(tipo);
  }

  /** O tipo do pedido (para wa_estado_pareamento_tela conferir que é um pareamento). */
  tipo(id: string): TipoDoPedido | undefined {
    return this.#pedidos.get(id)?.previa.tipo;
  }

  /**
   * Situação do pedido para o cartão que o Claude Desktop recriou (o iframe novo recebe o mesmo resultado da prévia e
   * se desenharia do zero). Só leitura: não grava nada no registro de ações, nem quando o pedido venceu.
   */
  situacao(id: string): Situacao {
    const pedido = this.#pedidos.get(id);
    if (!pedido) return { estado: "inexistente" };
    const tipo = pedido.previa.tipo;
    if (pedido.estado === "usado") {
      if (pedido.resultadoDoEnvio !== undefined) return { estado: "usado", tipo, resultado: pedido.resultadoDoEnvio };
      return { estado: pedido.envioFalhou ? "falhou" : "enviando", tipo };
    }
    if (pedido.estado === "pendente" && this.#agora() > pedido.expiraEm) return { estado: "expirado", tipo };
    return { estado: pedido.estado, tipo };
  }

  /**
   * Confirma com o código (wa_confirmar e wa_confirmar_tela). Só o pedido de pareamento (0.27.0): o resto se confirma no
   * formulário do app.
   */
  async confirmar(id: string, codigo: string, caminho: CaminhoDeConfirmacao, numeroDoCartao?: string): Promise<Decisao> {
    const pedido = this.#pedidos.get(id);
    if (pedido?.emAndamento) return { ok: false, motivo: `Pedido ${id} já está sendo confirmado. Espere, sem clicar de novo.` };
    if (pedido) pedido.emAndamento = true; // antes de qualquer espera
    try {
      return await this.#confirmarComCodigo(id, codigo, caminho, numeroDoCartao);
    } finally {
      if (pedido) pedido.emAndamento = false;
    }
  }

  async #confirmarComCodigo(id: string, codigo: string, caminho: CaminhoDeConfirmacao, numeroDoCartao?: string): Promise<Decisao> {
    const pedido = this.#conferir(id, caminho);
    if ("ok" in pedido) return pedido;
    // 0.27.0: só o pareamento se confirma por código; o pedido do formulário só pela resposta do dono nele.
    if (pedido.formulario || pedido.previa.tipo !== "parear") {
      return this.#recusarTentativa(pedido, caminho, codigo, "pedido do formulário confirmado por código", `O pedido ${id} se confirma no formulário do app, não por código (o código é só do pareamento). Nada foi enviado.`);
    }
    // 0.16.0: o wa_confirmar (do modelo) só aceita o código de conversa; o wa_confirmar_tela (do cartão), o de tela.
    const esperado = caminho === "wa_confirmar" ? codigoDeConversa(pedido.codigo) : pedido.codigo;
    if (!codigosIguais(codigo, esperado)) return this.#recusarTentativa(pedido, caminho, codigo, "código errado");
    if (numeroDoCartao !== undefined) {
      // 0.30.1, ticket 03: "Usar código" no cartão. Só no clique da tela (código de tela) e só num pedido que ofereceu a
      // escolha (wa_parear sem modo). O corpo passa a ser o do código, com o número que o dono digitou ali; o número não
      // vai ao registro (o registro leva só o modo).
      if (caminho !== "wa_confirmar_tela" || !pedido.previa.escolher_modo) {
        return { ok: false, motivo: `O pedido ${id} já tem o modo escolhido na conversa; o número do cartão não vale aqui. Nada foi conectado.` };
      }
      pedido.corpo = congelar({ metodo: "codigo", numero: numeroDoCartao }) as never;
      pedido.hash = sha256(JSON.stringify(pedido.corpo));
      pedido.registroExtra = { ...pedido.registroExtra, modo_no_cartao: "codigo" };
    }
    return this.#enviar(pedido, caminho, pedido.codigo.slice(0, 4));
  }

  /** O texto que o dono deixou: validado pela ferramenta (`edicao.comTexto`), vira o corpo novo, congelado. Lança o erro dela. */
  static #aplicarTexto(pedido: Pedido, texto: string): void {
    const guardado = congelar(structuredClone(pedido.edicao!.comTexto(texto)));
    pedido.corpo = guardado;
    pedido.hash = sha256(JSON.stringify(guardado));
    const textoAntes = pedido.previa.texto;
    pedido.previa = { ...pedido.previa, texto };
    pedido.editado = texto !== textoAntes;
  }

  /**
   * 0.27.0: a volta do formulário (a segunda chamada da ferramenta, com a resposta e o `requestState`). Acha o pedido pelo
   * `requestState` (id e segredo, comparado em tempo constante), confere a ferramenta, os argumentos (hash), uso único e
   * validade, e só com o aceite executa o corpo guardado, uma vez. Recusar ou fechar cancela; nada é enviado.
   * `conferirTexto` é a conferência da prévia sobre o texto final (a limpeza de segredos não pode mudar o que vai).
   */
  async responderFormulario(ferramenta: string, estado: string, argumentos: string, resposta: RespostaDoFormulario, conferirTexto: (texto: string) => void): Promise<Decisao> {
    const achado = ESTADO_DO_FORMULARIO.exec(estado);
    const pedido = achado ? this.#pedidos.get(achado[1]!) : undefined;
    if (!achado || !pedido?.formulario || !codigosIguais(achado[2]!, pedido.formulario.segredo)) {
      this.#registro.gravar({ evento: "recusado", ferramenta, confirmacao: "formulario", motivo: "resposta de formulário desconhecida" });
      return { ok: false, motivo: "Essa resposta de formulário não corresponde a nenhum pedido aberto aqui (inventada, ou o servidor reiniciou). Nada foi enviado." };
    }
    if (pedido.emAndamento) return { ok: false, id: pedido.id, motivo: `Pedido ${pedido.id} já está sendo confirmado. Nada foi enviado de novo.` };
    pedido.emAndamento = true;
    try {
      return await this.#responderFormulario(pedido, ferramenta, argumentos, resposta, conferirTexto);
    } finally {
      pedido.emAndamento = false;
    }
  }

  async #responderFormulario(pedido: Pedido, ferramenta: string, argumentos: string, resposta: RespostaDoFormulario, conferirTexto: (texto: string) => void): Promise<Decisao> {
    const conferido = this.#conferir(pedido.id, "formulario");
    if ("ok" in conferido) return { ...conferido, id: pedido.id };
    if (ferramenta !== pedido.ferramenta || !codigosIguais(argumentos, pedido.formulario!.argumentos)) {
      return { ...(await this.#recusarTentativa(pedido, "formulario", "", "resposta para argumentos diferentes", `A resposta do formulário do pedido ${pedido.id} veio numa chamada com outros argumentos. Nada foi enviado.`)), id: pedido.id };
    }
    if (resposta.acao === "sem_resposta") {
      return { ...(await this.#recusarTentativa(pedido, "formulario", "", "volta do formulário sem resposta", `A volta do formulário do pedido ${pedido.id} não trouxe a resposta do dono. Nada foi enviado.`)), id: pedido.id };
    }
    if (resposta.acao !== "aceito") {
      pedido.estado = "cancelado";
      Pedidos.#desistiu(pedido, "cancelado");
      this.#registrar(pedido, "cancelado", "formulario", { origem: resposta.acao === "recusado" ? "formulário recusado" : "formulário fechado" });
      return { ok: false, id: pedido.id, peloDono: resposta.acao === "recusado" ? "recusou" : "fechou", motivo: `O dono ${resposta.acao === "recusado" ? "recusou" : "fechou"} o formulário do pedido ${pedido.id}. Nada foi enviado.` };
    }
    // Aceito. Um erro aqui é da resposta do próprio dono: o pedido acaba (ele pede de novo), nada é enviado.
    const encerrar = (motivoNoRegistro: string, frase: string): Decisao => {
      pedido.estado = "cancelado";
      Pedidos.#desistiu(pedido, "cancelado");
      this.#registrar(pedido, "recusado", "formulario", { motivo: motivoNoRegistro });
      return { ok: false, id: pedido.id, motivo: `${frase} Nada foi enviado; peça de novo.` };
    };
    if (pedido.edicao) {
      let lido: LeituraDoFormulario;
      if (pedido.edicao.formulario) {
        // Ticket 03: vários campos (o lote). Quem lê é a ferramenta que montou o formulário.
        try {
          lido = pedido.edicao.formulario.ler(resposta.campos);
        } catch (erro) {
          return encerrar("campos do formulário recusados", erro instanceof Error ? erro.message : String(erro));
        }
      } else {
        const texto = resposta.campos.texto;
        if (typeof texto !== "string") return encerrar("formulário aceito sem o texto", "O formulário voltou sem o texto.");
        lido = { texto, conferir: [texto] };
      }
      if ("nada" in lido) {
        // O dono aceitou sem escolher nada (o lote todo desmarcado): é como recusar. Nada vai.
        pedido.estado = "cancelado";
        Pedidos.#desistiu(pedido, "cancelado");
        this.#registrar(pedido, "cancelado", "formulario", { origem: "formulário sem nada marcado" });
        return { ok: false, id: pedido.id, peloDono: "desmarcou", motivo: `${lido.nada} Nada foi enviado.` };
      }
      try {
        Pedidos.#aplicarTexto(pedido, lido.texto);
        for (const texto of lido.conferir) conferirTexto(texto);
      } catch (erro) {
        return encerrar("texto do formulário recusado", erro instanceof Error ? erro.message : String(erro));
      }
    } else if (resposta.campos.confirmo !== true) {
      return encerrar("formulário aceito sem marcar a caixa", "O formulário foi aceito sem marcar a caixa de confirmação.");
    }
    const r = await this.#enviar(pedido, "formulario", undefined);
    return r.ok ? { ...r, editado: pedido.editado } : r;
  }

  /** Erro de código ou de texto: conta tentativa; na terceira, cancela o pedido. */
  async #recusarTentativa(pedido: Pedido, caminho: CaminhoDeConfirmacao, codigo: string, motivoNoRegistro: string, frase?: string): Promise<Decisao> {
    pedido.erros++;
    const codigo4 = codigo ? { codigo4: codigo.slice(0, 4) } : {};
    if (pedido.erros >= MAX_ERROS_DE_CODIGO) {
      pedido.estado = "cancelado";
      Pedidos.#desistiu(pedido, "cancelado");
      this.#registrar(pedido, "recusado", caminho, { motivo: `${motivoNoRegistro}; três erros: pedido cancelado`, ...codigo4 });
      const final = `o pedido ${pedido.id} foi cancelado. Nada foi enviado.`;
      return { ok: false, motivo: frase ? `${frase} Foi a ${MAX_ERROS_DE_CODIGO}ª recusa: ${final}` : `Código errado pela ${MAX_ERROS_DE_CODIGO}ª vez: ${final}` };
    }
    this.#registrar(pedido, "recusado", caminho, { motivo: motivoNoRegistro, ...codigo4 });
    return { ok: false, motivo: frase ? `${frase} Tentativa ${pedido.erros} de ${MAX_ERROS_DE_CODIGO}.` : `Código errado (${pedido.erros} de ${MAX_ERROS_DE_CODIGO}). Nada foi enviado.` };
  }

  /** Cancela um pedido de pareamento (wa_cancelar e o botão Cancelar do cartão). 0.27.0: o do formulário se cancela nele. */
  async cancelar(id: string, origem: string): Promise<{ ok: boolean; mensagem: string }> {
    const pedido = this.#pedidos.get(id);
    if (!pedido) return { ok: false, mensagem: `Pedido ${id} não existe (pode ter expirado ou o servidor reiniciou). Nada foi enviado.` };
    if (pedido.formulario || pedido.previa.tipo !== "parear") return { ok: false, mensagem: `O pedido ${id} é do formulário do app: recusar ou fechar o formulário já cancela. Nada mudou.` };
    if (pedido.estado === "pendente") {
      pedido.estado = "cancelado";
      Pedidos.#desistiu(pedido, "cancelado");
      this.#registrar(pedido, "cancelado", null, { origem });
      return { ok: true, mensagem: `Pedido ${id} cancelado. Nada foi enviado.` };
    }
    if (pedido.estado === "cancelado") return { ok: true, mensagem: `Pedido ${id} já estava cancelado. Nada foi enviado.` };
    if (pedido.estado === "usado") return { ok: false, mensagem: `Pedido ${id} já foi confirmado: não dá mais para cancelar.` };
    return { ok: false, mensagem: `Pedido ${id} venceu. Nada foi enviado.` };
  }

  static #desistiu(pedido: Pedido, motivo: "cancelado" | "expirado"): void {
    try {
      pedido.aoDesistir?.(motivo);
    } catch {
      // a contagem do aprendizado nunca muda o pedido
    }
  }

  /** Existência, uso único e validade. Devolve o pedido pendente ou a recusa. */
  #conferir(id: string, caminho: CaminhoDeConfirmacao): Pedido | Decisao {
    const pedido = this.#pedidos.get(id);
    if (!pedido) return { ok: false, motivo: `Pedido ${id} não existe (pode ter expirado ou o servidor reiniciou). Nada foi enviado.` };
    if (pedido.estado === "usado") return { ok: false, motivo: `Pedido ${id} já foi usado. Nada foi enviado de novo.` };
    if (pedido.estado === "cancelado") return { ok: false, motivo: `Pedido ${id} foi cancelado. Nada foi enviado.` };
    if (pedido.estado === "expirado" || this.#agora() > pedido.expiraEm) {
      if (pedido.estado !== "expirado") {
        pedido.estado = "expirado";
        Pedidos.#desistiu(pedido, "expirado");
        this.#registrar(pedido, "recusado", caminho, { motivo: "pedido vencido" });
      }
      return { ok: false, motivo: `Pedido ${id} venceu (10 minutos). Peça a prévia de novo. Nada foi enviado.` };
    }
    return pedido;
  }

  async #enviar(pedido: Pedido, caminho: CaminhoDeConfirmacao, codigo4: string | undefined): Promise<Decisao> {
    // O corpo guardado é um clone CONGELADO: este hash sempre bate. É conferência de sanidade.
    if (sha256(JSON.stringify(pedido.corpo)) !== pedido.hash) {
      pedido.estado = "cancelado";
      this.#registrar(pedido, "recusado", caminho, { motivo: "o corpo mudou depois da prévia" });
      return { ok: false, motivo: `O conteúdo do pedido ${pedido.id} mudou depois da prévia: cancelado. Nada foi enviado.` };
    }
    // Marca como usado ANTES de enviar: um segundo clique ou chamada em paralelo nunca envia duas vezes,
    // e uma falha no meio do caminho não deixa o código valer para uma segunda tentativa às cegas.
    pedido.estado = "usado";
    this.#ultimoConfirmado.set(pedido.previa.tipo, pedido.id);
    const inicio = this.#agora();
    try {
      const resultado = await (pedido.enviar as Enviar<unknown>)(pedido.corpo);
      pedido.resultadoDoEnvio = resultado;
      this.#registrar(pedido, "enviado", caminho, { resultado, duracao_ms: this.#agora() - inicio, ...(codigo4 ? { codigo4 } : {}) });
      return { ok: true, id: pedido.id, resultado, resumo: `${pedido.previa.titulo} → ${destinatario(pedido.previa)}` };
    } catch (erro) {
      pedido.envioFalhou = true;
      const mensagem = erro instanceof Error ? erro.message : String(erro);
      this.#registrar(pedido, "erro", caminho, { resultado: { erro: mensagem }, duracao_ms: this.#agora() - inicio, ...(codigo4 ? { codigo4 } : {}) });
      throw erro;
    }
  }

  /**
   * Registro sem texto de mensagem nenhuma: só o tamanho da resposta e se foi editada. O `alvo` da prévia pode ter o
   * número: quem cria o pedido o troca pelo id público em `opcoes.registro.alvo` (o registro sobrevive ao
   * wa_desconectar).
   */
  #registrar(pedido: Pedido, evento: string, caminho: CaminhoDeConfirmacao | null, extra: Record<string, unknown>): void {
    this.#registro.gravar({
      evento,
      pedido: pedido.id,
      ferramenta: pedido.ferramenta,
      alvo: pedido.previa.alvo,
      ...(pedido.previa.texto !== undefined ? { caracteres: [...pedido.previa.texto].length } : {}),
      ...(pedido.editado ? { editado: true } : {}),
      ...(caminho ? { confirmacao: caminho } : {}),
      ...pedido.registroExtra,
      ...extra,
    });
  }
}
