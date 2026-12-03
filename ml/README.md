# The offline assistant model (WebLLM)

The assistant can run a small language model **inside the browser** (WebGPU) instead of calling Groq. Groq stays as the backup, and the manual
search (retrieval) stays as the knowledge source in both cases. This folder builds and hosts the model.

| Step | File | What it does |
|---|---|---|
| 1 | `build.sh` | Quantizes `Qwen/Qwen2.5-3B-Instruct` to MLC `q4f16_1` (4-bit weights, 4096 context). `MODEL_ID=Qwen/Qwen3-4B bash ml/build.sh` swaps the model. Uses WebLLM's **prebuilt** `.wasm`, nothing is compiled. |
| 2 | `upload.py` | Uploads the folder to Hugging Face Hub and Cloudflare R2 (credentials from environment variables). |
| 3 | `r2-cors.json` | CORS policy for the R2 bucket (GET/HEAD + Range). `upload.py --apply-cors ml/r2-cors.json` applies it. |
| 4 | `js/local-llm.js` | The app side: WebGPU check, download with progress (cached in IndexedDB), Swedish grounded assistant with JSON tool calls. |

Run steps 1-2 on Linux, macOS, WSL or a free Google Colab notebook (CPU is enough for quantization; about 8 GB RAM, 12 GB disk).

```
bash ml/build.sh
export HF_TOKEN=... R2_ACCOUNT_ID=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... R2_BUCKET_NAME=...
python ml/upload.py --dir ml/work/dist/Qwen2.5-3B-Instruct-q4f16_1-MLC --hf-repo <user>/Qwen2.5-3B-Instruct-q4f16_1-MLC --apply-cors ml/r2-cors.json
```

Then give the app the addresses: `upload.py` prints one JSON object; save it as the repository **variable** `LLM_CONFIG` (a public value, not a secret) with your R2 host filled in. The Pages build validates it and writes it into the site. It holds the model id, the R2 and Hugging Face URLs, the prebuilt library URL, the size, and SHA hashes that WebLLM verifies for the config, the tokenizer and the library.

Notes
- WebLLM 0.2.89 reads `tensor-cache.json` (older tools wrote `ndarray-cache.json`; `build.sh` copes with both).
- Objects are cached for a year (`immutable`): a changed model needs a new model id, e.g. `...-MLC-v2`.
- The 3B model needs about 2.5 GB of GPU memory. Phones with less than 6 GB of RAM will usually not manage it; the app keeps Groq as the fallback.
- Check the model licence before publishing a derivative (Qwen2.5-3B uses the Qwen Research licence; the 0.5B/1.5B/7B and Qwen3 models are Apache 2.0).
