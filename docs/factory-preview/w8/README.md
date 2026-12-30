# Factory e refinamento do OxeChat

Em 30/12/2026, a frente Factory verificou a compatibilidade de `feat/factory-frontend` em `5a8cd428b` com uma cópia de `ui/redesign-next` em `ba8094bb8` incluindo as alterações locais de src e shared observadas durante o teste. A referência foi a W2 da frente de refinamento. Falta confirmação direta da frente sobre a base definitiva.

## Encaixe

- Conversas mantém a Central de sessões. Agentes recebe o botão Factory antes de AgentStudioRail. O import fica junto ao de AgentStudioRail para preservar o import de ThreadWorkCenter.
- O acionador lateral segue ThreadWorkCenter em dimensões, peso e espaçamento. Chat e Trabalho delegado preservam a densidade do contexto. Os três usam Button e abrem Dialog sob demanda. Esc retorna ao acionador atual, inclusive quando uma proposta troca o botão.
- O painel usa o tema da aplicação. Os catálogos de thread em inglês e português recebem as chaves factory. Não há nova vista global.

## Pacote local

O arquivo `dist/factory-w8/factory.patch` contém 28 arquivos de produto e testes. SHA-256 `64FF43CF4B60DC681FDBF6A53880B86E6AE6398AD20C6121FDEC2112BEF0EBCC`. Não inclui a ponte, os tipos nem as fixtures canônicas do backend. Conferir com `git apply --check --whitespace=error <caminho-do-patch>` na cópia de destino antes de combinar as frentes. Se a base mudar, conferir os três pontos de entrada e os dois catálogos novamente.

## Evidências em ambiente isolado

O teste usou cópias dos tipos e das fixtures da frente backend. O patch passou na verificação de aplicação. O comando abaixo passou em 34 testes nos três arquivos, incluindo a restauração de foco e a regressão dos seletores do Chat.

```sh
npm run test:electron -- --maxWorkers=1 tests/unit/factory-ui.test.tsx tests/unit/factory-levels.test.ts tests/acceptance/f8/u81-agora.test.tsx
node tests/fixtures/factory-preview.mjs
```

O segundo comando grava na pasta w7 da cópia de teste. As capturas abaixo são dessa execução com dados sintéticos. O axe não encontrou violações nas regras WCAG 2.0 e 2.1 A/AA executadas no diálogo. O grafo manteve as posições com 1, 4 e 12 verificações. [Medições](preview.log.txt).

- [Falha em português, claro, 1440 × 900](failedGate-1440-pt-BR-light.png)
- [CI pendente em inglês, escuro, 1280 × 800](ciPending-1280-en-dark.png)
- [Falha em português, escuro, 390 × 844](failedGate-390-pt-BR-dark.png)
- [Merge confirmado em inglês, claro, 1440 × 900](merged-1440-en-light.png)

Essas imagens cobrem o painel isolado. A revisão visual da barra lateral no app completo, a execução real com o Main e as suítes gerais de contribuição permanecem fora desta rodada. Nenhuma alteração foi aplicada à frente de refinamento.
