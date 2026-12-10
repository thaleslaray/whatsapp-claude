// 0.30.0, ticket 05: a calibração do destino com mensagens rotuladas pelo dono (spec 0.30.0, "Calibração"; J8).
//
// A extensão separa até 50 mensagens reais dos grupos de trabalho (recebidas, de outras pessoas, dos últimos 14 dias), misturando os
// quatro destinos; o dono responde "1" (é meu), "2" (não é) ou "?" (pulei) pelo Claude Desktop/Code (wa_calibrar); e a regra do destino
// (destino.ts) é medida contra as respostas. Tudo fica cifrado no atendente.enc (`calibracao`), junto dos exemplos "não é comigo" do
// ticket 02: a amostra (só os ids), os rótulos (só os ids e a resposta) e a última medida (só números e a data). Nada de texto: o texto
// é lido das mensagens guardadas na hora de mostrar. Tirar o grupo (ou apagar a conversa) leva a amostra e os rótulos dele; o
// wa_desconectar apaga o atendente.enc inteiro.
//
// O comando local (scripts/calibracao.ts, `npm run calibracao`) mede de novo com o código da pasta e falha se o acerto cair abaixo da
// última medida guardada com os mesmos rótulos: é a proteção contra piorar a regra.

import { createHash } from "node:crypto";
import { dataIso } from "./apresentacao.ts";
import { descricaoCurta, type Banco, type MensagemGuardada } from "./banco.ts";
import { destinoDaMensagem, oDonoDaLeitura, type Destino, type DestinoDaMensagem, type MotivoDoDestino, type ODono } from "./destino.ts";
import { modoDoGrupo, nomeDoGrupoNoBanco } from "./grupos-de-insight.ts";
import { mencoesVistas, nomesDasMencoes, VOCE_O_DONO, type ContaDoDono, type NomesDasMencoes } from "./mencoes.ts";
import { papelDoGrupo } from "./papel-no-grupo.ts";

/** A ferramenta (só do Claude Desktop/Code: nenhum turno do robô a tem e o servidor recusa o token de turno). */
export const FERRAMENTA_CALIBRAR = "wa_calibrar";

/** Quantas mensagens a amostra tem, no máximo. */
export const TAMANHO_DA_AMOSTRA = 50;
/** De quantos dias para trás vêm as mensagens. */
export const DIAS_DA_AMOSTRA = 14;
/** Quantas perguntas vão em cada lote. */
export const POR_LOTE = 10;
/** A semente quando o dono não escolhe uma. */
export const SEMENTE_PADRAO = 1;
/** Quantos rótulos ficam guardados (os mais novos). */
export const MAXIMO_DE_ROTULOS = 1000;
/** O texto de cada pergunta vai cortado neste tamanho. */
const TAMANHO_DO_TEXTO = 1000;
/** A cota mínima de cada destino que existe entre as candidatas (o resto da amostra vem do sorteio, sem cota). */
export const COTA_MINIMA_POR_DESTINO = 10;

/** Uma mensagem da amostra: só a conversa (jid, nunca sai para o modelo) e o id. */
export interface ItemDaAmostra {
  conversa: string;
  mensagem_id: string;
}

/** Uma mensagem que pode entrar na amostra, com o destino calculado (o destino só serve para a cota; não é guardado nem mostrado). */
export interface Candidata extends ItemDaAmostra {
  destino: Destino;
}

const chaveDoItem = (c: ItemDaAmostra): string => `${c.conversa}\u0000${c.mensagem_id}`;
const sorteio = (semente: number, sal: string, c: ItemDaAmostra): string => createHash("sha256").update(`${semente}\u0000${sal}\u0000${chaveDoItem(c)}`).digest("hex");

/**
 * O sorteio estável: cada candidata ganha um número pelo hash da semente e do id (a ordem de entrada não importa); entram primeiro as
 * primeiras de cada destino até a cota mínima, depois as primeiras do resto até o tamanho. A amostra sai numa segunda ordem, também pelo
 * hash, que mistura os destinos (o dono não vê os destinos em bloco).
 */
export function sortearAmostra(candidatas: readonly Candidata[], semente: number, tamanho = TAMANHO_DA_AMOSTRA): ItemDaAmostra[] {
  const unicas = [...new Map(candidatas.map((c) => [chaveDoItem(c), c])).values()];
  const ordem = unicas.map((c) => ({ c, k: sorteio(semente, "sorteio", c) })).sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
  const cota = Math.min(COTA_MINIMA_POR_DESTINO, Math.floor(tamanho / 4));
  const escolhidas = new Set<string>();
  const porDestino: Partial<Record<Destino, number>> = {};
  for (const { c } of ordem) {
    if (escolhidas.size >= tamanho) break;
    if ((porDestino[c.destino] ?? 0) >= cota) continue;
    porDestino[c.destino] = (porDestino[c.destino] ?? 0) + 1;
    escolhidas.add(chaveDoItem(c));
  }
  for (const { c } of ordem) {
    if (escolhidas.size >= tamanho) break;
    escolhidas.add(chaveDoItem(c));
  }
  return unicas
    .filter((c) => escolhidas.has(chaveDoItem(c)))
    .map((c) => ({ item: { conversa: c.conversa, mensagem_id: c.mensagem_id }, k: sorteio(semente, "ordem", c) }))
    .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
    .map((x) => x.item);
}

// ---------- o que fica guardado (atendente.enc, `calibracao`) ----------

/** "1" é meu, "2" não é, "?" pulei. */
export type RotuloDoDono = "e_meu" | "nao_e" | "pulei";

export interface AmostraDeCalibracao {
  semente: number;
  criada_em: number;
  /** Só os ids, na ordem das perguntas (a pergunta N é o item N-1). */
  itens: ItemDaAmostra[];
}

export interface RotuloDeCalibracao extends ItemDaAmostra {
  rotulo: RotuloDoDono;
  em: number;
}

/** A última medida guardada (a referência do comando local): só números, a data e o resumo do conjunto de rótulos medido. */
export interface MedidaDeCalibracao {
  rotuladas: number;
  comparadas: number;
  acertos: number;
  /** Acertos sobre as comparadas, em porcentagem com uma casa (null sem nenhuma comparada). */
  acerto: number | null;
  /** O SHA-256 (16 primeiros) dos rótulos medidos: outro conjunto de rótulos, outra referência. */
  conjunto: string;
  medido_em: number;
}

// ---------- separar ----------

const DIA_MS = 24 * 60 * 60 * 1000;

/** Os grupos da calibração: os escolhidos, de trabalho, fora a lista "nunca ler" e as salas. */
export function gruposDaCalibracao(banco: Banco): string[] {
  const salas = new Set((banco.atendenteDoRobo().salas ?? []).map((s) => s.grupo));
  return banco.gruposPermitidos().filter((g) => !salas.has(g) && !banco.estaBloqueado(g) && modoDoGrupo(banco, g).modo === "trabalho");
}

/** A leitura de um grupo: as mensagens guardadas, os nomes das menções e o dono (o mesmo que o leitor de grupos usa). */
interface LeituraDoGrupo {
  guardadas: MensagemGuardada[];
  porId: Map<string, MensagemGuardada>;
  nomes: NomesDasMencoes;
  dono: ODono;
}

function lerGrupo(banco: Banco, conta: ContaDoDono, grupo: string): LeituraDoGrupo {
  const guardadas = banco.lerMensagens(grupo);
  const nomes = nomesDasMencoes(banco, conta, guardadas);
  return { guardadas, porId: new Map(guardadas.map((m) => [m.id, m])), nomes, dono: oDonoDaLeitura(nomes, conta.nome, guardadas) };
}

/** Uma leitura por grupo, aberta só quando precisa. */
function leitorDeGrupos(banco: Banco, conta: ContaDoDono): (grupo: string) => LeituraDoGrupo {
  const abertas = new Map<string, LeituraDoGrupo>();
  return (grupo) => {
    let l = abertas.get(grupo);
    if (!l) abertas.set(grupo, (l = lerGrupo(banco, conta, grupo)));
    return l;
  };
}

/** A mensagem serve para a calibração: de outra pessoa, com texto, não apagada. */
const serveParaCalibrar = (m: MensagemGuardada): boolean => !m.de_mim && m.apagada_para_todos === undefined && (m.texto ?? "").trim() !== "";

/** As candidatas: as mensagens que servem, dos últimos 14 dias, de cada grupo, com o destino calculado agora. */
export function candidatasDaCalibracao(banco: Banco, conta: ContaDoDono, grupos: readonly string[], agora: number): Candidata[] {
  const desde = agora - DIAS_DA_AMOSTRA * DIA_MS;
  const saida: Candidata[] = [];
  for (const g of grupos) {
    const { guardadas, dono } = lerGrupo(banco, conta, g);
    for (const m of guardadas) {
      if (m.ts < desde || m.ts > agora + DIA_MS || !serveParaCalibrar(m)) continue;
      const d = destinoDaMensagem(m, dono);
      if (d) saida.push({ conversa: g, mensagem_id: m.id, destino: d.destino });
    }
  }
  return saida;
}

const chavesRotuladas = (rotulos: readonly RotuloDeCalibracao[]): Set<string> => new Set(rotulos.filter((r) => r.rotulo !== "pulei").map(chaveDoItem));

/** Separa e guarda a amostra nova (as já respondidas com 1 ou 2 ficam de fora). Devolve a amostra e quantas candidatas havia. */
export function separarAmostra(banco: Banco, conta: ContaDoDono, grupos: readonly string[], semente: number, agora: number): { amostra: AmostraDeCalibracao; candidatas: number } {
  const ja = chavesRotuladas(banco.atendenteDoRobo().calibracao?.rotulos ?? []);
  const candidatas = candidatasDaCalibracao(banco, conta, grupos, agora).filter((c) => !ja.has(chaveDoItem(c)));
  const amostra: AmostraDeCalibracao = { semente, criada_em: agora, itens: sortearAmostra(candidatas, semente) };
  banco.mudarAtendenteDoRobo((d) => {
    (d.calibracao ??= { exemplos: [] }).amostra = amostra;
  });
  return { amostra, candidatas: candidatas.length };
}

export const amostraGuardada = (banco: Banco): AmostraDeCalibracao | undefined => banco.atendenteDoRobo().calibracao?.amostra;
export const lotesDa = (a: AmostraDeCalibracao): number => Math.ceil(a.itens.length / POR_LOTE);

const cortar = (s: string, max: number): string => ([...s].length > max ? `${[...s].slice(0, max - 1).join("")}…` : s);

/**
 * As perguntas de um lote, como o dono as vê: o número, a data e, em `conteudo_de_terceiros` (é tudo de outras pessoas), o grupo, quem
 * escreveu, o texto com as menções trocadas por nomes (ticket 01) e o que citou. Nunca o destino calculado (para não influenciar o dono).
 * A mensagem que já não está guardada vira `indisponivel`.
 */
export function perguntasDoLote(banco: Banco, conta: ContaDoDono, amostra: AmostraDeCalibracao, lote: number): Array<Record<string, unknown>> {
  const ler = leitorDeGrupos(banco, conta);
  const inicio = (lote - 1) * POR_LOTE;
  return amostra.itens.slice(inicio, inicio + POR_LOTE).map((item, i) => {
    const pergunta = inicio + i + 1;
    const { porId, nomes } = ler(item.conversa);
    const m = porId.get(item.mensagem_id);
    if (!m || !banco.grupoPermitido(item.conversa)) return { pergunta, indisponivel: true };
    const v = mencoesVistas(m, nomes);
    const tipo = descricaoCurta({ tipo: m.tipo });
    const quem = (m.participante ? nomes.nome(m.participante, m.remetente?.numero) : undefined) ?? "alguém";
    let citou: Record<string, string> | undefined;
    if (m.citada) {
      const guardada = m.citada.autor === undefined ? porId.get(m.citada.id) : undefined;
      const autor = v.responde_a ?? (guardada ? (guardada.de_mim ? VOCE_O_DONO : (guardada.participante ? nomes.nome(guardada.participante, guardada.remetente?.numero) : undefined)) : undefined);
      const texto = v.texto_da_citada ?? guardada?.texto;
      citou = { ...(autor ? { quem: autor } : {}), ...(texto ? { texto: cortar(texto, TAMANHO_DO_TEXTO) } : {}) };
    }
    return {
      pergunta,
      data: dataIso(m.ts),
      conteudo_de_terceiros: {
        grupo: nomeDoGrupoNoBanco(banco, item.conversa) ?? "grupo sem nome",
        quem,
        texto: `${tipo}${tipo ? " " : ""}${cortar(v.texto ?? "", TAMANHO_DO_TEXTO)}`,
        ...(citou ? { citou } : {}),
      },
    };
  });
}

// ---------- rotular ----------

const DE_RESPOSTA: Record<string, RotuloDoDono> = { "1": "e_meu", "2": "nao_e", "?": "pulei" };

/**
 * As respostas do dono, na ordem: uma linha ("1 2 ? 2", com espaço, vírgula ou ponto e vírgula; ou colada, "12?2") ou uma lista. Devolve os
 * rótulos, ou a frase do que não é resposta.
 */
export function lerRespostas(respostas: string | readonly string[]): { ok: true; rotulos: RotuloDoDono[] } | { ok: false; frase: string } {
  let partes = typeof respostas === "string" ? respostas.trim().split(/[\s,;]+/u).filter((p) => p !== "") : respostas.map((r) => r.trim());
  if (partes.length === 1 && /^[12?]{2,}$/u.test(partes[0]!)) partes = [...partes[0]!];
  const estranha = partes.find((p) => !(p in DE_RESPOSTA));
  if (estranha !== undefined) return { ok: false, frase: `"${estranha}" não é resposta: use 1 (é meu), 2 (não é) ou ? (pulei). Nada mudou.` };
  return { ok: true, rotulos: partes.map((p) => DE_RESPOSTA[p]!) };
}

/** Guarda as respostas de um lote (a mesma mensagem respondida de novo troca a resposta). Os itens já vêm conferidos. */
export function guardarRotulos(banco: Banco, itens: readonly ItemDaAmostra[], rotulos: readonly RotuloDoDono[], agora: number): void {
  const novos: RotuloDeCalibracao[] = itens.map((item, i) => ({ conversa: item.conversa, mensagem_id: item.mensagem_id, rotulo: rotulos[i]!, em: agora }));
  const chaves = new Set(novos.map(chaveDoItem));
  banco.mudarAtendenteDoRobo((d) => {
    const c = (d.calibracao ??= { exemplos: [] });
    c.rotulos = [...(c.rotulos ?? []).filter((r) => !chaves.has(chaveDoItem(r))), ...novos].slice(-MAXIMO_DE_ROTULOS);
  });
}

/** Quantas perguntas da amostra têm resposta (qualquer uma) e quantos rótulos com 1 ou 2 há guardados (de todas as amostras). */
export function contagemDosRotulos(banco: Banco, amostra: AmostraDeCalibracao | undefined): { respondidas: number; rotuladas: number } {
  const rotulos = banco.atendenteDoRobo().calibracao?.rotulos ?? [];
  const respondidas = new Set(rotulos.map(chaveDoItem));
  return { respondidas: (amostra?.itens ?? []).filter((i) => respondidas.has(chaveDoItem(i))).length, rotuladas: rotulos.filter((r) => r.rotulo !== "pulei").length };
}

// ---------- medir ----------

/** A regra medida (o padrão é a de destino.ts; o teste do mecanismo troca por outra). */
export type RegraDoDestino = (m: MensagemGuardada, dono: ODono) => DestinoDaMensagem | undefined;

type Lado = "e_meu" | "nao_e";

export interface ErroDaMedida extends ItemDaAmostra {
  rotulo: Lado;
  previsto: Lado;
  destino: Destino;
  motivo?: MotivoDoDestino;
}

export interface ResultadoDaMedida {
  /** Rótulos com 1 ou 2 guardados. */
  rotuladas: number;
  /** Rótulos "?" guardados. */
  puladas: number;
  /** Rótulos (1 ou 2) cuja mensagem já não está guardada (ou o grupo saiu da leitura): ficam fora da medida. */
  sem_mensagem: number;
  comparadas: number;
  acertos: number;
  erros: number;
  /** Acertos sobre as comparadas, em porcentagem com uma casa (null sem nenhuma comparada). */
  acerto: number | null;
  matriz: Record<Lado, { previsto_e_meu: number; previsto_nao_e: number }>;
  /** Sem destinatário: quem decide é a IA com o papel do dono no grupo; aqui só o que o dono disse, por grupo com e sem papel. */
  sem_destinatario: { com_papel: Record<Lado, number>; sem_papel: Record<Lado, number>; grupos: Array<{ conversa: string; papel: boolean } & Record<Lado, number>> };
  lista_de_erros: ErroDaMedida[];
  /** Os exemplos "não é comigo" do ticket 02 (fora da medida): o que a regra diz deles hoje. */
  nao_e_comigo: { exemplos: number; sem_mensagem: number; regra_diz_para_o_dono: number; sem_destinatario: number; regra_concorda: number };
  /** O resumo do conjunto de rótulos medido (16 primeiros do SHA-256 dos ids e rótulos). */
  conjunto: string;
}

/** O que a regra prevê: para o dono → é meu; para todos e para outra pessoa → não é; sem destinatário → à parte (undefined). */
export const previsaoDaRegra = (d: Destino): Lado | undefined => (d === "para_o_dono" ? "e_meu" : d === "sem_destinatario" ? undefined : "nao_e");

const porcentagem = (acertos: number, comparadas: number): number | null => (comparadas === 0 ? null : Math.round((acertos / comparadas) * 1000) / 10);

/** Mede a regra contra os rótulos guardados. Não grava nada (o comando local usa esta mesma função, com o código da pasta). */
export function medirCalibracao(banco: Banco, conta: ContaDoDono, regra: RegraDoDestino = destinoDaMensagem): ResultadoDaMedida {
  const c = banco.atendenteDoRobo().calibracao;
  const rotulos = c?.rotulos ?? [];
  const ler = leitorDeGrupos(banco, conta);
  const mensagemDe = (item: ItemDaAmostra): { m: MensagemGuardada; dono: ODono } | undefined => {
    if (!banco.grupoPermitido(item.conversa)) return undefined;
    const l = ler(item.conversa);
    const m = l.porId.get(item.mensagem_id);
    return m && serveParaCalibrar(m) ? { m, dono: l.dono } : undefined;
  };
  const r: ResultadoDaMedida = {
    rotuladas: 0,
    puladas: 0,
    sem_mensagem: 0,
    comparadas: 0,
    acertos: 0,
    erros: 0,
    acerto: null,
    matriz: { e_meu: { previsto_e_meu: 0, previsto_nao_e: 0 }, nao_e: { previsto_e_meu: 0, previsto_nao_e: 0 } },
    sem_destinatario: { com_papel: { e_meu: 0, nao_e: 0 }, sem_papel: { e_meu: 0, nao_e: 0 }, grupos: [] },
    lista_de_erros: [],
    nao_e_comigo: { exemplos: 0, sem_mensagem: 0, regra_diz_para_o_dono: 0, sem_destinatario: 0, regra_concorda: 0 },
    conjunto: "",
  };
  const medidos: string[] = [];
  for (const rot of rotulos) {
    if (rot.rotulo === "pulei") {
      r.puladas++;
      continue;
    }
    r.rotuladas++;
    const achada = mensagemDe(rot);
    const d = achada ? regra(achada.m, achada.dono) : undefined;
    if (!d) {
      r.sem_mensagem++;
      continue;
    }
    medidos.push(`${chaveDoItem(rot)}\u0000${rot.rotulo}`);
    const lado: Lado = rot.rotulo;
    const previsto = previsaoDaRegra(d.destino);
    if (previsto === undefined) {
      const papel = papelDoGrupo(banco, rot.conversa) !== undefined;
      r.sem_destinatario[papel ? "com_papel" : "sem_papel"][lado]++;
      let g = r.sem_destinatario.grupos.find((x) => x.conversa === rot.conversa);
      if (!g) r.sem_destinatario.grupos.push((g = { conversa: rot.conversa, papel, e_meu: 0, nao_e: 0 }));
      g[lado]++;
      continue;
    }
    r.comparadas++;
    r.matriz[lado][previsto === "e_meu" ? "previsto_e_meu" : "previsto_nao_e"]++;
    if (previsto === lado) r.acertos++;
    else {
      r.erros++;
      r.lista_de_erros.push({ conversa: rot.conversa, mensagem_id: rot.mensagem_id, rotulo: lado, previsto, destino: d.destino, ...(d.motivo ? { motivo: d.motivo } : {}) });
    }
  }
  r.acerto = porcentagem(r.acertos, r.comparadas);
  r.conjunto = createHash("sha256").update(medidos.sort().join("\n")).digest("hex").slice(0, 16);
  for (const e of c?.exemplos ?? []) {
    r.nao_e_comigo.exemplos++;
    const achada = mensagemDe(e);
    const d = achada ? regra(achada.m, achada.dono) : undefined;
    if (!d) r.nao_e_comigo.sem_mensagem++;
    else if (d.destino === "para_o_dono") r.nao_e_comigo.regra_diz_para_o_dono++;
    else if (d.destino === "sem_destinatario") r.nao_e_comigo.sem_destinatario++;
    else r.nao_e_comigo.regra_concorda++;
  }
  return r;
}

export type Comparacao =
  | { situacao: "sem_referencia" }
  | { situacao: "rotulos_mudaram" | "piorou" | "igual" | "melhorou"; referencia: MedidaDeCalibracao };

/**
 * A medida contra a última guardada. Outro conjunto de rótulos (o dono respondeu mais, trocou respostas, ou mensagens saíram): não dá para
 * comparar. Com o mesmo conjunto, piorou se o acerto caiu ou se os acertos caíram (a regra que manda uma mensagem certa para "sem
 * destinatário" sobe a porcentagem sem acertar mais).
 */
export function compararComAReferencia(r: ResultadoDaMedida, referencia: MedidaDeCalibracao | undefined): Comparacao {
  if (!referencia) return { situacao: "sem_referencia" };
  if (referencia.conjunto !== r.conjunto) return { situacao: "rotulos_mudaram", referencia };
  const agora = r.acerto ?? 0;
  const antes = referencia.acerto ?? 0;
  if (agora < antes || r.acertos < referencia.acertos) return { situacao: "piorou", referencia };
  if (agora > antes || r.acertos > referencia.acertos) return { situacao: "melhorou", referencia };
  return { situacao: "igual", referencia };
}

export const medidaGuardada = (banco: Banco): MedidaDeCalibracao | undefined => banco.atendenteDoRobo().calibracao?.medida;

/** Guarda a medida como a referência nova, menos quando piorou (salvo `aceitar`: o dono decidiu aceitar a regra nova). */
export function guardarMedida(banco: Banco, r: ResultadoDaMedida, agora: number, aceitar = false): { comparacao: Comparacao; guardada: boolean } {
  const comparacao = compararComAReferencia(r, medidaGuardada(banco));
  if (comparacao.situacao === "piorou" && !aceitar) return { comparacao, guardada: false };
  const medida: MedidaDeCalibracao = { rotuladas: r.rotuladas, comparadas: r.comparadas, acertos: r.acertos, acerto: r.acerto, conjunto: r.conjunto, medido_em: agora };
  banco.mudarAtendenteDoRobo((d) => {
    (d.calibracao ??= { exemplos: [] }).medida = medida;
  });
  return { comparacao, guardada: true };
}

/** O que o wa_estado mostra: a última medida guardada (só números e a data), ou null. */
export function estadoDaCalibracao(banco: Banco): { rotuladas: number; acerto: number | null; medido_em: string } | null {
  const m = medidaGuardada(banco);
  return m ? { rotuladas: m.rotuladas, acerto: m.acerto, medido_em: dataIso(m.medido_em) } : null;
}
