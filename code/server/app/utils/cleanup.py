"""过期任务与文件清理（手册 3.3 / 目录结构分工）。

三件事一起做，避免"文件删了记录还在"或反之：
1. 数据库：删掉超过 TTL 的任务及其证据/帧
2. 磁盘：删掉对应上传文件（含转码产物 {jobId}.analysis.wav）
3. 内存：从 job_queue.jobs 里移除
"""

import asyncio
import logging

from app.config import CLEANUP_INTERVAL_SEC, STALE_TTL_SEC, UPLOAD_DIR
from app.db.store import delete_job, list_expired_job_ids

logger = logging.getLogger(__name__)


def purge_once(ttl_sec: int = STALE_TTL_SEC) -> int:
    """执行一次清理，返回清理的任务数。"""
    expired = list_expired_job_ids(ttl_sec)
    if not expired:
        return 0

    from app.services.job_queue import jobs

    for job_id in expired:
        delete_job(job_id)
        for path in UPLOAD_DIR.glob(f"{job_id}.*"):
            try:
                path.unlink(missing_ok=True)
            except OSError as exc:
                logger.warning("文件清理失败 %s：%s", path, exc)
        jobs.pop(job_id, None)

    logger.info("已清理 %d 个过期任务", len(expired))
    return len(expired)


async def cleanup_loop(interval_sec: int = CLEANUP_INTERVAL_SEC):
    """后台循环，由 app/main.py 的 lifespan 启动。"""
    while True:
        await asyncio.sleep(interval_sec)
        try:
            purge_once()
        except Exception as exc:      # 单次失败不能让循环退出
            logger.error("清理任务异常：%s", exc, exc_info=True)
