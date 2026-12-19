"""Pellav3 适配器：XLS-R 1B（波形）+ w2v-BERT 2.0（80-bin kaldi fbank）双视图检测器。

- 来源：SpeechAntiSpoofingBenchmarks/Pellav3（MIT 许可；按作者 pellav3_infer.py 封装的 benchmark 版）
  权重 sha256 6a721d66a0b9e1a1011193a66f245a4836dbfc036eb671cd1ff80d6e266d5a73
- 权重：models/pellav3/pellav3_detector.safetensors（6.18GB fp32，1647 张量，strict 加载）
- 网络：models/pellav3/pellav3_net.py（官方参考实现，未改）+ xlsr1b_config.json / w2vbert2_config.json
- 推理口径（官方 windows()）：16k 单声道 → 4s 窗、2s 步长网格（≤4s 单窗，长音频末窗贴齐结尾）
  → 每窗标准化后过双分支 → logit(fake) → 各窗 logit 平均 → sigmoid 得 p_fake（阈值 0.5）
- 设备 CPU（torch 2.5.0+cpu）：权重加载约 21s，单窗推理约 1.8~2s
"""

import importlib.util
import math
import os
from pathlib import Path

import numpy as np
import torch

_DEFAULT_DIR = Path(__file__).resolve().parents[1] / "models" / "pellav3"
_DEFAULT_WEIGHTS = _DEFAULT_DIR / "pellav3_detector.safetensors"
N_TENSORS = 1647


def _sigmoid(x: float) -> float:
    return float(1.0 / (1.0 + math.exp(-x)))


class Pellav3Adapter:
    """加载 Pellav3 权重并给出整段 fake 概率。"""

    def __init__(self, weights_path: str | None = None, model_dir: str | None = None):
        self.model_dir = Path(model_dir or os.environ.get("VG_MODEL_DIR", str(_DEFAULT_DIR)))
        self.weights_path = Path(
            weights_path or os.environ.get("VG_MODEL_WEIGHTS", str(_DEFAULT_WEIGHTS))
        )
        net_file = self.model_dir / "pellav3_net.py"
        if not self.weights_path.is_file():
            raise FileNotFoundError(f"权重文件不存在：{self.weights_path}")
        if not net_file.is_file():
            raise FileNotFoundError(f"网络定义不存在：{net_file}")

        spec = importlib.util.spec_from_file_location("pellav3_net", str(net_file))
        net_mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(net_mod)
        self._net_mod = net_mod

        from safetensors.torch import load_file

        state = load_file(str(self.weights_path))
        if len(state) != N_TENSORS:
            raise RuntimeError(f"权重张量数异常：{len(state)}（期望 {N_TENSORS}）")
        net = net_mod.Detector()
        net.load_state_dict(state, strict=True)
        del state
        net.eval()
        self.net = net

    def _window_starts(self, duration: float) -> list[float]:
        """与官方 pellav3_net.windows() 相同的窗网格：4s 窗、2s 步长、末窗贴齐结尾。"""
        crop = float(getattr(self._net_mod, "CROP_S", 4.0))
        if duration <= crop:
            return [0.0]
        return sorted({
            round(min(k * 2.0, duration - crop), 3)
            for k in range(math.ceil((duration - crop) / 2.0) + 1)
        })

    @torch.no_grad()
    def predict_windows(self, waveform) -> tuple[float, float, list[dict]]:
        """逐窗输出（可解释性）：返回 (p_fake, mean_logit, windows)。

        windows[i] = {start, end, logit, score}，score = sigmoid(logit)。
        整段 p_fake = sigmoid(各窗 logit 均值)，因此每个窗对最终分的贡献是显式可加的：
        mean_logit = (logit_0 + ... + logit_{n-1}) / n。
        """
        x = np.asarray(waveform, dtype=np.float32).reshape(-1)
        duration = len(x) / float(getattr(self._net_mod, "SR", 16000))
        views = self._net_mod.windows(x)
        starts = self._window_starts(duration)
        if len(starts) != len(views):
            starts = [round(i * 2.0, 3) for i in range(len(views))]

        crop = float(getattr(self._net_mod, "CROP_S", 4.0))
        windows: list[dict] = []
        logits: list[float] = []
        for start, v in zip(starts, views):
            t = torch.from_numpy(np.asarray(v, dtype=np.float32))[None]
            logit = float(self.net(t).item())
            logits.append(logit)
            windows.append({
                "start": round(float(start), 2),
                "end": round(min(float(start) + crop, duration), 2),
                "logit": round(logit, 4),
                "score": round(_sigmoid(logit), 4),
            })
        mean_logit = float(np.mean(logits)) if logits else 0.0
        p_fake = _sigmoid(mean_logit)
        return p_fake, mean_logit, windows

    @torch.no_grad()
    def predict_waveform(self, waveform) -> tuple[float, float, list[float]]:
        """16k 单声道 float32 → (p_fake, mean_logit, per_window_logits)。"""
        p_fake, mean_logit, windows = self.predict_windows(waveform)
        return p_fake, mean_logit, [w["logit"] for w in windows]
