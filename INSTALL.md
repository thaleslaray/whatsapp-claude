# Instalar o WhatsApp pessoal no Claude

Estas são as instruções oficiais para instalar o WhatsApp pessoal no **Claude Code**, inclusive na aba **Code** do Claude Desktop. Todos os comandos foram testados no Claude Code 2.1.345.

Faça os passos você mesmo, rodando os comandos. Só peça à pessoa para rodar algo quando o passo disser. Não use `claude mcp add` nem `claude mcp add-json`, porque o plugin faz tudo. Ele traz:
- o servidor do WhatsApp;
- o gancho que libera só as leituras;
- as skills `whatsapp-pessoal:primeiros-passos` e `whatsapp-pessoal:rotinas-whatsapp`.

Os passos:
- Conferir o computador
- Instalar o plugin
- Ativar o plugin
- (Opcional) Baixar a extensão do Claude Desktop

---

## Antes de começar

Mande esta mensagem à pessoa e espere ela dizer que pode:

> Vou instalar o plugin `whatsapp-pessoal` no seu Claude, do marketplace `thaleslaray/whatsapp-claude`. Ele traz o WhatsApp, as skills de primeiros passos e de rotinas e um gancho que libera só as leituras. Enviar, editar e apagar continuam pedindo o seu sim. Não vou parear o seu WhatsApp: isso é com você, depois. Atenção: é um cliente não oficial, que viola os termos do WhatsApp e pode levar ao banimento do seu número. Posso começar?

Fale com a pessoa em português do Brasil, em frases curtas e sem jargão. Não use `sudo`. Se um comando pedir senha ou login, ou se falhar, pare e diga à pessoa o que aconteceu.

---

## Conferir o computador

```bash
node --version 2>/dev/null || echo "Node não encontrado"
claude --version 2>/dev/null || echo "claude não encontrado"
claude plugin list 2>/dev/null | grep -i "whatsapp-pessoal" || echo "plugin não instalado"
```

- **Node:** o plugin precisa do **Node 22 ou mais novo**, porque o Claude Code não traz o Node. Se aparecer "Node não encontrado" ou uma versão menor que `v22`, pare. Peça à pessoa para instalar o Node em https://nodejs.org e espere ela avisar. Não instale você.
- **Plugin já instalado:** se o `whatsapp-pessoal` aparecer, não instale de novo. Atualize, primeiro o marketplace e depois o plugin:

  ```bash
  claude plugin marketplace update whatsapp-claude && claude plugin update whatsapp-pessoal@whatsapp-claude
  ```

---

## Instalar o plugin

Rode este bloco inteiro, numa chamada só:

```bash
claude plugin marketplace add thaleslaray/whatsapp-claude && claude plugin install whatsapp-pessoal@whatsapp-claude --scope user && claude plugin list
```

Deu certo se a lista mostrar `whatsapp-pessoal@whatsapp-claude` com `enabled`. O aviso "userConfig options not yet set" é normal: as opções ficam com o padrão. Se a pessoa quiser mudar alguma, é em `/plugin` > **Installed** > `whatsapp-pessoal` > **Configure**.

**Se aparecer "claude não encontrado":** peça à pessoa para digitar na própria sessão, uma linha de cada vez:

```text
/plugin marketplace add thaleslaray/whatsapp-claude
/plugin install whatsapp-pessoal@whatsapp-claude
```

---

## Ativar o plugin

Peça à pessoa para digitar `/reload-plugins` (ou abrir uma sessão nova) e depois pedir **"primeiros passos do WhatsApp"**. A skill Primeiros passos faz o resto, um passo por vez e com o sim dela:

- **Atualização automática:** a skill liga a atualização do marketplace. Num marketplace que não é da Anthropic, ela vem desligada. O caminho à mão é `/plugin` > **Marketplaces** > `whatsapp-claude`.
- **Cópia antiga:** se a pessoa usava o comando antigo, de antes da 0.32.0, a skill Primeiros passos tira a cópia antiga. Os dados e o login continuam valendo.
- **Pareamento:** é pelo **código de 8 letras**. A pessoa digita o código no celular, em **WhatsApp > Configurações > Aparelhos conectados > Conectar um aparelho > Conectar com número de telefone**.
- **O resto:** a skill escolhe os grupos, liga o envio e, se a pessoa quiser, o robô.

Nunca pareie pela pessoa: não chame `wa_parear` e não mostre nem peça o código de pareamento.

---

## (Opcional) Baixar a extensão do Claude Desktop

A extensão só serve para usar o WhatsApp também na **conversa comum** do Claude Desktop. Pergunte à pessoa se ela quer. Se não quiser, pule esta seção.

Rode o bloco inteiro, numa chamada só. Ele baixa a última versão e confere, pelo `whatsapp-pessoal.mcpb.sha256`, se o arquivo é o original:

```bash
(
  cd ~/Downloads
  BASE="https://github.com/thaleslaray/whatsapp-claude/releases/latest/download"
  if curl -fsSL "$BASE/whatsapp-pessoal.mcpb" -o whatsapp-pessoal.mcpb.baixando \
     && ESPERADO="$(curl -fsSL "$BASE/whatsapp-pessoal.mcpb.sha256" | awk '{print $1}')" \
     && [ -n "$ESPERADO" ] \
     && [ "$(shasum -a 256 whatsapp-pessoal.mcpb.baixando | awk '{print $1}')" = "$ESPERADO" ]; then
    mv whatsapp-pessoal.mcpb.baixando whatsapp-pessoal.mcpb && echo "OK: ~/Downloads/whatsapp-pessoal.mcpb"
  else
    rm -f whatsapp-pessoal.mcpb.baixando && echo "FALHOU: não é o arquivo original"
  fi
)
```

Não abra o arquivo: quem instala é a pessoa, com dois cliques. Depois ela fecha o Claude Desktop com **Cmd+Q** e abre de novo.

---

Quando terminar, diga à pessoa:

```
┌─ WhatsApp pessoal instalado ────────────────────────────┐
│ ✓ Plugin whatsapp-pessoal                                │
│ ✓ Leituras liberadas; enviar sempre pede o seu sim       │
│                                                          │
│ ⚡ Digite /reload-plugins e peça                          │
│   "primeiros passos do WhatsApp" para parear             │
└──────────────────────────────────────────────────────────┘
```

---

## Para conferir

- README, com a instalação à mão: https://github.com/thaleslaray/whatsapp-claude#instalação
- Plugins no Claude Code: https://code.claude.com/docs/en/plugins

Estas instruções ficam em `https://raw.githubusercontent.com/thaleslaray/whatsapp-claude/main/INSTALL.md`, para você confirmar a qualquer hora que são as originais.
