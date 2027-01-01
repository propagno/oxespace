# Factory no Chat · Reservas de estoque

31/12/2026 · branch integration/studio-factory-1632 · ponto de partida a6822e7d7.

## Resultado da execução autenticada

Um coordenador Codex no OXESpace criou o plano pelo MCP, em repositório local sem remoto e perfil de teste isolado. O cenário cadastrou apenas o projeto do Chat, confirmou a ausência de vínculo Code, habilitou Delegation e forneceu o plano ao coordenador. A automação revisou a proposta recebida, simulou a decisão humana no painel, fechou o painel e solicitou start pela conversa. As aprovações de comandos foram restritas ao preparo e commit de stock.ts no checkout isolado.

A aplicação é uma CLI TypeScript sobre SQLite. O cenário forneceu contrato, CLI, manifesto e teste de aceitação. O agente de implementação escreveu stock.ts. Dois agentes Codex separados revisaram código e arquitetura. A execução durou 12,6 min e terminou na revisão 36, com três tarefas concluídas em uma tentativa cada. O projeto original continuou no commit inicial.

| Dado | Valor |
|---|---|
| Base do repositório descartável | 96a7fbb5bd96be814423f9f9f3bd49bfc2934eb5 |
| Candidato do aplicativo | 5cc503271eb95f42aef3970f2861bc2b4259ddce |
| Gate interno | 3/3, diff sem erros, parecer de código e parecer de arquitetura |
| Estado final | awaiting_merge, PUSH_REQUIRED. Nenhum push, PR, merge ou deploy. |

O teste de aceitação rodou fora do gate. O cenário extraiu os cinco arquivos pelos blobs do SHA candidato, sem conversão de finais de linha, e exigiu aprovação dos testes antes de aceitar o relatório do autor. Validou saldo inicial de três unidades, campos inválidos, cancelamento, confirmação, idempotência, conflito de chave, repetição de falhas e reabertura do banco em processos separados. Quatro requisições simultâneas com a mesma chave descontaram o estoque uma vez. Entre seis concorrentes pela última unidade, houve um sucesso e cinco recusas por saldo insuficiente.

Uma verificação independente de rollback injetou uma falha SQLite antes de gravar o recibo. O estoque permaneceu intacto e nenhuma reserva ou recibo parcial sobreviveu. Após remover a falha, a mesma chave foi aceita e a repetição manteve um único recibo. A verificação de integridade do banco passou.

## Problemas e melhorias

| Observação | Mudança e cobertura |
|---|---|
| O primeiro cenário enviou um SHA de exemplo. A Factory bloqueou em BASE_CHANGED na revisão 7, antes do primeiro worker. | O teste fixa e confere a base real antes da proposta. A segunda execução autenticada passou. Para novas sessões, recommendations retorna a base local quando observável e validate recusa a divergência antes da aprovação. A verificação no início continua obrigatória. |
| Uma pasta sem autorização podia gastar a tentativa de npm test antes do lançamento e resultar em CHECK_INTERRUPTED na retomada. | O motor pausa, limpa a reserva de job e conserva o orçamento. O teste reproduziu a falha antes da correção e validou a retomada. |
| Faltavam distinção entre pasta não registrada e falta de acesso e nova conferência após confirmação. | JOB_SCOPE_REQUIRED e JOB_ACCESS_REQUIRED têm instruções em português e inglês. O Main verifica novamente o destino e os limites de acesso antes do processo. A regressão revoga o acesso durante a confirmação e exige zero jobs lançados. |
| Perder a identidade durante uma leitura assíncrona podia gerar um motivo genérico. | A sessão perdida indica AUTHORITY_REQUIRED. Se a origem continua viva, a negativa específica é preservada. Nenhum acesso adicional é concedido. |
| O detalhe da verificação deixava o comando escondido e o cenário herdou um ID ambíguo. | O painel explica a diferença entre git diff --check e npm test. O recibo original preserva o ID reconnect. Próximas execuções do cenário usam diff. |
| O Git archive local converteu finais de linha. | O artefato de entrega foi conferido arquivo por arquivo com a cópia dos blobs usados para testar a aplicação. |

## Verificação posterior às correções

Passaram typecheck, lint (321 avisos, zero erros), verificação de contratos MCP e build com orçamento de bundle. Os sete E2E de Factory e proteção IPC passaram. A seleção de testes Electron da Factory e glossário passou em 70/70 casos de 15 arquivos. As suítes completas do produto não foram executadas nesta rodada.

Durante a execução autenticada, quatro testes de integração locais falharam sob pressão de memória. A rodada isolada de 17 testes passou sem aumento dos prazos, incluindo os quatro casos. A causa de todas as falhas transitórias não ficou demonstrada. O cenário pago não foi repetido após as mudanças no produto.

## Reprodução no OXESpace

Os caminhos de referência são e2e/factory-reservations.spec.ts, e2e/helpers/factory-reservations.ts e tests/fixtures/factory-reservations/. O diretório de fixtures contém a entrada do exercício. stock.ts é produzido durante a execução.

A rodada ao vivo usou o build de a6822e7d7. As mudanças de produto posteriores foram verificadas separadamente. A execução não certifica composição autônoma livre do plano, outros provedores, npm test autorizado na sessão paga ou integração remota. O teste do BackgroundManager usa Git e processo de teste reais com aprovação controlada.

O comando abaixo consome a conta Codex autenticada. Exige autorização de consumo, build atualizado, Git, Node compatível e ambiente de teste isolado. A execução usa um coordenador e até seis sessões de trabalho se houver correção. Evite builds e outras suítes em paralelo.

~~~powershell
$env:OXE_FACTORY_LIVE = 'codex'
$env:OXE_FACTORY_RESERVATIONS = '1'
try { npm run test:e2e -- e2e/factory-reservations.spec.ts }
finally { Remove-Item Env:OXE_FACTORY_LIVE, Env:OXE_FACTORY_RESERVATIONS }
~~~

O cenário imprime o diretório temporário do artefato. Confirme o SHA e o estado final no receipt.json. A pasta de teste do Electron é descartável. A execução não precisa de um repositório remoto.
