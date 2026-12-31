# Nossa Agenda

Agenda de rotina diária para um casal. Visualização em gráfico de Gantt de 24 horas,
duas contas (uma para cada pessoa) e eventos individuais ou do casal.

- Backend em **Go**, com driver SQLite puro (sem cgo).
- Frontend em HTML/CSS/JS puro, embutido no binário — sem build de frontend.
- Dados em um banco **SQLite** de arquivo único (`agenda.db`, modo WAL).

## Rodar

```bash
go run .
```

Acesse <http://localhost:18080>. Na primeira vez o app pede para criar as duas contas
da casa (nome, usuário e senha de cada pessoa).

Para gerar um binário único (frontend embutido):

```bash
go build -o agenda .
./agenda
```

Variáveis de ambiente:

| Variável   | Padrão   | Descrição                          |
|------------|----------|------------------------------------|
| `PORT`     | `18080`   | porta HTTP                         |
| `DATA_DIR` | `data`   | pasta onde ficam os dados          |
| `TRUST_PROXY` | desligado | confia em `CF-Connecting-IP`/`X-Forwarded-For` para o rate limit de login |

Ligue `TRUST_PROXY=1` **somente** quando o app estiver atrás de um proxy confiável
(Cloudflare, nginx, Caddy, Traefik). Sem um proxy na frente, qualquer cliente pode
forjar esses headers; nesse caso o app usa o IP da conexão, que é o comportamento
seguro.

O servidor escuta em `0.0.0.0`, então dá para abrir no celular pelo IP do computador
na mesma rede (ex.: `http://192.168.0.10:18080`).

## Como funciona

### Visualização

Cada dia é desenhado como um Gantt de **24 horas** (00:00 → 24:00), com três faixas:

1. **Pessoa 1** — eventos individuais dela;
2. **Pessoa 2** — eventos individuais dela;
3. **Casal** — eventos compartilhados.

Eventos que se sobrepõem ganham faixas extras automaticamente. Eventos curtos mostram
o nome ao lado da barra. A linha vermelha marca a hora atual (quando o dia é hoje).
Clique em um horário vazio para criar um evento já com aquele horário; clique em um
evento para editar.

### Permissões

- Todo mundo **vê** todos os eventos.
- Você só pode **criar/editar/excluir** os seus eventos individuais e os do **casal**.
- Eventos individuais da outra pessoa abrem em modo somente leitura.

### Finanças

O botão **Finanças** abre o consolidado do mês: lançamentos com data e valor
(negativo = saída), somas personalizadas e uma visão anual.

Quando o valor ainda não é certo, marque a linha como **Valor previsto
(provisão)**. A linha continua guardando a melhor estimativa, mas:

- `Entradas` e `Saídas` somam apenas valores confirmados;
- os chips **A confirmar** e **Saldo previsto** mostram o impacto das provisões;
- o botão ✓ na linha confirma o lançamento (o valor segue editável);
- a visão anual ignora provisões, avisando quantas ficaram de fora.

### Rotina automática

Ao abrir um dia pela primeira vez, se ele estiver vazio, o sistema copia os eventos do
**mesmo dia da semana da semana anterior** (ex.: sábado herda do sábado passado). A
cópia encadeia semana a semana, então a rotina continua mesmo se você ficar um tempo
sem abrir o app.

Um dia visitado não é copiado de novo (assim, apagar todos os eventos de um dia não
faz a rotina voltar). Para repor manualmente, use **Copiar semana passada** no aviso
de dia vazio.

### Atalhos

| Tecla          | Ação                |
|----------------|---------------------|
| `←` / `→`      | dia anterior/próximo|
| `T`            | ir para hoje        |
| `N`            | novo evento         |
| `Esc`          | fechar modal        |

## Dados e backup

Tudo fica em `data/agenda.db` (SQLite, modo WAL) e a chave de assinatura das sessões
em `data/secret`. Para backup, com o app parado, copie a pasta `data/` inteira — ou
use `sqlite3 data/agenda.db ".backup 'backup.db'"`. Para recomeçar do zero, apague a
pasta `data/` e o app volta a pedir a criação das contas.

**Migração do formato antigo:** se ainda existir um `data/agenda.json`, na primeira
execução com o banco vazio o app importa tudo automaticamente (usuários, eventos,
rotina marcada e consolidados financeiros). O JSON original **não é apagado** e fica
como backup; depois de conferir os dados, pode removê-lo.

Senhas são guardadas com PBKDF2-HMAC-SHA256 (120 mil iterações) e as sessões usam
cookies assinados com HMAC-SHA256, válidos por 30 dias.

## Estrutura

```
main.go         entrypoint: embute o front-end e inicia o backend
back/server.go  servidor HTTP, middlewares e arquivos estáticos
back/store.go   persistência em SQLite, cópia semanal da rotina
back/auth.go    hash de senha e cookies de sessão
back/api.go     rotas e regras de permissão
web/            index.html, styles.css, app.js
```

## Testes

```bash
go test ./...   # backend
npm install     # uma vez, para instalar o jsdom
npm test        # fluxo de provisões no front-end (confirmação, edição e resumo)
```

Os testes do front-end carregam o `app.js` e o Tabulator reais em um DOM
simulado e garantem que o resumo muda imediatamente ao confirmar ou editar uma
provisão, sem precisar recarregar a página.
