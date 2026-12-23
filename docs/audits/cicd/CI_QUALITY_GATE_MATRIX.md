# Matriz de validação por impacto

Escopo de 585f88d. A tabela é uma proposta. Nomes Q01–Q11 identificam decisões no agregador, sem exigir onze workflows. Para as regras externas ao YAML, ver [estratégia de branches](BRANCH_AND_MERGE_STRATEGY.md).

## O que a CI decide hoje

O [agregador](https://github.com/propagno/oxespace/blob/585f88d/.github/workflows/ci.yml#L1155-L1191) considera falhas e cancelamentos e exige sucesso dos jobs previstos para o evento. PR pronto exige changes e check-origin, inclusive para docs. Alterações de código somam quick, build, unit, brand-conformance e e2e-impacted. OxeQuery, dependências, a11y e package têm condições específicas (ci.yml:141–170). O full run acrescenta E2E por SO, a11y e bancos. No fluxo apropriado há rechecagem de performance, com avisos para falhas conhecidas. Draft não é prova de aprovação. Android e Visual ficam fora desse needs. Uma regra de proteção deve tornar o agregador obrigatório na revisão efetivamente integrada.

Quick chama typecheck e lint, incluindo orçamento de tamanho, e há verificações de avisos e dependências em ci.yml:300–315. Não identifiquei gate independente de formatação, links e publicação de API neste agregador. Começar por verificar diff e exemplos. Um formatador novo só compensa se o ruído de estilo for significativo.

## Vocabulário proposto

|Gate|Critério verificável de sucesso e evidência arquivada|
|---|---|
|Q01 Origem|SHA, base, política da base protegida, título e vínculo público ou justificativa simples válidos. Classificação do diff e lista dos checks previstos registradas. Política sem dependência local de OxeBuild.|
|Q02 Documentação|Links internos e comandos existem, exemplos de schema válidos, sem divergência nos documentos gerados. URLs externas instáveis em aviso com rechecagem agendada.|
|Q03 Base|Instalação com lock, lint, tipos, compilação, bundle, Rust quando aplicável, Vitest por SO e pisos combinados verdes. Relatórios por shard com contagens não vazias.|
|Q04 Integração|Regressão reproduzida antes e eliminada depois. Smoke e aceite da área executados, banco descartável para OxeQuery, resultado por SO e trace sanitizado em falha.|
|Q05 Interface|Primitivas, tokens, marca enforced e axe sem novas violações graves. Golden crítico sem diferença não aprovada. Mudança intencional requer comparação antes/depois aprovada por outra pessoa quando disponível.|
|Q06 Contratos|Diff contra última versão suportada, fixtures de compatibilidade, replay, autorização e erros conforme [plano de testes](TEST_COVERAGE_AND_STRATEGY_AUDIT.md). Nenhuma quebra silenciosa.|
|Q07 Segurança|Verificação de segredos em todo diff, privilégio mínimo e análise de dependências quando aplicável. Nenhum segredo real, achado alto novo sem resolução, licença sem avaliação ou lock divergente. Relatório sem dados sensíveis.|
|Q08 Distribuição|Pacote por alvo, smoke instalado, manifesto e hashes conferidos. Dry run de PR sem credenciais. Artefato oficial requer controles da [especificação](RELEASE_ENGINEERING_SPECIFICATION.md).|
|Q09 Android|Lint, protocolo, Paparazzi e APK debug verdes. Em integração crítica e release exigir emulador com testes não vazios, relatório e pareamento.|
|Q10 Desempenho|Comparar com orçamento versionado por plataforma, repetir desvio em runner limpo. Bloquear regressão confirmada de caminho crítico. Registrar baseline e casos conhecidos com prazo.|
|Q11 Recuperação|Upgrade de âncora e última estável, falha simulada, backup restaurável, integridade e recusa segura a downgrade. Evidência por conjunto de dados sintético.|

## Decisão por mudança

B bloqueia. C bloqueia quando o impacto indicado existir. M exige revisão humana. W avisa. S é agendado. Ausência de código na linha significa inaplicável para a mudança pura. Os números abaixo omitem o prefixo Q. Toda linha herda B01 e B07. Combinar pela regra mais estrita em caso de interseção. O aprovador é o papel responsável, não uma afirmação de que já há equipe disponível.

|Mudança|B|C e condição|W ou S|M e autoridade final|Prova específica|
|---|---|---|---|---|---|
|Documentação passiva|02|06 se contiver exemplos de API|S links externos|M mantenedor ou delegado de docs|Relatório de links e exemplos|
|Bug|03,04|05 UI, 06 contrato, 11 dados|S10|M dono da área|Teste falha antes e passa depois|
|Frontend|03,04,05|06 modelo, 09 token comum|W pixels não críticos, S10|M responsável visual|Dois temas e foco, textos nos dois idiomas|
|Backend|03,04,06|11 schema, 08 nativo|S10|M dono IPC ou persistência|Entrada válida e rejeitada|
|Runtime, PTY ou daemon|03,04,06,08|10 latência, 11 sessão persistida|S carga longa|M responsável runtime|Árvore de processos encerrada nos dois SO|
|Provider|03,04,06|05 saída visível, 11 retomada|S probe real|M responsável por adapters|Trace sanitizado por capacidade|
|MCP|03,04,06|02 catálogo, 08 bridge embarcado|S cliente externo|M dono MCP e segurança para escrita|Diff de schemas, negação e orçamento|
|Segurança|03,04,06|08 empacotamento, 11 recuperação|S varredura integral|M mantenedor de segurança|Reprodução privada e teste público sanitizado|
|Dependência|03,04|08 nativa ou produção, 09 Gradle|S auditoria total|M dono e segurança para major ou install script|Lock, licença e relatório de advisories|
|Arquitetura|02,03,04,06|05 UI, 08 entrega, 11 persistência|S10|M criador ou delegado explícito|Decisão registrada e teste de limite|
|Quebra pública|02,03,04,06|08 binário, 11 dados|S compatibilidade histórica|M direção técnica e mantenedor do contrato|Migração e comunicação aprovadas|
|Infraestrutura de release|02,03,08|04 seleção CI, 09 Android, 11 updater|S ensaio completo|M autoridade de release e segurança|Simulação sem escrita e plano de permissões|
|Mobile|03,04,09|06 protocolo, 11 dados|S emulador amplo|M dono Android|XML, imagens e pareamento|

## Seleção e confiança

1. Classificar com política confiável e diff completo, incluindo origem de renames. Usar caminho restrito para prosa. Configuração de agentes, código em docs, scripts, workflows e exemplos executáveis saem do caminho reduzido. Entrada desconhecida, truncada ou classificador alterado aciona validação completa.
2. Preservar a matriz atual de código até provar equivalência. Para Q03/Q04 mobile isolado, só dispensar desktop quando o grafo excluir contratos comuns e os testes do seletor confirmarem. Mudanças em CLI e bridge exigem Q04+Q06 específicos.
3. Gerar inventário de testes selecionados. Falha, cancelamento, skip inesperado, arquivo omitido pelo limite de specs ou ausência de relatório obrigatório tornam o agregador vermelho. Plano vazio exige motivo aprovado na política. Validar a política com PRs simulados de docs, bridge, cinco specs de aceite, renomeação e mudança do próprio workflow.
4. Atualizar decisão após mudança de SHA, reconciliar o estado integrado e executar bateria completa antes de promover. Checks condicionais externos devem retornar decisão inequívoca para o mesmo SHA. Manter o status agregado estável e evitar check obrigatório sem trigger.
5. Testar a matriz em paralelo à vigente, comparar por duas semanas e exigir zero regressões exclusivas da antiga sem explicação antes de retirar qualquer execução. Reversão significa voltar à suíte integral.
