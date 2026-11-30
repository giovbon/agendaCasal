# Build stage
FROM golang:1.22-alpine AS builder

WORKDIR /app

# Instala dependências de compilação C apenas se precisar de CGO (ex: mattn/go-sqlite3)
# RUN apk add --no-cache gcc musl-dev

# Copia arquivos de dependências primeiro (aproveita o cache do Docker)
COPY go.mod go.sum* ./
RUN go mod download

# Copia o restante do código do projeto
COPY . .

# Compila o binário otimizado sem CGO
# (Se usar mattn/go-sqlite3, troque CGO_ENABLED=0 para CGO_ENABLED=1 e descomente o apk add acima)
RUN CGO_ENABLED=0 go build -ldflags="-w -s" -o agenda .

# Final stage
FROM alpine:3.20

RUN apk --no-cache add ca-certificates tzdata

WORKDIR /app

COPY --from=builder /app/agenda /app/agenda

# Garante pasta de dados
RUN mkdir -p /app/data

EXPOSE 8080

ENV PORT=8080 \
    DATA_DIR=/app/data

VOLUME ["/app/data"]

CMD ["/app/agenda"]
