# Changelog

## Não lançado

### Estabilidade e manutenção
- ✅ **Rate limit de login sem confiança cega em headers**: `CF-Connecting-IP`/`X-Forwarded-For` só são usados com `TRUST_PROXY=1`; no X-Forwarded-For vale o último item (o que o proxy acrescentou), e headers inválidos caem no IP da conexão. Documentado no README.
- ✅ **Assets ausentes dão 404**: arquivo com extensão que não existe e rota `/api/*` desconhecida não devolvem mais o `index.html` com status 200.
- ✅ **Banco restrito ao dono**: o SQLite é criado com permissão `0600` (antes herdava o umask, normalmente `0644`).
- ✅ **Copiar mês atômico**: novo `POST /api/fin/{ym}/copy` substitui o destino em uma transação no servidor, sem baixar e reenviar o mês inteiro. `POST /api/fin` com `copyFrom` usa o mesmo helper.
- ✅ **Troca rápida de dia**: respostas atrasadas de uma navegação antiga são descartadas, evitando que o dia anterior sobrescreva o dia atual.
- ✅ **Troca rápida de mês no financeiro**: cargas antigas e polling atrasado não aplicam mais dados de outro mês; fechar o modal durante a carga não deixa um intervalo de polling órfão.
- ✅ **Chamadas HTTP com timeout**: requisições travadas falham com mensagem clara em vez de deixar a tela presa; erros de rede também são traduzidos.
- ✅ **Corpo de requisição maior para finanças**: o limite subiu de 64 KiB para 1 MiB, suficiente para copiar um mês com muitos lançamentos, com erro explícito acima disso.
- ✅ **Rate limiter sem vazamento**: buckets de IP antigos são removidos periodicamente.
- ✅ **Encerramento limpo**: timeouts de leitura/escrita no servidor, shutdown gracioso em SIGINT/SIGTERM e fechamento do SQLite.
- ✅ **Normalização de finanças centralizada**: validação de linhas e somas extraída para helpers usados por `save` e `sync`; `gofmt` aplicado.
- ✅ **Testes**: novo teste de corrida na troca de dia e testes de limite de corpo e limpeza do rate limiter.

### Finanças — uso simultâneo
- ✅ **Corrigido: lançamentos e somas que sumiam**. O auto-save enviava o mês inteiro e o servidor substituía tudo; quem salvava por último apagava o que a outra pessoa tinha lançado. Agora o cliente envia só o que mudou (`POST /api/fin/{ym}/sync`) e o servidor grava item por item, sem tocar no restante do mês.
- ✅ **Auto-save serializado**: as alterações são agrupadas (debounce) e só um envio fica em andamento por vez, evitando que respostas fora de ordem restaurem dados antigos.
- ✅ **Atualização automática**: enquanto o financeiro está aberto, a tela busca mudanças da outra pessoa a cada 8s (somente quando não há edição pendente).
- ✅ **Excluir linha** também remove a referência dela das somas personalizadas, sem apagar as somas.

### Finanças — Provisões
- ✅ **Valor previsto**: cada linha pode ser marcada como provisão, guardando o melhor valor estimado. Na tabela, provisões aparecem com `≈` e o selo “previsto”.
- ✅ **Totais separados**: `Entradas` e `Saídas` somam apenas valores confirmados; quando há provisões, aparecem os chips `A confirmar` (líquido previsto) e `Saldo previsto` (confirmado + provisões).
- ✅ **Confirmação em um clique**: o botão ✓ transforma a provisão em lançamento confirmado, mantendo o valor editável. O resumo (`Entradas`, `Saídas`, `Saldo previsto`) e o rodapé da coluna `Valor` são recalculados na hora, inclusive ao confirmar vários seguidos.
- ✅ **Resumo sem refresh**: editar uma linha para provisão (ou voltar) também atualiza o resumo imediatamente. Respostas atrasadas do polling são descartadas para não reverter uma confirmação recente.
- ✅ **Testes de front-end**: `npm test` cobre confirmação, edição e múltiplas confirmações usando o `app.js` e o Tabulator reais em DOM simulado.
- ✅ **Visão anual**: provisões ficam de fora dos gráficos e indicadores, com aviso da quantidade e do valor excluído.
- ✅ **Persistência e cópia**: a marca é preservada no SQLite (com migração automática), no sync incremental e ao copiar meses.

### Organização do código
- ✅ **Backend em `back/`**: store, autenticação, API e servidor HTTP agora vivem no pacote `back`. O `main.go` na raiz só embute o `web/` e inicia o servidor, então `go run .`, `go build .` e a imagem Docker continuam iguais.

### Armazenamento — SQLite
- ✅ **Banco SQLite**: os dados saíram do `agenda.json` para `data/agenda.db` (arquivo único, modo WAL, transações e integridade referencial).
- ✅ **Migração automática**: na primeira execução, se o banco estiver vazio e houver um `agenda.json`, tudo é importado (usuários, eventos, rotina marcada e consolidados financeiros). O JSON original é mantido como backup.
- ✅ **Sem cgo**: driver `modernc.org/sqlite` puro em Go; binário e imagem Docker continuam funcionando sem dependências de sistema.
- ✅ **Testes**: testes de importação, CRUD de eventos, rotina automática, consolidados e caminho com espaços.

### Finanças — Visão anual
- ✅ **Gráfico anual**: entradas (verde) e saídas (vermelho) por mês, com linha de saldo, calculado a partir dos consolidados mensais.
- ✅ **Mapa de calor anual**: calendário do ano com cores graduadas por dia, alternando entre Saldo, Entradas e Saídas.
- ✅ **Navegação por ano** e indicadores do ano (entradas, saídas, saldo e média mensal).
- ✅ **Responsivo**: gráfico adaptado à largura e mapa de calor com rolagem horizontal no celular.

## v1.0.0 (2026-11-29)

### Core Fixes:
- ✅ **Agenda - Linha do "agora"**: Adicionado `position: relative` ao `.gantt` e `.gantt-inner` para correção da posição da linha vermelha do horário atual.
- ✅ **Finanças - Tema escuro**: Adicionado `!important` ao `style-src` e ajustes de layout para evitar conflito com CSS do Tabulator.
- ✅ **Finanças - Layout compacto**: Remoção do filtro de descrição, remoção da coluna categoria e compactação das linhas da tabela financeira para exibir mais registros.
- ✅ **Auto-save**: Implementado auto-save para todas as operações financeiras (linhas, duplicações, exclusões e somas).

### Layout e UI:
- ✅ **Toolbar consolidada**: Botões consolidados na primeira linha para liberar espaço de conteúdo.
- ✅ **Layout compacto**: Linhas mais finas (32px de altura) com padding ajustado para exibir mais registros.
- ✅ **Mobile responsive**: Layouts otimizados para telas menores com layout adaptável.
- ✅ **Espaço máximo**: Footer e header compactados para maximizar área de conteúdo.

### Desenvolvimento:
- ✅ **CSP fix**: Adicionado `'unsafe-inline'` ao `style-src` para permitir estilos inline (barras e linha vermelha do 'agora').
- ✅ **Debug clean**: Remoção de console.log debug no renderGantt.
- ✅ **Código limpo**: Estrutura modular e consistente em todos os arquivos.

### Arquivos principais afetados:
- `web/index.html` - Reorganização da estrutura do modal financeiro.
- `web/app.js` - Lógica de auto-save e atualização de UI.
- `web/styles.css` - Reorganização completa do CSS financeiro com tema escuro consistente.
- `main.go` - Atualização do CSP para permitir estilos inline.