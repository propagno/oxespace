# Browser integrado no Windows

[Arquitetura](README.md) · [Comparativo](comparativo.md) · [Matriz completa](validacao.md)

## Controle pelo usuário

O modo vale para as abas da conversa ou do espaço de trabalho naquela janela. A verificação automática e a navegação externa ficam em **Permissões**.

| Controle | Comportamento |
|---|---|
| Manual | Desmarcar o acesso dos agentes encerra a autorização. Reativar exige consentimento. |
| Assistido | Solicita uma decisão antes de interagir com a página. Leituras seguem a política do projeto. |
| Autônomo | Reutiliza autorizações de rotina permitidas. A política, o nível de acesso e o tipo da ação continuam valendo. |
| Pausar | Interrompe a espera e invalida a inspeção anterior. Retomar exige inspecionar de novo. |
| Encerrar acesso | Revoga o acesso daquela conversa ou espaço na janela. |
| Tentar novamente | Abre uma nova instância após queda da página. O acesso continua revogado. |

A abertura inicial pelo painel preserva os padrões anteriores de acesso. Um servidor MCP externo mantém seus pedidos de aprovação próprios. As ações integradas não autorizam nem executam `browser_run_code_unsafe`.

## Implementação

- A sessão verifica proprietário, execução, janela e aba. A troca do documento ou a revogação invalida a inspeção anterior. Uma aba vazia pedida explicitamente recebe a URL mesmo quando outra aba já a exibe.
- A visão nativa acompanha o painel. Diálogos, menus sobrepostos e trocas de contexto têm prioridade sobre atualizações de geometria. O processo principal protege visões sobrepostas e permite painéis lado a lado.
- O [driver](../../../electron/main/services/browser-preview/role-driver.ts) restringe a conexão a um WebContents por processo utilitário. O [worker](../../../electron/main/workers/browser-role-worker.ts) recebe papel, nome e condição. As esperas por papel usam Playwright na mesma aba, incluindo shadow DOM aberto e frames HTTP da mesma origem. O transporte é privado, sem porta de depuração. Até quatro workers ficam residentes. Encerram após 30 segundos ociosos, ao perder o alvo ou ao sair do aplicativo.
- A busca `locate` e os controles de mídia usam o mundo isolado do Chromium. A busca local é limitada e pode divergir do cálculo de nome acessível do Playwright.
- `waitFor` aceita `defer: true`. Para ler a resposta, enviar `operationResult` com a mesma URL esperada, identificador do alvo e identificador da operação. O histórico por execução guarda até 128 operações por cinco minutos. Uma ação com efeito incerto exige verificação antes de uma nova decisão.
- O status experimental inclui até 20 operações recentes com duração de aprovação e execução. Os contadores de erros de console e falhas na rede medem a janela temporal da ação. A atividade em segundo plano omite conteúdo da página, valores e URLs.

## Como qualificar

O Browser oferece 27 ações por padrão em Code e Chat. O modo Autônomo executa ações locais de rotina sem pedir confirmação quando o agente tem acesso total efetivo e a política permite. O modo Assistido continua disponível. Para limitar as ações adicionais aos quatro controles de mídia, use `OXESPACE_BROWSER_AUTOMATION=media`. Para voltar às 17 ações originais, defina `OXESPACE_BROWSER_AUTOMATION=0` e reinicie o aplicativo e a sessão de ferramentas. Os controles visuais e as correções da camada nativa permanecem presentes.

```powershell
npm run build
npm run typecheck
npm run verify:mcp
npm run notices:check
npm run test:electron -- --maxWorkers=1 browser- preview- WebPreviewPanel web-preview a49-preview-grants background-jobs
$env:OXE_BROWSER_PT='1'
$env:OXE_BROWSER_REFERENCE='msedge'
node node_modules/@playwright/test/cli.js test e2e/browser-automation.spec.ts e2e/documentation-preview.spec.ts e2e/preview.spec.ts e2e/browser-preview-restart.spec.ts e2e/browser-frame-navigation.spec.ts --workers=1 --retries=0
$env:OXE_BROWSER_STRESS='1'
$env:OXE_BROWSER_STRESS_CYCLES='250'
node node_modules/@playwright/test/cli.js test e2e/browser-visibility-stress.spec.ts --workers=1 --retries=0
```

## Evidência e limites

Nas 250 repetições do teste X7 no Windows, as 1.000 verificações de visibilidade nativa atingiram o estado esperado. As durações incluem a interação do teste e a consulta de visibilidade. O ensaio ocorreu com outros testes em execução.

| Transição | p95 | Máximo |
|---|---:|---:|
| Abrir Chat | 187 ms | 367 ms |
| Voltar ao Code | 248 ms | 911 ms |
| Abrir modal | 65 ms | 121 ms |
| Fechar modal | 64 ms | 78 ms |

O teste consulta `getVisible()`. A captura da interface e a da página nativa são evidências separadas. Continua pendente verificar cada quadro na composição final do sistema operacional. O volume integral da matriz, o pacote instalado e a atualização nos três sistemas exigem qualificação adicional. O teste de 16 proprietários exercita o coordenador em memória. Os fluxos no Electron usam uma página local e identidades de teste. A escolha da ferramenta por provedores reais e a navegação autenticada permanecem sem comprovação.

## Qualificação local do pacote Windows x64

O ensaio de 18/12/2026 usou a base `b3bc3a816` com as alterações do Browser, Electron 44.12.2 e perfis temporários. A verificação dos fuses aprovou o executável original. O Playwright abriu uma cópia de teste com a inspeção habilitada. O pacote em diretório ainda precisa passar pela instalação e pela atualização.

- Abertura do painel em 561 ms. Em 30 ciclos de quatro abas, o p95 de carga foi 411 ms. A soma dos conjuntos de trabalho variou de 690 MiB até 1.251 MiB, encerrando em 777 MiB. Todos os ciclos retornaram a quatro processos e zero páginas nativas da origem de teste.
- Foram quatro séries completas de 50 pausas. O p95 do clique até o controle de retomada aparecer no DOM variou de 15,5 a 17,5 ms. O teste consulta separadamente o estado pausado e rejeita a referência anterior. A primeira espera por função acessível levou de 634 a 3.806 ms.
- O terminal descartável chamou `inspect` e `waitFor` por MCP, encontrou o botão no iframe e recebeu recusa após o encerramento do acesso. Na primeira execução dessa verificação, o leitor do teste tentou incluir o delimitador final de conteúdo externo no JSON. As duas execuções com a leitura corrigida passaram. O teste direto também cobre Shadow DOM aberto e verifica que o processo auxiliar encerra.
- Na simulação de 100 operações por nível com 1, 4, 8 e 16 clientes, as sessões separadas atenderam 100 por nível. Na mesma aba, foram aceitas 100, 25, 13 e 7. O coordenador recusa a concorrência na aba ocupada. O teste alterna a ordem de chegada e não mede a justiça sob contenção real.

### Visibilidade nativa

Cada execução fez 250 ciclos de quatro transições, incluindo abertura e fechamento de um diálogo sintético. As 2.000 consultas finais encontraram o estado esperado. Os valores são p95 em milissegundos.

| Configuração | Chat desde o pressionamento | Code desde o pressionamento | Chat desde o início do teste do clique | Code desde o início do teste do clique | Abrir diálogo | Restaurar |
|---|---:|---:|---:|---:|---:|---:|
| Contrato original (17 ações) | 65 | 87 | 116 | 140 | 33 | 39 |
| Automação (27 ações) | 55 | 77 | 105 | 134 | 29 | 35 |

A maior espera desde o pressionamento foi de 560 ms com o contrato original e 133 ms com a automação. Os tempos totais incluem a espera de prontidão do Playwright e a consulta. A medição desde o pressionamento usa o evento `pointerdown` do renderer até a confirmação por `getVisible()`. O p95 dessa medição ficou abaixo de 100 ms nas duas direções. O tempo total excedeu essa meta. Os resultados de duas execuções isoladas não estabelecem uma vantagem de desempenho de um modo sobre o outro.

Para repetir os ensaios com a cópia descartável verificada pelo fluxo de desempenho, configure `OXESPACE_PACKAGED_EXECUTABLE` com seu caminho absoluto. Use a configuração de ferramentas em um terminal separado.

```powershell
Remove-Item Env:OXESPACE_BROWSER_AUTOMATION -ErrorAction SilentlyContinue
$env:OXE_BROWSER_CYCLES='30'
$env:OXE_BROWSER_STRESS='1'
node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts browser-preview-performance.spec.ts browser-visibility-stress.spec.ts --workers=1 --retries=0
```
