"""模型：Pellav3 双视图反欺骗检测器（替代 XLS-R-1B-AntiDeepfake）。

- 权重：server/models/pellav3/pellav3_detector.safetensors（6.18GB，MIT 许可）
  加载与推理口径见 inference/pellav3_adapter.py，网络定义见 models/pellav3/pellav3_net.py
- 输出：整段 fake 概率 [0,1]（官方 windows() 4s 窗 / 2s 步长，各窗 logit 平均后 sigmoid，阈值 0.5）。
- 可解释性：不把整段分铺平成一条直线，而是保留每个滑窗的 logit / 概率
  windows = [{start, end, logit, score}]，时间轴按覆盖该时刻的窗均值生成，
  这样"是哪一段把分数拉高"可以直接从数据里看出来。
- 官方预处理：16k 单声道 → 每 4s 窗去均值 + 20Hz 高通 + -23 LUFS 响度归一 + 补零到 4s。
"""

import logging
import os
from pathlib import Path

import numpy as np

MODEL_ID = "pellav3"
MODEL_VERSION = "pellav3-v1"
FRAME_STEP_SEC = 0.1          # 时间轴采样步长（与前端 t/0.1 取帧分一致）
MODEL_SAMPLE_RATE = 16000
WINDOW_SEC = 4.0              # 官方滑窗长度
WINDOW_HOP_SEC = 2.0          # 官方滑窗步长
FAKE_THRESHOLD = 0.5

# 模型卡（随推理结果返回，前端"判定依据"直接展示，避免黑箱叙事）
MODEL_CARD = {
    "id": MODEL_ID,
    "name": "Pellav3",
    "version": MODEL_VERSION,
    "architecture": "XLS-R 1B（波形视图）+ w2v-BERT 2.0（80 维 fbank 频谱视图）双分支",
    "source": "SpeechAntiSpoofingBenchmarks/Pellav3（MIT 许可）",
    "weightsSha256": "6a721d66a0b9e1a1011193a66f245a4836dbfc036eb671cd1ff80d6e266d5a73",
    "threshold": FAKE_THRESHOLD,
    "thresholdSource": "默认决策边界：二分类 logit 过 sigmoid，0.5 即 logit=0（等概率）；官方推理脚本直接以 0.5 判假，本项目未训练、未用自有样本校准",
    "thresholdCalibrated": False,
    "thresholdNote": "当前 4 条实测样本 logit 均在 ±12 以外（sigmoid 饱和为 0.0000/1.0000），阈值在 0.01~0.99 间取值结果相同，现有样本无法校准；需扩充测试集后按 EER 或漏检成本重定",
    "windowSec": WINDOW_SEC,
    "hopSec": WINDOW_HOP_SEC,
    "aggregation": "逐窗输出 logit → 取平均 → sigmoid 得整段合成概率",
}

_DEFAULT_WEIGHTS = (
    Path(__file__).resolve().parents[1]
    / "models" / "pellav3" / "pellav3_detector.safetensors"
)
WEIGHTS_PATH = Path(os.environ.get("VG_MODEL_WEIGHTS", str(_DEFAULT_WEIGHTS)))

logger = logging.getLogger(__name__)
_session: dict = {}


class ModelNotReady(Exception):
    """模型未加载或权重缺失，对应错误码 MODEL_NOT_READY。"""


def is_loaded() -> bool:
    return _session.get("adapter") is not None


def load_model():
    """懒加载适配器（进程内单例），失败抛 ModelNotReady。"""
    adapter = _session.get("adapter")
    if adapter is not None:
        return adapter

    if not WEIGHTS_PATH.is_file():
        raise ModelNotReady(f"权重文件不存在：{WEIGHTS_PATH}")
    try:
        from inference.pellav3_adapter import Pellav3Adapter
    except Exception as exc:  # 依赖缺失
        raise ModelNotReady(f"依赖缺失：{exc}") from exc
    try:
        adapter = Pellav3Adapter(weights_path=str(WEIGHTS_PATH))
    except Exception as exc:  # 权重加载失败
        raise ModelNotReady(f"权重加载失败：{exc}") from exc

    _session["adapter"] = adapter
    logger.info("模型加载完成：%s (%s)", MODEL_ID, MODEL_VERSION)
    return adapter


def _frames_from_windows(windows: list[dict], duration: float) -> list[tuple[float, float]]:
    """时间轴帧分：每个时刻取覆盖它的滑窗分数均值（无覆盖则取最近窗）。"""
    if not windows:
        return [(0.0, 0.0)]
    n_points = max(1, int(duration / FRAME_STEP_SEC) + 1)
    frames: list[tuple[float, float]] = []
    for i in range(n_points):
        t = i * FRAME_STEP_SEC
        covering = [w["score"] for w in windows if w["start"] <= t <= w["end"]]
        if not covering:
            nearest = min(windows, key=lambda w: min(abs(t - w["start"]), abs(t - w["end"])))
            covering = [nearest["score"]]
        frames.append((round(t, 2), round(float(np.mean(covering)), 4)))
    return frames


def analyze(audio: dict) -> dict:
    """整段分析：返回 modelScore / meanLogit / windows / frames（全部可复核）。"""
    waveform = np.asarray(audio["waveform"], dtype=np.float32)
    if waveform.size < MODEL_SAMPLE_RATE:
        return {"modelScore": 0.0, "meanLogit": 0.0, "windows": [], "frames": [(0.0, 0.0)]}

    p_fake, mean_logit, windows = load_model().predict_windows(waveform)
    duration = len(waveform) / float(audio.get("sample_rate") or MODEL_SAMPLE_RATE)
    return {
        "modelScore": round(float(p_fake), 4),
        "meanLogit": round(float(mean_logit), 4),
        "windows": windows,
        "frames": _frames_from_windows(windows, duration),
    }


def infer_frames(audio: dict) -> list[tuple[float, float]]:
    """兼容旧调用：只返回时间轴 [(t, score)]。"""
    return analyze(audio)["frames"]
