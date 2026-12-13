# Reentrância e orçamento de execução

**P1 de arquitetura.** Existem barreiras locais importantes. Não foi encontrada uma contabilidade de custo e causalidade comum a todas as formas de criar trabalho. O risco é condicional. Não houve simulação ativa de agentes recursivos. M indica `electron/main/mcp-internal/` e S indica `electron/main/services/`.

## Rotas reais de controle

|Rota|Fatos verificados|Fronteira|
|---|---|---|
|Delegação de trabalho|S/delegation/delegation-application.service.ts:188–214 autentica, verifica rota, recusa explicitamente recursão do executor e verifica chave com hash. Em 225–249 há novas verificações e limites de quatro ativos por projeto e doze globais. Em 483,503 somente destino ativo relata progresso. Em 555–603 restringe controle e retomada. M/delegation-tools.ts:145–156 verifica origem e coordenador.|Protege a família de delegação. Preservar a proibição onde configurada. Não inferir que qualquer nova execução da plataforma é uma delegação desse tipo.|
|Handoff de threads|M/thread-handoff-tools.ts:17–21,116–156,166–195 exige execução Thread, limita a cinco destinos por origem e vinte mensagens por destino. A posse é registrada em banco, o texto enviado possui hash. Em 35–55 existe trilha de autoria.|Limites por par e por origem não expressam total acumulado da árvore. A chave de criação repetida retorna o destino anterior sem comparar todo o pedido.|
|Ações sobre conversas|M/app-write-tools.ts:163–178,190–230 recusa ação própria, verifica projeto ou agente pessoal e propriedade. Interrupção e configuração de modelo têm aprovação condicional. Arquivamento tem confirmação. S/conversation/read-only-mcp-tools.ts:7–11 separa consultas permitidas a threads de leitura.|Uma mensagem pode disparar outro turno. Restringir acesso do descendente independentemente do provider. Não foi identificada alteração direta de política por essa configuração.|
|Painéis e mensagens|M/agent-tools.ts:63–78,176,419–456,514–550,599–617,646–656 registra dono, restringe ação no próprio painel, cria e acompanha agentes, exige autorização em rotas entre painéis e restringe fechamento. Em 324–374 há esperas com prazo.|Esperar por outro painel durante um turno consome recursos. Não confundir limite de espera com cancelamento do destinatário.|
|Limite e teardown|S/agent-actions/agent-actions.ts:57,85–96,146–155 limita alterações a 30/min por chave de ator e deixa passar leituras. S/execution-registry.ts:59–73,149–158 troca geração e cancela sinais do dono.|O mapa de chamadas retém chaves sem expurgo visível nessa classe. Crescimento efetivo depende da duração da instância. Medir antes de atribuir vazamento.|

## Hipóteses a validar em simulador

|Hipótese|Condição necessária|Invariante alvo|
|---|---|---|
|Crescimento indireto de descendentes|Filhos têm autoridade para iniciar novas ações em outro adaptador.|Mesmo mudando de rota, a soma de reservas nunca supera o saldo da raiz.|
|Mensagem circular ou tempestade de eventos|Um consumidor reage automaticamente à própria cadeia sem progresso.|Duplicata do mesmo evento não gera comando novo. Mensagens legítimas distintas continuam permitidas.|
|Espera circular ou deadlock|Dois atores mantêm dependências bloqueantes incompatíveis.|Nenhum ciclo no grafo de espera. Rejeitar a nova aresta antes de adquirir o recurso.|
|Falha em cascata e consumo de tokens|Tentativas simultâneas continuam após indisponibilidade de serviço.|Retry, polling e reenvio consomem saldo. Abrir circuito por destino e operação.|
|Cancelamento tardio ou autoalteração indireta|Trabalho recuperado após mudança do dono ou da política.|Geração antiga não retoma autoridade. Revalidar escopo e versão antes de cada efeito.|

## Contrato proposto

A aplicação atribui `rootExecutionId`, `parentExecutionId`, `executionId`, `causationId`, `ownerId`, `generation`, `depth` e `policyRevision`. Nunca aceitar a linhagem declarada pelo agente como prova. Trabalho externo começa com raiz autenticada e sem thread. Nova tentativa conserva raiz e chave da operação. Reanexação preserva débitos e reconcilia o dono conforme regras atuais.

1. Antes de criar trabalho, resolver sujeito e destino e verificar autorreferência, papel, geração e autorização. O filho herda a interseção do teto parental com a política do destino. A pessoa pode conceder uma exceção específica auditada.
2. Em transação curta, validar profundidade máxima, cotas simultâneas globais, por projeto, raiz e ator, saldo de chamadas, tempo, bytes, processos e tokens. Reservar uma parcela para o filho e registrar a aresta. O saldo disponível é o limite menos consumo liquidado e reservas abertas. Dois concorrentes não podem receber a mesma parcela. Sem medidor de tokens usar tetos verificáveis de chamadas, tempo e bytes e declarar tokens desconhecidos.
3. Liberar locks antes de chamar modelo, aguardar aprovação ou outro agente. Distinguir grafo de parentesco imutável, grafo de espera e canal de conversa. A conversa em duas direções não constitui por si só um loop. Detectar repetição pela combinação de ação, alvo, digest protegido da intenção e versão observada do estado. Se não há avanço, suspender, registrar causa e exigir retomada autorizada.
4. Encerrar reservas por conclusão, recusa ou reconciliação. Usar lease com heartbeat e geração. Vencimento exige consulta ao executor antes de reutilizar a vaga. Cancelar filhos vinculados em ordem inversa, interromper admissão e preservar artefatos. Destacar trabalho exige política explícita, novo responsável e orçamento transferido.
5. Dimensionar limites por percentis de duração e simultaneidade dos fluxos legítimos e capacidade do host. Manter inicialmente as restrições de delegação existentes. Comparar em modo de observação decisões adicionais com casos aprovados antes de restringir novos fluxos. Controles de segurança existentes seguem ativos.

## Aceite

Usar adaptadores em memória, relógio determinístico e orçamento de teste com duas vagas e três chamadas. Duas reservas simultâneas devem ocupar exatamente duas vagas. Uma terceira aguarda sem iniciar efeito. Liberar uma vaga permite o próximo item se restar saldo. A quarta chamada é recusada. Reiniciar o simulador entre reserva e confirmação não duplica vaga. Repetir entre thread, painel e delegação e validar também os limites reais 4/12. Registrar uma decisão por tentativa, sem argumentos brutos. Eventos e retomada seguem a [timeline](MCP_TIMELINE_INTEGRATION_SPEC.md) e o [ciclo de execução](MCP_EXECUTION_LIFECYCLE_SPEC.md).
