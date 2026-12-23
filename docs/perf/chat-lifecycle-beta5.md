# OxeChat · ciclo de vida e custo do streaming na beta 5

Base Windows x64 1.6.24-beta.5, commit 53327c32451de431c8abc95e67831c4dfb2da65f. A rodada parte da árvore e41adfc853f210644949f979ed4dc7805215cb47, com 51 arquivos das etapas anteriores. Avaliação local em 22/12/2026, Windows 11 10.0.26300, i7-11370H, 16 GiB, Node 22.22.2, Electron 44.12.2, Rust 1.88.0. Máquina em uso. Execução sequencial, um worker, dados sintéticos.

## Decisões e evidências

| Frente | Alteração ou decisão | Verificação |
|---|---|---|
| A · medição | ThreadTiming conta inscrições, suspensões, retomadas, lotes, pinturas, medições de linhas e passagens pelos blocos estáveis. Somente durante observação local, sem texto ou IDs nos contadores. | workCounts e liveTextConsumers mostram atividade e consumidores montados e visíveis no host. |
| B e D · visibilidade e descarte | ThreadView observa a classe do host, a janela e o documento. A última vista oculta libera a assinatura de texto, o frame e os fragmentos. A primeira visível reconcilia as conversas exibidas. A publicação síncrona deixa de reter snapshots completos. | Duas vistas, pausa, retomada, descarte repetido, frame atrasado e alternância de conversa. A assinatura de histórico, erros e aprovações continua independente. |
| C · timeline | A linha recebe chave e índice em vez de depender da identidade do objeto de geometria. | Em 30 reconstruções simuladas de 16 linhas, zero novas chamadas ao renderizador das linhas estáveis. Uma linha editada gerou uma chamada. A troca de callback atualizou as 16. |
| E · IPC e contexto | Os alvos são comparados por conversa e workspace, sem serializar a lista a cada atualização. A codificação UTF-8 para anexos de diff e referências limita o prefixo antes de alocar o buffer. | 100 rascunhos e 30 snapshots equivalentes mantiveram uma inscrição. Mudar o workspace do segundo painel atualizou os alvos. Para diff ASCII, a entrada em Buffer.from passou de 262.157 para 16.384 bytes. Todos os limites do exemplo Unicode produziram o mesmo texto e tamanho. A leitura do Git e a sanitização continuam completas. |
| F · Markdown | Reutilização dos filhos React do prefixo estável e descarte das árvores provisórias substituídas. | Zero passagens adicionais pelo prefixo durante 30 atualizações do final. Substituir o texto fechado invalida a reutilização. |
| G · MCP | O McpManager existente contabiliza solicitações HTTP e SSE em curso. Desarma o temporizador durante a rajada e o recria no último término, inclusive em erro, se o runtime ainda pertence ao registro. | Relógio simulado, duas chamadas sobrepostas, interrupção explícita em outro servidor, falha, expiração e reconexão. O teste simula espera além do timeout normal de 30 s para validar o isolamento do temporizador de 15 min. |
| H · providers | Conservado o compartilhamento de metadados de descoberta restrito ao escopo já autorizado. Conexões, estado e credenciais das CLIs permanecem separados. | O mesmo escopo usa o mesmo arquivo. Claude, Codex, Antigravity, outra conta e outra restrição geraram cinco destinos distintos na fixture. Sem inferência externa. |
| I · Rust | chat_batch::clip move a string quando cabe e reaproveita a alocação nos cortes com capacidade até duas vezes o tamanho mantido. Recortes menores liberam o buffer de origem. | O teste de identidade da alocação de 128 KiB falhou antes e passou depois. Corte de 9.000 para 8.190 bytes preservou o buffer nas duas direções. O corte para 16 bytes reteve capacidade de até 32. Comparação com a função anterior em 92 combinações, zero diferenças. |
| J · regressão | A validação mede o trabalho evitado nos componentes. | 182 testes em 27 arquivos no Node do Electron, 6 testes Rust incluindo o diferencial, rustfmt, TypeScript dirigido, contratos MCP, verificação de módulos nativos e limite de arquivos aprovados. ESLint dirigido com zero erros e 22 avisos, antes 27 nos quatro arquivos com avisos. |

O recorte Rust depende de OXE_RUST_CHAT com text. O padrão continua resources. O caminho local TypeScript atende o padrão e a indisponibilidade do daemon. O relay MCP continua opcional. Nenhuma autorização, regra de agrupamento, protocolo ou formato persistido foi alterado. A melhoria esperada é menos trabalho em telas ocultas e durante streaming. Os dados não permitem prever redução de RAM por aplicação, PIDs ou tempo de resposta de providers.

## Reprodução

Na raiz de uma worktree com dependências instaladas, executar em série. O comando Cargo abaixo usa o daemon completo em uma máquina de qualificação. Nesta rodada foi compilado apenas o arquivo de produção chat_batch.rs num harness isolado com serde e serde_json do lock, sem exercitar Git, histórico ou transporte do daemon.

```powershell
$env:OXE_STREAM_PROJECTION_BENCH = '1'
node scripts/test-electron.mjs --maxWorkers=1 tests/integration/mcp-http-lifecycle.test.ts tests/integration/mcp.service.test.ts tests/integration/mcp-tool-rules.test.ts tests/integration/mcp-sign-in.test.ts tests/integration/mcp-quarantine.test.ts tests/unit/oxe482-mcp-http-oauth.test.ts tests/unit/lazy-mcp.test.ts tests/unit/mcp-sign-in.test.ts tests/unit/thread-stream-ownership.test.tsx tests/unit/thread-stream-replay.test.ts tests/unit/thread-live-apply.test.ts tests/unit/thread-snapshot-cache.test.ts tests/unit/thread-markdown-streaming-shift.test.tsx tests/unit/thread-markdown-first-open.test.tsx tests/unit/oxe485-streaming-markdown-observer.test.tsx tests/thread-virtualizer-visibility.test.tsx tests/thread-virtualizer-pinned-remeasure.test.tsx tests/unit/thread-virtualizer-stability.test.ts tests/oxechat-perf-frontend-proof.test.tsx tests/unit/thread-host-kept-laid-out.test.tsx tests/thread-markdown.test.tsx tests/unit/thread-stream-projection.test.ts tests/unit/thread-stream-targets.test.ts tests/unit/thread-timeline-reuse.test.tsx tests/unit/thread-context-clip.test.ts tests/unit/rust-chat.test.ts tests/unit/oxe478-context-resolver.test.ts
node scripts/run-native-verification.mjs
node scripts/mcp-contracts.mjs
node scripts/check-file-size.mjs
cargo test --locked -j 1 --manifest-path native/Cargo.toml -p oxe-pty-daemon chat_batch
```

O microbenchmark já existente de projeção usa 1.000 turnos, cinco aquecimentos e 50 amostras. Em uma repetição, o p95 da projeção completa foi 2,172 ms e o da incremental 0,112 ms. São dois algoritmos já presentes na base. O resultado serve de referência local e não mede o ganho deste patch ou o tempo até a tela.

## Promoção e reversão

Ainda falta repetir o gate de inicialização registrado em [startup-beta5-windows](startup-beta5-windows.md), primeiro com controle e candidata no mesmo hardware livre, incluindo OxeChat frio, OxeCode aquecido e configurações. Qualificar o binário empacotado, o daemon completo e os providers reais, memória privada e PIDs com três terminais e cinco chats no Ubuntu, encerramento, retomada após falha, estabilidade prolongada e a matriz de plataformas. Incluir troca rápida de superfícies, aprovação em segundo plano, split, Markdown, ambos os temas e idiomas.

Reverter a rodada se houver divergência de texto, perda de evento, reativação após parada, vazamento entre escopos ou regressão reproduzível. Desativar text pela lista anterior de operações durante o diagnóstico. Reverter o patch incremental sobre a árvore correspondente para retirar as mudanças desta rodada. Sem migração de dados. Não aplicar os patches incremental e acumulado juntos.
