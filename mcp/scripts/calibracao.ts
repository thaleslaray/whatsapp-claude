#!/usr/bin/env node
// 0.30.0, ticket 05: a proteção contra piorar a regra do destino (`npm run calibracao`). Roda NESTE computador, com o código DESTA pasta
// (não o da extensão instalada): lê as respostas que o dono deu no wa_calibrar (atendente.enc, cifrado; a chave vem do cofre do sistema,
// como no servidor, e nunca aparece aqui), mede a regra de src/destino.ts contra elas e compara com a última medida guardada pelo
// wa_calibrar (modo medir).
// - Só lê: não grava medida, não fala com o WhatsApp, não sai para a rede. Lê os arquivos como uma cópia leitora (toda gravação do banco
//   é atômica), então pode rodar com o Claude Desktop aberto.
// - A saída é uma linha JSON só com números e a situação (nada de texto, nome ou id).
// Códigos de saída: 0 igual ou melhor; 1 piorou (o acerto ou os acertos caíram com os mesmos rótulos); 2 sem dados ou sem respostas neste
// computador (ou erro); 3 sem referência para comparar (nenhum medir ainda, ou o dono respondeu mais desde o último medir: rode o medir
// no Claude Desktop para guardar a referência nova).
// O CI e a suíte não têm as respostas reais: o mecanismo é provado com dados falsos (test/v0300-calibracao.test.ts).

import { existsSync } from "node:fs";
import { join } from "node:path";
import { Banco } from "../src/banco.ts";
import { compararComAReferencia, medidaGuardada, medirCalibracao } from "../src/calibracao.ts";
import { escolherCofre } from "../src/cofre.ts";
import { lerConfig } from "../src/config.ts";
import { contaDaSessao } from "../src/mencoes.ts";
import { Sessao } from "../src/sessao.ts";

const CODIGO = { igual: 0, melhorou: 0, piorou: 1, rotulos_mudaram: 3, sem_referencia: 3 } as const;

async function principal(): Promise<number> {
  const config = lerConfig();
  // Sem os dados da extensão (outro computador, o CI): não pede a chave ao cofre (que criaria uma) nem cria a pasta.
  if (!existsSync(join(config.dirDados, "atendente.enc"))) {
    console.error("Sem dados da calibração neste computador (o wa_calibrar ainda não guardou respostas aqui).");
    return 2;
  }
  const chave = await escolherCofre(config.dirDados).obterChave();
  const banco = new Banco({ dir: config.dirDados, chave, maxMensagens: config.maxMensagens });
  const conta = await contaDaSessao(new Sessao(config.dirDados, chave));
  const r = medirCalibracao(banco, conta);
  if (r.rotuladas === 0) {
    console.error("O dono ainda não respondeu nenhuma pergunta com 1 ou 2 (wa_calibrar: separar e rotular).");
    return 2;
  }
  const c = compararComAReferencia(r, medidaGuardada(banco));
  console.log(
    JSON.stringify({
      situacao: c.situacao,
      rotuladas: r.rotuladas,
      comparadas: r.comparadas,
      acertos: r.acertos,
      acerto: r.acerto,
      erros: r.erros,
      ...("referencia" in c ? { referencia: { acerto: c.referencia.acerto, acertos: c.referencia.acertos, comparadas: c.referencia.comparadas, medido_em: new Date(c.referencia.medido_em).toISOString() } } : {}),
    }),
  );
  if (c.situacao === "piorou") console.error("A regra piorou contra a última medida guardada.");
  if (c.situacao === "rotulos_mudaram" || c.situacao === "sem_referencia") console.error("Sem referência para estas respostas: rode wa_calibrar com modo medir no Claude Desktop.");
  return CODIGO[c.situacao];
}

try {
  process.exitCode = await principal();
} catch (erro) {
  console.error(`A calibração não rodou: ${erro instanceof Error ? erro.message : String(erro)}`);
  process.exitCode = 2;
}
