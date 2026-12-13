# OxeSpace Visual Identity Specification

Proposta para aprovação • evidência documental e código do checkout em [Resumo](UX_EXECUTIVE_SUMMARY.md). A grafia institucional encontrada na marca é **OXESpace**. Preservar a grafia dos nomes de modos, IDs e CLIs. Reconhecimento espontâneo por usuários permanece não verificável.

## Qual referência prevalece

Há uma divergência histórica importante. `docs/design/brand.md:3–6` registra a retirada da paleta Mandacaru em 1.6.3. O commit `fe728fbc2` registra essa decisão. Os commits `55e3eabf5` e `b3a190c53` documentam a evolução dos temas sergipanos em 1.6.4 e 1.6.5. A orientação atual em `DESIGN.md:7–12` coincide com `src/design/mode.ts:20,87` e Android `mobile/android/app/src/main/java/com/oxespace/mobile/settings/PhonePreferences.kt:27–28`. **Mandacaru é a escolha de fábrica**. O identificador técnico `default` designa a alternativa Minimal. Recomenda-se marcar o trecho antigo como histórico e testar perfil limpo, preferência persistida e valor inválido. Preservar escolhas salvas.

## Assinaturas que devem sobreviver à troca de tema

|Elemento|Fonte e significado documentado|Aplicação proposta e limite|
|---|---|---|
|Nome e Ramo|Oxe, expressão nordestina segundo `docs/design/brand.md:10`. `src/design/brand.ts:8–38` compõe tronco e braços assimétricos em cinco segmentos arredondados, grade 48, raio 4.|Conservar o mesmo path nos ícones, carregamento e chrome. Validar contorno monocromático a 16, 24 e 48 px. Evitar redesenhos por feature.|
|Geometria dos modos|`src/design/icons/README.md:3` registra a retirada de espinhos e raios. Oito desenhos próprios incluem History como controle temporal, Agora como arcos e OxeCode como terminal.|Manter leitura funcional a 24 px, testar alinhamento óptico com Lucide. Conservar marcas de provedores separadas da gramática de comandos.|
|Mandacaru e Xingó|`src/design/themeIdentity.ts:45–95` associa flor e sertão ao primeiro e cânions de Canindé de São Francisco ao segundo.|Materialidade pela escolha da paleta. Reservar a narrativa para personalização e descobertas opcionais.|
|Terracota e Orla de Atalaia|Mesma fonte, linhas 142–150 e 162–185. Cerâmica de Carrapicho e arcos da Orla em **Aracaju** são referências explícitas.|Manter origem e subtítulos em pt-BR e inglês. Evitar transformar texturas em fundo de leitura de código.|
|Xilogravura|Linhas 223–224 incluem versos sobre cordel e Aracaju.|Preservar a composição editorial no ponto de descoberta. Não transportar versos para erros, alertas de custo ou permissões.|

A identidade está incorporada ao sistema. Além do texto e do símbolo, o tema modifica decisões reutilizadas por diversas telas. Em `src/styles/theme-atmosphere.css:92–115`, Mandacaru muda dois raios e dá tratamento próprio à barra de título e aos estados vazios. Existe também conteúdo ornamental. Sua função é criar reconhecimento secundário, com preferência de movimento respeitada. Os significados acima são declarações do projeto. Autenticidade percebida, referências históricas citadas em easter eggs e preferências culturais exigem validação própria.

## Fronteira de aprovação

* **Leitura primeiro.** Inter para interface e IBM Plex Mono para código. Preferir peso, ritmo e contraste antes de aumentar títulos. Validar a mesma tarefa nos dois modos e nas duas densidades da [escala](DESIGN_TOKEN_AUDIT.md).
* **Acento serve à ação.** Identidade de workspace, aprovação, atenção, sucesso e falha conservam papéis distintos. Exigir símbolo ou texto de estado em escala de cinza. Evitar preencher todas as ações com cor de marca.
* **Materialidade com limites.** A carta sugere 2,5%–6,5% para atmosferas. O gradiente da barra começa com mistura de 11% de acento e termina em 7% (linhas 97–103). A concentração no ponto da mistura e a opacidade final composta são grandezas distintas. Revisar a amostra final sobre texto em vez de inferir conformidade pelo número.
* **Silêncio durante trabalho.** Congelar mascotes ociosos e manter acesso ao estado sem animação. Preservar detalhes de primeira execução. Rejeitar mascote animado em listas, clichês regionais em cada ação, cartões promocionais no editor e jargão local em decisões irreversíveis.
* **Teste de reconhecimento recomendado.** Mostrar recortes sem título de shell, thread e aprovação em Mandacaru, Atalaia e Minimal a desenvolvedores locais e externos. Perguntar o produto percebido, onde está a seleção e o que exige ação. Registrar confusões separadas por tema antes de mudar marca ou geometria.
