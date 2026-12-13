# Especificação de apresentação da thread

Proposta para o renderer desktop. MUST indica obrigação, MUST NOT proibição, SHOULD recomendação com exceção justificada, SHOULD NOT prática a evitar e MAY opção. A [matriz](EVENT_VISIBILITY_MATRIX.md) fixa a classe de cada evento por modo. As regras abaixo descrevem as transições de tela, em conjunto com os [ciclos de vida](LIFECYCLE_SPECIFICATION.md) e o [contrato visual](THREAD_DESIGN_SYSTEM.md). Uma linha representa uma entidade. Um evento pode atualizar várias superfícies da mesma entidade.

## Precedência

Aplicar nesta ordem, antes de filtrar por densidade.

1. **Segurança.** Campos proibidos MUST ser suprimidos em todas as superfícies. Se a remoção impedir avaliar uma decisão, manter aviso e recusa, bloquear aceite até obter escopo seguro.
2. **Intervenção e consequência.** Pedido aberto, falha definitiva, bloqueio acionável, efeito material e incerteza sobre efeitos MUST promover o cabeçalho a PRIMARY, mesmo em Minimal. Uma revisão obrigatória segue a regra de pedido. A promoção nunca inclui dados suprimidos.
3. **Estado.** Aplicar a transição da entidade por versão. Um delta sem proprietário MUST NOT virar linha. Classificação da matriz sobre um delta refere-se ao destino autorizado de sua informação.
4. **Modo e preferência.** Aplicar a matriz, formar grupos e restaurar expansão. A preferência MAY abrir detalhes permitidos. MUST NOT esconder o cabeçalho promovido.

|Classe|Criação e atualização|Fechamento e inspeção|
|---|---|---|
|P · PRIMARY|Criar na primeira observação válida, atualizar no lugar. Abrir decisão ou falha final automaticamente.|Manter resultado ou recibo conforme o estado final. Pendência fica acessível também fora da janela.|
|C · COLLAPSIBLE|Criar cabeçalho com estado e alvo, detalhes fechados salvo escolha anterior e promoções.|Recolher detalhes automáticos após sucesso, manter escolha explícita.|
|G · GROUPED|Adicionar membro ao grupo elegível ou iniciar grupo. Exibir contagem distinta e estado.|Fechar a associação na barreira. Manter histórico expansível e correlação dos membros.|
|T · TRANSIENT|Atualizar região corrente, sem acumular linhas.|Remover na resolução, substituição ou perda de autoridade. Incerteza relevante vira aviso.|
|H · HIDDEN|Não montar linha. Aplicar ao estado e a outros componentes autorizados.|Pode permanecer como metadado conforme retenção do inventário.|
|I · INSPECTOR_ONLY|Roteamento técnico em superfície separada, sob autorização.|Indexar por sequência e entidade. Sem duplicata na conversa.|
|S · SUPPRESSED|Remover informação antes da projeção.|Proibida também em tooltip, clipboard, logs de interface, replay, busca e inspector.|

## Regras normativas

**UI-01 · Identidade e ordem.** Toda entidade MUST manter chave lógica por workspace, thread, sessão, dono, tipo e identificador estável. A primeira sequência aceita fixa sua posição. Atualização e fechamento MUST usar a mesma chave. Eventos com mesma identidade de entrega MUST ser idempotentes. Nome, prompt, timestamp e posição no array MUST NOT provar identidade. Órfãos aguardam correlação conforme o reducer. Em replay, reconstruir na mesma ordem de commit. Uma chamada de delegação só MAY ceder lugar ao filho com vínculo comprovado e sem perda de falha ou efeito.

**UI-02 · Estado.** Cabeçalho, ícone, anúncio, resumo e inspector MUST derivar do mesmo estado. Distinguir pendente, fila, execução, streaming, espera, aprovação, bloqueio, nova tentativa, êxito, erro, cancelamento, interrupção, timeout e resultado desconhecido. Desconhecido MUST NOT receber sinal de êxito. Relógio sem início confiável MUST ser omitido. Compactação MUST indicar em curso, concluída ou falha conforme confirmação. A interface MUST NOT inventar progresso percentual, canais de saída ou operação em curso por silêncio.

**UI-03 · Agrupamento.** Formar grupos sobre a sequência causal **antes** de remover linhas por modo. Primeiro membro elegível reserva a chave. Um único item SHOULD ter rótulo singular. No segundo, atualizar para contagem sem deslocar o primeiro. Acrescentar somente atividades contíguas de mesmo turno, agente, ramo causal, tentativa, família e escopo. Cada chamada conserva sua chave. Deltas, metadados neutros e heartbeat não abrem nem quebram grupos. Para adesão, adotar inicialmente intervalo entre inícios ≤5 s e até 50 membros, parâmetros de projeto a validar. Usar tempo normalizado persistido. Sem tempo comparável ou identidade causal suficiente, manter separado. Grupo encerrado aceita atualização dos membros existentes e MUST NOT receber novos membros.

|Família|Associação e barreira|
|---|---|
|Leitura, busca de arquivo ou conteúdo, diretório|SHOULD compartilhar exploração de leitura no mesmo escopo, contagens por operação e alvos únicos separadamente.|
|Testes e comandos|SHOULD agrupar apenas consultas sem efeito declarado e testes da mesma suíte com escopo conhecido. Comando genérico, interativo ou externo começa linha própria.|
|Mutações|MAY compartilhar resumo por lote explícito. MUST manter visíveis natureza e quantidade de mudanças, com cada arquivo recuperável. Exclusões e renomes preservam alvos.|
|Retries|MUST vincular tentativas por operação. Cada tentativa abre segmento próprio com ordinal verificado.|
|Subagentes e paralelismo|MAY mostrar resumo por pai. Cada filho tem estado próprio. Ramos paralelos mantêm posição inicial e têm rótulo de concorrência quando comprovada.|
|Mensagens, planos, pedidos, falhas, intervenção, mudança de agente ou turno|MUST fechar associação. Não fundir trechos separados por linha oculta relevante. Uma falha posterior de membro promove o próprio item no ponto original e divide o grupo preservando a ordem.|

Exemplo de aceitação com mesmo turno, agente e relógio dentro do limite. Read A, Grep B, comentário, Read C, pedido D, conclusão de B. Standard mantém exploração A+B, comentário, C e D. A última atualização modifica B. Se B falhar definitivamente, a ordem visível passa a A, falha B, comentário, C e D. D continua acionável. Trocar de modo MUST NOT mover B para o fim.

**UI-04 · Custo limitado.** A janela MUST limitar linhas e descendentes, paginar grupos extensos e montar saídas volumosas sob demanda. Coalescer pintura SHOULD preservar os eventos originais permitidos. Uma fila saturada MUST priorizar controle, pedidos e terminais, sinalizar lacunas e recuperar por cursor. O cliente MUST NOT descartar silenciosamente um encerramento.

**UI-05 · Independência.** Renderer MUST consumir operação, capacidade e estado normalizados. Nome nativo e extensões MUST NOT determinar cor, ícone, agrupamento, autorização ou disponibilidade de ação. Quando a operação for desconhecida, mostrar rótulo seguro genérico com estado comprovado. Um cartão MUST NOT sugerir suporte sem registro de capacidade.

**UI-06 · Acessibilidade.** Estado MUST incluir texto acessível e sinal além da cor. Expandir e recolher MUST funcionar por teclado e declarar estado. Transições relevantes MUST ser anunciadas uma vez, sem leitura token a token. O foco MUST permanecer no controle ou voltar ao seu sucessor lógico. Atalhos MUST respeitar composição de texto e escopo ativo. Ações indisponíveis SHOULD explicar o motivo. Seguir os testes visuais do contrato.

**UI-07 · Scroll e preferências.** Enquanto seguindo, MUST acompanhar crescimento medido. Ao subir para ler, preservar chave e deslocamento, inclusive em resize, troca de densidade e carregamento anterior. Se a chave desaparecer, escolher ancestral visível, depois vizinho cronológico. Contar novas entidades visíveis distintas abaixo da âncora. Atualização da mesma entidade MAY marcar atividade, sem incrementar contagem. Retornar ao fim retoma acompanhamento. Preferências de expansão e âncora SHOULD ficar separadas do histórico, por usuário e thread, e sobreviver à virtualização. Busca MAY abrir temporariamente o trecho e MUST restaurar a preferência ao sair.

**UI-08 · Intervenção.** Pedido pendente MUST ter cartão e acesso persistente fora da área virtualizada em todos os modos, com quantidade e navegação. Controlar uma só resposta por pedido e geração. Exibir agente, operação, alvo, escopo, duração, risco, efeito previsto e decisões realmente permitidas. Nunca aprovar por timeout, replay, remount ou troca de modo. Enquanto offline, manter acesso à explicação e recuperação, impedir envio inválido e revalidar no runtime ao reconectar. Após resolução, mostrar recibo com resultado e horário conhecido. Expirado e cancelado MUST NOT aceitar ação. Pedido legado duplicado cede ao estruturado quando a correlação for inequívoca.

**UI-09 · Memória e volume.** Buffers e índices auxiliares MUST ter orçamento por thread e global, limpeza na troca de dono e descarte de snapshots substituídos. Quando o limite for atingido, recuperar de fonte durável ou indicar truncamento. Saída de terminal SHOULD oferecer cauda e expansão paginada com indicação de corte. Preservar canal e exitCode quando fornecidos. Entrada interativa exige pedido próprio. Comando de fundo continua localizável após a resposta.

**UI-10 · Conteúdo permitido.** Somente resumo explicitamente autorizado pelo provider MAY chegar ao cartão de raciocínio. Texto privado e material protegido MUST NOT ser exibidos ou persistidos. Renderizar Markdown, links, imagens, diagramas, anexos, patches e saída como dados não confiáveis. Bloquear execução embutida, links proibidos, controle ANSI ativo e buscas remotas sem política. Copiar, exportar e inspecionar MUST usar conteúdo saneado. Nunca converter instrução em output em autorização.

**UI-11 · Mensagens.** Criar mensagem de usuário uma vez com entrega, anexos permitidos e origem. Reconciliar envio otimista pelo identificador. Steering confirmado MUST manter vínculo ao turno ativo. Delta de texto, argumento ou resultado MUST atualizar seu destino por sequência ou offset, sem duplicar sobreposição. Texto incompleto SHOULD preservar blocos fechados e mostrar cauda segura até a árvore definitiva. Interrupção conserva parcial rotulado. Mensagens intermediárias preservam posição e fase.

**UI-12 · Planos e agentes.** Plano MUST versionar passos por identidade, distinguir removido, bloqueado, ignorado e falho quando disponíveis, sincronizar checklist e dock e explicitar aprovação antes de executar quando exigida. Subagente MUST manter pai, destino, estado, espera e resultado próprios. Stop exige destino unívoco e suporte. Final do pai MUST NOT declarar sucesso de filho ainda ativo.

**UI-13 · Artefatos.** Referenciar versão, origem e disponibilidade. Preview e diff MUST ser carregados com autorização e indicar indisponibilidade. Mudança proposta não implica aplicação. Mostrar resumo de efeitos conhecidos e diferenciar parcial, revertido e não confirmado. Revisão obrigatória segue UI-08. Comentário e undo MUST referir a versão correta e revalidar no runtime.

**UI-14 · Modos.** Migrar summary → Minimal, normal → Standard e verbose → Detailed como preferência inicial. Debug MAY abrir inspector autorizado. A troca MUST alterar só projeção, sem alterar autorização, execução, assinatura de controle, eventos persistidos ou estado do agente. Heartbeat MUST NOT criar linha. Eventos desconhecidos seguem política de validação e inspeção segura.

**UI-15 · Falhas e recuperação.** Falha definitiva MUST manter diagnóstico seguro e ações possíveis. Tentativa em andamento indica recuperação com contador e espera apenas quando conhecidos. Falha recuperada SHOULD NOT ser apresentada como terminal da execução. Preservar tentativa anterior na inspeção. Retry, reenvio, restauração, cancelamento e retomada são ações diferentes com consequências explícitas. A intenção de parar não antecipa confirmação.

**UI-16 · Encerramento.** A resposta final MUST aparecer uma vez, junto do resultado confirmado, efeitos e pendências ainda abertas. Se não houver texto final, usar resumo factual sem inventar fala do agente. Remover indicadores transitórios correspondentes. Custo, uso e duração MAY enriquecer o mesmo rodapé quando conhecidos. Replay MUST reproduzir a mesma projeção sem executar ações ou repetir anúncios históricos.
