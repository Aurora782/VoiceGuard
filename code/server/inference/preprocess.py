"""音频预处理：16kHz 单声道、能量 VAD、分帧（手册 1.2）。

推理服务独立运行，不依赖 API 层的 app 包。
"""

import numpy as np
import soundfile as sf

TARGET_SR = 16000
FRAME_SEC = 0.025          # VAD 分析窗 25ms
HOP_SEC = 0.01             # 帧移 10ms
MIN_SPEECH_RATIO = 0.10    # 人声帧占比低于此值视为"切不出人声"
SILENCE_DBFS = -45.0
MIN_DYNAMIC_RANGE_DB = 12.0  # 动态范围小于此值视为"无静音结构"（如纯音、持续噪声）


def load_mono(file_path: str, target_sr: int = TARGET_SR):
    """读取音频并转单声道；采样率不符时线性重采样。"""
    data, sr = sf.read(file_path, dtype="float32", always_2d=True)
    y = data.mean(axis=1)

    if sr != target_sr and len(y) > 1:
        target_len = max(1, int(round(len(y) * target_sr / sr)))
        y = np.interp(
            np.linspace(0, len(y) - 1, target_len),
            np.arange(len(y)),
            y,
        ).astype(np.float32)
        sr = target_sr

    return y, sr


def frame_signal(y: np.ndarray, frame_len: int, hop_len: int) -> np.ndarray:
    """把一维信号切成 [n_frames, frame_len] 矩阵。"""
    if len(y) < frame_len:
        return np.zeros((0, frame_len), dtype=np.float32)

    n_frames = 1 + (len(y) - frame_len) // hop_len
    index = np.arange(frame_len)[None, :] + hop_len * np.arange(n_frames)[:, None]
    return y[index]


def energy_db(frames: np.ndarray) -> np.ndarray:
    """逐帧 RMS 转 dBFS。"""
    rms = np.sqrt(np.mean(frames ** 2, axis=1)) + 1e-10
    return 20.0 * np.log10(rms)


def preprocess(file_path: str) -> dict:
    """返回带 VAD 结果的音频对象；切不出人声时抛 ValueError。"""
    y, sr = load_mono(file_path)
    if y.size == 0:
        raise ValueError("音频为空")

    frame_len = int(sr * FRAME_SEC)
    hop_len = int(sr * HOP_SEC)
    frames = frame_signal(y, frame_len, hop_len)
    if frames.shape[0] == 0:
        raise ValueError("音频过短")

    db = energy_db(frames)
    # 自适应阈值：不低于噪声底 +6dB，也不低于绝对静音门限
    noise_floor = float(np.percentile(db, 10))
    loud_level = float(np.percentile(db, 95))
    if loud_level - noise_floor < MIN_DYNAMIC_RANGE_DB:
        # 全程电平平稳（纯音/持续底噪），没有可用的静音结构，不按能量切分
        threshold = SILENCE_DBFS
    else:
        threshold = max(SILENCE_DBFS, noise_floor + 6.0)
    speech_mask = db > threshold
    speech_ratio = float(speech_mask.mean())
    if speech_ratio < MIN_SPEECH_RATIO:
        raise ValueError("未检测到有效语音段")

    return {
        "file_path": file_path,
        "waveform": y,
        "sample_rate": sr,
        "duration_sec": round(y.size / sr, 3),
        "frames": frames,
        "frame_hop_sec": HOP_SEC,
        "frame_times": (np.arange(frames.shape[0]) * HOP_SEC).round(3),
        "energy_db": db,
        "speech_mask": speech_mask,
        "speech_ratio": round(speech_ratio, 4),
    }
