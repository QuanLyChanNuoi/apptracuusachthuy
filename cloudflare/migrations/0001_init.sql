-- Schema D1 cho ban Cloudflare Free.
-- Khac ban Node: khong luu toan van trong documents.content (gioi han 1 MB/dong cua D1,
-- sach lon se vuot). Toan van duoc dung lai tu document_chunks khi quan tri mo sua.
-- Tep goc luu o Google Drive cua quan tri (thu muc TraCuuSachThuY) thay cho R2
-- (kich hoat R2 doi phuong thuc thanh toan); D1 chi giu ma/link Drive.

CREATE TABLE IF NOT EXISTS system_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lookup_stats (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  total_lookups INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lookup_requests (
  request_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  answer TEXT NOT NULL,
  structured_json TEXT,
  counted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  source_type TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  -- status: 'uploading' trong luc trinh duyet dang gui tung lo doan van ban,
  -- 'ready' khi da nap xong. Tai lieu uploading khong tham gia tra cuu.
  status TEXT NOT NULL DEFAULT 'ready',
  chunk_count INTEGER NOT NULL DEFAULT 0,
  char_count INTEGER NOT NULL DEFAULT 0,
  page_count INTEGER,
  file_name TEXT,
  drive_file_id TEXT,
  drive_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS document_chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  page_start INTEGER,
  content TEXT NOT NULL,
  normalized_content TEXT NOT NULL,
  UNIQUE (document_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_chunks_doc ON document_chunks(document_id, chunk_index);

-- FTS5 duoc D1 ho tro san (SQLite FTS5). Bang ao external-content + trigger dong bo,
-- giong het ban Node (better-sqlite3) de giu nguyen chat luong tim kiem BM25.
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  content,
  normalized_content,
  content='document_chunks',
  content_rowid='id',
  tokenize='unicode61'
);

CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON document_chunks BEGIN
  INSERT INTO chunks_fts(rowid, content, normalized_content)
  VALUES (new.id, new.content, new.normalized_content);
END;

CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON document_chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, content, normalized_content)
  VALUES ('delete', old.id, old.content, old.normalized_content);
END;

CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE ON document_chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, content, normalized_content)
  VALUES ('delete', old.id, old.content, old.normalized_content);
  INSERT INTO chunks_fts(rowid, content, normalized_content)
  VALUES (new.id, new.content, new.normalized_content);
END;

-- Chi muc ten thuoc: tinh san trong trinh duyet quan tri luc nap sach
-- (ban Node quet lai toan bo kho moi khi doi du lieu, viec do vuot gioi han
-- 10ms CPU/request cua Workers Free nen chuyen sang tinh truoc).
CREATE TABLE IF NOT EXISTS drug_entries (
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  name_key TEXT NOT NULL,
  name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  redirect_to TEXT,
  norm_name TEXT NOT NULL,
  skeleton TEXT NOT NULL,
  norm_aliases_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (document_id, name_key)
);

CREATE INDEX IF NOT EXISTS idx_drugs_norm ON drug_entries(norm_name);
CREATE INDEX IF NOT EXISTS idx_drugs_skeleton ON drug_entries(skeleton);

INSERT OR IGNORE INTO lookup_stats (id, total_lookups, updated_at)
VALUES (1, 0, '1970-01-01T00:00:00.000Z');
