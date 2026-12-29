# Como verificar as entregas

[Plano](README.md) · [Contratos](CONTRATOS.md) · [Tarefas](tarefas.csv)

Os cenários abaixo são critérios futuros. Os únicos resultados anteriores descritos aqui são as duas falhas de dependência, o controle e os 72 testes já executados na auditoria da 1.6.30. Qualificar cada versão integrada novamente. Não comparar execuções feitas com volumes, máquinas ou cargas distintas.

## Matriz de regressão

| Grupo | Exercício | Condição de aprovação |
|---|---|---|
| A. Ordem | A → B, A + C → B, diamante, tarefas independentes, chaves fora de ordem e dependência cruzando escopo. Repetir com terminal e Chat. | Antes da última aprovação, zero provisionamento e zero lançamento de B. Após liberação válida, uma única tentativa ativa. Independentes seguem. Referência inválida não revela o destino. |
| A. Código | Criar duas worktrees. Aprovar uma tarefa sem commit, com SHA ausente, depois com SHA alcançável. | Impedir uso de código inexistente. Nenhuma alteração silenciosa da base ou da worktree. |
| B. Continuidade | Cancelar na fila e durante a partida. Matar apenas o processo de teste antes e depois do recibo. Simular PID reutilizado, mudança de dono e evento tardio. | Tarefa cancelada não volta. Resultado incerto não gera repetição. Não encerrar processo alheio. Reabrir duas vezes sem novos filhos. |
| B. Capacidade | Esgotar slots globais e do projeto. Alternar filas e falhas. Fechar com 16 terminais do perfil de teste. | Limites preservados. Espera sem processos. Nenhuma sessão órfã. Aplicar critérios de encerramento vigentes e publicar todos os tempos, incluindo outliers. |
| C. Histórico | Gerar conversas sintéticas pequenas e longas com galeria, logs extensos, erros e uma aprovação pendente. Alternar no streaming com e sem terminal ativo. Rolar para trás e carregar eventos anteriores. | Sem reaplicação de comandos, aprovações ou envios incertos. Mesma ordem e conteúdo após reconstrução. Âncora e indicador de envio dentro das tolerâncias de thread-jitter. Erros detalhados sob demanda. |
| C. Recuperação | Perder um trecho, duplicar lote, inverter ordem, mudar época e trocar provedor. | Recuperação limitada e identificável. Resposta antiga não altera sessão nova. Nenhum balão ausente ou duplicado. |
| D. Roteamento | Abrir dois chats e dois terminais. Alternar foco depois da prévia, trocar a sessão do destino e simular perda do recibo. | Nenhuma entrega a terceiro ou reenvio espontâneo. Texto colado nunca aparece como recebido pelo agente. Rascunho preservado ao cancelar. |
| E. Revisão | Selecionar intervalo no lado antigo e novo, rolar um diff grande, editar nota durante envio, mudar o arquivo e tentar resolver. Repetir com duas anotações na página. | Preservar vínculo, notas editadas e Undo. Mudanças ambíguas são indicadas. Nenhum dado de campo privado ou segredo enviado. |
| F. Git | Painel aberto, oculto e reaberto. Testar revisão fixa, worktree, dois consumidores, mesma branch em outro clone, Git lento e referência inválida. | Uma consulta concorrente por chave equivalente. Nenhuma consulta periódica de painel oculto. Último cancelamento libera fila. Resultado antigo descartado. Erro distinto de diff vazio. |
| G. Plataforma | GitHub, piloto, conta expirada e remoto sem API. Simular capacidades parciais. | Sem vazamento entre contas e sem comando de escrita em conexão somente leitura. Publicar tabela de métodos efetivamente testados. |
| H. Remoto | Ambiente isolado. Retirar rede, reiniciar cliente e revogar vínculo. Repetir conexão por uma segunda janela. | Propriedade inequívoca, recusa de acesso inválido e nenhuma execução local implícita. Serviço desativado fora do teste. |

## Medições C e F

1. Gerar um conjunto sintético reproduzível com semente registrada. Proposta inicial de 50 e 5.000 eventos, com e sem 20 imagens pequenas. Variar separadamente 1 e 4 worktrees e 0 e 1 terminal produzindo saída. Guardar volume em bytes e taxa de saída. Não usar conversas pessoais.
2. Usar a mesma máquina, escala, energia, largura, provedor simulado e perfil restaurado. Alternar a ordem entre versão de referência e candidata. Separar cache frio de quente. Rodar uma carga pesada por máquina de cada vez, visível em Background activity ou com comando anexado e log.
3. Proposta de amostragem por cenário quente de três séries de 30 trocas após cinco aquecimentos. Para inicialização fria, medir separadamente 10 aberturas e publicar valores individuais. Marcar falhas e timeouts, inclusive quando uma repetição passa.
4. Medir tempo entre seleção e primeiro conteúdo estável da conversa correta, p50/p95/máximo de troca, leituras completas, bytes IPC, ressincronizações, chamadas Git por minuto, latência de atualização, CPU, memória privada e PIDs remanescentes. Reportar provedor real em série separada. Registrar o momento do último processo encerrado além do fechamento da janela.
5. Aplicar limites e testes do repositório sem relaxamento. Onde não houver orçamento, investigar piora de p95 repetida em duas das três séries pareadas antes de promover. Não prometer ganho com base em uma única amostra. Não reiniciar automaticamente o ensaio de oito horas.

## Verificações executáveis para o implementador

Executar na worktree da implementação com dependências instaladas. As suítes existentes são pontos de partida. Adicionar os casos A01 antes de usar o resultado de delegação como prova.

```powershell
npm run verify:native
npm run test:electron -- tests/integration/delegation.test.ts tests/integration/delegation-repository.test.ts tests/integration/delegation-native-resume.test.ts tests/integration/delegation-hosts.test.ts tests/unit/delegated-work-d4-ui.test.tsx --maxWorkers=1
npm run test:electron -- tests/integration/thread-journal-integrity.test.ts tests/thread-delta.test.ts tests/integration/thread-crash-resume.test.ts tests/integration/diff-comments.test.tsx tests/unit/changes-request.test.ts --maxWorkers=1
npm run build
npm run test:e2e -- e2e/delegation-worktree-continuity.spec.ts e2e/thread-jitter.spec.ts e2e/thread-gallery-switch.spec.ts e2e/design-mode.spec.ts --workers=1 --retries=0
```

### Integração Q01 e Q02

- Em checkout limpo da revisão consolidada, conferir CONTRIBUTING.md. Executar `npm run typecheck`, `npm run lint`, `npm run test:electron`, `npm run build` (inclui verificação do bundle) e `npm run test:e2e`. Se o código nativo mudar, recompilar e executar também a suíte nativa correspondente antes do empacotamento.
- Usar perfis separados do aplicativo em uso. Validar Windows, Linux e macOS, instalação limpa e atualização com cópia de dados sintéticos da versão anterior. Cobrir Claude, Codex e Antigravity em ambientes autorizados. Identificar claramente cenários simulados, reais e indisponíveis.
- Usar a matriz conjunta do frontend por cena crítica. Cruzar PT-BR e EN, temas claro e escuro, densidade compacta e confortável, em 800 × 600, 960 × 720 e 1400 × 850. São 24 combinações por cena, com evidência antes/depois. Conservar adicionalmente as larguras de 1040 e 1280 px para comparação com a medição anterior do envio. Conferir painel estreito, zoom, teclado, nomes acessíveis, foco restaurado, falhas anunciadas uma vez, estado legível sem cor e textos longos. Preservar identidade e ícones.
- Guardar por cenário SHA, plataforma, comando, massa, horário, valores e log sanitizado. Marcar como aprovado, falhou, intermitente, bloqueado ou não executado. O responsável pelo outro lado do contrato revisa a evidência. Nova revisão invalida a aprovação integrada anterior.

### Reversão e contenção

Antes de migrar, testar recuperação a partir de backup consistente do SQLite incluindo WAL pelo mecanismo suportado. Ensaiar atualização com tarefas antigas, ativas, aguardando e concluídas. Em incidente, suspender novas delegações dependentes e reconciliar as já iniciadas. Não voltar a um agendador que ignora dependências com a fila aberta. Não reexecutar efeitos incertos.

Para UI ou Git, reverter o lote isolado preservando notas, rascunhos e recibos. Um retorno ao fluxo legado não deve reativar fallback de destino ambíguo. Para banco incompatível, preservar cópia pós-incidente e registros novos, restaurar primeiro em perfil separado e reconciliar antes de substituir dados. Pilotos G/H têm desligamento independente. Qualquer perda, envio incorreto, lançamento duplicado ou permissão indevida bloqueia o lote.
