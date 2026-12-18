const state = {
  lang: "en",
  includeExpired: false,
  includeSitrep: true,
  hazard: "",
  severity: "",
  viewMode: "cards",
  activeTab: "alerts",
  selectedLocationLabel: null,
  selectedQuery: null,
  selectionRequestSeq: 0,
  currentApiPath: "/v1/alerts?lang=en&include_sitrep=true",
  lastPayload: null,
  map: null,
  geoLayer: null,
  highlightLayer: null,
  marker: null,
};

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const SLST_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Colombo",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

function formatLocalTime(value, includeTz = true) {
  if (!value) return "—";
  const raw = String(value).trim();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(raw)
    ? `${raw.replace(" ", "T")}Z`
    : raw;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return raw;
  return includeTz ? `${SLST_FORMATTER.format(date)} SLST` : SLST_FORMATTER.format(date);
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.detail || `HTTP ${res.status}`);
  }
  return res.json();
}

const SRI_LANKA_BOUNDS = [
  [5.8, 79.35],
  [9.95, 82.05],
];

const ADMIN_Z_ORDER = {
  province: 0,
  marine_zone: 1,
  district: 2,
  river_basin: 3,
  ds_division: 4,
};

function isSitrepAlert(alert) {
  return (
    alert?.alert_kind === "situation_report" ||
    alert?.source_system === "dmc_sitrep" ||
    alert?.bulletin_type === "sitrep" ||
    alert?.bulletin_type === "drought_sitrep"
  );
}

function classifyAlertTier(alert) {
  const native = String(alert?.native_level || "").toLowerCase();
  const sev = String(alert?.severity || "").toLowerCase();

  // Explicit Amber levels (NBRO Level 2 / Irrigation Colour – Amber / Minor Flood) get vivid orange-amber
  if (
    native.includes("level 2") ||
    native.includes("amber") ||
    native.includes("orange") ||
    native.includes("minor flood")
  ) {
    return {
      rank: 1,
      label: "Amber",
      textClass: "text-orange-400",
      stroke: "#f97316",
      fillOpacity: 0.28,
    };
  }

  // All other high-severity alerts (NBRO Level 3 Red, Marine Warning, Heavy Falls >100mm, Flood Warnings, High-impact SitRep) render Red
  if (
    sev === "high" ||
    native.includes("level 3") ||
    native.includes("red") ||
    native.includes("evacuat") ||
    native.includes("critical") ||
    native.includes("major flood") ||
    native.includes("tsunami warning")
  ) {
    return {
      rank: 0,
      label: "Red",
      textClass: "text-red-400",
      stroke: "#ef4444",
      fillOpacity: 0.36,
    };
  }

  return {
    rank: 2,
    label: "Yellow",
    textClass: "text-yellow-300",
    stroke: "#facc15",
    fillOpacity: 0.2,
  };
}

function sortGeoFeaturesForMap(features) {
  return [...(features || [])].sort((a, b) => {
    const pA = a.properties || {};
    const pB = b.properties || {};
    // Cumulative SitRep summaries always render beneath live early warnings (even province-level warnings)
    const sitrepA = isSitrepAlert(pA) ? 0 : 1;
    const sitrepB = isSitrepAlert(pB) ? 0 : 1;
    if (sitrepA !== sitrepB) return sitrepA - sitrepB;
    const zA = ADMIN_Z_ORDER[pA.admin_level] ?? 2;
    const zB = ADMIN_Z_ORDER[pB.admin_level] ?? 2;
    if (zA !== zB) return zA - zB;
    // Lower severity draws first so Red sits cleanly on top of Amber/Yellow
    return classifyAlertTier(pB).rank - classifyAlertTier(pA).rank;
  });
}

function filterAlertsByActiveControls(alerts) {
  return (alerts || []).filter((a) => {
    if (state.hazard && a.hazard !== state.hazard) return false;
    if (state.severity && a.severity !== state.severity) return false;
    return true;
  });
}

function sortAlertsByPriority(alerts) {
  return [...alerts].sort((a, b) => {
    const sitrepDiff = (isSitrepAlert(a) ? 1 : 0) - (isSitrepAlert(b) ? 1 : 0);
    if (sitrepDiff !== 0) return sitrepDiff;
    const tierDiff = classifyAlertTier(a).rank - classifyAlertTier(b).rank;
    if (tierDiff !== 0) return tierDiff;
    const tA = Date.parse(a.issued_at || "") || 0;
    const tB = Date.parse(b.issued_at || "") || 0;
    return tB - tA;
  });
}

function highlightJson(obj) {
  const raw = JSON.stringify(obj, null, 2);
  const clipped =
    raw.length > 28000
      ? `${raw.slice(0, 28000)}\n\n// ... truncated — open raw JSON link above for full output`
      : raw;
  const tokenRe =
    /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;
  let out = "";
  let lastIdx = 0;
  for (const match of clipped.matchAll(tokenRe)) {
    const idx = match.index ?? 0;
    if (idx > lastIdx) {
      out += esc(clipped.slice(lastIdx, idx));
    }
    const tok = match[0];
    const safe = esc(tok);
    if (tok.startsWith('"')) {
      out += tok.endsWith(":")
        ? `<span class="hl-key">${safe}</span>`
        : `<span class="hl-str">${safe}</span>`;
    } else if (tok === "true" || tok === "false") {
      out += `<span class="hl-bool">${safe}</span>`;
    } else if (tok === "null") {
      out += `<span class="hl-null">${safe}</span>`;
    } else {
      out += `<span class="hl-num">${safe}</span>`;
    }
    lastIdx = idx + tok.length;
  }
  if (lastIdx < clipped.length) {
    out += esc(clipped.slice(lastIdx));
  }
  return out;
}

function setApiInspector(path, payload) {
  state.currentApiPath = path;
  state.lastPayload = payload;
  document.getElementById("apiInspectorUrl").textContent = path;
  document.getElementById("openRawApiLink").href = path;
  if (state.viewMode === "json" && payload !== null) {
    document.getElementById("rawJsonViewer").innerHTML = highlightJson(payload);
  }
}

function applyViewMode(mode) {
  state.viewMode = mode;
  document.querySelectorAll(".view-mode-btn").forEach((btn) => {
    const active = btn.dataset.view === mode;
    btn.className = active
      ? "view-mode-btn rounded bg-white px-2 py-0.5 font-semibold text-[#09090b]"
      : "view-mode-btn rounded px-2 py-0.5 text-zinc-400 hover:text-white";
  });

  const listEl = document.getElementById("alertsList");
  const jsonEl = document.getElementById("rawJsonViewer");
  if (mode === "json") {
    listEl.classList.add("hidden");
    jsonEl.classList.remove("hidden");
    if (state.lastPayload !== null) {
      jsonEl.innerHTML = highlightJson(state.lastPayload);
    }
  } else {
    jsonEl.classList.add("hidden");
    listEl.classList.remove("hidden");
  }
}

function initMap() {
  if (typeof L === "undefined") {
    document.getElementById("map").innerHTML =
      '<div class="p-6 text-xs text-zinc-400">Map library unavailable in offline mode. Search &amp; alert lists remain active.</div>';
    return;
  }

  state.map = L.map("map", { zoomControl: true }).fitBounds(SRI_LANKA_BOUNDS, { padding: [16, 16] });
  const labelsPane = state.map.createPane("labels");
  labelsPane.style.zIndex = "450";
  labelsPane.style.pointerEvents = "none";

  const tileProviders = [
    {
      layers: [
        {
          url: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
          options: {
            maxZoom: 16,
            attribution: "Tiles &copy; Esri &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors",
          },
        },
        {
          url: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
          options: {
            maxZoom: 16,
            pane: "labels",
          },
        },
      ],
    },
    {
      layers: [
        {
          url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
          options: {
            maxZoom: 18,
            attribution: "Tiles &copy; Esri",
          },
        },
      ],
    },
  ];

  let providerIdx = 0;
  let activeTileLayers = [];
  const mountTileProvider = (idx) => {
    activeTileLayers.forEach((layer) => state.map.removeLayer(layer));
    activeTileLayers = [];
    const provider = tileProviders[idx];
    let errorCount = 0;
    provider.layers.forEach((cfg, layerIdx) => {
      const layer = L.tileLayer(cfg.url, cfg.options);
      if (layerIdx === 0) {
        layer.on("tileerror", () => {
          errorCount += 1;
          if (errorCount >= 3 && providerIdx + 1 < tileProviders.length) {
            providerIdx += 1;
            mountTileProvider(providerIdx);
          }
        });
      }
      layer.addTo(state.map);
      activeTileLayers.push(layer);
    });
  };
  mountTileProvider(providerIdx);

  state.geoLayer = L.geoJSON([], {
    style: (feature) => {
      const props = feature.properties || {};
      const tier = classifyAlertTier(props);
      const isProvince = props.admin_level === "province";
      const isSitrep = isSitrepAlert(props);
      return {
        color: tier.stroke,
        weight: isProvince || isSitrep ? 1.5 : tier.rank === 0 ? 2 : 1.5,
        dashArray: isProvince || isSitrep ? "5 4" : undefined,
        fillOpacity: isProvince
          ? 0.12
          : isSitrep
            ? Number((tier.fillOpacity * 0.68).toFixed(2))
            : tier.fillOpacity,
      };
    },
    onEachFeature: (feature, layer) => {
      const p = feature.properties || {};
      const tier = classifyAlertTier(p);
      const sitrepTag = isSitrepAlert(p) ? " · SitRep" : "";
      // Leaflet's bindPopup stops click propagation to the map, so trigger point selection directly.
      layer.on("click", (ev) => {
        if (!ev?.latlng) return;
        if (ev.originalEvent) {
          ev.originalEvent._handledByGeoLayer = true;
        }
        const { lat, lng } = ev.latlng;
        queryPoint(lat.toFixed(4), lng.toFixed(4));
      });
      layer.bindPopup(
        `<div style="font-weight:600;color:#fafafa;margin-bottom:2px;">${esc(p.place)} <span style="font-weight:400;color:#71717a;">(${esc(String(p.admin_level || "").replace(/_/g, " "))})</span></div>` +
          `<div style="color:${tier.stroke};font-size:11.5px;font-weight:600;margin-bottom:4px;">${esc(p.hazard_label || p.hazard)} · ${esc(tier.label)}${sitrepTag} (${esc(p.native_level || p.severity_label)})</div>` +
          `<div style="color:#a1a1aa;">${esc(p.reason)}</div>`
      );
    },
  }).addTo(state.map);

  state.highlightLayer = L.geoJSON([], {
    interactive: false,
    style: { color: "#38bdf8", weight: 2.5, fillOpacity: 0.14 },
  }).addTo(state.map);

  state.map.on("click", async (ev) => {
    if (ev.originalEvent?._handledByGeoLayer) return;
    const { lat, lng } = ev.latlng;
    await queryPoint(lat.toFixed(4), lng.toFixed(4));
  });

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!state.map) return;
      state.map.invalidateSize();
      if (!state.selectedQuery) {
        state.map.fitBounds(SRI_LANKA_BOUNDS, { padding: [16, 16] });
      }
    }, 180);
  });
}

function formatMetricsInline(metrics) {
  if (!metrics || typeof metrics !== "object") return "";
  const labels = {
    affected_families: "Families",
    affected_persons: "People",
    deaths: "Deaths",
    injured: "Injured",
    missing: "Missing",
    houses_fully_damaged: "Houses Full",
    houses_partially_damaged: "Houses Part",
    safety_centers: "Safety Centers",
    rainfall_mm: "Rain (mm)",
    water_level_m: "Water (m)",
  };
  const nonZero = Object.entries(metrics).filter(([, v]) => typeof v === "number" && v > 0);
  if (!nonZero.length) return "";
  return `
    <div class="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/[0.06] pt-2 font-mono text-[11px] text-zinc-400 tabular-nums">
      ${nonZero
        .map(
          ([k, v]) =>
            `<span>${esc(labels[k] || k)}: <strong class="font-semibold text-zinc-100">${esc(v)}</strong></span>`
        )
        .join("")}
    </div>
  `;
}

function renderAlerts(alerts, selectionLabel = null, hiddenByFilterCount = 0) {
  const listEl = document.getElementById("alertsList");
  const headerEl = document.getElementById("selectionHeader");
  const headerText = document.getElementById("selectionHeaderText");
  const sorted = sortAlertsByPriority(alerts);
  document.getElementById("alertTabCount").textContent = String(sorted.length);

  if (selectionLabel) {
    headerText.textContent = selectionLabel;
    headerEl.classList.remove("hidden");
    headerEl.classList.add("flex");
  } else {
    headerEl.classList.add("hidden");
    headerEl.classList.remove("flex");
  }

  const filterHintHtml =
    hiddenByFilterCount > 0
      ? `<div class="col-span-full flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/[0.08] px-3 py-2 text-xs text-amber-200">
          <span>${hiddenByFilterCount} ${hiddenByFilterCount === 1 ? "alert" : "alerts"} at this location hidden by current map filters.</span>
          <button type="button" data-action="clear-filters" class="shrink-0 font-mono text-[11px] font-semibold text-white underline underline-offset-2 hover:text-amber-100">Show all</button>
        </div>`
      : "";

  if (!sorted.length) {
    const sitrepHintHtml = !state.includeSitrep
      ? `<button type="button" data-action="enable-sitrep" class="mt-2 inline-block font-mono text-[11px] font-semibold text-sky-400 underline underline-offset-2 hover:text-sky-300">Show cumulative DMC Situation Reports</button>`
      : "";
    listEl.innerHTML =
      filterHintHtml +
      `<div class="col-span-full rounded-lg border border-white/[0.08] bg-[#0c0c0f] p-4 text-xs text-zinc-400">
        <div>No active alerts match the current filter or selected location.</div>
        ${sitrepHintHtml}
      </div>`;
    return;
  }

  listEl.innerHTML =
    filterHintHtml +
    sorted
    .map((a) => {
      const tier = classifyAlertTier(a);
      const sitrepPrefix = isSitrepAlert(a)
        ? `<span class="text-zinc-300">SitRep</span> · `
        : "";
      const adminLabel = String(a.admin_level || "").replace(/_/g, " ");
      const sourceLink =
        a.source_url && /^https?:\/\//i.test(a.source_url)
          ? `<a href="${esc(a.source_url)}" target="_blank" rel="noopener noreferrer" class="shrink-0 whitespace-nowrap font-mono text-[11px] text-sky-400 transition-colors hover:text-sky-300">PDF ↗</a>`
          : "";

      return `
        <article class="rounded-lg border border-white/[0.08] bg-[#0d0d10] p-3.5 transition-colors hover:border-white/[0.16]">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <h3 class="truncate text-sm font-semibold text-white">
                ${esc(a.place)}
                <span class="ml-1.5 font-normal text-xs text-zinc-500">${esc(adminLabel)}</span>
              </h3>
            </div>
            <span class="shrink-0 font-mono text-[11px] font-semibold ${tier.textClass}">
              ${esc(a.hazard_label || a.hazard)} · ${esc(tier.label)}
            </span>
          </div>

          <div class="mt-1.5 flex items-center justify-between gap-2 font-mono text-[11px] text-zinc-500">
            <span class="min-w-0 truncate">
              ${sitrepPrefix}${esc(a.native_level || a.severity_label)} · ${esc(formatLocalTime(a.issued_at, !a.expires_at))}${a.expires_at ? ` → ${esc(formatLocalTime(a.expires_at, true))}` : ""}
            </span>
            ${sourceLink}
          </div>

          ${state.lang !== "en" && a.headline_summary ? `<p class="mt-2 text-xs font-medium text-sky-300">${esc(a.headline_summary)}</p>` : ""}
          <p class="mt-2 text-xs leading-relaxed text-zinc-300">${esc(a.reason)}</p>
          ${formatMetricsInline(a.metrics)}
        </article>
      `;
    })
    .join("");
}

async function loadSummaryAndStatus() {
  const langParam = encodeURIComponent(state.lang);
  const sitrepParam = state.includeSitrep ? "true" : "false";
  const [summary, status, events] = await Promise.all([
    fetchJson(`/v1/summary?lang=${langParam}&include_sitrep=${sitrepParam}`),
    fetchJson(`/v1/status?lang=${langParam}`),
    fetchJson("/v1/events?limit=30"),
  ]);

  document.getElementById("kpiTotalAlerts").textContent = String(summary.total_alerts ?? 0);
  document.getElementById("kpiHighAlerts").textContent = String(summary.high_severity_count ?? 0);
  // `/v1/summary` `totals` includes regular SitRep only when `include_sitrep=true` and always
  // excludes `drought_sitrep`; `sitrep_totals` and `drought_sitrep_totals` are always reported
  // independently, so add them explicitly to keep KPIs consistent across the toggle.
  const famCount =
    (state.includeSitrep
      ? (summary.totals?.affected_families ?? 0)
      : (summary.totals?.affected_families ?? 0) + (summary.sitrep_totals?.affected_families ?? 0)) +
    (summary.drought_sitrep_totals?.affected_families ?? 0);
  const housesCount =
    (state.includeSitrep
      ? (summary.totals?.houses_fully_damaged ?? 0) + (summary.totals?.houses_partially_damaged ?? 0)
      : (summary.totals?.houses_fully_damaged ?? 0) +
        (summary.totals?.houses_partially_damaged ?? 0) +
        (summary.sitrep_totals?.houses_fully_damaged ?? 0) +
        (summary.sitrep_totals?.houses_partially_damaged ?? 0)) +
    (summary.drought_sitrep_totals?.houses_fully_damaged ?? 0) +
    (summary.drought_sitrep_totals?.houses_partially_damaged ?? 0);
  document.getElementById("kpiFamilies").textContent = String(famCount);
  document.getElementById("kpiHouses").textContent = String(housesCount);

  const sources = status.meta?.sources || {};
  const entries = Object.entries(sources);
  const liveCount = entries.filter(([, s]) => s.status === "live").length;
  const feedEl = document.getElementById("kpiFeedStatus");
  feedEl.textContent = entries.length ? `${liveCount}/${entries.length} live` : status.meta?.data_status || "unknown";
  feedEl.className =
    liveCount === entries.length
      ? "font-mono text-sm font-semibold text-emerald-400"
      : "font-mono text-sm font-semibold text-amber-400";

  const sourcesEl = document.getElementById("sourcesList");
  const bulletinHtml = (status.active_documents || []).map((doc) => {
    const pdfLink =
      doc.source_url && /^https?:\/\//i.test(doc.source_url)
        ? `<a href="${esc(doc.source_url)}" target="_blank" rel="noopener noreferrer" class="shrink-0 font-mono text-[11px] text-sky-400 hover:text-sky-300">PDF ↗</a>`
        : "";
    return `
      <div class="rounded-lg border border-white/[0.08] bg-[#0d0d10] p-3">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-semibold text-white">${esc(doc.bulletin_type)}</span>
          <span class="font-mono text-[11px] text-zinc-400">${esc(doc.source_system)}</span>
        </div>
        <div class="mt-1 flex items-center justify-between gap-2 font-mono text-[11px] text-zinc-500">
          <span class="truncate">${esc(formatLocalTime(doc.issued_at))}${doc.expires_at ? ` → ${esc(formatLocalTime(doc.expires_at))}` : ""}</span>
          ${pdfLink}
        </div>
        ${doc.headline_summary ? `<p class="mt-1.5 text-xs text-zinc-300">${esc(doc.headline_summary)}</p>` : ""}
      </div>
    `;
  });
  const feedHtml = entries.map(([name, info]) => {
    const isLive = info.status === "live";
    return `
      <div class="rounded-lg border border-white/[0.08] bg-[#0d0d10] p-3">
        <div class="flex items-center justify-between gap-2">
          <span class="font-mono text-xs font-semibold text-white">${esc(name)}</span>
          <span class="font-mono text-[11px] font-medium ${isLive ? "text-emerald-400" : "text-amber-400"}">${esc(info.status)}</span>
        </div>
        <div class="mt-1 font-mono text-[11px] text-zinc-500">
          Checked ${esc(formatLocalTime(info.last_checked_at))} · Last OK ${esc(formatLocalTime(info.last_success_at))}
          ${info.has_error ? `<div class="mt-1 text-red-400">Last sync failed</div>` : ""}
        </div>
      </div>
    `;
  });

  sourcesEl.innerHTML =
    (bulletinHtml.length
      ? `<div class="px-1 font-mono text-[10px] uppercase tracking-wider text-zinc-500">Active Bulletins (${bulletinHtml.length})</div>${bulletinHtml.join("")}`
      : "") +
    `<div class="px-1 pt-2 font-mono text-[10px] uppercase tracking-wider text-zinc-500">Official Feed Health</div>` +
    feedHtml.join("") +
    `<div class="rounded-lg border border-white/[0.08] bg-[#0d0d10] px-3 py-2.5 font-mono text-[11px] text-zinc-400">Audit rejected rows: <strong class="text-white">${esc(status.audit_rejected_count ?? 0)}</strong></div>`;

  const eventsEl = document.getElementById("eventsList");
  eventsEl.innerHTML = events.events?.length
    ? events.events
        .map(
          (ev) => `
          <div class="rounded-lg border border-white/[0.08] bg-[#0d0d10] p-3">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-semibold text-white">${esc(ev.place_name)} <span class="font-normal text-zinc-500">(${esc(ev.hazard)})</span></span>
              <span class="font-mono text-[11px] text-sky-400">${esc(ev.event_type)}</span>
            </div>
            <div class="mt-1 font-mono text-[11px] text-zinc-500">${esc(ev.source_system)} / ${esc(ev.bulletin_type)} · ${esc(formatLocalTime(ev.created_at))}</div>
          </div>
        `
        )
        .join("")
    : '<div class="rounded-lg border border-white/[0.08] bg-[#0c0c0f] p-4 text-xs text-zinc-400">No alert state transitions recorded yet.</div>';
}

async function refreshMapAndAlerts() {
  const params = new URLSearchParams({
    lang: state.lang,
    include_sitrep: state.includeSitrep ? "true" : "false",
  });
  if (state.includeExpired) params.set("include_expired", "true");
  if (state.hazard) params.set("hazard", state.hazard);
  if (state.severity) params.set("severity", state.severity);

  const alertsUrl = `/v1/alerts?${params.toString()}`;
  const geoUrl = `/v1/alerts/geojson?${params.toString()}`;

  const [alertsRes, geoRes] = await Promise.all([fetchJson(alertsUrl), fetchJson(geoUrl)]);

  if (state.geoLayer) {
    state.geoLayer.clearLayers();
    state.geoLayer.addData({
      ...geoRes,
      features: sortGeoFeaturesForMap(geoRes.features),
    });
  }
  if (!state.selectedLocationLabel) {
    setApiInspector(alertsUrl, alertsRes);
    renderAlerts(alertsRes.alerts, null, 0);
  }
}

async function queryPoint(lat, lon) {
  const reqSeq = ++state.selectionRequestSeq;
  const banner = document.getElementById("mapBanner");
  const reqPath = `/v1/alerts/point?lat=${lat}&lon=${lon}&lang=${encodeURIComponent(state.lang)}&include_sitrep=${state.includeSitrep ? "true" : "false"}`;
  try {
    const data = await fetchJson(reqPath);
    if (reqSeq !== state.selectionRequestSeq) return;
    const loc = data.resolved_location || {};
    const isMarine = loc.admin_level === "marine_zone" || (!loc.ds_division && Boolean(loc.marine_zone));

    let label;
    let pcodeToHighlight;
    if (isMarine) {
      label = `${loc.marine_zone} (Marine Zone)`;
      pcodeToHighlight = loc.marine_pcode || loc.p_code;
      banner.textContent = `Point (${lat}, ${lon}) → ${loc.marine_zone} · ${loc.province || "Sri Lanka Coastal Waters"}`;
    } else {
      const basinSuffix =
        Array.isArray(loc.river_basins) && loc.river_basins.length
          ? ` · ${loc.river_basins.map((b) => b.name).join(", ")}`
          : "";
      label = `${loc.ds_division} DS (${loc.district})`;
      pcodeToHighlight = loc.ds_pcode;
      banner.textContent = `Point (${lat}, ${lon}) → ${loc.ds_division} DS, ${loc.district} District, ${loc.province}${basinSuffix}`;
    }

    const filteredAlerts = filterAlertsByActiveControls(data.alerts);
    const hiddenCount = Math.max(0, (data.alerts?.length || 0) - filteredAlerts.length);

    state.selectedLocationLabel = label;
    state.selectedQuery = { type: "point", lat, lon };
    setApiInspector(reqPath, data);
    renderAlerts(filteredAlerts, `Coordinate (${lat}, ${lon}) · ${label}`, hiddenCount);

    if (state.map) {
      if (state.marker) state.map.removeLayer(state.marker);
      state.marker = L.circleMarker([Number(lat), Number(lon)], {
        interactive: false,
        radius: 6,
        color: "#38bdf8",
        fillColor: "#fafafa",
        fillOpacity: 1,
        weight: 2,
      }).addTo(state.map);

      if (pcodeToHighlight) {
        const geom = await fetchJson(`/v1/places/${encodeURIComponent(pcodeToHighlight)}/geometry`);
        if (reqSeq !== state.selectionRequestSeq) return;
        state.highlightLayer.clearLayers();
        state.highlightLayer.addData(geom);
      } else if (state.highlightLayer) {
        state.highlightLayer.clearLayers();
      }
    }
  } catch (err) {
    if (reqSeq !== state.selectionRequestSeq) return;
    banner.textContent = `Point (${lat}, ${lon}): ${err.message}`;
  }
}

async function selectPlace(place) {
  const reqSeq = ++state.selectionRequestSeq;
  const banner = document.getElementById("mapBanner");
  document.getElementById("searchResults").classList.add("hidden");
  document.getElementById("placeSearchInput").value = place.name;

  try {
    let reqPath;
    let data;
    const sitrepParam = state.includeSitrep ? "true" : "false";
    if (place.admin_level === "province") {
      reqPath = `/v1/alerts/province?name=${encodeURIComponent(place.name)}&lang=${encodeURIComponent(state.lang)}&include_sitrep=${sitrepParam}`;
      data = await fetchJson(reqPath);
      if (reqSeq !== state.selectionRequestSeq) return;
      state.selectedLocationLabel = `${data.resolved_province.name} Province`;
    } else {
      reqPath = `/v1/alerts/place?name=${encodeURIComponent(place.name)}&lang=${encodeURIComponent(state.lang)}&include_sitrep=${sitrepParam}`;
      data = await fetchJson(reqPath);
      if (reqSeq !== state.selectionRequestSeq) return;
      state.selectedLocationLabel = `${data.resolved_location.name} (${String(data.resolved_location.admin_level).replace(/_/g, " ")})`;
    }

    const filteredAlerts = filterAlertsByActiveControls(data.alerts);
    const hiddenCount = Math.max(0, (data.alerts?.length || 0) - filteredAlerts.length);

    state.selectedQuery = { type: "place", place };
    setApiInspector(reqPath, data);
    renderAlerts(filteredAlerts, `Selected · ${state.selectedLocationLabel}`, hiddenCount);
    banner.textContent = `Showing active warnings for ${state.selectedLocationLabel}.`;

    if (state.map && state.highlightLayer) {
      const geom = await fetchJson(`/v1/places/${encodeURIComponent(place.p_code)}/geometry`);
      if (reqSeq !== state.selectionRequestSeq) return;
      state.highlightLayer.clearLayers();
      state.highlightLayer.addData(geom);
      const bounds = state.highlightLayer.getBounds();
      if (bounds.isValid()) state.map.fitBounds(bounds, { maxZoom: 11, padding: [24, 24] });
    }
  } catch (err) {
    if (reqSeq !== state.selectionRequestSeq) return;
    banner.textContent = `Could not load alerts for ${place.name}: ${err.message}`;
  }
}

async function reloadSelectedQuery() {
  if (!state.selectedQuery) return;
  if (state.selectedQuery.type === "point") {
    await queryPoint(state.selectedQuery.lat, state.selectedQuery.lon);
  } else if (state.selectedQuery.type === "place") {
    await selectPlace(state.selectedQuery.place);
  }
}

function clearSelectionAndReset(resetMapView = false) {
  state.selectionRequestSeq += 1;
  state.selectedLocationLabel = null;
  state.selectedQuery = null;
  document.getElementById("placeSearchInput").value = "";
  document.getElementById("searchResults").classList.add("hidden");
  if (state.highlightLayer) state.highlightLayer.clearLayers();
  if (state.marker && state.map) {
    state.map.removeLayer(state.marker);
    state.marker = null;
  }
  if (resetMapView && state.map) {
    state.map.fitBounds(SRI_LANKA_BOUNDS, { padding: [16, 16] });
  }
  document.getElementById("mapBanner").textContent =
    "Click anywhere on Sri Lanka land or coastal waters to run a live /v1/alerts/point query.";
  refreshMapAndAlerts().catch((err) => {
    document.getElementById("mapBanner").textContent = `Failed to load alerts: ${err.message}`;
  });
}

function updateHazardButtons(activeHazard) {
  const group = document.getElementById("hazardFilterGroup");
  document.querySelectorAll(".hazard-btn").forEach((btn) => {
    const isActive = btn.dataset.hazard === activeHazard;
    btn.className = isActive
      ? "hazard-btn shrink-0 whitespace-nowrap rounded-md bg-white px-1.5 py-1 text-[11.5px] font-semibold text-[#09090b] 2xl:px-2"
      : "hazard-btn shrink-0 whitespace-nowrap rounded-md px-1.5 py-1 text-[11.5px] font-medium text-zinc-400 hover:text-white 2xl:px-2";
    if (isActive && group && group.scrollWidth > group.clientWidth) {
      const targetLeft = btn.offsetLeft - group.clientWidth / 2 + btn.offsetWidth / 2;
      group.scrollTo({ left: Math.max(0, targetLeft), behavior: "smooth" });
    }
  });
}

function bindEvents() {
  const mobileMenuBtn = document.getElementById("mobileMenuBtn");
  const mobileMenu = document.getElementById("mobileMenu");
  if (mobileMenuBtn && mobileMenu) {
    mobileMenuBtn.addEventListener("click", () => {
      const isHidden = mobileMenu.classList.toggle("hidden");
      mobileMenuBtn.setAttribute("aria-expanded", String(!isHidden));
    });
  }
  document.querySelectorAll(".lang-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.lang = btn.dataset.lang;
      document.querySelectorAll(".lang-btn").forEach((b) => {
        const active = b.dataset.lang === state.lang;
        b.className = active
          ? "lang-btn rounded-md bg-white px-1.5 py-1 text-[11px] font-semibold text-[#09090b] sm:px-2"
          : "lang-btn rounded-md px-1.5 py-1 text-[11px] text-zinc-400 hover:text-white sm:px-2";
      });
      try {
        await Promise.all([
          loadSummaryAndStatus(),
          refreshMapAndAlerts(),
          state.selectedQuery ? reloadSelectedQuery() : Promise.resolve(),
        ]);
      } catch (err) {
        document.getElementById("mapBanner").textContent = `Language update failed: ${err.message}`;
      }
    });
  });

  const resetSelectionAndRefreshAlerts = () => {
    state.selectionRequestSeq += 1;
    state.selectedLocationLabel = null;
    state.selectedQuery = null;
    document.getElementById("placeSearchInput").value = "";
    document.getElementById("searchResults").classList.add("hidden");
    if (state.highlightLayer) state.highlightLayer.clearLayers();
    if (state.marker && state.map) {
      state.map.removeLayer(state.marker);
      state.marker = null;
    }
    document.getElementById("mapBanner").textContent =
      "Tap or click anywhere on Sri Lanka land or coastal waters to run a live /v1/alerts/point query.";
    refreshMapAndAlerts().catch((err) => {
      document.getElementById("mapBanner").textContent = `Failed to load alerts: ${err.message}`;
    });
  };

  document.querySelectorAll(".hazard-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.hazard = btn.dataset.hazard || "";
      updateHazardButtons(state.hazard);
      resetSelectionAndRefreshAlerts();
    });
  });

  document.getElementById("severityFilter").addEventListener("change", (e) => {
    state.severity = e.target.value;
    resetSelectionAndRefreshAlerts();
  });

  document.getElementById("includeExpiredToggle").addEventListener("change", (e) => {
    state.includeExpired = e.target.checked;
    resetSelectionAndRefreshAlerts();
  });

  document.getElementById("includeSitrepToggle").addEventListener("change", async (e) => {
    state.includeSitrep = e.target.checked;
    try {
      await Promise.all([
        loadSummaryAndStatus(),
        refreshMapAndAlerts(),
        state.selectedQuery ? reloadSelectedQuery() : Promise.resolve(),
      ]);
    } catch (err) {
      document.getElementById("mapBanner").textContent = `Failed to toggle SitRep layer: ${err.message}`;
    }
  });

  document.getElementById("resetViewBtn").addEventListener("click", () => {
    state.hazard = "";
    state.severity = "";
    state.includeExpired = false;
    state.includeSitrep = true;
    updateHazardButtons("");
    document.getElementById("severityFilter").value = "";
    document.getElementById("includeExpiredToggle").checked = false;
    document.getElementById("includeSitrepToggle").checked = true;
    loadSummaryAndStatus().catch(() => {});
    clearSelectionAndReset(true);
  });

  document.getElementById("clearSelectionBtn").addEventListener("click", () => {
    clearSelectionAndReset(false);
  });

  document.getElementById("alertsList").addEventListener("click", async (e) => {
    const sitrepBtn = e.target.closest("[data-action='enable-sitrep']");
    if (sitrepBtn) {
      state.includeSitrep = true;
      document.getElementById("includeSitrepToggle").checked = true;
      try {
        await Promise.all([
          loadSummaryAndStatus(),
          refreshMapAndAlerts(),
          state.selectedQuery ? reloadSelectedQuery() : Promise.resolve(),
        ]);
      } catch (err) {
        document.getElementById("mapBanner").textContent = `Failed to load SitRep layer: ${err.message}`;
      }
      return;
    }

    const btn = e.target.closest("[data-action='clear-filters']");
    if (!btn) return;
    state.hazard = "";
    state.severity = "";
    updateHazardButtons("");
    document.getElementById("severityFilter").value = "";
    try {
      await Promise.all([
        refreshMapAndAlerts(),
        state.selectedQuery ? reloadSelectedQuery() : Promise.resolve(),
      ]);
    } catch (err) {
      document.getElementById("mapBanner").textContent = `Failed to update filters: ${err.message}`;
    }
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.dataset.tab;
      document.querySelectorAll(".tab-btn").forEach((b) => {
        const active = b.dataset.tab === state.activeTab;
        b.className = active
          ? "tab-btn border-b-2 border-white px-2.5 py-3 text-xs font-semibold text-white sm:px-3"
          : "tab-btn border-b-2 border-transparent px-2.5 py-3 text-xs font-medium text-zinc-400 transition-colors hover:text-white sm:px-3";
      });
      document.querySelectorAll(".tab-content").forEach((c) => {
        c.classList.toggle("hidden", c.id !== `tab-${state.activeTab}`);
      });
    });
  });

  document.querySelectorAll(".view-mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyViewMode(btn.dataset.view);
    });
  });

  document.getElementById("copyCurlBtn").addEventListener("click", async () => {
    const btn = document.getElementById("copyCurlBtn");
    const cmd = `curl -s "${window.location.origin}${state.currentApiPath}"`;
    try {
      await navigator.clipboard.writeText(cmd);
      btn.textContent = "Copied!";
      setTimeout(() => {
        btn.textContent = "Copy curl";
      }, 1500);
    } catch {
      btn.textContent = "Failed";
      setTimeout(() => {
        btn.textContent = "Copy curl";
      }, 1500);
    }
  });

  let searchTimer = null;
  const input = document.getElementById("placeSearchInput");
  const dropdown = document.getElementById("searchResults");
  input.addEventListener("input", () => {
    clearTimeout(searchTimer);
    const q = input.value.trim();
    if (!q) {
      dropdown.classList.add("hidden");
      return;
    }
    searchTimer = setTimeout(async () => {
      try {
        const data = await fetchJson(`/v1/places/search?q=${encodeURIComponent(q)}&limit=8`);
        if (!data.results.length) {
          dropdown.classList.add("hidden");
          return;
        }
        dropdown.innerHTML = "";
        data.results.forEach((p) => {
          const li = document.createElement("li");
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className =
            "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs text-zinc-200 transition-colors hover:bg-white/[0.08]";
          const left = document.createElement("span");
          left.className = "font-medium text-white";
          left.textContent = p.name;
          const right = document.createElement("span");
          right.className = "font-mono text-[10.5px] text-zinc-500";
          right.textContent = `${String(p.admin_level).replace(/_/g, " ")}${p.district ? ` · ${p.district}` : ""}`;
          btn.appendChild(left);
          btn.appendChild(right);
          btn.addEventListener("click", () => selectPlace(p));
          li.appendChild(btn);
          dropdown.appendChild(li);
        });
        dropdown.classList.remove("hidden");
      } catch {
        dropdown.classList.add("hidden");
      }
    }, 180);
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      dropdown.classList.add("hidden");
    }
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".search-box")) {
      dropdown.classList.add("hidden");
    }
  });
}

(async function main() {
  initMap();
  bindEvents();
  try {
    await Promise.all([loadSummaryAndStatus(), refreshMapAndAlerts()]);
  } catch (err) {
    document.getElementById("alertsList").innerHTML =
      `<div class="rounded-lg border border-red-500/30 bg-red-500/10 p-4 text-xs text-red-300">Failed to load alert data: ${esc(err.message)}</div>`;
  }
})();
