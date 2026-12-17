# Changelog

As versões anteriores à 0.20.0 estão nas [releases do GitHub](https://github.com/thaleslaray/whatsapp-claude/releases).

## 0.32.2 (17/12/2026)

- **Baileys 7.2.3**, a biblioteca que conecta ao WhatsApp. Não há falha de segurança nova. O login guardado continua valendo, sem parear de novo.
- A conexão que morre sem avisar agora é percebida: antes, ela podia ficar "conectada" sem receber nada; agora cai e a extensão reconecta sozinha, como em qualquer queda.
- Os recibos das mensagens que você manda pelo celular vão com o endereço certo. A falta deles pode explicar algumas quedas da conexão. A extensão continua sem marcar nada como lido e sem aparecer online.
- Uma mensagem que você manda pelo celular para alguém da lista "nunca ler" agora é recusada antes mesmo de ser aberta, como as que essa pessoa manda.
- Quando uma mensagem não chega, o celular é consultado uma vez só, e nunca pelas de mais de 14 dias, das conversas restritas ou das empresas atendidas pela Meta. A mensagem de uma empresa dessas chega só como aviso: não é guardada nem conta como não lida.
- A troca de número de alguém num grupo agora chega à extensão, que não usa essa informação: ela não muda quem é quem nem tira ninguém da lista "nunca ler".
- Os outros recursos novos da 7.2.3 (reações e respostas em canais, reações a status, o Recado e o download de mídia por proxy) não são usados pela extensão.

## 0.32.1 (15/12/2026)

- Guia de instalação (INSTALL.md) reescrito no modelo do guia de agentes da Cloudflare, só para o Claude: curto, com o Claude rodando os comandos e a mensagem final de "instalado". O README passa a ensinar os dois comandos de terminal que foram testados (`claude plugin marketplace add thaleslaray/whatsapp-claude` e `claude plugin install whatsapp-pessoal@whatsapp-claude --scope user`), e o prompt de instalação vira uma linha só. A extensão não mudou.

## 0.32.0 (15/12/2026)

- **O WhatsApp agora é um plugin do Claude Code.** Na aba Code do Claude Desktop, você adiciona o marketplace `thaleslaray/whatsapp-claude` e instala o plugin `whatsapp-pessoal`, sem comando de terminal. O plugin traz o WhatsApp, o formulário do seu sim e as skills. O README mostra como.
- **Ele se atualiza sozinho**, depois que você liga isso uma vez: em `/plugin`, aba **Marketplaces**, `whatsapp-claude`. Quando sai versão nova, ela chega depois da primeira mensagem de uma sessão, e o Claude Code avisa para recarregar (`/reload-plugins`) ou abrir uma sessão nova.
- **As leituras não pedem mais permissão** na aba Code: ver o estado, listar e ler conversas, buscar, listar os grupos, a memória, o seu jeito, as agendas e as fichas rodam direto. Mandar, editar, apagar e as outras ações continuam pedindo a permissão do Claude Code e o seu sim no formulário.
- **A skill Primeiros passos** instala o plugin, liga a atualização automática e tira a cópia antiga (a do comando `claude mcp add-json`), sempre com o seu sim. A conexão, as conversas guardadas e o login continuam valendo: ficam numa pasta própria do sistema, fora da instalação.
- **A extensão `.mcpb` continua**, para quem usa a conversa comum do Claude Desktop. Ela e o plugin podem ficar ligados juntos: a conexão com o WhatsApp é uma só.
- **Precisa do Node 22 ou mais novo** no computador, como a cópia antiga (a do `claude mcp add-json`) já precisava.

## 0.31.3 (15/12/2026)

- **Baileys 7.2.2, com uma falha de segurança crítica corrigida** ([GHSA-gr39-hf76-ppfv](https://github.com/WhiskeySockets/Baileys/security/advisories/GHSA-gr39-hf76-ppfv)): uma ligação forjada, mandada por qualquer pessoa, podia trocar o número de telefone que o WhatsApp associa a um contato. Atualize assim que puder. O login guardado continua valendo, sem parear de novo.
- A extensão também deixou de confiar no número que vem dentro de uma ligação: ele não muda mais em que conversa as mensagens de alguém entram, nem quem está na lista "nunca ler". A ligação continua anotada na conversa de quem ligou.
- Uma troca no número de um contato nunca tira ninguém da lista "nunca ler": quem estava barrado continua barrado.
- Da 7.2.2 também vêm: o envio para um contato não falha mais quando um aparelho seu não recebe, o limite de reenvios continua valendo depois de atingido, as mensagens que não dá para decifrar são tratadas como no WhatsApp Web, o pareamento por código interrompido pode ser retomado e a versão do WhatsApp Web é a atual.
- A mensagem de uma conversa restrita, que o WhatsApp não entrega a aparelhos vinculados, chega só como aviso: não é guardada nem vira compromisso, e não fica pedindo reenvio ao celular.

## 0.31.2 (12/12/2026)

- O formulário de editar mensagem volta a dizer até que horas o WhatsApp deixa editar (15 minutos depois do envio), já que o formulário fica aberto 30 minutos.
- No envio em lote, a conversa sem número conhecido aparece com o nome (entre aspas) no título dos campos, em vez de só "sem número".

## 0.31.1 (11/12/2026)

- Teste da figurinha passa também no Linux (a release automática da 0.31.0 parou nele). A extensão não mudou desde a 0.31.0.

## 0.31.0 (11/12/2026)

- **Sem telas, só formulário.** A última tela desenhada dentro da conversa, a do QR do pareamento, saiu. Parear agora é só pelo **código de 8 letras**, na aba Code: o formulário mostra o aviso de risco e o número (já preenchido se você disse), e a resposta traz o código e onde digitar no celular. O estado mostra o código enquanto ele vale. Saíram o QR, o cartão e as ferramentas `wa_confirmar`, `wa_cancelar` e `wa_qr`, com a biblioteca de telas e a de QR (o pacote ficou menor).
- **Formulários enxutos:** só para quem, o quê e o aviso que muda a decisão (sem volta, grupo com quantos recebem, conversa nova, perto do limite do dia). Saíram os ids, as explicações de como funciona e a linha "vale por". A mensagem de outra pessoa aparece numa linha só, entre aspas.
- **30 minutos para responder** ao formulário (antes 10). Resposta que chega depois não faz nada, e o Claude diz que o pedido venceu.
- **Leituras longas chegam inteiras ao Claude Code** (ler uma conversa, a sala, o jeito, o leitor de grupos e as memórias do atendente e da sala), até 200 mil caracteres, em vez de virar arquivo.
- **Baileys 7.2.1:** conserta a conta "nunca online" que às vezes aparecia online e fazia o celular parar de notificar, a citação que podia sumir no celular em conversa 1:1, o reenvio recusado (479) e o envio que falhava por um aparelho antigo de um contato. Figurinha com som passa a chegar. O login guardado continua valendo, sem parear de novo.
- **Enquete nova:** enquetes com data de término ou votantes ocultos passam a ser lidas, com os votos somados.
- Peça do MCP na 2.5.0, com a telemetria desligada.
- Dois pedidos de pareamento abertos ao mesmo tempo com números diferentes: o sim do segundo não devolve mais o código do primeiro.

## 0.30.4 (11/12/2026)

- **Porteiro removido:** a trava que, desde a 0.25.0, barrava as ações do robô depois de ler conteúdo de fora (e pedia o "1") saiu do produto. Saem o gancho dos turnos, o "aceso até nova conversa", a liberação pelo "1"/"sim" dele, o recado das agendas, as barreiras no modo e no papel do grupo, a linha "veio de" nos rascunhos e o bloco `porteiro` do estado. O campo "Porteiro do robô", criado e retirado nesta mesma versão, não chegou a ser publicado.
- O formulário de ligar o robô diz o risco: um texto de fora com uma ordem escondida pode levar o robô a agir sem perguntar.
- Continua: mensagem para outra pessoa só como rascunho, com o "1"; os turnos do atendente, da sala, dos leitores e dos avisos fechados; a agenda sem passar grupo para trabalho nem mexer no papel.

## 0.30.3 (10/12/2026)

- Teste da caixa-preta passa também no Linux (a release automática roda testes no GitHub). A extensão não mudou.

## 0.30.2 (10/12/2026)
- **Documentação no padrão dos repositórios:** README novo (selos, diagrama do fluxo, exemplos de pedido, quem faz o quê, como é testado, limites conhecidos), a referência completa em `docs/recursos.md`, CONTRIBUTING.md e modelos de issue e de pull request. A extensão não muda.

## 0.30.1 (10/12/2026)
- **Baileys 7.2.0** (antes 7.0.2), com libsignal 7.0.1. Os recursos novos da biblioteca (histórico de grupo, status de grupo, chamadas, HD) ficam sem uso; status postado em grupo é descartado, e as chaves de mensagem de grupos não escolhidos e de contatos "nunca ler" não são gravadas.
- **Erro passageiro não apaga nada:** os dois erros que a 7.2.0 passou a tratar como "saiu da conta" (conflito que não é troca de aparelho e o código 516) param a extensão sem apagar sessão nem dados. Apagar tudo continua só quando o aparelho é removido pelo celular ou o WhatsApp recusa a entrada.
- **Escolher QR ou código ao conectar:** o Claude pergunta "QR ou código pelo número?" antes de parear, e o cartão de pareamento ganha os botões "Mostrar QR" e "Usar código", com o campo do número.
- Erro de conexão sem código agora reconecta sempre, com espera de até 60 s.

## 0.30.0 (05/12/2026)
- **Saber o que é para o dono:** menções (número e LID), "@todos" e o autor da mensagem citada são guardados; a IA vê nomes no lugar dos códigos.
- Destino de cada mensagem de grupo (para o dono, para outra pessoa, para todos, sem destinatário); só vira compromisso o que é do dono, com o motivo.
- Papel do dono em cada grupo de trabalho; "não é comigo".
- Conversas individuais: atendimento automático e propaganda ficam numa lista à parte.
- Ferramenta de calibração (separar, rotular, medir), com proteção contra piorar.

## 0.29.0 (05/12/2026)
- Skill "Primeiros passos" entregue pela própria extensão, com medição de uso.

## 0.28.1 (05/12/2026)
- Ações sem formulário escondidas na cópia aberta pelo Claude Desktop; turnos do robô protegidos da segunda cópia.

## 0.28.0 (05/12/2026)
- O jeito do dono com cada pessoa entra obrigatoriamente em todo rascunho do robô.
- A ficha da pessoa nasce ao escrever, buscando antes até 300 mensagens antigas.

## 0.27.0 (04/12/2026)
- Confirmação pelo formulário do app no lugar do cartão (o pareamento continua com cartão).
- Esperas longas viram tarefa (transcrição, histórico, contatos).

## 0.26.3 (04/12/2026)
- Baileys 7.0.2 e libsignal 6.0.1 (correções de segurança), com revisão de cada aviso contra o que a extensão faz por conta própria.

## 0.26.0 a 0.26.2 (04/12/2026)
- O jeito do dono com cada pessoa nos rascunhos; fichas das pessoas; grupos de insight × trabalho.
- Números em E.164 nas fichas e na menção ao dono.

## 0.25.0 e 0.25.1 (04/12/2026)
- Porteiro: depois de ler conteúdo de fora, ação sem volta só com o "1"/"sim" do dono.
- "1" logo depois de um rascunho passa a valer para ele.

## 0.24.0 (03/12/2026)
- Robô com acesso total à "Pasta do robô", conversa contínua e leitor de grupos separado.

## 0.22.0 e 0.23.0 (03/12/2026)
- O Claude responde no WhatsApp: robô, atendente, sala de pedidos e leitor de grupos.

## 0.21.0 (03/12/2026)
- Eventos (ligações, reações, grupos, edições, recibos), alerta de restrição da conta, enquetes e pareamento por código.

## 0.20.0 (03/12/2026)
- Baileys 7.0.1.
