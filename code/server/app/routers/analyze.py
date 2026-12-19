"""POST /api/analyze —— 上传音频（手册 4.2）。"""

import asyncio
import pathlib
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, File, HTTPException, UploadFile

from app.config import (
    ALLOWED_EXT,
    ALLOWED_MIME,
    MAX_SIZE_BYTES,
    MIN_DURATION_SEC,
    MODEL_VERSION,
    UPLOAD_DIR,
)
from app.db.store import insert_job
from app.schemas import ApiResult
from app.services.job_queue import create_job, run_job
from app.services.report import sha256_bytes
from app.utils.audio import ensure_wav, get_audio_info
from app.utils.response import ok

router = APIRouter()


@router.post("/api/analyze", response_model=ApiResult)
async def analyze(file: UploadFile | None = File(None), audio: UploadFile | None = File(None)):
    """上传音频。字段名兼容 file（手册约定）与 audio（前端/README 写法）。"""
    file = file or audio
    if file is None:
        raise HTTPException(status_code=400, detail="INVALID_FORMAT")
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

    # 1. 格式校验：MIME 与扩展名任一命中即放行（浏览器给的 content-type 不可靠）
    ext = pathlib.Path(file.filename or "audio.wav").suffix.lower() or ".wav"
    if file.content_type not in ALLOWED_MIME and ext not in ALLOWED_EXT:
        raise HTTPException(status_code=400, detail="INVALID_FORMAT")

    # 2. 读取内容并校验大小
    content = await file.read()
    if len(content) > MAX_SIZE_BYTES:
        raise HTTPException(status_code=400, detail="TOO_LARGE")

    # 3. 原始文件落盘（保留给 /api/stream 回放，转码产物只用于分析）
    job_id = str(uuid.uuid4())
    safe_filename = f"{job_id}{ext}"
    save_path = UPLOAD_DIR / safe_filename
    save_path.write_bytes(content)

    # 4. 探测时长与采样率（soundfile 优先，PyAV 兜底）
    try:
        duration_sec, sample_rate = get_audio_info(str(save_path))
    except Exception:
        save_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="INVALID_FORMAT")

    if duration_sec < MIN_DURATION_SEC:
        save_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="TOO_SHORT")

    # 5. 解码器不支持的格式（m4a/aac/amr...）统一转 16k 单声道 WAV
    analysis_path = save_path
    temp_files: list[str] = []
    try:
        transcoded = ensure_wav(str(save_path), str(UPLOAD_DIR / f"{job_id}.analysis.wav"))
        if transcoded:
            analysis_path = pathlib.Path(transcoded)
            temp_files.append(transcoded)
    except Exception:
        save_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="INVALID_FORMAT")

    # 6. 文件哈希（对原始字节算，作为证据链锚点）
    file_hash = sha256_bytes(content)

    # 7. 写入数据库（status=pending，file_path 存相对路径）
    created_at = datetime.now(timezone.utc).isoformat()
    insert_job(
        job_id=job_id,
        file_name=file.filename or safe_filename,
        file_hash=file_hash,
        file_path=safe_filename,
        duration_sec=duration_sec,
        sample_rate=sample_rate,
        model_version=MODEL_VERSION,
        created_at=created_at,
    )

    # 8. 加入内存队列并异步启动推理
    create_job(job_id, created_at)
    asyncio.create_task(
        run_job(job_id, str(analysis_path), file_hash, temp_files=temp_files)
    )

    # 9. 返回统一响应
    return ok({"jobId": job_id, "status": "pending"})
