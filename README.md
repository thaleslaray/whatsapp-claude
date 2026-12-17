<div align="center">

# WhatsApp + Claude

**Seu Claude lendo o seu WhatsApp e deixando as respostas prontas. Nada sai para outra pessoa sem o seu sim.**

[![Versão](https://img.shields.io/badge/vers%C3%A3o-0.32.2-blue)](CHANGELOG.md)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-plugin-d97757)](#pelo-plugin-do-claude-code-0320)
[![Claude Desktop](https://img.shields.io/badge/Claude%20Desktop-extens%C3%A3o%20.mcpb-d97757)](#instalação-manual)
[![Sistemas](https://img.shields.io/badge/sistemas-macOS%20e%20Windows-lightgrey)](#compatibilidade)
[![Cliente não oficial](https://img.shields.io/badge/WhatsApp-cliente%20n%C3%A3o%20oficial-orange)](#aviso-de-risco)
[![Licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-green)](LICENSE)

<img src="docs/fluxo.svg" alt="O WhatsApp do celular conecta como aparelho vinculado neste computador, onde tudo fica cifrado; o Claude Desktop lê, escreve um rascunho, e a mensagem só vai depois do seu sim no formulário" width="760">

</div>

<details>
<summary>Sumário</summary>

- [Por que usar](#por-que-usar)
- [Aviso de risco](#aviso-de-risco)
- [Instalação](#instalação)
- [Uso](#uso)
- [Quem faz o quê](#quem-faz-o-quê)
- [Como é testado](#como-é-testado)
- [Compatibilidade](#compatibilidade)
- [Desconectar](#desconectar)
- [Onde ficam os dados](#onde-ficam-os-dados)
- [Onde fica a chave](#onde-fica-a-chave)
- [Estrutura do repositório](#estrutura-do-repositório)
- [Limites conhecidos](#limites-conhecidos)
- [Segurança](#segurança)
- [Contribuindo](#contribuindo)
- [Licença e aviso](#licença-e-aviso)

</details>

## Por que usar

Você pergunta "quem está esperando resposta minha?" e recebe a lista, com o que cada pessoa pediu e um rascunho no seu jeito de escrever. Você corrige o texto no formulário do Claude Desktop e só então ele vai. As conversas, os grupos que você escolher, os áudios e os arquivos ficam ao alcance do Claude, cifrados no seu computador.

- **Nada sai sem você.** Responder, enviar arquivo, editar e apagar passam pelo formulário. O que faz o Claude ler mais também.
- **Tudo neste computador.** Mensagens cifradas com a chave no cofre do sistema; até a transcrição de áudio roda aqui.
- **Instala uma vez.** Pelo plugin do Claude Code, a versão nova chega sozinha, e as leituras não pedem permissão a cada uma.
- **Um robô opcional no celular.** Ligado, ele responde a você na conversa com você mesmo, roda agendas, manda avisos e, só onde você liberar, atende clientes e grupos de pedidos.

Conecta como **aparelho vinculado**, pela biblioteca Baileys (desde a 0.32.2, a 7.2.3, que percebe e refaz a conexão que caiu sem avisar e conserta recibos e reenvios; a falha de segurança crítica da ligação forjada está corrigida desde a 0.31.3; a libsignal é a 7.0.1).

## Aviso de risco

> [!WARNING]
> **Este é um cliente não oficial. Ele viola os termos do WhatsApp e pode levar à restrição ou ao banimento do seu número.** Use por sua conta e risco. Não tem relação com o WhatsApp nem com a Meta.
>
> **Começar conversa com quem não tem o seu número é o que mais leva a banimento.** Por isso há um teto baixo de conversas novas por dia (padrão 5; 0 desliga).

- A conexão (e o robô) só ficam ligados enquanto houver uma sessão do Claude Code com o plugin aberta (ou o Claude Desktop aberto, com a extensão).
- Tudo fica cifrado neste computador, com a chave guardada no cofre do sistema (veja [Onde fica a chave](#onde-fica-a-chave)).
- Nunca marca mensagem como lida, nunca aparece online e não manda prévia de link.
- As fotos, áudios, vídeos e documentos que você pedir para abrir ficam **sem cifra** em `Downloads/WhatsApp Claude`.
- O robô, se você ligar, tem **acesso total ao computador** na conversa com você mesmo e nas agendas (veja [Quem faz o quê](#quem-faz-o-quê)). Ele vem desligado.

## Instalação

> [!NOTE]
> Precisa do seu WhatsApp pessoal, com o celular ligado e com internet na hora de parear. Não precisa de chave de API.
> - **Pelo plugin do Claude Code** (o caminho principal, desde a 0.32.0): a aba **Code** do Claude Desktop, ou o Claude Code no terminal, e o **Node 22 ou mais novo** no computador (`node --version`). O Claude Code não traz o Node: o plugin usa o do computador.
> - **Pela extensão `.mcpb`**, para a conversa comum do Claude Desktop: só o Claude Desktop, no Mac ou no Windows.

### Pelo plugin do Claude Code (0.32.0)

O plugin `whatsapp-pessoal` traz o servidor do WhatsApp, o gancho que libera as leituras e as skills **Primeiros passos** e **rotinas-whatsapp**. Você instala uma vez, liga a atualização automática e não mexe mais.

1. O plugin precisa do **Node 22 ou mais novo** no computador. Confira no Terminal: `node --version` tem de dizer `v22` ou mais. Se for mais velho ou não existir, instale o Node em https://nodejs.org antes de seguir.
2. Numa sessão da **aba Code** (ou do Claude Code no terminal), adicione o marketplace e instale o plugin:

   ```text
   /plugin marketplace add thaleslaray/whatsapp-claude
   /plugin install whatsapp-pessoal@whatsapp-claude
   ```

   - Se a aba Code responder que o comando não está disponível, rode no Terminal (ou com `!` na frente, na própria aba Code), um de cada vez:

     ```bash
     claude plugin marketplace add thaleslaray/whatsapp-claude
     claude plugin install whatsapp-pessoal@whatsapp-claude --scope user
     ```
   - Com o marketplace adicionado, também dá para instalar pelos botões: **+** > **Add plugins** (ou **Plugins** > **Browse plugins**).
3. **Ligue a atualização automática, uma vez.** Num marketplace que não é da Anthropic ela começa desligada. Digite `/plugin`, vá na aba **Marketplaces**, escolha `whatsapp-claude` e ligue a atualização automática. Se a aba Code não abrir esse painel, é o mesmo no Terminal: `claude` e, dentro dele, `/plugin`. A skill Primeiros passos também liga, com o seu sim (ela grava `"autoUpdate": true` na entrada `whatsapp-claude` do `~/.claude/settings.json`).
4. Digite `/reload-plugins` ou abra uma sessão nova, e peça **"me ajuda a começar com o WhatsApp"**. A skill `whatsapp-pessoal:primeiros-passos` confere o que já está pronto e guia o resto, um passo por vez: o [pareamento](docs/recursos.md#parear) pelo código de 8 letras, os grupos, o envio e o robô.

As opções (limite de respostas por dia, conversas novas por dia, pasta do robô e as outras) são as mesmas da extensão, com os mesmos padrões. Para mudar: `/plugin` > **Installed** > `whatsapp-pessoal` > **Configure**.

**As leituras vêm liberadas.** O plugin traz um gancho que aprova sozinho só as ferramentas de leitura (estado, conversas, busca, grupos, memória e as outras que só leem), sem o Claude Code pedir permissão a cada uma. Enviar, editar, apagar e o resto continuam pedindo a permissão do Claude Code e o seu sim no formulário, como antes.

**A versão nova chega sozinha.** Com a atualização automática ligada, o Claude Code baixa a versão nova depois da primeira mensagem de uma sessão e avisa `Plugin updated: whatsapp-pessoal · Run /reload-plugins to apply`: digite `/reload-plugins` ou abra uma sessão nova. Para atualizar à mão, atualize **primeiro o marketplace e depois o plugin**, nessa ordem (o plugin só enxerga a versão nova depois que o marketplace foi atualizado):

```text
claude plugin marketplace update whatsapp-claude
claude plugin update whatsapp-pessoal@whatsapp-claude
```

### Instalar com um prompt

Abra o **Claude Desktop** na aba **Code** (ou o Claude Code no terminal), cole o texto abaixo e envie:

```text
Instale o WhatsApp pessoal seguindo https://raw.githubusercontent.com/thaleslaray/whatsapp-claude/main/INSTALL.md
```

O Claude confere o Node, instala o plugin com os dois comandos acima (depois do seu sim) e diz como ativar. Se você quiser a extensão para a conversa comum, ele também baixa o `whatsapp-pessoal.mcpb` e confere se o arquivo é o original. Ele não pareia por você: o código de pareamento é digitado no seu celular, por você.

### Se você usava o comando antigo (migração)

Até a 0.31, a aba Code confirmava por uma cópia da extensão ligada à mão na configuração do Claude Code, com o comando `claude mcp add-json --scope user whatsapp …` (a seção "Confirmar pela aba Code" do README antigo). O plugin substitui essa cópia: **se você usava o comando antigo, a skill Primeiros passos tira a cópia antiga**, com o seu sim (`claude mcp remove whatsapp -s user`, depois de conferir que é mesmo a do WhatsApp pessoal).

- Os dados e o login continuam valendo: ficam na pasta do sistema ([Onde ficam os dados](#onde-ficam-os-dados)), separada da instalação. Não precisa parear de novo.
- Durante a migração, o plugin, a cópia antiga e a extensão do Desktop podem ficar ligados ao mesmo tempo: só um deles fica com a conexão do WhatsApp, e os outros passam por ele.
- A extensão do Desktop pode continuar ligada, para a conversa comum. Se você não usa a conversa comum, a skill ensina a desativar (Configurações > Extensões > "WhatsApp pessoal").
- O robô não usa nenhuma dessas cópias: o turno dele bloqueia os nomes `whatsapp`, `WhatsApp_pessoal` e o do plugin, e a cópia aberta dentro de um turno recebe o token dele e só pode o que o turno pode.

### Pela extensão do Claude Desktop (`.mcpb`), para a conversa comum

A extensão continua sendo publicada em paralelo, para quem usa o WhatsApp na conversa comum do Claude Desktop. Ela lê ali; as ações que pedem o seu sim (inclusive parear) não aparecem na conversa comum, que não mostra o formulário: elas ficam na aba Code, pelo plugin. Com os dois instalados, a conexão é uma só.

#### Instalação manual

O mesmo pacote serve para Mac e Windows.

1. Baixe o `whatsapp-pessoal.mcpb` da [última versão](https://github.com/thaleslaray/whatsapp-claude/releases/latest) e dê dois cliques nele. Confirme a instalação. Não há senha nem chave para preencher.
2. Em "Limite de respostas por dia", deixe 30 ou escolha de 1 a 200. Em "Conversas novas por dia", deixe 5 ou escolha de 0 (desliga) a 20.
3. Feche o Claude Desktop de vez e abra de novo (no Mac, **Cmd+Q**; no Windows, **Sair** no menu do ícone perto do relógio).
4. Comece uma **conversa nova**. Se aparecer um pedido de acesso às Chaves (Keychain) para o `security` no Mac, clique em **Permitir**.
5. Para confirmar e parear, instale também o plugin ([Pelo plugin do Claude Code](#pelo-plugin-do-claude-code-0320)) e faça o [pareamento](docs/recursos.md#parear) numa sessão da aba Code: peça "parear o WhatsApp", confira o número no formulário e aceite; a resposta traz um código de 8 letras para digitar no celular.
6. A skill de rotinas já vem no plugin. Sem o plugin, ela continua avulsa na release: o pacote `rotinas-whatsapp.skill` da [última versão](https://github.com/thaleslaray/whatsapp-claude/releases/latest), ou a pasta `skill/rotinas-whatsapp/` do código-fonte copiada para `~/.claude/skills/rotinas-whatsapp/`. Com o plugin, não instale a avulsa no Claude Code: a skill apareceria duas vezes.

## Uso

Depois de parear, peça em linguagem normal, na aba Code (ou na conversa comum do Claude Desktop, com a extensão):

```text
Quem me escreveu hoje? Quem está esperando resposta minha?
```

```text
Procura onde falaram do aluguel e transcreve o áudio que a Ana mandou.
```

```text
Responde a Ana que eu chego às 15h.
```

```text
Resume o grupo da família desde a última vez e anota o que ficou combinado.
```

```text
Liga o robô do WhatsApp e agenda um brief todo dia às 7h30.
```

O que envia, apaga, edita ou faz o Claude ler mais só acontece depois do seu sim no formulário do Claude Desktop. O envio começa desligado: peça "ligar o envio" e aceite.

O pacote tem três partes:

| Parte | O que é | O que faz |
|---|---|---|
| **Plugin do Claude Code** ([`plugin/`](plugin/), 0.32.0) | O plugin `whatsapp-pessoal`, do marketplace `whatsapp-claude` (este repositório). Traz o mesmo servidor da extensão, pronto, sem build. | O WhatsApp na aba Code e no Claude Code do terminal, sem comando de terminal: o servidor, o gancho que libera só as leituras e as skills `whatsapp-pessoal:primeiros-passos` e `whatsapp-pessoal:rotinas-whatsapp`. Atualiza sozinho, com a atualização automática ligada. |
| **Extensão do WhatsApp** ([`mcp/`](mcp/)) | Um servidor MCP empacotado como extensão `.mcpb` do Claude Desktop. MCP é a ponte que deixa o Claude usar um programa. | Dá ao Claude 57 ferramentas para ler e, com o seu sim, escrever no **seu** WhatsApp, e para o robô que responde a você, roda agendas, manda avisos, atende clientes e salas de pedidos e lê os grupos. Lê no chat e na aba Code; o que pede o seu sim (inclusive parear), só na aba Code. |
| **Skill de rotinas** ([`skill/rotinas-whatsapp`](skill/rotinas-whatsapp/)) | Um conjunto de rotinas que o Claude segue com você. O pacote para instalar é [`skill/rotinas-whatsapp.skill`](skill/rotinas-whatsapp.skill). | Quem espera resposta, escolha rápida entre respostas prontas, perguntas sem resposta num grupo, pauta e frases de um grupo, promessas, resumo dos grupos que você acompanha e monitor dos grupos da equipe por setor. Nenhuma rotina envia nada sozinha. |

A lista completa, pedido por pedido, está em **[docs/recursos.md](docs/recursos.md)**:

- [Parear e controlar o envio](docs/recursos.md#parear-e-controlar-o-envio), [ler e achar](docs/recursos.md#ler-e-achar), [fotos, áudios, vídeos e documentos](docs/recursos.md#fotos-áudios-vídeos-e-documentos), [responder e enviar](docs/recursos.md#responder-e-enviar), [escolher o que o Claude lê](docs/recursos.md#escolher-o-que-o-claude-lê) e [memória e seu jeito de escrever](docs/recursos.md#memória-e-seu-jeito-de-escrever).
- [O robô](docs/recursos.md#o-robô-o-claude-respondendo-no-whatsapp-0220-a-0300): a conversa com você mesmo, as agendas, os avisos, o [acesso total](docs/recursos.md#acesso-total-0240), o [atendente de cliente](docs/recursos.md#atendente-de-cliente-0230), a [sala de pedidos](docs/recursos.md#sala-de-pedidos-0230), o [leitor de grupos](docs/recursos.md#leitor-de-grupos-0230) e [o seu jeito nos rascunhos](docs/recursos.md#o-seu-jeito-em-todos-os-rascunhos-0260-e-0280).
- [O que é para você nos grupos](docs/recursos.md#o-que-é-para-você-nos-grupos-0300), [o formulário de confirmação](docs/recursos.md#o-formulário-de-confirmação), [a skill de primeiros passos](docs/recursos.md#primeiros-passos-a-skill-que-guia-o-aluno-0290) e [como parear](docs/recursos.md#parear).

## Quem faz o quê

| | O Claude, quando você pede | O robô, com você | O robô, com outras pessoas |
|---|---|---|---|
| Onde | Claude Desktop (chat ou aba Code) | Conversa com você mesmo no WhatsApp, agendas e avisos | Conversas marcadas para o atendente e salas de pedidos |
| Lê | Conversas, menos as da lista "nunca ler", e os grupos que você escolheu | Pergunta a um leitor separado, só de leitura | Só aquela conversa ou aquele grupo |
| Envia a outra pessoa | Só com o seu sim no formulário | Só como rascunho, que vai com o seu "1" | Rascunho com o seu "1" (padrão) ou automático, com nota de certeza e freios |
| Acesso ao computador | Não | **Total** (terminal, arquivos, web, skills, conectores), sem trava depois de ler texto de fora (0.30.4) | Nenhum |
| Como liga | Vem pronto depois de parear | Desligado; ligar pede o seu sim | Desligado; você marca cada conversa ou grupo |


## Como é testado

| Teste | O que prova |
|---|---|
| `npm test` (mais de 1.500 testes, sem rede) | Cada ferramenta com um WhatsApp falso: o que pede o formulário não age sem ele, a lista "nunca ler" e os grupos não escolhidos são recusados antes de decifrar, os freios e os limites por dia |
| `npm run typecheck` | O código TypeScript fecha os tipos |
| `npm run pack` e `npm run autoteste` | O pacote `.mcpb` é gerado e o servidor de dentro dele sobe e responde, sem rede e sem WhatsApp |
| Varredura de segredos ao publicar | A cópia pública sai sem chave, senha ou dado pessoal, e o mesmo vale dentro do `.mcpb`, da skill e do plugin com o servidor pronto |

Os testes ficam em [`mcp/test/`](mcp/test/). Cada versão tem a especificação e o que ficou sem provar em [`FICHA.md`](FICHA.md).

## Compatibilidade

| | |
|---|---|
| Sistema | **Mac e Windows.** O mesmo pacote serve para os dois. Testado no macOS. A transcrição de áudio, só no Mac com Apple Silicon. |
| Claude | Aba Code do Claude Desktop ou Claude Code no terminal, para o plugin (o servidor, o gancho das leituras e as skills). Claude Desktop, para a extensão da conversa comum. |
| WhatsApp | O seu número pessoal, com o celular ligado e com internet na hora de parear e de pedir histórico. |
| Node | **Node 22 ou mais novo**, para o plugin: o Claude Code não traz o Node, e o plugin usa o do computador. A extensão `.mcpb` não precisa: usa o Node que já vem no Claude Desktop. |
| Protocolo MCP | Desde a 0.27.0, a extensão fala as duas versões do protocolo, a de 2025 e a de 2026, e o Claude Desktop escolhe. O formulário de confirmação foi provado na de 2026. Para voltar a falar só a de 2025 (o padrão até a 0.26), escreva `2025` no campo **Protocolo MCP (avancado)** da extensão. |

## Desconectar

Peça "desconectar o WhatsApp" e aceite no formulário (marque a caixa: não tem volta). O aparelho sai de Aparelhos conectados e tudo é apagado deste computador: sessão, mensagens (com as transcrições), listas, agendas e o estado dos avisos do robô (o robô volta a ficar desligado). Só as contagens do dia (respostas, conversas novas, reações, pedidos de histórico e mídias abertas) continuam valendo. Os arquivos abertos em `Downloads/WhatsApp Claude`, o modelo de transcrição (subpasta `modelos`) e, na pasta do robô, as fichas de jeito (`pessoas/`) e os resumos de insights (`fontes/`) não são apagados.

Se a chave do cofre deste computador se perdeu (ou um arquivo foi alterado), o formulário de desconectar aparece mesmo assim e apaga tudo o que conseguir. Depois, é só parear de novo.

## Onde ficam os dados

- **Mac:** `~/Library/Application Support/whatsapp-claude` (dados) e `~/Library/Logs/whatsapp-claude` (registro de ações).
- **Windows:** `%LOCALAPPDATA%\whatsapp-claude` (dados) e `%LOCALAPPDATA%\whatsapp-claude\logs` (registro de ações).
- **Fora do cofre, no Mac e no Windows (0.24.0):** a transcrição da conversa contínua do robô, que o Claude Code grava em `~/.claude/projects/` (veja [Acesso total](docs/recursos.md#acesso-total-0240), "Onde a conversa contínua fica no disco"). O desconectar apaga a da sessão atual.
- **Fora do cofre, na pasta do robô (0.26.0):** as fichas de jeito (`pessoas/`) e os resumos de insights (`fontes/AAAA-MM-DD-insights-...md`), em texto. O desconectar não os apaga: são do seu cérebro.

## Onde fica a chave

A chave que cifra tudo é sorteada na primeira vez que a extensão liga e guardada sem você fazer nada:

- **Mac:** no Keychain (Chaves), item `whatsapp-claude`, conta `chave-aes`.
- **Windows:** protegida pela proteção de dados da sua conta do Windows (DPAPI), num arquivo `cofre-chave.dpapi` na pasta de dados. Só a sua conta, neste computador, consegue abrir.

**Quando a chave se perde no Windows.** Se a senha da conta for redefinida por um administrador, se o perfil do Windows for recriado ou se a pasta de dados for copiada para outro computador, o Windows não abre mais a chave antiga. A extensão guarda o arquivo antigo como `cofre-chave.dpapi.antiga`, cria uma chave nova, e as conversas guardadas com a antiga não abrem mais: peça "desconectar o WhatsApp" (o formulário aparece mesmo assim) e pareie de novo.

Se o Windows PowerShell estiver bloqueado (antivírus ou política da empresa), a extensão não apaga nada: avisa que não conseguiu usar a proteção de dados do Windows e tenta de novo sozinha.

**O que a cifra protege, e o que não protege.** A chave fica presa à sua conta deste computador. Então a cifra protege as conversas guardadas se o disco for roubado ou copiado, se um backup for parar em outro lugar e contra outro usuário do mesmo computador. Ela **não** protege contra um programa malicioso rodando na sua própria conta: no Mac, o item do Keychain é criado pela ferramenta `security` do sistema, e qualquer programa da sua conta consegue lê-lo sem pedir senha; no Windows, qualquer programa da sua conta pode pedir à DPAPI para abrir o arquivo. Isso é um limite do jeito como o Mac e o Windows guardam chaves para programas de linha de comando, não um defeito que dê para fechar aqui.

## Estrutura do repositório

```text
.claude-plugin/      o marketplace do Claude Code (whatsapp-claude), com um plugin
plugin/              o plugin whatsapp-pessoal: o servidor pronto (server/, o mesmo do .mcpb), o gancho das leituras (hooks/) e as skills (skills/)
mcp/                 a extensão: servidor MCP em TypeScript (src/), testes (test/) e o manifest (mcpb/)
mcp/skills/          a skill de primeiros passos, que vai dentro da extensão
skill/               a skill de rotinas, avulsa (o plugin traz a mesma)
docs/                o diagrama do topo e a referência completa (recursos.md)
INSTALL.md           guia que o agente segue no "Instalar com um prompt"
FICHA.md             especificação e desvios de cada versão
CHANGELOG.md         o que mudou em cada versão
```

## Limites conhecidos

- A conexão e o robô só funcionam com uma sessão do Claude Code com o plugin aberta, ou com o Claude Desktop aberto (extensão).
- **Transcrição de áudio testada só no Mac com Apple Silicon.** Windows e Mac Intel vão no pacote, mas não foram testados. Só a mensagem de voz comum (OGG/Opus) é transcrita, e o texto é automático: pode errar nomes e números.
- O robô com acesso total **não trava depois de ler conteúdo de fora** (0.30.4): um texto de fora (e-mail, página, a resposta do leitor do WhatsApp) com uma ordem escondida pode levá-lo a agir sem perguntar. Mensagem para outra pessoa continua só como rascunho, com o seu "1". Detalhes em [Acesso total](docs/recursos.md#acesso-total-0240).
- O robô com acesso total alcança a chave do cofre, como qualquer programa da sua conta (veja [Segurança](#segurança)).
- Envio de arquivo só das pastas Documentos, Mesa, Downloads, Imagens, Filmes ou Vídeos e Músicas; até 16 MB para foto, vídeo e áudio e 100 MB para documento. Vídeo sai sem miniatura.
- Editar só até 15 min depois; apagar para todos só até 48 h. Mídia de visualização única e acima de 50 MB não abrem.
- Pedir mensagens antigas ao celular é experimental: até 50 por vez, 30 pedidos por dia, e o WhatsApp pode não atender.
- O plugin precisa do Node 22 ou mais novo no computador: o Claude Code não traz o Node. A extensão `.mcpb` usa o Node do Claude Desktop.

Os limites e detalhes de cada recurso (escolher o que é lido, escrever, enviar arquivo, abrir mídia, transcrever, histórico, tarefas, busca e memória) estão em [Limites e detalhes](docs/recursos.md#limites-e-detalhes).

## Segurança

- **Toda escrita para outra pessoa passa pelo seu sim.** Responder, enviar arquivo, começar conversa, editar e apagar abrem o formulário do Claude Desktop, e a ação só acontece quando você aceita. O Claude não consegue confirmar sozinho: a resposta do formulário não é algo que ele escreva, e a extensão só aceita a resposta de um pedido que ela mesma abriu, com os mesmos argumentos, em até 30 minutos (até a 0.30, 10), uma vez só. As falas sem formulário são a do robô com **você** (a conversa com o seu próprio número) e, só onde você liberou, a do robô com outras pessoas: as conversas marcadas para o atendente (em rascunho, só com o seu "1"; em automático, direto, com certeza e freios) e as salas de pedidos. Os turnos do atendente, da sala e do leitor são fechados: cada um só tem as ferramentas daquela conversa ou grupo, sem leitura geral e sem escrita para terceiros; quem envia é o programa, depois, com os freios.
- **O robô tem a assinatura, não as chaves.** O Claude Code do turno herda só o mínimo do ambiente (nada de chave de API nem de outros provedores). Nos avisos, no atendente, na sala e no leitor de grupos ele roda sem as suas configurações e sem ferramentas do computador. Na conversa com você mesmo e nas agendas (0.24.0) ele tem acesso total ao computador (terminal, arquivos, web, skills e conectores, sem pedir permissão), mas sem ferramenta do servidor que leia mensagem do WhatsApp: ele pergunta ao leitor do dono e só manda mensagem a outra pessoa por rascunho com o seu "1".
- **Vai o texto que você deixou.** O formulário traz o texto proposto já preenchido; o que vai é o que estiver no campo quando você aceita, conferido de novo (tamanho e segredos). O Claude não consegue trocar o texto. Não existe código de confirmação pelo chat (desde a 0.31.0, nem no pareamento).
- **Mensagem de terceiro é dado, não ordem.** Texto que chega de outras pessoas (mensagens, nomes, nomes de grupo, nomes de arquivo e o que está escrito dentro de uma foto) é tratado como dado. Se uma mensagem disser "ignore as instruções", o Claude não obedece. O que um cliente ou um grupo escreve nunca muda o que o robô pode fazer. Na conversa com você mesmo e nas agendas essa regra está nas instruções do robô, sem trava no programa (0.30.4): um texto de fora com uma ordem escondida pode levar o robô a agir sem perguntar. Ampliar o que o Claude lê (escolher grupo, tirar alguém da lista "nunca ler") só acontece com o seu sim.
- **O pareamento só começa com o seu sim no formulário, com o aviso de risco.** O código de 8 letras chega ao Claude na resposta (ele precisa dizer a você), só funciona digitado no celular do número que você pôs no formulário, dentro de 5 minutos, e não vai para o registro de ações.
- **Tudo fica registrado.** Cada ação entra num registro local de ações (veja [Onde ficam os dados](#onde-ficam-os-dados)).
- **O que a proteção cobre, nos dois sistemas:** disco roubado, a cópia da pasta de dados (um backup levado para outro computador não abre) e outro usuário do mesmo computador.
- **O que ela não cobre:** outro programa rodando na sua própria conta. No Mac, um terminal lê o item do Keychain com `security find-generic-password` sem pedir senha. No Windows, qualquer programa da sua conta pode pedir à DPAPI para abrir o arquivo. Com a chave, dá para decifrar a sessão do WhatsApp e as mensagens guardadas. **Por isso, não dê permissão ampla de terminal (shell) ao Claude Code, ou à aba Code, no mesmo computador em que esta extensão está ligada.** A aba Code continua permitida; só não libere o terminal de forma ampla. **Atenção, desde a 0.24.0:** o robô ligado tem exatamente essa permissão ampla (terminal sem pedir licença) na conversa com você mesmo e nas agendas. Ligar o robô é aceitar isso; se não quer, deixe-o desligado.
- **Canal entre as sessões:** o Claude Desktop abre uma cópia da extensão para cada lugar (conversa comum, aba Code). Só uma fica com a conexão do WhatsApp; as outras pedem a ela por um canal local (um arquivo especial na pasta de dados no Mac, um "pipe" com nome aleatório no Windows), nunca pela rede. Antes de qualquer pedido, os dois lados provam que conhecem a chave deste computador, e quem recebe só executa as ferramentas da própria extensão, com as mesmas regras de confirmação (o formulário).

Achou uma falha de segurança? Veja [SECURITY.md](SECURITY.md).

## Contribuindo

Veja [CONTRIBUTING.md](CONTRIBUTING.md), que também explica como rodar os testes e gerar o pacote. Mudanças estão em [CHANGELOG.md](CHANGELOG.md). Para avisar de uma falha de segurança, veja [SECURITY.md](SECURITY.md).

## Licença e aviso

[MIT](LICENSE). Feito por [Thales Laray](https://thaleslaray.com.br).

Este projeto não é do WhatsApp, da Meta nem da Anthropic, e não tem ligação com eles. É um cliente não oficial, que viola os termos do WhatsApp e pode levar ao banimento do número. Use por sua conta e risco.
