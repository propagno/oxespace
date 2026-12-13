# Da revisão ao binário

Base [v1.6.14, 585f88d75](https://github.com/propagno/oxespace/tree/585f88d7522266339249a00b0f0dd56cfaf09975). L refere-se a [.github/workflows/release.yml](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/release.yml). Histórico GitHub consultado em 12/12/2026, incluindo versões posteriores. O diff até 9f48321bc não altera esse workflow, electron-builder.yml, scripts/release.mjs nem electron/main/updater.ts.

## Evidência de execução

GET paginado de [tags](https://api.github.com/repos/propagno/oxespace/tags?per_page=100), [releases](https://api.github.com/repos/propagno/oxespace/releases?per_page=100) e [runs do workflow](https://api.github.com/repos/propagno/oxespace/actions/workflows/release.yml/runs?per_page=100). Para repetir, usar gh api --paginate nos três endpoints e agrupar por tag_name, prerelease, immutable, assets e, separadamente, head_branch, conclusion e run_attempt. Os resultados mudam ao longo do tempo.

- 115 tags remotas. Localmente 84 anotadas e 31 leves. v1.6.14 e v1.6.18 anotadas sem bloco de assinatura. Anotação identifica um objeto Git e não autentica o binário.
- 106 releases visíveis entre [v0.1.12](https://github.com/propagno/oxespace/releases/tag/v0.1.12) em 17/05 e [v1.6.18](https://github.com/propagno/oxespace/releases/tag/v1.6.18) em 12/12. 97 estáveis pelo flag, 9 prévias, nenhuma draft, todas immutable=false. Foram 22 com 1 asset, 6 com 2, 6 com 3, 10 com 5, 38 com 9 e 24 com 11. 24 têm APK. A promessa do README:104 não pode ser retroativa. Última prévia observada v0.16.0-beta.8 de 08/10.
- Tags sem release visível por diferença de conjuntos — v1.5.2, v0.9.0, v0.2.12, v0.2.2, v0.1.41, v0.1.37, v0.1.31, v0.1.30 e v0.1.27. Confirmar intenção antes de tratá-las como incidentes. Não preencher retroativamente.
- 89 runs retornados de release.yml, 49 sucessos, 38 falhas e 2 cancelamentos, 12 com mais de uma tentativa (10 na segunda, 2 na terceira). Na série v1.6.* foram 17 sucessos, 16 falhas e 1 cancelamento. Esses registros agregam tentativas por run e não cobrem todas as publicações históricas. Falha de validação antes de expor o produto não mede falha em produção.

|Push v1.6.14 em UTC em 09/12|SHA visto pelo GitHub|Resultado e localização|
|---|---|---|
|[20h54](https://github.com/propagno/oxespace/actions/runs/48403093229)|2ad595e16|Falha no passo de build Android sem assinatura e smoke Linux/Windows|
|[21h37](https://github.com/propagno/oxespace/actions/runs/48411191453)|7106280ef|Falha smoke em ambos e performance Windows|
|[22h23](https://github.com/propagno/oxespace/actions/runs/48419774445)|585f88d75|Sucesso na tentativa 2, release às 23h26|

P1. Três eventos push com o mesmo nome de tag apontaram para commits diferentes. A versão identifica mal as tentativas. Não há prova de substituição de binário já publicado. O passo de build Android também falhou em [v1.6.12](https://github.com/propagno/oxespace/actions/runs/48302356589), junto do shard 4 de aceitação. São recorrências de passos. Atribuir a mesma causa de aplicação ou flakiness requer logs de cada tentativa e repetição no mesmo SHA. Houve 502 na consulta de jobs de 48604571073, 48419774445 e 48220562041, mas o resumo individual de 48419774445 respondeu.

## Trilha operacional

|Etapa|Implementação e limite|
|---|---|
|Preparar|docs/RELEASE_PIPELINE.md:47–94 descreve PR, bump de pacote e lock, notas, CI e merge. scripts/release.mjs:125–138,329–370,418–438 oferece cut, pick, trial, tag anotada, aprovação humana e verify-apk. Os controles locais de notas bilíngues e CI pré-tag não se impõem ao push direto. git ls-tree de 585f88d75 não encontra docs/releases/1.6.14.md nem sua tradução. L441–452 permite notas automáticas.|
|Iniciar|Push de tag ou dispatch sobre tag, concorrência por nome sem cancelamento, L15–33. Autor efetivo depende de permissão para push/dispatch, regras e ambientes. Os nomes release e android-release não provam revisão independente.|
|Resolver|L56–129 iguala versão e tag, valida ancestralidade em main só para estável, aceita commit antigo alcançável. Em android-only não revalida o desktop. P1, Android lê novamente a tag em L212. Usar o SHA do evento em todos os checkouts, falhar se a referência mudar e restringir também prévias.|
|Validar|L131–252 chama CI com performance estrita, roda quatro shards de aceitação Linux e, em estável, Gradle e emulador em paralelo. Falha de Android impede publicação desktop na execução cheia. APK sem assinatura retido um dia.|
|Empacotar|L254–354 restaura build por SO, executa E2E, gera SBOM npm de produção e hashes, valida versão e manifestos. Payload desktop retido 30 dias. Sem evidência de assinatura nativa desktop.|
|Publicar|L357–505 baixa ambos os conjuntos, recalcula SHA256SUMS, atesta EXE/AppImage/DEB e lista, monta draft, baixa e verifica, publica e confirma nove assets. P1, L443–445 sobrescreve assets existentes antes de pedir draft e não exige draft inicial. scripts/verify-release-artifacts.mjs:96–135 lê chaves YAML superiores por regex e condiciona SHA-256 à existência da lista. Exigir lista, esquema completo, todos os files e conjunto exato.|
|Anexar|L507–616 assina APK sem checkout, verifica esquema v2/v3, atesta, espera 36 ciclos de 5 s e envia APK e digest sem sobrescrever. Não compara o certificado à identidade esperada nesse gate. scripts/release.mjs:389–411 faz verificação posterior sob demanda. Timeout, falha de chave ou upload parcial podem deixar release pública incompleta.|
|Consumir|[Distribuição e atualização](DISTRIBUTION_AND_UPDATE_AUDIT.md) detalha os limites da garantia no cliente.|

## Amostra ponta a ponta

[Run 48934116142](https://github.com/propagno/oxespace/actions/runs/48934116142) no SHA 9f48321bc0616ea266f56ea5a4cb77ead388ceec, [tag anotada](https://api.github.com/repos/propagno/oxespace/git/ref/tags/v1.6.18) objeto 358d49f990d44a92c70847687b7394cf934f1f04. [Release](https://api.github.com/repos/propagno/oxespace/releases/tags/v1.6.18) publicada 05h37min38 UTC de 12/12. APK e digest criados às 05h37min40, dois segundos depois. Janela real, mesmo com sucesso.

Obtive os dois manifestos e as duas listas de hashes de v1.6.18 diretamente. Tamanhos e caminhos principais coincidem com a API. Todos os oito SHA-256 desktop e o digest do APK coincidem com os metadados da API. Consulta GET repos/propagno/oxespace/attestations/sha256:{digest} devolveu um registro para cada EXE, APK e SHA256SUMS.txt e HTTP 404 para latest.yml. O manifesto está indiretamente listado no arquivo atestado. Presença de registro e concordância entre metadados do mesmo serviço não verificam assinaturas nem bytes dos instaladores. Não executei os binários.

|Asset|Bytes|SHA-256 da API|
|---|---:|---|
|EXE|135467068|7fe493e9c488a2501cd135c67ad0446887dae59b10fb8a145704e12e32a28e87|
|AppImage|116505445|9d0f9f1709d762e79b092141155282b2183394bcc5f82d0e8faa760eef18429e|
|DEB|116330212|aff341e08bc0bf9ff991b8ddbd48b5611a246e81816c53fbe90ab4781d0b5698|
|APK|5388253|c47c5828a846383b6651cd184897068f7a9034a80fce4e1cdce3b7875fb48def|

## Procedimento proposto de recuperação

1. Registrar SHA, tag, run, tentativa, lista de digests e estágio. Se a tag não tem release, garantir ausência de outro run ativo. Retomar no mesmo SHA após falha transitória. Correção de código exige nova versão. Fazer a validação cara no candidato antes da tag definitiva.
2. Produzir APK assinado em job isolado, sem permissão para editar releases. Um publicador baixa todo o conjunto aprovado, verifica identidade do certificado, versões, hashes e procedência por SHA, completa apenas assets ausentes em draft da mesma execução e revalida após download. Digest divergente bloqueia. Se já publicada e idêntica, encerrar sem escrita. Publicar uma única vez e então habilitar [imutabilidade](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases) para releases futuras. L616 seria incompatível com essa proteção hoje.
3. Falta de registry, runner, Actions ou chave implica suspensão, preservação dos artefatos e alerta ao responsável secundário. Restaurar só de cache verificado ou recomeçar validação inteira após expiração. Enquanto o fluxo atual existir, android-only serve apenas para ausência integral do par e após confirmar tag, SHA e desktop. Upload parcial exige reconciliação humana. Não repetir full sobre release pública.
4. Suspeita de comprometimento exige interromper publicação, restringir credenciais, preservar logs e digests, sinalizar a versão nos canais oficiais, emitir orientação de pausa e distribuir hotfix com nova identidade validada. Não contar com recolhimento de cópias baixadas. Validar recuperação de dados em cópia antes de recomendar reversão. Ensaiar trimestralmente com repositório e chaves de teste. Segundo mantenedor deve conseguir concluir sem máquina pessoal do fundador.
