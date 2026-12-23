# Evolução do MCP após 1.6.19

Base local `35356f52b`, branch `feat/mcp-evolution`. Escopo de contribuição para revisão, sem promoção.

## Critérios e evidência

|Frente|Critério de aceite|Como verificar|
|---|---|---|
|Integridade dos contratos|Cada rota compila, aceita uma amostra válida e rejeita propriedades desconhecidas e omissão de obrigatórios. Recibos exigem identificador e objeto de dados.|npm run verify:mcp e tests/integration/mcp-evolution.test.ts|
|Descoberta|Consultas com acentos reconhecem o alvo. Uma mutação sem alvo pede esclarecimento. A lista externa com workspace e nonce limita os nomes às leituras elegíveis para consentimento.|Controle congelado, mcp-evolution e mcp-internal.local-rpc|
|Arquitetura declarativa|O registro resolve uma ação explícita com seu próprio identificador, preserva o contrato pai para defaults e deriva elegibilidade externa, repetição, retenção e jobs.|capability-registry.ts, execution-policy.ts e [catálogo gerado](mcp-capabilities.md)|
|Confiabilidade|Prazo vencido impede o início. Uma interrupção encerra a espera e o trabalho pendente continua consumindo capacidade. A leitura restrita reconstrói UTF-8 e rejeita cancelamento e credenciais expiradas.|mcp-evolution e mcp-internal.local-rpc|
|Operação|Os perfis distinguem o volume das definições do uso cobrado. Diagnósticos agregam recusas antes do handler sem armazenar argumentos. O gerenciador devolve o foco ao botão de origem.|tests/tools-settings.test.tsx, e2e/settings-tools.spec.ts e mcp-internal.local-rpc|

## Antes e depois

|Métrica local|Base|Proposta|
|---|---:|---:|
|Ferramentas internas|85|86|
|Rotas principais|153|156|
|Tokens do catálogo completo|17.334|17.633|
|Tokens do núcleo de três ferramentas|376|432|
|Primeiro resultado correto|15/20|20/20|
|Alvo entre os oito primeiros|19/20|20/20|
|Listas vazias nas consultas negativas|1/4|4/4|

O tokenizador o200k_base mede apenas o array serializado de descritores. O cliente pode adiar ou transformar definições. As 45 variantes de sete contratos legados não adicionam nomes públicos. Elas especializam o discriminador e herdam a política do pai. O controle lexical foi usado para ajustar o ranking e não mede generalização, escolha por um modelo ou custo faturado.

## Compatibilidade e limites

- Contextos estritos de leitura recebem o contrato de consulta se o grupo original estiver presente. As permissões continuam verificadas na execução e na recuperação. Clientes anteriores podem continuar usando `oxespace_operations` e páginas padrão.
- Consultas legadas sem identidade podem obter metadados amplos. Mesmo em listas filtradas, um descritor misto pode descrever ações sujeitas a recusa. Descoberta não concede acesso.
- Prazo e cancelamento não desfazem efeitos externos. Uma escrita interrompida após o início exige conciliação antes de repetir. Adaptadores que nunca terminam podem reter vagas até o encerramento.
- Os contadores de admissão cobrem o processo atual. A janela de operações e os totais de listagem têm denominadores distintos. Uma listagem não comprova uso no modelo.
- Entregar bridge e servidor juntos. Para reverter, restaurar a versão anterior do conjunto e reiniciar as sessões. Nenhuma migração de banco é necessária.

## Validação local no Windows

- `npm run verify:mcp`, `npm run typecheck`, `npm run build`, `node --check resources/mcp-bridge/oxespace-mcp.cjs` e `git diff --check` passaram. O lint completo reportou 290 avisos e zero erros.
- Regressão selecionada via `npm run test:electron` com um worker, sem cache, 44 arquivos de MCP, delegação, coordenação, aprovações, timeline, permissões e configurações. Passaram 387 testes. O caso opcional de descoberta nativa passou separadamente com `OXESPACE_THREAD_SMOKE=1` e `tests/thread-mcp-native.test.ts`, sem inferência.
- A cobertura adicional de ranking em mcp-evolution acertou três consultas de leitura em português e três em inglês. O teste dos perfis verifica o tamanho do catálogo contra a serialização do registro ativo.
- Antes, Escape voltava à busca das configurações. O teste inicialmente reproduziu a perda de foco. Após a correção, `npm run test:e2e -- e2e/settings-tools.spec.ts --workers=1` passou usando um workspace temporário. A execução produz tools-groups.png e tools-rules.png em test-results. A fixture E2E cobre a compatibilidade com relatórios sem perfis. O componente com perfis foi exercitado no Vitest.
- Durante verificações concorrentes houve timeouts de delegação e coordenação e falhas na contagem de aprovações em mcp-confirm-close-pane. A listagem externa também falhou numa execução iniciada antes da mudança. As repetições finais passaram sem relaxar as asserções. A causa da intermitência das aprovações permanece aberta.
- As suítes globais Electron e Playwright, a matriz visual completa de temas e larguras, a inferência com provedores e o ensaio prolongado de carga não foram executados. Revalidar antes da promoção.
