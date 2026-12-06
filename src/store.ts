import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  HAZARD_LABELS,
  sanitizeLocalizedHeadline,
  SEVERITY_LABELS,
  SL_OFFSET_MINUTES,
} from "./places.js";
import type {
  AlertEventRecord,
  AlertRecord,
  AuditRejectedRecord,
  DocumentRecord,
  FailedUrlRecord,
  JoinedAlert,
  Lang,
  PlaceRecord,
  SeedDataset,
  SeenUrlRecord,
  SystemStatusRecord,
} from "./types.js";

const SEVERITY_RANK: Record<string, number> = { high: 0, low: 1 };
const LEVEL_RANK: Record<string, number> = {
  ds_division: 0,
  river_basin: 1,
  marine_zone: 2,
  district: 3,
  province: 4,
};

export const METRIC_FIELDS = [
  "affected_families",
  "affected_persons",
  "deaths",
  "injured",
  "missing",
  "houses_fully_damaged",
  "houses_partially_damaged",
  "safety_centers",
  "rainfall_mm",
  "water_level_m",
] as const;

export interface ActiveAlertSnapshotEntry {
  admin_level: string;
  p_code: string;
  place_name: string;
  hazard: string;
  severity: "high" | "low";
}

export const DEFAULT_ALERT_TTL_HOURS = 48;
export const DEFAULT_HYDROLOGY_TTL_HOURS = 12;

export function getDefaultTtlHours(sourceSystem?: string | null, bulletinType?: string | null): number {
  if (bulletinType === "river_flood_warning" || bulletinType === "river_flood_withdrawal") {
    return DEFAULT_ALERT_TTL_HOURS;
  }
  if (bulletinType === "water_level_report" || sourceSystem === "irrigation_hydrology") {
    return DEFAULT_HYDROLOGY_TTL_HOURS;
  }
  return DEFAULT_ALERT_TTL_HOURS;
}

export function toIsoUtc(ts: string | null | undefined): string | null {
  if (!ts) return null;
  const trimmed = ts.trim();
  if (!trimmed) return null;
  const normalized = trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T");
  return /(?:[+-]\d{2}:?\d{2}|Z)$/i.test(normalized) ? normalized : `${normalized}Z`;
}

export function toIsoSlst(ts: string | number | Date | null | undefined): string | null {
  if (ts === null || ts === undefined) return null;
  let ms: number;
  if (ts instanceof Date) {
    ms = ts.getTime();
  } else if (typeof ts === "number") {
    ms = ts;
  } else {
    const iso = toIsoUtc(ts);
    if (!iso) return null;
    ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return iso;
  }
  if (!Number.isFinite(ms)) return null;
  const slst = new Date(ms + SL_OFFSET_MINUTES * 60_000);
  return `${slst.toISOString().slice(0, 19)}+05:30`;
}

function parseUtcTimestampMs(ts: string): number {
  const iso = toIsoUtc(ts);
  return iso ? Date.parse(iso) : NaN;
}

export function isDocActive(
  doc: Pick<DocumentRecord, "is_superseded" | "issued_at" | "expires_at" | "source_system" | "bulletin_type"> | undefined,
  includeExpired = false,
  nowMs = Date.now()
): boolean {
  if (!doc) return false;
  if (Number(doc.is_superseded) !== 0) return false;
  if (includeExpired) return true;
  if (doc.expires_at) {
    const expiresMs = parseUtcTimestampMs(doc.expires_at);
    return Number.isNaN(expiresMs) || expiresMs > nowMs;
  }
  const issuedMs = parseUtcTimestampMs(doc.issued_at);
  if (Number.isNaN(issuedMs)) return true;
  const fallbackTtlMs = getDefaultTtlHours(doc.source_system, doc.bulletin_type) * 3600_000;
  return issuedMs + fallbackTtlMs > nowMs;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS places (
  p_code TEXT PRIMARY KEY,
  admin_level TEXT NOT NULL,
  name_en TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  province_pcode TEXT NOT NULL,
  province_name TEXT NOT NULL,
  district_pcode TEXT,
  district_name TEXT,
  min_lon REAL NOT NULL,
  min_lat REAL NOT NULL,
  max_lon REAL NOT NULL,
  max_lat REAL NOT NULL,
  geometry_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_places_level_norm ON places(admin_level, normalized_name);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_system TEXT NOT NULL,
  bulletin_type TEXT NOT NULL,
  scope_key TEXT,
  source_url TEXT,
  content_hash TEXT NOT NULL UNIQUE,
  issued_at TEXT NOT NULL,
  expires_at TEXT,
  is_superseded INTEGER NOT NULL DEFAULT 0,
  headline_summary TEXT,
  headline_summary_si TEXT,
  headline_summary_ta TEXT
);
CREATE INDEX IF NOT EXISTS idx_docs_active ON documents(source_system, bulletin_type, is_superseded, issued_at);
CREATE INDEX IF NOT EXISTS idx_docs_url ON documents(source_url);

CREATE TABLE IF NOT EXISTS seen_urls (
  url TEXT PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_seen_urls_doc ON seen_urls(document_id);

CREATE TABLE IF NOT EXISTS failed_urls (
  url TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 1,
  last_error TEXT,
  next_retry_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_failed_urls_retry ON failed_urls(next_retry_at);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  source_system TEXT NOT NULL,
  admin_level TEXT NOT NULL,
  province_pcode TEXT NOT NULL,
  province_name TEXT NOT NULL,
  district_pcode TEXT,
  district_name TEXT,
  ds_pcode TEXT,
  ds_name TEXT,
  hazard TEXT NOT NULL,
  severity TEXT NOT NULL,
  native_level TEXT,
  affected_families INTEGER,
  affected_persons INTEGER,
  deaths INTEGER,
  injured INTEGER,
  missing INTEGER,
  houses_fully_damaged INTEGER,
  houses_partially_damaged INTEGER,
  safety_centers INTEGER,
  rainfall_mm REAL,
  water_level_m REAL,
  reason TEXT NOT NULL,
  source_snippet TEXT,
  verification_status TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alerts_doc ON alerts(document_id);
CREATE INDEX IF NOT EXISTS idx_alerts_filters ON alerts(hazard, severity, source_system, admin_level);
CREATE INDEX IF NOT EXISTS idx_alerts_district ON alerts(district_pcode);
CREATE INDEX IF NOT EXISTS idx_alerts_province ON alerts(province_pcode);
CREATE INDEX IF NOT EXISTS idx_alerts_ds ON alerts(ds_pcode);

CREATE TABLE IF NOT EXISTS audit_rejected (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  raw_location_name TEXT NOT NULL,
  admin_level TEXT NOT NULL,
  rejection_reason TEXT NOT NULL,
  source_snippet TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_doc ON audit_rejected(document_id);

CREATE TABLE IF NOT EXISTS system_status (
  source_system TEXT PRIMARY KEY,
  last_checked_at TEXT,
  last_success_at TEXT,
  status TEXT NOT NULL,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS alert_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  source_system TEXT NOT NULL,
  bulletin_type TEXT NOT NULL,
  event_type TEXT NOT NULL,
  admin_level TEXT NOT NULL,
  p_code TEXT NOT NULL,
  place_name TEXT NOT NULL,
  hazard TEXT NOT NULL,
  previous_severity TEXT,
  new_severity TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_doc ON alert_events(document_id);
`;

function toPlainObject<T extends object>(row: unknown): T {
  return Object.assign({}, row) as T;
}

export class DisasterStore {
  public readonly dataFilePath: string | null;
  private readonly dataDir: string | null;
  private readonly db: DatabaseSync;
  private placesCache: PlaceRecord[] = [];
  private placesByPcode = new Map<string, PlaceRecord>();
  private dsPlaces: PlaceRecord[] = [];
  private marinePlaces: PlaceRecord[] = [];
  private riverBasinPlaces: PlaceRecord[] = [];
  private writeChain: Promise<void> = Promise.resolve();

  constructor(dataset: SeedDataset | null, dbFilePath: string | null = null) {
    if (dbFilePath) {
      const resolved = path.resolve(dbFilePath);
      this.dataFilePath = resolved;
      this.dataDir = path.dirname(resolved);
      fs.mkdirSync(this.dataDir, { recursive: true });
      this.db = new DatabaseSync(resolved);
      this.db.exec(
        "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;"
      );
    } else {
      this.dataFilePath = null;
      this.dataDir = null;
      this.db = new DatabaseSync(":memory:");
      this.db.exec("PRAGMA foreign_keys = ON;");
    }

    this.db.exec(SCHEMA_SQL);
    const docCols = this.db.prepare("PRAGMA table_info(documents)").all() as Array<{ name: string }>;
    if (!docCols.some((c) => c.name === "scope_key")) {
      this.db.exec("ALTER TABLE documents ADD COLUMN scope_key TEXT");
    }

    if (dataset) {
      this.importSeedDataset(dataset);
    }
    this.loadPlacesCache();
  }

  static fromFile(dbFilePath: string, legacyJsonSeedPath?: string | null): DisasterStore {
    const resolvedDb = path.resolve(dbFilePath);
    const dbExists = fs.existsSync(resolvedDb);

    if (dbExists) {
      const store = new DisasterStore(null, resolvedDb);
      const counts = store.db
        .prepare(
          "SELECT (SELECT COUNT(*) FROM places) AS p_cnt, (SELECT COUNT(*) FROM documents) AS d_cnt"
        )
        .get() as { p_cnt: number; d_cnt: number };
      if (legacyJsonSeedPath) {
        const resolvedSeed = path.resolve(legacyJsonSeedPath);
        if (fs.existsSync(resolvedSeed)) {
          if (counts.p_cnt === 0 && counts.d_cnt === 0) {
            console.info(`[store] Importing legacy JSON seed ${resolvedSeed} into SQLite ${resolvedDb}...`);
            const parsed = JSON.parse(fs.readFileSync(resolvedSeed, "utf-8")) as SeedDataset;
            store.importSeedDataset(parsed);
            store.loadPlacesCache();
          } else {
            try {
              const parsed = JSON.parse(fs.readFileSync(resolvedSeed, "utf-8")) as SeedDataset;
              const missingPlaces = (parsed.places || []).filter(
                (p) => !store.placesByPcode.has(p.p_code)
              );
              if (missingPlaces.length > 0) {
                console.info(
                  `[store] Syncing ${missingPlaces.length} new place(s) from ${resolvedSeed} into SQLite ${resolvedDb}...`
                );
                store.upsertPlaces(missingPlaces);
              }
            } catch (err) {
              console.warn(
                `[store] Skipping optional place sync from ${resolvedSeed}:`,
                err instanceof Error ? err.message : err
              );
            }
          }
        }
      }
      return store;
    }

    const candidateSeeds = [
      legacyJsonSeedPath ? path.resolve(legacyJsonSeedPath) : null,
      path.join(path.dirname(resolvedDb), "disaster-data.json"),
    ].filter((p): p is string => Boolean(p));

    for (const seedPath of candidateSeeds) {
      if (fs.existsSync(seedPath)) {
        console.info(`[store] Migrating ${seedPath} to SQLite database at ${resolvedDb}...`);
        const parsed = JSON.parse(fs.readFileSync(seedPath, "utf-8")) as SeedDataset;
        return new DisasterStore(parsed, resolvedDb);
      }
    }

    console.warn(`[store] Database and seed not found at ${resolvedDb}, initializing empty SQLite store.`);
    return new DisasterStore(
      {
        places: [],
        documents: [],
        alerts: [],
        audit_rejected: [],
        system_status: [],
        alert_events: [],
      },
      resolvedDb
    );
  }

  private importSeedDataset(dataset: SeedDataset): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const insertPlace = this.db.prepare(`
        INSERT OR REPLACE INTO places (
          p_code, admin_level, name_en, normalized_name, province_pcode, province_name,
          district_pcode, district_name, min_lon, min_lat, max_lon, max_lat, geometry_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const p of dataset.places || []) {
        insertPlace.run(
          p.p_code,
          p.admin_level,
          p.name_en,
          p.normalized_name,
          p.province_pcode,
          p.province_name,
          p.district_pcode ?? null,
          p.district_name ?? null,
          p.min_lon,
          p.min_lat,
          p.max_lon,
          p.max_lat,
          JSON.stringify(p.geometry)
        );
      }

      const insertDoc = this.db.prepare(`
        INSERT OR IGNORE INTO documents (
          id, source_system, bulletin_type, scope_key, source_url, content_hash, issued_at, expires_at,
          is_superseded, headline_summary, headline_summary_si, headline_summary_ta
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const d of dataset.documents || []) {
        insertDoc.run(
          d.id,
          d.source_system,
          d.bulletin_type,
          d.scope_key ?? null,
          d.source_url ?? null,
          d.content_hash,
          d.issued_at,
          d.expires_at ?? null,
          Number(d.is_superseded ?? 0),
          d.headline_summary ?? null,
          d.headline_summary_si ?? null,
          d.headline_summary_ta ?? null
        );
      }

      const insertAlert = this.db.prepare(`
        INSERT OR IGNORE INTO alerts (
          id, document_id, source_system, admin_level, province_pcode, province_name,
          district_pcode, district_name, ds_pcode, ds_name, hazard, severity, native_level,
          affected_families, affected_persons, deaths, injured, missing,
          houses_fully_damaged, houses_partially_damaged, safety_centers,
          rainfall_mm, water_level_m, reason, source_snippet, verification_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const a of dataset.alerts || []) {
        insertAlert.run(
          a.id,
          a.document_id,
          a.source_system,
          a.admin_level,
          a.province_pcode,
          a.province_name,
          a.district_pcode ?? null,
          a.district_name ?? null,
          a.ds_pcode ?? null,
          a.ds_name ?? null,
          a.hazard,
          a.severity,
          a.native_level ?? null,
          a.affected_families ?? null,
          a.affected_persons ?? null,
          a.deaths ?? null,
          a.injured ?? null,
          a.missing ?? null,
          a.houses_fully_damaged ?? null,
          a.houses_partially_damaged ?? null,
          a.safety_centers ?? null,
          a.rainfall_mm ?? null,
          a.water_level_m ?? null,
          a.reason,
          a.source_snippet ?? null,
          a.verification_status
        );
      }

      const insertRej = this.db.prepare(`
        INSERT OR IGNORE INTO audit_rejected (
          id, document_id, raw_location_name, admin_level, rejection_reason, source_snippet
        ) VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const r of dataset.audit_rejected || []) {
        insertRej.run(
          r.id,
          r.document_id,
          r.raw_location_name,
          r.admin_level,
          r.rejection_reason,
          r.source_snippet ?? null
        );
      }

      const insertStatus = this.db.prepare(`
        INSERT OR REPLACE INTO system_status (
          source_system, last_checked_at, last_success_at, status, last_error
        ) VALUES (?, ?, ?, ?, ?)
      `);
      for (const s of dataset.system_status || []) {
        insertStatus.run(
          s.source_system,
          s.last_checked_at ?? null,
          s.last_success_at ?? null,
          s.status,
          s.last_error ?? null
        );
      }

      const insertEvent = this.db.prepare(`
        INSERT OR IGNORE INTO alert_events (
          id, document_id, source_system, bulletin_type, event_type, admin_level,
          p_code, place_name, hazard, previous_severity, new_severity, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const e of dataset.alert_events || []) {
        insertEvent.run(
          e.id,
          e.document_id,
          e.source_system,
          e.bulletin_type,
          e.event_type,
          e.admin_level,
          e.p_code,
          e.place_name,
          e.hazard,
          e.previous_severity ?? null,
          e.new_severity ?? null,
          e.created_at
        );
      }

      if (dataset.seen_urls?.length) {
        const insertSeen = this.db.prepare(
          "INSERT OR IGNORE INTO seen_urls (url, document_id) VALUES (?, ?)"
        );
        for (const entry of dataset.seen_urls) {
          if (entry && typeof entry.url === "string" && entry.url.trim() && Number.isInteger(entry.document_id)) {
            insertSeen.run(entry.url.trim(), entry.document_id);
          }
        }
      }

      if (dataset.failed_urls?.length) {
        const insertFailed = this.db.prepare(
          "INSERT OR REPLACE INTO failed_urls (url, attempts, last_error, next_retry_at) VALUES (?, ?, ?, ?)"
        );
        for (const entry of dataset.failed_urls) {
          if (
            entry &&
            typeof entry.url === "string" &&
            entry.url.trim() &&
            typeof entry.next_retry_at === "string"
          ) {
            insertFailed.run(
              entry.url.trim(),
              Math.max(1, Number(entry.attempts) || 1),
              entry.last_error ?? null,
              entry.next_retry_at
            );
          }
        }
      }

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private loadPlacesCache(): void {
    const rows = this.db.prepare("SELECT * FROM places ORDER BY p_code ASC").all() as Array<{
      p_code: string;
      admin_level: PlaceRecord["admin_level"];
      name_en: string;
      normalized_name: string;
      province_pcode: string;
      province_name: string;
      district_pcode: string | null;
      district_name: string | null;
      min_lon: number;
      min_lat: number;
      max_lon: number;
      max_lat: number;
      geometry_json: string;
    }>;

    this.placesCache = rows.map((r) => ({
      p_code: r.p_code,
      admin_level: r.admin_level,
      name_en: r.name_en,
      normalized_name: r.normalized_name,
      province_pcode: r.province_pcode,
      province_name: r.province_name,
      district_pcode: r.district_pcode,
      district_name: r.district_name,
      min_lon: r.min_lon,
      min_lat: r.min_lat,
      max_lon: r.max_lon,
      max_lat: r.max_lat,
      geometry: JSON.parse(r.geometry_json),
    }));
    this.placesByPcode = new Map(this.placesCache.map((p) => [p.p_code, p]));
    this.dsPlaces = this.placesCache.filter((p) => p.admin_level === "ds_division");
    this.marinePlaces = this.placesCache.filter((p) => p.admin_level === "marine_zone");
    this.riverBasinPlaces = this.placesCache.filter((p) => p.admin_level === "river_basin");
  }

  upsertPlaces(places: PlaceRecord[]): void {
    if (!places.length) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const insertPlace = this.db.prepare(`
        INSERT OR REPLACE INTO places (
          p_code, admin_level, name_en, normalized_name, province_pcode, province_name,
          district_pcode, district_name, min_lon, min_lat, max_lon, max_lat, geometry_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const p of places) {
        insertPlace.run(
          p.p_code,
          p.admin_level,
          p.name_en,
          p.normalized_name,
          p.province_pcode,
          p.province_name,
          p.district_pcode ?? null,
          p.district_name ?? null,
          p.min_lon,
          p.min_lat,
          p.max_lon,
          p.max_lat,
          JSON.stringify(p.geometry)
        );
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    this.loadPlacesCache();
  }

  close(): void {
    if (this.db.isOpen) {
      this.db.close();
    }
  }

  async withWriteLock<T>(fn: () => Promise<T> | T): Promise<T> {
    let release!: () => void;
    const prev = this.writeChain;
    this.writeChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = await fn();
      this.db.exec("COMMIT");
      // Checkpoint WAL outside the committed transaction so readers/backups see durable writes
      this.persistAtomic();
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure if transaction was already closed
      }
      throw err;
    } finally {
      release();
    }
  }

  persistAtomic(): void {
    if (!this.dataFilePath || !this.db.isOpen) return;
    // Checkpoint WAL lazily when called outside an active write transaction
    try {
      this.db.exec("PRAGMA wal_checkpoint(PASSIVE)");
    } catch {
      // Safe no-op if a transaction is still active; COMMIT persists durability
    }
  }

  exportSeedFile(targetPath: string): void {
    const resolved = path.resolve(targetPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const snapshot: SeedDataset = {
      places: this.allPlaces,
      documents: this.documents,
      alerts: this.alerts,
      audit_rejected: this.auditRejected,
      system_status: this.systemStatus,
      alert_events: this.alertEvents,
      seen_urls: this.seenUrls,
      failed_urls: this.failedUrls,
    };
    const tmpPath = `${resolved}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(snapshot), "utf-8");
    fs.renameSync(tmpPath, resolved);
  }

  get seenUrls(): SeenUrlRecord[] {
    return this.db
      .prepare("SELECT url, document_id FROM seen_urls ORDER BY url ASC")
      .all()
      .map((r) => toPlainObject<SeenUrlRecord>(r));
  }

  get failedUrls(): FailedUrlRecord[] {
    return this.db
      .prepare("SELECT url, attempts, last_error, next_retry_at FROM failed_urls ORDER BY url ASC")
      .all()
      .map((r) => toPlainObject<FailedUrlRecord>(r));
  }

  isUrlInBackoff(sourceUrl: string, nowMs = Date.now()): boolean {
    const row = this.db
      .prepare("SELECT next_retry_at FROM failed_urls WHERE url = ? LIMIT 1")
      .get(sourceUrl) as { next_retry_at: string } | undefined;
    if (!row) return false;
    const retryMs = parseUtcTimestampMs(row.next_retry_at);
    return Number.isFinite(retryMs) && retryMs > nowMs;
  }

  recordFailedUrl(sourceUrl: string, error: string, nowMs = Date.now()): FailedUrlRecord {
    const existing = this.db
      .prepare("SELECT attempts FROM failed_urls WHERE url = ? LIMIT 1")
      .get(sourceUrl) as { attempts: number } | undefined;
    const attempts = (existing?.attempts ?? 0) + 1;
    // Exponential backoff: 30m, 2h, 6h, 24h, capped at 72h
    const backoffMinutes = [30, 120, 360, 1440, 4320];
    const delayMin = backoffMinutes[Math.min(attempts - 1, backoffMinutes.length - 1)];
    const nextRetryAt = new Date(nowMs + delayMin * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const lastError = error.slice(0, 300);
    this.db
      .prepare(
        `
        INSERT INTO failed_urls (url, attempts, last_error, next_retry_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(url) DO UPDATE SET
          attempts = excluded.attempts,
          last_error = excluded.last_error,
          next_retry_at = excluded.next_retry_at
      `
      )
      .run(sourceUrl, attempts, lastError, nextRetryAt);
    return {
      url: sourceUrl,
      attempts,
      last_error: lastError,
      next_retry_at: nextRetryAt,
    };
  }

  clearFailedUrl(sourceUrl: string): void {
    this.db.prepare("DELETE FROM failed_urls WHERE url = ?").run(sourceUrl);
  }

  get allPlaces(): PlaceRecord[] {
    return this.placesCache;
  }

  get dsDivisions(): PlaceRecord[] {
    return this.dsPlaces;
  }

  get marineZones(): PlaceRecord[] {
    return this.marinePlaces;
  }

  get riverBasins(): PlaceRecord[] {
    return this.riverBasinPlaces;
  }

  get documents(): DocumentRecord[] {
    return this.db
      .prepare("SELECT * FROM documents ORDER BY id ASC")
      .all()
      .map((r) => toPlainObject<DocumentRecord>(r));
  }

  get alerts(): AlertRecord[] {
    return this.db
      .prepare("SELECT * FROM alerts ORDER BY id ASC")
      .all()
      .map((r) => toPlainObject<AlertRecord>(r));
  }

  get auditRejected(): AuditRejectedRecord[] {
    return this.db
      .prepare("SELECT * FROM audit_rejected ORDER BY id ASC")
      .all()
      .map((r) => toPlainObject<AuditRejectedRecord>(r));
  }

  getDocumentCount(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS cnt FROM documents").get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  getAlertCount(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS cnt FROM alerts").get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  getAuditRejectedCount(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS cnt FROM audit_rejected").get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  getActiveDocuments(includeExpired = false, nowMs = Date.now()): DocumentRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM documents WHERE is_superseded = 0 ORDER BY issued_at DESC, id DESC")
      .all()
      .map((r) => toPlainObject<DocumentRecord>(r));
    return rows.filter((d) => isDocActive(d, includeExpired, nowMs));
  }

  getDataVersion(): string {
    const row = this.db
      .prepare(
        `
        SELECT
          (SELECT COUNT(*) FROM documents) AS doc_cnt,
          (SELECT COALESCE(MAX(id), 0) FROM documents) AS doc_max,
          (SELECT COUNT(*) FROM documents WHERE is_superseded = 0) AS active_doc_cnt,
          (SELECT COUNT(*) FROM alerts) AS alert_cnt,
          (SELECT COALESCE(MAX(id), 0) FROM alerts) AS alert_max,
          (SELECT COALESCE(MAX(id), 0) FROM alert_events) AS evt_max,
          (SELECT COUNT(*) FROM audit_rejected) AS rej_cnt,
          (SELECT COALESCE(MAX(last_checked_at), '') FROM system_status) AS status_ts
      `
      )
      .get() as Record<string, string | number> | undefined;
    if (!row) return "0";
    return [
      row.doc_cnt,
      row.doc_max,
      row.active_doc_cnt,
      row.alert_cnt,
      row.alert_max,
      row.evt_max,
      row.rej_cnt,
      row.status_ts,
    ].join(":");
  }

  getAlertById(alertId: number): JoinedAlert | null {
    const row = this.db
      .prepare(
        `
        SELECT
          a.*,
          d.issued_at AS issued_at,
          d.expires_at AS expires_at,
          COALESCE(NULLIF(d.bulletin_type, ''), 'general') AS bulletin_type,
          d.headline_summary AS headline_summary,
          d.headline_summary_si AS headline_summary_si,
          d.headline_summary_ta AS headline_summary_ta,
          d.source_url AS source_url
        FROM alerts a
        INNER JOIN documents d ON d.id = a.document_id
        WHERE a.id = ?
        LIMIT 1
      `
      )
      .get(alertId);
    return row ? toPlainObject<JoinedAlert>(row) : null;
  }

  queryDocuments(options: {
    source_system?: string;
    bulletin_type?: string;
    include_expired?: boolean;
    include_superseded?: boolean;
    limit?: number;
    nowMs?: number;
  } = {}): Array<DocumentRecord & { alert_count: number; high_severity_count: number }> {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (!options.include_superseded) {
      clauses.push("d.is_superseded = 0");
    }
    if (options.source_system) {
      clauses.push("d.source_system = ?");
      params.push(options.source_system);
    }
    if (options.bulletin_type) {
      clauses.push("COALESCE(NULLIF(d.bulletin_type, ''), 'general') = ?");
      params.push(options.bulletin_type);
    }

    const whereSql = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `
        SELECT
          d.*,
          COUNT(a.id) AS alert_count,
          COALESCE(SUM(CASE WHEN a.severity = 'high' THEN 1 ELSE 0 END), 0) AS high_severity_count
        FROM documents d
        LEFT JOIN alerts a ON a.document_id = d.id AND a.verification_status = 'verified'
        ${whereSql}
        GROUP BY d.id
        ORDER BY d.issued_at DESC, d.id DESC
      `
      )
      .all(...params)
      .map((r) => {
        const plain = toPlainObject<
          DocumentRecord & { alert_count: number; high_severity_count: number }
        >(r);
        return {
          ...plain,
          alert_count: Number(plain.alert_count ?? 0),
          high_severity_count: Number(plain.high_severity_count ?? 0),
        };
      });

    const nowMs = options.nowMs ?? Date.now();
    const filtered = options.include_superseded
      ? rows
      : rows.filter((d) => isDocActive(d, Boolean(options.include_expired), nowMs));
    return options.limit ? filtered.slice(0, options.limit) : filtered;
  }

  getLatestIssuedAtBySource(sourceSystem: string): string | null {
    const row = this.db
      .prepare("SELECT MAX(issued_at) AS latest FROM documents WHERE source_system = ?")
      .get(sourceSystem) as { latest: string | null } | undefined;
    return row?.latest ?? null;
  }

  getActiveAuditRejected(includeExpired = false, nowMs = Date.now()): Array<
    AuditRejectedRecord & { source_system: string; bulletin_type: string; issued_at: string }
  > {
    const rows = this.db
      .prepare(
        `
        SELECT
          r.*,
          d.source_system AS source_system,
          d.bulletin_type AS bulletin_type,
          d.issued_at AS issued_at,
          d.expires_at AS expires_at,
          d.is_superseded AS is_superseded
        FROM audit_rejected r
        INNER JOIN documents d ON d.id = r.document_id
        WHERE d.is_superseded = 0
        ORDER BY r.id DESC
      `
      )
      .all() as unknown as Array<
      AuditRejectedRecord & {
        source_system: string;
        bulletin_type: string;
        issued_at: string;
        expires_at: string | null;
        is_superseded: number;
      }
    >;

    const active: Array<AuditRejectedRecord & { source_system: string; bulletin_type: string; issued_at: string }> =
      [];
    for (const rawRow of rows) {
      const plain = toPlainObject<
        AuditRejectedRecord & {
          source_system: string;
          bulletin_type: string;
          issued_at: string;
          expires_at: string | null;
          is_superseded: number;
        }
      >(rawRow);
      if (!isDocActive(plain, includeExpired, nowMs)) continue;
      const { expires_at: _exp, is_superseded: _sup, ...rest } = plain;
      active.push(rest);
    }
    return active;
  }

  get systemStatus(): SystemStatusRecord[] {
    return this.db
      .prepare("SELECT * FROM system_status ORDER BY source_system ASC")
      .all()
      .map((r) => toPlainObject<SystemStatusRecord>(r));
  }

  get alertEvents(): AlertEventRecord[] {
    return this.db
      .prepare("SELECT * FROM alert_events ORDER BY id ASC")
      .all()
      .map((r) => toPlainObject<AlertEventRecord>(r));
  }

  getRecentAlertEvents(limit: number): AlertEventRecord[] {
    return this.db
      .prepare("SELECT * FROM alert_events ORDER BY id DESC LIMIT ?")
      .all(limit)
      .map((r) => toPlainObject<AlertEventRecord>(r));
  }

  pruneOldData(
    retentionDays = 30,
    nowMs = Date.now()
  ): { documentsDeleted: number; eventsDeleted: number; failedUrlsDeleted: number } {
    const safeDays = Number.isFinite(retentionDays) && retentionDays > 0 ? retentionDays : 30;
    const cutoffDate = new Date(nowMs - safeDays * 86_400_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    const cutoffSql =
      `${cutoffDate.getUTCFullYear()}-${pad(cutoffDate.getUTCMonth() + 1)}-${pad(cutoffDate.getUTCDate())} ` +
      `${pad(cutoffDate.getUTCHours())}:${pad(cutoffDate.getUTCMinutes())}:${pad(cutoffDate.getUTCSeconds())}`;
    const cutoffIso = cutoffDate.toISOString().replace(/\.\d{3}Z$/, "Z");

    const docsRes = this.db
      .prepare("DELETE FROM documents WHERE is_superseded = 1 AND issued_at < ?")
      .run(cutoffSql);
    const eventsRes = this.db
      .prepare("DELETE FROM alert_events WHERE created_at < ?")
      .run(cutoffSql);
    const failedRes = this.db
      .prepare("DELETE FROM failed_urls WHERE next_retry_at < ?")
      .run(cutoffIso);

    return {
      documentsDeleted: Number(docsRes.changes ?? 0),
      eventsDeleted: Number(eventsRes.changes ?? 0),
      failedUrlsDeleted: Number(failedRes.changes ?? 0),
    };
  }

  getPlaceByPcode(pCode: string): PlaceRecord | undefined {
    return this.placesByPcode.get(pCode);
  }

  getDocumentById(docId: number): DocumentRecord | undefined {
    const row = this.db.prepare("SELECT * FROM documents WHERE id = ?").get(docId);
    return row ? toPlainObject<DocumentRecord>(row) : undefined;
  }

  findDocumentByHash(contentHash: string): DocumentRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM documents WHERE content_hash = ? LIMIT 1")
      .get(contentHash);
    return row ? toPlainObject<DocumentRecord>(row) : undefined;
  }

  recordSeenUrl(sourceUrl: string | null | undefined, documentId: number): void {
    if (!sourceUrl) return;
    this.db
      .prepare("INSERT OR IGNORE INTO seen_urls (url, document_id) VALUES (?, ?)")
      .run(sourceUrl, documentId);
  }

  hasDocumentUrl(sourceUrl: string): boolean {
    const row = this.db
      .prepare(
        `
        SELECT 1 AS found FROM documents WHERE source_url = ?
        UNION ALL
        SELECT 1 AS found FROM seen_urls WHERE url = ?
        LIMIT 1
      `
      )
      .get(sourceUrl, sourceUrl);
    return Boolean(row);
  }

  joinAlert(alert: AlertRecord): JoinedAlert | null {
    const doc = this.getDocumentById(alert.document_id);
    if (!doc) return null;
    return {
      ...alert,
      issued_at: doc.issued_at,
      expires_at: doc.expires_at,
      bulletin_type: doc.bulletin_type || "general",
      headline_summary: doc.headline_summary,
      headline_summary_si: doc.headline_summary_si,
      headline_summary_ta: doc.headline_summary_ta,
      source_url: doc.source_url,
    };
  }

  getMeta() {
    const rows = this.systemStatus;
    if (!rows.length) {
      return { data_status: "seeded_or_local", sources: {} };
    }
    const sources: Record<
      string,
      {
        last_checked_at: string | null;
        last_success_at: string | null;
        status: string;
        last_error: string | null;
      }
    > = {};
    let degraded = false;
    for (const row of rows) {
      if (row.status === "degraded") degraded = true;
      sources[row.source_system] = {
        last_checked_at: toIsoSlst(row.last_checked_at),
        last_success_at: toIsoSlst(row.last_success_at),
        status: row.status,
        last_error: row.last_error ?? null,
      };
    }
    return {
      data_status: degraded ? "degraded" : "live",
      sources,
    };
  }

  formatAlerts(rows: JoinedAlert[], includeGeo = false, lang: Lang = "en") {
    const sorted = [...rows].sort((a, b) => {
      const sevDiff = (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9);
      if (sevDiff !== 0) return sevDiff;
      return (LEVEL_RANK[a.admin_level] ?? 9) - (LEVEL_RANK[b.admin_level] ?? 9);
    });

    const hazardMap = HAZARD_LABELS[lang] || HAZARD_LABELS.en;
    const severityMap = SEVERITY_LABELS[lang] || SEVERITY_LABELS.en;

    return sorted.map((r) => {
      const isMarine = r.admin_level === "marine_zone";
      const isRiverBasin = r.admin_level === "river_basin";
      const marinePlaceName = isMarine
        ? r.ds_name || this.placesByPcode.get(r.ds_pcode || "")?.name_en || r.province_name
        : null;
      const riverBasinPlaceName = isRiverBasin
        ? r.ds_name || this.placesByPcode.get(r.ds_pcode || "")?.name_en || r.province_name
        : null;
      const placeName =
        r.admin_level === "ds_division"
          ? r.ds_name
          : isMarine
            ? marinePlaceName
            : isRiverBasin
              ? riverBasinPlaceName
              : r.admin_level === "district"
                ? r.district_name
                : r.province_name;

      const metrics: Record<string, number> = {};
      for (const field of METRIC_FIELDS) {
        const val = r[field];
        if (val !== null && val !== undefined) {
          metrics[field] = val;
        }
      }

      const headlineSummary =
        lang === "si"
          ? sanitizeLocalizedHeadline(r.headline_summary_si, "si") || r.headline_summary
          : lang === "ta"
            ? sanitizeLocalizedHeadline(r.headline_summary_ta, "ta") || r.headline_summary
            : r.headline_summary;

      const item: Record<string, unknown> = {
        id: r.id,
        place: placeName,
        admin_level: r.admin_level,
        marine_zone: marinePlaceName,
        river_basin: riverBasinPlaceName,
        ds_division: isMarine || isRiverBasin ? null : r.ds_name,
        district: r.district_name,
        province: r.province_name,
        hazard: r.hazard,
        hazard_label: hazardMap[r.hazard] || r.hazard,
        severity: r.severity,
        severity_label: severityMap[r.severity] || r.severity,
        native_level: r.native_level,
        reason: r.reason,
        metrics,
        source_system: r.source_system,
        bulletin_type: r.bulletin_type || "general",
        headline_summary: headlineSummary,
        source_url: r.source_url,
        source_snippet: r.source_snippet,
        verification_status: r.verification_status,
        issued_at: toIsoSlst(r.issued_at) ?? r.issued_at,
        expires_at: toIsoSlst(r.expires_at),
      };

      if (includeGeo) {
        const pcode = r.ds_pcode || r.district_pcode || r.province_pcode;
        const place = pcode ? this.placesByPcode.get(pcode) : undefined;
        if (place?.geometry) {
          item.geometry = place.geometry;
        }
      }

      return item;
    });
  }

  queryFilteredAlerts(options: {
    hazard?: string;
    severity?: string;
    source_system?: string;
    bulletin_type?: string;
    admin_level?: string;
    verification_status?: string;
    district_pcode?: string;
    province_pcode?: string;
    p_code?: string;
    sinceMs?: number;
    include_unverified?: boolean;
    include_expired?: boolean;
    nowMs?: number;
  }): JoinedAlert[] {
    const clauses: string[] = ["d.is_superseded = 0"];
    const params: Array<string | number> = [];

    if (options.hazard) {
      clauses.push("a.hazard = ?");
      params.push(options.hazard);
    }
    if (options.severity) {
      clauses.push("a.severity = ?");
      params.push(options.severity);
    }
    if (options.source_system) {
      clauses.push("a.source_system = ?");
      params.push(options.source_system);
    }
    if (options.bulletin_type) {
      clauses.push("COALESCE(NULLIF(d.bulletin_type, ''), 'general') = ?");
      params.push(options.bulletin_type);
    }
    if (options.admin_level) {
      clauses.push("a.admin_level = ?");
      params.push(options.admin_level);
    }
    if (options.district_pcode) {
      clauses.push("a.district_pcode = ?");
      params.push(options.district_pcode);
    }
    if (options.province_pcode) {
      clauses.push("a.province_pcode = ?");
      params.push(options.province_pcode);
    }
    if (options.p_code) {
      clauses.push("(a.ds_pcode = ? OR a.district_pcode = ? OR a.province_pcode = ?)");
      params.push(options.p_code, options.p_code, options.p_code);
    }
    if (options.verification_status) {
      clauses.push("a.verification_status = ?");
      params.push(options.verification_status);
    } else if (!options.include_unverified) {
      clauses.push("a.verification_status = 'verified'");
    }

    const sql = `
      SELECT
        a.*,
        d.issued_at AS issued_at,
        d.expires_at AS expires_at,
        COALESCE(NULLIF(d.bulletin_type, ''), 'general') AS bulletin_type,
        d.headline_summary AS headline_summary,
        d.headline_summary_si AS headline_summary_si,
        d.headline_summary_ta AS headline_summary_ta,
        d.source_url AS source_url,
        d.is_superseded AS doc_is_superseded
      FROM alerts a
      INNER JOIN documents d ON d.id = a.document_id
      WHERE ${clauses.join(" AND ")}
      ORDER BY a.id ASC
    `;

    const rows = this.db.prepare(sql).all(...params) as unknown as Array<
      JoinedAlert & { doc_is_superseded: number }
    >;

    const nowMs = options.nowMs ?? Date.now();
    const results: JoinedAlert[] = [];
    for (const rawRow of rows) {
      const { doc_is_superseded, ...joined } = toPlainObject<
        JoinedAlert & { doc_is_superseded: number }
      >(rawRow);
      if (
        !isDocActive(
          {
            is_superseded: doc_is_superseded,
            issued_at: joined.issued_at,
            expires_at: joined.expires_at,
            source_system: joined.source_system,
            bulletin_type: joined.bulletin_type,
          },
          Boolean(options.include_expired),
          nowMs
        )
      ) {
        continue;
      }
      if (options.sinceMs !== undefined && Number.isFinite(options.sinceMs)) {
        const issuedMs = parseUtcTimestampMs(joined.issued_at);
        if (!Number.isFinite(issuedMs) || issuedMs < options.sinceMs) {
          continue;
        }
      }
      results.push(joined);
    }
    return results;
  }

  private getActiveDocumentsInScope(
    sourceSystem: string | string[],
    bulletinType: string | string[],
    scopeKeys?: string[] | null
  ): DocumentRecord[] {
    const sources = Array.isArray(sourceSystem) ? sourceSystem : [sourceSystem];
    const sourcePlaceholders = sources.map(() => "?").join(", ");
    const types = Array.isArray(bulletinType) ? bulletinType : [bulletinType];
    const typePlaceholders = types.map(() => "?").join(", ");
    const docs = this.db
      .prepare(
        `
        SELECT * FROM documents
        WHERE source_system IN (${sourcePlaceholders}) AND bulletin_type IN (${typePlaceholders}) AND is_superseded = 0
        ORDER BY issued_at DESC, id DESC
      `
      )
      .all(...sources, ...types)
      .map((r) => toPlainObject<DocumentRecord>(r));

    if (!scopeKeys || scopeKeys.length === 0) {
      return docs;
    }
    const targetSet = new Set(scopeKeys.map((k) => k.trim().toLowerCase()).filter(Boolean));
    if (targetSet.size === 0) {
      return docs;
    }
    return docs.filter((doc) => {
      if (!doc.scope_key) return false;
      const docScopes = doc.scope_key
        .split(",")
        .map((k) => k.trim().toLowerCase())
        .filter(Boolean);
      return docScopes.some((s) => targetSet.has(s));
    });
  }

  snapshotActiveAlerts(
    sourceSystem: string | string[],
    bulletinType: string | string[],
    scopeKeys?: string[] | null,
    asOfMs = Date.now()
  ): Map<string, ActiveAlertSnapshotEntry> {
    const activeDocs = this.getActiveDocumentsInScope(sourceSystem, bulletinType, scopeKeys).filter(
      (doc) => isDocActive(doc, false, asOfMs)
    );
    if (!activeDocs.length) {
      return new Map();
    }
    const docIds = activeDocs.map((d) => d.id);
    const placeholders = docIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `
        SELECT * FROM alerts
        WHERE document_id IN (${placeholders})
        ORDER BY id ASC
      `
      )
      .all(...docIds)
      .map((r) => toPlainObject<AlertRecord>(r));

    const snapshot = new Map<string, ActiveAlertSnapshotEntry>();
    for (const a of rows) {
      const pCode = a.ds_pcode || a.district_pcode || a.province_pcode;
      const placeName =
        (a.admin_level === "ds_division" ||
        a.admin_level === "marine_zone" ||
        a.admin_level === "river_basin"
          ? a.ds_name || this.placesByPcode.get(pCode)?.name_en
          : a.admin_level === "district"
            ? a.district_name
            : a.province_name) || pCode;
      const key = `${pCode}::${a.hazard}`;
      const existing = snapshot.get(key);
      if (!existing || a.severity === "high") {
        snapshot.set(key, {
          admin_level: a.admin_level,
          p_code: pCode,
          place_name: placeName,
          hazard: a.hazard,
          severity: a.severity,
        });
      }
    }
    return snapshot;
  }

  getLatestActiveDocument(
    sourceSystem: string | string[],
    bulletinType: string | string[],
    scopeKeys?: string[] | null
  ): DocumentRecord | undefined {
    return this.getActiveDocumentsInScope(sourceSystem, bulletinType, scopeKeys)[0];
  }

  supersedeDocuments(
    sourceSystem: string | string[],
    bulletinType: string | string[],
    scopeKeys?: string[] | null
  ): void {
    const activeDocs = this.getActiveDocumentsInScope(sourceSystem, bulletinType, scopeKeys);
    if (!activeDocs.length) return;
    const docIds = activeDocs.map((d) => d.id);
    const placeholders = docIds.map(() => "?").join(", ");
    this.db
      .prepare(
        `
        UPDATE documents
        SET is_superseded = 1
        WHERE id IN (${placeholders})
      `
      )
      .run(...docIds);
  }

  insertDocument(
    docInput: Omit<DocumentRecord, "id" | "is_superseded"> & { is_superseded?: number }
  ): DocumentRecord {
    const isSuperseded = docInput.is_superseded ?? 0;
    const scopeKey = docInput.scope_key ?? null;
    const res = this.db
      .prepare(
        `
        INSERT INTO documents (
          source_system, bulletin_type, scope_key, source_url, content_hash, issued_at, expires_at,
          is_superseded, headline_summary, headline_summary_si, headline_summary_ta
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `
      )
      .run(
        docInput.source_system,
        docInput.bulletin_type,
        scopeKey,
        docInput.source_url ?? null,
        docInput.content_hash,
        docInput.issued_at,
        docInput.expires_at ?? null,
        isSuperseded,
        docInput.headline_summary ?? null,
        docInput.headline_summary_si ?? null,
        docInput.headline_summary_ta ?? null
      );

    return {
      ...docInput,
      scope_key: scopeKey,
      id: Number(res.lastInsertRowid),
      is_superseded: isSuperseded,
    };
  }

  insertAlert(alertInput: Omit<AlertRecord, "id">): AlertRecord {
    const res = this.db
      .prepare(
        `
        INSERT INTO alerts (
          document_id, source_system, admin_level, province_pcode, province_name,
          district_pcode, district_name, ds_pcode, ds_name, hazard, severity, native_level,
          affected_families, affected_persons, deaths, injured, missing,
          houses_fully_damaged, houses_partially_damaged, safety_centers,
          rainfall_mm, water_level_m, reason, source_snippet, verification_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `
      )
      .run(
        alertInput.document_id,
        alertInput.source_system,
        alertInput.admin_level,
        alertInput.province_pcode,
        alertInput.province_name,
        alertInput.district_pcode ?? null,
        alertInput.district_name ?? null,
        alertInput.ds_pcode ?? null,
        alertInput.ds_name ?? null,
        alertInput.hazard,
        alertInput.severity,
        alertInput.native_level ?? null,
        alertInput.affected_families ?? null,
        alertInput.affected_persons ?? null,
        alertInput.deaths ?? null,
        alertInput.injured ?? null,
        alertInput.missing ?? null,
        alertInput.houses_fully_damaged ?? null,
        alertInput.houses_partially_damaged ?? null,
        alertInput.safety_centers ?? null,
        alertInput.rainfall_mm ?? null,
        alertInput.water_level_m ?? null,
        alertInput.reason,
        alertInput.source_snippet ?? null,
        alertInput.verification_status
      );

    return {
      ...alertInput,
      id: Number(res.lastInsertRowid),
    };
  }

  insertAuditRejected(rejectedInput: Omit<AuditRejectedRecord, "id">): AuditRejectedRecord {
    const res = this.db
      .prepare(
        `
        INSERT INTO audit_rejected (
          document_id, raw_location_name, admin_level, rejection_reason, source_snippet
        ) VALUES (?, ?, ?, ?, ?)
      `
      )
      .run(
        rejectedInput.document_id,
        rejectedInput.raw_location_name,
        rejectedInput.admin_level,
        rejectedInput.rejection_reason,
        rejectedInput.source_snippet ?? null
      );

    return {
      ...rejectedInput,
      id: Number(res.lastInsertRowid),
    };
  }

  recordAlertEvents(
    docId: number,
    sourceSystem: string,
    bulletinType: string,
    previous: Map<string, ActiveAlertSnapshotEntry>,
    current: Map<string, ActiveAlertSnapshotEntry>
  ): AlertEventRecord[] {
    const now = new Date().toISOString().replace("T", " ").slice(0, 19);
    const created: AlertEventRecord[] = [];
    const insertEvt = this.db.prepare(
      `
      INSERT INTO alert_events (
        document_id, source_system, bulletin_type, event_type, admin_level,
        p_code, place_name, hazard, previous_severity, new_severity, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `
    );

    for (const [key, cur] of current.entries()) {
      const prev = previous.get(key);
      let eventType: AlertEventRecord["event_type"] | null = null;
      let prevSev: string | null = null;

      if (!prev) {
        eventType = "new";
      } else if (prev.severity === "low" && cur.severity === "high") {
        eventType = "escalated";
        prevSev = "low";
      } else if (prev.severity === "high" && cur.severity === "low") {
        eventType = "deescalated";
        prevSev = "high";
      }

      if (!eventType) continue;
      const res = insertEvt.run(
        docId,
        sourceSystem,
        bulletinType,
        eventType,
        cur.admin_level,
        cur.p_code,
        cur.place_name,
        cur.hazard,
        prevSev,
        cur.severity,
        now
      );
      created.push({
        id: Number(res.lastInsertRowid),
        document_id: docId,
        source_system: sourceSystem,
        bulletin_type: bulletinType,
        event_type: eventType,
        admin_level: cur.admin_level,
        p_code: cur.p_code,
        place_name: cur.place_name,
        hazard: cur.hazard,
        previous_severity: prevSev,
        new_severity: cur.severity,
        created_at: now,
      });
    }

    for (const [key, prev] of previous.entries()) {
      if (!current.has(key)) {
        const res = insertEvt.run(
          docId,
          sourceSystem,
          bulletinType,
          "cleared",
          prev.admin_level,
          prev.p_code,
          prev.place_name,
          prev.hazard,
          prev.severity,
          null,
          now
        );
        created.push({
          id: Number(res.lastInsertRowid),
          document_id: docId,
          source_system: sourceSystem,
          bulletin_type: bulletinType,
          event_type: "cleared",
          admin_level: prev.admin_level,
          p_code: prev.p_code,
          place_name: prev.place_name,
          hazard: prev.hazard,
          previous_severity: prev.severity,
          new_severity: null,
          created_at: now,
        });
      }
    }

    return created;
  }

  updateSystemStatus(sourceSystem: string, ok: boolean, reason: string | null = null): void {
    const now = new Date().toISOString();
    const errText = ok ? null : reason || "Unknown failure";
    this.db
      .prepare(
        `
        INSERT INTO system_status (
          source_system, last_checked_at, last_success_at, status, last_error
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(source_system) DO UPDATE SET
          last_checked_at = excluded.last_checked_at,
          last_success_at = CASE WHEN excluded.status = 'live' THEN excluded.last_success_at ELSE system_status.last_success_at END,
          status = excluded.status,
          last_error = excluded.last_error
      `
      )
      .run(
        sourceSystem,
        now,
        ok ? now : null,
        ok ? "live" : "degraded",
        errText
      );
  }
}
