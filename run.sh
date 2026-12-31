#!/usr/bin/env bash
set -e

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

PORT="${PORT:-18080}"

echo "==> Verificando portas em uso (porta $PORT)..."
if command -v lsof >/dev/null 2>&1; then
    PIDS=$(lsof -ti:"$PORT" 2>/dev/null || true)
    if [ -n "$PIDS" ]; then
        echo "--> Fechando processos antigos na porta $PORT (PIDs: $PIDS)..."
        kill -9 $PIDS 2>/dev/null || true
        sleep 0.5
    fi
fi

echo "==> Compilando e iniciando Nossa Agenda..."
go run .
