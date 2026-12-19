"""可解释特征：高频残差 / 静音分布 / 相位不连续 / 频谱伪影（手册 4.4）。

约束：这些特征并非合成语音独有——有损压缩、网络传输、降噪都会造成类似异常。
因此只作为"定位线索 + 解释依据"，不单独作为判据。

humanText 由 API 层统一补全（app/services/inference_client.py），此处不重复维护话术。
"""

import numpy as np

from inference.preprocess import HOP_SEC, energy_db, frame_signal

HIGH_BAND_HZ = 6000.0
WINDOW_SIZE = 512
PHASE_JUMP_RAD = 1.5        # 相邻帧主频相位跳变阈值
COMB_AUTOCORR = 0.55        # 频谱梳状（周期性伪影）判定阈值
MAX_EVIDENCE = 4


def extract_features(audio: dict) -> list[dict]:
    """返回结构化证据列表：[{kind, start, end, confidence}]。"""
    y = audio["waveform"]
    sr = audio["sample_rate"]
    hop_samples = max(1, int(sr * HOP_SEC))

    spectrum = _stft(y, WINDOW_SIZE, hop_samples)
    if spectrum.shape[0] == 0:
        return []

    evidence: list[dict] = []
    evidence.extend(_high_freq_residual(spectrum, sr, HOP_SEC))
    evidence.extend(_silence_stats(audio))
    evidence.extend(_phase_discontinuity(spectrum, HOP_SEC))
    evidence.extend(_spectral_artifact(spectrum, HOP_SEC))

    evidence.sort(key=lambda item: item["start"])
    return evidence[:MAX_EVIDENCE]


def _stft(y: np.ndarray, window_size: int, hop_samples: int) -> np.ndarray:
    frames = frame_signal(y, window_size, hop_samples)
    if frames.shape[0] == 0:
        return np.zeros((0, window_size // 2 + 1), dtype=np.complex64)
    window = np.hanning(window_size).astype(np.float32)
    return np.fft.rfft(frames * window, axis=1)


def _runs(values: np.ndarray, threshold: float, hop_sec: float, limit: int = 2):
    """找出连续超阈值的区间，按峰值降序取前 limit 段。"""
    runs: list[tuple[float, float, float]] = []
    start = None
    peak = 0.0

    for index, value in enumerate(values):
        time = index * hop_sec
        if value >= threshold:
            if start is None:
                start = time
                peak = float(value)
            else:
                peak = max(peak, float(value))
        elif start is not None:
            runs.append((round(start, 2), round(time, 2), peak))
            start = None
            peak = 0.0

    if start is not None:
        runs.append((round(start, 2), round(len(values) * hop_sec, 2), peak))

    runs.sort(key=lambda item: item[2], reverse=True)
    return runs[:limit]


def _high_freq_residual(spectrum: np.ndarray, sr: int, hop_sec: float) -> list[dict]:
    freqs = np.fft.rfftfreq((spectrum.shape[1] - 1) * 2, 1.0 / sr)
    band = freqs >= HIGH_BAND_HZ
    if not band.any():
        return []

    magnitude = np.abs(spectrum)
    total = magnitude.sum(axis=1) + 1e-9
    ratio = magnitude[:, band].sum(axis=1) / total

    median = float(np.median(ratio))
    threshold = max(median * 1.8, float(np.percentile(ratio, 85)))
    if threshold <= 0:
        return []

    return [
        {
            "kind": "high_freq_residual",
            "start": start,
            "end": end,
            "confidence": round(min(1.0, peak / max(threshold, 1e-6) / 2), 4),
            "metric": f"高频能量占比峰值 {peak:.2f}，全段中位 {median:.2f}，判定线 {threshold:.2f}",
        }
        for start, end, peak in _runs(ratio, threshold, hop_sec)
    ]


def _silence_stats(audio: dict) -> list[dict]:
    # 直接复用 VAD 结论：VAD 已按动态范围区分"真静音"与"全程平稳信号"
    speech_mask = audio["speech_mask"]
    if speech_mask.size == 0:
        return []

    silent = ~speech_mask
    ratio = float(silent.mean())
    if ratio <= 0.35:
        return []

    index = np.flatnonzero(silent)
    hop_sec = audio["frame_hop_sec"]
    return [{
        "kind": "silence_stats",
        "start": round(float(index[0]) * hop_sec, 2),
        "end": round(float(index[-1] + 1) * hop_sec, 2),
        "confidence": round(min(1.0, ratio), 4),
        "metric": f"静音时长占比 {ratio * 100:.0f}%，阈值 35%",
    }]


def _phase_discontinuity(spectrum: np.ndarray, hop_sec: float) -> list[dict]:
    if spectrum.shape[0] < 3:
        return []

    dominant = np.argmax(np.abs(spectrum), axis=1)
    phase = np.angle(spectrum[np.arange(spectrum.shape[0]), dominant])
    jump = np.abs(np.angle(np.exp(1j * np.diff(phase))))

    # 稳定信号（如纯音）本身就有固定的相位推进量，只检测"相对中位数的突变"
    baseline = float(np.median(jump))
    anomaly = np.abs(jump - baseline)
    index = np.flatnonzero(anomaly > PHASE_JUMP_RAD)
    if index.size == 0:
        return []

    max_jump = float(jump[index].max())
    confidence = round(min(1.0, max_jump / np.pi), 4)
    return [{
        "kind": "phase_discontinuity",
        "start": round(float(index[0]) * hop_sec, 2),
        "end": round(float(index[-1] + 1) * hop_sec, 2),
        "confidence": confidence,
        "metric": f"主频相位最大跳变 {max_jump:.2f} rad，全段基线 {baseline:.2f} rad，阈值 {PHASE_JUMP_RAD:.1f} rad",
    }]


def _spectral_artifact(spectrum: np.ndarray, hop_sec: float) -> list[dict]:
    """频谱自相关检测梳状结构：合成/拼接常留下规则周期性伪影。"""
    magnitude = np.abs(spectrum)
    if magnitude.shape[0] == 0:
        return []

    normalized = magnitude / (magnitude.sum(axis=1, keepdims=True) + 1e-9)
    comb = np.zeros(normalized.shape[0], dtype=np.float32)
    for index, row in enumerate(normalized):
        auto = np.correlate(row, row, mode="full")[row.size - 1:]
        auto = auto / (auto[0] + 1e-9)
        if auto.size > 40:
            comb[index] = float(auto[3:40].max())

    threshold = max(COMB_AUTOCORR, float(np.percentile(comb, 90)))
    return [
        {
            "kind": "spectral_artifact",
            "start": start,
            "end": end,
            "confidence": round(min(1.0, peak), 4),
            "metric": f"频谱自相关峰值 {peak:.2f}，阈值 {threshold:.2f}",
        }
        for start, end, peak in _runs(comb, threshold, hop_sec, limit=1)
    ]
