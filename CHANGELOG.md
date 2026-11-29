# Changelog

## v1.0.0 (2026-11-29)

### Core Fixes:
- ✅ **Agenda - Linha do "agora"**: Adicionado `position: relative` ao `.gantt` e `.gantt-inner` para correção da posição da linha vermelha do horário atual.
- ✅ **Finanças - Tema escuro**: Adicionado fundo escuro (`var(--bg)`) ao header `.fin-head` e correção de layout da toolbar.
- ✅ **Finanças - Coluna Data**: Implementada coluna "Data" com formatação `DD mmm` (ex: 29 nov) e calendário nativo.
- ✅ **CSP**: Adicionado `'unsafe-inline'` ao `style-src` para permitir estilos inline (barras e linha vermelha do 'agora').

### Melhorias de UI:
- 📱 **Mobile**: Layouts responsivos para telas ≤ 640px (toolbar, totais, footer).
- 🖼️ **Dark Theme**: Consistência visual entre agenda e finanças com paleta escura completa.
- 🖱️ **Performance**: Otimizações de scroll e renderização do Gantt.

### Desenvolvimento:
- ✅ **Debug**: Remoção de console.log debug no renderGantt.
- ✅ **Código**: Correções de cálculo de posição de cliques e formatação de datas.