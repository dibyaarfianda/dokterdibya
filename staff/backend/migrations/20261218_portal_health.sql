-- Portal pasien: catatan harian hasil permintaan pasien (ditolak, alamat tidak ada, server gagal, berhasil).
-- Spec: docs/superpowers/specs/2026-12-17-portal-problem-detection-design.md. Tanpa data pasien.
-- Dua jenis pembukuan memakai tabel yang sama (method '-', route_key '-'): 'alert_count' dan 'summary_sent'.
-- Aman dijalankan ulang.
CREATE TABLE IF NOT EXISTS portal_health_daily (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    day DATE NOT NULL,
    kind VARCHAR(20) NOT NULL,
    method VARCHAR(8) NOT NULL,
    route_key VARCHAR(190) NOT NULL,
    count INT UNSIGNED NOT NULL DEFAULT 0,
    first_seen_at DATETIME NOT NULL,
    last_seen_at DATETIME NOT NULL,
    sample VARCHAR(300) NULL,
    alerted_at DATETIME NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_portal_health (day, kind, method, route_key),
    KEY idx_portal_health_key (kind, method, route_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
