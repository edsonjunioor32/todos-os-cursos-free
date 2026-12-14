# Todos os Cursos Free

Catálogo independente de cursos, capacitações e materiais gratuitos para estudar, se qualificar e avançar profissionalmente.

**Site:** https://edsonjunioor32.github.io/todos-os-cursos-free/

O site reúne links externos de dezenas de plataformas (ENAP, FGV, Sebrae, SENAI, Microsoft Learn, Khan Academy, IBM SkillsBuild, entre outras — 35 portais ativos na configuração atual). As condições de gratuidade e de emissão de certificados variam conforme o curso, a turma e a plataforma: alguns oferecem certificado gratuito, outros cobram pela emissão ou não incluem certificação. Consulte sempre a página original antes de começar.

O projeto não possui vínculo com as plataformas listadas e não emite certificados.

## Como o catálogo é atualizado

Uma automação do GitHub Actions (`.github/workflows/refresh-catalog.yml`) roda diariamente às 03h17 (horário de Brasília) e também quando `scripts/`, `data/` ou o próprio workflow mudam na `main`:

1. `scripts/refresh-catalog.mjs` coleta os cursos de cada portal configurado (HTTP estruturado quando a fonte oferece, navegador headless com Playwright nos portais dinâmicos);
2. cada portal é validado (cobertura mínima em relação à coleta anterior); um portal que falha preserva o catálogo anterior dele e é registrado em `degradedSources`, sem derrubar a atualização dos demais;
3. guardas globais impedem publicar um catálogo drasticamente menor que o anterior ou quando a maioria dos portais falha — nesse caso o job falha e abre/comenta a issue "Coleta diária de cursos falhou";
4. o resultado é gravado em `courses.json`, commitado pelo bot e publicado no GitHub Pages.

## Estrutura

- `index.html` — página principal do catálogo (busca, filtros e ordenação);
- `app.js` — lógica do catálogo: busca sem acento, filtros, paginação e renderização dos cards;
- `styles.css` — identidade visual e layout responsivo;
- `theme.js` — alternância entre tema claro e escuro;
- `courses.json` — catálogo publicado (gerado pela coleta; não editar à mão);
- `scripts/refresh-catalog.mjs` — coletor: configuração dos portais, coleta, validação e merge com o catálogo anterior;
- `data/eu-capacito.csv` — lista estática complementar do Eu Capacito;
- `assets/` — imagens do site;
- `.github/workflows/refresh-catalog.yml` — coleta diária, commit do catálogo e publicação;
- `.github/workflows/pages.yml` — publicação independente no GitHub Pages.

## Rodando localmente

O site é estático; basta servir a pasta:

```bash
python3 -m http.server 8000
# abra http://localhost:8000
```

Para rodar o coletor (ele reescreve o `courses.json` e acessa os portais de verdade — leva dezenas de minutos):

```bash
npm install --no-save --no-package-lock playwright@1.65.2
npx playwright install --with-deps chromium
node scripts/refresh-catalog.mjs
```

## Privacidade

O site usa o Google Analytics apenas para estatísticas agregadas de acesso. O projeto não coleta dados pessoais dos visitantes.

## Contribuições e remoção de conteúdo

Sugestões de novos portais, correções e pedidos de remoção de links podem ser abertos como issue neste repositório. Se você representa uma plataforma listada e quer que seus links saiam do catálogo, abra uma issue identificando a plataforma — a remoção é feita desativando a fonte na configuração do coletor.

## Licença

O código deste repositório é distribuído sob a licença [MIT](LICENSE). Os cursos, títulos e marcas pertencem às respectivas plataformas; o catálogo apenas linka para as páginas originais.
