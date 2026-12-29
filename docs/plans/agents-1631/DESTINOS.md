# D01 · Destinos e provas de entrega

| Ação | Origem da intenção | Destino e confirmação | O que preservar |
|---|---|---|---|
| Comentários de Changes em Code | [WorkspaceReviewPanel](../../../src/components/Workspace/WorkspaceReviewPanel.tsx) e [ChangesPanel](../../../src/components/Changes/ChangesPanel.tsx) | A colagem retorna o resultado do terminal. O texto ainda aguarda Enter. | Manter as notas em aberto mesmo se o terminal aceitou o texto. |
| Revisão clássica | [ReviewPane](../../../src/components/Review/ReviewPane.tsx) | Uma prévia é necessária quando há várias panes de terminal. | Preservar comentários alterados ou criados enquanto o usuário decide. |
| Captura e problemas do Browser | [WebPreviewPanel](../../../src/components/WebPreview/WebPreviewPanel.tsx) | Com callback de conversa, acrescenta ao rascunho. Sem callback, a via do Code usa a colagem protegida. | Após falha, manter captura e intenção. Não redirecionar para outra sessão. |
| Pergunta sobre consulta | [AskAgent](../../../src/components/OxeQuery/AskAgent.tsx) | Usa o mesmo caminho de colagem do Code. | Validar em separado a filtragem de dados antes de encaminhar resultados. |
| Revisão por local de trabalho no Chat | [PlacesChanges](../../../src/components/Threads/PlacesChanges.tsx) e [thread-review](../../../electron/main/services/conversation/thread-review.ts) | A operação review vinculada ao lote verifica texto, conversa e recebimento. checkOnly consulta sem reenviar. | Não reenviar em estado desconhecido. Revalidar por identidade, ramo, revisão da nota e geração do destinatário. |
| Comparação de branch no Chat | [ThreadChangesPanel](../../../src/components/Threads/ThreadChangesPanel.tsx) | Callback booleano herdado. | D04 precisa distinguir rascunho, envio e recibo definitivo. |

## Colagem no Code

O [roteador](../../../src/lib/sendToAgent.ts) coleta as sessões em execução no workspace. Com uma única pane, usa o destino inequívoco. Com várias, a pessoa confirma o alvo no [seletor](../../../src/components/Review/AgentPasteDialog.tsx) sem seleção prévia. A lista mostra índice, nome disponível e raiz específica da pane. A prévia mostra até 2.000 caracteres. A mensagem pode ter até 65.536 unidades UTF-16. O seletor não recebe IDs de sessão nem tokens.

O [validador IPC](../../../electron/main/ipc/validation.ts) verifica os identificadores e o envelope de colagem. O [serviço do terminal](../../../electron/main/services/terminal.service.ts) valida workspace e sessão antes da fila, recusa texto multilinha quando a aplicação de destino não habilitou a colagem delimitada e confere a sessão depois da escrita. A digitação normal conserva a API antiga. Troca de foco não altera o destino. Ausência de terminal, cancelamento ou encerramento não iniciam outra shell. Um resultado incerto exige inspeção manual.

## Fora do alcance desta etapa

A sessão do PTY distingue reinicializações, mas um usuário pode trocar de programa dentro da mesma shell. Falta vincular o destinatário à geração do agente dentro do PTY. A colagem não produz recibo de inferência, não resolve o comentário e não garante que o provedor leu o texto. Ainda faltam a prévia unificada de destinos de Chat, a filtragem de campos sensíveis do Browser e do Query por origem e os testes de troca de usuário e de conta. Manter cada conteúdo no workspace de origem durante essas validações.
