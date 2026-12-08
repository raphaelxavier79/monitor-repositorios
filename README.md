# Monitoramento de Repositórios Brasileiros

Levantamento periódico, via OAI-PMH, das páginas públicas e da API REST dos próprios repositórios, de quem são, onde estão e em que estado técnico se encontram os repositórios digitais brasileiros: software e versão, endpoint OAI, formatos de metadados (oai_capes, OpenAIRE, mtd2-br…), número de registros, uso de entidades, disponibilidade e mudanças de endereço.

O universo inicial (275 endereços) vem da planilha *RDS Brasil – Versões DSpace* (levantamento de 2024 baseado em Silva, Gibbon e Miranda / IBICT, atualizado manualmente em dez/2025–jan/2026). A primeira coleta automática é de 07/12/2026.

## Como funciona

```
cadastro/repositorios.csv  ──►  coletor (GitHub Actions, todo dia 1º)  ──►  dados/coletas/AAAA-MM-DD/
        ▲                                                                       │
        │ pedidos aprovados                                                     ▼
  issues (adicionar / editar / remover)  ◄──  dash (GitHub Pages)  ◄──  dados/atual.json, serie.json, sugestoes.json
```

- **Cadastro** (`cadastro/repositorios.csv`): mantido pela equipe. Identificação, URL, UF, esfera e natureza de cada repositório. A região não fica gravada: é calculada a partir da UF.
- **Coleta** (`dados/coletas/`): gerada pela máquina e nunca editada à mão. Cada rodada fica numa pasta datada, e o conjunto delas forma a série histórica.
- **Pedidos**: ninguém edita o CSV diretamente. Pelo dash (ou em *Issues → New issue*), a pessoa abre um formulário de **adicionar**, **editar** ou **remover**. Uma Action testa o endereço e comenta o resultado. Quando alguém da equipe põe o rótulo **aprovado**, a alteração entra no cadastro e fica registrada em `cadastro/historico.csv`, com issue, autor e aprovador.
- **Remover não apaga**: o repositório passa a `fora_do_universo`, com motivo e data, e deixa de ser coletado. O histórico das coletas anteriores é preservado.
- **IDs são permanentes** (`RDS001`…): não mudam quando a URL muda, e um repositório novo recebe o próximo número.

## Estrutura

| Caminho | Conteúdo |
|---|---|
| `cadastro/repositorios.csv` | Cadastro (separador `;`, UTF-8) |
| `cadastro/historico.csv` | Registro das alterações aprovadas (criado no primeiro pedido) |
| `referencia/levantamento_manual.csv` | Versões levantadas manualmente na planilha original, usadas como gabarito |
| `coletor/coletar.js` | Coletor: site, REST DSpace (7+ e 5/6), OAI-PMH, descoberta de endpoint e de novo endereço |
| `scripts/agregar.js` | Gera os arquivos do dash a partir do cadastro e das coletas |
| `scripts/pedido.js` | Verifica e aplica os pedidos das issues |
| `scripts/servir.js` | Servidor local para ver o dash antes de publicar |
| `dados/coletas/AAAA-MM-DD/` | `coleta.json` (completo) e `coleta.csv` (tabela plana) de cada rodada |
| `dados/avulsas/` | Verificações pontuais (Action *Verificar repositórios*, repositório recém-incluído ou com URL alterada): atualizam o dash, mas não entram na série histórica |
| `dados/atual.json`, `serie.json`, `sugestoes.json` | O que o dash lê |
| `site/` | O dash (por enquanto, uma versão provisória para validar o fluxo) |

## Configuração (uma vez)

1. **Criar o repositório** no GitHub e enviar estes arquivos para a branch `main`.
2. **Settings → Pages → Source: GitHub Actions.**
3. **Settings → Actions → General → Workflow permissions: Read and write permissions.**
4. **Settings → Secrets and variables → Actions → Variables → New variable**: `CONTATO` com o e-mail que vai no User-Agent da coleta (boa prática com os servidores coletados).
5. **Issues → Labels**: crie os rótulos `cadastro`, `adicionar`, `editar`, `remover` e `aprovado`.
6. **Actions → Publicar dash → Run workflow**, para a primeira publicação.
7. Para testar a coleta: **Actions → Coleta → Run workflow** com `limite` = 5. Testes não são gravados. Com o campo vazio, roda a coleta completa (de 30 a 60 minutos).

Para que outras pessoas aprovem pedidos, convide-as como colaboradoras com papel **Triage** ou superior: só quem tem esse papel consegue pôr o rótulo `aprovado`.

## Verificar um repositório na hora

A situação mostrada no dash é a da data da coleta, e os repositórios oscilam. Para conferir um repositório sem esperar a coleta mensal, vá em **Actions → Verificar repositórios → Run workflow** e informe os IDs (ex.: `RDS132,RDS024`). Em um ou dois minutos o resultado aparece no resumo da Action e no dash, com a data da verificação.

## Rodar localmente

Requer apenas Node.js 18 ou mais recente; não há dependências para instalar.

```bash
node coletor/coletar.js --contato seu@email.br --limite 10    # teste
node coletor/coletar.js --contato seu@email.br                # coleta completa
node coletor/coletar.js --contato seu@email.br --descobrir    # OAI por plataforma e novo endereço
node scripts/agregar.js                                       # atualiza os dados do dash
node scripts/servir.js                                        # http://localhost:8080
```

## Limitações conhecidas

- As Actions rodam em servidores fora do Brasil. Alguns repositórios bloqueiam acesso estrangeiro ou de data center, então os resultados podem diferir de uma coleta feita daqui.
- Repositórios atrás de Anubis ou Cloudflare aparecem como **bloqueados**.
- No DSpace 6 ou anterior, sem meta *generator* nem `/rest`, a versão exata não fica exposta.
- O total de registros vem da API REST (itens públicos) ou do `completeListSize` do OAI, quando informado.
- A descoberta de novo endereço é heurística (links no site da instituição e nomes de host usuais) e só gera **sugestões**. Quem confirma é a equipe.
