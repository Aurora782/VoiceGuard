import asyncio
import json
import logging
import pathlib
from datetime import datetime, timezone
from app.config import MAX_CONCURRENT
from app.services.inference_client import call_inference
from app.services.report import build_evidence, build_meta
from app.db.store import update_job_done, update_job_error, insert_evidence_and_frames

logger = logging.getLogger(__name__)

# 内存任务状态
jobs: dict[str, dict] = {}
_semaphore = asyncio.Semaphore(MAX_CONCURRENT)


def create_job(job_id: str, created_at: str | None = None):
    """created_at 由调用方传入，保证内存与数据库记录同一个时间戳。"""
    jobs[job_id] = {
        "status": "pending",
        "progress": 0,
        "created_at": created_at or datetime.now(timezone.utc).isoformat(),
    }


async def run_job(job_id: str, file_path: str, file_hash: str = "",
                  temp_files: list[str] | None = None):
    """temp_files：转码产物等只在分析期间需要的临时文件，任务结束即删。"""
    async with _semaphore:
        jobs[job_id]["status"] = "processing"
        jobs[job_id]["progress"] = 10
        try:
            result = await call_inference(file_path)
            jobs[job_id]["progress"] = 80

            overall_score = result["overallScore"]
            ci_low, ci_high = result["confidenceInterval"]
            frames = result["frames"]
            evidence = build_evidence(result["evidence"])
            windows = result.get("windows") or []
            explanation = result.get("explanation")
            model_score = result.get("modelScore")

            # 写数据库（记录实际使用的模型版本，降级时与建库时不同）
            # explain_json 同时保存解释对象与滑窗明细，服务重启后 DB 回退也能完整重放依据
            finished_at = datetime.now(timezone.utc).isoformat()
            explain_json = json.dumps(
                {"explanation": explanation, "windows": windows}, ensure_ascii=False
            )
            update_job_done(
                job_id, overall_score, ci_low, ci_high, finished_at,
                model_version=result.get("modelVersion"),
                model_score=model_score,
                explain_json=explain_json,
            )
            insert_evidence_and_frames(job_id, evidence, frames)

            # 更新内存状态
            jobs[job_id].update(
                status="done",
                progress=100,
                result={
                    "overallScore": overall_score,
                    "confidenceInterval": [ci_low, ci_high],
                    "modelScore": model_score,
                    "frames": frames,
                    "windows": windows,
                    "evidence": evidence,
                    "explanation": explanation,
                    "meta": build_meta(
                        file_hash,
                        result.get("modelVersion", "unknown"),
                        jobs[job_id]["created_at"],
                    ),
                },
            )
        except Exception as e:
            logger.error("Job %s failed: %s", job_id, e, exc_info=True)
            error_code = getattr(e, "code", "INFER_ERROR")
            finished_at = datetime.now(timezone.utc).isoformat()
            update_job_error(job_id, error_code, str(e), finished_at)
            jobs[job_id].update(
                status="error",
                progress=100,
                error_code=error_code,
                error_message=str(e),
            )
        finally:
            for path in temp_files or []:
                try:
                    pathlib.Path(path).unlink(missing_ok=True)
                except OSError as exc:
                    logger.warning("临时文件清理失败 %s：%s", path, exc)