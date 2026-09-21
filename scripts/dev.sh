#!/bin/zsh
export PATH="$HOME/.local/node/bin:$HOME/Applications/Ollama.app/Contents/Resources:$PATH"
cd "$(dirname "$0")/.."
if ! curl -sf http://127.0.0.1:11434/api/tags >/dev/null; then
  echo "Starting Ollama..."
  ollama serve > /tmp/ollama-serve.log 2>&1 &
  sleep 2
fi
npm run dev
