# Build stage
FROM golang:1.26-alpine AS builder

WORKDIR /app

# Copia arquivos de dependências e baixa os módulos
COPY go.mod go.sum ./
RUN go mod download

# Copia o restante do código e a pasta web
COPY . .

# Compila o binário otimizado sem CGO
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
