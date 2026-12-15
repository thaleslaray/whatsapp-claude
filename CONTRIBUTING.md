# Como contribuir

- **Achou um erro?** Abra uma issue com o modelo "Aviso de erro". Diga o que aconteceu, o que esperava, a versão e o sistema.
- **Falha de segurança?** Não abra issue: veja [SECURITY.md](SECURITY.md).
- **Quer mandar mudança?** Abra um pull request pequeno, com uma mudança só, e diga o porquê. Atualize o CHANGELOG.md.

Exemplos e testes usam só dados fictícios (`example.com`, `+55 11 90000-0000`, nomes como Ana e Beto). Nunca cole conversa, número, código de pareamento ou credencial de verdade (as de `mcp/test/fixtures/` são de um aparelho falso).

## Para quem desenvolve

O código está em [`mcp/`](mcp/), em TypeScript, com mais de 1.500 testes que não usam a rede. [`FICHA.md`](FICHA.md) tem a especificação e os desvios de cada versão. Dentro de `mcp/`:

- `npm test` e `npm run typecheck`;
- `npm run pack`: gera `whatsapp-pessoal.mcpb`. Antes do build, `scripts/nativos.mjs` baixa uma vez (com `npm pack`, para `mcp/nativo/`, fora do git) os motores de transcrição `@fugood/node-whisper-<sistema>-<arch>@1.2.0-rc.2`, confere a integridade (sha512) e o sha256 de cada `index.node` e os põe em `mcpb/server/nativo/`;
- `npm run autoteste`: extrai o pacote e testa o servidor dele, sem rede e sem WhatsApp (roda no Mac: usa o `unzip` do sistema). Com `WA_TESTE_MODELO=<caminho do ggml-small-q5_1.bin>` (e `WA_TESTE_AUDIO=<um .ogg>`, ou `<pasta do modelo>/../audio/a60.ogg`), transcreve também um áudio de verdade pelo pacote; sem ela, essa parte é pulada e o autoteste diz isso;
- `npm run check`: tudo isso em sequência;
- `node scripts/chamar.mjs '[{"name":"wa_buscar","arguments":{"texto":"x"}}]'`: chama o servidor recém-construído contra os dados reais deste computador, como cópia leitora, sem reinstalar a extensão (precisa do Claude Desktop aberto e conectado; só as leituras rodam com o código novo). `--ferramentas` lista o que ele anuncia.
