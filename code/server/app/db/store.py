"""检测记录读写（手册 3.3）。

连接策略：每个函数独立开连接，用完显式 close——单进程规模下开销可忽略，
换来的是无锁烦恼。`with _connect()` 负责 commit / rollback / close 三件事。
"""

import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Optional

from app.config import DB_PATH


@contextmanager
def _connect():
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def insert_job(job_id: str, file_name: str, file_hash: str, file_path: str,
               duration_sec: float, sample_rate: int, model_version: str,
               created_at: str):
    with _connect() as conn:
        conn.execute(
            """INSERT INTO detection_job
               (id, file_name, file_hash, file_path, duration_sec, sample_rate,
                status, model_version, created_at)
               VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)""",
            (job_id, file_name, file_hash, file_path, duration_sec,
             sample_rate, model_version, created_at),
        )


def update_job_done(job_id: str, overall_score: float, ci_low: float,
                    ci_high: float, finished_at: str,
                    model_version: str | None = None,
                    model_score: float | None = None,
                    explain_json: str | None = None):
    with _connect() as conn:
        conn.execute(
            """UPDATE detection_job SET status='done',
               overall_score=?, ci_low=?, ci_high=?, finished_at=?,
               model_score=?, explain_json=?,
               model_version=COALESCE(?, model_version)
               WHERE id=?""",
            (overall_score, ci_low, ci_high, finished_at,
             model_score, explain_json, model_version, job_id),
        )


def update_job_error(job_id: str, error_code: str, error_message: str,
                     finished_at: str):
    with _connect() as conn:
        conn.execute(
            """UPDATE detection_job SET status='error',
               error_code=?, error_message=?, finished_at=?
               WHERE id=?""",
            (error_code, error_message, finished_at, job_id),
        )


def get_job(job_id: str) -> Optional[sqlite3.Row]:
    with _connect() as conn:
        return conn.execute(
            "SELECT * FROM detection_job WHERE id=?", (job_id,)
        ).fetchone()


def list_expired_job_ids(ttl_sec: int) -> list[str]:
    """返回创建时间早于 now-ttl 的任务 ID（时间统一 ISO 8601 UTC，可直接比较）。"""
    cutoff = (datetime.now(timezone.utc) - timedelta(seconds=ttl_sec)).isoformat()
    with _connect() as conn:
        rows = conn.execute(
            "SELECT id FROM detection_job WHERE created_at < ?", (cutoff,)
        ).fetchall()
    return [row["id"] for row in rows]


def delete_job(job_id: str):
    """删除任务及其子表记录（先删子表，避免孤立数据）。"""
    with _connect() as conn:
        conn.execute("DELETE FROM detection_frame WHERE job_id=?", (job_id,))
        conn.execute("DELETE FROM detection_evidence WHERE job_id=?", (job_id,))
        conn.execute("DELETE FROM detection_job WHERE id=?", (job_id,))


def get_frames(job_id: str) -> list[dict]:
    """帧级分数，按时间升序。"""
    with _connect() as conn:
        rows = conn.execute(
            "SELECT t_sec, score FROM detection_frame WHERE job_id=? ORDER BY t_sec",
            (job_id,),
        ).fetchall()
    return [{"t": row["t_sec"], "score": row["score"]} for row in rows]


def get_evidence(job_id: str) -> list[dict]:
    """证据条目，按展示顺序升序。"""
    with _connect() as conn:
        rows = conn.execute(
            """SELECT kind, start_sec, end_sec, confidence, human_text
               FROM detection_evidence WHERE job_id=? ORDER BY sort_order, start_sec""",
            (job_id,),
        ).fetchall()
    return [
        {
            "kind": row["kind"],
            "start": row["start_sec"],
            "end": row["end_sec"],
            "confidence": row["confidence"],
            "humanText": row["human_text"] or "",
        }
        for row in rows
    ]


def insert_evidence_and_frames(job_id: str, evidence_list: list[dict],
                               frame_list: list[dict]):
    """批量插入证据与帧数据，同一个事务。"""
    with _connect() as conn:
        conn.executemany(
            """INSERT INTO detection_evidence
               (id, job_id, kind, start_sec, end_sec, confidence, human_text, sort_order)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            [
                (str(uuid.uuid4()), job_id, ev["kind"], ev["start"],
                 ev["end"], ev["confidence"], ev.get("humanText", ""),
                 ev.get("sortOrder", index))
                for index, ev in enumerate(evidence_list)
            ],
        )
        conn.executemany(
            """INSERT INTO detection_frame (id, job_id, t_sec, score)
               VALUES (?, ?, ?, ?)""",
            [
                (str(uuid.uuid4()), job_id, fr["t"], fr["score"])
                for fr in frame_list
            ],
        )
