# Ciclos de execução e reconciliação

## Base observada

Em electron/main/services/conversation, thread-event-envelope.ts:5–38 protege operações terminais por ranking, separa entrega e trata unknown como terminal. kernel/tool-call-machine.ts:10–23 permite resolver unknown e impede running tardio. kernel/event-reducer.ts:84–155 usa último turno, procura requests e failures por ID, transforma tools abertas em unknown e deriva estado de arquivos do terminal do turno nessa etapa. Não prova o efeito no disco. shared/types/thread.ts:166–223,609–645 distingue decisão observada e efeito, mas delta não tem offset, completed não traz turnId, passos só têm três estados e não há entidade artifact. O risco de atribuição errada exige callback tardio que passe pelas guardas. Ver [arquitetura](CURRENT_ARCHITECTURE.md).

## Contrato proposto

- LC-01. Serializar por thread no main. Conferir dono, geração e sequência antes de qualquer efeito, inclusive custo e diretório. Ordem de commit decide concorrência local. Timestamp só informa. Identidade inclui workspace, thread e sessão além das chaves abaixo. Não anexar órfão ao último turno.
- LC-02. Pending admite fila ou início direto quando há prova. De todo estado ativo de execução aceitar Failed, Cancelled, Interrupted, TimedOut ou Unknown conforme evidência. CancelRequested é intenção sobreposta e não terminal. Se sucesso confirmado vencer, registrar cancelamento tardio sem apagar sucesso. Se cancelamento confirmado vencer, registrar conflito posterior e reconciliar efeitos externos em operação separada. Timeout local sem garantia de parada gera Unknown e alerta. Queda põe sessão em reconnecting, congela ações inválidas, mantém parciais e não implica cancelamento.
- LC-03. Terminal confirmado é absorvente. Unknown só aceita desfecho autoritativo do mesmo dono. Repetição idêntica não muda revisão. Enriquecimento tardio de custo/diff é uma anotação vinculada. Retry cria tentativa filha com novo ID, preserva a anterior e expõe falha definitiva quando esgotado. Sem sequência recuperável, lacuna continua declarada. Loading depende de entidade ativa com dono vivo, não de texto.
- LC-04. Pedido pendente sempre localizado e visível. Na reconexão validar validade, escopo e geração no runtime antes de responder. Submitting sem ACK fica em verificação, sem reenvio automático. Se perdeu autoridade, resolver como Interrupted por perda de conexão e oferecer nova solicitação quando suportada. Um pedido de tarefa pode continuar após o turno. Pergunta segue a máquina de aprovação com Answered no lugar de Granted. Nunca persistir resposta secreta.
- LC-05. Reabrir snapshot no watermark, aplicar cauda contígua, consultar sessão se suportado e comparar entidades. Sem sessão, assentar ativos sem prova em Unknown ou Interrupted conforme evidência. Nunca executar efeitos durante replay. A operação de retomada só fecha após confirmação. Não retroceder sessão ao receber snapshot antigo.

```mermaid
stateDiagram-v2
    [*] --> Active
    Active --> CancelRequested
    Active --> Unknown
    CancelRequested --> Unknown
    Active --> Terminal
    CancelRequested --> Terminal
    Unknown --> Terminal: confirmação correlacionada
    Terminal --> [*]
```

Os diagramas especializam o caminho normal. LC-02 e LC-03 acrescentam as saídas comuns aos nós ativos. Para pedido aplicam-se apenas as saídas do diagrama e Interrupted de LC-04. Estados intermediários ausentes no protocolo podem ser saltados com evidência de resultado, sem inventar transições no histórico.

## Turn

Chave local `operationId + turnId`. Aceite vincula ID nativo. Mensagem final é candidata. Só terminal autorizado pelo protocolo confirma. Espera por tarefas destacadas não bloqueia pai.

```mermaid
stateDiagram-v2
    [*] --> Queued
    Queued --> Running
    Running --> Waiting
    Waiting --> Running
    Running --> AwaitingApproval
    AwaitingApproval --> Running
    Running --> Retrying
    Retrying --> Running
    Running --> Completed
```

## AssistantMessage

Chave local `turnId + messageId`. Delta por offset, snapshot substitui revisão anterior. Finalização da fala não termina o turno. Preservar parcial interrompido.

```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> Streaming
    Streaming --> Completed
    Pending --> Completed
```

## ToolCall

Chave local `agentId + toolCallId + attempt`. Decisão positiva libera fila. Negativa cancela sem executar. Ausência de resultado no fim vira Unknown.

```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> AwaitingApproval
    AwaitingApproval --> Queued
    Pending --> Queued
    Queued --> Running
    Running --> Streaming
    Streaming --> Completed
    Running --> Completed
```

## TerminalCommand

Chave local `toolCallId + processId`. Input apenas com canal conhecido. Background muda dono explicitamente. Código não zero falha salvo contrato declarado. EOF isolado não conclui.

```mermaid
stateDiagram-v2
    [*] --> Queued
    Queued --> Running
    Running --> Waiting
    Waiting --> Running
    Running --> Streaming
    Streaming --> Waiting
    Streaming --> Completed
    Running --> Completed
```

## FileOperation

Chave local `itemId + changeId`. Exigir resultado de aplicação, separar observação do diff e autoria. Renomear conserva origem e destino. Divergência fica Unknown.

```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> AwaitingApproval
    AwaitingApproval --> Running
    Pending --> Running
    Running --> Verifying
    Verifying --> Completed
```

## Subagent

Chave local `agentId + generation`. Vincular pai e tarefa. Filho independente sobrevive ao turno só com dono identificado. Sem sinal não significa falha.

```mermaid
stateDiagram-v2
    [*] --> Queued
    Queued --> Running
    Running --> Waiting
    Waiting --> Running
    Running --> Blocked
    Blocked --> Running
    Running --> Completed
```

## Approval

Chave local `requestId + generation`. Voltar apenas após recusa de transporte comprovadamente sem efeito e pedido válido. Expiração pelo main. Grant não significa execução.

```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> AwaitingApproval
    AwaitingApproval --> Submitting
    Submitting --> Granted
    Submitting --> Denied
    Submitting --> AwaitingApproval
    AwaitingApproval --> Expired
    AwaitingApproval --> Cancelled
```

## Plan

Chave local `planId + revision`. Cada tarefa mantém ID e conclusão própria, inclusive Skipped ou Failed explícito. Edição cria revisão. Executar gera outro turno.

```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> Running
    Running --> Blocked
    Blocked --> Running
    Running --> Completed
```

## Artifact

Chave local `artifactId + revision`. Ready exige referência válida. Preview segue MIME permitido. Recusa volta em nova revisão, nunca executa conteúdo.

```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> Streaming
    Streaming --> Ready
    Pending --> Ready
    Ready --> AwaitingApproval
    AwaitingApproval --> Completed
    Ready --> Completed
```
