# Dados de teste (falsos)

`credenciais-baileys-7.2.0.json`: as credenciais de um aparelho **FALSO**, geradas pela Baileys 7.2.0 antes da troca para a 7.2.1 (0.31.0, ticket 05), para provar que o login guardado da 7.2.0 continua valendo. As chaves nunca foram registradas no WhatsApp: `registered` é `false`, o `me` é o número fictício `5511900000000` com o nome "Autoteste", e nenhuma conta real foi pareada com elas. Não são segredo de ninguém.

`credenciais-baileys-7.2.1.json`: o mesmo, gerado pela Baileys 7.2.1 antes da troca para a 7.2.2 (0.31.3, ticket 01), para provar que o login guardado da 7.2.1 continua valendo. Também de um aparelho **FALSO**, com o mesmo `me` fictício e `registered` `false`.

`credenciais-baileys-7.2.2.json`: o mesmo, gerado pela Baileys 7.2.2 antes da troca para a 7.2.3 (0.32.2, ticket 01), para provar que o login guardado da 7.2.2 continua valendo. Também de um aparelho **FALSO**, com o mesmo `me` fictício e `registered` `false`.

A varredura de segredos (gitleaks) acusa o campo `advSecretKey` destes arquivos como `generic-api-key`: por isso cada um está em `segredosExcecoes` no `liberar.json`, só essa regra e só o arquivo. Nunca ponha aqui credenciais de um aparelho de verdade.
