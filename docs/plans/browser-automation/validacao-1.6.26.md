# Browser integrado e Chat · retomada após a 1.6.26

## Estabilidade, cancelamento e descoberta · 23/12/2026

Árvore local em `feat/browser-chat-post-1626`, base `6c538b930`. Os resultados abaixo provêm de testes com objetos simulados e DOM de teste. Nenhuma instalação foi alterada.

| Caso reproduzido | Antes | Depois |
| --- | --- | --- |
| Oito conversas com uma aba selecionada cada | Oito observadores no documento | Um observador e uma busca de sobreposições na abertura do diálogo, liberados ao desmontar |
| Fechar a primeira de duas janelas com três páginas | Nenhuma solicitação explícita de fechamento | Duas páginas encerradas na simulação e a da segunda janela preservada |
| Navegação sem resposta | Fechar dependia do fim do carregamento | A interface recebe a identificação da página de imediato e ignora falhas tardias após fechamento |
| Queda do processo da interface | Página sem encerramento explícito | Fechamento, revogação do acesso e retomada por navegação explícita |
| Pausa, cancelamento e resposta antiga | Operação pendente podia retardar o retorno ou liberar a reserva de um documento novo | O chamador deixa de esperar, a reserva do documento atual permanece até a conclusão real e respostas antigas não a liberam |
| Consultas de Browser nos catálogos sintéticos | Cinco falhas em oito buscas novas | Oito acertos. Escopo e seleção explícita preservados |

Regressão dirigida com um worker, 255 testes aprovados em 24 arquivos. Verificação de tipos e ESLint dirigidos em 11 arquivos sem erros. Verificação de tamanho e contrato MCP aprovados. O controle das 32 tarefas mantém quatro validadas localmente, 27 parciais e uma pendente.

```powershell
node node_modules/vitest/vitest.mjs run --maxWorkers=1 tests/unit/browser-preview-access.test.ts tests/integration/browser-preview-lifetime.test.tsx tests/unit/browser-discovery.test.ts tests/unit/oxe487-perf-agent-b3.test.ts tests/unit/thread-provider-browser-mcp.test.ts tests/unit/code-browser-provider.test.ts tests/unit/tool-groups.test.ts tests/oxe152/code/oxe108-preview-tool-group.test.ts tests/unit/oxecode-worker2-preview-regressions.test.ts tests/integration/WebPreviewPanel.test.tsx tests/preview-mcp-scope.test.ts tests/unit/browser-preview-covered.test.ts tests/unit/browser-operations.test.ts tests/unit/browser-routine-sites.test.ts tests/unit/preview-full-access.test.ts tests/integration/mcp-evolution.test.ts tests/integration/webview-hardening.test.ts tests/unit/browser-partitions.test.ts tests/integration/dev-server-ownership.test.tsx tests/unit/browser-recipe.test.ts tests/web-preview-initialization.test.tsx tests/acceptance/f5/a49-preview-grants.test.ts tests/unit/preview-agent-ergonomics.test.ts tests/acceptance/f5/u51-agent-browser.test.tsx
```

**M5 pendente.** Não há medição nova de RAM nem confirmação da causa do travamento. O próximo ensaio deve usar uma máquina isolada, perfil descartável e o mesmo build para medir memória com quatro abas e após fechar, observar a troca de conversas e verificar a pausa durante uma operação lenta. Continuam pendentes build, suíte completa, testes nativos e de pacotes nas plataformas suportadas e uso real de provedores. A coleta de oito horas continua suspensa.

## Revisão local de 23/12/2026

Retomada em `feat/browser-chat-post-1626`, sobre `6c538b930`. A versão instalada contém as correções de travamento da 1.6.26. As mudanças descritas abaixo seguem em desenvolvimento. Os quatro arquivos de implementação e teste do fluxo Codex e da auditoria HTTP foram mantidos iguais à base.

| Frente | Antes da correção | Resultado dirigido |
| --- | --- | --- |
| A3 · Servidores | Um processo de outra pasta com o mesmo nome aparecia ativo. Uma abertura pendente passava para a conversa seguinte. | O Code confere projeto, pasta, comando e execução. O Chat descarta a abertura anterior e a porta de uma inicialização que falhou. |
| H2 · Abas | Ao recuperar o foco, uma resposta da porta 3000 substituiu a seleção da 4321. Uma aba carregada em segundo plano não habilitou o seletor. | A seleção e a navegação mais recentes prevalecem. Cada aba recebe seu próprio estado de carregamento. |
| K2 · Encerramento | O teste com 24 conversas em duas janelas registrou 25 callbacks de fechamento. | Dois callbacks. O fechamento libera os registros exclusivos da janela e mantém a identidade compartilhada até fechar a segunda janela. |

Passaram 307 testes em 33 arquivos, executados localmente em três grupos no Vitest com um worker. Foram 197 de Browser e MCP, 32 de painel e servidores e 78 de Chat. Uma leitura de arquivos do teste de nova conversa excedeu cinco segundos na primeira tentativa e passou ao repetir o grupo sem mudar o limite. O teste da barra lateral agora confere a aba ativa, o botão de criação com texto, os dois ícones de ação e o comportamento de criação. TypeScript e ESLint dirigidos passaram nos nove arquivos das correções de Browser. O contrato MCP passou.

**M5 continua pendente.** Na série R9 anterior à retomada, o aumento do conjunto de trabalho chegou a 177 MiB depois de fechar as abas e 613 MiB com quatro abas. Os limites são inferiores a 128 e 600 MiB, respectivamente. A contagem de callbacks mede outro aspecto e não comprova a resolução desse consumo nem a causa dos travamentos. Repetir o ensaio em máquina isolada e validar troca de janelas com composição nativa. Faltam build, suíte completa, testes com provedores reais, E2E e matriz multiplataforma sobre esta revisão. A coleta de oito horas segue suspensa.

## Registro histórico da etapa anterior

Revisão local de 22/12/2026 para Windows, na branch `feat/browser-chat-1626`, sobre `6a16b0a1a` da v1.6.25. A versão do pacote continua inalterada. O trabalho está na árvore local. Não foi instalado nem publicado.

**Decisão M5 — não promover.** A [lista de aceite](tarefas-1.6.26.csv) mantém as 32 tarefas e registra evidência por item. Uma entrega parcial tem implementação ou ensaio útil, mas ainda requer os demais critérios do [plano](plano-1.6.26.md). Os resultados abaixo são de perfis de teste isolados.

## Como experimentar

- No Chat, use os filtros da barra lateral com as setas e expanda um projeto. O novo atalho de conversa fica no topo. A coluna de mensagens acompanha as bordas da caixa de composição. Foram mantidos o logotipo, os ícones de provedor e as cores dos agentes pessoais.
- Em Code ou Chat, abra o Browser. Use a aba local com acesso do agente ligado. A automação integrada tem prioridade na descoberta. A política da execução e do projeto continua valendo. O modo Assistido permite acompanhar cada ação. Pausar interrompe as esperas. Encerrar acesso exige nova autorização para retomar.
- Em uma única aba vazia, abra as opções do Browser. O perfil temporário é o padrão. Escolha o perfil salvo apenas se precisar manter os dados daquele projeto e proprietário, ou use o perfil descartável para testar a rede. Uma seleção não concede acesso ao agente.
- Para voltar ao perfil salvo em outra inicialização, selecione-o outra vez e navegue para a página. Para removê-lo, volte a uma única aba vazia, selecione o perfil e confirme a limpeza. Nenhuma URL de autenticação é restaurada automaticamente.
- No perfil descartável, as opções de rede afetam apenas novas requisições daquela aba. A simulação não desliga a rede do computador nem derruba conexões já estabelecidas. Para limitar o consumo, pedidos acima de 128 esperas simultâneas são cancelados. Trocar de aba desfaz a simulação.

## Segunda rodada local

- O Browser procura uma aba já autorizada para o projeto. No Code, considera também servidores indicados por jobs ativos daquele diretório. Não varre portas. Se houver mais de um destino possível, informe a URL. No Chat, a descoberta de portas dinâmicas sem registro ainda tem cobertura parcial.
- No perfil salvo, com acesso do agente ativo, a opção de lembrar uma origem local vale por 24 horas. O limite é de oito entradas por projeto e proprietário. Protocolo e porta fazem parte da origem. O botão de remoção aparece ao lado de cada entrada. A preferência não concede acesso ao perfil, não restaura a autorização depois de reiniciar e respeita o modo Assistido, as negativas e as restrições do projeto.
- Use o ícone de cópia no rodapé do Browser após uma interação compatível. O roteiro Playwright contém apenas cliques e movimentos do ponteiro despachados com sucesso sobre botões de nomes comuns em inglês ou português nas 20 últimas etapas. Não inclui URLs da sessão, cookies, campos digitados, arquivos ou seletores livres. É um recorte e pode exigir configuração manual da página de teste. Revise antes de executar. Aponte OXE_TEST_URL para uma página HTTP local descartável, sem credenciais. A configuração abre um contexto vazio, bloqueia service workers e permite via roteamento apenas GET para a mesma origem.
- A exportação foi executada no Chrome contra uma página local onde o botão Detalhes revela Help. A página não exige autenticação. Um clique despachado sozinho não prova a alteração de estado da aplicação.

### Ensaio curto de recursos no Windows

O ensaio com oito abas usou o build de desenvolvimento do Electron, dados sintéticos e um único ciclo sem outros testes do projeto em paralelo. Foi executado antes do ajuste final da localização de controles. As leituras incluem os processos de app.getAppMetrics. A coluna de memória soma bytes privados, sem somar o RSS de bibliotecas compartilhadas.

| Etapa | Processos Electron | Memória privada |
| --- | ---: | ---: |
| Antes de navegar | 4 | 416,7 MiB |
| Uma aba | 5 | 497,1 MiB |
| Quatro abas | 8 | 557,9 MiB |
| Oito abas | 12 | 665,8 MiB |
| Após fechar todas | 4 | 467,3 MiB |

O painel abriu em 779 ms. O p95 de abertura nas oito amostras foi 463 ms. Após fechar, a contagem de páginas ficou em zero, e o total de processos voltou ao inicial. A diferença imediata de memória privada foi +50,6 MiB. Essa leitura isolada não demonstra vazamento nem recuperação completa. Faltam coletas em 5 e 15 minutos, PSS no Linux, comparação alternada com a base e saturação de filas. Em outra rodada com TypeScript em paralelo, o fechamento na prova de reinicialização levou 9,6 s. O cenário passou, mas o tempo deve ser investigado separadamente.

### Repetição no build final da rodada

A suíte isolada repetiu os nove cenários com sucesso, inclusive a restauração do perfil salvo, em 1,7 minuto, sem retentativas. Depois, o ensaio de recursos rodou três ciclos no mesmo aplicativo. A referência única antes do primeiro ciclo era 480,7 MiB privados em quatro processos. Cada ciclo mediu 5, 8 e 12 processos com uma, quatro e oito abas, respectivamente. Todos voltaram a quatro processos e zero páginas do teste após o fechamento.

| Ciclo | Uma aba | Quatro abas | Oito abas | Após fechar | p95 de abertura |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 472,1 MiB | 566,6 MiB | 679,4 MiB | 475,9 MiB | 728 ms |
| 2 | 502,0 MiB | 582,5 MiB | 693,0 MiB | 496,8 MiB | 194 ms |
| 3 | 523,7 MiB | 599,4 MiB | 710,8 MiB | 507,5 MiB | 416 ms |

O ensaio passou nos limites existentes. A última leitura após fechar ficou 26,8 MiB acima do início e 31,6 MiB acima da primeira leitura pós-fechamento. É preciso verificar se esse crescimento se estabiliza, comparando perfis frios e aquecidos com a base antes da promoção.

### Controles e permissões

Nas duas superfícies, o ensaio usa o MCP nativo com um proprietário de teste e acesso total. Em cada uma, o teste alterna uma caixa de seleção 100 vezes sem uma aprovação interna. Um botão Filtrar dentro de um formulário e outro Detalhes dentro de um contêiner de remoção pedem confirmação. As negativas não geram cliques. Um alvo com opacidade zero também fica sem efeito. O teste de leitura força a rolagem para fora da área dos controles. Buscar e Search são localizados, duas ocorrências de Salvar retornam ambiguidade e a senha sintética é excluída.

Na primeira execução ampliada, o localizador ignorou campos fora da área visível. Foi corrigido para considerar o documento renderizado e manter a verificação de visibilidade para interação. Na repetição, uma ação posterior à negativa aguardou nova permissão e o conjunto ampliado esgotou o limite de 128 recibos por execução. O ensaio agora testa o controle invisível antes da negativa e inicia outra execução simulada para paginação e pausa. Nenhum limite foi alterado. Durante execuções sobrepostas de testes no Windows, houve fechamentos de até 11,3 s nos cenários de automação. O encerramento sob carga continua em aberto.

### Resultado da regressão ampliada

O build de produção com verificação do bundle, o TypeScript da aplicação e E2E, os contratos MCP, a validação nativa e a verificação de tamanho passaram no Windows. A última rodada dirigida de 22 arquivos teve 211 testes aprovados. Os nove cenários Electron e Playwright passaram na rodada com os novos casos de permissão, sem retentativas. Os totais das rodadas anteriores se sobrepõem e não devem ser somados.

Na rodada anterior, com outros processos de teste ativos, a página do perfil salvo não apareceu no prazo de cinco segundos durante a restauração. O teste recebeu um valor indefinido ao procurar a janela pela URL, sem evidência de perda do cookie. A repetição isolada passou com o mesmo prazo. A falha permanece intermitente, sem causa demonstrada. Os testes não alteram o limite.

A matriz contabiliza quatro critérios validados localmente, 27 parciais e um pendente. O conjunto local não cobre a qualificação empacotada nem a escolha espontânea dos agentes com provedores reais. Para reproduzir a exportação em uma instalação de desenvolvimento com Chrome, extraia o diretório export do pacote em dist/qa/ e, na raiz do projeto, use os comandos abaixo.

    $env:OXE_TEST_URL='http://127.0.0.1:46763/'
    node node_modules/@playwright/test/cli.js test --config dist/qa/export/playwright.config.cjs --output=dist/qa/export/results

## Resultados e limites

| Marco | Evidência local | Limite da conclusão |
| --- | --- | --- |
| M0 | Cenários fixados em [CSV](cenarios-1.6.26.csv). A base passou no vídeo de referência interno em Code e Chat. Na primeira rodada dirigida, 140 passaram e dois falharam. Os dois passaram isoladamente. | Não houve execução dos 20 cenários com cada provedor. |
| M1 | Dez buscas explícitas no catálogo sintético. Na base, o Browser ficou em primeiro lugar em 8/10 com o catálogo interno e 1/10 com concorrência. Agora são 10/10 em cada perfil. A escolha explícita do Playwright foi preservada. | Ordenação lexical não mede escolha espontânea de agentes. O ZIP de evidências inclui uma matriz de 240 execuções com ordem sorteada por combinação. Todas aguardam execução. |
| M2 | No Electron, cada superfície executou 100 alternâncias de caixa de seleção com resultado verificado e zero pedidos internos. O cenário inclui busca por rótulo, foco, digitação, filtro com pós-condição, reenvio idempotente, captura recortada, paginação de 10 mil linhas e quadros de vídeo. | Ambiente local com política compatível. Um quadro de vídeo não comprova áudio. O MCP externo e código arbitrário conservam seus próprios pedidos. |
| M3 | Cookies sintéticos em três inicializações, limpeza do perfil, pausa por teclado, revogação, aprovação no modo Assistido, recuperação após queda induzida da página e histórico de iframe. | Faltam expiração de sessão em SPA, MFA completo, restauração segura das abas e decisões sobre diálogos JavaScript. |
| M4 | Diagnóstico sob demanda por aba, rede de teste, tempos separados de aprovação e execução. Nos ensaios locais, o perfil descartável aplicou atraso, bloqueou uma requisição real ao servidor local e liberou a conexão após trocar de aba. | Faltam consumo sustentado, saturação e relatório integrado de evidências. |
| M5 | Build, verificação de bundle, módulos nativos, catálogo MCP e TypeScript aprovados. Regressão dirigida com 290 testes aprovados e dois testes adicionais de isolamento. A revisão de visibilidade passou nos 20 testes direcionados, com sobreposição à regressão. A primeira rodada de Electron e Playwright passou nos nove cenários sem retentativas, incluindo a referência independente no Chrome. | Sem instalador, CI completa ou validação empacotada em Windows e Ubuntu. |

### Ensaios de interface

O teste `chat-browser-layout.spec.ts` verifica em 940 e 1400 px o alinhamento horizontal entre turno e compositor, os filtros por teclado e o ícone de provedor visível. Foram usadas as combinações claro em inglês e escuro em português. A evidência visual inclui quatro capturas antes e quatro depois na pasta de validação local.

### Desempenho e falhas encontradas

- A primeira implementação de rede não bloqueava o acesso local. O modo descartável agora intervém nas requisições da própria partição. O teste verificou a recusa em aba normal e a restauração com rede real em loopback.
- O teste de teclado originalmente enviava a segunda seta antes da transferência de foco. Ele passou a aguardar tanto a seleção quanto o foco. As quatro repetições do roteiro passaram, duas por tema.
- O teste de isolamento mantinha uma expectativa de partição exclusivamente temporária. Agora distingue o perfil salvo opcional e verifica a ausência de compartilhamento entre projetos ou conversas, além das restrições comuns. O teste de conformidade do painel também detectou uma dependência redundante do React, que foi removida.
- O primeiro ensaio de pausa colocou as 100 mudanças de checkbox e 100 esperas na mesma execução. O limite de 128 recibos por cinco minutos impediu concluir essa série. O ensaio separou as duas execuções sintéticas, mantendo o limite e a mesma aba. O limite continua aplicável a sessões longas. Foram realizadas 100 pausas em Code e 100 no Chat com espera pendente. O teste confirma o estado no main e a invalidação da espera após retomar. O tempo foi tomado do evento de teclado até o primeiro callback de animação que observou o novo rótulo no DOM. A medição antecede a última otimização das trocas de superfície.

| Pausa no Windows | Amostras | p50 | p95 | Máximo |
| --- | ---: | ---: | ---: | ---: |
| Code | 100 | 17,8 ms | 25,6 ms | 31 ms |
| Chat | 100 | 17,8 ms | 32,4 ms | 42 ms |

A visibilidade nativa foi medida desde o evento de ponteiro até a confirmação da visibilidade da página pelo Electron. A restauração passou a recalcular limites na microtarefa de alteração da interface, inclusive quando o próximo quadro fica suspenso. A verificação de sobreposição continua obrigatória.

| Rodada no Windows | p95 para Chat | p95 para Code | p95 abrir modal | p95 restaurar |
| --- | ---: | ---: | ---: | ---: |
| Antes da mudança de visibilidade | 87 ms | 118 ms | 43 ms | 54 ms |
| Depois, com sobreposição de typecheck e lint | 90 ms | 131 ms | 50 ms | 55 ms |
| Depois, sem esses trabalhos em paralelo | 68 ms | 91 ms | 36 ms | 53 ms |

Cada série inclui 250 transições em cada direção e 250 ciclos de modal. O ensaio verifica a visibilidade, a conservação da URL e o menu sobre a página. O tempo para o modal começa na chamada do teste. Não se pode atribuir uma melhora de desempenho à mudança com essas três amostras de carga diferente. A meta de p95 abaixo de 100 ms não foi demonstrada de forma consistente.

As medições não comprovam o momento de composição na tela, ausência de um quadro incorreto, comportamento em outro equipamento ou tempo de alternância entre conversas do Chat. Não houve reexecução automática de ensaio prolongado.

### Cobertura dos comandos

Os testes dirigidos usaram os scripts de Electron e Playwright. O lint dos arquivos alterados terminou com oito avisos e zero erros. Quatro avisos são de hooks no sidebar e quatro de diretivas de lint sem uso no bootstrap MCP. A árvore de trabalho reutiliza dependências compatíveis já instaladas. Não foi feita instalação limpa, validação com aplicações externas, execução do lint global ou da suíte integral do repositório.

### Repetição

Use uma instalação de dependências compatível com a base e o Electron. Gere a aplicação com `npm run build` antes dos testes. Os testes usam dados sintéticos e não precisam de credenciais de provedor.

```powershell
npm run verify:native
npm run verify:mcp
npm run typecheck
node scripts/check-file-size.mjs
node scripts/test-electron.mjs tests/unit/preview-full-access.test.ts tests/unit/browser-operations.test.ts tests/unit/browser-routine-sites.test.ts tests/unit/code-browser-provider.test.ts tests/unit/thread-provider-browser-mcp.test.ts tests/preview-mcp-scope.test.ts tests/acceptance/f5/a49-preview-grants.test.ts tests/unit/browser-preview-access.test.ts tests/unit/browser-preview-covered.test.ts tests/unit/preview-agent-ergonomics.test.ts tests/acceptance/f5/u51-agent-browser.test.tsx tests/integration/browser-preview-lifetime.test.tsx tests/unit/browser-discovery.test.ts tests/unit/browser-partitions.test.ts tests/integration/WebPreviewPanel.test.tsx tests/web-preview-initialization.test.tsx tests/integration/webview-hardening.test.ts tests/oxe152/code/oxe109-agent-opens-panels.test.ts tests/oxe152/polish/oxe305-webpreview-primitives.test.tsx tests/unit/dev-server.test.ts tests/oxe152/sec/mcp-chat-tools.test.ts tests/unit/browser-recipe.test.ts --maxWorkers=1
$env:OXE_BROWSER_PT='1'
$env:OXE_BROWSER_REFERENCE='chrome'
node node_modules/@playwright/test/cli.js test --workers=1 --retries=0 e2e/browser-profile.spec.ts e2e/browser-automation.spec.ts e2e/chat-browser-layout.spec.ts e2e/browser-frame-navigation.spec.ts e2e/browser-preview-restart.spec.ts
$env:OXE_BROWSER_EIGHT_TABS='1'
$env:OXE_BROWSER_CYCLES='3'
node node_modules/@playwright/test/cli.js test --workers=1 --retries=0 --config playwright.tools.config.ts e2e/browser-preview-performance.spec.ts -g 'Web Preview startup'
$env:OXE_BROWSER_STRESS='1'
$env:OXE_BROWSER_STRESS_CYCLES='250'
node node_modules/@playwright/test/cli.js test --workers=1 --retries=0 e2e/browser-visibility-stress.spec.ts
$env:OXE_BROWSER_PAUSE_STRESS='1'
node node_modules/@playwright/test/cli.js test --workers=1 --retries=0 e2e/browser-automation.spec.ts -g 'native MCP'
```

## Antes de integrar

1. Completar as lacunas funcionais do CSV, com atenção à seleção de servidor em ambientes concorrentes, respostas ambíguas e cobertura de acessibilidade. Preservar o pedido de intervenção em ações incertas.
2. Executar a matriz de sistemas e provedores no mesmo SHA com autorização para consumo de quota. Anexar denominadores, falhas e evidências do primeiro quadro, carga e liberação de recursos. Não iniciar automaticamente a coleta de oito horas.
3. Validar o pacote em perfis descartáveis, incluindo a volta à versão anterior. Para retirar o recurso, limpar o perfil salvo pela interface e retornar ao binário anterior. Desativar apenas o catálogo de automação não remove os dados de um perfil salvo.
