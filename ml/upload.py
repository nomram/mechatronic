#!/usr/bin/env python3
"""Uploads a quantized MLC model folder (the output of ml/build.sh) to Hugging Face Hub and to Cloudflare R2.

    python ml/upload.py --dir ml/work/dist/Qwen2.5-3B-Instruct-q4f16_1-MLC --hf-repo <user>/Qwen2.5-3B-Instruct-q4f16_1-MLC --apply-cors ml/r2-cors.json

Credentials come ONLY from environment variables (never from arguments or files that could be committed):
    HF_TOKEN               Hugging Face token with write access
    R2_ACCOUNT_ID          Cloudflare account id
    R2_ACCESS_KEY_ID       R2 API token (S3 access key id)
    R2_SECRET_ACCESS_KEY   R2 API token (S3 secret)
    R2_BUCKET_NAME         the bucket

Layout on R2: <model_id>/resolve/main/<file>. WebLLM appends "resolve/main/" to a model URL (the same layout as Hugging Face), so the R2
URL you put in js/config.js is  https://<your-r2-public-host>/<model_id>/  and the fallback is  https://huggingface.co/<user>/<model_id>/ .

Every R2 object gets  Cache-Control: public, max-age=31536000, immutable  - so a changed model MUST get a NEW model id / folder name
(for example ...-MLC-v2); re-uploading different weights under the same name would leave browsers with stale cached shards.

Dependencies (only for the real upload, not for --dry-run):  pip install boto3 huggingface_hub
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

CACHE_CONTROL = "public, max-age=31536000, immutable"
CONTENT_TYPES = {
    ".json": "application/json",
    ".bin": "application/octet-stream",
    ".wasm": "application/wasm",
    ".txt": "text/plain; charset=utf-8",
    ".model": "application/octet-stream",
    ".md": "text/markdown; charset=utf-8",
}
SKIP_NAMES = {".DS_Store", "Thumbs.db"}


# ---- pure helpers (no network, no third-party imports: importable and testable) ---------------------------------------------------------
def content_type(path: str) -> str:
    ext = os.path.splitext(path)[1].lower()
    return CONTENT_TYPES.get(ext) or mimetypes.guess_type(path)[0] or "application/octet-stream"


def iter_files(folder: Path) -> list[tuple[Path, str]]:
    """(absolute path, POSIX relative path) for every regular file, sorted; hidden files and OS junk are skipped."""
    out = []
    for p in sorted(folder.rglob("*")):
        rel = p.relative_to(folder)
        if p.is_file() and p.name not in SKIP_NAMES and not any(part.startswith(".") for part in rel.parts):
            out.append((p, rel.as_posix()))
    return out


def r2_key(model_id: str, rel: str) -> str:
    """Object key on R2: <model_id>/resolve/main/<file>  (the layout WebLLM expects)."""
    if not model_id or "/" in model_id or model_id.startswith("."):
        raise ValueError(f"bad model id: {model_id!r}")
    if rel.startswith("/") or ".." in rel.split("/"):
        raise ValueError(f"bad relative path: {rel!r}")
    return f"{model_id}/resolve/main/{rel}"


def check_complete(folder: Path) -> list[str]:
    """What is missing from a model folder (an empty list means it is complete)."""
    problems = []
    if not (folder / "mlc-chat-config.json").is_file():
        problems.append("mlc-chat-config.json")
    if not ((folder / "tensor-cache.json").is_file() or (folder / "ndarray-cache.json").is_file()):
        problems.append("tensor-cache.json (or ndarray-cache.json)")
    if not list(folder.glob("params_shard_*.bin")):
        problems.append("params_shard_*.bin")
    if not (folder / "tokenizer.json").is_file():
        problems.append("tokenizer.json")
    return problems


def load_cors(path: Path) -> list[dict]:
    data = json.loads(path.read_text(encoding="utf-8"))
    rules = data["CORSRules"] if isinstance(data, dict) else data
    if not isinstance(rules, list) or not rules:
        raise ValueError("the CORS file must be a list of rules (or an object with CORSRules)")
    return rules


def human(n: int) -> str:
    return f"{n / 1073741824:.2f} GB" if n >= 1073741824 else f"{n / 1048576:.1f} MB"


# ---- Hugging Face ----------------------------------------------------------------------------------------------------------------------------------
def upload_hf(folder: Path, repo_id: str, private: bool, dry: bool) -> None:
    print(f"\n[Hugging Face] {repo_id}  ({'private' if private else 'public'})")
    if dry:
        print("  dry run: nothing uploaded")
        return
    from huggingface_hub import HfApi  # imported here so --dry-run and the pure helpers need no dependencies

    token = os.environ["HF_TOKEN"]
    api = HfApi(token=token)
    api.create_repo(repo_id=repo_id, repo_type="model", private=private, exist_ok=True)
    api.upload_folder(
        folder_path=str(folder), repo_id=repo_id, repo_type="model", commit_message=f"Upload {folder.name}",
        ignore_patterns=[".*", "*.record.json", "__pycache__/*"],
    )
    print(f"  done: https://huggingface.co/{repo_id}")


# ---- Cloudflare R2 ----------------------------------------------------------------------------------------------------------------------------------
def r2_client():
    import boto3
    from botocore.config import Config

    kwargs = dict(signature_version="s3v4", retries={"max_attempts": 8, "mode": "standard"}, s3={"addressing_style": "path"})
    try:  # newer botocore adds checksum headers R2 does not need; older versions do not know these options
        cfg = Config(request_checksum_calculation="when_required", response_checksum_validation="when_required", **kwargs)
    except TypeError:
        cfg = Config(**kwargs)
    return boto3.client(
        "s3", endpoint_url=f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com", region_name="auto",
        aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"], aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"], config=cfg,
    )


def upload_r2(folder: Path, model_id: str, force: bool, dry: bool, workers: int) -> None:
    bucket = os.environ["R2_BUCKET_NAME"]
    files = iter_files(folder)
    total = sum(p.stat().st_size for p, _ in files)
    print(f"\n[Cloudflare R2] bucket {bucket}, prefix {model_id}/resolve/main/  ({len(files)} files, {human(total)})")
    if dry:
        for p, rel in files[:8]:
            print(f"  would upload {r2_key(model_id, rel)}  [{content_type(rel)}]  {human(p.stat().st_size)}")
        if len(files) > 8:
            print(f"  ... and {len(files) - 8} more")
        print("  dry run: nothing uploaded")
        return
    from boto3.s3.transfer import TransferConfig
    from botocore.exceptions import ClientError

    s3 = r2_client()
    transfer = TransferConfig(multipart_threshold=64 * 1024 * 1024, multipart_chunksize=32 * 1024 * 1024, max_concurrency=4)

    def one(item):
        path, rel = item
        key, size = r2_key(model_id, rel), path.stat().st_size
        if not force:
            try:
                if s3.head_object(Bucket=bucket, Key=key)["ContentLength"] == size:
                    return rel, "skipped (same size already there)", size
            except ClientError as e:
                if e.response.get("Error", {}).get("Code") not in ("404", "NoSuchKey", "NotFound"):
                    raise
        s3.upload_file(str(path), bucket, key, ExtraArgs={"ContentType": content_type(rel), "CacheControl": CACHE_CONTROL}, Config=transfer)
        return rel, "uploaded", size

    done = 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for fut in as_completed([pool.submit(one, it) for it in files]):
            rel, what, size = fut.result()
            done += 1
            print(f"  [{done}/{len(files)}] {rel}  {human(size)}  {what}")

    # verify: every file must now be on R2 with the right size
    remote = {}
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=f"{model_id}/resolve/main/"):
        for obj in page.get("Contents", []):
            remote[obj["Key"]] = obj["Size"]
    bad = [rel for p, rel in files if remote.get(r2_key(model_id, rel)) != p.stat().st_size]
    if bad:
        raise SystemExit(f"verification FAILED for {len(bad)} file(s): {', '.join(bad[:5])}")
    print(f"  verified: {len(files)} files, {human(total)}")


def apply_cors(cors_file: Path, dry: bool) -> None:
    rules = load_cors(cors_file)
    print(f"\n[Cloudflare R2] CORS from {cors_file}: {len(rules)} rule(s), origins {sorted({o for r in rules for o in r.get('AllowedOrigins', [])})}")
    if dry:
        print("  dry run: not applied")
        return
    r2_client().put_bucket_cors(Bucket=os.environ["R2_BUCKET_NAME"], CORSConfiguration={"CORSRules": rules})
    print("  applied")


# ---- main ----------------------------------------------------------------------------------------------------------------------------------------------
def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dir", required=True, type=Path, help="model folder produced by ml/build.sh")
    ap.add_argument("--model-id", help="folder name on R2 and WebLLM model_id (default: the folder's name)")
    ap.add_argument("--hf-repo", default=os.environ.get("HF_REPO"), help="Hugging Face repo, <user>/<name> (or env HF_REPO)")
    ap.add_argument("--hf-private", action="store_true", help="make the Hugging Face repo private (the browser fallback then cannot read it)")
    ap.add_argument("--skip-hf", action="store_true")
    ap.add_argument("--skip-r2", action="store_true")
    ap.add_argument("--apply-cors", type=Path, metavar="FILE", help="also apply this CORS policy (ml/r2-cors.json) to the R2 bucket")
    ap.add_argument("--force", action="store_true", help="re-upload R2 objects even if the same size is already there")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--dry-run", action="store_true", help="show what would happen; upload nothing, need no credentials")
    a = ap.parse_args(argv)

    folder = a.dir.resolve()
    if not folder.is_dir():
        print(f"not a folder: {folder}", file=sys.stderr)
        return 2
    missing = check_complete(folder)
    if missing:
        print("the model folder is incomplete, missing: " + ", ".join(missing), file=sys.stderr)
        return 2
    model_id = a.model_id or folder.name

    need = []
    if not a.dry_run:
        if not a.skip_hf:
            need += ["HF_TOKEN"]
        if not a.skip_r2 or a.apply_cors:
            need += ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME"]
    absent = [n for n in need if not os.environ.get(n)]
    if absent:
        print("missing environment variables: " + ", ".join(absent), file=sys.stderr)
        return 2
    if not a.skip_hf and not a.hf_repo:
        print("--hf-repo <user>/<name> is required (or --skip-hf)", file=sys.stderr)
        return 2

    print(f"model folder: {folder}  ({human(sum(p.stat().st_size for p, _ in iter_files(folder)))}), model id: {model_id}")
    if not a.skip_hf:
        upload_hf(folder, a.hf_repo, a.hf_private, a.dry_run)
    if not a.skip_r2:
        upload_r2(folder, model_id, a.force, a.dry_run, a.workers)
    if a.apply_cors:
        apply_cors(a.apply_cors, a.dry_run)

    record_file = folder.parent / f"{model_id}.record.json"
    record = json.loads(record_file.read_text(encoding="utf-8")) if record_file.is_file() else {}
    llm = {
        "modelId": model_id,
        "modelUrls": ["https://<your-r2-public-host>/" + model_id + "/", f"https://huggingface.co/{a.hf_repo or '<user>/' + model_id}/"],
        "modelLib": record.get("modelLib", "<run ml/build.sh first: it writes " + record_file.name + ">"),
        "integrity": record.get("integrity", {}),
        "sizeGB": record.get("sizeGB", 0),
        "contextWindow": record.get("contextWindow", 4096),
    }
    print("\nSet this as the repository VARIABLE LLM_CONFIG (Settings > Secrets and variables > Actions > Variables); replace <your-r2-public-host>:")
    print(json.dumps(llm, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
