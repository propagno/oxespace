# Governança contínua

O dono do domínio responde por contrato, efeitos e testes. Plataforma MCP responde por revisão, transporte e orçamento. Segurança aprova mudanças de escopo, execução, destruição e privilégios. Runtime e Timeline validam eventos e retomada. São papéis propostos, sem atribuir pessoas.

## Fluxo para uma nova ferramenta

1. Inventariar operação de GUI ou automação, serviço e casos de uso equivalentes. Pesquisar no índice por nome, sinônimo, descrição e efeito. Registrar por que alias, nova ação ou composição servem ou falham. Um ADR é exigido para dispatcher, nova fronteira de privilégio, quebra ou transporte.
2. Declarar ID, owner, versão, descrição, alvo, efeitos, ações, permissões, aprovação, estado, descoberta, contratos, evento, modo, cancelamento e custo do exemplo. Exigir teste de negação e reversibilidade. Associar entrada à matriz de paridade do produto.
3. Hoje o percurso para ação típica passa por electron/main/mcp-internal/app-*-tools.ts, domain-tool.ts, app-services.ts, ToolContext e tool-registry.ts, ligação em bootstrap/local-rpc-server, services/conversation/thread-mcp.ts e read-only-mcp-tools.ts, shared/types/mcp-tools.ts se houver novo grupo, shared/oxespace-mcp-tools.ts para apresentação, tool-result-cache.ts, lista READ_ONLY_TOOLS em resources/mcp-bridge/oxespace-mcp.cjs e testes de contrato e orçamento. Só modificar camadas necessárias. Uma nova ação dentro do mesmo objeto pode herdar grupo e registro. Mudanças no risco exigem reavaliar retry do nome inteiro.
4. No alvo, adicionar serviço ou reutilizar existente, exportar declaração no módulo do domínio e testes. Gerar índices, tipos, docs, bindings, política de retry e snapshot em build determinístico. Conferir igualdade de comportamento via testes diferenciais. Novo plugin exige procedência verificada, versão fixada, manifesto validado, isolamento e aprovação de permissões. Evitar varredura executável de diretórios do projeto.
5. Publicar por perfil com canário e telemetria. Só descontinuar após confirmar substituição, compatibilidade, janela divulgada e ausência de consumidores dependentes ou migração acordada. Reverter binding sem desfazer controles de segurança.

## Gates propostos

|Gate|Critério de decisão|
|---|---|
|Integridade|Zero nomes duplicados, rotas sem handler, schemas não compiláveis, drift entre artefatos e manifesto. Diff semântico detecta obrigatórios novos, enum reduzido, limites estreitados, mudança de default, risco, aprovação e saída|
|Sobreposição|Comparar pares por Jaccard de termos normalizados, similaridade das propriedades e alvo/efeito. Ordenar para revisão humana. Não bloquear sinônimos só pelo texto|
|Segurança|Zero resultados ou efeitos indevidos em T11–13, T25–31, T38 e T40. Sem segredo canário. Nenhuma promoção com P0 aberto no caminho|
|Compatibilidade|T01, T07–10, T32–37 verdes nos perfis declarados. Ausência de evidência de refresh impõe fallback estático|
|Contexto|Medir bytes, tokens locais e entrada real onde disponível. Orçamento por perfil = janela mínima homologada menos reserva de histórico, código, resposta e resultados p95 medidos em tarefas. Até coletar traces usar comparação com baseline pareado, revisar aumentos|
|Seleção|Gate por conclusão, precisão de argumentos, falso positivo destrutivo zero e custo por sucesso. Comparar intervalo pareado de 95% em corpus cego. Se inconclusivo manter estratégia anterior|
|Latência e recursos|Separar startup, listagem fria/quente e execução. Repetir em runners dedicados. Usar faixa de variação do controle e SLA aprovado por perfil. Regressão fora da faixa requer diagnóstico ou ADR. Não usar os p95 desta máquina como SLA|
|Manutenção|Medir arquivos manuais fora do domínio por mudança e drift. Meta zero para extensão de domínio já suportado. Acompanhar tempo de revisão e custo de testes|

## Operação

Dashboard de admissão por domínio e versão com contagens de listagens, ferramentas ofertadas, pesquisas sem resultado, decisões, tentativas, cancelamentos, timeout, fila, sessões de aplicação ativas, jobs ativos, p50/p95/p99, bytes e taxa de cache. Comparar impressões e chamadas só se houver instrumentação do host. Zero chamadas não prova desuso se a operação não foi ofertada. Separar retries de intenções. Alertar imediatamente para efeito após deny, credencial canário ou falha de registro de efeito crítico. Para carga e taxa de erro usar desvios sustentados do controle, com runbook de fallback. Reavaliar por release e mudança de cliente. Sem teto de quantidade de tools.
