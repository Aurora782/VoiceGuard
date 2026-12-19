"""音频探测与转码（手册 4.1 校验清单的落点）。

策略：
- 先试 soundfile（libsndfile），能读就直接用，零额外开销
- 读不了（m4a/aac/amr/3gp...）再用 PyAV 解码并统一转成 16k 单声道 WAV
- 转码同时把采样率规整到 16k，避免手写线性重采样污染高频特征
"""

import logging

import numpy as np
import soundfile as sf

from app.config import TRANSCODE_TARGET_SR

logger = logging.getLogger(__name__)


def get_audio_info(file_path: str) -> tuple[float, int]:
    """返回 (duration_sec, sample_rate)。soundfile 失败则退回 PyAV 探测。"""
    try:
        info = sf.info(file_path)
        return float(info.duration), int(info.samplerate)
    except Exception:
        return _probe_with_av(file_path)


def _probe_with_av(file_path: str) -> tuple[float, int]:
    import av

    try:
        with av.open(file_path) as container:
            if not container.streams.audio:
                raise ValueError("文件中没有音频流")
            stream = container.streams.audio[0]
            duration = float(container.duration / 1_000_000) if container.duration else 0.0
            if duration <= 0 and stream.duration and stream.time_base:
                duration = float(stream.duration * stream.time_base)
            return duration, int(stream.rate or 0)
    except Exception as exc:
        raise ValueError(f"无法解析音频：{exc}") from exc


def ensure_wav(file_path: str, out_path: str,
               target_sr: int = TRANSCODE_TARGET_SR) -> str | None:
    """能直接解码就返回 None；否则转码到 out_path 并返回该路径。"""
    try:
        sf.info(file_path)
        return None
    except Exception:
        pass

    transcode_to_wav(file_path, out_path, target_sr)
    return out_path


def transcode_to_wav(src_path: str, dest_path: str,
                     target_sr: int = TRANSCODE_TARGET_SR):
    """用 PyAV 解码并写 16k 单声道 WAV（PCM_16）。"""
    import av

    chunks: list[np.ndarray] = []
    try:
        with av.open(src_path) as container:
            if not container.streams.audio:
                raise ValueError("文件中没有音频流")
            stream = container.streams.audio[0]
            resampler = av.AudioResampler(format="flt", layout="mono", rate=target_sr)

            for frame in container.decode(stream):
                for resampled in resampler.resample(frame):
                    chunks.append(resampled.to_ndarray().reshape(-1))
            for resampled in resampler.resample(None):   # flush
                chunks.append(resampled.to_ndarray().reshape(-1))
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError(f"音频转码失败：{exc}") from exc

    if not chunks:
        raise ValueError("音频中未解码出有效采样")

    samples = np.concatenate(chunks).astype(np.float32)
    sf.write(dest_path, samples, target_sr, subtype="PCM_16")
    logger.info("已转码 %s → %s（%.2fs）", src_path, dest_path, samples.size / target_sr)


def load_audio_mono(file_path: str, sr: int = TRANSCODE_TARGET_SR):
    """加载为单声道 16k，供本地特征计算使用（librosa 延迟导入）。"""
    import librosa

    y, _ = librosa.load(file_path, sr=sr, mono=True)
    return y
