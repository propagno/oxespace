# Modo Agent na candidata 1.6.32

## Escopo e origem

A base desta entrega local é a árvore `243bf308e4df8684e99630f4b07a8628baf39bf1` da candidata combinada, preservada em `1fa42ab06` sobre `f84680970`. Para integrar o patch, confira a árvore de destino e rode `git apply --check` antes da aplicação. Ele já inclui a interface. Aplicar o patch da outra frente novamente duplicaria a integração.

O módulo desktop reutiliza o armazenamento de threads, o compositor, a timeline, os adaptadores e o mecanismo de aprovações. A navegação mantém Code, Chat e Query e adiciona Agent. Na conversa direta, o seletor afeta somente aquela conversa. A mudança do padrão cadastrado no agente vale para novas conversas. O histórico identifica a execução de cada turno novo. Turnos antigos podem ter metadados incompletos.

## Contratos

- O Main identifica o diálogo direto pelo espaço pessoal `oxeagent:`, pelo vínculo do agente e pelo diretório. Um projeto que chama a persona continua no Chat. O identificador estável do dono protege contra a reutilização posterior do nome. Cadastros legados sem esse identificador exigem atenção ao restaurar agentes de backup.
- O IPC de Agent valida destinos, escolhas, revisão e operação. A prévia expira em cinco minutos e pertence à janela que a pediu. A mudança de fronteira de dados exige consentimento. A prévia não pede uma resposta ao modelo.
- Na troca em execução, o provedor antigo resolve as ferramentas, a aprovação e o turno. A fila local aguarda. A ativação descarta a sessão nativa anterior, troca a geração e grava a seleção e o recibo em transação. O primeiro despacho prepara uma sessão com contexto da conversa. A disponibilidade do modelo ainda pode mudar entre a conta validada e o primeiro envio.
- Se o aplicativo cair sem confirmação de envio, a fila fica pausada. Verifique no provedor se houve execução antes de liberar ou reenviar. Um recibo local evita repetir a operação de troca. Não há garantia de execução única de serviços externos sem confirmação.
- O histórico local permanece integral. O pacote transitório seleciona decisões e trechos recentes, aplica filtros e registra referências de origem após o aceite. O orçamento usa estimativas por modelo, com limites de 1.500 a 18.000 caracteres. Não transfere raciocínio privado, cache ou sessão nativa. Busca e leitura MCP operam somente com a autorização do contexto de execução. A seleção não substitui uma conferência humana de informações sensíveis.
- Channels conserva a habilitação própria e a configuração de cada membro. Menções humanas, líder e chamadas coletivas não criam ciclos automáticos de respostas. Uma proposta para a Factory continua sujeita à revisão e aprovação. A mudança em um diálogo particular não reconfigura uma entrega já aprovada.

## Reproduzir

Use uma cópia isolada com os módulos nativos compatíveis com o Electron. Execute em série para controlar pressão de memória.

```sh
npm run typecheck
npm run verify:mcp
node scripts/check-file-size.mjs
node scripts/test-electron.mjs --maxWorkers=1 --retry=0 tests/integration/agent-runtime.test.ts tests/unit/agent-context.test.ts tests/integration/mcp-agent-history.test.ts tests/unit/agent-mode.test.tsx tests/unit/agent-workspace.test.tsx tests/integration/channel-flow.test.ts tests/integration/migrations.test.ts
npm run build
node node_modules/@playwright/test/cli.js test e2e/agent-mode.spec.ts e2e/agent-runtime.spec.ts --workers=1 --retries=0
```

O ensaio de contas reais fica isolado em `tests/live/agent-continuity.live.test.ts`. Ele pode consumir franquia. Usa marcadores sintéticos e verifica três respostas em uma única conversa. O ensaio da interface usa um perfil descartável e uma resposta de autenticação controlada. As duas provas cobrem camadas diferentes.

## Compatibilidade e recuperação

A migração 126 acrescenta vínculos e recibos ao SQLite. Preserve uma cópia consistente do perfil com a aplicação encerrada antes de implantar. Não copie somente o arquivo principal de um banco em uso com WAL. Faça primeiro a validação sobre uma cópia. Confira a abertura de conversas existentes, a contagem das mensagens e as pendências antes e depois da troca.

Para desligar a nova navegação local, defina `localStorage.setItem('oxe.agent-mode', 'off')` na interface desktop e reinicie. Para reativar, remova a chave e reinicie. A chave controla a interface. A reversão de binário e banco é separada. Não abra um banco com conversas multiprovedor numa versão sem suporte. Preserve o perfil atual e use uma cópia anterior compatível em diretório separado. Uma restauração antiga não incorpora automaticamente mensagens posteriores.
