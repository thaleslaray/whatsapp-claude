# Dados de teste (falsos)

`credenciais-baileys-7.2.0.json`: as credenciais de um aparelho **FALSO**, geradas pela Baileys 7.2.0 antes da troca para a 7.2.1 (0.31.0, ticket 05), para provar que o login guardado da 7.2.0 continua valendo. As chaves nunca foram registradas no WhatsApp: `registered` é `false`, o `me` é o número fictício `5511900000000` com o nome "Autoteste", e nenhuma conta real foi pareada com elas. Não são segredo de ninguém.

A varredura de segredos (gitleaks) acusa o campo `advSecretKey` deste arquivo como `generic-api-key`: por isso ele está em `segredosExcecoes` no `liberar.json`, só essa regra e só este arquivo. Nunca ponha aqui credenciais de um aparelho de verdade.
