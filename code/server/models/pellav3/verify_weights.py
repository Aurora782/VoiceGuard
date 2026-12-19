"""Pellav3 权重自检：张量数 + strict 加载 + 可选 sha256 + 可选音频样本打分。

用法:
    python code/server/models/pellav3/verify_weights.py
    python code/server/models/pellav3/verify_weights.py --sha256
    python code/server/models/pellav3/verify_weights.py --samples D:/AI黑客松2027/test_audio

打分口径与线上一致：官方 windows() 4s 窗 / 2s 步长 → 各窗 logit 平均 → sigmoid 得 p_fake（阈值 0.5）。
需要用推理环境（inference/.venv：torch、safetensors、soundfile、scipy）。
"""

import argparse
import hashlib
import importlib.util
import sys
import time
from math import gcd
from pathlib import Path

import numpy as np
import torch
from safetensors.torch import load_file

HERE = Path(__file__).resolve().parent
DEFAULT_WEIGHTS = HERE / "pellav3_detector.safetensors"
EXPECTED_SHA = "6a721d66a0b9e1a1011193a66f245a4836dbfc036eb671cd1ff80d6e266d5a73"
N_TENSORS = 1647
AUDIO_EXT = {".wav", ".mp3", ".flac", ".m4a", ".ogg", ".aac"}


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for buf in iter(lambda: fh.read(64 * 1024 * 1024), b""):
            h.update(buf)
    return h.hexdigest()


def load16k(path: Path) -> np.ndarray:
    """soundfile 读取 + scipy 高质量重采样到 16k 单声道（无需 ffmpeg）。"""
    import soundfile as sf
    from scipy.signal import resample_poly

    wav, sr = sf.read(str(path), dtype="float32", always_2d=True)
    wav = wav.mean(axis=1).astype("float32")
    if sr != 16000:
        g = gcd(16000, sr)
        wav = resample_poly(wav, 16000 // g, sr // g).astype("float32")
    return wav


def main() -> int:
    ap = argparse.ArgumentParser(description="Pellav3 权重自检与样本打分")
    ap.add_argument("--weights", default=str(DEFAULT_WEIGHTS))
    ap.add_argument("--sha256", action="store_true", help="额外校验整个权重的 sha256（较慢）")
    ap.add_argument("--samples", default="", help="音频目录：对目录内所有音频打分")
    args = ap.parse_args()

    wp = Path(args.weights)
    if not wp.is_file():
        print(f"权重不存在: {wp}", flush=True)
        return 1

    if args.sha256:
        t = time.time()
        digest = sha256_of(wp)
        ok = digest == EXPECTED_SHA
        print(f"sha256 = {digest} ({'MATCH' if ok else 'MISMATCH'}) [{time.time() - t:.1f}s]", flush=True)
        if not ok:
            return 1

    net_file = HERE / "pellav3_net.py"
    spec = importlib.util.spec_from_file_location("pellav3_net", str(net_file))
    net_mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(net_mod)

    t = time.time()
    state = load_file(str(wp))
    if len(state) != N_TENSORS:
        print(f"张量数异常: {len(state)}（期望 {N_TENSORS}）", flush=True)
        return 1
    net = net_mod.Detector()
    net.load_state_dict(state, strict=True)
    del state
    net.eval()
    params = sum(p.numel() for p in net.parameters()) / 1e6
    print(f"load ok: tensors={N_TENSORS}, params={params:.2f}M, {time.time() - t:.1f}s", flush=True)

    if not args.samples:
        return 0

    sdir = Path(args.samples)
    if not sdir.is_dir():
        print(f"样本目录不存在: {sdir}", flush=True)
        return 1
    files = sorted(p for p in sdir.iterdir() if p.suffix.lower() in AUDIO_EXT)
    if not files:
        print(f"目录内无音频: {sdir}", flush=True)
        return 1

    print(f"\n{'样本':<24} {'时长':>7} {'窗数':>4} {'mean logit':>11} {'p_fake':>8}  判定", flush=True)
    print("-" * 72, flush=True)
    for path in files:
        x = load16k(path)
        views = net_mod.windows(x)
        logits = []
        with torch.no_grad():
            for v in views:
                logits.append(float(net(torch.from_numpy(np.asarray(v, dtype=np.float32))[None]).item()))
        z = float(np.mean(logits))
        p = float(1.0 / (1.0 + np.exp(-z)))
        verdict = "合成" if p >= 0.5 else "真人"
        print(
            f"{path.name:<24} {len(x) / 16000:6.2f}s {len(views):>4} {z:>+11.4f} {p:>8.4f}  {verdict}",
            flush=True,
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
