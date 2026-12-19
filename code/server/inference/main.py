"""推理服务入口（端口 8001）：POST /infer（手册 1.2）。

职责边界：音频预处理、模型推理、可解释特征。数据库与上传目录归 API 层，此处不碰。
"""

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel

from inference import model
from inference.features import extract_features
from inference.preprocess import preprocess

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """启动时尝试预加载模型；失败不阻塞启动，由调用方触发降级。"""
    try:
        await run_in_threadpool(model.load_model)
    except model.ModelNotReady as exc:
        logger.warning("模型未就绪，推理请求将返回 MODEL_NOT_READY：%s", exc)
    yield
    logger.info("推理服务关闭")


app = FastAPI(title="VoiceGuard Inference Service", version="2.0", lifespan=lifespan)


class InferRequest(BaseModel):
    file_path: str


@app.post("/infer")
async def infer(req: InferRequest):
    try:
        audio = await run_in_threadpool(preprocess, req.file_path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"VAD_NO_SPEECH: {exc}") from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"INVALID_FORMAT: {exc}") from exc

    try:
        analysis = await run_in_threadpool(model.analyze, audio)
    except model.ModelNotReady as exc:
        raise HTTPException(status_code=503, detail=f"MODEL_NOT_READY: {exc}") from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"INFER_ERROR: {exc}") from exc

    features = await run_in_threadpool(extract_features, audio)
    frames = [{"t": t, "score": s} for t, s in analysis["frames"]]

    return {
        "modelScore": analysis["modelScore"],
        "meanLogit": analysis["meanLogit"],
        "windows": analysis["windows"],
        "frames": frames,
        "features": features,
        "modelInfo": model.MODEL_CARD,
        "modelVersion": model.MODEL_VERSION,
    }


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "model": model.MODEL_ID,
        "modelVersion": model.MODEL_VERSION,
        "loaded": model.is_loaded(),
    }
