# Maturidade visual · 59,5/100

## Regra de pontuação

A unidade é uma verificação de capacidade ou de consistência no recorte. Para cada dimensão, quatro verificações binárias nomeadas abaixo. Cada uma atendida soma 25 pontos. Peso 2 para acessibilidade, responsividade e experiência visual móvel por risco de perda de acesso. Peso 1 nas outras dimensões. Sem evidência não pontuar o item nem imputar falha. A rubrica restringe-se aos aspectos verificáveis. Não estima satisfação, eficiência humana, desempenho em aparelho, conformidade legal ou percepção cultural. A seleção e os pesos são julgamento de design para esta revisão, sem calibração externa ou registro prévio independente. Uma falha pode afetar dimensões distintas.

**Cálculo** — 69 verificações ponderadas atendidas de 116 possíveis em 26 dimensões. Multiplicar por 100 e arredondar uma vez. A nota é sensível ao conjunto de provas e não se aplica automaticamente a uma versão empacotada.

| Dimensão | Peso | Verificações atendidas | Verificações não atendidas e GAP-UX quando aplicável | Nota |
| --- | --- | --- | --- | --- |
| Identidade visual | 1 | Ramo definido, default exportado, esquema no shell | Autoridade documental única (010) | 75 |
| Princípios Minimal | 1 | Superfícies neutras, ação compacta, esquema Minimal disponível | Cópia econômica no erro (017) | 75 |
| Coerência regional | 1 | Carta com origem, nomes locais, paleta em execução | Default coerente nas fontes (010) | 75 |
| Design tokens | 1 | Geração, semântica, teste de papéis, ponte Android | – | 100 |
| Tipografia | 1 | Escala, mono separado | Níveis de preview distintos por escala (012), quebra útil a 200% (002) | 50 |
| Cores | 1 | Dois modos, pares Android testados, risco com texto, esquemas gerados | – | 100 |
| Iconografia | 1 | Lucide, marcas próprias, ícone com rótulo em Painéis | Nome contextual PT em ajuda (006) | 75 |
| Espaçamento | 1 | Escala e linhas compactas | Reserva de espaço no compositor e na grade (001–002) | 50 |
| Hierarquia visual | 1 | Risco na aprovação, seleção lateral perceptível | Tipo integral na fila e prioridade do campo (003, 001) | 50 |
| Densidade | 1 | Dois terminais no mínimo, menu agrupado, ajuda sob demanda | Conteúdo inicial amplo no zoom (016) | 75 |
| UX Writing | 1 | Localização em dois idiomas, ações de recuperação | Instrução única e erro conciso (004, 017) | 50 |
| Progressive disclosure | 1 | Detalhes técnicos recolhíveis, dica por foco | Dispensa local, recolhimento com filtro (005, 008) | 50 |
| Menus | 1 | Quatro menus no desktop, atalhos visíveis | Contrato de hunks, agrupamento em Janela (007, 013) | 50 |
| Navegação | 1 | Paleta, modos, trilho recolhível | Área ativa sob ampliação (018) | 75 |
| Consistência de componentes | 1 | Button comum, Overlay compartilhado | Menu convergente, único contrato de tooltip (007, 009) | 50 |
| Interaction design | 1 | Seletor de categorias, foco com dica | Escape local e expansão efetiva (005, 008) | 50 |
| Product polish | 1 | Foco visível, menu com alinhamento de atalhos | Quebra de palavras e comando íntegro (002, 015) | 50 |
| Responsividade | 2 | Menu compacto a 960, área ampliada a 2560 | Preservação do painel a 320 CSS e conteúdo de Settings em zoom (018, 016) | 50 |
| Mobile UX visual | 2 | Ação Revisar visível | Tipo do pedido, grade e compositor a 200% (001–003) | 25 |
| Acessibilidade | 2 | Descrição associada, sinal de risco textual | Nome contextual, saída local da dica (005, 006) | 50 |
| Performance visual | 1 | Virtualização da thread, chunks tardios, medição e orçamento existentes | Estabilidade total no início da amostra CDP (dois shifts sem entrada recente, causa NV) | 75 |
| Testabilidade | 1 | Fixtures de thread, banco isolado, relógio fixo | Seletores vigentes de todos os painéis sondados (014) | 75 |
| Cobertura de regressão visual | 1 | Baselines por SO, workflow de comparação | Tooltip visível e terminal visível no helper geral (e2e/helpers/visual.ts) | 50 |
| Arquitetura frontend | 1 | Base própria, CSS modular, especialização por domínio | Base acíclica (011) | 75 |
| Manutenibilidade | 1 | Geração de temas, panelCatalog | Sincronia de docs e seletores (010, 014) | 50 |
| Governança para agentes | 1 | Carta no repositório, testes de design | Autoridade editorial e alcance obrigatório da varredura (010, 014) | 50 |

## Base de revisão

- [Identidade](OXESPACE_VISUAL_IDENTITY_SPEC.md), [Minimal](OBSIDIAN_MINIMAL_ALIGNMENT.md), [tokens](DESIGN_TOKEN_AUDIT.md) e [arquitetura](CURRENT_DESIGN_SYSTEM_AUDIT.md) sustentam os critérios de presença.
- Os IDs remetem à [matriz](UX_TRACEABILITY_MATRIX.md). Em cobertura de regressão, mascarar elementos voláteis é legítimo. O critério mede apenas a cobertura do helper geral, sem afirmar ausência de testes especializados.
- [Medição](VISUAL_PERFORMANCE_AUDIT.md) registra a amostra usada para estabilidade. Não se inferiu lentidão a partir dos bytes. [Cobertura](VISUAL_SURFACE_INVENTORY.md) distingue exposição de validação. Repetir com as mesmas fixtures e pesos e publicar também quais critérios mudaram.
