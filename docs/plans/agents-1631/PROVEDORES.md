# Provedores no Chat

## Conferir o que está disponível

Em **Configurações → Agentes & Contas → Central de capacidades**, escolha o provedor. Confira a versão, a conta e a conversa que fornece os dados. A tela usa a conversa selecionada quando ela é compatível. Caso contrário, usa a conversa visível mais recente daquele provedor. Ao mudar de conta ou de projeto, confirme a origem antes de comparar os resultados.

Use **Atualizar catálogos** para consultar modelos e comandos. A consulta não envia uma mensagem ao modelo. O estado de autenticação exibido corresponde à última verificação disponível. Um modelo listado ainda pode exigir acesso da conta. Uma capacidade verificada com dados simulados também pode depender da versão da CLI ou da política do projeto. Em caso de falha parcial, os catálogos que responderam continuam acessíveis.

## Claude

A preferência **Artefatos do Claude (publicar no claude.ai)** começa ligada quando ainda não existe uma escolha salva. Desativá-la persiste entre reinicializações. O aplicativo preserva uma restrição externa estabelecida pela variável `CLAUDE_CODE_ARTIFACT`. Uma falha de leitura das preferências desativa a integração. Consulte as capacidades após iniciar a sessão para saber se o Claude ofereceu a ferramenta.

Antes de solicitar uma publicação, confira se o conteúdo pode sair da máquina. Para um protótipo local, solicite que o assistente devolva um bloco de HTML ou Mermaid diretamente na resposta, sem publicar. A galeria reconhece esses blocos e links compatíveis do Claude. Ela não faz uma consulta à conta para descobrir versões ausentes da conversa.

1. Na conversa com Claude, abra **Mais ações → Artefatos do Claude**.
2. Escolha o item e a versão. A ordem segue as respostas no histórico. Um link sem indicação de visibilidade pode exigir autenticação.
3. Use a prévia local ou escolha onde abrir o link. Copiar o link preserva os parâmetros e o fragmento. Verifique o endereço antes de compartilhá-lo.
4. **Preparar atualização** acrescenta uma instrução ao rascunho da conversa. Revise o texto, informe as mudanças e envie. A confirmação da publicação e a identidade da versão retornada dependem do provedor.

Se o histórico estiver incompleto, tente a leitura novamente. A galeria indica quando encontrou um erro ou quando o histórico mudou durante a consulta.

## Codex

Abra **Controles do Codex** em `/status` ou use os comandos no Chat.

| Comando | O que conferir |
|---|---|
| `/goal` | Objetivo, estado, tempo de execução, consumo e orçamento de tokens, quando informados |
| `/goal set <texto>` | Define o objetivo. Use a forma explícita para textos como “pause” |
| `/goal budget <inteiro>` | Altera o orçamento. `/goal budget clear` remove o limite |
| `/goal pause`, `/goal resume`, `/goal clear` | Pausa, retoma ou limpa o objetivo da conversa |
| `/fast` | Consulta a disponibilidade da prioridade para o modelo e a conta. O uso pode aumentar o consumo |
| `/fast on`, `/fast off` | Mantém o esforço de raciocínio. Ao desligar na mesma sessão, restaura o nível de serviço anterior |
| `/plugins` | Lista as origens e permite pesquisar, instalar, desinstalar e reconciliar. Confira as permissões e a origem antes de confirmar |
| `/apps`, `/mcp`, `/experimental` | Consultam os catálogos da sessão em páginas, com orçamento de tempo e volume |

Se uma operação foi aceita e a atualização seguinte falhou, atualize o painel antes de repetir a ação. Em caso de nomes de plugins duplicados, faça a seleção de origem diretamente na CLI. Uma instalação pode exigir login adicional.

## Antigravity

O Chat incorpora os comandos que a sessão anuncia por ACP. Após conectar ou trocar a sessão, confira novamente a lista no compositor. Recursos exclusivos da CLI e ações sem suporte do protocolo permanecem identificados separadamente. O aplicativo não deve converter uma ação administrativa indisponível em uma mensagem ao modelo.
