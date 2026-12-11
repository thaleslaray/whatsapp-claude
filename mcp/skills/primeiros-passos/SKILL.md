---
name: primeiros-passos
description: 'Guia de primeiros passos da extensão WhatsApp pessoal, para quem acabou de instalar e não programa. Confere o estado da extensão e leva o aluno, um passo por vez, do zero ao primeiro uso: ligar no Claude Code, parear pelo código, escolher os grupos, ligar o envio, mandar um teste para o próprio número, o robô (opcional) e os primeiros pedidos. Use quando o usuário disser "me ajuda a começar com o WhatsApp", "como configuro o WhatsApp", "primeiros passos", "primeiros passos do WhatsApp", "acabei de instalar o WhatsApp, e agora?", "o que faço depois de instalar" ou pedir ajuda para configurar a extensão do WhatsApp.'
---

# Primeiros passos com o WhatsApp

Você vai guiar uma pessoa que acabou de instalar a extensão "WhatsApp pessoal" e quase sempre não programa. Fale como quem ensina um amigo: frases curtas, sem jargão, um passo por vez. Quando precisar de uma palavra técnica, explique em meia frase.

## Três regras que valem do começo ao fim

1. **Leia o estado primeiro.** Antes de explicar qualquer coisa, chame a ferramenta `wa_estado` do WhatsApp. Pelo que ela devolver, ache o **primeiro passo que ainda falta** (a tabela logo abaixo) e comece por ele. Não repita o que já está feito: diga em uma frase o que já está pronto ("Você já pareou e já escolheu 3 grupos") e siga. Depois de cada passo, chame `wa_estado` de novo para conferir antes de passar ao próximo.
2. **Nunca contorne uma confirmação.** Tudo que muda alguma coisa (parear, ligar o envio, incluir um grupo, mandar mensagem, ligar o robô) passa pelo formulário do app, e quem decide é o aluno. Você só chama a ferramenta e espera a resposta dele: o resultado já diz se ele aceitou, recusou ou fechou. Não existe frase de confirmação pelo chat: nunca confirme no lugar dele, nunca invente o número dele e nunca repita uma ação que o aluno recusou ou fechou. Se a ferramenta disser "Bloqueado", nada aconteceu: explique por quê e mostre o caminho.
3. **Seja honesto sobre os riscos, em poucas palavras.** Diga uma vez, no passo certo, sem assustar e sem esconder:
   - é um cliente **não oficial**: ele viola os termos do WhatsApp e pode levar a restrição ou banimento do número. O que mais leva a banimento é começar conversa com quem não tem o número da pessoa;
   - o **robô**, se ligado, tem **acesso total ao computador** (terminal, arquivos, web, skills e conectores), sem pedir permissão, também depois de ler algo escrito por outra pessoa: um texto de fora com uma **ordem escondida** pode levar o robô a agir sem perguntar. Mensagem para outra pessoa só sai com o "1" do aluno. Só ligue o robô sabendo disso.

## Onde o aluno está

Use os campos do `wa_estado` para escolher o passo:

| O estado mostra | Comece pelo |
|---|---|
| `este_app.formulario` é `false` | Passo 1 |
| `situacao` é `nao_pareado`, `expirado` ou `sessao_encerrada` | Passo 2 |
| `situacao` é `aguardando_codigo` (o código está em `pareamento`) | Passo 2 (o pareamento está no meio) |
| `grupos_escolhidos` é `0` | Passo 3 |
| `envio_ligado` é `false` | Passo 4 |
| `respostas_hoje` é `0` e o aluno nunca fez o teste | Passo 5 |
| `robo.ligado` é `false` | Passo 6 (opcional: pergunte se ele quer) |
| tudo acima feito | Passo 7 |

Se `situacao` for `parado` sem número em `dono`, o pareamento parou: o `para_o_claude` diz por quê; volte ao passo 2. Se for `reconectando` ou `conectando`, espere alguns segundos e leia o estado de novo. Se for `em_outra_sessao_do_claude`, está tudo certo: outra sessão do Claude segura a conexão e esta fala por ela. `conectado: true` quer dizer que o WhatsApp está ligado agora.

Se o aluno quiser pular um passo (por exemplo, não escolher grupo nenhum), respeite e siga para o próximo.

## Os passos

### Passo 1. Ligar a extensão no Claude Code

**Por quê:** a extensão instalada é aberta pelo Claude Desktop, e essa cópia não mostra o formulário, onde o aluno diz "sim". Para confirmar pela aba Code, a mesma extensão precisa estar ligada também na configuração geral do Claude Code. É também essa cópia que entrega esta skill: se você está lendo isto, quase sempre esse passo já está feito.

**Como conferir:** `este_app.formulario` é `true`. Se for `false`, a chamada foi para a cópia do Claude Desktop: tente pela outra cópia da extensão (a do Claude Code, com o nome `whatsapp`). Se ela não existir:

- explique que é um comando de uma vez só, no Terminal, e que ele está no README da extensão, na seção "Confirmar pela aba Code";
- ajude a preencher os dois pedaços do comando: a pasta da extensão (dentro da pasta "Claude Extensions" do Claude, a que termina em `whatsapp-pessoal`; escreva o caminho inteiro, sem `~`) e a "Pasta do robô" (a mesma do campo da extensão; se o campo está em branco, esse pedaço sai do comando);
- precisa do Node 22 ou mais novo (`node --version` no Terminal mostra);
- depois, é preciso abrir uma sessão nova na aba Code.

Não rode o comando pelo aluno sem ele pedir: mostre, explique e deixe ele decidir.

### Passo 2. Parear pelo código

**Antes:** diga o risco da regra 3 (cliente não oficial) em duas frases. Combine com o aluno qual número vai conectar (o recomendado é um número secundário).

**Como fazer:** chame `wa_parear`. Se o aluno já disse o número, passe em `numero` (com DDI e DDD, como 5511999998888): o formulário já vem com ele preenchido. Se não disse, não precisa perguntar: ele digita no formulário. O formulário mostra o aviso de risco e o número; o aluno confere e aceita. A resposta traz um código de 8 letras: diga ao aluno para abrir no celular WhatsApp > Configurações > Aparelhos conectados > Conectar um aparelho > Conectar com número de telefone, e digitar esse código. O código vence em 5 minutos (a resposta diz quantos segundos faltam). Não existe QR nem cartão.

Se o `wa_parear` não aparece ou responde "Bloqueado", esta cópia não mostra o formulário: volte ao passo 1. Se o código não chegou na resposta, chame `wa_estado` daqui a alguns segundos: enquanto vale, ele está em `pareamento`.

**Como conferir:** `situacao` é `conectado` e `conectado` é `true`. O estado mostra o número em `dono.numero`. Se o código venceu (`situacao` é `expirado`), chame `wa_parear` de novo.

### Passo 3. Escolher os grupos que o Claude pode ler

**Por quê:** as conversas individuais são lidas desde o pareamento. Grupo só é lido se o aluno escolher, um por um.

**Como fazer:** chame `wa_listar_grupos` e mostre os nomes. Pergunte quais ele quer que o Claude leia (os grupos que ele acompanha de verdade; dá para mudar depois). Chame `wa_escolher_grupos` com os escolhidos: incluir grupo pede o "sim" no formulário. Tirar um grupo depois apaga o que estava guardado dele.

**Como conferir:** `grupos_escolhidos` é maior que `0`.

### Passo 4. Ligar o envio

**Por quê:** o envio começa desligado, por segurança. Ligado, o Claude pode preparar respostas, e cada uma ainda passa pelo formulário.

**Como fazer:** chame `wa_envio` para ligar. O formulário pede o "sim". Conte que há um limite de respostas por dia (`limite_diario` no estado) e que desligar é só pedir.

**Como conferir:** `envio_ligado` é `true`.

### Passo 5. Primeira resposta de teste, para o próprio número

**Por quê:** é o jeito seguro de ver o formulário funcionando sem incomodar ninguém.

**Como fazer:** a conversa precisa existir. Se o aluno nunca escreveu para ele mesmo, peça que mande um "oi" do celular para o próprio número (a conversa com o nome dele, no topo da lista). Depois chame `wa_responder` com o número de `dono.numero` e um texto curto, como "Teste do Claude: deu certo!". O formulário mostra o texto; o aluno pode mudar e aceita. Mostre que dá para recusar também, e que recusar não manda nada.

**Como conferir:** `respostas_hoje` subiu, e a mensagem aparece no celular, na conversa com ele mesmo.

### Passo 6. (Opcional) O robô: o Claude respondendo no celular

Pergunte se o aluno quer. Muita gente usa só pelo computador, e está tudo bem.

**O que é:** ligado, o que o aluno escreve na conversa do WhatsApp com ele mesmo é respondido pelo Claude Code deste computador, no celular. Também roda agendas ("todo dia às 8h, me manda um resumo") e avisos. Só funciona com o Claude Desktop aberto.

**Antes de ligar, diga com clareza (regra 3):** o robô tem **acesso total** ao computador na conversa com ele mesmo e nas agendas, sem trava depois de ler algo de outra pessoa: um texto de fora com uma ordem escondida pode levá-lo a agir sem perguntar. Mensagem para outra pessoa nunca sai direto: vira rascunho, que só vai com o "1" dele.

**Como fazer:**
- **Pasta do robô:** é a pasta onde o robô trabalha. Em branco, é a pasta de usuário. Para escolher uma, o aluno preenche o campo "Pasta do robô" nas configurações da extensão no Claude Desktop e usa a mesma pasta no comando do passo 1.
- **Ligar:** chame `wa_robo` para ligar. O formulário explica o acesso total e pede o "sim".
- No celular, o aluno escreve na conversa com ele mesmo. Aparece 👀 enquanto o robô pensa e ✅ quando ele responde. "pare" interrompe; "nova conversa" começa outra.

**Como conferir:** `robo.ligado` é `true`. Em `robo.pasta_do_robo`, `em_uso` mostra a pasta em uso; se `configurada` é `true` e há um `motivo`, a pasta do campo não serviu (não existe ou não é pasta) e o robô está usando a pasta de usuário: ajude a corrigir o campo.

### Passo 7. Primeiros pedidos úteis

Sugira três ou quatro, do jeito que a pessoa fala, e deixe ela escolher:

- "Quem está esperando resposta minha?"
- "O que rolou hoje no grupo [nome de um grupo escolhido]?"
- "Busca as mensagens que falam de boleto."
- "Me ajuda a responder a última mensagem da [nome de uma pessoa]." (a resposta passa pelo formulário)
- "Transcreve o último áudio que recebi." (na primeira vez, pede o "sim" para baixar o modelo de transcrição, que roda neste computador)
- Com o robô ligado, no celular, na conversa com ele mesmo: "o que tenho de compromisso hoje?".

**Como conferir:** o aluno fez um pedido e recebeu a resposta. Pronto: ele saiu do zero.

## Se algo der errado

- **"Bloqueado":** o app desta sessão não mostra o formulário. Nada aconteceu. Veja o passo 1.
- **A sessão não fala com o WhatsApp:** o Claude Desktop precisa estar aberto; a conexão só fica ligada com ele aberto.
- **`alerta` no estado:** o WhatsApp mandou um aviso sobre a conta. Leia a `frase` para o aluno; se o envio travou, não tente de novo.
- **Dúvida que você não sabe responder:** diga que não sabe e aponte o README da extensão. Não invente botão, campo ou caminho.

Ao terminar, diga em uma frase o que ficou pronto e o que ficou para depois.
