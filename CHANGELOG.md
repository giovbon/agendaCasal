# Changelog

## Não lançado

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