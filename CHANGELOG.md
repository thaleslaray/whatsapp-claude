# Changelog

As versões anteriores à 0.20.0 estão nas [releases do GitHub](https://github.com/thaleslaray/whatsapp-claude/releases).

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
