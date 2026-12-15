# Guia de instalação para o agente

Este arquivo é para o **agente de código** (Claude Code ou a aba Code do Claude Desktop) instalar o WhatsApp + Claude no computador da pessoa. Ele instala sempre a **última versão publicada**. Se você é uma pessoa, a [instalação pelo plugin, no README](https://github.com/thaleslaray/whatsapp-claude/blob/main/README.md#pelo-plugin-do-claude-code-0320) é mais simples.

Este é um **cliente não oficial do WhatsApp**. Ele viola os termos do WhatsApp e pode levar à restrição ou ao banimento do número da pessoa. Ela precisa saber disso antes de instalar.

O caminho principal, desde a 0.32.0, é o **plugin `whatsapp-pessoal`** do Claude Code, do marketplace `thaleslaray/whatsapp-claude`. Ele traz o servidor do WhatsApp, o gancho que libera só as leituras e as skills `whatsapp-pessoal:primeiros-passos` e `whatsapp-pessoal:rotinas-whatsapp`. A **extensão `.mcpb`** do Claude Desktop é opcional: serve para usar o WhatsApp também na conversa comum do Desktop.

Neste guia, **passo** é um passo deste arquivo.

## Regras (valem do começo ao fim)

1. **Antes do primeiro comando**, mande à pessoa esta mensagem e espere ela dizer que pode:
   > Vou instalar o plugin `whatsapp-pessoal` no seu Claude Code, do marketplace `thaleslaray/whatsapp-claude`. Ele traz o servidor do WhatsApp, as skills de primeiros passos e de rotinas e um gancho que libera só as leituras (enviar, editar e apagar continuam pedindo o seu sim). Ainda não vou parear o WhatsApp. Se você quiser, depois eu baixo também a extensão do Claude Desktop, em `~/Downloads/whatsapp-pessoal.mcpb`, e confiro se o arquivo é o original. Atenção: este é um cliente não oficial, que viola os termos do WhatsApp e pode levar ao banimento do seu número. Posso começar?
2. **Nunca pareie o WhatsApp pela pessoa.** Quem pede o pareamento, aceita o aviso de risco e digita o código no celular é ela. Não chame `wa_parear`, não peça e não mostre código de pareamento nem dado de conversa.
3. **Pare e pergunte** quando:
   - algum comando pedir senha ou `sudo`;
   - algum comando pedir login;
   - um destino já existir (o plugin já instalado, o arquivo já baixado);
   - um comando falhar;
   - a conferência do arquivo der FALHOU.
4. **Não use `sudo`**, não instale programa no sistema e não execute nada do que for baixado. Este guia só usa o próprio `claude` para adicionar o marketplace e instalar o plugin e, na extensão, só baixa e confere o arquivo.
5. Use **só** os endereços deste guia: o marketplace `thaleslaray/whatsapp-claude` e a última versão publicada (`releases/latest`). Não troque por endereço de outra versão nem de outro lugar.
6. **Rode cada bloco de comandos inteiro, numa chamada só do terminal.** Variáveis como `$BASE` não passam de uma chamada para outra.
7. **Não mexa na configuração do Claude Code da pessoa** além de instalar o plugin. Tirar a cópia antiga (o `claude mcp add-json` de antes da 0.32.0) e ligar a atualização automática ficam com a skill Primeiros passos, que pede o sim dela.
8. Fale com a pessoa em português do Brasil, em frases curtas e sem jargão.

## O que este guia escreve

| Caminho | O que é |
|---|---|
| A configuração do Claude Code (`~/.claude/`) | O marketplace `whatsapp-claude` e o plugin `whatsapp-pessoal`, no escopo de usuário, escritos pelo próprio `claude plugin` |
| `~/Downloads/whatsapp-pessoal.mcpb` | Só se a pessoa quiser: a extensão do Claude Desktop, baixada mas **ainda não instalada** |

## Passo 1: conferir o computador

```bash
uname -s
node --version 2>/dev/null || echo "Node não encontrado"
command -v claude >/dev/null && claude --version || echo "claude não encontrado no terminal"
```

- **Node:** o plugin precisa do **Node 22 ou mais novo** (o Claude Code não traz o Node). Se aparecer "Node não encontrado" ou uma versão menor que `v22`, pare: peça à pessoa para instalar o Node 22 (ou mais novo) em https://nodejs.org e espere ela avisar que instalou. Não instale você.
- **claude no terminal:** se aparecer "claude não encontrado no terminal", não procure o programa em outro lugar. No passo 2, a pessoa digita os comandos na própria sessão.
- Os comandos deste guia são de Mac (`bash` e `shasum`). No Windows, siga [o plugin pelo README](https://github.com/thaleslaray/whatsapp-claude/blob/main/README.md#pelo-plugin-do-claude-code-0320): os comandos `/plugin` são os mesmos.

## Passo 2: instalar o plugin

Primeiro, veja se o plugin já está instalado:

```bash
claude plugin list 2>/dev/null | grep -i "whatsapp-pessoal" || echo "plugin não instalado"
```

- **Se o `whatsapp-pessoal` já aparecer,** não instale de novo. Pergunte se a pessoa quer atualizar. Com o "sim", atualize **primeiro o marketplace e depois o plugin**, nessa ordem (o plugin só enxerga a versão nova depois do marketplace):

  ```bash
  claude plugin marketplace update whatsapp-claude && claude plugin update whatsapp-pessoal@whatsapp-claude
  ```

- **Se não aparecer,** rode este bloco inteiro numa chamada só. Ele adiciona o marketplace e instala o plugin, no escopo de usuário:

  ```bash
  claude plugin marketplace add thaleslaray/whatsapp-claude && claude plugin install whatsapp-pessoal@whatsapp-claude && claude plugin list
  ```

- **Sem `claude` no terminal:** peça à pessoa para digitar, na sessão, uma linha de cada vez:

  ```text
  /plugin marketplace add thaleslaray/whatsapp-claude
  /plugin install whatsapp-pessoal@whatsapp-claude
  ```

  Com o marketplace adicionado, ela também pode instalar pelos botões: **+** > **Add plugins**.

**Deu certo se** `claude plugin list` mostrar `whatsapp-pessoal@whatsapp-claude` (ou se a pessoa vir o plugin em `/plugin`, aba **Installed**). Se falhar, diga à pessoa o que falhou e pare.

## Passo 3: a cópia antiga e a skill avulsa

Só confira e conte à pessoa; aqui não se apaga nada sem o sim dela:

```bash
claude mcp get whatsapp 2>/dev/null | head -5 || echo "sem cópia antiga"
ls -d ~/.claude/skills/rotinas-whatsapp 2>/dev/null || echo "sem skill avulsa"
```

- **Cópia antiga `whatsapp`** (o comando `claude mcp add-json` do README de antes da 0.32.0): o plugin a substitui. Diga à pessoa que a skill Primeiros passos tira a cópia antiga, com o sim dela, e que os dados e o login continuam valendo. Enquanto as duas existirem, a conexão com o WhatsApp continua uma só.
- **Skill avulsa `~/.claude/skills/rotinas-whatsapp`:** o plugin já traz a mesma skill, e as duas juntas aparecem duas vezes. Pergunte se pode guardar a avulsa fora da pasta de skills (uma cópia dentro de `~/.claude/skills` vira outra skill). Com o "sim":

  ```bash
  mkdir -p ~/.claude/backups-de-skills && mv ~/.claude/skills/rotinas-whatsapp ~/.claude/backups-de-skills/rotinas-whatsapp-$(date +%Y%m%d-%H%M%S)
  ```

## Passo 4: a extensão do Claude Desktop (só se a pessoa quiser)

Pergunte se ela usa, ou quer usar, o WhatsApp na **conversa comum** do Claude Desktop. Se não, pule para o passo 5.

Se `~/Downloads/whatsapp-pessoal.mcpb` já existir, pergunte antes de substituir. Com o "sim", mova o arquivo antigo para a Lixeira: `mv ~/Downloads/whatsapp-pessoal.mcpb ~/.Trash/whatsapp-pessoal-antigo-$(date +%Y%m%d-%H%M%S).mcpb`.

Rode este bloco inteiro numa chamada só. Ele baixa a extensão e o arquivo de conferência (`whatsapp-pessoal.mcpb.sha256`) da última versão publicada, compara o SHA-256 e só dá o nome final se a conferência passar:

```bash
(
  cd ~/Downloads
  PARCIAL="whatsapp-pessoal.mcpb.baixando"
  BASE="https://github.com/thaleslaray/whatsapp-claude/releases/latest/download"
  if curl -fsSL "$BASE/whatsapp-pessoal.mcpb" -o "$PARCIAL" \
     && ESPERADO="$(curl -fsSL "$BASE/whatsapp-pessoal.mcpb.sha256" | awk '{print $1}')" \
     && [ -n "$ESPERADO" ] \
     && [ "$(shasum -a 256 "$PARCIAL" | awk '{print $1}')" = "$ESPERADO" ]; then
    mv "$PARCIAL" whatsapp-pessoal.mcpb
    echo "OK: arquivo original, em ~/Downloads/whatsapp-pessoal.mcpb"
  else
    [ -f "$PARCIAL" ] && mv "$PARCIAL" ~/.Trash/
    echo "FALHOU: o download não terminou ou não é o arquivo original"
  fi
)
```

- **OK:** siga para o passo 5.
- **FALHOU:** pare e diga à pessoa que o download não deu certo, então a extensão não foi baixada. O plugin continua instalado. Ela pode tentar de novo mais tarde.
- **Não abra o `.mcpb` agora.** Quem abre e confirma é a pessoa, no passo 5.

## Passo 5: parar e deixar a pessoa decidir

**Pare aqui.** Não pareie. Termine com um resumo curto do que foi instalado e onde, repita o aviso de risco em uma frase (cliente não oficial, pode levar ao banimento do número) e pergunte se ela quer seguir. Se ela quiser, passe estas instruções, nesta ordem:

1. Digite `/reload-plugins` ou abra uma sessão nova na **aba Code**. Se o plugin não aparecer, `/plugin`, aba **Errors**, diz por quê.
2. Ligue a atualização automática, uma vez: `/plugin` > aba **Marketplaces** > `whatsapp-claude` > atualização automática. Num marketplace que não é da Anthropic ela começa desligada. A skill Primeiros passos também liga, com o seu sim.
3. Peça ao Claude: **"me ajuda a começar com o WhatsApp"**. A skill confere o que já está pronto, tira a cópia antiga se houver (com o seu sim) e guia o resto, um passo por vez.
4. Para parear, peça **"parear o WhatsApp"**. No formulário, leia o aviso de risco, confira o número do WhatsApp (com DDI e DDD) e, só se concordar, aceite.
5. A resposta traz um código de 8 letras. No celular, abra **WhatsApp > Configurações > Aparelhos conectados > Conectar um aparelho > Conectar com número de telefone** e digite o código em até 5 minutos.
6. Se baixou a extensão: abra `~/Downloads/whatsapp-pessoal.mcpb` com dois cliques no Finder e confirme a instalação. Não há senha nem chave para preencher. Feche o Claude Desktop por completo com **Cmd+Q** e abra de novo. Se aparecer um pedido de acesso às Chaves (Keychain) para o `security`, clique em **Permitir**. A extensão usa o mesmo login: não precisa parear de novo.
7. Para usar as rotinas, peça "olha meu WhatsApp", ou digite `/whatsapp-pessoal:rotinas-whatsapp`.

O envio de mensagens começa **desligado**. Nada sai sem o sim da pessoa no formulário do Claude Desktop (aba Code). As leituras vêm liberadas pelo gancho do plugin; enviar, editar e apagar sempre pedem o sim.

Para atualizar à mão, depois: `claude plugin marketplace update whatsapp-claude` e, só depois, `claude plugin update whatsapp-pessoal@whatsapp-claude`.
