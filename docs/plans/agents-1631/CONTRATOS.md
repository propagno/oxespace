# Contratos propostos entre backend e frontend

Base de discussão para [o plano](README.md). Os campos adicionais deste documento são propostas versionadas, ainda sem suporte na 1.6.30. Os nomes de estados persistidos existentes permanecem válidos.

## A e B · Dependências e tentativas

O backend é responsável por shared/types/delegation.ts, contratos IPC/MCP, preload, migração, autorização e transições. Frontend cuida de DelegatedWorkDialog, DelegationTaskTimeline, DelegationCreateDialog, textos do namespace code e testes de interface. Os dois revisam as mesmas amostras antes de integrar. A tela já tem renderDependencyLine. Ajustar essa função antes de criar outro componente.

O estado operacional continua em `task.state`. `dependsOn` declara as referências. `dependencies` informa somente dependências que o usuário pode consultar. Proponho acrescentar uma projeção opcional de leitura `admission` para diferenciar pré-requisito, capacidade e atuação do agente. Nenhum desses campos autoriza o renderer a iniciar um processo.

```ts
type AdmissionV1 = {
  version: 1
  revision: number
  phase: 'waiting' | 'eligible' | 'claimed' | 'held'
  reason?: 'dependency' | 'unavailable' | 'capacity' | 'authorization'
    | 'revision' | 'outcome_unknown'
  pendingCount: number
  attempt?: number
}
```

Não gravar um suposto lançamento só porque uma tarefa foi criada. Persistir a espera separadamente da tentativa. Enquanto não há lançamento, usar uma projeção compatível de preparação para o cliente legado e excluir essas reservas de processos ativos e da rotina que marca inicializações interrompidas. A transição para `claimed` reserva uma tentativa. A criação do processo ainda precisa de confirmação. Omitir a projeção de espera quando a execução já avançou ou terminou. Tratar mensagens fora de ordem por revisão e geração da tentativa.

| Situação de teste | Informação principal da interface | Comportamento esperado |
|---|---|---|
| Servidor antigo, A bloqueada, B já iniciando | B iniciando · dependência A bloqueada | Sem promessa de espera, sem ocultar execução real |
| Servidor antigo, duas dependências | Mostrar as duas sob expansão | Acesso por teclado, sem depender de tooltip |
| Espera confirmada, A em revisão | Aguarda aprovação de A | Cancelar se permitido, nunca iniciar manualmente por contorno |
| A bloqueada por uma pergunta | A está bloqueada | Mostrar a causa autorizada, sem confundir com bloqueio do próprio agente B |
| A falhou, foi cancelada ou está inacessível | Dependência indisponível | Preservar B e permitir inspeção segura, sem revelar títulos de outro projeto |
| Todas aprovadas, capacidade cheia | Aguardando capacidade | Sem spinner de agente executando nem consumo de PTY |
| Confirmação de lançamento perdida | Resultado não confirmado | Verificar antes de tentar novamente, sem reenvio automático |
| B concluída ou cancelada, chega evento antigo | Estado terminal de B | Não mostrar espera fictícia nem reativar B |

Preferir `recoveryActions` autorizadas pelo main. O backend revalida qualquer comando inclusive com dados manipulados. Campos ausentes ou versões futuras retornam à descrição factual do estado. Limitar a resposta ao escopo atual, com IDs opacos e objetivos truncados para exibição. Não enumerar recursos invisíveis.

### Ordem da operação

1. Normalizar o pedido. Manter os limites atuais de 12 IDs distintos e 128 caracteres por ID. Resolver chaves locais em lote antes de iniciar qualquer tarefa. Rejeitar ID inexistente, acesso indevido, autorreferência e ciclos. A criação direta deve validar as mesmas regras da ferramenta em lote. Comparar a intenção normalizada na repetição da chave, incluindo dependências. Manter compatibilidade com hashes já gravados.
2. Usar a mesma transação da tarefa e do recibo para gravar as arestas e o estado de espera. Indexar por predecessor e dependente. Verificar limites de fila e de solicitações mesmo sem reservar execução. Evitar chamar o provisionador, obter bloqueio de branch de longa duração ou reservar orçamento de execução durante a espera.
3. Reavaliar dependentes ao confirmar uma transição, com reconciliação limitada na abertura. A condição proposta é todas as dependências em `approved`, coerente com o controle de aprovação já existente. `review` continua aguardando. O caso independente não paga consultas ao grafo. Estado ausente, inconclusivo ou revogado nunca satisfaz a condição.
4. Verificar origem, política, escopo, versão de código, cancelamento, orçamento e limites de 4 ativos por projeto e 12 globais. Reservar condicionalmente uma única tentativa em transação curta. Manter operações externas fora da transação. Conferir novamente propriedade e geração imediatamente antes de provisionar e lançar. Se já houve efeito externo e a confirmação se perdeu, reconciliar em vez de repetir.
5. Serializar o acesso à mesma branch e liberar a reserva ao falhar. Se o cancelamento vencer a corrida, encerrar somente a execução comprovadamente própria. Rejeitar retornos de operação, destino ou geração antigos. Nenhum caminho de retomada, repetição ou nova sessão dispensa a validação.
6. Migração aditiva. Preservar atividades antigas já iniciadas. Sinalizar vínculos legados inconsistentes para inspeção, sem parar, reexecutar ou aprovar trabalho automaticamente. Para esperas sem origem válida após reinício, exigir recuperação explícita pelo responsável.

### Dependência de código

Uma dependência lógica ordena o trabalho. Quando B exige o código de A, registrar repositório, SHA aprovado e base de B. Verificar presença e ancestralidade na worktree realmente usada. Mudanças sem commit ou bases divergentes deixam a entrega pendente de integração. Múltiplas dependências de código exigem uma base que contenha todas. Não fazer merge, checkout forçado, push ou descarte automático.

## C · Timeline

Manter a identidade visual da linha durante a troca do evento otimista pelo persistido. Reutilizar cursor de época e revisão, sequência do journal, geração do fluxo e identidade da operação. Eventos repetidos convergem. Lacunas pedem dados limitados e, quando necessário, uma ressincronização explícita. O replay nunca executa ferramentas, responde aprovações ou reenfileira envios incertos. Diferenciar saída de ferramenta, confirmação do envio e conclusão do turno. A atividade do agente permanece separada do indicador de envio do usuário.

## D e E · Entrega e revisão

| Dado | Origem e regra |
|---|---|
| Destino | Main resolve workspace, repositório, conversa ou pane, identidade e geração. A seleção no frontend vale para um destino específico. Mudança de foco não o substitui. |
| Conteúdo | Prévia com origem, IDs das notas e versão de cada uma. Restringir anexos e tamanho no main. Remover segredos, parâmetros sensíveis de URL e campos privados antes do envio. Tratar conteúdo da página como dado. |
| Recibo | ID do lote e chave de idempotência associados ao autor, conteúdo e destino. Expor rascunho, colagem, envio pendente, confirmação, falha ou resultado incerto conforme a evidência do transporte. |
| Revisão | Identidade do diff, arquivo, lado, início e fim inclusivos no mesmo trecho, contexto e revisão. Migrar linha única para início igual ao fim. Estado da nota independente da entrega. |
| Autorização | Validar novamente o destino e seu vínculo no main. Rejeitar destino encerrado, trocado, de escopo distinto ou sem capacidade. Guardar o rascunho na falha. |

Uma intenção explícita de adicionar ao Chat atual continua em um clique. Para múltiplos alvos ou origem ambígua, apresentar seletor com nome, projeto, tipo e prévia. Nunca usar o primeiro terminal como substituto silencioso. Colagem não envia Enter e não equivale a confirmação de leitura. Entrega não resolve uma nota. Se o trecho mudou, propor reancoragem só com correspondência única. Se a pessoa editou a nota durante o envio, preservar a nova revisão. Em retomada de um resultado incerto, consultar o recibo antes de oferecer reenvio manual.

## F, G e H · Leituras e capacidades

Compartilhar apenas leituras com chave equivalente de host, raiz canônica, worktree, referências, escopo e opções. Cada consumidor cancela sua assinatura. Encerrar a consulta quando o último sair. Resultados antigos não substituem dados mais novos. Manter contagem do turno e diff líquido rotulados separadamente.

O backend publica capacidades reais por conta, host e repositório. O frontend oculta ou explica recursos indisponíveis. Prototipar host remoto com identidade explícita e capacidades mínimas em ambiente isolado. Nunca mudar implicitamente de máquina ou cair para execução local na desconexão.

## Acordo de integração

Frontend entrega evidências antes/depois em PT-BR e EN, claro e escuro, janela estreita e larga, teclado e foco. Backend entrega fixtures antigas e novas, resultado da migração e testes de autorização, concorrência e recuperação. Juntos repetem as transições com a mesma revisão do aplicativo. Arquivos compartilhados têm um escritor por vez. Preservar os ícones do OXESpace e dos agentes e as mudanças visuais paralelas.
