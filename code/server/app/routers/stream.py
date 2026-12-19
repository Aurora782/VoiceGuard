import re
import mimetypes
from pathlib import Path
from fastapi import APIRouter, Request, HTTPException
from fastapi.responses import FileResponse, StreamingResponse

from app.config import UPLOAD_DIR
from app.utils.audio import get_audio_info

router = APIRouter()

# 扩展名 → media_type 映射
MEDIA_TYPE_MAP = {
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
}


def _safe_resolve(file_name: str) -> Path:
    """防止路径穿越：只允许 UUID 文件名，拒绝 .. 和绝对路径"""
    # 只允许字母数字、连字符、下划线、点
    if not re.match(r'^[a-zA-Z0-9\-_.]+$', file_name):
        raise HTTPException(status_code=400, detail="INVALID_FILE_NAME")
    resolved = (UPLOAD_DIR / file_name).resolve()
    if not resolved.is_relative_to(UPLOAD_DIR.resolve()):
        raise HTTPException(status_code=403, detail="PATH_TRAVERSAL_DENIED")
    if not resolved.exists():
        raise HTTPException(status_code=404, detail="FILE_NOT_FOUND")
    return resolved


@router.get("/api/stream/{file}")
async def stream_file(file: str, request: Request,
                      start: float = 0, end: float | None = None):
    path = _safe_resolve(file)
    size = path.stat().st_size

    # 根据扩展名设置 media_type
    ext = path.suffix.lower()
    media_type = MEDIA_TYPE_MAP.get(ext, "application/octet-stream")

    # 处理 Range 请求
    range_header = request.headers.get("range")
    if range_header:
        match = re.match(r"bytes=(\d+)-(\d*)", range_header)
        if not match:
            raise HTTPException(status_code=416, detail="RANGE_NOT_SATISFIABLE")
        first = int(match.group(1))
        last_str = match.group(2)
        last = int(last_str) if last_str else size - 1

        if first >= size or last >= size or first > last:
            raise HTTPException(status_code=416, detail="RANGE_NOT_SATISFIABLE")

        return StreamingResponse(
            _file_chunks(path, first, last),
            status_code=206,
            media_type=media_type,
            headers={
                "Content-Range": f"bytes {first}-{last}/{size}",
                "Accept-Ranges": "bytes",
                "Content-Length": str(last - first + 1),
            },
        )

    # 无 Range 但指定了时间区间：按"秒 → 字节"估算后返回该段
    if start > 0 or end is not None:
        first, last = _byte_range_from_time(path, size, start, end)
        return StreamingResponse(
            _file_chunks(path, first, last),
            status_code=206,
            media_type=media_type,
            headers={
                "Content-Range": f"bytes {first}-{last}/{size}",
                "Accept-Ranges": "bytes",
                "Content-Length": str(last - first + 1),
            },
        )

    # 无 Range：返回整个文件
    return FileResponse(path, media_type=media_type, headers={"Accept-Ranges": "bytes"})


def _byte_range_from_time(path: Path, size: int, start: float,
                          end: float | None) -> tuple[int, int]:
    """把「秒」映射成字节区间。

    wav/pcm 是精确的；mp3/m4a 等压缩格式按平均码率估算，误差随码率波动增大。
    """
    if end is not None and end <= start:
        raise HTTPException(status_code=400, detail="INVALID_RANGE")

    duration, _ = get_audio_info(str(path))
    if duration <= 0:
        raise HTTPException(status_code=416, detail="RANGE_NOT_SATISFIABLE")

    bytes_per_sec = size / duration
    first = int(max(0.0, start) * bytes_per_sec)
    last = int(min(duration, end if end is not None else duration) * bytes_per_sec) - 1
    last = min(last, size - 1)

    if first >= size or last < first:
        raise HTTPException(status_code=416, detail="RANGE_NOT_SATISFIABLE")
    return first, last


def _file_chunks(path: Path, start: int, end: int, chunk_size: int = 65536):
    with open(path, "rb") as f:
        f.seek(start)
        remaining = end - start + 1
        while remaining > 0:
            read_size = min(chunk_size, remaining)
            data = f.read(read_size)
            if not data:
                break
            yield data
            remaining -= len(data)