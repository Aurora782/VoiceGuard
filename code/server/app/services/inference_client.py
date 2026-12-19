"""推理调用层：HTTP 调推理服务，不可用时降级为本地声学规则打分（手册 4.4）。

对外只暴露 call_inference(file_path) → dict，上层不感知实现差异。
异常带 code 属性，与手册 5.3 错误码表一致，由 job_queue 落库。
"""

import asyncio
import logging

import httpx

from app import config
from app.services.fusion import fuse, fuse_features_only

logger = logging.getLogger(__name__)


class InferenceError(Exception):
    """推理链路异常基类，code 与错误码表对齐。"""

    code = "INFER_ERROR"


class InferenceTimeout(InferenceError):
    code = "INFER_TIMEOUT"


class ModelNotReady(InferenceError):
    code = "MODEL_NOT_READY"


class NoSpeechDetected(InferenceError):
    code = "VAD_NO_SPEECH"


async def call_inference(file_path: str) -> dict:
    """调用推理服务；服务不可用时自动降级，保证判定链路不中断。"""
    try:
        async with httpx.AsyncClient(timeout=config.INFER_TIMEOUT) as client:
            resp = await client.post(config.INFER_URL, json={"file_path": file_path})
    except httpx.TimeoutException as exc:
        raise InferenceTimeout(str(exc)) from exc
    except httpx.HTTPError as exc:
        logger.warning("推理服务不可达，启用降级方案：%s", exc)
        return await asyncio.to_thread(fuse_features_only, file_path)

    if resp.status_code == 400 and "VAD_NO_SPEECH" in resp.text:
        raise NoSpeechDetected("未检测到有效语音段")
    if resp.status_code >= 500:
        raise ModelNotReady(resp.text[:200])
    if resp.status_code >= 400:
        logger.warning("推理服务返回 %s，启用降级方案", resp.status_code)
        return await asyncio.to_thread(fuse_features_only, file_path)

    try:
        payload = resp.json()
    except ValueError as exc:
        logger.warning("推理服务返回非 JSON，启用降级方案：%s", exc)
        return await asyncio.to_thread(fuse_features_only, file_path)

    return _normalize(payload)


def _normalize(payload: dict) -> dict:
    """把推理服务输出整理成统一的检测结果结构（缺失字段就地补齐）。"""
    frames = payload.get("frames") or []
    evidence = payload.get("features") or payload.get("evidence") or []
    windows = payload.get("windows") or []
    model_info = payload.get("modelInfo") or payload.get("model_info")

    for item in evidence:
        item.setdefault("humanText", config.EVIDENCE_TEXT.get(item.get("kind"), ""))

    fused = fuse(
        frames,
        evidence,
        model_score=payload.get("modelScore"),
        windows=windows,
        engine="pellav3",
        model_info=model_info,
    )
    return {
        "frames": frames,
        "evidence": evidence,
        "windows": windows,
        "modelScore": fused["modelScore"],
        "overallScore": fused["overallScore"],
        "confidenceInterval": [fused["ciLow"], fused["ciHigh"]],
        "explanation": fused["explanation"],
        "modelVersion": payload.get("modelVersion", config.MODEL_VERSION),
    }
