"""Pellav3 权重下载器：并行分块 + 断点续传 + sha256 校验。

用法（任意工作目录）:
    python code/server/models/pellav3/download_weights.py
    python code/server/models/pellav3/download_weights.py --workers 8 --url <镜像地址>

输出: 同目录 pellav3_detector.safetensors（6,176,734,060 字节，SHA256 6a721d66...d5a73）
断点状态: 同目录 .download_state.json（完成后自动删除）
"""

import argparse
import hashlib
import json
import os
import sys
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "pellav3_detector.safetensors"
STATE = HERE / ".download_state.json"
TOTAL = 6_176_734_060
EXPECTED_SHA = "6a721d66a0b9e1a1011193a66f245a4836dbfc036eb671cd1ff80d6e266d5a73"
DEFAULT_URL = "https://hf-mirror.com/SpeechAntiSpoofingBenchmarks/Pellav3/resolve/main/pellav3_detector.safetensors"


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for buf in iter(lambda: fh.read(64 * 1024 * 1024), b""):
            h.update(buf)
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser(description="Pellav3 权重下载（并行分块、断点续传）")
    ap.add_argument("--url", default=DEFAULT_URL, help="权重直链")
    ap.add_argument("--workers", type=int, default=8, help="并发线程数")
    ap.add_argument("--chunk-mb", type=int, default=16, help="分块大小 MB")
    ap.add_argument("--skip-sha", action="store_true", help="跳过下载后的 sha256 校验")
    args = ap.parse_args()

    url = args.url
    chunk = args.chunk_mb * 1024 * 1024

    # 断点状态：prefix 之前的前缀已落盘；done 为已写完的块序号
    done = set()
    prefix = None
    if STATE.exists():
        try:
            st = json.loads(STATE.read_text())
            prefix = int(st["prefix"])
            done = set(st.get("done", []))
            print(f"resume from state: prefix={prefix} done chunks={len(done)}", flush=True)
        except Exception as exc:  # 状态损坏则从头来
            print(f"state read fail: {exc}", flush=True)
    if prefix is None:
        prefix = min(OUT.stat().st_size, TOTAL) if OUT.exists() else 0
        print(f"fresh start: prefix={prefix}", flush=True)

    chunks = []
    off, idx = prefix, 0
    while off < TOTAL:
        size = min(chunk, TOTAL - off)
        if idx not in done:
            chunks.append((idx, off, size))
        off += size
        idx += 1
    total_chunks = idx

    lock = threading.Lock()
    done_count = [len(done)]
    last_save = [0.0]
    t_start = time.time()

    def save_state_locked():
        STATE.write_text(json.dumps({"prefix": prefix, "done": sorted(done)}))

    def fetch(item):
        ci, off, size = item
        last = None
        for attempt in range(8):
            try:
                req = urllib.request.Request(
                    url,
                    headers={
                        "Range": f"bytes={off}-{off + size - 1}",
                        "User-Agent": "Mozilla/5.0",
                    },
                )
                with urllib.request.urlopen(req, timeout=60) as resp:
                    if resp.status != 206:
                        raise RuntimeError(f"status {resp.status}")
                    buf = resp.read()
                if len(buf) != size:
                    raise RuntimeError(f"short read {len(buf)}/{size}")
                with lock:
                    fh.seek(off)
                    fh.write(buf)
                    fh.flush()
                    done.add(ci)
                    done_count[0] += 1
                    now = time.time()
                    if now - last_save[0] > 3:
                        last_save[0] = now
                        save_state_locked()
                return ci
            except Exception as exc:
                last = exc
                time.sleep(min(2 * (attempt + 1), 10))
        raise RuntimeError(f"chunk {ci} failed: {last!r}")

    print(
        f"need {len(chunks)} chunks, {args.workers} workers, "
        f"remaining {sum(c[2] for c in chunks) / 1e9:.2f} GB",
        flush=True,
    )
    mode = "r+b" if OUT.exists() else "wb"
    with open(OUT, mode) as fh:
        fh.truncate(TOTAL)
        try:
            with ThreadPoolExecutor(max_workers=args.workers) as pool:
                futs = [pool.submit(fetch, c) for c in chunks]
                for fut in as_completed(futs):
                    fut.result()
                    if done_count[0] % 10 == 0 or done_count[0] == total_chunks:
                        pct = done_count[0] / total_chunks * 100
                        print(
                            f"progress: {done_count[0]}/{total_chunks} chunks ({pct:.1f}%) "
                            f"elapsed={time.time() - t_start:.0f}s",
                            flush=True,
                        )
        finally:
            with lock:
                save_state_locked()

    size = OUT.stat().st_size
    print(f"DOWNLOAD_COMPLETE size={size} (expected {TOTAL})", flush=True)
    if size != TOTAL:
        print("SIZE_MISMATCH", flush=True)
        return 1
    if args.skip_sha:
        STATE.unlink(missing_ok=True)
        return 0
    digest = sha256_of(OUT)
    print(f"sha256 = {digest}", flush=True)
    if digest != EXPECTED_SHA:
        print(f"SHA_MISMATCH (expected {EXPECTED_SHA})", flush=True)
        return 1
    STATE.unlink(missing_ok=True)
    print("SHA_MATCH", flush=True)
    return 0


if __name__ == "__main__":
    os.chdir(HERE)
    sys.exit(main())
