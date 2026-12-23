# AI UI Anti-pattern Catalog

Catálogo de padrões que um agente pode repetir. Não se inferiu autoria por aparência. Cada entrada aponta uma ocorrência, contexto e contrato. [Gaps](UX_GAP_ANALYSIS.md) contém causa e teste.

| Padrão | Componente | Prova | Prejuízo | Alternativa | Norma |
| --- | --- | --- | --- | --- | --- |
| Duplicar instrução no rodapé | HomeScreen | [360-740-1-false-unpaired](evidence/mobile/360-740-1-false-unpaired.png) | Leitura e anúncio mais longos, menos espaço para parear. | Dizer uma vez que os dispositivos precisam da mesma rede. Manter comunicação direta e ação de parear. | R10 |
| Ajuda que fecha o contexto | InfoHint | [pt-help-focus](evidence/desktop/pt-help-focus.png) | Usuário de teclado perde o contexto que tentava ler. A hierarquia das camadas falha. | Primeiro Escape oculta só dica, mantém categoria e foco. Segundo fecha pai. Repetir com ponteiro e leitor. | R11 |
| Repetir Toggle … panel em vez do destino | appMenus | [light-retry-Window](evidence/desktop/light-retry-Window.png) | Percurso extra para edição e busca em grupos heterogêneos. Custo cognitivo provável. | Manter atalhos e comandos. Separar edição e agrupar destinos como em Painéis. Verificar paridade de ações e ordem por teclado. | R08 |
| Duplicar ação sem o objeto completo | ThreadRowAttention | [light-thread-approval](evidence/desktop/light-thread-approval.png) | Leitura parcial antes da decisão. Ação secundária compete com o cartão. Sem evidência de bypass, pedidos críticos têm tratamento distinto. | Preservar atalho e oferecer inspeção completa focável antes de aceitar, inclusive em thread inativa. Risco alto continua exigindo revisão. | R12 |
| Empilhar navegação antes da tarefa | SettingsCenter | [zoom-settings](evidence/desktop/zoom-settings.png) | Menos linhas para baixa visão e varredura em dois eixos. Não demonstrada perda de controle. | Compactar navegação em seletor de categoria e manter busca. Alcançar última categoria e primeira linha completa por teclado no zoom ensaiado. | R07 |
| Reformular erro como explicação | ThreadFailureCard | [light-thread-usage-failure](evidence/desktop/light-thread-usage-failure.png) | Leitura duplicada atrasa a informação útil e dá peso à configuração opcional. | Priorizar cota e horário de retorno. Mover dica para ajuda, preservar troca automática explícita ao configurar, diagnóstico e repetição acessíveis. | R10 |
| Ações rígidas dentro de cápsula | ThreadScreen | [320-600-2-true-thread](evidence/mobile/320-600-2-true-thread.png) | Perde contexto e entrada com fonte ampliada. A cápsula deixa de comunicar edição. | Empilhar ações quando faltar largura. Campo, última mensagem e Parar simultaneamente visíveis a 320 e 390 dp com fonte 200%. | R14 |
| Metadados acima do conteúdo | TerminalScreen | [320-600-2-true-terminal](evidence/mobile/320-600-2-true-terminal.png) | Dificulta conferir o comando com baixa visão e rompe a hierarquia monoespaçada. | Refluir cabeçalho e recolher metadados opcionais. Mostrar cursor, saída e entrada juntos sem esconder aviso de segredo, inclusive com IME. | R14 |

## Contraprovas

- [MCP](evidence/desktop/connections.png) apresenta badges de configuração e autenticação. Distinguem pré-requisitos. Preservar, inclusive na busca. Inspecionar a descrição completa de Azure DevOps sob demanda.
- [Aprovação](evidence/desktop/light-thread-approval.png) justifica cartão e contraste de risco. Preservar comando, origem, alcance e negação. Questionar apenas a decisão lateral truncada.
- [Terminal](evidence/desktop/min.png) precisa de espaço livre para saída. Não preencher com conteúdo promocional.
- Não registrar automaticamente gradiente, sombra, mascote, título, instrução, badge ou cartão como defeito. Nenhuma evidência suficiente de banners de sucesso excessivos, telas de marketing ou autoria por IA no recorte. Exigir problema reproduzível de leitura, custo, acionamento ou compreensão.
