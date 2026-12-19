import sqlite3

SCHEMA = """
CREATE TABLE IF NOT EXISTS detection_job (
    id              TEXT PRIMARY KEY,
    file_name       TEXT NOT NULL,
    file_hash       TEXT NOT NULL,
    file_path       TEXT NOT NULL,
    duration_sec    REAL,
    sample_rate     INTEGER,
    status          TEXT NOT NULL,
    overall_score   REAL,
    ci_low          REAL,
    ci_high         REAL,
    model_score     REAL,
    explain_json    TEXT,
    model_version   TEXT NOT NULL,
    error_code      TEXT,
    error_message   TEXT,
    created_at      TEXT NOT NULL,
    finished_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_job_status  ON detection_job(status);
CREATE INDEX IF NOT EXISTS idx_job_created ON detection_job(created_at);

CREATE TABLE IF NOT EXISTS detection_evidence (
    id          TEXT PRIMARY KEY,
    job_id      TEXT NOT NULL,
    kind        TEXT NOT NULL,
    start_sec   REAL NOT NULL,
    end_sec     REAL NOT NULL,
    confidence  REAL NOT NULL,
    human_text  TEXT,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (job_id) REFERENCES detection_job(id)
);
CREATE INDEX IF NOT EXISTS idx_evidence_job ON detection_evidence(job_id);

CREATE TABLE IF NOT EXISTS detection_frame (
    id      TEXT PRIMARY KEY,
    job_id  TEXT NOT NULL,
    t_sec   REAL NOT NULL,
    score   REAL NOT NULL,
    FOREIGN KEY (job_id) REFERENCES detection_job(id)
);
CREATE INDEX IF NOT EXISTS idx_frame_job ON detection_frame(job_id);
"""


# 旧库迁移：列已存在时 ALTER 会报错，这里逐个检查后补齐
_MIGRATIONS = [
    ("detection_job", "model_score", "REAL"),
    ("detection_job", "explain_json", "TEXT"),
]


def init_db(db_path: str):
    conn = sqlite3.connect(db_path)
    conn.executescript(SCHEMA)
    for table, column, col_type in _MIGRATIONS:
        columns = {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
        if column not in columns:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {col_type}")
    conn.commit()
    conn.close()