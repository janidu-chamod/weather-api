const state = {
  lang: "en",
  includeExpired: false,
  hazard: "",
  severity: "",
  selectedLocationLabel: null,
  selectedQuery: null,
  selectedAlerts: null,
  map: null,
  geoLayer: null,
  highlightLayer: null,
  marker: null,
};

function esc(value) {
  const div = document.createElement("div");
  div.textContent = value == null ? "" : String(value);
  return div.innerHTML;
}

const SLST_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Colombo",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

function formatLocalTime(value) {
  if (!value) return "—";
  const raw = String(value).trim();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(raw)
    ? `${raw.replace(" ", "T")}Z`
    : raw;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return raw;
  return `${SLST_FORMATTER.format(date)} SLST`;
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.detail || `HTTP ${res.status}`);
  }
  return res.json();
}

function initMap() {
  if (typeof L === "undefined") {
    document.getElementById("map").innerHTML =
      '<div style="padding:1.5rem;color:#93a4c3;">Leaflet failed to load (offline mode). List &amp; search still work.</div>';
    return;
  }
  state.map = L.map("map").setView([7.8731, 80.7718], 8);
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
      const isHigh = feature.properties?.severity === "high";
      return {
        color: isHigh ? "#ef4444" : "#f59e0b",
        weight: 2,
        fillOpacity: isHigh ? 0.35 : 0.2,
      };
    },
    onEachFeature: (feature, layer) => {
      const p = feature.properties || {};
      layer.bindPopup(
        `<strong>${esc(p.place)}</strong><br/>${esc(p.hazard_label)} (${esc(p.native_level)})<br/>${esc(p.reason)}`
      );
    },
  }).addTo(state.map);

  state.highlightLayer = L.geoJSON([], {
    style: { color: "#38bdf8", weight: 3, fillOpacity: 0.15 },
  }).addTo(state.map);

  state.map.on("click", async (ev) => {
    const { lat, lng } = ev.latlng;
    await queryPoint(lat.toFixed(4), lng.toFixed(4));
  });
}

function formatMetricsChips(metrics) {
  if (!metrics || Object.keys(metrics).length === 0) return "";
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
  return `<div class="metrics-row">${Object.entries(metrics)
    .map(([k, v]) => `<span class="metric-chip">${esc(labels[k] || k)}: <strong>${esc(v)}</strong></span>`)
    .join("")}</div>`;
}

function renderAlerts(alerts, selectionLabel = null) {
  const listEl = document.getElementById("alertsList");
  const headerEl = document.getElementById("selectionHeader");
  document.getElementById("alertTabCount").textContent = String(alerts.length);

  if (selectionLabel) {
    headerEl.textContent = selectionLabel;
    headerEl.classList.remove("hidden");
  } else {
    headerEl.classList.add("hidden");
  }

  if (!alerts.length) {
    listEl.innerHTML = '<div class="alert-card">No matching alerts for the current filter/selection.</div>';
    return;
  }

  listEl.innerHTML = alerts
    .map(
      (a) => `
      <article class="alert-card sev-${esc(a.severity)}">
        <div class="card-header">
          <span class="card-title">${esc(a.place)} <small style="color:var(--muted)">(${esc(a.admin_level)})</small></span>
          <span class="badge ${esc(a.severity)}">${esc(a.hazard_label || a.hazard)} · ${esc(a.severity_label || a.severity)}</span>
        </div>
        <div class="card-meta">
          ${esc(a.native_level)} · ${esc(a.source_system)}/${esc(a.bulletin_type)} ·
          ${esc(formatLocalTime(a.issued_at))}${a.expires_at ? ` → ${esc(formatLocalTime(a.expires_at))}` : ""} ·
          <span>${esc(a.verification_status)}</span>
        </div>
        ${state.lang !== "en" && a.headline_summary ? `<p class="card-headline">${esc(a.headline_summary)}</p>` : ""}
        <p class="card-reason">${esc(a.reason)}</p>
        ${formatMetricsChips(a.metrics)}
      </article>`
    )
    .join("");
}

async function loadSummaryAndStatus() {
  const langParam = encodeURIComponent(state.lang);
  const [summary, status, events] = await Promise.all([
    fetchJson(`/v1/summary?lang=${langParam}`),
    fetchJson(`/v1/status?lang=${langParam}`),
    fetchJson("/v1/events?limit=25"),
  ]);

  document.getElementById("kpiTotalAlerts").textContent = summary.total_alerts;
  document.getElementById("kpiHighAlerts").textContent = summary.high_severity_count;
  document.getElementById("kpiFamilies").textContent = summary.totals.affected_families;
  document.getElementById("kpiCasualties").textContent =
    `${summary.totals.deaths} / ${summary.totals.injured}`;
  document.getElementById("kpiHouses").textContent =
    summary.totals.houses_fully_damaged + summary.totals.houses_partially_damaged;

  const dataStatus = status.meta?.data_status || "unknown";
  document.getElementById("kpiFeedStatus").textContent = dataStatus;
  document.getElementById("healthDot").classList.toggle("degraded", dataStatus === "degraded");

  const sourcesEl = document.getElementById("sourcesList");
  const bulletinCards = (status.active_documents || []).map(
    (doc) => `
      <div class="alert-card">
        <div class="card-header">
          <span class="card-title">${esc(doc.bulletin_type)}</span>
          <span class="badge">${esc(doc.source_system)}</span>
        </div>
        <div class="card-meta">
          Issued: ${esc(formatLocalTime(doc.issued_at))}${doc.expires_at ? ` → ${esc(formatLocalTime(doc.expires_at))}` : ""}
        </div>
        ${doc.headline_summary ? `<p class="card-headline">${esc(doc.headline_summary)}</p>` : ""}
      </div>`
  );
  const sourceCards = Object.entries(status.meta?.sources || {}).map(
    ([name, info]) => `
      <div class="alert-card">
        <div class="card-header">
          <span class="card-title">${esc(name)}</span>
          <span class="badge ${info.status === "live" ? "live" : "low"}">${esc(info.status)}</span>
        </div>
        <div class="card-meta">
          Checked: ${esc(formatLocalTime(info.last_checked_at))}<br/>
          Last success: ${esc(formatLocalTime(info.last_success_at))}
          ${info.last_error ? `<br/><span class="source-error">Error: ${esc(info.last_error)}</span>` : ""}
        </div>
      </div>`
  );
  const auditNote = `<div class="alert-card"><strong>Audit Rejected Rows:</strong> ${esc(status.audit_rejected_count)}</div>`;
  const bulletinsSection = bulletinCards.length
    ? `<div class="section-label">Active Bulletins (${bulletinCards.length})</div>${bulletinCards.join("")}<div class="section-label">Feed Health</div>`
    : "";
  sourcesEl.innerHTML = bulletinsSection + sourceCards.join("") + auditNote;

  const eventsEl = document.getElementById("eventsList");
  eventsEl.innerHTML = events.events.length
    ? events.events
        .map(
          (ev) => `
          <div class="alert-card">
            <div class="card-header">
              <span class="card-title">${esc(ev.place_name)} (${esc(ev.hazard)})</span>
              <span class="badge">${esc(ev.event_type)}</span>
            </div>
            <div class="card-meta">${esc(ev.source_system)}/${esc(ev.bulletin_type)} · ${esc(formatLocalTime(ev.created_at))}</div>
          </div>`
        )
        .join("")
    : '<div class="alert-card">No alert transition events recorded yet.</div>';
}

async function refreshMapAndAlerts() {
  const params = new URLSearchParams({ lang: state.lang });
  if (state.includeExpired) params.set("include_expired", "true");
  if (state.hazard) params.set("hazard", state.hazard);
  if (state.severity) params.set("severity", state.severity);

  const [alertsRes, geoRes] = await Promise.all([
    fetchJson(`/v1/alerts?${params.toString()}`),
    fetchJson(`/v1/alerts/geojson?${params.toString()}`),
  ]);

  if (state.geoLayer) {
    state.geoLayer.clearLayers();
    state.geoLayer.addData(geoRes);
  }
  if (!state.selectedLocationLabel) {
    renderAlerts(alertsRes.alerts, null);
  }
}

async function queryPoint(lat, lon) {
  const banner = document.getElementById("mapBanner");
  try {
    const data = await fetchJson(`/v1/alerts/point?lat=${lat}&lon=${lon}&lang=${state.lang}`);
    const loc = data.resolved_location;
    banner.textContent = `Point (${lat}, ${lon}) → ${loc.ds_division} DS (${loc.district} District, ${loc.province} Province)`;
    state.selectedLocationLabel = `${loc.ds_division} DS (${loc.district})`;
    state.selectedQuery = { type: "point", lat, lon };
    renderAlerts(data.alerts, `Selected coordinate: ${state.selectedLocationLabel}`);

    if (state.map) {
      if (state.marker) state.map.removeLayer(state.marker);
      state.marker = L.marker([lat, lon]).addTo(state.map);
      const geom = await fetchJson(`/v1/places/${encodeURIComponent(loc.ds_pcode)}/geometry`);
      state.highlightLayer.clearLayers();
      state.highlightLayer.addData(geom);
    }
  } catch (err) {
    banner.textContent = `Point (${lat}, ${lon}): ${err.message}`;
  }
}

async function selectPlace(place) {
  const banner = document.getElementById("mapBanner");
  document.getElementById("searchResults").classList.add("hidden");
  document.getElementById("placeSearchInput").value = place.name;

  try {
    if (place.admin_level === "province") {
      const data = await fetchJson(`/v1/alerts/province?name=${encodeURIComponent(place.name)}&lang=${state.lang}`);
      state.selectedLocationLabel = `${data.resolved_province.name} Province`;
      state.selectedQuery = { type: "place", place };
      renderAlerts(data.alerts, `Selected province: ${state.selectedLocationLabel}`);
    } else {
      const data = await fetchJson(`/v1/alerts/place?name=${encodeURIComponent(place.name)}&lang=${state.lang}`);
      state.selectedLocationLabel = `${data.resolved_location.name} (${data.resolved_location.admin_level})`;
      state.selectedQuery = { type: "place", place };
      renderAlerts(data.alerts, `Selected place: ${state.selectedLocationLabel}`);
    }

    if (state.map && state.highlightLayer) {
      const geom = await fetchJson(`/v1/places/${encodeURIComponent(place.p_code)}/geometry`);
      state.highlightLayer.clearLayers();
      state.highlightLayer.addData(geom);
      const bounds = state.highlightLayer.getBounds();
      if (bounds.isValid()) state.map.fitBounds(bounds, { maxZoom: 11 });
    }
  } catch (err) {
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

function bindEvents() {
  document.querySelectorAll(".lang-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      document.querySelectorAll(".lang-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.lang = btn.dataset.lang;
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

  document.getElementById("includeExpiredToggle").addEventListener("change", (e) => {
    state.includeExpired = e.target.checked;
    state.selectedLocationLabel = null;
    state.selectedQuery = null;
    refreshMapAndAlerts().catch((err) => {
      document.getElementById("mapBanner").textContent = `Failed to load alerts: ${err.message}`;
    });
  });

  document.getElementById("hazardFilter").addEventListener("change", (e) => {
    state.hazard = e.target.value;
    state.selectedLocationLabel = null;
    state.selectedQuery = null;
    refreshMapAndAlerts().catch((err) => {
      document.getElementById("mapBanner").textContent = `Failed to load alerts: ${err.message}`;
    });
  });

  document.getElementById("severityFilter").addEventListener("change", (e) => {
    state.severity = e.target.value;
    state.selectedLocationLabel = null;
    state.selectedQuery = null;
    refreshMapAndAlerts().catch((err) => {
      document.getElementById("mapBanner").textContent = `Failed to load alerts: ${err.message}`;
    });
  });

  document.getElementById("resetViewBtn").addEventListener("click", () => {
    state.selectedLocationLabel = null;
    state.selectedQuery = null;
    document.getElementById("placeSearchInput").value = "";
    document.getElementById("searchResults").classList.add("hidden");
    if (state.highlightLayer) state.highlightLayer.clearLayers();
    if (state.marker && state.map) state.map.removeLayer(state.marker);
    if (state.map) state.map.setView([7.8731, 80.7718], 8);
    refreshMapAndAlerts().catch((err) => {
      document.getElementById("mapBanner").textContent = `Failed to reset alerts: ${err.message}`;
    });
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-content").forEach((c) => c.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    });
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
          btn.className = "search-result-btn";
          btn.textContent = `${p.name} — ${p.admin_level}${p.district ? `, ${p.district}` : ""}`;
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
      `<div class="alert-card">Failed to load alert data: ${esc(err.message)}</div>`;
  }
})();
