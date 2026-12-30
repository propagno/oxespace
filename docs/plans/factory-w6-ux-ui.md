# W6 · UX/UI da Factory no OxeChat

**Meta proposta** — atingir 9,5/10 em uma avaliação reproduzível e permitir que a pessoa identifique em até cinco segundos o estado, o responsável e a próxima decisão.

A nota inicial de 7/10 foi uma avaliação qualitativa das telas. Antes de comparar resultados, aplicar a mesma rubrica abaixo à versão atual e à candidata. O 9,5 é uma meta a validar.

## 1. O que a pessoa deve perceber

Na primeira leitura, mostrar objetivo, situação e próximo passo. Na segunda, mostrar quem está trabalhando e por que uma etapa depende de outra. Deixar identificadores, horários completos, limites e histórico detalhado acessíveis sob demanda.

| Situação | Mensagem principal sugerida | Ação ou orientação |
| --- | --- | --- |
| Proposta | Recuperar pedidos offline sem duplicação · plano v2 | Revisar plano, com escopo de escrita e riscos visíveis |
| Sem capacidade | Na fila · aguardando vaga no projeto | Ver fila e limites. Indicar se a espera dispensa intervenção |
| Falha local | 3 de 4 verificações passaram · Arquitetura reprovou a revisão | Ver evidência. Mostrar a causa fornecida e quem pode corrigir |
| Novo candidato | Código atualizado · verificações anteriores perderam validade | Verificar o novo SHA e consultar a prova anterior separadamente |
| CI pendente | 4 de 4 locais · PR aberta · aguardando CI | Acompanhar checks. Manter merge pendente |
| Resultado remoto incerto | Não foi possível confirmar a entrega | Reconciliar se autorizado. Não repetir a publicação |
| Merge confirmado | Integrado em main · SHA do merge | Copiar commit e consultar resultados |

Os textos são exemplos para dados sintéticos. Não inventar causa, responsável, progresso, prazo ou confirmação. Nomear o papel se a pessoa não estiver identificada. Quando o Main não disponibilizar a ação, explicar o próximo passo na sessão coordenadora. Nunca mostrar uma aprovação executável com base em Markdown.

## 2. Composição proposta

### Desktop

| Região | Conteúdo e comportamento |
| --- | --- |
| Cabeçalho | Projeto › Factory, título em uma frase, estado textual, uma ação primária quando houver decisão. Agrupar operações secundárias em menu. Separar cancelamento de ações rotineiras. |
| Contexto | Base, versão, última atualização e fila em uma linha flexível. Mostrar a causa de espera uma só vez. Destacar risco junto à ação. |
| Navegação | Preservar Fluxo, Equipe, Evidências e Atividade. Fila abre uma lista com seleção atual e totais de execuções claramente separados dos totais de tarefas. |
| Fluxo | Reservar 70–76% quando houver espaço. Quatro fases numeradas, com o losango do gate entre Verificar e Entregar. Priorizar a leitura do bloqueio e dos passos que ele impede. |
| Inspector | Começar com 306 px e manter redimensionamento por teclado. No resumo, próxima decisão, responsável e últimos eventos. Na seleção, causa, prova e ação, seguidas de dependências e metadados. |
| Entrega | Distinguir push, PR, CI, revisão, fila e confirmação. Evitar repetir o mesmo motivo no cabeçalho, no cartão e no inspector. |

### Exemplo de primeira leitura em 3/4

```text
Pedidos › Factory                                       Fila de execuções
Recuperar pedidos offline sem duplicação
Bloqueado · Arquitetura reprovou a revisão                 [Ver evidência]
main · v2 · atualizado há 1 min

Fluxo    Equipe    Evidências    Atividade
01 Isolar    02 Construir    03 Verificar        04 Entregar  │ Próxima decisão
                              ✓ Testes                       │ Arquitetura
Worktree ──► Implementação ─┬─✓ Código ────┐                  │ Motivo da reprovação
             Candidato ─────┤ ✓ Segurança ├─◇ 3/4 ─► Espera  │ Prova · tentativa · SHA
                            └─! Arquitetura┘                  │ [Pedir correção]
```

Este esboço ilustra a hierarquia. Derivar conexões do DAG real. A ação de correção depende de autorização. Se apenas o coordenador puder agir, oferecer **Copiar pedido para o Chat** com o contexto da falha e informar que o envio ainda depende da pessoa.

### Largura reduzida e acessibilidade

- Medir o espaço do contêiner após navegação, zoom e redimensionamento. Adotar a lista por fases quando não couberem cartões legíveis. Em 390×844, manter a decisão e o estado à vista, agrupar verificações e entrega em seções expansíveis e abrir detalhes em folha.
- Garantir acesso a todos os nós por Tab, Enter e Espaço. Escape fecha primeiro o detalhe e devolve o foco ao acionador. Outro Escape retorna ao Chat com o rascunho e a rolagem originais.
- Usar ícone, texto e cor para estado. Separar o contorno de foco do indicador de falha. Anunciar apenas mudanças importantes. Eventos recebidos não deslocam foco nem rolagem.
- Preservar Inter, Ramo, tokens Sergipe Atelier, números tabulares e movimento reduzido. Sem animação contínua nas arestas. Usar os componentes de `src/ui` e CSS Modules.

## 3. Ordem de execução

Arquivos de componentes abaixo ficam em `src/components/Factory/`, salvo indicação de caminho completo. Cada etapa termina com uma evidência verificável. As estimativas consideram uma pessoa de frontend e design com o backend disponível.

| ID | Tipo e prioridade | Trabalho e arquivos | Dependência | Esforço estimado | Aceite e verificação |
| --- | --- | --- | --- | --- | --- |
| 1 | Pesquisa · P0 | Registrar percurso atual, cliques, tempos e capturas. Usar `tests/fixtures/factory-preview.mjs` e `docs/factory-preview/README.md` | — | Baixo · 0,5 dia | Preencher a rubrica inicial e guardar capturas comparáveis com os mesmos dados, escala, janela e tema |
| 2 | Design · P0 | Prototipar proposta, 3/4, 4/4 com CI e merge. Definir títulos, espaçamento e comportamento móvel em `docs/factory-preview/` | 1 | Médio · 1 dia | Revisar as quatro telas em desktop e celular. Testar reconhecimento em cinco segundos antes de codificar |
| 3 | Implementação · P0 | Organizar o cabeçalho, a fila e a prioridade das ações em `FactorySurface.tsx`, `FactoryActions.tsx` e `labels.ts` | 2 | Médio · 1 dia | Uma decisão dominante. Nunca promover cancelamento por ser a primeira ação disponível. Testar ordem alterada, revogação e revisão divergente |
| 4 | Implementação · P0 | Refinar fases, cartões, portas e losango em `FactoryRunGraph.tsx`, `levels.ts` e `Factory.module.css` | 2, 3 | Alto · 1,5 dia | Com 1, 4 e 12 verificações, nenhuma conexão atravessa cartão, posições estáveis em mudança de estado e acesso direto do gate à falha. Múltiplas falhas abrem lista filtrada |
| 5 | Implementação · P0 | Reordenar inspector, provas e histórico em `FactoryDetails.tsx`, `FactoryProof.tsx`, `FactoryTask.tsx` e `FactoryActivity.tsx` | 3, 4 | Alto · 1,5 dia | Uma ativação do gate revela falha, autoria disponível, tentativa, SHA e próxima ação. Provas vencidas ficam separadas. Testar troca de SHA e ausência de log |
| 6 | Implementação · P1 | Refinar proposta no Chat e comparação de edições em `FactoryEntry.tsx`, `FactoryTemplate.tsx`, `proposal.ts` e `FactoryDetails.tsx` | 3 | Médio · 1 dia | A pessoa identifica objetivo, escopo e alterações antes de aprovar. Rascunho sobrevive ao conflito. Confirmar retorno à conversa em `e2e/factory-panel.spec.ts` |
| 7 | Implementação · P1 | Ajustar entrega, recuperação e atualização em `FactoryDetails.tsx`, `client.ts` e `FactoryActions.tsx` | 3, 5 | Médio · 1 dia | Zero falso positivo de merge ou repetição de efeito remoto. Mudanças de workspace, perda de eventos e dados incertos cobertos em teste |
| 8 | Implementação · P0 | Revisar largura útil, folha, foco, tradução e contraste em `FactorySurface.tsx`, `Factory.module.css` e `labels.ts` | 4–7 | Médio · 1 dia | Sem corte ou rolagem horizontal da página nas três dimensões. Validar teclado, zoom real de 200%, leitor de tela e redução de movimento |
| 9 | Testes · P0 | Ampliar `tests/unit/factory-ui.test.tsx`, `tests/unit/factory-lifecycle.test.tsx`, `tests/fixtures/factory-preview.mjs` e `e2e/factory-panel.spec.ts` | 8 | Alto · 1 dia | Jornada completa em ambiente controlado, axe, rajadas de 100 mudanças, histórico de 1.000 eventos e ciclos de abertura sem vazamentos |
| 10 | Verificação · P0 | Aplicar roteiro de usabilidade e medir desempenho com a mesma máquina e carga. Registrar em `docs/factory-preview/` | 9 | Alto · 1,5 dia | Pontuar cada dimensão com evidências, corrigir bloqueadores e repetir tarefas afetadas. Separar dados de fixture, serviço local e sessão real |
| 11 | Documentação · P1 | Atualizar `docs/factory-preview/README.md` com antes/depois, pontuação, limitações e reversão | 10 | Baixo · 0,5 dia | Qualquer revisor consegue reproduzir as medições e identificar casos pendentes |

**Estimativa inicial de 11,5 dias úteis**, mais 2 a 3 dias de reserva para ajustes e nova avaliação. Recrutamento, disponibilidade do backend e homologação externa podem ampliar o calendário. P0 bloqueia a validação da experiência. P1 completa a jornada e entra na pontuação.

## 4. Como medir 9,5

Dois revisores avaliam cada item de forma independente. Para cada um dos cinco critérios de uma dimensão, atribuir **2** quando passar em toda a matriz aplicável, **1** quando passar parcialmente e **0** em caso de falha. Um critério sem evidência fica pendente e impede declarar a nota final. Resolver divergências com nova observação. A soma por linha vai de 0 a 10.

| Dimensão | Peso | Cinco critérios observáveis |
| --- | ---: | --- |
| Decisão | 20% | Estado reconhecido em 5 s · responsável identificado · próxima ação compreendida · ausência de permissão explicada · risco compreendido antes de confirmar |
| Hierarquia | 15% | Objetivo legível · uma ação dominante quando necessária · motivo sem repetição · fila com unidade explícita · detalhes técnicos sob demanda |
| Fluxo | 15% | Fases legíveis · controle e código distinguíveis · fan-in sem sobreposição · posições estáveis · falha alcançada em uma ativação |
| Evidência e entrega | 15% | Causa rastreável · job e parecer distintos · SHA e tentativa visíveis · prova antiga separada · merge inequívoco |
| Chat e equipe | 10% | Proposta correta · papéis compreensíveis · alteração comparável · conflito recuperável · retorno sem perda de contexto |
| Acessibilidade | 10% | Teclado completo · foco previsível · contraste AA · nomes e leitura assistida · movimento reduzido |
| Responsividade | 10% | 1440×900 · 1280×800 · 390×844 · zoom 200% · textos longos nos dois idiomas |
| Acabamento | 5% | Tokens coerentes · tipografia e alinhamentos · estados de interação · temas regionais · carregamento, vazio e erro tratados |

**Nota = soma de (nota da dimensão × peso percentual) ÷ 100.** Exigir resultado sem arredondamento de pelo menos 9,5, nenhuma dimensão abaixo de 9 e todos os critérios críticos aprovados. A rubrica é uma convenção proposta para esta entrega, não uma escala padronizada de pesquisa.

### Roteiro com pessoas

Proposta de amostra formativa de oito pessoas, quatro habituadas ao OxeChat e quatro com pouca experiência. Incluir participantes que usam teclado e tecnologia assistiva. Testar os dois idiomas e alternar a ordem dos cenários entre participantes. Usar demandas equivalentes e diferentes na comparação antes/depois para reduzir aprendizagem. Registrar resultados anônimos, sem transcrições privadas.

1. Mostrar a execução bloqueada por cinco segundos. Ocultar a tela e pedir estado, responsável e próxima ação. Meta de pelo menos 7 das 8 pessoas acertando os três pontos.
2. Pedir que localizem a prova reprovada. Meta de pelo menos 7 das 8 em até dez segundos, sem ajuda. Medir separadamente a ativação direta pelo gate.
3. Solicitar revisão de um papel, simular conflito e recuperar o rascunho. Verificar se entendem o novo escopo de aprovação.
4. Pedir correção autorizada ou preparar a solicitação ao coordenador. Trocar o SHA e perguntar qual prova ainda vale.
5. Mostrar PR aberta, CI pendente, resultado incerto e merge confirmado em ordem alternada. Exigir zero confusão entre PR aberta e integração concluída.
6. Fechar e reabrir durante uma execução. Voltar ao Chat e confirmar rascunho, posição de leitura e foco.

Para as seis tarefas, exigir pelo menos 46 de 48 conclusões independentes e nenhuma decisão perigosa. Para leitores de tela, iniciar a medição após o anúncio do contexto e registrar os tempos separadamente. A amostra orienta melhorias e não autoriza extrapolar a nota para toda a base de usuários.

## 5. Validação técnica e limites

- **Matriz** — os nove fixtures canônicos, em PT-BR e EN, Mandacaru claro e escuro, três larguras. Automatizar as 108 combinações. Fazer revisão visual adicional nos outros quatro esquemas regionais nos cenários de falha e entrega.
- **Segurança** — o Main continua dono de ações e recibos. Nenhuma execução fora do workspace, decisão revogada reutilizada, prova de outro SHA aceita ou ação duplicada após timeout. Qualquer ocorrência bloqueia a meta.
- **Continuidade** — não perder foco, rascunho, histórico nem seleção com eventos em rajada. Testar 20 ciclos de abertura e fechamento, sem assinaturas residuais do painel. Separar a assinatura permanente do Chat.
- **Desempenho** — manter a carga lazy e os limites de bundle. Comparar mediana e p95 em 20 medições alternadas por versão, separando abertura fria e quente. Registrar intervalo até o primeiro conteúdo útil, atualização de nó, rajada e retorno ao Chat. Investigar regressões superiores a 10% sem alterar os gates do projeto.
- **Dependências** — o evento atual identifica workspace e execução. Vincular a conversa exata depende de dado autorizado do Main. Solicitar ao backend apenas campos ausentes necessários, como responsável por evento, causa detalhada, comando sanitizado e observação confiável da forge. Até lá, identificar a limitação e manter ações incompletas indisponíveis.
- **Reversão** — manter mudanças por etapa, sem alterar IPC ou persistência na W6. Reverter a etapa visual afetada e repetir a jornada do Chat. Não alterar execuções, autorizações, dados ou baselines.

### Comandos de verificação

Executar em ambiente integrado e isolado, com os arquivos canônicos do backend. Rodar uma suíte pesada por vez, registrar os resultados completos e comparar eventuais falhas com a base.

```sh
npm run verify:native
npm run typecheck
npm run lint
npm run test:electron -- --maxWorkers=1 tests/unit/factory-ui.test.tsx tests/unit/factory-levels.test.ts tests/unit/factory-service-ui.test.tsx tests/unit/factory-lifecycle.test.tsx tests/acceptance/f8/u81-agora.test.tsx
npm run test:electron -- --maxWorkers=1
npm run build
npm run test:e2e
npm run test:visual
npm run test:a11y
npm run bench:ui
node tests/fixtures/factory-preview.mjs
```

O [registro da implementação atual](../factory-preview/README.md) documenta limitações prévias de desempenho e regressão visual. Guardar a próxima série em diretório separado antes de comparar capturas. A nota de UX/UI e a homologação de produção devem ser reportadas separadamente. Nenhuma nota autoriza publicação ou integração.
