# OXESpace · implementação e ativação de CI/CD

O plano de 12/12/2026 foi aprovado com uma alteração. Somente @propagno tem autoridade. T43 e T45 passam a exigir isolamento das credenciais e operação remota pelo próprio titular. Não há suplente. A indisponibilidade da conta congela promoções.

A [auditoria](../audits/cicd/CICD_EXECUTIVE_SUMMARY.md) é histórica. O [runbook de release](../RELEASE_PIPELINE.md) e a [governança](../GOVERNANCE.md) descrevem a operação pretendida. As entradas abaixo registram a implementação local, sem alterar retroativamente as notas ou os estados verificados no GitHub.

| Wave e GAP-CICD | Entrega local | Evidência que ainda depende de ativação |
|---|---|---|
| W0 · 001–004, 008, 018 | Identidade do ator e do SHA, ancestralidade nas prévias, separação da escrita de status, política GET e exceções datadas | Configurar regras, confirmar controles no servidor e testar PR concorrente. A recuperação sem outro operador mantém risco de concentração. |
| W1 · 009, 021, 022 | PR público sem card, metadados Git, OxeBuild opcional, guia de setup, links e comandos | Contribuição de fork sem ferramentas internas |
| W2 · 010, 013 | Seleção MCP e fallback de smoke, gates Android e visual no resultado, rejeição de base desatualizada | Run em fork, emulador com instrumentação e validação da fila |
| W3 · 012, 015, 016 | Origem da última stable, registros de build e ensaio com os pacotes exatos do run | Instalação, recuperação e remoção Windows e Linux em runners limpos, comparação de reconstruções independentes |
| W4 · 005, 014, 028 | Preparação local sem tag, notas PT/EN e versão do lock, código Android, reconciliação e publicação única | Ensaiar em destino descartável. Mesma versão com bytes divergentes deve parar. |
| W5 · 007, 017, 019, 020 | Verificações de editor, fingerprint Android, assinatura Ed25519, SPDX e avisos de terceiros. [Detalhes](cicd-supply.md) | Provisionamento exclusivo do titular, confirmação das assinaturas reais e análise de direitos de cada recurso. Não há claim SLSA. |
| W6 · 006, 029, 030 | Índice assinado, canal, validade, proteção contra replay e validação do download | Provisionar chave pública independente, testar clientes empacotados e rotação. Instalações antigas exigem transição assistida. |
| W7 · 011, 024, 025 | [Fixtures de compatibilidade](cicd-contracts.md), validação de interface e contrato de contribuição | Aprovar as referências visuais em ambos os SO, monitorar falsos positivos e revisar cada mudança de baseline |
| W8 · 026, 027 | Medição diária de duração, tentativas, cache e agendas, com arquivo de resumo do Actions | Tratar Nightly desativado. Medir quatro semanas. Meta p95 dos PRs verdes até 25 min sem reduzir cobertura. |
| W9 · 023 | Formulários, revisão humana, CODEOWNERS e recuperação exclusiva do titular | Simular recuperação de conta e chave sem compartilhamento, revisar backlog semanalmente |

## Pré-voo local

- Conferir `git diff --check`, `actionlint`, `node scripts/ci/check-docs.mjs`, `node --test scripts/ci/*.test.mjs`, `npm run notices:check`, `npm run security:audit:tools` e as verificações de [contribuição](../../CONTRIBUTING.md). Em shells sem expansão de glob, passar os arquivos explicitamente.
- Rodar `npm run test:electron -- tests/unit/cicd-boundaries.test.ts tests/unit/workflow-governance.test.ts tests/unit/release-compatibility.test.ts tests/unit/update-verification.test.ts`. Confirmar que os testes não alteram os arquivos de referência.
- Conferir o estado do servidor com `node scripts/ci/repository-policy.mjs`. O comando não muda o GitHub. Examinar também se a tag proposta nunca existiu e se o SHA exato recebeu a CI integrada.

## Registro de validação local de 12/12/2026

- Base de desenvolvimento em HEAD destacado `585f88d75` (1.6.14). A árvore compartilhada tinha outras alterações em andamento. Na execução conjunta, o TypeScript apontou erros em `electron/main/services/remote/filters.ts` e `src/components/Settings/DiagnosticsSettingsSection.tsx`. Na cópia isolada da base com as alterações de TypeScript da entrega, passaram os dois projetos de `npm run typecheck`. O ajuste final na leitura em lotes foi validado separadamente com Vitest e ESLint.
- A preparação em cópia temporária de `9f48321bc` (1.6.18) gerou os manifestos e notas bilíngues para 1.6.19. Nenhuma tag criada. Esse ensaio não comprova a integração das mudanças com a ponta de main.
- Oito arquivos passaram no actionlint com ShellCheck e Pyflakes desativados. Nove guias passaram no verificador de links e comandos. Os 13 testes Node dos scripts de CI passaram. A suíte da fila passou com 66 casos após a otimização de leitura. Os testes de assinatura usam material sintético.
- A consulta paginada de política saiu com código 1. Os seis controles pendentes aparecem no primeiro passo de ativação. A leitura do GitHub não altera nenhuma regra.

## Candidata conjunta de 13/12/2026

A branch local `integration/cicd-1618` reúne CI/CD, [MCP](mcp-implementation.md) e [Timeline](../audits/agent-execution-timeline/REASSESSMENT.md) sobre `9f48321bc` (1.6.18). A base das entregas era `585f88d75`. Não há promoção associada ao ensaio. O contrato protegido da 1.6.18 continua sendo a referência para compatibilidade.

- A instalação limpa usa Node 22 e npm 10 no Windows x64. O lock registra `gypfile: false` conforme os metadados de better-sqlite3. A verificação de binários nativos continua obrigatória.
- O catálogo atual tem 85 ferramentas e 153 vínculos. O teste nativo de descoberta do Codex usa servidor local e não executa inferência. A medição de 447 tokens do grupo básico e 17.757 do catálogo não mede o consumo efetivo dos clientes.
- O banco avança de 118 para 119 e 120 (operações e orçamentos MCP), 121 (journal) e 122 (integridade e recuperação). A marca de integridade da 122 parte dos fatos presentes na 121. Não permite comprovar perdas anteriores. Para rollback, restaurar o backup anterior à migração em perfil separado e verificar a integridade antes de reabrir. Nunca apontar um binário antigo para o banco migrado.
- Os ensaios de migração usam bancos descartáveis de 1.6.18 e 1.3.3. A validação de distribuição ainda exige instaladores reais, clientes autenticados e os cenários de aceite das auditorias. A chave pública de atualização continua ausente e a atualização é manual.
- A consulta de política do repositório ainda reprova os seis controles abaixo. O único usuário com escrita observado foi @propagno. O aceite de produção permanece bloqueado.

### Validação da integração local

- As suítes globais executadas durante a integração registraram 11.441 aprovações e 7 falhas no Node, 11.481 aprovações e 13 falhas no Electron e uma rejeição durante o encerramento do ambiente. Os arquivos com falhas foram reavaliados em rodadas direcionadas. A aprovação integral da árvore final ainda precisa ser demonstrada.
- O Playwright no Windows registrou 246 aprovações, 54 casos pulados, um caso sem execução e duas falhas antes do novo build. O menu de ações no OxeChat ultrapassava 460 px. O teste da conversa e o do Browser passaram juntos no build corrigido. A auditoria visual automatizada também registrou esperas esgotadas em seletores internos mesmo com o teste aprovado.
- GAP-UX-019 permanece aberto. Com 16 terminais criados, o processo encerrou em 2.664 ms na suíte e excedeu novamente o limite de 2.000 ms isoladamente. Na sonda, o evento de saída do Node apareceu em 921 ms, ainda com terminais vivos. O Windows registrou a saída do processo em 2.546 ms. Nenhum dos 13 PIDs observados sobreviveu nessa execução. O cenário de reabertura encadeado não rodou. Repetir com `e2e/quit-many-shells.spec.ts` e confirmar o encerramento de todos os processos antes da promoção.
- O Browser habilita acesso do agente e navegação externa na abertura de um novo painel. A revogação permanece no mesmo contexto da janela. Ações locais rotineiras em acesso total usam a autorização efetiva da execução. Sites externos, ações sensíveis e solicitações de dados conservam verificações próprias. Validar em perfis de teste antes da distribuição, pois o agente pode ler conteúdo da página.
- Passaram 124 testes de regressão em 12 arquivos e o teste de descoberta com Codex instalado. O teste Electron usa uma página local real e identidade MCP simulada. A troca OxeCode → OxeChat → OxeCode preservou a página e permitiu inspeção em segundo plano. Esse ensaio não mede latência de inferência nem confirma todos os prompts em sessões autenticadas.

### Integração local do runtime Rust em 13/12/2026

A candidata incorpora as mudanças até `36b03e852` sobre a base 1.6.18. O CI desse commit cobre apenas a frente Rust. A qualificação manual foi incorporada ao workflow Nightly, com a suíte `rust` e modos quick, full e stress. A execução exige o titular e a main. A frente runtime-next segue separada.

- No Windows x64 passaram o build nativo, o build Electron com bundles, a verificação de módulos nativos (ABI 149), o smoke do hub, o catálogo MCP e 170 testes direcionados em 20 arquivos. Com `OXE_CHAT_CONTRACT=1`, o daemon passou em nove testes. Três benchmarks opcionais ficaram de fora.
- Durante a integração passaram typecheck, lint (289 avisos), 14 testes dos scripts de CI, notices e auditoria de ferramentas com as exceções vigentes. O actionlint 1.7.12 verificou os oito workflows sem ShellCheck e Pyflakes. Repetir as suítes globais e multiplataforma no commit candidato.
- GAP-UX-019 permanece aberto. Em `npx playwright test e2e/quit-many-shells.spec.ts --workers=1 --repeat-each=3`, a criação de 16 terminais apresentou tempos de saída de 2.015, 1.574 e 1.869 ms. A primeira execução excedeu o limite de 2.000 ms e impediu a reabertura em série. As duas reaberturas seguintes levaram 559 e 522 ms. Nenhum PID observado sobreviveu. Na criação, só 12 terminais já tinham PID registrado. Investigar também os que estavam iniciando e medir o intervalo entre a saída do JavaScript e a do processo no Windows.
- A primeira verificação remota registrou as seis pendências abaixo. A candidata não tem aprovação de produção.

## Candidata consolidada 1.6.19

A árvore local de revisão em `integration/stable-1619` parte dos sete commits da frente Rust até `50d55f1dd7a29f9b9c41d76becc7c9d6f9514024`, sobre `9f48321bc`. A [qualificação anterior](https://github.com/propagno/oxespace/actions/runs/49109156419) cobre apenas essa origem. A candidata substitui o ensaio acima e mantém a seleção padrão `resources` e os fallbacks.

- Consolidação de CI/CD, MCP, Timeline, Browser, atualizador, controles de sessão, mídia e status, ordenação, canais, ajustes visuais e telas compactas no Android. Consulte as [notas da candidata](../releases/1.6.19.pt-BR.md).
- O ensaio local inclui TypeScript, build com bundles, verificações do catálogo MCP e 353 testes direcionados em 40 arquivos no runtime Electron. A revisão Android cobre o rodapé de pareamento inicial, revogado e expirado em português e inglês nos dois temas. O corpo mantém a instrução de Wi-Fi. Com texto a 200%, a conexão aparece por inteiro, o tempo passa para outra linha e o compositor usa texto curto com descrição acessível para a ação de parar.
- Após registrar o commit com origem válida, executar as suítes integrais, a matriz nativa no SHA combinado e o teste de instalação e atualização a partir da 1.6.18. Revalidar GAP-UX-019, processos e recuperação de conversas. Revisar os resultados com o titular antes da promoção.
- A verificação de políticas remotas retornou zero pendências após a configuração pelo titular. A confiança da atualização permanece pendente. Não usar artefatos da qualificação como instaladores oficiais.

### Evidências locais de 13/12/2026

- O teste de pareamento com gateway real passou nos cinco casos em OXE_GRADLE_TESTS=1. A primeira execução completa de Paparazzi após revisão passou nos 409 casos do aplicativo. O lint identificou uma string sem uso, removida nos dois idiomas. O novo lint, os testes, a verificação visual e a montagem do APK debug passaram.
- T8 com consentimento, diretório temporário e catálogo sintético de leitura servido pela ponte real. O Codex registrou 15.692 tokens de entrada com MCP e 15.622 sem ele. Claude com busca habilitada registrou 25.301 e 23.744 contando cache. Uma amostra por condição não isola variação entre sessões. Antigravity respondeu com a ponte e catálogo de teste, sem comparação de custo. Os três consultaram tools/list, sem executar ações. Isso não certifica delegação ou seleção de ferramentas.
- O caminho de contingência do Windows ultrapassou dois segundos nas três tentativas iniciais com 16 terminais, sem sobreviventes entre os PIDs observados. Limitar a abertura simultânea não resolveu o atraso e a mudança experimental foi descartada. Com o daemon Rust compilado na candidata, as três criações e três reaberturas passaram em 573 a 1.418 ms, sem sobreviventes entre os PIDs observados. A qualificação de produção segue pendente.

## Ativação pelo titular

1. A primeira consulta de política encontrou só propagno com escrita. O contexto CI result está configurado, mas strict está desligado. Não havia ruleset v* contra atualização e exclusão, exigência remota de SHA, nem ambiente windows-signing. Os ambientes release e android-release estavam limitados a tags v* e ao titular, com bypass administrativo habilitado.
2. Antes de criar uma tag real cumprir o [pré-voo do titular](../RELEASE_PIPELINE.md#owner-setup). Não criar segredos durante o teste. O updater sem chave pública fica no caminho manual. A validação da release falha quando não há confiança configurada.
3. Implantar primeiro os validadores em PR, sem segredos, e testar baseline, falha induzida e cancelamento. Confirmar o novo agregador antes de exigir o novo comportamento no servidor. Revisar o custo do emulador e da comparação visual por tipo de PR. O estado remoto de workflows desativados não muda com uma edição do YAML.
4. Exercitar o fluxo de release em ambiente controlado pelo titular com identidades sintéticas e verificação sem promoção pública. Os testes locais de reconciliação simulam conflito, arquivo ausente, timeout após upload e verificação de download, sem substituir um ensaio real de implantação.
5. Se um controle falhar, preservar o último release íntegro e os digests de diagnóstico, pausar promoções e reverter a alteração por PR. Não desproteger as tags, não regravar ativos públicos e não fazer downgrade de perfil migrado. Manter dados e chaves de usuários fora de logs e artefatos.

Os [45 cenários](../audits/cicd/CICD_TEST_STRATEGY.md) continuam sendo o plano de aceitação. Uma implementação local ou um teste sintético não equivale a uma aprovação operacional completa.
