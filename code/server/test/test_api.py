import pytest
from httpx import AsyncClient, ASGITransport
from app.main import app
from app.config import UPLOAD_DIR, DB_PATH
from app.db.init import init_db
import io

# ASGITransport 不触发 lifespan，这里显式准备目录与表结构
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
init_db(str(DB_PATH))

transport = ASGITransport(app=app)


@pytest.fixture
def client():
    return AsyncClient(transport=transport, base_url="http://test")


@pytest.mark.asyncio
async def test_upload_success(client):
    # 准备一个合法的 wav 文件（5秒，16kHz，单声道）
    import numpy as np
    import soundfile as sf
    buffer = io.BytesIO()
    sr = 16000
    duration = 5
    samples = (np.sin(2 * np.pi * 440 * np.linspace(0, duration, int(sr * duration))) * 0.5).astype(np.float32)
    sf.write(buffer, samples, sr, format='WAV')
    buffer.seek(0)

    response = await client.post("/api/analyze", files={"file": ("test.wav", buffer, "audio/wav")})
    assert response.status_code == 200
    data = response.json()
    assert data["code"] == 200
    assert data["data"]["status"] == "pending"
    job_id = data["data"]["jobId"]

    # 轮询结果（Pellav3 CPU 推理：5s 音频约 2~6s，留足等待）
    import asyncio
    for _ in range(40):
        await asyncio.sleep(0.5)
        res = await client.get(f"/api/result/{job_id}")
        assert res.status_code == 200
        result_data = res.json()["data"]
        if result_data["status"] == "error":
            pytest.fail(f"Job failed: {result_data.get('errorCode')} {result_data.get('errorMessage')}")
        if result_data["status"] == "done":
            assert "overallScore" in result_data
            assert "confidenceInterval" in result_data
            # 判定依据（可解释）：模型分、滑窗、解释对象必须随结果返回
            assert "modelScore" in result_data
            assert isinstance(result_data["explanation"], dict)
            assert result_data["explanation"]["riskScore"] == result_data["overallScore"]
            assert result_data["explanation"]["evidenceWeight"] == 0.2
            assert result_data["explanation"]["modelWeight"] == 0.8
            t_info = result_data["explanation"]["thresholdInfo"]
            assert t_info and all(item["calibrated"] is False for item in t_info)
            assert result_data["explanation"]["thresholdNote"]
            break
    else:
        pytest.fail("Job did not finish in time")


@pytest.mark.asyncio
async def test_invalid_format(client):
    response = await client.post("/api/analyze", files={"file": ("test.txt", b"hello", "text/plain")})
    assert response.status_code == 400
    assert response.json()["message"] == "INVALID_FORMAT"


@pytest.mark.asyncio
async def test_too_short(client):
    import numpy as np
    import soundfile as sf
    buffer = io.BytesIO()
    sr = 16000
    samples = np.zeros(int(sr * 1))  # 1秒
    sf.write(buffer, samples, sr, format='WAV')
    buffer.seek(0)
    response = await client.post("/api/analyze", files={"file": ("short.wav", buffer, "audio/wav")})
    assert response.status_code == 400
    assert response.json()["message"] == "TOO_SHORT"


def _tone(seconds=5, sr=16000):
    import numpy as np

    return (np.sin(2 * np.pi * 440 * np.linspace(0, seconds, sr * seconds, endpoint=False)) * 0.4).astype(np.float32)


def _encode_m4a(path, seconds=5, sr=44100):
    import av
    import numpy as np

    samples = (np.sin(2 * np.pi * 440 * np.linspace(0, seconds, sr * seconds, endpoint=False)) * 0.4).astype(np.float32)
    with av.open(str(path), "w", format="mp4") as container:
        stream = container.add_stream("aac", rate=sr)
        stream.layout = "mono"
        for start in range(0, samples.size - 1024 + 1, 1024):
            frame = av.AudioFrame.from_ndarray(
                samples[start:start + 1024].reshape(1, -1), format="flt", layout="mono"
            )
            frame.sample_rate = sr
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode(None):
            container.mux(packet)


@pytest.mark.asyncio
async def test_accepts_m4a(client, tmp_path):
    """m4a 走 PyAV 转码 → 16k 单声道 WAV 后分析。"""
    path = tmp_path / "phone.m4a"
    _encode_m4a(path)

    resp = await client.post(
        "/api/analyze", files={"file": ("phone.m4a", path.read_bytes(), "audio/mp4")}
    )
    assert resp.status_code == 200, resp.text
    job_id = resp.json()["data"]["jobId"]

    import asyncio
    data = {}
    for _ in range(20):
        await asyncio.sleep(0.3)
        data = (await client.get(f"/api/result/{job_id}")).json()["data"]
        if data["status"] in ("done", "error"):
            break
    assert data["status"] == "done", data
    assert data["frames"]


@pytest.mark.asyncio
async def test_accepts_flac(client):
    """flac 由 libsndfile 直接解码，无需转码。"""
    import soundfile as sf

    buffer = io.BytesIO()
    sf.write(buffer, _tone(), 16000, format="FLAC")
    buffer.seek(0)

    resp = await client.post("/api/analyze", files={"file": ("a.flac", buffer, "audio/flac")})
    assert resp.status_code == 200, resp.text


@pytest.mark.asyncio
async def test_accepts_octet_stream(client):
    """content-type 缺失（curl 默认）时按扩展名放行。"""
    import soundfile as sf

    buffer = io.BytesIO()
    sf.write(buffer, _tone(), 16000, format="WAV")
    buffer.seek(0)

    resp = await client.post(
        "/api/analyze", files={"file": ("a.wav", buffer, "application/octet-stream")}
    )
    assert resp.status_code == 200, resp.text


@pytest.mark.asyncio
async def test_result_from_db(client):
    """模拟服务重启（内存队列清空），结果仍能从数据库完整重建。"""
    import numpy as np
    import soundfile as sf

    buffer = io.BytesIO()
    sr = 16000
    tone = (np.sin(2 * np.pi * 440 * np.linspace(0, 2, sr * 2)) * 0.5).astype(np.float32)
    pause = np.zeros(sr * 2, dtype=np.float32)     # 2s 静音，占 40% → 触发静音分布证据
    sf.write(buffer, np.concatenate([tone, pause, tone[: sr]]), sr, format="WAV")
    buffer.seek(0)

    upload = await client.post("/api/analyze", files={"file": ("db.wav", buffer, "audio/wav")})
    job_id = upload.json()["data"]["jobId"]

    import asyncio
    for _ in range(20):
        await asyncio.sleep(0.3)
        if (await client.get(f"/api/result/{job_id}")).json()["data"]["status"] == "done":
            break

    from app.services.job_queue import jobs
    jobs.pop(job_id, None)          # 模拟进程重启后内存丢失

    data = (await client.get(f"/api/result/{job_id}")).json()["data"]
    assert data["status"] == "done"
    assert data["overallScore"] is not None
    assert data["frames"], "DB 回退应带回帧级分数"
    assert data["evidence"], "DB 回退应带回证据链"
    assert data["meta"]["fileHash"], "DB 回退应带回文件哈希"
    assert data["explanation"]["engine"], "DB 回退应带回判定依据解释"
    assert data["explanation"]["thresholdInfo"], "DB 回退应带回阈值来源说明"
    assert isinstance(data["windows"], list), "DB 回退应带回滑窗明细"


async def _upload_tone(client):
    import soundfile as sf

    buffer = io.BytesIO()
    sf.write(buffer, _tone(), 16000, format="WAV")
    buffer.seek(0)
    resp = await client.post("/api/analyze", files={"file": ("t.wav", buffer, "audio/wav")})
    return resp.json()["data"]["jobId"]


@pytest.mark.asyncio
async def test_stream_invalid_range(client):
    job_id = await _upload_tone(client)
    resp = await client.get(f"/api/stream/{job_id}.wav", headers={"Range": "bytes=999999-"})
    assert resp.status_code == 416
    assert resp.json()["message"] == "RANGE_NOT_SATISFIABLE"


@pytest.mark.asyncio
async def test_stream_path_traversal(client):
    resp = await client.get("/api/stream/..%2F..%2Fconfig.py")
    assert resp.status_code in (400, 404)


@pytest.mark.asyncio
async def test_stream_time_slice(client):
    """?start=&end= 按秒切段：5s 文件取 1s~2s，约 1/5 体积。"""
    job_id = await _upload_tone(client)
    full = await client.get(f"/api/stream/{job_id}.wav")
    part = await client.get(f"/api/stream/{job_id}.wav?start=1&end=2")

    assert part.status_code == 206
    assert "Content-Range" in part.headers
    assert 0 < len(part.content) < len(full.content) / 2


@pytest.mark.asyncio
async def test_cleanup_purges_expired(client):
    """TTL 清理应同时删数据库记录与磁盘文件（只影响过期任务）。"""
    import sqlite3
    from datetime import datetime, timedelta, timezone

    from app.db.store import get_job
    from app.utils.cleanup import purge_once

    job_id = await _upload_tone(client)
    assert get_job(job_id) is not None

    # 只把该任务的创建时间改到很久以前，不波及其它记录
    old = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
    with sqlite3.connect(str(DB_PATH)) as conn:
        conn.execute("UPDATE detection_job SET created_at=? WHERE id=?", (old, job_id))

    purge_once()
    assert get_job(job_id) is None
    assert not list(UPLOAD_DIR.glob(f"{job_id}.*"))


@pytest.mark.asyncio
async def test_stream_range(client):
    # 先上传一个文件获得路径
    import numpy as np
    import soundfile as sf
    buffer = io.BytesIO()
    sr = 16000
    duration = 5
    samples = (np.sin(2 * np.pi * 440 * np.linspace(0, duration, int(sr * duration))) * 0.5).astype(np.float32)
    sf.write(buffer, samples, sr, format='WAV')
    buffer.seek(0)
    upload_resp = await client.post("/api/analyze", files={"file": ("test.wav", buffer, "audio/wav")})
    job_id = upload_resp.json()["data"]["jobId"]
    # 等待完成
    import asyncio
    for _ in range(10):
        await asyncio.sleep(0.3)
        res = await client.get(f"/api/result/{job_id}")
        if res.json()["data"]["status"] == "done":
            break
    # 获取文件名称（从数据库中查，简单起见直接构造）
    file_name = f"{job_id}.wav"
    # 发送 Range 请求
    headers = {"Range": "bytes=0-1023"}
    resp = await client.get(f"/api/stream/{file_name}", headers=headers)
    assert resp.status_code == 206
    assert "Content-Range" in resp.headers
    assert len(resp.content) == 1024