// 0.22.0, ticket 04: cron de 5 campos (minuto hora dia-do-mês mês dia-da-semana) com fuso IANA, só com o Intl do Node.
// Aceita `*`, número, lista (1,3), intervalo (8-10) e passo (*/15, 8-18/2). Dia da semana 0-6 (7 também é domingo).
// Sem nomes (jan, seg): o erro diz o que usar. Dia do mês e dia da semana juntos valem como "ou" (como o cron de
// sempre); só um deles restrito vale como "e". Horário de verão: hora que não existe no dia é pulada; hora repetida roda
// uma vez, na primeira. Nunca usa o fuso do sistema.

export interface Cron {
  minutos: Set<number>;
  horas: Set<number>;
  dias: Set<number>;
  meses: Set<number>;
  semana: Set<number>;
  diaRestrito: boolean;
  semanaRestrita: boolean;
}

const CAMPOS: Array<{ nome: string; min: number; max: number }> = [
  { nome: "minuto", min: 0, max: 59 },
  { nome: "hora", min: 0, max: 23 },
  { nome: "dia do mês", min: 1, max: 31 },
  { nome: "mês", min: 1, max: 12 },
  { nome: "dia da semana", min: 0, max: 7 },
];

function lerCampo(texto: string, nome: string, min: number, max: number): { valores: Set<number>; curinga: boolean } {
  const valores = new Set<number>();
  const erro = (): never => {
    throw new Error(`O ${nome} do cron ("${texto}") não vale: use números de ${min} a ${max}, *, listas (1,3), intervalos (8-10) e passos (*/15), sem nomes.`);
  };
  const numero = (t: string): number => {
    if (!/^\d{1,2}$/.test(t)) return erro();
    const n = Number(t);
    return n < min || n > max ? erro() : n;
  };
  let curinga = false;
  for (const parte of texto.split(",")) {
    const [faixa, passoTexto, sobra] = parte.split("/");
    if (sobra !== undefined || faixa === undefined || faixa === "") return erro();
    let passo = 1;
    if (passoTexto !== undefined) {
      if (!/^\d{1,2}$/.test(passoTexto) || Number(passoTexto) < 1) return erro();
      passo = Number(passoTexto);
    }
    let de: number;
    let ate: number;
    if (faixa === "*") {
      de = min;
      ate = nome === "dia da semana" ? 6 : max;
      if (passoTexto === undefined) curinga = true;
    } else if (faixa.includes("-")) {
      const [a, b, resto] = faixa.split("-");
      if (resto !== undefined || a === undefined || b === undefined) return erro();
      de = numero(a);
      ate = numero(b);
      if (de > ate) return erro();
    } else {
      de = numero(faixa);
      ate = passoTexto !== undefined ? max : de;
    }
    for (let v = de; v <= ate; v += passo) valores.add(nome === "dia da semana" && v === 7 ? 0 : v);
  }
  return { valores, curinga };
}

/** Lê o cron de 5 campos. Lança com a frase em português se não vale. */
export function lerCron(texto: string): Cron {
  const campos = texto.trim().split(/\s+/);
  if (campos.length !== 5 || campos[0] === "") throw new Error(`O cron precisa ter 5 campos (minuto hora dia-do-mês mês dia-da-semana), como "0 8 * * *"; recebi ${campos[0] === "" ? 0 : campos.length}.`);
  const lidos = campos.map((c, i) => lerCampo(c, CAMPOS[i]!.nome, CAMPOS[i]!.min, CAMPOS[i]!.max));
  return {
    minutos: lidos[0]!.valores,
    horas: lidos[1]!.valores,
    dias: lidos[2]!.valores,
    meses: lidos[3]!.valores,
    semana: lidos[4]!.valores,
    diaRestrito: !lidos[2]!.curinga,
    semanaRestrita: !lidos[4]!.curinga,
  };
}

const formatadores = new Map<string, Intl.DateTimeFormat>();
function formatador(fuso: string): Intl.DateTimeFormat {
  let f = formatadores.get(fuso);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: fuso, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    formatadores.set(fuso, f);
  }
  return f;
}

/** O fuso é um nome IANA que este Node conhece (America/Sao_Paulo, UTC...)? */
export function fusoValido(fuso: string): boolean {
  try {
    formatador(fuso);
    return fuso.trim() !== "";
  } catch {
    return false;
  }
}

/** O fuso do sistema (o padrão das agendas). */
export function fusoDoSistema(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export interface PartesLocais {
  ano: number;
  mes: number;
  dia: number;
  hora: number;
  minuto: number;
  segundo: number;
}

/** O relógio de parede do instante `ms` no fuso. */
export function partesNoFuso(ms: number, fuso: string): PartesLocais {
  const o: Record<string, number> = {};
  for (const p of formatador(fuso).formatToParts(new Date(ms))) if (p.type !== "literal") o[p.type] = Number(p.value);
  return { ano: o.year!, mes: o.month!, dia: o.day!, hora: o.hour! % 24, minuto: o.minute!, segundo: o.second! };
}

const desvio = (ms: number, fuso: string): number => {
  const p = partesNoFuso(ms, fuso);
  return Date.UTC(p.ano, p.mes - 1, p.dia, p.hora, p.minuto, p.segundo) - Math.floor(ms / 1000) * 1000;
};

/**
 * O instante (ms) em que o relógio de parede do fuso marca esse dia e hora; undefined se essa hora não existe (pulada pelo
 * horário de verão). Se existe duas vezes, a primeira.
 */
export function instanteLocal(fuso: string, ano: number, mes: number, dia: number, hora: number, minuto: number): number | undefined {
  const alvo = Date.UTC(ano, mes - 1, dia, hora, minuto);
  const candidatos = new Set([alvo - desvio(alvo, fuso)]);
  candidatos.add(alvo - desvio([...candidatos][0]!, fuso));
  const certos = [...candidatos].filter((t) => {
    const p = partesNoFuso(t, fuso);
    return p.ano === ano && p.mes === mes && p.dia === dia && p.hora === hora && p.minuto === minuto;
  });
  return certos.length > 0 ? Math.min(...certos) : undefined;
}

const MAXIMO_DE_DIAS = 366 * 8;

/** A próxima execução estritamente depois de `depois` (ms), ou undefined se o cron nunca cai (ex.: 31 de fevereiro). */
export function proximaExecucao(cron: Cron, fuso: string, depois: number): number | undefined {
  const inicio = partesNoFuso(depois, fuso);
  const horas = [...cron.horas].sort((a, b) => a - b);
  const minutos = [...cron.minutos].sort((a, b) => a - b);
  for (let i = 0; i < MAXIMO_DE_DIAS; i++) {
    const d = new Date(Date.UTC(inicio.ano, inicio.mes - 1, inicio.dia + i));
    const mes = d.getUTCMonth() + 1;
    if (!cron.meses.has(mes)) continue;
    const doMes = cron.dias.has(d.getUTCDate());
    const daSemana = cron.semana.has(d.getUTCDay());
    const vale = cron.diaRestrito && cron.semanaRestrita ? doMes || daSemana : doMes && daSemana;
    if (!vale) continue;
    let melhor: number | undefined;
    for (const h of horas) {
      for (const mi of minutos) {
        const t = instanteLocal(fuso, d.getUTCFullYear(), mes, d.getUTCDate(), h, mi);
        if (t !== undefined && t > depois && (melhor === undefined || t < melhor)) melhor = t;
      }
    }
    if (melhor !== undefined) return melhor;
  }
  return undefined;
}
