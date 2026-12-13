# Versões e canais

Escopo de observação [v1.6.14](https://github.com/propagno/oxespace/tree/585f88d7522266339249a00b0f0dd56cfaf09975). As regras abaixo são propostas para aprovação.

## Fontes e divergências

|Contrato|Evidência|Decisão|
|---|---|---|
|Aplicação|package.json:3 e package-lock.json:3,9 em 1.6.14. electron/main/services/app-info.ts:3–14 importa o pacote. electron-builder.yml:164–238 deriva nomes. Tag v1.6.14 e release coincidem|Manter package.json como fonte e validar o lock, About, nome e metadados internos de cada binário, feed e tag no mesmo check|
|Android|mobile/android/app/build.gradle.kts:17–19,121–125 usa ANDROID_VERSION_NAME ou 1.4.0. release.yml:224–230 injeta a versão. Fórmula major × 10000 + minor × 100 + patch|O valor local diverge. Derivar a versão local ou distingui-la como desenvolvimento. 1.6.100 e 1.7.0 colidem em 10700. Validar minor e patch menores que 100 e crescimento contra o último APK. Antes do limite, migrar para sequência monotônica independente|
|Rust|native/oxe-pty-daemon/Cargo.toml:3 e native/crates/oxed-protocol/Cargo.toml:3 em 0.1.0|Manter versões internas até distribuição separada, associar ao SHA da aplicação no inventário|
|MCP|electron/main/services/mcp.service.ts:106,657–665 e mcp-http-transport.ts:5,169–173 usam protocolo 2025-06-18. clientInfo 0.1.0 também em mcp-http-probe.ts:59|Separar identidade de cliente e protocolo. Documentar se 0.1.0 identifica cliente independente ou derivar do pacote. Cobrir negociação e rejeição de versão não suportada, pois string presente não basta|
|Android remoto|mobile/android/protocol/src/main/kotlin/com/oxespace/mobile/protocol/RemoteProtocol.kt:15–24 fixa v1. session/SessionProtocol.kt:91,128 negocia hello|Compatibilidade bilateral entre telefone e desktop anteriores e candidatos|
|Thread e preferências|shared/types/thread.ts:48–53 define envelope v2 legível com payloads v1. electron/main/updater.ts:114–130 normaliza JSON sem versão explícita|Golden fixtures antigas, campos novos opcionais, preservar leitura e documentar defaults. Introduzir versão de configuração ao primeiro formato incompatível|
|Banco|electron/main/db/index.ts:12–18 e migrations/118_channels_agents_and_access.sql. docs/PLATFORM_SPEC.md:50 ainda diz 073|Gerar referência ou remover número volátil, checar ordem e restauração|
|Política|docs/COMPATIBILITY.md:7–14 apresenta 0.x como atual, docs/PLATFORM_SPEC.md:181–189 reconhece 1.0. Notas nem sempre presentes no commit, conforme [histórico](RELEASE_ENGINEERING_AUDIT.md)|Consolidar política 1.x e índice gerado de docs/releases. Uma versão sem notas de migração quando necessárias falha no PR|

## Regras propostas

- VER-01. O PR de release MUST declarar patch para correção compatível, minor para função compatível e major para remoção ou mudança incompatível de contrato público. Mudança interna de schema migrada sem perda não exige major automaticamente. Evita inferência por volume de mudanças. Comparar contratos e aprovar a classificação pelo mantenedor.
- VER-02. Cada contrato externo MUST ter fixture da versão anterior e mudança incompatível MUST informar substituto, janela e migração. Suportar ao menos uma minor de transição SHOULD ser a regra, com exceção de segurança documentada. Cobrir dados antigos, replay, permissões e versões de CLIs. A CI deve recusar remoção silenciosa. Distinguir anúncio de descontinuação da remoção.
- VER-03. Uma tag oficial MUST identificar um único SHA durante toda sua existência. Um candidato alterado MUST NOT usar tag anterior. Exigir revisão de origem e regras de tag também em beta. Confirmar a igualdade no planejamento e imediatamente antes da publicação. A reutilização histórica justifica o bloqueio.
- VER-04. Os únicos formatos aceitos SHOULD ser X.Y.Z e X.Y.Z-beta.N em SemVer estrito. release.yml:63,94–100 deriva canal por letras, app-info.ts:14 reconhece alpha, beta e rc e updater.ts:110,172–174 escolhe apenas beta/latest. Um sufixo numérico pode cair em latest e rc pode produzir rc.yml sem canal correspondente. Cobrir esses casos por testes negativos comuns ao produtor e consumidor.
- VER-05. A promoção MAY aproveitar bytes somente quando versão, canal embutido, assinatura e digest coincidirem. O publicador MUST transportar os mesmos bytes de draft a público. De beta.N para estável a versão muda e exige novo build e novos gates para evitar divergência entre About, arquivo e feed.

## Operação proporcional

|Canal|Público, origem e frequência|Gates e entrega|Retenção e update|
|---|---|---|---|
|Stable|Usuários, SHA revisado em main, tag vX.Y.Z sob demanda|CI estrita, aceite, instalação N−1, assinatura aplicável, inventário completo, release GitHub pública|Preservar versão e evidências de longo prazo. Desktop latest, Android e DEB manuais|
|Beta|Opt-in desktop, candidato revisado, vX.Y.Z-beta.N só diante de risco funcional específico|Mesmos gates desktop e privilégios isolados, prerelease GitHub, nenhum APK obrigatório|Manter metadados e binários enquanto houver instalações suportadas. Feed beta e retorno somente a estável superior|
|Desenvolvimento ou preview interno|Autor e revisão, SHA de PR, sob demanda|Build sem segredos, smoke e link do run, sem tag pública|7 dias propostos, updater desativado, sem promoção direta|
|Nightly|Sem canal público proposto. Rotina de testes agendados não implica produto distribuído|Se aparecer demanda de testadores, último SHA verde de main, smoke, identidade segregada e escopo interno|7 dias propostos, sem feed stable. Reavaliar custo e uso após um mês|

## Automação de notas

Manter scripts/release.mjs e PR de release revisável. Padronizar apenas título de squash de PR comum por Conventional Commits e sinalização explícita de breaking change. Gerar rascunho por categorias de .github/release.yml e revisar manualmente migração, requisitos e idiomas. O merge de integração de release pode preservar múltiplos commits. Evitar commitlint obrigatório para commits intermediários.

|Alternativa|Critério de adoção|
|---|---|
|GitHub generated notes e revisão|Escolha agora, já há fallback em release.yml:447–452. Complementar com links e alertas de impacto. Não deixar bypass para notas obrigatórias|
|Release Please|Próxima opção se bumps e notas consumirem tempo recorrente. Piloto apenas de PR, sem segunda autoridade sobre tags ou publicação|
|Changesets|Benefício principal quando vários pacotes tiverem ciclos públicos independentes|
|semantic-release|Inferência e publicação automática exigiriam adaptar aprovação, tag e binários multiplataforma. Pouco ganho imediato|
|Release Drafter|Rascunho contínuo útil se triagem por labels for estável e o resumo nativo insuficiente, evitando dois geradores|
