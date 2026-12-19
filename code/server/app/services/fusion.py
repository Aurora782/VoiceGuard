"""判定组装与解释：模型滑窗分 → 风险分 + 置信区间 + 可复核依据（手册 4.5）。

口径（与 config.py 一致）：
- 风险分 = MODEL_WEIGHT × 模型合成概率 + FEATURE_WEIGHT × 证据分，当前 0.8 / 0.2（模型:声学 = 8:2）
- 模型为主证据；声学线索分取各区间置信度最大值，按 0.2 权重辅助校正并用于定位与人工复核
  （声学规则为手写经验规则，有损压缩/降噪也会触发，权重与规则均未校准）
- explanation 把整条依据链摊开：模型卡、滑窗数、逐窗分、峰值窗、代入后的算式、阈值档位
- 模型链路不可用时，本模块提供纯声学规则降级结果，并在 explanation.engine 明确标注
"""

import logging

import numpy as np
import soundfile as sf

from app.config import (
    EVIDENCE_TEXT,
    EXPLANATION_CAVEAT,
    FALLBACK,
    FALLBACK_MODEL_VERSION,
    FEATURE_WEIGHT,
    MODEL_FAKE_THRESHOLD,
    MODEL_WEIGHT,
    RISK_HIGH_THRESHOLD,
    RISK_MID_THRESHOLD,
    THRESHOLD_INFO,
)

logger = logging.getLogger(__name__)

_RULE_MODEL_CARD = {
    "id": "acoustic-rules",
    "name": "纯声学规则（降级）",
    "version": FALLBACK_MODEL_VERSION,
    "architecture": "不调用深度模型：16k 单声道 → 0.1s 帧 → 高频能量占比逐帧打分",
    "source": "内置规则（server/app/services/fusion.py）",
    "weightsSha256": "",
    "threshold": MODEL_FAKE_THRESHOLD,
    "thresholdSource": "降级规则沿用 0.5 作分界，纯经验值，与深度模型的默认决策边界无关",
    "thresholdCalibrated": False,
    "windowSec": FALLBACK["frame_sec"],
    "hopSec": FALLBACK["frame_sec"],
    "aggregation": "逐帧分数取均值",
}

_DEGRADED_CAVEAT = (
    "推理服务不可用，当前为纯声学规则降级结果：只统计高频能量占比，"
    "可靠性明显低于深度模型，仅作参考，请重新检测或人工核实。"
)


def _level(score: float) -> tuple[str, str]:
    if score >= RISK_HIGH_THRESHOLD:
        return "high", "高风险"
    if score >= RISK_MID_THRESHOLD:
        return "medium", "中风险"
    return "low", "低风险"


def fuse(model_frames: list[dict], feature_intervals: list[dict],
         model_score: float | None = None,
         windows: list[dict] | None = None,
         engine: str = "pellav3",
         model_info: dict | None = None) -> dict:
    """汇总模型分与证据，输出风险分、置信区间和完整解释对象。"""
    scores = [float(f["score"]) for f in model_frames if "score" in f]
    if model_score is None:
        model_score = sum(scores) / len(scores) if scores else 0.0
    model_score = max(0.0, min(1.0, float(model_score)))

    confidences = [float(e.get("confidence", 0.0)) for e in feature_intervals]
    evidence_score = max(confidences) if confidences else 0.0

    overall = MODEL_WEIGHT * model_score + FEATURE_WEIGHT * evidence_score
    overall = round(max(0.0, min(1.0, overall)), 4)

    windows = windows or []
    series = [float(w.get("score", 0.0)) for w in windows] or scores
    ci_low, ci_high = _interval(series, overall)

    explanation = _build_explanation(
        engine=engine,
        model_score=model_score,
        evidence_score=evidence_score,
        evidence_intervals=feature_intervals,
        overall=overall,
        windows=windows,
        model_info=model_info,
    )

    return {
        "overallScore": overall,
        "ciLow": round(ci_low, 4),
        "ciHigh": round(ci_high, 4),
        "modelScore": round(model_score, 4),
        "explanation": explanation,
    }


def _build_explanation(engine: str, model_score: float, evidence_score: float,
                       evidence_intervals: list[dict], overall: float,
                       windows: list[dict], model_info: dict | None) -> dict:
    level, level_text = _level(overall)
    degraded = engine != "pellav3"
    info = model_info or (_RULE_MODEL_CARD if degraded else {
        "id": "pellav3",
        "name": "Pellav3",
        "version": "pellav3-v1",
        "threshold": MODEL_FAKE_THRESHOLD,
    })
    threshold = float(info.get("threshold", MODEL_FAKE_THRESHOLD))

    peak_window = None
    window_above = 0
    if windows:
        peak = max(windows, key=lambda w: float(w.get("score", 0.0)))
        peak_window = {
            "start": float(peak.get("start", 0.0)),
            "end": float(peak.get("end", 0.0)),
            "score": round(float(peak.get("score", 0.0)), 4),
            "logit": round(float(peak.get("logit", 0.0)), 4),
        }
        window_above = sum(1 for w in windows if float(w.get("score", 0.0)) >= threshold)

    formula = (
        f"风险分 = {MODEL_WEIGHT:.1f} × 模型合成概率 + {FEATURE_WEIGHT:.1f} × 声学线索分"
        "（模型:声学 = 8:2，声学为手写规则、未校准）"
        if not degraded
        else f"降级模式：风险分 = {FALLBACK['frame_sec']:g}s 帧高频能量占比均值"
    )

    # 阈值来源逐条透出：模型阈值用实际模型卡里的说明，其余用 config.THRESHOLD_INFO
    model_threshold_source = info.get("thresholdSource") or next(
        (item["source"] for item in THRESHOLD_INFO if item["key"] == "modelFake"), ""
    )
    threshold_info = []
    for item in THRESHOLD_INFO:
        row = dict(item)
        if row["key"] == "modelFake":
            row["value"] = threshold
            row["source"] = model_threshold_source
        threshold_info.append(row)

    return {
        "engine": engine,
        "engineName": "Pellav3 深度模型" if not degraded else "纯声学规则（降级）",
        "degraded": degraded,
        "formula": formula,
        "modelScore": round(model_score, 4),
        "modelWeight": MODEL_WEIGHT,
        "modelContribution": round(MODEL_WEIGHT * model_score, 4),
        "evidenceScore": round(evidence_score, 4),
        "evidenceWeight": FEATURE_WEIGHT,
        "evidenceContribution": round(FEATURE_WEIGHT * evidence_score, 4),
        "evidenceCount": len(evidence_intervals),
        "evidenceRole": "辅助校正项（权重 0.2），并用于定位可疑片段与人工复核",
        "riskScore": overall,
        "modelVerdict": "fake" if model_score >= threshold else "real",
        "threshold": threshold,
        "level": level,
        "levelText": level_text,
        "thresholds": {
            "high": RISK_HIGH_THRESHOLD,
            "mid": RISK_MID_THRESHOLD,
            "modelFake": threshold,
        },
        "thresholdInfo": threshold_info,
        "thresholdNote": info.get("thresholdNote") or ("" if not degraded else "降级规则无训练与校准，仅作占位"),
        "windowCount": len(windows),
        "windowAbove": window_above,
        "peakWindow": peak_window,
        "model": info,
        "caveat": _DEGRADED_CAVEAT if degraded else EXPLANATION_CAVEAT,
    }


def _interval(scores: list[float], overall: float) -> tuple[float, float]:
    """由滑窗分（或降级帧分）的分位数估置信区间，并保证包含 overall。"""
    if not scores:
        return overall, overall

    ordered = sorted(scores)
    if len(ordered) < 3:
        low, high = ordered[0], ordered[-1]
    else:
        low = ordered[int(0.1 * (len(ordered) - 1))]
        high = ordered[int(0.9 * (len(ordered) - 1))]

    return max(0.0, min(low, overall)), min(1.0, max(high, overall))


def fuse_features_only(file_path: str) -> dict:
    """降级方案：不调模型，只用本地声学特征规则打分（结果标注 engine=acoustic-rules）。"""
    cfg = FALLBACK
    y, sr = _load_mono(file_path, cfg["sample_rate"])
    times, hf_ratio, rms = _frame_stats(y, sr, cfg["frame_sec"], cfg["high_band_hz"])
    if not times:
        raise ValueError("音频过短，无法提取帧级特征")

    frames = [
        {"t": t, "score": round(min(1.0, ratio / cfg["hf_scale"]), 4)}
        for t, ratio in zip(times, hf_ratio)
    ]
    evidence = _build_evidence(times, hf_ratio, rms, cfg)
    fused = fuse(
        frames,
        evidence,
        model_score=float(np.mean([f["score"] for f in frames])),
        windows=[],
        engine="acoustic-rules",
    )

    return {
        "frames": frames,
        "evidence": evidence,
        "windows": [],
        "modelScore": fused["modelScore"],
        "overallScore": fused["overallScore"],
        "confidenceInterval": [fused["ciLow"], fused["ciHigh"]],
        "explanation": fused["explanation"],
        "modelVersion": FALLBACK_MODEL_VERSION,
    }


def _load_mono(file_path: str, target_sr: int):
    """读取音频并转单声道；采样率不符时做线性重采样（降级链路精度足够）。"""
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


def _frame_stats(y: np.ndarray, sr: int, frame_sec: float, high_band_hz: float):
    """逐帧计算高频能量占比与 RMS。"""
    hop = max(1, int(sr * frame_sec))
    window = np.hanning(hop)
    freqs = np.fft.rfftfreq(hop, 1.0 / sr)
    hf_mask = freqs >= high_band_hz

    times: list[float] = []
    hf_ratios: list[float] = []
    rms_list: list[float] = []
    for start in range(0, len(y) - hop + 1, hop):
        seg = y[start:start + hop]
        spectrum = np.abs(np.fft.rfft(seg * window))
        total = float(spectrum.sum()) + 1e-9
        times.append(round(start / sr, 2))
        hf_ratios.append(float(spectrum[hf_mask].sum()) / total)
        rms_list.append(float(np.sqrt(np.mean(seg ** 2))))
    return times, hf_ratios, rms_list


def _build_evidence(times, hf_ratio, rms, cfg) -> list[dict]:
    """把规则命中点整理成结构化证据（最多 4 条）。"""
    evidence: list[dict] = []

    if hf_ratio:
        median = float(np.median(hf_ratio))
        threshold = max(median * 1.6, float(np.percentile(hf_ratio, 90)))
        for start_sec, end_sec, peak in _runs(times, hf_ratio, threshold, cfg["frame_sec"]):
            # 稳定信号（纯音/底噪）全程占比一致，不应被判为异常区间
            if peak <= median * 1.3:
                continue
            evidence.append({
                "kind": "high_freq_residual",
                "start": start_sec,
                "end": end_sec,
                "confidence": round(min(1.0, peak / (cfg["hf_scale"] * 2)), 4),
                "metric": f"高频能量占比峰值 {peak:.2f}，全段中位 {median:.2f}",
                "humanText": EVIDENCE_TEXT["high_freq_residual"],
            })

    silent = [t for t, value in zip(times, rms) if value < cfg["silence_rms"]]
    if silent and len(silent) / len(times) > cfg["silence_ratio_warn"]:
        evidence.append({
            "kind": "silence_stats",
            "start": silent[0],
            "end": round(silent[-1] + cfg["frame_sec"], 2),
            "confidence": round(min(1.0, len(silent) / len(times)), 4),
            "metric": f"静音时长占比 {len(silent) / len(times) * 100:.0f}%",
            "humanText": EVIDENCE_TEXT["silence_stats"],
        })

    evidence.sort(key=lambda item: item["start"])
    return evidence[:4]


def _runs(times, values, threshold, frame_sec, limit: int = 2):
    """找出连续超阈值的区间，按峰值从高到低取前 limit 段。"""
    runs: list[tuple[float, float, float]] = []
    start = None
    peak = 0.0

    for t, value in zip(times, values):
        if value >= threshold:
            if start is None:
                start = t
                peak = value
            else:
                peak = max(peak, value)
        elif start is not None:
            runs.append((start, t, peak))
            start = None
            peak = 0.0

    if start is not None:
        runs.append((start, round(times[-1] + frame_sec, 2), peak))

    runs.sort(key=lambda item: item[2], reverse=True)
    return runs[:limit]
