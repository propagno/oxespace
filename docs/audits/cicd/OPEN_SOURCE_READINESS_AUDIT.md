# Prontidão pública e descoberta

## Porta de entrada

README.md:1–83 apresenta o produto local, diferencia OxeCode, OxeChat, OxeAgents e OxeQuery e mostra temas claro e escuro com textos alternativos. Os quatro blocos de demonstração ajudam a escolher um fluxo. A instalação só começa na linha 92, compensada pelos atalhos no topo. Nada indica necessidade de badges decorativos. Na revisão local, 30 ocorrências relativas com prefixo ./ em links Markdown, href, src e srcset apontaram para caminhos existentes, sem validar âncoras, conteúdo remoto nem fidelidade visual de cada captura. Conferir capturas a cada mudança de navegação. Testar cenários exemplificados antes de anunciar compatibilidade universal. Em particular “any distro” na linha 101 extrapola a matriz efetiva. Informar distribuições testadas, limitações de sandbox, status de assinatura e suporte ao lado de cada download. Manter Ramo, superfícies Minimal, voz nordestina e mascotes de Sergipe e Aracaju conforme docs/design/brand.md:1–15.

## Quem mantém cada verdade

| Documento no corte | Utilidade, inconsistência e destino sugerido |
|---|---|
| README 92–164 | Entrada de usuário, comandos e links de contribuição, guias PT/EN, segurança e licença. Produto valida plataformas e liga a um roadmap curto com status e data. |
| CONTRIBUTING 7–62 e docs/DEVELOPMENT_GUIDE 3–18,126–164 | Manter introdução e referência técnica separadas. Corrigir ABI e alegação de workflow único. Explicar caminho externo. Engenharia testa comandos. |
| SECURITY 3–39 e docs/SECURITY_MODEL | Política de suporte, reporte privado, expectativa de retorno e limites técnicos. Responsável de segurança testa o canal trimestralmente. |
| LICENSE, NOTICE e THIRD_PARTY_NOTICES | Fontes para distribuição, escopo parcial do último. Conferir [licenciamento](LICENSING_AND_COMPLIANCE_AUDIT.md). |
| docs/ARCHITECTURE, DESIGN e docs/design | Mapas para revisores. Vincular invariantes a testes e marcar supersessão de decisões. Sem série ADR central identificada. Usar seção de decisões para alterações transversais. |
| docs/ci-cd e docs/RELEASE_PIPELINE | Operação e referência. Consolidar no primeiro os procedimentos, gerar do YAML a matriz do segundo. Corrigir descrição read-only e estados desligados. Dispensar RELEASE.md duplicado. |
| docs/releases e .github/release.yml | Histórico e categorias. Gerar índice por tag com lacunas explícitas em vez de outro CHANGELOG. |
| docs/roadmap-1.4, docs/roadmap-1.5, docs/plans | Histórico de planos sem ROADMAP raiz. Destacar prioridades atuais, issues adotáveis e itens fora de escopo. |
| .github/CODEOWNERS, CONTRIBUTING seção Conduct | Owner único, conduta curta. GOVERNANCE, MAINTAINERS, SUPPORT e CODE_OF_CONDUCT não localizados na raiz. Começar por seção com autoridade, suporte, suplência e denúncia alternativa. |
| AGENTS.md e CLAUDE.md | Ausentes na raiz versionada. .claude/settings.local.json não serve de contrato. Criar apenas entrada curta para os mesmos requisitos de humanos. |

## Fila e responsabilidade

[Issues abertas](https://api.github.com/repos/propagno/oxespace/issues?state=open) em 12/12, sete issues e dois PRs. [#1411](https://github.com/propagno/oxespace/issues/1411) e [#1412](https://github.com/propagno/oxespace/issues/1412) têm trabalho relacionado sobre tarefas e contagem de agentes, comparar critérios antes de mesclar. #687 e #682 sem atualização desde 08/11 merecem rechecagem de desempenho. #249 e #250 distinguem regressões por SO. [#1408](https://github.com/propagno/oxespace/issues/1408) e #1355 mostram recorrência Android. Não fechar automaticamente por idade. [Labels](https://api.github.com/repos/propagno/oxespace/labels?per_page=100) somam 21, incluindo bug, enhancement, documentation, duplicate, triagem, good first issue, help wanted, visual-regression e release-hold. Zero [milestones](https://api.github.com/repos/propagno/oxespace/milestones?state=all). Discussions desligado, Projects habilitado, uso real NV.

.github/ISSUE_TEMPLATE tem bug e feature, bloqueia formulário em branco e direciona vulnerabilidade para canal privado. O dropdown de plataforma em bug_report.yml:17–24 omite Android. Incluir versão mobile, tipo de pacote e campo opcional de log sanitizado. PULL_REQUEST_TEMPLATE.md:5–8 contém “Fecha OXE-”, trata Jira como caminho feliz. Substituir por vínculo opcional e exemplo Fixes #N. Manter checklist de IPC, segurança e design. Na revisão semanal confirmar versão, reproduzir, detectar duplicata, atribuir impacto e próximo passo. Marcar good first issue só com limite de escopo e comando de teste. Adicionar breaking-change quando o fluxo consumir o label. Usar release-hold para bloqueio explícito, sem expor detalhes de segurança.

## Publicação documental proposta

Em PR verificar links locais e âncoras, scripts citados, exemplos JSON e nomes de jobs. Gerar catálogo MCP a partir do registry com parâmetros, permissões e exemplos sanitizados, inventário de tokens a partir das fontes TS, mapa de IPC e tabela de versões por produto. Comparar geração em árvore limpa e falhar se houver diff não declarado. Validar links externos semanalmente com retry e abertura de issue deduplicada. Revisão humana mantém semântica, voz e capturas. Congelar guias na tag, referenciar por release e usar GitHub para servir Markdown. Pipeline dedicado de site e implantação de API não identificado nos oito YAML. Adiar hospedagem adicional até haver necessidade de navegação ou busca.

[Índice e método](CICD_EXECUTIVE_SUMMARY.md) · [Rastreabilidade](CICD_TRACEABILITY_MATRIX.md)
