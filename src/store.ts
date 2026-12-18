import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import {
  createClient,
  type Client,
  type InArgs,
  type InStatement,
  type ResultSet,
  type Transaction,
} from "@libsql/client";
import {
  expandRiverBasinTargets,
  HAZARD_LABELS,
  normalizeName,
  sanitizeLocalizedHeadline,
  SEVERITY_LABELS,
  SL_OFFSET_MINUTES,
} from "./places.js";
import { buildSitrepReason, parseSitrepDistrictTotalSnippet } from "./sitrep.js";
import type {
  AlertEventRecord,
  AlertKind,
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

export interface ActiveUnverifiedAlertRecord {
  id: number;
  document_id: number;
  source_system: string;
  bulletin_type: string;
  place: string;
  admin_level: string;
  hazard: string;
  severity: "high" | "low";
  verification_status: string;
  source_snippet: string | null;
  issued_at: string;
}

export const DEFAULT_ALERT_TTL_HOURS = 48;
export const DEFAULT_HYDROLOGY_TTL_HOURS = 12;
export const DEFAULT_EARTHQUAKE_TTL_HOURS = 6;
export const DEFAULT_REMOTE_READ_CACHE_TTL_MS = 30_000;

export function getDefaultTtlHours(sourceSystem?: string | null, bulletinType?: string | null): number {
  if (bulletinType === "river_flood_warning" || bulletinType === "river_flood_withdrawal") {
    return DEFAULT_ALERT_TTL_HOURS;
  }
  if (bulletinType === "water_level_report" || sourceSystem === "irrigation_hydrology") {
    return DEFAULT_HYDROLOGY_TTL_HOURS;
  }
  if (bulletinType === "earthquake_bulletin") {
    return DEFAULT_EARTHQUAKE_TTL_HOURS;
  }
  return DEFAULT_ALERT_TTL_HOURS;
}

export function getAlertKind(sourceSystem: string, bulletinType?: string | null): AlertKind {
  return sourceSystem === "dmc_sitrep" ||
    bulletinType === "sitrep" ||
    bulletinType === "drought_sitrep"
    ? "situation_report"
    : "early_warning";
}

const SUBBASIN_DISPLAY_NAMES: Record<string, string> = {
  ambanganga: "Amban Ganga",
  baduluoya: "Badulu Oya",
  umaoya: "Uma Oya",
  kotmaleoya: "Kotmale Oya",
  kothmaleoya: "Kotmale Oya",
  maguruganga: "Maguru Ganga",
  kukuleganga: "Kukule Ganga",
};

export function extractAlertBasinSlugs(
  row: Pick<
    JoinedAlert,
    "admin_level" | "ds_pcode" | "ds_name" | "bulletin_type" | "scope_key" | "source_snippet" | "reason"
  >,
  placeLookup?: Map<string, PlaceRecord> | ((pCode: string) => PlaceRecord | undefined)
): string[] {
  const slugs = new Set<string>();
  if (row.admin_level === "river_basin") {
    const place = row.ds_pcode
      ? typeof placeLookup === "function"
        ? placeLookup(row.ds_pcode)
        : placeLookup?.get(row.ds_pcode)
      : undefined;
    const slug = place?.normalized_name || normalizeName(row.ds_name || "");
    if (slug) slugs.add(slug);
    return [...slugs];
  }

  const isIrrigationBulletin =
    row.bulletin_type === "river_flood_warning" ||
    row.bulletin_type === "river_flood_withdrawal" ||
    row.bulletin_type === "water_level_report";
  if (!isIrrigationBulletin) {
    return [];
  }

  if (row.scope_key) {
    for (const part of row.scope_key.split(",")) {
      const cleaned = part.trim();
      if (!cleaned) continue;
      const expanded = expandRiverBasinTargets(cleaned);
      if (expanded?.length) {
        for (const t of expanded) slugs.add(t);
      } else {
        const norm = normalizeName(cleaned);
        if (norm) slugs.add(norm);
      }
    }
  }

  if (slugs.size === 0 && row.bulletin_type === "water_level_report") {
    const snippetLead = (row.source_snippet || "").split("|")[0]?.trim() || "";
    const fromLead = snippetLead ? expandRiverBasinTargets(snippetLead) : null;
    if (fromLead?.length) {
      for (const t of fromLead) slugs.add(t);
    } else if (row.reason) {
      const fromReason = expandRiverBasinTargets(row.reason);
      if (fromReason?.length) {
        for (const t of fromReason) slugs.add(t);
      }
    }
  }

  return [...slugs];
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

export function parseUtcTimestampMs(ts: string): number {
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

export function getTursoConfig(): { url: string | null; authToken: string | undefined } {
  const url = (process.env.TURSO_DATABASE_URL || "").trim() || null;
  const authToken = (process.env.TURSO_AUTH_TOKEN || "").trim() || undefined;
  return { url, authToken };
}

export function isRemoteLibsqlUrl(url: string): boolean {
  return /^(libsql|https?|wss?):\/\//i.test(url.trim());
}

export function loadPlacesFromFile(filePath: string): PlaceRecord[] {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) return [];
  const parsed = JSON.parse(fs.readFileSync(resolved, "utf-8")) as PlaceRecord[] | { places?: PlaceRecord[] };
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object" && Array.isArray(parsed.places)) {
    return parsed.places;
  }
  return [];
}

const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS documents (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_docs_active ON documents(source_system, bulletin_type, is_superseded, issued_at)`,
  `CREATE INDEX IF NOT EXISTS idx_docs_url ON documents(source_url)`,
  `CREATE TABLE IF NOT EXISTS seen_urls (
    url TEXT PRIMARY KEY,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_seen_urls_doc ON seen_urls(document_id)`,
  `CREATE TABLE IF NOT EXISTS failed_urls (
    url TEXT PRIMARY KEY,
    attempts INTEGER NOT NULL DEFAULT 1,
    last_error TEXT,
    next_retry_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_failed_urls_retry ON failed_urls(next_retry_at)`,
  `CREATE TABLE IF NOT EXISTS alerts (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_alerts_doc ON alerts(document_id)`,
  `CREATE INDEX IF NOT EXISTS idx_alerts_filters ON alerts(hazard, severity, source_system, admin_level)`,
  `CREATE INDEX IF NOT EXISTS idx_alerts_district ON alerts(district_pcode)`,
  `CREATE INDEX IF NOT EXISTS idx_alerts_province ON alerts(province_pcode)`,
  `CREATE INDEX IF NOT EXISTS idx_alerts_ds ON alerts(ds_pcode)`,
  `CREATE TABLE IF NOT EXISTS audit_rejected (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    raw_location_name TEXT NOT NULL,
    admin_level TEXT NOT NULL,
    rejection_reason TEXT NOT NULL,
    source_snippet TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_audit_doc ON audit_rejected(document_id)`,
  `CREATE TABLE IF NOT EXISTS system_status (
    source_system TEXT PRIMARY KEY,
    last_checked_at TEXT,
    last_success_at TEXT,
    status TEXT NOT NULL,
    last_error TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS alert_events (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_events_doc ON alert_events(document_id)`,
];

function rowsToObjects<T>(rs: ResultSet): T[] {
  const cols = rs.columns;
  return rs.rows.map((row) => {
    const obj: Record<string, unknown> = {};
    for (let i = 0; i < cols.length; i++) {
      const val = row[i];
      obj[cols[i]] = typeof val === "bigint" ? Number(val) : val;
    }
    return obj as T;
  });
}

function normalizeLibsqlTarget(dbTarget: string | null | undefined): {
  url: string;
  filePath: string | null;
  isRemote: boolean;
} {
  if (!dbTarget || dbTarget === ":memory:") {
    return { url: ":memory:", filePath: null, isRemote: false };
  }
  const trimmed = dbTarget.trim();
  if (isRemoteLibsqlUrl(trimmed)) {
    return { url: trimmed, filePath: null, isRemote: true };
  }
  if (trimmed.startsWith("file:")) {
    const rawPath = trimmed.slice("file:".length);
    const resolved = path.resolve(rawPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    return { url: `file:${resolved}`, filePath: resolved, isRemote: false };
  }
  const resolved = path.resolve(trimmed);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  return { url: `file:${resolved}`, filePath: resolved, isRemote: false };
}

export interface ConnectStoreOptions {
  tursoUrl?: string | null;
  tursoAuthToken?: string;
  dbFilePath?: string | null;
  placesPath?: string | null;
  legacyJsonSeedPath?: string | null;
  readCacheTtlMs?: number;
}

export interface CreateStoreOptions {
  url?: string | null;
  authToken?: string;
  places?: PlaceRecord[];
  placesPath?: string | null;
  readCacheTtlMs?: number;
}

export class DisasterStore {
  public readonly dataFilePath: string | null;
  public readonly isRemote: boolean;
  private readonly client: Client;
  private readonly txStorage = new AsyncLocalStorage<Transaction>();
  private readonly readCacheTtlMs: number;
  private readonly maxReadCacheEntries = 256;
  private readonly readCache = new Map<string, { expiresAt: number; value: unknown }>();
  private placesCache: PlaceRecord[] = [];
  private placesByPcode = new Map<string, PlaceRecord>();
  private dsPlaces: PlaceRecord[] = [];
  private marinePlaces: PlaceRecord[] = [];
  private riverBasinPlaces: PlaceRecord[] = [];
  private writeChain: Promise<void> = Promise.resolve();
  private closed = false;

  private constructor(
    client: Client,
    options: {
      dataFilePath: string | null;
      isRemote: boolean;
      readCacheTtlMs: number;
      places?: PlaceRecord[];
    }
  ) {
    this.client = client;
    this.dataFilePath = options.dataFilePath;
    this.isRemote = options.isRemote;
    this.readCacheTtlMs = Math.max(0, options.readCacheTtlMs);
    if (options.places?.length) {
      this.setPlaces(options.places);
    }
  }

  get dbBackend(): "turso" | "sqlite" {
    return this.isRemote ? "turso" : "sqlite";
  }

  static async create(
    dataset: SeedDataset | null,
    dbTarget: string | CreateStoreOptions | null = null
  ): Promise<DisasterStore> {
    const opts: CreateStoreOptions =
      typeof dbTarget === "string" || dbTarget === null ? { url: dbTarget } : dbTarget;
    const normalized = normalizeLibsqlTarget(opts.url);
    const client = createClient({
      url: normalized.url,
      ...(normalized.isRemote && opts.authToken ? { authToken: opts.authToken } : {}),
    });

    let initialPlaces: PlaceRecord[] = [];
    if (opts.places?.length) {
      initialPlaces = opts.places;
    } else if (dataset?.places?.length) {
      initialPlaces = dataset.places;
    } else if (opts.placesPath) {
      initialPlaces = loadPlacesFromFile(opts.placesPath);
    }

    const defaultCacheTtl = normalized.isRemote ? DEFAULT_REMOTE_READ_CACHE_TTL_MS : 0;
    const store = new DisasterStore(client, {
      dataFilePath: normalized.filePath,
      isRemote: normalized.isRemote,
      readCacheTtlMs: opts.readCacheTtlMs ?? defaultCacheTtl,
      places: initialPlaces,
    });

    await store.ensureSchema();
    if (dataset) {
      await store.importSeedDataset(dataset);
    }
    return store;
  }

  static async fromFile(
    dbFilePath: string,
    legacyJsonSeedPath?: string | null,
    placesPath?: string | null
  ): Promise<DisasterStore> {
    return DisasterStore.connect({
      dbFilePath,
      legacyJsonSeedPath,
      placesPath,
      tursoUrl: null,
      tursoAuthToken: undefined,
    });
  }

  static async connect(options: ConnectStoreOptions = {}): Promise<DisasterStore> {
    const envTurso = getTursoConfig();
    const tursoUrl = options.tursoUrl !== undefined ? options.tursoUrl : envTurso.url;
    const tursoAuthToken =
      options.tursoAuthToken !== undefined ? options.tursoAuthToken : envTurso.authToken;

    let places: PlaceRecord[] = [];
    if (options.placesPath && fs.existsSync(path.resolve(options.placesPath))) {
      places = loadPlacesFromFile(options.placesPath);
    }
    if (!places.length && options.legacyJsonSeedPath && fs.existsSync(path.resolve(options.legacyJsonSeedPath))) {
      places = loadPlacesFromFile(options.legacyJsonSeedPath);
    }

    if (tursoUrl && isRemoteLibsqlUrl(tursoUrl)) {
      const store = await DisasterStore.create(null, {
        url: tursoUrl,
        authToken: tursoAuthToken,
        places,
        readCacheTtlMs: options.readCacheTtlMs ?? DEFAULT_REMOTE_READ_CACHE_TTL_MS,
      });
      return store;
    }

    const dbFilePath = options.dbFilePath || ":memory:";
    const store = await DisasterStore.create(null, {
      url: dbFilePath,
      places,
      readCacheTtlMs: options.readCacheTtlMs ?? 0,
    });

    if (options.legacyJsonSeedPath) {
      const resolvedSeed = path.resolve(options.legacyJsonSeedPath);
      if (fs.existsSync(resolvedSeed)) {
        const docCount = await store.getDocumentCount();
        if (docCount === 0) {
          console.info(`[store] Seeding local SQLite database from ${resolvedSeed}...`);
          const parsed = JSON.parse(fs.readFileSync(resolvedSeed, "utf-8")) as SeedDataset;
          if (!store.allPlaces.length && parsed.places?.length) {
            store.setPlaces(parsed.places);
          }
          await store.importSeedDataset(parsed);
        } else if (store.allPlaces.length === 0) {
          const seedPlaces = loadPlacesFromFile(resolvedSeed);
          if (seedPlaces.length) {
            store.setPlaces(seedPlaces);
          }
        } else {
          // Merge any newly added places (e.g., river basins or marine zones) from seed into RAM
          try {
            const seedPlaces = loadPlacesFromFile(resolvedSeed);
            const missing = seedPlaces.filter((p) => !store.placesByPcode.has(p.p_code));
            if (missing.length > 0) {
              store.upsertPlaces(missing);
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

  private async ensureSchema(): Promise<void> {
    if (!this.isRemote) {
      if (this.dataFilePath) {
        await this.client.execute("PRAGMA journal_mode = WAL");
        await this.client.execute("PRAGMA synchronous = NORMAL");
        await this.client.execute("PRAGMA busy_timeout = 5000");
      }
      await this.client.execute("PRAGMA foreign_keys = ON");
    }

    const requiredTables = [
      "documents",
      "seen_urls",
      "failed_urls",
      "alerts",
      "audit_rejected",
      "system_status",
      "alert_events",
    ];
    const [tablesRs, docInfoRs] = await this.client.batch(
      [
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('documents', 'seen_urls', 'failed_urls', 'alerts', 'audit_rejected', 'system_status', 'alert_events')",
        "PRAGMA table_info(documents)",
      ],
      "read"
    );
    const existingTables = new Set(rowsToObjects<{ name: string }>(tablesRs).map((r) => r.name));
    const docCols = rowsToObjects<{ name: string }>(docInfoRs);
    const allTablesExist = requiredTables.every((t) => existingTables.has(t));
    const hasScopeKey = docCols.some((c) => c.name === "scope_key");

    if (allTablesExist && hasScopeKey) {
      return;
    }

    await this.client.batch(SCHEMA_STATEMENTS, "write");

    if (!hasScopeKey && existingTables.has("documents")) {
      await this.client.execute("ALTER TABLE documents ADD COLUMN scope_key TEXT");
    }
  }

  private async exec(sql: string, args: InArgs = []): Promise<ResultSet> {
    const activeTx = this.txStorage.getStore();
    if (activeTx) {
      return activeTx.execute({ sql, args });
    }
    return this.client.execute({ sql, args });
  }

  get readCacheSize(): number {
    return this.readCache.size;
  }

  clearReadCache(): void {
    this.readCache.clear();
  }

  private async cachedRead<T>(key: string, loader: () => Promise<T>): Promise<T> {
    if (this.readCacheTtlMs <= 0 || this.txStorage.getStore() || key.length > 256) {
      return loader();
    }
    const now = Date.now();
    const cached = this.readCache.get(key);
    if (cached) {
      if (cached.expiresAt > now) {
        // Refresh insertion order for LRU eviction
        this.readCache.delete(key);
        this.readCache.set(key, cached);
        return cached.value as T;
      }
      this.readCache.delete(key);
    }
    const value = await loader();
    const writeNow = Date.now();
    if (this.readCache.size >= this.maxReadCacheEntries) {
      for (const [entryKey, entry] of this.readCache) {
        if (entry.expiresAt <= writeNow) {
          this.readCache.delete(entryKey);
        }
      }
      while (this.readCache.size >= this.maxReadCacheEntries) {
        const oldestKey = this.readCache.keys().next().value;
        if (oldestKey === undefined) break;
        this.readCache.delete(oldestKey);
      }
    }
    this.readCache.set(key, { expiresAt: writeNow + this.readCacheTtlMs, value });
    return value;
  }

  setPlaces(places: PlaceRecord[]): void {
    const sorted = [...places].sort((a, b) => a.p_code.localeCompare(b.p_code));
    this.placesCache = sorted;
    this.placesByPcode = new Map(sorted.map((p) => [p.p_code, p]));
    this.dsPlaces = sorted.filter((p) => p.admin_level === "ds_division");
    this.marinePlaces = sorted.filter((p) => p.admin_level === "marine_zone");
    this.riverBasinPlaces = sorted.filter((p) => p.admin_level === "river_basin");
  }

  upsertPlaces(places: PlaceRecord[]): void {
    if (!places.length) return;
    const merged = new Map(this.placesByPcode);
    for (const p of places) {
      merged.set(p.p_code, p);
    }
    this.setPlaces([...merged.values()]);
  }

  async importSeedDataset(dataset: SeedDataset): Promise<{
    documents: number;
    alerts: number;
    auditRejected: number;
    systemStatus: number;
    alertEvents: number;
    seenUrls: number;
    failedUrls: number;
  }> {
    if (dataset.places?.length) {
      this.upsertPlaces(dataset.places);
    }

    const statements: InStatement[] = [];

    for (const d of dataset.documents || []) {
      statements.push({
        sql: `
          INSERT OR IGNORE INTO documents (
            id, source_system, bulletin_type, scope_key, source_url, content_hash, issued_at, expires_at,
            is_superseded, headline_summary, headline_summary_si, headline_summary_ta
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        args: [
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
          d.headline_summary_ta ?? null,
        ],
      });
    }

    for (const a of dataset.alerts || []) {
      statements.push({
        sql: `
          INSERT OR IGNORE INTO alerts (
            id, document_id, source_system, admin_level, province_pcode, province_name,
            district_pcode, district_name, ds_pcode, ds_name, hazard, severity, native_level,
            affected_families, affected_persons, deaths, injured, missing,
            houses_fully_damaged, houses_partially_damaged, safety_centers,
            rainfall_mm, water_level_m, reason, source_snippet, verification_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        args: [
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
          a.verification_status,
        ],
      });
    }

    for (const r of dataset.audit_rejected || []) {
      statements.push({
        sql: `
          INSERT OR IGNORE INTO audit_rejected (
            id, document_id, raw_location_name, admin_level, rejection_reason, source_snippet
          ) VALUES (?, ?, ?, ?, ?, ?)
        `,
        args: [
          r.id,
          r.document_id,
          r.raw_location_name,
          r.admin_level,
          r.rejection_reason,
          r.source_snippet ?? null,
        ],
      });
    }

    for (const s of dataset.system_status || []) {
      statements.push({
        sql: `
          INSERT OR REPLACE INTO system_status (
            source_system, last_checked_at, last_success_at, status, last_error
          ) VALUES (?, ?, ?, ?, ?)
        `,
        args: [
          s.source_system,
          s.last_checked_at ?? null,
          s.last_success_at ?? null,
          s.status,
          s.last_error ?? null,
        ],
      });
    }

    for (const e of dataset.alert_events || []) {
      statements.push({
        sql: `
          INSERT OR IGNORE INTO alert_events (
            id, document_id, source_system, bulletin_type, event_type, admin_level,
            p_code, place_name, hazard, previous_severity, new_severity, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        args: [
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
          e.created_at,
        ],
      });
    }

    let seenCount = 0;
    if (dataset.seen_urls?.length) {
      for (const entry of dataset.seen_urls) {
        if (entry && typeof entry.url === "string" && entry.url.trim() && Number.isInteger(entry.document_id)) {
          statements.push({
            sql: "INSERT OR IGNORE INTO seen_urls (url, document_id) VALUES (?, ?)",
            args: [entry.url.trim(), entry.document_id],
          });
          seenCount += 1;
        }
      }
    }

    let failedCount = 0;
    if (dataset.failed_urls?.length) {
      for (const entry of dataset.failed_urls) {
        if (
          entry &&
          typeof entry.url === "string" &&
          entry.url.trim() &&
          typeof entry.next_retry_at === "string"
        ) {
          statements.push({
            sql: "INSERT OR REPLACE INTO failed_urls (url, attempts, last_error, next_retry_at) VALUES (?, ?, ?, ?)",
            args: [
              entry.url.trim(),
              Math.max(1, Number(entry.attempts) || 1),
              entry.last_error ?? null,
              entry.next_retry_at,
            ],
          });
          failedCount += 1;
        }
      }
    }

    const CHUNK_SIZE = 100;
    for (let i = 0; i < statements.length; i += CHUNK_SIZE) {
      await this.client.batch(statements.slice(i, i + CHUNK_SIZE), "write");
    }
    this.clearReadCache();

    return {
      documents: dataset.documents?.length ?? 0,
      alerts: dataset.alerts?.length ?? 0,
      auditRejected: dataset.audit_rejected?.length ?? 0,
      systemStatus: dataset.system_status?.length ?? 0,
      alertEvents: dataset.alert_events?.length ?? 0,
      seenUrls: seenCount,
      failedUrls: failedCount,
    };
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.client.close();
    }
  }

  async withWriteLock<T>(fn: () => Promise<T> | T): Promise<T> {
    let release!: () => void;
    const prev = this.writeChain;
    this.writeChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;

    let tx: Transaction | undefined;
    try {
      tx = await this.client.transaction("write");
      const result = await this.txStorage.run(tx, async () => await fn());
      await tx.commit();
      this.clearReadCache();
      await this.persistAtomic();
      return result;
    } catch (err) {
      if (tx) {
        try {
          await tx.rollback();
        } catch {
          // Ignore rollback failure if transaction was already closed
        }
      }
      throw err;
    } finally {
      if (tx) {
        try {
          tx.close();
        } catch {
          // Ignore already-closed tx
        }
      }
      release();
    }
  }

  async persistAtomic(): Promise<void> {
    if (this.isRemote || !this.dataFilePath || this.closed) return;
    try {
      await this.client.execute("PRAGMA wal_checkpoint(PASSIVE)");
    } catch {
      // Safe no-op if a transaction is active or unsupported
    }
  }

  async exportSeedFile(targetPath: string): Promise<void> {
    const resolved = path.resolve(targetPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const [documents, alerts, audit_rejected, system_status, alert_events, seen_urls, failed_urls] =
      await Promise.all([
        this.getDocuments(),
        this.getAlerts(),
        this.getAuditRejected(),
        this.getSystemStatus(),
        this.getAlertEvents(),
        this.getSeenUrls(),
        this.getFailedUrls(),
      ]);
    const snapshot: SeedDataset = {
      places: this.allPlaces,
      documents,
      alerts,
      audit_rejected,
      system_status,
      alert_events,
      seen_urls,
      failed_urls,
    };
    const tmpPath = `${resolved}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(snapshot), "utf-8");
    fs.renameSync(tmpPath, resolved);
  }

  async getSeenUrls(): Promise<SeenUrlRecord[]> {
    const rs = await this.exec("SELECT url, document_id FROM seen_urls ORDER BY url ASC");
    return rowsToObjects<SeenUrlRecord>(rs);
  }

  async getFailedUrls(): Promise<FailedUrlRecord[]> {
    const rs = await this.exec("SELECT url, attempts, last_error, next_retry_at FROM failed_urls ORDER BY url ASC");
    return rowsToObjects<FailedUrlRecord>(rs);
  }

  async getFailedUrlsStatus(
    nowMs?: number
  ): Promise<Array<FailedUrlRecord & { in_backoff: boolean }>> {
    const rows = await this.cachedRead("failed_urls_status", async () => {
      const rs = await this.exec(
        "SELECT url, attempts, last_error, next_retry_at FROM failed_urls ORDER BY next_retry_at DESC, attempts DESC, url ASC"
      );
      return rowsToObjects<FailedUrlRecord>(rs);
    });
    const effectiveNow = nowMs ?? Date.now();
    return rows.map((row) => {
      const retryMs = parseUtcTimestampMs(row.next_retry_at);
      return {
        ...row,
        in_backoff: Number.isFinite(retryMs) && retryMs > effectiveNow,
      };
    });
  }

  async isUrlInBackoff(sourceUrl: string, nowMs = Date.now()): Promise<boolean> {
    const rs = await this.exec("SELECT next_retry_at FROM failed_urls WHERE url = ? LIMIT 1", [sourceUrl]);
    const row = rowsToObjects<{ next_retry_at: string }>(rs)[0];
    if (!row) return false;
    const retryMs = parseUtcTimestampMs(row.next_retry_at);
    return Number.isFinite(retryMs) && retryMs > nowMs;
  }

  async recordFailedUrl(sourceUrl: string, error: string, nowMs = Date.now()): Promise<FailedUrlRecord> {
    const rs = await this.exec("SELECT attempts FROM failed_urls WHERE url = ? LIMIT 1", [sourceUrl]);
    const existing = rowsToObjects<{ attempts: number }>(rs)[0];
    const attempts = (existing?.attempts ?? 0) + 1;
    // Exponential backoff: 30m, 2h, 6h, 24h, capped at 72h
    const backoffMinutes = [30, 120, 360, 1440, 4320];
    const delayMin = backoffMinutes[Math.min(attempts - 1, backoffMinutes.length - 1)];
    const nextRetryAt = new Date(nowMs + delayMin * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const lastError = error.slice(0, 300);
    await this.exec(
      `
      INSERT INTO failed_urls (url, attempts, last_error, next_retry_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(url) DO UPDATE SET
        attempts = excluded.attempts,
        last_error = excluded.last_error,
        next_retry_at = excluded.next_retry_at
    `,
      [sourceUrl, attempts, lastError, nextRetryAt]
    );
    this.clearReadCache();
    return {
      url: sourceUrl,
      attempts,
      last_error: lastError,
      next_retry_at: nextRetryAt,
    };
  }

  async clearFailedUrl(sourceUrl: string): Promise<void> {
    await this.exec("DELETE FROM failed_urls WHERE url = ?", [sourceUrl]);
    this.clearReadCache();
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

  async getDocuments(): Promise<DocumentRecord[]> {
    const rs = await this.exec("SELECT * FROM documents ORDER BY id ASC");
    return rowsToObjects<DocumentRecord>(rs);
  }

  async getAlerts(): Promise<AlertRecord[]> {
    const rs = await this.exec("SELECT * FROM alerts ORDER BY id ASC");
    return rowsToObjects<AlertRecord>(rs);
  }

  async getAuditRejected(): Promise<AuditRejectedRecord[]> {
    const rs = await this.exec("SELECT * FROM audit_rejected ORDER BY id ASC");
    return rowsToObjects<AuditRejectedRecord>(rs);
  }

  async getDocumentCount(): Promise<number> {
    return this.cachedRead("count:documents", async () => {
      const rs = await this.exec("SELECT COUNT(*) AS cnt FROM documents");
      const row = rowsToObjects<{ cnt: number }>(rs)[0];
      return Number(row?.cnt ?? 0);
    });
  }

  async getAlertCount(): Promise<number> {
    return this.cachedRead("count:alerts", async () => {
      const rs = await this.exec("SELECT COUNT(*) AS cnt FROM alerts");
      const row = rowsToObjects<{ cnt: number }>(rs)[0];
      return Number(row?.cnt ?? 0);
    });
  }

  async getAuditRejectedCount(): Promise<number> {
    return this.cachedRead("count:audit_rejected", async () => {
      const rs = await this.exec("SELECT COUNT(*) AS cnt FROM audit_rejected");
      const row = rowsToObjects<{ cnt: number }>(rs)[0];
      return Number(row?.cnt ?? 0);
    });
  }

  async getUnverifiedAlertCount(): Promise<number> {
    return this.cachedRead("count:unverified_alerts", async () => {
      const rs = await this.exec(
        "SELECT COUNT(*) AS cnt FROM alerts WHERE verification_status != 'verified'"
      );
      const row = rowsToObjects<{ cnt: number }>(rs)[0];
      return Number(row?.cnt ?? 0);
    });
  }

  async getActiveDocuments(includeExpired = false, nowMs?: number): Promise<DocumentRecord[]> {
    const effectiveNow = nowMs ?? Date.now();
    const rows = await this.cachedRead("active_docs_raw", async () => {
      const rs = await this.exec(
        "SELECT * FROM documents WHERE is_superseded = 0 ORDER BY issued_at DESC, id DESC"
      );
      return rowsToObjects<DocumentRecord>(rs);
    });
    return rows.filter((d) => isDocActive(d, includeExpired, effectiveNow));
  }

  async getDataVersion(): Promise<string> {
    return this.cachedRead("data_version", async () => {
      const rs = await this.exec(
        `
        SELECT
          (SELECT COUNT(*) FROM documents) AS doc_cnt,
          (SELECT COALESCE(MAX(id), 0) FROM documents) AS doc_max,
          (SELECT COUNT(*) FROM documents WHERE is_superseded = 0) AS active_doc_cnt,
          (SELECT COUNT(*) FROM alerts) AS alert_cnt,
          (SELECT COALESCE(MAX(id), 0) FROM alerts) AS alert_max,
          (SELECT COALESCE(MAX(id), 0) FROM alert_events) AS evt_max,
          (SELECT COUNT(*) FROM audit_rejected) AS rej_cnt,
          (SELECT COUNT(*) FROM failed_urls) AS failed_cnt,
          (SELECT COALESCE(MAX(next_retry_at), '') FROM failed_urls) AS failed_ts,
          (SELECT COALESCE(MAX(last_checked_at), '') FROM system_status) AS status_ts
      `
      );
      const row = rowsToObjects<Record<string, string | number>>(rs)[0];
      if (!row) return "0";
      return [
        row.doc_cnt,
        row.doc_max,
        row.active_doc_cnt,
        row.alert_cnt,
        row.alert_max,
        row.evt_max,
        row.rej_cnt,
        row.failed_cnt,
        row.failed_ts,
        row.status_ts,
      ].join(":");
    });
  }

  async getAlertById(
    alertId: number,
    options: {
      include_unverified?: boolean;
      include_expired?: boolean;
      include_superseded?: boolean;
    } = {}
  ): Promise<JoinedAlert | null> {
    const clauses: string[] = ["a.id = ?"];
    const params: Array<string | number> = [alertId];
    if (!options.include_unverified) {
      clauses.push("a.verification_status = 'verified'");
    }
    if (!options.include_superseded) {
      clauses.push("d.is_superseded = 0");
    }
    const rs = await this.exec(
      `
      SELECT
        a.*,
        d.issued_at AS issued_at,
        d.expires_at AS expires_at,
        d.is_superseded AS doc_is_superseded,
        COALESCE(NULLIF(d.bulletin_type, ''), 'general') AS bulletin_type,
        d.headline_summary AS headline_summary,
        d.headline_summary_si AS headline_summary_si,
        d.headline_summary_ta AS headline_summary_ta,
        d.source_url AS source_url
      FROM alerts a
      INNER JOIN documents d ON d.id = a.document_id
      WHERE ${clauses.join(" AND ")}
      LIMIT 1
    `,
      params
    );
    const row = rowsToObjects<JoinedAlert & { doc_is_superseded: number }>(rs)[0];
    if (!row) return null;
    const { doc_is_superseded, ...alert } = row;
    if (
      !isDocActive(
        {
          is_superseded: doc_is_superseded,
          issued_at: alert.issued_at,
          expires_at: alert.expires_at,
          source_system: alert.source_system,
          bulletin_type: alert.bulletin_type,
        },
        Boolean(options.include_expired)
      )
    ) {
      return null;
    }
    return alert;
  }

  async queryDocuments(
    options: {
      source_system?: string;
      bulletin_type?: string;
      include_expired?: boolean;
      include_superseded?: boolean;
      limit?: number;
      nowMs?: number;
    } = {}
  ): Promise<Array<DocumentRecord & { alert_count: number; high_severity_count: number }>> {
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

    const cacheKey = `qdocs:${JSON.stringify({
      s: options.source_system ?? null,
      b: options.bulletin_type ?? null,
      sup: Boolean(options.include_superseded),
    })}`;

    const rows = await this.cachedRead(cacheKey, async () => {
      const whereSql = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const rs = await this.exec(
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
      `,
        params
      );
      return rowsToObjects<DocumentRecord & { alert_count: number; high_severity_count: number }>(rs).map(
        (plain) => ({
          ...plain,
          alert_count: Number(plain.alert_count ?? 0),
          high_severity_count: Number(plain.high_severity_count ?? 0),
        })
      );
    });

    const nowMs = options.nowMs ?? Date.now();
    const filtered = options.include_superseded
      ? rows
      : rows.filter((d) => isDocActive(d, Boolean(options.include_expired), nowMs));
    return options.limit ? filtered.slice(0, options.limit) : filtered;
  }

  async getLatestIssuedAtBySource(
    sourceSystem: string | string[],
    bulletinTypes?: string[]
  ): Promise<string | null> {
    const sources = Array.isArray(sourceSystem) ? sourceSystem : [sourceSystem];
    if (!sources.length) return null;
    const sourcePlaceholders = sources.map(() => "?").join(", ");
    const params: string[] = [...sources];
    let sql = `SELECT MAX(issued_at) AS latest FROM documents WHERE source_system IN (${sourcePlaceholders})`;
    if (bulletinTypes && bulletinTypes.length > 0) {
      const typePlaceholders = bulletinTypes.map(() => "?").join(", ");
      sql += ` AND bulletin_type IN (${typePlaceholders})`;
      params.push(...bulletinTypes);
    }
    const rs = await this.exec(sql, params);
    const row = rowsToObjects<{ latest: string | null }>(rs)[0];
    return row?.latest ?? null;
  }

  async getActiveAuditRejected(
    includeExpired = false,
    nowMs?: number
  ): Promise<Array<AuditRejectedRecord & { source_system: string; bulletin_type: string; issued_at: string }>> {
    const rows = await this.cachedRead("active_audit_rejected_raw", async () => {
      const rs = await this.exec(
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
      );
      return rowsToObjects<
        AuditRejectedRecord & {
          source_system: string;
          bulletin_type: string;
          issued_at: string;
          expires_at: string | null;
          is_superseded: number;
        }
      >(rs);
    });

    const effectiveNow = nowMs ?? Date.now();
    const active: Array<AuditRejectedRecord & { source_system: string; bulletin_type: string; issued_at: string }> =
      [];
    for (const plain of rows) {
      if (!isDocActive(plain, includeExpired, effectiveNow)) continue;
      const { expires_at: _exp, is_superseded: _sup, ...rest } = plain;
      active.push(rest);
    }
    return active;
  }

  async getActiveUnverifiedAlerts(
    includeExpired = false,
    nowMs?: number
  ): Promise<ActiveUnverifiedAlertRecord[]> {
    const rows = await this.cachedRead("active_unverified_alerts_raw", async () => {
      const rs = await this.exec(
        `
        SELECT
          a.id,
          a.document_id,
          a.source_system,
          COALESCE(NULLIF(d.bulletin_type, ''), 'general') AS bulletin_type,
          a.admin_level,
          a.province_name,
          a.district_name,
          a.ds_name,
          a.ds_pcode,
          a.hazard,
          a.severity,
          a.verification_status,
          a.source_snippet,
          d.issued_at AS issued_at,
          d.expires_at AS expires_at,
          d.is_superseded AS is_superseded,
          d.source_url AS doc_source_url
        FROM alerts a
        INNER JOIN documents d ON d.id = a.document_id
        WHERE d.is_superseded = 0 AND a.verification_status != 'verified'
        ORDER BY a.id DESC
      `
      );
      return rowsToObjects<{
        id: number;
        document_id: number;
        source_system: string;
        bulletin_type: string;
        admin_level: string;
        province_name: string;
        district_name: string | null;
        ds_name: string | null;
        ds_pcode: string | null;
        hazard: string;
        severity: "high" | "low";
        verification_status: string;
        source_snippet: string | null;
        issued_at: string;
        expires_at: string | null;
        is_superseded: number;
        doc_source_url: string;
      }>(rs);
    });

    const effectiveNow = nowMs ?? Date.now();
    const active: ActiveUnverifiedAlertRecord[] = [];
    for (const row of rows) {
      if (!isDocActive(row, includeExpired, effectiveNow)) continue;
      const place =
        row.admin_level === "ds_division" ||
        row.admin_level === "marine_zone" ||
        row.admin_level === "river_basin"
          ? row.ds_name || this.placesByPcode.get(row.ds_pcode || "")?.name_en || row.province_name
          : row.admin_level === "district"
            ? row.district_name || row.province_name
            : row.province_name;
      active.push({
        id: row.id,
        document_id: row.document_id,
        source_system: row.source_system,
        bulletin_type: row.bulletin_type,
        place,
        admin_level: row.admin_level,
        hazard: row.hazard,
        severity: row.severity,
        verification_status: row.verification_status,
        source_snippet: row.source_snippet,
        issued_at: row.issued_at,
      });
    }
    return active;
  }

  async getSystemStatus(): Promise<SystemStatusRecord[]> {
    return this.cachedRead("system_status", async () => {
      const rs = await this.exec("SELECT * FROM system_status ORDER BY source_system ASC");
      return rowsToObjects<SystemStatusRecord>(rs);
    });
  }

  async getAlertEvents(): Promise<AlertEventRecord[]> {
    const rs = await this.exec("SELECT * FROM alert_events ORDER BY id ASC");
    return rowsToObjects<AlertEventRecord>(rs);
  }

  async getRecentAlertEvents(limit: number): Promise<AlertEventRecord[]> {
    return this.cachedRead(`recent_events:${limit}`, async () => {
      const rs = await this.exec("SELECT * FROM alert_events ORDER BY id DESC LIMIT ?", [limit]);
      return rowsToObjects<AlertEventRecord>(rs);
    });
  }

  async pruneOldData(
    retentionDays = 30,
    nowMs = Date.now()
  ): Promise<{ documentsDeleted: number; eventsDeleted: number; failedUrlsDeleted: number }> {
    const safeDays = Number.isFinite(retentionDays) && retentionDays > 0 ? retentionDays : 30;
    const cutoffDate = new Date(nowMs - safeDays * 86_400_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    const cutoffSql =
      `${cutoffDate.getUTCFullYear()}-${pad(cutoffDate.getUTCMonth() + 1)}-${pad(cutoffDate.getUTCDate())} ` +
      `${pad(cutoffDate.getUTCHours())}:${pad(cutoffDate.getUTCMinutes())}:${pad(cutoffDate.getUTCSeconds())}`;
    const cutoffIso = cutoffDate.toISOString().replace(/\.\d{3}Z$/, "Z");

    const docsRes = await this.exec(
      "DELETE FROM documents WHERE is_superseded = 1 AND issued_at < ?",
      [cutoffSql]
    );
    const eventsRes = await this.exec("DELETE FROM alert_events WHERE created_at < ?", [cutoffSql]);
    const failedRes = await this.exec("DELETE FROM failed_urls WHERE next_retry_at < ?", [cutoffIso]);
    this.clearReadCache();

    return {
      documentsDeleted: Number(docsRes.rowsAffected ?? 0),
      eventsDeleted: Number(eventsRes.rowsAffected ?? 0),
      failedUrlsDeleted: Number(failedRes.rowsAffected ?? 0),
    };
  }

  getPlaceByPcode(pCode: string): PlaceRecord | undefined {
    return this.placesByPcode.get(pCode);
  }

  async getDocumentById(docId: number): Promise<DocumentRecord | undefined> {
    const rs = await this.exec("SELECT * FROM documents WHERE id = ? LIMIT 1", [docId]);
    return rowsToObjects<DocumentRecord>(rs)[0];
  }

  async findDocumentByHash(contentHash: string): Promise<DocumentRecord | undefined> {
    const rs = await this.exec("SELECT * FROM documents WHERE content_hash = ? LIMIT 1", [contentHash]);
    return rowsToObjects<DocumentRecord>(rs)[0];
  }

  async recordSeenUrl(sourceUrl: string | null | undefined, documentId: number): Promise<void> {
    if (!sourceUrl) return;
    await this.exec("INSERT OR IGNORE INTO seen_urls (url, document_id) VALUES (?, ?)", [
      sourceUrl,
      documentId,
    ]);
    this.clearReadCache();
  }

  async hasDocumentUrl(sourceUrl: string): Promise<boolean> {
    const rs = await this.exec(
      `
      SELECT 1 AS found FROM documents WHERE source_url = ?
      UNION ALL
      SELECT 1 AS found FROM seen_urls WHERE url = ?
      LIMIT 1
    `,
      [sourceUrl, sourceUrl]
    );
    return rs.rows.length > 0;
  }

  async joinAlert(alert: AlertRecord): Promise<JoinedAlert | null> {
    const doc = await this.getDocumentById(alert.document_id);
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

  async getMeta() {
    const rows = await this.getSystemStatus();
    if (!rows.length) {
      return { data_status: "seeded_or_local", sources: {} };
    }
    const sources: Record<
      string,
      {
        last_checked_at: string | null;
        last_success_at: string | null;
        status: string;
        has_error: boolean;
      }
    > = {};
    let degraded = false;
    for (const row of rows) {
      if (row.status === "degraded") degraded = true;
      sources[row.source_system] = {
        last_checked_at: toIsoSlst(row.last_checked_at),
        last_success_at: toIsoSlst(row.last_success_at),
        status: row.status,
        // Deliberately expose only the fact that an error occurred. The raw
        // error text stays in the database for operators and is never served
        // by the public API.
        has_error: Boolean(row.last_error),
      };
    }
    return {
      data_status: degraded ? "degraded" : "live",
      sources,
    };
  }

  formatAlerts(rows: JoinedAlert[], includeGeo = false, lang: Lang = "en") {
    const sorted = [...rows].sort((a, b) => {
      const kindA = getAlertKind(a.source_system, a.bulletin_type) === "situation_report" ? 1 : 0;
      const kindB = getAlertKind(b.source_system, b.bulletin_type) === "situation_report" ? 1 : 0;
      if (kindA !== kindB) return kindA - kindB;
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
      const riverBasinsByNorm = new Map(this.riverBasins.map((b) => [b.normalized_name, b.name_en]));
      let riverBasinPlaceName = isRiverBasin
        ? r.ds_name || this.placesByPcode.get(r.ds_pcode || "")?.name_en || r.province_name
        : null;
      if (!riverBasinPlaceName) {
        const inferredSlugs = extractAlertBasinSlugs(r, this.placesByPcode);
        if (inferredSlugs.length > 0) {
          const names = inferredSlugs
            .map((slug) => riverBasinsByNorm.get(slug) || SUBBASIN_DISPLAY_NAMES[slug] || null)
            .filter((name): name is string => Boolean(name));
          if (names.length > 0) {
            riverBasinPlaceName = [...new Set(names)].join(", ");
          }
        }
      }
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

      const alertKind = getAlertKind(r.source_system, r.bulletin_type);
      let reason = r.reason;
      if (alertKind === "situation_report" && !/cumulative dmc situation report/i.test(reason)) {
        const parsedTotals = parseSitrepDistrictTotalSnippet(r.source_snippet);
        const dsMatch =
          (r.native_level || "").match(/\b(\d+\s+DS\s+Divisions?)\b/i) ||
          (r.reason || "").match(/\b(\d+\s+DS\s+Divisions?)\b/i);
        reason = buildSitrepReason({
          dsLabel: dsMatch ? dsMatch[1] : null,
          safetyCenters: r.safety_centers ?? parsedTotals?.safety_centers ?? null,
          safeFamilies: parsedTotals?.safe_families ?? null,
          safePersons: parsedTotals?.safe_persons ?? null,
          existingReason: r.reason,
        });
      }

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
        reason,
        metrics,
        source_system: r.source_system,
        bulletin_type: r.bulletin_type || "general",
        alert_kind: alertKind,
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

  async queryFilteredAlerts(options: {
    hazard?: string;
    severity?: string;
    source_system?: string;
    bulletin_type?: string;
    admin_level?: string;
    verification_status?: string;
    district_pcode?: string;
    province_pcode?: string;
    district_overlapping_basin_pcodes?: string[];
    province_overlapping_basin_pcodes?: string[];
    p_code?: string;
    sinceMs?: number;
    include_unverified?: boolean;
    include_expired?: boolean;
    include_sitrep?: boolean;
    nowMs?: number;
  }): Promise<JoinedAlert[]> {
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
    if (options.include_sitrep === false) {
      clauses.push("a.source_system != 'dmc_sitrep'");
      clauses.push("COALESCE(NULLIF(d.bulletin_type, ''), 'general') NOT IN ('sitrep', 'drought_sitrep')");
    }
    if (options.admin_level) {
      clauses.push("a.admin_level = ?");
      params.push(options.admin_level);
    }
    if (options.district_pcode) {
      const basinPcodes = options.district_overlapping_basin_pcodes?.filter(Boolean) ?? [];
      if (basinPcodes.length > 0) {
        const placeholders = basinPcodes.map(() => "?").join(", ");
        clauses.push(`(a.district_pcode = ? OR (a.admin_level = 'river_basin' AND a.ds_pcode IN (${placeholders})))`);
        params.push(options.district_pcode, ...basinPcodes);
      } else {
        clauses.push("a.district_pcode = ?");
        params.push(options.district_pcode);
      }
    }
    if (options.province_pcode) {
      const basinPcodes = options.province_overlapping_basin_pcodes?.filter(Boolean) ?? [];
      if (basinPcodes.length > 0) {
        const placeholders = basinPcodes.map(() => "?").join(", ");
        clauses.push(`(a.province_pcode = ? OR (a.admin_level = 'river_basin' AND a.ds_pcode IN (${placeholders})))`);
        params.push(options.province_pcode, ...basinPcodes);
      } else {
        clauses.push("a.province_pcode = ?");
        params.push(options.province_pcode);
      }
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

    const cacheKey = `qalerts:${clauses.join("&")}:${JSON.stringify(params)}`;
    const rows = await this.cachedRead(cacheKey, async () => {
      const sql = `
        SELECT
          a.*,
          d.issued_at AS issued_at,
          d.expires_at AS expires_at,
          COALESCE(NULLIF(d.bulletin_type, ''), 'general') AS bulletin_type,
          d.scope_key AS scope_key,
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
      const rs = await this.exec(sql, params);
      return rowsToObjects<JoinedAlert & { doc_is_superseded: number }>(rs);
    });

    const nowMs = options.nowMs ?? Date.now();
    const results: JoinedAlert[] = [];
    for (const rawRow of rows) {
      const { doc_is_superseded, ...joined } = rawRow;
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

  private async getActiveDocumentsInScope(
    sourceSystem: string | string[],
    bulletinType: string | string[],
    scopeKeys?: string[] | null
  ): Promise<DocumentRecord[]> {
    const sources = Array.isArray(sourceSystem) ? sourceSystem : [sourceSystem];
    const sourcePlaceholders = sources.map(() => "?").join(", ");
    const types = Array.isArray(bulletinType) ? bulletinType : [bulletinType];
    const typePlaceholders = types.map(() => "?").join(", ");
    const rs = await this.exec(
      `
      SELECT * FROM documents
      WHERE source_system IN (${sourcePlaceholders}) AND bulletin_type IN (${typePlaceholders}) AND is_superseded = 0
      ORDER BY issued_at DESC, id DESC
    `,
      [...sources, ...types]
    );
    const docs = rowsToObjects<DocumentRecord>(rs);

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

  async snapshotActiveAlerts(
    sourceSystem: string | string[],
    bulletinType: string | string[],
    scopeKeys?: string[] | null,
    asOfMs = Date.now()
  ): Promise<Map<string, ActiveAlertSnapshotEntry>> {
    const docsInScope = await this.getActiveDocumentsInScope(sourceSystem, bulletinType, scopeKeys);
    const activeDocs = docsInScope.filter((doc) => isDocActive(doc, false, asOfMs));
    if (!activeDocs.length) {
      return new Map();
    }
    const docIds = activeDocs.map((d) => d.id);
    const placeholders = docIds.map(() => "?").join(", ");
    const rs = await this.exec(
      `
      SELECT * FROM alerts
      WHERE document_id IN (${placeholders})
      ORDER BY id ASC
    `,
      docIds
    );
    const rows = rowsToObjects<AlertRecord>(rs);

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

  async getLatestActiveDocument(
    sourceSystem: string | string[],
    bulletinType: string | string[],
    scopeKeys?: string[] | null
  ): Promise<DocumentRecord | undefined> {
    const docs = await this.getActiveDocumentsInScope(sourceSystem, bulletinType, scopeKeys);
    return docs[0];
  }

  async getUnsupersededDocuments(
    sourceSystem: string | string[],
    bulletinType: string | string[]
  ): Promise<DocumentRecord[]> {
    return this.getActiveDocumentsInScope(sourceSystem, bulletinType, null);
  }

  async getAlertsForDocument(docId: number): Promise<AlertRecord[]> {
    const rs = await this.exec("SELECT * FROM alerts WHERE document_id = ? ORDER BY id ASC", [docId]);
    return rowsToObjects<AlertRecord>(rs);
  }

  async supersedeDocumentIds(docIds: number[]): Promise<void> {
    if (!docIds.length) return;
    const placeholders = docIds.map(() => "?").join(", ");
    await this.exec(
      `
      UPDATE documents
      SET is_superseded = 1
      WHERE id IN (${placeholders})
    `,
      docIds
    );
    this.clearReadCache();
  }

  async snapshotAlertsForDocuments(
    docIds: number[],
    asOfMs = Date.now(),
    excludeAdminLevels?: Set<string>
  ): Promise<Map<string, ActiveAlertSnapshotEntry>> {
    if (!docIds.length) return new Map();
    const docPlaceholders = docIds.map(() => "?").join(", ");
    const docsRs = await this.exec(
      `SELECT * FROM documents WHERE id IN (${docPlaceholders})`,
      docIds
    );
    const activeDocs = rowsToObjects<DocumentRecord>(docsRs).filter((doc) =>
      isDocActive(doc, false, asOfMs)
    );
    if (!activeDocs.length) return new Map();

    const activeIds = activeDocs.map((d) => d.id);
    const alertPlaceholders = activeIds.map(() => "?").join(", ");
    const rs = await this.exec(
      `
      SELECT * FROM alerts
      WHERE document_id IN (${alertPlaceholders})
      ORDER BY id ASC
    `,
      activeIds
    );
    const rows = rowsToObjects<AlertRecord>(rs);
    const snapshot = new Map<string, ActiveAlertSnapshotEntry>();
    for (const a of rows) {
      if (excludeAdminLevels?.has(a.admin_level)) continue;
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

  async supersedeDocuments(
    sourceSystem: string | string[],
    bulletinType: string | string[],
    scopeKeys?: string[] | null
  ): Promise<void> {
    const activeDocs = await this.getActiveDocumentsInScope(sourceSystem, bulletinType, scopeKeys);
    await this.supersedeDocumentIds(activeDocs.map((d) => d.id));
  }

  async insertDocument(
    docInput: Omit<DocumentRecord, "id" | "is_superseded"> & { is_superseded?: number }
  ): Promise<DocumentRecord> {
    const isSuperseded = docInput.is_superseded ?? 0;
    const scopeKey = docInput.scope_key ?? null;
    const res = await this.exec(
      `
      INSERT INTO documents (
        source_system, bulletin_type, scope_key, source_url, content_hash, issued_at, expires_at,
        is_superseded, headline_summary, headline_summary_si, headline_summary_ta
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      [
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
        docInput.headline_summary_ta ?? null,
      ]
    );
    this.clearReadCache();

    return {
      ...docInput,
      scope_key: scopeKey,
      id: Number(res.lastInsertRowid),
      is_superseded: isSuperseded,
    };
  }

  async insertAlert(alertInput: Omit<AlertRecord, "id">): Promise<AlertRecord> {
    const res = await this.exec(
      `
      INSERT INTO alerts (
        document_id, source_system, admin_level, province_pcode, province_name,
        district_pcode, district_name, ds_pcode, ds_name, hazard, severity, native_level,
        affected_families, affected_persons, deaths, injured, missing,
        houses_fully_damaged, houses_partially_damaged, safety_centers,
        rainfall_mm, water_level_m, reason, source_snippet, verification_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      [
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
        alertInput.verification_status,
      ]
    );
    this.clearReadCache();

    return {
      ...alertInput,
      id: Number(res.lastInsertRowid),
    };
  }

  async insertAuditRejected(rejectedInput: Omit<AuditRejectedRecord, "id">): Promise<AuditRejectedRecord> {
    const res = await this.exec(
      `
      INSERT INTO audit_rejected (
        document_id, raw_location_name, admin_level, rejection_reason, source_snippet
      ) VALUES (?, ?, ?, ?, ?)
    `,
      [
        rejectedInput.document_id,
        rejectedInput.raw_location_name,
        rejectedInput.admin_level,
        rejectedInput.rejection_reason,
        rejectedInput.source_snippet ?? null,
      ]
    );
    this.clearReadCache();

    return {
      ...rejectedInput,
      id: Number(res.lastInsertRowid),
    };
  }

  async recordAlertEvents(
    docId: number,
    sourceSystem: string,
    bulletinType: string,
    previous: Map<string, ActiveAlertSnapshotEntry>,
    current: Map<string, ActiveAlertSnapshotEntry>
  ): Promise<AlertEventRecord[]> {
    const now = new Date().toISOString().replace("T", " ").slice(0, 19);
    const created: AlertEventRecord[] = [];
    const insertSql = `
      INSERT INTO alert_events (
        document_id, source_system, bulletin_type, event_type, admin_level,
        p_code, place_name, hazard, previous_severity, new_severity, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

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
      const res = await this.exec(insertSql, [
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
        now,
      ]);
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
        const res = await this.exec(insertSql, [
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
          now,
        ]);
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

    this.clearReadCache();
    return created;
  }

  async updateSystemStatus(
    sourceSystem: string,
    ok: boolean,
    reason: string | null = null
  ): Promise<void> {
    const now = new Date().toISOString();
    const errText = ok ? null : reason || "Unknown failure";
    await this.exec(
      `
      INSERT INTO system_status (
        source_system, last_checked_at, last_success_at, status, last_error
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(source_system) DO UPDATE SET
        last_checked_at = excluded.last_checked_at,
        last_success_at = CASE WHEN excluded.status = 'live' THEN excluded.last_success_at ELSE system_status.last_success_at END,
        status = excluded.status,
        last_error = excluded.last_error
    `,
      [sourceSystem, now, ok ? now : null, ok ? "live" : "degraded", errText]
    );
    this.clearReadCache();
  }
}
