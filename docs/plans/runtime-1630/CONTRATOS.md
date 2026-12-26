# Execução local e retomada · 1.6.30

Escopo deste incremento sobre v1.6.29. A validação local usa bancos e provedores de teste. Ficam fora da entrega a ativação de serviços remotos, a publicação e qualquer alteração de privilégios.

## Identidade e autorização

| Origem | Identificador | Evidência para ação | Quando perde validade |
|---|---|---|---|
| Chat | Conversa, provider, conta, perfil, workspace, projeto, raiz e geração da conversa | A conexão precisa manter o mesmo proprietário. A preparação, a conexão pendente e o adaptador impedem outro escritor do mesmo provider e sessão. | Mudança do proprietário ou substituição do adaptador |
| Retomada | UUID nativo no diretório escolhido, ou ID explícito da conversa salva | Uma única correspondência no diretório. Havendo duas, o usuário escolhe a conversa salva. Para importar é preciso resolver o provider e ler seu histórico. | Outra raiz, conflito ou mudança de provider na importação |
| Code | Tipo pane e ID do painel, com execução e geração próprias | Registro em memória ou vínculo protegido confirmado pelo daemon. Resultado da consulta só revoga execuções já existentes no início dela. | Encerramento, substituição ou ausência na lista do daemon |
| Delegação | Tarefa, operação, tentativa, conversa, sessão e execução | O ID e a geração do registro devem coincidir com o retorno do host. O número da tentativa vem do banco. Uma reinicialização pode reiniciar a geração do processo. | Cancelamento, encerramento da operação, troca de execução ou reinício |
| Observação | Relato do comando com PID e hora de início | Uma amostra completa e recente de um único grupo da conversa pode corroborar a presença do PID. Nunca autoriza ações. | Dois períodos de coleta, relógio futuro, grupo ambíguo ou coleta incompleta |

O PID do relato não prova que se trata da mesma instância do processo. A amostra atual não fornece o instante de criação de cada filho, nem identidade de máquina remota. Não derivar posse pela coincidência de números ou nomes. No Chat, o UUID é comparado sem distinguir caixa. IDs opacos dos providers continuam sensíveis a caixa. A proteção de escritor cobre as conversas do mesmo orquestrador. Não estabelece exclusividade entre instalações.

## Persistência e interrupções

- [Migração 052](../../../electron/main/db/migrations/052_coordination_workflow.sql) conserva a chave da solicitação por origem, o hash de conteúdo, o destino e os recibos por estágio. A criação continua usando a checagem de equivalência existente. Os resultados têm revisão própria.
- [Migração 057](../../../electron/main/db/migrations/057_delegation_continuity.sql) já distingue tarefa, operação e geração. A nova reserva lê a maior geração de abertura e retomada da tarefa e também considera o vínculo legado. Salva estado e tentativa na mesma transação antes de chamar o provider. Repetir uma tentativa falha exige um número novo, mesmo sem sessão criada. O checkout de Git mantém seu ciclo próprio.
- A confirmação do host identifica uma partida ou retomada. A conclusão do trabalho continua dependente do relatório da execução ativa. O recibo do provider e o vínculo passam por etapas distintas de confirmação porque o coordenador pode depender de trabalho assíncrono. Na queda entre as duas etapas, preservar o vínculo e registrar o resultado como incerto. A aplicação não pode garantir execução única de um efeito remoto.
- Na inicialização, o serviço classifica tentativas inconclusivas como incertas. Uma resposta tardia não substitui o estado final da operação. Eventos tardios registram a operação e seu número sem incluir o prompt, o token ou a saída do processo. O envio de uma mensagem ao agente não deve redirecioná-la para uma execução substituta.
- Nenhuma migração nova. O diário mantém a política atual de remoção em cascata com a tarefa e a consulta de detalhes das 50 operações mais recentes. A consulta de reserva usa a chave primária. Não há novo índice global ou cópia de histórico. Reverter o código mantém os registros legíveis, mas remove as proteções novas. Evitar downgrade com tarefas em andamento.

## Fork e histórico extenso

Usar o pedido de metadados com excludeTurns no fork persistente do Codex. Conferência local do contrato pela CLI 0.177.1, sem inferência. A ordem é criar a sessão nativa, ler o histórico validando UUID e raiz, conferir o pai e a inexistência de outro vínculo, e então criar a conversa no OXESpace. Uma resposta excedente com UUID conhecido orienta a recuperar a sessão com /resume. Se o provedor não devolveu ID utilizável, procurar no seletor de retomada antes de pedir outro fork. Não tentar criar outra sessão automaticamente.

O leitor prefere o arquivo local. Sem ele, pede metadados e lê um turno por vez, do mais recente ao mais antigo. O limite de transporte do leitor permanece em 1 MiB por mensagem. Um turno maior ainda pode excedê-lo. A projeção conserva mensagens públicas em ordem cronológica e sinaliza o recorte em até 50 páginas, 8 segundos de paginação ou ao alcançar o orçamento de eventos e bytes. No caso de protocolo sem paginação, o caminho antigo só é consultado quando o método está indisponível na primeira chamada. O arquivo local tem cursor de histórico. Para a projeção limitada por RPC ainda não há paginação anterior interativa.

## Timeline no modo normal

| Estado | Português | English | Interação esperada |
|---|---|---|---|
| Execução | Em andamento | Running | Manter o controle de interrupção da execução no compositor |
| Espera por decisão | Ir ao pedido | Go to request | Foco no pedido do agente com o teclado |
| Erro durante o turno | Código de saída | Exit code | Respeitar a preferência de expansão automática |
| Fim do turno | Concluído com avisos | Finished with warnings | Manter contagem de falhas e código de saída. Recolher detalhes abertos automaticamente e respeitar a escolha manual enquanto a linha estiver montada |
| Segundo plano | Mostrar tarefas em segundo plano | Show background work | Distinguir tarefa que ainda roda da resposta concluída |
| Resultado incerto | Continuar ou dispensar | Continue or dismiss | A decisão é explícita. Continuar envia uma instrução de verificação ao agente. Verificar turno consulta somente metadados quando o provedor permite |

## Evidência e limites

Os testes em [thread-manager](../../../tests/integration/thread-manager.test.ts), [registro](../../../tests/acceptance/oxe447/a3-execution-registry-reconcile.test.ts), [delegação](../../../tests/integration/delegation.test.ts), [host](../../../tests/integration/delegation-hosts.test.ts) e [repositório](../../../tests/integration/delegation-repository.test.ts) cobrem conflitos e respostas tardias. [Painel](../../../tests/unit/resource-headroom.test.tsx) exercita a inscrição do coletor com relógio simulado. [Amostras](../../../tests/unit/diagnostics/resource-sample.test.ts) cobre condições de descarte.

Ainda é preciso validar o custo do conjunto no aplicativo empacotado, interrupção durante escrita com processo real, recuperação com providers reais, troca de conta, eventos atrasados da mesma sessão e mesma execução em turnos diferentes, retomada entre máquinas e paridade entre plataformas. O registro de origem de mensagens permanece independente da confirmação de entrega do lote de notas de revisão.

## Verificação explícita após interrupção

O botão Verificar turno exige a referência de ocorrência, composta por geração, turno, agente, identificador da ferramenta e tentativa. O processo principal checa a correspondência única no último turno reconhecido. O leitor passivo confere a sessão e o diretório e consulta apenas metadados. O estado do turno não confirma os efeitos individuais de um comando. Sem evidência, o aviso continua disponível.

A nova variante de thread.observe com referência não chama a reconciliação, não grava histórico e não envia pedidos. Duas consultas da mesma ocorrência compartilham a resposta pendente. Trocas de conta, sessão, tentativa ou turno invalidam evidência tardia. O caminho sem referência conserva o contrato anterior de reconciliação automática. Continuar envia um pedido explícito de verificação ao agente. Dispensar trata apenas o aviso.

## Fila e revisão de Changes

A fila grava a entrada e a operação na mesma transação antes de chamar o adaptador. Uma fila local aguarda o início do turno. Uma fila nativa passa por `sending` e só recebe o identificador devolvido pela conexão que aceitou o pedido. Se a conexão mudar ou uma recuperação invalidar a reserva, a resposta tardia não autoriza outro envio. Quando a gravação do recibo falha, a reserva permanece bloqueada até a reconciliação na inicialização.

O painel de alterações por local agrupa as notas por raiz e arquivo. A prévia identifica a conversa e o provedor. A confirmação verifica novamente as âncoras, reserva as revisões e envia ao destinatário da prévia. Os trechos de código citados não expandem menções de contexto. A inclusão de texto num rascunho não confirma a entrega.

A ponte `thread.sendReview` usa o canal de envio existente, sem marcador de comando digitado ou anexos. O processo principal verifica a identidade da conversa antes da reserva e após preparar o turno. A chave `review:<uuid>` identifica a operação. Uma consulta `checkOnly` procura a operação, o turno e a mensagem inicial exata. Nenhuma consulta cria turno. Um recibo confirma que o adaptador aceitou o pedido. A execução das correções requer evidência própria.

Quando a resposta se perde, a interface preserva o lote enquanto a persistência local de comentários estiver disponível. Consultar novamente não reenvia o conteúdo. Uma revisão substituída durante a entrega não herda o recibo anterior. A ausência do histórico original pode impedir a confirmação. O mecanismo não garante efeito remoto único nem coordenação entre instâncias independentes.
