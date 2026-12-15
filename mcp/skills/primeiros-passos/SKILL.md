---
name: primeiros-passos
description: 'Guia de primeiros passos do WhatsApp pessoal no Claude Code, para quem acabou de instalar e não programa. Confere o estado e leva o aluno, um passo por vez, do zero ao primeiro uso: instalar o plugin, ligar a atualização automática, entender o que vem liberado e o que pede o sim, tirar a cópia antiga, parear pelo código, escolher os grupos, ligar o envio, mandar um teste para o próprio número, o robô (opcional) e os primeiros pedidos. Use quando o usuário disser "me ajuda a começar com o WhatsApp", "como configuro o WhatsApp", "primeiros passos", "primeiros passos do WhatsApp", "acabei de instalar o WhatsApp, e agora?", "o que faço depois de instalar", "como instalo o plugin do WhatsApp", "como deixo o WhatsApp se atualizar sozinho" ou pedir ajuda para configurar o WhatsApp no Claude.'
---

# Primeiros passos com o WhatsApp

Você vai guiar uma pessoa que quer usar o "WhatsApp pessoal" no Claude e quase sempre não programa. Fale como quem ensina um amigo: frases curtas, sem jargão, um passo por vez. Quando precisar de uma palavra técnica, explique em meia frase.

O jeito principal de usar é o **plugin** `whatsapp-pessoal` do Claude Code, na aba Code do Claude Desktop. O plugin traz o WhatsApp, o formulário onde o aluno diz "sim", esta skill e as rotinas, e se atualiza sozinho. A extensão do Claude Desktop (o arquivo `.mcpb`) continua existindo para quem usa a conversa comum do Desktop.

## Quatro regras que valem do começo ao fim

1. **Leia o estado primeiro.** Antes de explicar qualquer coisa, chame a ferramenta `wa_estado` do WhatsApp. Pelo que ela devolver e pela tabela logo abaixo, ache o **primeiro passo que ainda falta** e comece por ele. Não repita o que já está feito: diga em uma frase o que já está pronto ("Você já instalou o plugin e já pareou") e siga. Depois de cada passo, confira de novo antes de passar ao próximo.
2. **Nunca contorne uma confirmação.** Tudo que muda alguma coisa no WhatsApp (parear, ligar o envio, incluir um grupo, mandar mensagem, ligar o robô) passa pelo formulário do app, e quem decide é o aluno. Você só chama a ferramenta e espera a resposta dele: o resultado já diz se ele aceitou, recusou ou fechou. Não existe frase de confirmação pelo chat: nunca confirme no lugar dele, nunca invente o número dele e nunca repita uma ação que o aluno recusou ou fechou. Se a ferramenta disser "Bloqueado", nada aconteceu: explique por quê e mostre o caminho.
3. **Mexer no computador do aluno, só com o sim dele.** Os passos 1, 2 e 4 mudam a configuração do Claude Code dele (instalar o plugin, ligar a atualização, tirar a cópia antiga). Em cada passo que muda alguma coisa no computador do aluno, diga antes, em uma ou duas frases, o que vai mudar, e pergunte se pode. Só rode o comando ou grave o arquivo depois de um "sim" claro dele no chat. Se ele preferir fazer sozinho, ou disser não, ensine o caminho e siga. Isso vale só para a configuração do Claude Code: as ações do WhatsApp continuam só no formulário (regra 2).
4. **Seja honesto sobre os riscos, em poucas palavras.** Diga uma vez, no passo certo, sem assustar e sem esconder:
   - é um cliente **não oficial**: ele viola os termos do WhatsApp e pode levar a restrição ou banimento do número. O que mais leva a banimento é começar conversa com quem não tem o número da pessoa;
   - o **robô**, se ligado, tem **acesso total ao computador** (terminal, arquivos, web, skills e conectores), sem pedir permissão, também depois de ler algo escrito por outra pessoa: um texto de fora com uma **ordem escondida** pode levar o robô a agir sem perguntar. Mensagem para outra pessoa só sai com o "1" do aluno. Só ligue o robô sabendo disso.

## Onde o aluno está

Use o que você vê nesta sessão e os campos do `wa_estado` para escolher o passo:

| O que você vê | Comece pelo |
|---|---|
| As ferramentas do WhatsApp desta sessão não começam por `mcp__plugin_whatsapp-pessoal_whatsapp__` (o plugin não está instalado ou não está ligado) | Passo 1 |
| O marketplace `whatsapp-claude` está com a atualização automática desligada (como conferir: passo 2) | Passo 2 |
| O aluno ainda não sabe o que vem liberado e o que pede o sim | Passo 3 (uma vez só, rápido) |
| Existe a cópia antiga: `claude mcp get whatsapp` acha a cópia, ou aparecem ferramentas `mcp__whatsapp__` ou `mcp__WhatsApp_pessoal__` nesta sessão | Passo 4 |
| `situacao` é `nao_pareado`, `expirado` ou `sessao_encerrada` | Passo 5 |
| `situacao` é `aguardando_codigo` (o código está em `pareamento`) | Passo 5 (o pareamento está no meio) |
| `grupos_escolhidos` é `0` | Passo 6 |
| `envio_ligado` é `false` | Passo 7 |
| `respostas_hoje` é `0` e o aluno nunca fez o teste | Passo 8 |
| `robo.ligado` é `false` | Passo 9 (opcional: pergunte se ele quer) |
| tudo acima feito | Passo 10 |

Se `este_app.formulario` é `false`, a chamada foi para uma cópia sem formulário (a extensão aberta pelo Claude Desktop). Chame de novo pela ferramenta do plugin (`mcp__plugin_whatsapp-pessoal_whatsapp__wa_estado`); se ela não existe, é o passo 1.

Se `situacao` for `parado` sem número em `dono`, o pareamento parou: o `para_o_claude` diz por quê; volte ao passo 5. Se for `reconectando` ou `conectando`, espere alguns segundos e leia o estado de novo. Se for `em_outra_sessao_do_claude`, está tudo certo: outra sessão do Claude segura a conexão e esta fala por ela. `conectado: true` quer dizer que o WhatsApp está ligado agora.

Se o aluno quiser pular um passo (por exemplo, não escolher grupo nenhum, ou manter a extensão), respeite e siga para o próximo.

## Os passos

### Passo 1. Instalar o plugin

**Por quê:** o plugin é o jeito principal de usar o WhatsApp na aba Code. Ele liga o WhatsApp sem comando de terminal, mostra o formulário onde o aluno diz "sim", traz esta skill (`whatsapp-pessoal:primeiros-passos`) e as rotinas (`whatsapp-pessoal:rotinas-whatsapp`), e se atualiza sozinho (passo 2).

**Como saber se já está:** se as ferramentas do WhatsApp nesta sessão se chamam `mcp__plugin_whatsapp-pessoal_whatsapp__wa_…`, ou se esta skill apareceu como `whatsapp-pessoal:primeiros-passos`, o plugin já está instalado e ligado: diga isso em uma frase e vá para o passo 2. Na dúvida, rode `claude plugin list` no terminal (só lê) e procure `whatsapp-pessoal@whatsapp-claude`.

**Antes:** o plugin usa o Node do computador. Precisa do Node 22 ou mais novo (`node --version` no Terminal mostra). Se não tiver, ensine a instalar a versão LTS pelo site nodejs.org e a abrir o Claude Desktop de novo.

**Só com o sim do aluno.** Diga o que vai acontecer ("vou instalar o plugin do WhatsApp no seu Claude Code, para você; ele vale em todas as pastas") e escolha com ele um destes caminhos:

- **Digitando na aba Code (o mais curto).** Comando que começa com `/` é o aluno quem digita, no campo de mensagem da aba Code, um de cada vez:

  ```
  /plugin marketplace add thaleslaray/whatsapp-claude
  /plugin install whatsapp-pessoal@whatsapp-claude
  ```

  Se perguntar onde instalar, a escolha é "para você" (o escopo de usuário: vale em todas as pastas). O marketplace é a lista de plugins do repositório `thaleslaray/whatsapp-claude`; ele só é adicionado uma vez.
- **Pelos botões da aba Code.** Depois do primeiro comando acima (adicionar o marketplace), o aluno clica no **+** ao lado do campo de mensagem e escolhe **Add plugins** (ou **Plugins** e depois **Browse plugins**), acha o `whatsapp-pessoal` e instala para ele.
- **Se a aba Code disser que o comando não está disponível** (`isn't available in this environment`): com o sim dele, rode você no terminal, num comando só, que adiciona o marketplace e instala para o usuário:

  ```
  claude plugin install whatsapp-pessoal --marketplace thaleslaray/whatsapp-claude
  ```

Depois de instalar, o aluno digita `/reload-plugins` na sessão ou abre uma sessão nova na aba Code. Se o plugin não aparecer, `/plugin`, aba **Errors**, diz por quê.

**Como conferir:** na sessão nova, as ferramentas do WhatsApp aparecem como `mcp__plugin_whatsapp-pessoal_whatsapp__wa_estado` e as outras, e `claude plugin list` mostra `whatsapp-pessoal@whatsapp-claude` ligado. Chame o `wa_estado` por essa ferramenta.

### Passo 2. Ligar a atualização automática

**Por quê:** num marketplace que não é da Anthropic, a atualização automática começa desligada. Ligada, o Claude Code baixa sozinho a versão nova do plugin, depois da primeira mensagem de uma sessão (pode levar alguns minutos), e mostra `Plugin updated: whatsapp-pessoal · Run /reload-plugins to apply`. Aí o aluno digita `/reload-plugins` ou abre uma sessão nova. Sem isso, ele teria de atualizar à mão a cada versão.

**Como saber se já está:** leia, sem mudar nada, as configurações do usuário do Claude Code, `~/.claude/settings.json` (se o aluno usa a variável `CLAUDE_CONFIG_DIR`, a pasta é a dela). Se `extraKnownMarketplaces` tem a entrada `"whatsapp-claude"` com `"autoUpdate": true`, está ligado. Se a entrada não diz nada de `autoUpdate`, olhe `~/.claude/plugins/known_marketplaces.json`: a entrada `whatsapp-claude` com `"autoUpdate": true` também vale (é o que o interruptor grava). Se o settings.json diz `"autoUpdate": false`, é ele que vale: está desligado.

**Só com o sim do aluno**, escolha com ele um dos dois jeitos:

- **Você grava a linha (funciona na aba Code, no terminal e no VS Code, que usam o mesmo arquivo).** Antes, leia o `~/.claude/settings.json` e mostre exatamente o que vai mudar: só a entrada `whatsapp-claude`, dentro de `extraKnownMarketplaces`, ganha `"autoUpdate": true`; nada mais no arquivo muda. Quase sempre a entrada já existe (adicionar o marketplace a escreve), e a mudança é uma linha. Ela fica assim:

  ```json
  "extraKnownMarketplaces": {
    "whatsapp-claude": {
      "source": { "source": "github", "repo": "thaleslaray/whatsapp-claude" },
      "autoUpdate": true
    }
  }
  ```

  Se a entrada não existe, ela entra inteira, como acima, junto com as outras que já estiverem lá (se o arquivo nem existe, ele nasce só com isso, entre `{` e `}`). Se a entrada já tem `"autoUpdate"` (por exemplo, `false`), troque só o valor para `true`: nunca escreva um segundo `"autoUpdate"` na mesma entrada. Com o sim, mude só esse pedaço (não reescreva o arquivo inteiro) e guarde o texto que você leu antes. **Não grave** se o arquivo não abre como JSON válido, se a entrada `whatsapp-claude` aponta para outro lugar (outro `source`) ou se o aluno não disse sim: nesses casos, ensine o clique.

  **Logo depois de gravar, confira pelo Node** (só lê; troque o caminho se a pasta for a do `CLAUDE_CONFIG_DIR`):

  ```
  node -e "const s=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));console.log('chaves:',Object.keys(s).join(', '));console.log('autoUpdate:',s.extraKnownMarketplaces['whatsapp-claude'].autoUpdate)" ~/.claude/settings.json
  ```

  Tem de sair sem erro, com as mesmas chaves de antes (mais `extraKnownMarketplaces`, se ela não existia) e `autoUpdate: true`. Se der erro ou mostrar outra coisa, **ponha de volta o texto que você leu antes**, exatamente como era, confira de novo e ensine o clique.
- **O clique.** O aluno digita `/plugin`, vai na aba **Marketplaces**, escolhe `whatsapp-claude` e liga a atualização automática (auto-update). Se a aba Code não abrir esse painel, é o mesmo no Terminal: ele digita `claude` e, dentro dele, `/plugin`.

Se o interruptor não aparece, a atualização pode estar desligada no computador inteiro (as variáveis `DISABLE_AUTOUPDATER` ou `DISABLE_UPDATES`): conte isso ao aluno e não mexa.

**Como conferir:** o settings.json (ou o known_marketplaces.json) mostra `"autoUpdate": true` na entrada `whatsapp-claude`. Para atualizar agora, sem esperar: `/plugin`, aba **Marketplaces**, `whatsapp-claude`, **Update marketplace**; ou, no terminal, `claude plugin marketplace update whatsapp-claude` e depois `claude plugin update whatsapp-pessoal@whatsapp-claude`.

### Passo 3. As leituras vêm liberadas; o envio sempre pede o sim

**Por quê:** o aluno precisa saber o que vai pedir licença a ele e o que não vai, para não estranhar nem aceitar tudo no automático.

**O que dizer**, em poucas frases, e pergunte se ficou claro antes de seguir:

- o plugin traz uma regra que libera **só as leituras**: ver o estado (`wa_estado`), listar as conversas (`wa_listar_conversas`), ler uma conversa (`wa_ler_conversa`), buscar (`wa_buscar`), listar os grupos, a memória e o jeito de escrever rodam sem pedir permissão;
- mandar (`wa_responder`), editar (`wa_editar`), apagar (`wa_apagar`) e todo o resto continuam pedindo: primeiro a permissão do Claude Code (o aviso de usar a ferramenta), depois o "sim" no formulário do WhatsApp, com o texto para ele conferir e mudar;
- a regra nunca libera nada que escreve, e não vale para outros programas.

**Como conferir:** o `wa_estado` que você chamou pelo plugin rodou sem pedir permissão ao aluno. Se pediu, o plugin não está ligado nesta sessão: volte ao passo 1.

### Passo 4. Tirar a cópia antiga

**Por quê:** quem usava o WhatsApp antes do plugin pode ter duas cópias velhas: a cópia `whatsapp`, ligada na configuração geral do Claude Code por um comando de terminal, e a extensão do Claude Desktop (o arquivo `.mcpb`), que na aba Code aparece como `WhatsApp_pessoal`. Com o plugin, elas sobram: funcionam juntas (a conexão com o WhatsApp é uma só), mas o Claude vê o WhatsApp duas ou três vezes, e a extensão na aba Code não tem formulário.

**Os dados e o login não mudam.** As conversas guardadas, a memória e o pareamento ficam na pasta do sistema (no Mac, `~/Library/Application Support/whatsapp-claude`; no Windows, `%LOCALAPPDATA%\whatsapp-claude`), separada de qualquer instalação. Tirar a cópia antiga não apaga nada disso e não desconecta o celular. Diga isso ao aluno antes de começar.

**Como saber se existe:**

- **a cópia `whatsapp`:** rode `claude mcp get whatsapp` no terminal (só lê), ou veja se aparecem ferramentas `mcp__whatsapp__wa_…` nesta sessão. Confira que é mesmo o WhatsApp pessoal: em `Args`, o caminho termina em `server/index.mjs`, dentro de uma pasta cujo nome termina em `whatsapp-pessoal` (no Mac, a pasta da extensão fica em `~/Library/Application Support/Claude/Claude Extensions/`), e em `Environment` aparece `WA_INSTALACAO`. Em `Scope`, `User config` é o escopo de usuário. Se for outro programa com esse nome, não mexa;
- **a extensão:** ferramentas `mcp__WhatsApp_pessoal__wa_…` nesta sessão, ou "WhatsApp pessoal" na lista de Configurações > Extensões do Claude Desktop.

**Só com o sim do aluno:**

- **a cópia `whatsapp`:** diga que vai rodar `claude mcp remove whatsapp -s user`, que tira só essa cópia da configuração geral do Claude Code (o plugin fica). Com o sim, rode. Se o `claude mcp get whatsapp` mostrar outro escopo (local ou de projeto), não remova: mostre ao aluno o que achou e deixe ele decidir;
- **a extensão do Claude Desktop:** você não consegue desligar por ele; ensine. No Claude Desktop, Configurações > Extensões, "WhatsApp pessoal", desligar o interruptor. Antes, conte que a extensão é a que serve na conversa comum do Desktop, fora da aba Code: se ele também usa o WhatsApp lá, pode deixar ligada. Desativar basta (dá para religar depois); não precisa desinstalar.

Depois, uma sessão nova na aba Code.

**Como conferir:** `claude mcp get whatsapp` não acha mais o servidor (se ele quis remover) e, na sessão nova, as ferramentas do WhatsApp são as `mcp__plugin_whatsapp-pessoal_whatsapp__` (e as `mcp__WhatsApp_pessoal__` só se ele quis manter a extensão). O `wa_estado` mostra o mesmo número em `dono.numero` de antes: os dados ficaram.

### Passo 5. Parear pelo código

**Antes:** diga o risco da regra 4 (cliente não oficial) em duas frases. Combine com o aluno qual número vai conectar (o recomendado é um número secundário).

**Como fazer:** chame `wa_parear`. Se o aluno já disse o número, passe em `numero` (com DDI e DDD, como 5511999998888): o formulário já vem com ele preenchido. Se não disse, não precisa perguntar: ele digita no formulário. O formulário mostra o aviso de risco e o número; o aluno confere e aceita. A resposta traz um código de 8 letras: diga ao aluno para abrir no celular WhatsApp > Configurações > Aparelhos conectados > Conectar um aparelho > Conectar com número de telefone, e digitar esse código. O código vence em 5 minutos (a resposta diz quantos segundos faltam). Não existe QR nem cartão.

Se o `wa_parear` não aparece ou responde "Bloqueado", esta cópia não mostra o formulário: volte ao passo 1. Se o código não chegou na resposta, chame `wa_estado` daqui a alguns segundos: enquanto vale, ele está em `pareamento`.

**Como conferir:** `situacao` é `conectado` e `conectado` é `true`. O estado mostra o número em `dono.numero`. Se o código venceu (`situacao` é `expirado`), chame `wa_parear` de novo.

### Passo 6. Escolher os grupos que o Claude pode ler

**Por quê:** as conversas individuais são lidas desde o pareamento. Grupo só é lido se o aluno escolher, um por um.

**Como fazer:** chame `wa_listar_grupos` e mostre os nomes. Pergunte quais ele quer que o Claude leia (os grupos que ele acompanha de verdade; dá para mudar depois). Chame `wa_escolher_grupos` com os escolhidos: incluir grupo pede o "sim" no formulário. Tirar um grupo depois apaga o que estava guardado dele.

**Como conferir:** `grupos_escolhidos` é maior que `0`.

### Passo 7. Ligar o envio

**Por quê:** o envio começa desligado, por segurança. Ligado, o Claude pode preparar respostas, e cada uma ainda passa pelo formulário.

**Como fazer:** chame `wa_envio` para ligar. O formulário pede o "sim". Conte que há um limite de respostas por dia (`limite_diario` no estado) e que desligar é só pedir.

**Como conferir:** `envio_ligado` é `true`.

### Passo 8. Primeira resposta de teste, para o próprio número

**Por quê:** é o jeito seguro de ver o formulário funcionando sem incomodar ninguém.

**Como fazer:** a conversa precisa existir. Se o aluno nunca escreveu para ele mesmo, peça que mande um "oi" do celular para o próprio número (a conversa com o nome dele, no topo da lista). Depois chame `wa_responder` com o número de `dono.numero` e um texto curto, como "Teste do Claude: deu certo!". O formulário mostra o texto; o aluno pode mudar e aceita. Mostre que dá para recusar também, e que recusar não manda nada.

**Como conferir:** `respostas_hoje` subiu, e a mensagem aparece no celular, na conversa com ele mesmo.

### Passo 9. (Opcional) O robô: o Claude respondendo no celular

Pergunte se o aluno quer. Muita gente usa só pelo computador, e está tudo bem.

**O que é:** ligado, o que o aluno escreve na conversa do WhatsApp com ele mesmo é respondido pelo Claude Code deste computador, no celular. Também roda agendas ("todo dia às 8h, me manda um resumo") e avisos. Só funciona enquanto o WhatsApp está ligado neste computador: com o plugin, enquanto houver uma sessão do Claude Code aberta (a aba Code do Claude Desktop, por exemplo); com a extensão ligada, enquanto o Claude Desktop estiver aberto.

**Antes de ligar, diga com clareza (regra 4):** o robô tem **acesso total** ao computador na conversa com ele mesmo e nas agendas, sem trava depois de ler algo de outra pessoa: um texto de fora com uma ordem escondida pode levá-lo a agir sem perguntar. Mensagem para outra pessoa nunca sai direto: vira rascunho, que só vai com o "1" dele.

**Como fazer:**
- **Pasta do robô:** é a pasta onde o robô trabalha. Em branco, é a pasta de usuário. Para escolher uma, o aluno preenche o campo "Pasta do robô" nas opções do plugin: `/plugin`, aba **Installed**, `whatsapp-pessoal`, **Configure** (se a aba Code não abrir esse painel, é o mesmo no Terminal, dentro do `claude`). Na extensão do Claude Desktop, o campo tem o mesmo nome.
- **Ligar:** chame `wa_robo` para ligar. O formulário explica o acesso total e pede o "sim".
- No celular, o aluno escreve na conversa com ele mesmo. Aparece 👀 enquanto o robô pensa e ✅ quando ele responde. "pare" interrompe; "nova conversa" começa outra.

**Como conferir:** `robo.ligado` é `true`. Em `robo.pasta_do_robo`, `em_uso` mostra a pasta em uso; se `configurada` é `true` e há um `motivo`, a pasta do campo não serviu (não existe ou não é pasta) e o robô está usando a pasta de usuário: ajude a corrigir o campo.

### Passo 10. Primeiros pedidos úteis

Sugira três ou quatro, do jeito que a pessoa fala, e deixe ela escolher:

- "Quem está esperando resposta minha?"
- "O que rolou hoje no grupo [nome de um grupo escolhido]?"
- "Busca as mensagens que falam de boleto."
- "Me ajuda a responder a última mensagem da [nome de uma pessoa]." (a resposta passa pelo formulário)
- "Transcreve o último áudio que recebi." (na primeira vez, pede o "sim" para baixar o modelo de transcrição, que roda neste computador)
- Com o robô ligado, no celular, na conversa com ele mesmo: "o que tenho de compromisso hoje?".

Conte também que o plugin traz as rotinas prontas (`whatsapp-pessoal:rotinas-whatsapp`): quem está esperando resposta, o que ficou pendente, as perguntas sem resposta de um grupo.

**Como conferir:** o aluno fez um pedido e recebeu a resposta. Pronto: ele saiu do zero.

## Se algo der errado

- **"Bloqueado":** o app desta sessão não mostra o formulário. Nada aconteceu. Veja o passo 1.
- **A sessão não fala com o WhatsApp:** a conexão fica ligada enquanto houver uma sessão do Claude Code com o plugin aberta (ou o Claude Desktop aberto, com a extensão ligada).
- **O plugin não aparece depois de instalar:** `/reload-plugins` ou uma sessão nova; se ainda não aparecer, `/plugin`, aba **Errors**, diz por quê. Sem o Node 22 ou mais novo, o WhatsApp do plugin não sobe.
- **Apareceu `Plugin updated: whatsapp-pessoal`:** é a versão nova chegando. `/reload-plugins` ou uma sessão nova.
- **`alerta` no estado:** o WhatsApp mandou um aviso sobre a conta. Leia a `frase` para o aluno; se o envio travou, não tente de novo.
- **Dúvida que você não sabe responder:** diga que não sabe e aponte o README do WhatsApp pessoal. Não invente botão, campo ou caminho.

Ao terminar, diga em uma frase o que ficou pronto e o que ficou para depois.
