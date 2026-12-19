"""证据链组装与文件哈希（手册 4.6）。

报告的三件套——fileHash / modelVersion / createdAt——都在这里拼装，
保证前端检测报告不依赖各 router 各写一遍。
"""

import hashlib

from app.config import EVIDENCE_TEXT

CHUNK_SIZE = 64 * 1024


def sha256(file_path: str) -> str:
    """流式计算文件 SHA-256，避免整文件读入内存。"""
    digest = hashlib.sha256()
    with open(file_path, "rb") as handle:
        for chunk in iter(lambda: handle.read(CHUNK_SIZE), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256_bytes(content: bytes) -> str:
    """已持有字节流时直接算哈希，省一次磁盘读。"""
    return hashlib.sha256(content).hexdigest()


def build_evidence(items: list[dict], limit: int = 4) -> list[dict]:
    """规范化证据条目：补 humanText、统一四舍五入、按起点排序。"""
    normalized = []
    for index, item in enumerate(items):
        kind = item.get("kind", "")
        # 每条线索带上实际测量值（metric），让"为什么命中"有数字可复核
        human_text = item.get("humanText") or EVIDENCE_TEXT.get(kind, "")
        metric = str(item.get("metric") or "").strip()
        if metric and metric not in human_text:
            human_text = f"{human_text}（实测：{metric}）"
        normalized.append({
            "kind": kind,
            "start": round(float(item.get("start", 0.0)), 2),
            "end": round(float(item.get("end", 0.0)), 2),
            "confidence": round(float(item.get("confidence", 0.0)), 4),
            "humanText": human_text,
            "sortOrder": item.get("sortOrder", index),
        })

    normalized.sort(key=lambda entry: entry["start"])
    return normalized[:limit]


def build_meta(file_hash: str, model_version: str, created_at: str) -> dict:
    """拼装报告元信息（前端检测报告依赖这三个字段）。"""
    return {
        "fileHash": file_hash,
        "modelVersion": model_version,
        "createdAt": created_at,
    }
