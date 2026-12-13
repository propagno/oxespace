# Roadmap para aprovação

A wave 0 absorve todos os P1. A base de QA começa junto. Numeração das demais indica dependência de consolidação. Correções e gates são propostas. Não há mudança funcional nesta entrega.

## Wave 0 · Baseline e contenção

**Objetivo e entrega** — Fluxos críticos com fonte ampliada, zoom, foco e cobertura de painéis. **Dependências** — Nenhuma. **GAP-UX** — 001, 002, 005, 007, 014, 018.

**Migração** — Fixar fixtures. Corrigir cada P1 isoladamente, antecipando o mínimo de 3, 7 e 9. **Risco e rollback** — Perda de atalhos ou contexto. Reverter só a composição afetada mantendo teste de reprodução.

**Aceite** — Reproduzir seis falhas antes e passar cada aceite depois.

## Wave 1 · Marca

**Objetivo e entrega** — Default e carta do produto. **Dependências** — 0, catálogo. **GAP-UX** — 010.

**Migração** — Atualizar fonte editorial e validar perfil limpo. **Risco e rollback** — Tema escolhido sobrescrito. Reverter documentação sem migrar preferência.

**Aceite** — Mesmo default em carta, código e perfil.

## Wave 2 · Tokens

**Objetivo e entrega** — Escala tipográfica, contraste e estados. **Dependências** — 1. **GAP-UX** — 012.

**Migração** — Comparar níveis de preview e gerar artefatos por plataforma. **Risco e rollback** — Impacto em títulos legados. Restaurar mapeamento e regenerar.

**Aceite** — H1/H2 reconhecíveis em temas claro e escuro e lint verde.

## Wave 3 · Primitivas

**Objetivo e entrega** — Ajuda, nome acessível, Tooltip e Menu. **Dependências** — 0,2. **GAP-UX** — 006, 009, 011.

**Migração** — Isolar dependência, preservar exports, migrar Settings primeiro. **Risco e rollback** — Foco ou portal instável. Reativar adaptador por consumidor.

**Aceite** — Sem novo ciclo e S08–10 com PT/EN.

## Wave 4 · Informação

**Objetivo e entrega** — Editar, Janela, pareamento e falhas. **Dependências** — 1,3. **GAP-UX** — 004, 013, 017.

**Migração** — Conciliar nomes por intenção, preservar IDs de comando e contexto de custo. **Risco e rollback** — Perda de descoberta. Restaurar grupos e traduções anteriores.

**Aceite** — Paridade de atalhos, consequência preservada e sem repetição comprovada.

## Wave 5 · Composições

**Objetivo e entrega** — SettingsCenter, navegação e orientação em zoom. **Dependências** — 3,4. **GAP-UX** — 016.

**Migração** — Aplicar seletor adaptativo antes de generalizar para outros painéis. **Risco e rollback** — Escopo incorreto. Voltar a abas preservando busca e seleção.

**Aceite** — S11 e S34 em ambos os escopos.

## Wave 6 · Execução e MCP

**Objetivo e entrega** — Inspeção de comandos e escolha de tools. **Dependências** — 3,5 e correlação técnica para eventos. **GAP-UX** — 008, 015.

**Migração** — Migrar miniatura e picker separadamente, conservar decisão explícita. **Risco e rollback** — Aprovação equivocada. Reverter apresentação e manter caminho de revisão completa.

**Aceite** — S22 e S39 sem alterar permissões.

## Wave 7 · Android e janelas

**Objetivo e entrega** — Fila, aviso, paridade e rotação. **Dependências** — 0,3,5. **GAP-UX** — 003.

**Migração** — Completar adaptações após contenção de thread e terminal. Testar fonte e IME. **Risco e rollback** — Regressão por orientação. Reverter por tela sem desfazer correção crítica.

**Aceite** — S02, S15, S19, S33 e S36 em aparelho.

## Wave 8 · Acabamento e inclusão

**Objetivo e entrega** — Revalidar estados, atalhos, motion e feedback. **Dependências** — 0–7 por fluxo. **GAP-UX** — reteste de 001–009, 015–018.

**Migração** — Revisão conjunta com QA e pessoas usuárias, ajustar animações por estado. **Risco e rollback** — Feedback ausente. Restaurar estado estático anterior.

**Aceite** — NVDA, TalkBack, redução e erro com evidência humana.

## Wave 9 · Governança

**Objetivo e entrega** — Bloqueio progressivo e catálogo executável. **Dependências** — Iniciar junto de 0, promover após estabilização. **GAP-UX** — prevenção e reteste de 010, 011, 014.

**Migração** — Ativar gates informativos e depois obrigatórios por cenário. **Risco e rollback** — Ruído de runner. Voltar só o comparador instável a aviso, com responsável.

**Aceite** — Teste negativo de gate, reexecuções estáveis e exceções com validade.

## Definition of Done por wave

Os componentes, arquivos e cenários de cada wave são os das respectivas linhas da [matriz](UX_TRACEABILITY_MATRIX.md), inclusive para retestes. Na 8 acrescentar src/ui, e2e/visual e as telas Compose exercitadas. Na 9 incluir .github/workflows/ci.yml, visual.yml, testes de design, catálogo e ponteiros de agentes. Exigir revisão de produto e engenharia, antes/depois versionado, teste de interação, teclado e toque conforme plataforma, evidência de temas, rollback ensaiado e nenhum P1 aberto no escopo. Distinguir pendência de plataforma de aprovação. Não trocar a baseline para encobrir uma falha.
