# Matriz de plataformas

Referência [585f88d75](https://github.com/propagno/oxespace/tree/585f88d7522266339249a00b0f0dd56cfaf09975). Distinguir promessa em README.md:96–116 e docs/PLATFORM_SPEC.md:24–36 de evidência em [.github/workflows/release.yml:198–354](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/release.yml#L198-L354). Publicação observada em [v1.6.14](https://github.com/propagno/oxespace/releases/tag/v1.6.14) e [v1.6.18](https://github.com/propagno/oxespace/releases/tag/v1.6.18). Nenhum SO foi homologado presencialmente nesta auditoria.

|Produto declarado|Compile e pacote|Instalação, execução e integração|Atualização, remoção e confiança|Limite de validação|
|---|---|---|---|---|
|Windows 10+ x64|Windows Server 2022, Electron e daemon Rust, NSIS EXE|Por usuário, escolhe destino, atalhos Desktop e Iniciar, smoke com cópia do pacote|Updater e blockmap, uninstall no ensaio install-over. Sem Authenticode declarado|Server não representa Windows 10/11 cliente, SmartScreen e políticas corporativas|
|Linux x64 AppImage|Ubuntu 22.04, Rust e Electron|Execução direta, permissões e ambiente gráfico. ensaio por extração|Auto somente com APPIMAGE, remoção do arquivo e retenção de perfil a testar. SHA e proveniência|README:101 diz qualquer distro, PLATFORM_SPEC:29 restringe a glibc. Extração não exercita montagem real, FUSE ou Wayland|
|Ubuntu/Debian amd64|Ubuntu 22.04, DEB|Instalação pelo gerenciador com privilégios, entrada desktop, postinst para sandbox e dependências alternativas GTK, ATK e ALSA|Nova instalação via gerenciador, remoção testável, sem repositório APT assinado no fluxo|Nome alternativo t64 não comprova 24.04 ou Debian real|
|Android 9+ companion|Gradle compile/target 37, min 28. APK em estáveis|Emulador API 36 Google APIs x86_64 com build minificado de teste, pareamento LAN e aprovação dependem de permissões e bloqueio local|Instalação externa pelo usuário, atualização com identidade de assinatura compatível, desinstalação pelo SO|Sem evidência deste gate em API mínima, ARM físico, instalação do APK final, migração ou remoção|
|Windows ARM64 e Linux ARM64|Sem alvo oficial|NV|NV|Exigiriam compilar e validar módulos nativos, daemon, shell e instalador|
|macOS Intel e Apple Silicon|Sem matriz ou pacote oficial|NV|NV|Exigiriam runners, permissões, assinatura e notarização por arquitetura|
|iOS|README:116 declara inexistente|Não aplicável|Não aplicável|Sem proposta de inclusão|

## O que o verde mede

- electron-builder.yml:140–164,164–256 configura fuses, better-sqlite3 e node-pty fora do ASAR, WASM, ícones, MCP bridge em disco, daemon por plataforma e instaladores. .github/actions/package-electron/action.yml:45–63,96–164 usa publish never e habilita inspeção apenas na cópia para testes. e2e/packaged-win.spec.ts:15–34 e e2e/packaged-linux.spec.ts:10–29 registram cenários comuns e de memória e fuses. A cópia não equivale ao instalador final executado em perfil limpo.
- .github/workflows/ci.yml:403,661–669 ensaia banco em shard 1. .github/workflows/manual-ops.yml:351–595 instala versão anterior, semeia perfil, recompila candidato, testa atualização, recusa de schema mais novo, restauração e remoção. Linux usa Ubuntu 22.04 com matriz deb/appimage e APPIMAGE_EXTRACT_AND_RUN=1. PR só ativa esse plano se alterar e2e/release/upgrade-over-*. O [run 48929726643](https://github.com/propagno/oxespace/actions/runs/48929726643) passou Windows sobre v1.6.17, Linux pulado, head_sha 3f03da525. A release v1.6.18 aponta para 9f48321bc. Não há vínculo obrigatório desse ensaio aos mesmos bytes publicados.
- mobile/android/app/build.gradle.kts:11–19 e mobile/android/RELEASING.md:72–76 explicam diferença entre minificado com chave de teste e versão distribuída. release.yml:237–245 procura contagem começando de 3 a 9 e skipped=0 em XML. Isso é frágil com dez testes e vários arquivos. Validar classes, nomes e totais por parser.

## Aceite recomendado antes de ampliar a promessa

|Fronteira|Ensaio mínimo sem credenciais reais|Bloquear se|
|---|---|---|
|Terminal e processos|PowerShell e cmd com CRLF, bash com LF, resize PTY, cancelamento e fechamento com neto. native/oxe-pty-daemon/src/job.rs:1–7 diferencia Job Object e grupo de processos Unix|Sobrar descendente, travar ou corromper Unicode|
|Git e filesystem|Repositório com espaços, acentos e worktree em outro diretório, separadores, case e symlink, arquivo em uso no Windows|Operação sair da raiz, afetar outra worktree ou perder alterações|
|Ambiente, IPC e providers|Processo iniciado por atalho com PATH mínimo, Git ausente, CLIs simulados, node/npx e uvx opcionais, bridge MCP e reconexão após reinício. docs/PLATFORM_SPEC.md:89–98|A ausência de integração impedir boot, ampliar autorização ou perder evento|
|Distribuição|VM descartável com usuário padrão, instalar mesmos bytes, criar perfil, atualizar N−1 e última LTS de teste quando existir, matar durante download, restaurar cópia, remover|Falhar assinatura, sandbox, preservação de dados ou limpeza de atalhos|
|Mobile|Emuladores API 28 e alvo, APK final assinado, parear pela LAN, negar permissão, bloquear tela, reconectar, atualizar e revogar pareamento|Aprovar sem autenticação, perder identidade ou expor sessão|

Bloquear stable com a matriz já distribuída. Rodar variações de desktop cliente, Ubuntu 24.04, Debian e Android físico por campanha antes de anunciar compatibilidade ampla. Se recursos limitados, declarar exatamente as configurações testadas. Não há falha de usuário por SO comprovada só pelos erros de smoke descritos na [auditoria de releases](RELEASE_ENGINEERING_AUDIT.md).
