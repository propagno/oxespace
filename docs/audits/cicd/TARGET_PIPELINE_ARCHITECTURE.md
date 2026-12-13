# Arquitetura de pipelines

## Atual

```mermaid
flowchart TD
  P[PR main] --> C[CI seletiva e origem]
  P --> A[Android por paths]
  P --> V[Visual informativo]
  P --> M[Manual ops em specs de release]
  C --> G[CI result exigido]
  G --> B[Merge main]
  B --> F[CI integral]
  T[Tag ou dispatch de tag] --> L[Plan]
  L --> X[CI chamada e aceite]
  L --> Y[APK sem assinatura se stable]
  X --> D[Pacotes desktop e SBOM]
  D --> H[Ambiente release]
  D --> J[Ambiente android-release se stable]
  Y --> J
  H --> R[Draft e desktop público]
  J --> K[Assinatura APK]
  R --> U[Feed desktop]
  R --> Z[Anexo posterior]
  K --> Z
  S[Agenda Android] --> E[Emulador]
```

Diagrama de dependências funcionais, condições completas no [inventário](GITHUB_WORKFLOW_INVENTORY.md). Não há aresta obrigatória de F para T comprovada pelo simples fato de uma tag existir. Jira, trem e nightly desativados no corte. Manual ops também aceita dispatch, inclusive install-over. A divergência entre release visível e inventário completo motiva a junção proposta.

## Proposta

```mermaid
flowchart TD
  subgraph Leitura
    P[PR ou merge_group] --> I[Classificação pela política da base]
    I --> A[Origem aberta e documentação]
    I --> B[Tipos lint unit integração contratos]
    I --> C[Visual a11y mobile e packaging conforme impacto]
    A --> G[CI result no SHA integrado]
    B --> G
    C --> G
    G --> M[Main integral]
    S[Agenda confiável] --> N[Compatibilidade links e manutenção]
  end
  M --> R[PR de preparação e aprovação]
  R --> T[Tag protegida e plano por SHA]
  T --> F[CI integral reutilizável e aceite]
  F --> U[Build limpo por plataforma]
  U --> V[Verificar payload e SBOM]
  subgraph Ambiente_protegido
    V --> J[Assinatura isolada por alvo]
    J --> W[Smoke instalado upgrade e atestações]
    W --> D[Conferir draft exato por digest]
    D --> O[Publicar uma vez]
    O --> H[Índice autenticado e monitorado]
  end
```

Smoke em VM descartável separada, sem permissões de assinatura ou publicação. O ambiente protegido do diagrama representa a cadeia de promoção, com credenciais específicas por job. Preparação retorna via PR comum e CI da main antes da tag. Justificativa e critérios em [R01–R18](RELEASE_ENGINEERING_SPECIFICATION.md).

1. Preservar ci.yml como entrada e reutilizável. Um único check estável requer lista positiva de jobs esperados. Acrescentar Android e visual via workflow_call sem duplicar o trigger de PR. Separar relatórios não confiáveis de emissão de status. Não executar código de fork em pull_request_target. Cache de downloads só com integridade, sem compartilhar saída executável entre níveis de confiança.
2. Manter os quatro composites para passos de runner e extrair a instalação de manual-ops como workflow reutilizável entre QA e promoção. Reutilizar bytes da candidata pelo digest dentro da mesma fronteira, sem promover outputs de PR. O job de assinatura não escreve releases. Um único job com contents write recebe o índice e nenhum script editável do candidato.
3. Release preparation pode começar por script de validação e PR manual. Preferir squash com título padronizado, categorias .github/release.yml e notas geradas pelo GitHub como rascunho revisado em PT/EN. Usar release-please apenas se a cadência justificar PR automático de versão, após estabilizar a taxonomia. Changesets é mais útil para pacotes independentes. Semantic Release automático reduz controle sobre desktop e migrações. Release Drafter duplicaria a curadoria, commitlint por commit adicionaria atrito. Não empilhar ferramentas.
4. Concentrar verificações caras de compatibilidade e links em agenda observável. Manter escaneamento de diff no PR. Reavaliar Jira e trem separadamente por demanda. Distribuição nightly permanece fora. [Benchmark](BENCHMARK.md) orienta a seleção.

## Recuperação proposta

Seguir [procedimento por estado](RELEASE_ENGINEERING_AUDIT.md) e [recuperação do cliente](DISTRIBUTION_AND_UPDATE_AUDIT.md). Em indisponibilidade de registry, runner ou Actions, manter a versão atual, preservar draft privado e repetir apenas operações transitórias de leitura até três vezes com intervalo crescente. Após timeout de escrita consultar estado e comparar hash antes de decidir. Em certificado vencido ou revogado interromper assinatura, validar rotação e reaprovar pacote. Se o digest público divergir, congelar canal por controle independente do ativo, preservar trilha fora do runner, revogar confiança, preparar alerta público após triagem privada e lançar versão superior verificada. Não prometer apagar cópias já distribuídas. Espelhar índices, digests, regras e evidências de release fora do domínio de falha, sem material secreto nos relatórios. Ensaiar com suplente trimestralmente, alvo inicial de contenção em uma hora após confirmação e nenhuma perda de registros de promoção.

[Índice e método](CICD_EXECUTIVE_SUMMARY.md) · [Rastreabilidade](CICD_TRACEABILITY_MATRIX.md)
