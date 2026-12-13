# Maturidade da implementação

## Rubrica definida para esta avaliação

Fixar pesos e quatro critérios antes de calcular a média. Cada posição A–D vale 0 (lacuna demonstrada no requisito), 1 (parcial ou divergente), 2 (estrutura completa no recorte). A avalia presença em caminho produtivo, B integração entre produção e consumo, C preservação entre providers e modos, D tratamento de exceção e reconciliação. Em testabilidade, os correspondentes são isolamento, execução integrada, diversidade de adapters e falhas de replay. Nota = soma × 12,5. NE exclui a linha se o resultado depende de observação não realizada. Os números são juízo de engenharia sobre os mecanismos existentes, sem extrapolação para conformidade, velocidade ou segurança operacional. Cada referência numérica remete ao [registro de evidências](GAP_ANALYSIS.md).

Os pesos privilegiam segurança, ciclo, normalização e durabilidade por afetarem efeitos externos e confiança no histórico. A aparência tem peso menor por poder evoluir sem mudar autoridade. O denominador é a soma dos pesos avaliados.

| Dimensão | Peso | ABCD | Nota | Justificativa |
|---|---|---|---|---|
| Arquitetura | 8 | 2211 | 75 | Adapters e kernel separados. Efeitos laterais e projeção mutável limitam autoridade (006,008,014). |
| Normalização | 8 | 2111 | 62.5 | União comum e reducer, sem cancelamento fiel ACP nem fase final consistente (005,010–012). |
| Independência de providers | 5 | 2111 | 62.5 | Contrato compartilhado e manifestos, ramos e listas por adapter na apresentação (020). |
| Lifecycle management | 9 | 2211 | 75 | Operações e tool-call-machine protegem terminais. Turn e unknown têm lacunas (005–007,017). |
| Visibilidade | 6 | 2110 | 50 | Há filtros e níveis. Faltam política única e garantia transversal de intervenção (016,028). |
| Agrupamento semântico | 4 | 2110 | 50 | Exploração agrupada. Barreiras, ordem e correlação incompletas (018–019). |
| Consistência visual | 4 | 2111 | 62.5 | Cartões comuns, variantes de estado e densidade divergentes (017,024). |
| Design System | 3 | 2111 | 62.5 | Tokens reutilizados com exceções e componente paralelo (024–025). |
| Streaming | 7 | 2211 | 75 | Deltas, lote e feed live integrados. Limites e paridade incompletos (012–013). |
| Performance | 6 | NA | NE | Virtualização presente, sem medições de fluidez ou capacidade para pontuar desempenho (021–022). |
| Persistência | 8 | 2210 | 62.5 | Histórico SQLite e artefatos integrados. Limite destrutivo e ausência de replay integral (001,014). |
| Recuperação | 7 | 2211 | 75 | Assentamento após crash e resume, sem recuperação de cada transição e com risco de recusa (014–015). |
| Segurança | 10 | 2211 | 75 | Política e pedidos no main, filtros locais. Cobertura de saídas e recibos incompleta (002–004). |
| Acessibilidade | 4 | NA | NE | Há semântica e tokens inspecionáveis, sem validação assistiva, foco real ou contraste para nota de resultado (024). |
| Testabilidade | 4 | 2221 | 87.5 | Kernel isolado, adapters e snapshots exercitados, faltam replay v3 e carga. Ver 18 suítes selecionadas. |
| Observabilidade | 3 | 2111 | 62.5 | Inspector e diagnóstico existentes, sequência mutável e auditoria best effort (004,014). |
| Extensibilidade | 2 | 2111 | 62.5 | Tipos e capacidades extensíveis, sem fronteira única para variações e revisão (020,026–028). |
| Manutenibilidade | 2 | 2111 | 62.5 | Separação do kernel, semântica repetida e primitiva sem consumidor identificado (019–020,025). |

**Consolidado 67,9/100**. Soma ponderada 6112.5 dividida por 90. Cobertura de 16/18 dimensões e 90/100 de peso. A inclusão posterior de desempenho e acessibilidade exige os ensaios de [validação](TEST_STRATEGY.md). Não converter NE em zero ou em aprovação. A nota não compensa um bloqueio P0.
