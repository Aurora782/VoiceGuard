"""GET /api/result/{job_id} —— 查询结果（手册 5.3）。"""

import json

from fastapi import APIRouter, HTTPException

from app.db.store import get_evidence, get_frames, get_job
from app.schemas import ApiResult
from app.services.job_queue import jobs
from app.services.report import build_meta
from app.utils.response import ok

router = APIRouter()


@router.get("/api/result/{job_id}", response_model=ApiResult)
async def get_result(job_id: str):
    # 1. 优先从内存字典读取（实时状态）
    mem_job = jobs.get(job_id)
    if mem_job:
        status = mem_job.get("status", "pending")

        if status == "processing":
            return ok({
                "jobId": job_id,
                "status": "processing",
                "progress": mem_job.get("progress", 0),
            })

        if status == "done":
            return ok({"jobId": job_id, "status": "done", **mem_job.get("result", {})})

        if status == "error":
            return ok({
                "jobId": job_id,
                "status": "error",
                "errorCode": mem_job.get("error_code"),
                "errorMessage": mem_job.get("error_message"),
            })

        return ok({"jobId": job_id, "status": status})

    # 2. 内存中没有（服务重启或任务已被清理），从数据库重建报告
    row = get_job(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="JOB_NOT_FOUND")

    data = {
        "jobId": row["id"],
        "status": row["status"],
        "meta": build_meta(row["file_hash"], row["model_version"], row["created_at"]),
    }

    if row["status"] == "done":
        data["overallScore"] = row["overall_score"]
        data["confidenceInterval"] = (
            [row["ci_low"], row["ci_high"]]
            if row["ci_low"] is not None and row["ci_high"] is not None
            else None
        )
        data["modelScore"] = row["model_score"]
        data["frames"] = get_frames(job_id)
        data["evidence"] = get_evidence(job_id)
        stored: dict = {}
        if row["explain_json"]:
            try:
                stored = json.loads(row["explain_json"])
            except ValueError:
                stored = {}
        data["windows"] = stored.get("windows", [])
        data["explanation"] = stored.get("explanation")
    elif row["status"] == "error":
        data["errorCode"] = row["error_code"]
        data["errorMessage"] = row["error_message"]

    return ok(data)
