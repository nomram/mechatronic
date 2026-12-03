#!/usr/bin/env bash
# Quantizes a Qwen instruct model to WebLLM's q4f16_1 MLC format (4-bit weights, 16-bit activations, 4096-token context) and verifies the result.
# It does NOT compile the WebGPU library: WebLLM's prebuilt one (mlc-ai/binary-mlc-llm-libs) matches these exact settings and is referenced by URL.
#
#   bash ml/build.sh                                  # Qwen/Qwen2.5-3B-Instruct  (about 1.8 GB after quantization)
#   MODEL_ID=Qwen/Qwen3-4B bash ml/build.sh           # the swap: nothing else changes
#
# Needs: Linux, macOS or WSL (also works in a free Google Colab notebook: prefix with "!"), Python 3.10+, ~12 GB free disk, ~8 GB RAM.
# The first run installs the MLC tooling when AUTO_INSTALL=1 (default); set AUTO_INSTALL=0 to only check.
#
# Settings (environment variables, all optional):
#   MODEL_ID            Hugging Face model to quantize                          (default Qwen/Qwen2.5-3B-Instruct)
#   CONV_TEMPLATE       MLC conversation template                              (default qwen2 - ChatML, used by Qwen2.5 and Qwen3; check the printed config)
#   WEBLLM_LIB_PREFIX   where the prebuilt .wasm libraries live                (default the mlc-ai/binary-mlc-llm-libs raw URL)
#   WEBLLM_LIB_VERSION  folder of the libraries matching the vendored WebLLM    (default v0_2_87/base - see vendor/web-llm/VERSION)
#   WORK_DIR            where downloads and output go                           (default ml/work)
#   HF_TOKEN            only needed for gated/private source models
set -euo pipefail

MODEL_ID="${MODEL_ID:-Qwen/Qwen2.5-3B-Instruct}"
QUANT="q4f16_1"
CTX=4096
PREFILL=1024
CONV_TEMPLATE="${CONV_TEMPLATE:-qwen2}"
WEBLLM_LIB_PREFIX="${WEBLLM_LIB_PREFIX:-https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/main/web-llm-models/}"
WEBLLM_LIB_VERSION="${WEBLLM_LIB_VERSION:-v0_2_87/base}"
AUTO_INSTALL="${AUTO_INSTALL:-1}"
WORK_DIR="${WORK_DIR:-$(cd "$(dirname "$0")" && pwd)/work}"

SHORT="${MODEL_ID##*/}"                                   # Qwen2.5-3B-Instruct
MODEL_NAME="${SHORT}-${QUANT}-MLC"                        # Qwen2.5-3B-Instruct-q4f16_1-MLC   (this is also the WebLLM model_id)
SRC_DIR="${WORK_DIR}/src/${SHORT}"
OUT_DIR="${WORK_DIR}/dist/${MODEL_NAME}"
WASM_NAME="${SHORT}-${QUANT}_cs1k-webgpu.wasm"            # the prebuilt library is named for context 4k / prefill chunk 1k ("cs1k")
WASM_URL="${WEBLLM_LIB_PREFIX}${WEBLLM_LIB_VERSION}/${WASM_NAME}"

say()  { printf '\n==> %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

# ---- 1. tooling ----------------------------------------------------------------------------------------------------------------------------
say "Checking tools"
PY="$(command -v python3 || command -v python || true)"
[ -n "$PY" ] || fail "Python 3 is required (python3 not found)"
"$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' || fail "Python 3.10 or newer is required"
command -v curl >/dev/null || fail "curl is required"

if ! command -v mlc_llm >/dev/null 2>&1; then
  if [ "$AUTO_INSTALL" = "1" ]; then
    say "Installing the MLC tooling (nightly CPU wheels - quantization does not need a GPU)"
    "$PY" -m pip install --pre -U -f https://mlc.ai/wheels mlc-llm-nightly-cpu mlc-ai-nightly-cpu
    hash -r
  fi
  command -v mlc_llm >/dev/null 2>&1 || fail "mlc_llm not found. Install it: $PY -m pip install --pre -U -f https://mlc.ai/wheels mlc-llm-nightly-cpu mlc-ai-nightly-cpu"
fi
"$PY" -c 'import huggingface_hub' 2>/dev/null || "$PY" -m pip install -q -U huggingface_hub
mlc_llm --help >/dev/null 2>&1 || fail "mlc_llm is installed but does not start"

# ---- 2. download the source model --------------------------------------------------------------------------------------------------------------
say "Downloading ${MODEL_ID} -> ${SRC_DIR}"
mkdir -p "$SRC_DIR" "$(dirname "$OUT_DIR")"
"$PY" - "$MODEL_ID" "$SRC_DIR" <<'PYEOF'
import os, sys
from huggingface_hub import snapshot_download
repo, dest = sys.argv[1], sys.argv[2]
snapshot_download(repo_id=repo, local_dir=dest, token=os.environ.get("HF_TOKEN") or None,
                  allow_patterns=["*.json", "*.safetensors", "*.txt", "*.model", "tokenizer*", "merges.txt", "vocab.json"])
print("downloaded", repo)
PYEOF

# ---- 3. quantize the weights (4-bit weights, 16-bit activations) ----------------------------------------------------------------------------------
say "Converting weights: --quantization ${QUANT}"
rm -rf "$OUT_DIR"; mkdir -p "$OUT_DIR"
mlc_llm convert_weight "$SRC_DIR" --quantization "$QUANT" --output "$OUT_DIR"

# ---- 4. runtime config: context window capped at 4096, prefill chunk 1024 ---------------------------------------------------------------------------
say "Generating mlc-chat-config.json (context ${CTX}, prefill chunk ${PREFILL}, conversation template ${CONV_TEMPLATE})"
mlc_llm gen_config "$SRC_DIR" --quantization "$QUANT" --conv-template "$CONV_TEMPLATE" \
  --context-window-size "$CTX" --prefill-chunk-size "$PREFILL" --output "$OUT_DIR"

# ---- 5. the prebuilt WebGPU library (not compiled here) -------------------------------------------------------------------------------------------
say "Checking the prebuilt WebGPU library"
echo "    ${WASM_URL}"
if curl -fsIL --max-time 30 "$WASM_URL" >/dev/null 2>&1; then
  echo "    reachable"
else
  fail "the prebuilt library was not found at that URL. Check WEBLLM_LIB_VERSION (see vendor/web-llm/VERSION) and that WebLLM has a '${WASM_NAME}' for this model."
fi

# ---- 6. verify the output ------------------------------------------------------------------------------------------------------------------------------------
say "Verifying ${OUT_DIR}"
ERR=0
need() { if [ -s "$OUT_DIR/$1" ]; then echo "    ok   $1"; else echo "    MISSING  $1"; ERR=1; fi; }
need "mlc-chat-config.json"
if   [ -s "$OUT_DIR/tensor-cache.json"  ]; then echo "    ok   tensor-cache.json   (the name WebLLM 0.2.8x reads)"; CACHE_FILE="tensor-cache.json"
elif [ -s "$OUT_DIR/ndarray-cache.json" ]; then echo "    ok   ndarray-cache.json  (older name: also writing tensor-cache.json so current WebLLM finds it)"; cp "$OUT_DIR/ndarray-cache.json" "$OUT_DIR/tensor-cache.json"; CACHE_FILE="ndarray-cache.json"
else echo "    MISSING  tensor-cache.json / ndarray-cache.json"; ERR=1; CACHE_FILE=""; fi
need "tokenizer.json"
[ -s "$OUT_DIR/tokenizer_config.json" ] && echo "    ok   tokenizer_config.json" || echo "    note tokenizer_config.json not present (tokenizer.json alone is enough for WebLLM)"
for f in vocab.json merges.txt; do [ -s "$OUT_DIR/$f" ] && echo "    ok   $f" || echo "    note $f not present (only needed by some tokenizers)"; done

SHARDS=$(find "$OUT_DIR" -maxdepth 1 -name 'params_shard_*.bin' | wc -l | tr -d ' ')
if [ "$SHARDS" -ge 1 ]; then echo "    ok   ${SHARDS} weight shards (params_shard_*.bin)"; else echo "    MISSING  params_shard_*.bin"; ERR=1; fi

"$PY" - "$OUT_DIR" "$CACHE_FILE" "$CTX" "$QUANT" <<'PYEOF' || ERR=1
import json, os, sys
d, cache, ctx, quant = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
cfg = json.load(open(os.path.join(d, "mlc-chat-config.json"), encoding="utf-8"))
bad = []
if cfg.get("context_window_size") != ctx: bad.append(f"context_window_size is {cfg.get('context_window_size')}, expected {ctx}")
if cfg.get("quantization") != quant: bad.append(f"quantization is {cfg.get('quantization')}, expected {quant}")
print(f"    config: quantization={cfg.get('quantization')} context_window_size={cfg.get('context_window_size')} prefill_chunk_size={cfg.get('prefill_chunk_size')} conv_template={cfg.get('conv_template') if isinstance(cfg.get('conv_template'), str) else (cfg.get('conv_template') or {}).get('name')}")
if cache:
    manifest = json.load(open(os.path.join(d, cache), encoding="utf-8"))
    files = sorted({r["dataPath"] for r in manifest.get("records", [])})
    for f in files:
        p = os.path.join(d, f)
        if not os.path.isfile(p) or os.path.getsize(p) == 0: bad.append(f"{cache} lists {f} but it is missing or empty")
    print(f"    {cache}: {len(files)} shard files listed, all present" if not bad else f"    {cache}: {len(files)} shard files listed")
for b in bad: print("    PROBLEM", b)
sys.exit(1 if bad else 0)
PYEOF

[ "$ERR" -eq 0 ] || fail "the output is incomplete (see above)"

# ---- 7. a record the app / uploader can read (model id, library, size and SRI hashes) ----------------------------------------------------------------------
# WebLLM verifies the config, the tokenizer and the WebGPU library against these hashes, so a tampered file on R2 / Hugging Face is refused.
say "Computing integrity hashes"
LIB_FILE="${WORK_DIR}/${WASM_NAME}"
curl -fsSL --max-time 300 -o "$LIB_FILE" "$WASM_URL" || fail "could not download the library to hash it"
"$PY" - "$OUT_DIR" "$LIB_FILE" "$MODEL_NAME" "$MODEL_ID" "$QUANT" "$CTX" "$WASM_URL" "${WORK_DIR}/dist/${MODEL_NAME}.record.json" <<'PYEOF'
import base64, hashlib, json, os, sys
out_dir, lib_file, model_name, source, quant, ctx, wasm_url, record = sys.argv[1:9]
def sri(path):
    return "sha256-" + base64.b64encode(hashlib.sha256(open(path, "rb").read()).digest()).decode()
size = sum(os.path.getsize(os.path.join(out_dir, f)) for f in os.listdir(out_dir) if os.path.isfile(os.path.join(out_dir, f)))
tok = {f: sri(os.path.join(out_dir, f)) for f in ("tokenizer.json", "tokenizer.model") if os.path.isfile(os.path.join(out_dir, f))}
rec = {
    "modelId": model_name, "sourceModel": source, "quantization": quant, "contextWindow": int(ctx),
    "modelLib": wasm_url, "sizeGB": round(size / 1073741824, 2),
    "integrity": {"config": sri(os.path.join(out_dir, "mlc-chat-config.json")), "model_lib": sri(lib_file), "tokenizer": tok},
}
json.dump(rec, open(record, "w", encoding="utf-8"), indent=2)
print("    wrote", record)
PYEOF
rm -f "$LIB_FILE"

BYTES=$(find "$OUT_DIR" -type f -printf '%s\n' 2>/dev/null | awk '{s+=$1} END {print s+0}')
[ "${BYTES:-0}" -gt 0 ] || BYTES=$(du -sk "$OUT_DIR" | awk '{print $1*1024}')
GB=$(awk -v b="$BYTES" 'BEGIN { printf "%.2f", b / 1073741824 }')
say "Done: ${MODEL_NAME}  -  ${GB} GB in ${OUT_DIR}"
echo "    prebuilt library: ${WASM_URL}"
echo "    next: python ml/upload.py --dir \"${OUT_DIR}\" --hf-repo <user>/${MODEL_NAME}   (see ml/README.md)"
