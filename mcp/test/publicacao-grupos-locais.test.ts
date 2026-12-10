// Publicação, ticket 01: a lista real de grupos de insight vem de um arquivo local da pasta de dados, não do código.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ARQUIVO_DOS_GRUPOS_DE_INSIGHT,
  GRUPOS_DE_INSIGHT_CONHECIDOS,
  definirGruposDeInsightConhecidos,
  ehSementeDeInsight,
  lerGruposDeInsightLocais,
} from "../src/grupos-de-insight.ts";

test("o código não traz nenhum grupo de insight", () => {
  assert.deepEqual(GRUPOS_DE_INSIGHT_CONHECIDOS, []);
});

test("sem o arquivo local, a lista fica vazia", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-grupos-"));
  try {
    assert.deepEqual(lerGruposDeInsightLocais(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("o arquivo local, um por linha, com comentário e linha vazia, vira a semente de insight", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-grupos-"));
  try {
    writeFileSync(join(dir, ARQUIVO_DOS_GRUPOS_DE_INSIGHT), "# meus grupos\r\nGrupo de Ofertas\n\n  Clube dos Agentes  # comentário\n");
    const lista = lerGruposDeInsightLocais(dir);
    assert.deepEqual(lista, ["Grupo de Ofertas", "Clube dos Agentes"]);
    const antes = definirGruposDeInsightConhecidos(lista);
    try {
      assert.equal(ehSementeDeInsight("🚀 GRUPO de Ofertas!"), true);
      assert.equal(ehSementeDeInsight("Outro grupo"), false);
    } finally {
      definirGruposDeInsightConhecidos(antes);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
