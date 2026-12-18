const PRESETS = {
  point: { path: "/v1/alerts/point?lat=6.9271&lon=79.8612", supportsLang: true },
  high: { path: "/v1/alerts/all", supportsLang: true },
  summary: { path: "/v1/summary", supportsLang: true },
  place: { path: "/v1/alerts/place?name=Badulla", supportsLang: true },
  sitrep: { path: "/v1/situation-report", supportsLang: true },
  cap: { path: "/v1/alerts/cap", supportsLang: true },
};

const FEED_CATALOG = [
  {
    key: "dmc_sitrep",
    name: "DMC Situation Reports",
    desc: "District-level casualties, affected families, damaged houses, and safety center counts from regular and drought DMC Situation Reports.",
  },
  {
    key: "nbro_landslide",
    name: "NBRO Landslide Early Warnings",
    desc: "Level 1 (Yellow), Level 2 (Amber), and Level 3 (Red) evacuation notices mapped to DS Divisions.",
  },
  {
    key: "meteo_advisory",
    name: "Meteorology Advisories",
    desc: "Severe lightning, heavy rainfall, strong wind, heat, and naval marine zone weather bulletins.",
  },
  {
    key: "meteo_tsunami",
    name: "Tsunami & Earthquake",
    desc: "Coastal tsunami advisories and GSMB inland earthquake / tremor bulletins issued via DMC and Meteorology.",
  },
  {
    key: "irrigation_hydrology",
    name: "Irrigation Hydrology",
    desc: "River gauging station water levels and basin rainfall readings across major Sri Lankan rivers.",
  },
  {
    key: "irrigation_flood",
    name: "Irrigation River Floods",
    desc: "Minor, Major, and Critical flood warnings mapped to river basin and downstream DS polygons.",
  },
];

const pgState = {
  preset: "point",
  lang: "en",
  currentPath: "/v1/alerts/point?lat=6.9271&lon=79.8612&lang=en",
};

const SLST_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Colombo",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

function escHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatSlst(iso) {
  if (!iso) return "—";
  const raw = String(iso).trim();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(raw)
    ? `${raw.replace(" ", "T")}Z`
    : raw;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return raw;
  return `${SLST_FMT.format(d)} SLST`;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function highlightJson(obj) {
  const raw = JSON.stringify(obj, null, 2);
  const clipped = raw.length > 18000 ? `${raw.slice(0, 18000)}\n\n// ... truncated for preview — open raw response for full payload` : raw;
  const tokenRe =
    /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;
  let out = "";
  let lastIdx = 0;
  for (const match of clipped.matchAll(tokenRe)) {
    const idx = match.index ?? 0;
    if (idx > lastIdx) {
      out += escHtml(clipped.slice(lastIdx, idx));
    }
    const tok = match[0];
    const safe = escHtml(tok);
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
    out += escHtml(clipped.slice(lastIdx));
  }
  return out;
}

function highlightXml(xml) {
  const clipped = xml.length > 14000 ? `${xml.slice(0, 14000)}\n<!-- ... truncated for preview — open raw response for full XML -->` : xml;
  return escHtml(clipped).replace(
    /(&lt;\/?[a-zA-Z0-9:_-]+)((?:\s+[a-zA-Z0-9:_-]+=&quot;[^&]*&quot;)*)(\s*\/?&gt;)/g,
    (_m, open, attrs, close) => {
      const styledAttrs = attrs.replace(
        /([a-zA-Z0-9:_-]+)(=)(&quot;[^&]*&quot;)/g,
        '<span class="hl-attr">$1</span>$2<span class="hl-str">$3</span>'
      );
      return `<span class="hl-tag">${open}</span>${styledAttrs}<span class="hl-tag">${close}</span>`;
    }
  );
}

function sanitizeSameOriginApiUrl(raw) {
  const fallback = new URL("/v1/summary", window.location.origin);
  const trimmed = String(raw || "").trim();
  if (!trimmed) return fallback;
  const candidate = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  if (candidate.startsWith("//") || candidate.startsWith("/\\")) return fallback;
  try {
    const parsed = new URL(candidate, window.location.origin);
    if (
      parsed.origin !== window.location.origin ||
      (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    ) {
      return fallback;
    }
    const p = parsed.pathname;
    if (!p.startsWith("/v1/") && p !== "/health" && p !== "/openapi.json") {
      return fallback;
    }
    parsed.hash = "";
    return parsed;
  } catch {
    return fallback;
  }
}

function buildPathWithLang(basePath, lang, supportsLang) {
  const url = sanitizeSameOriginApiUrl(basePath);
  if (supportsLang) {
    url.searchParams.set("lang", lang);
  }
  return `${url.pathname}${url.search}`;
}

async function runPlayground(customPath = null) {
  const input = document.getElementById("playgroundUrlInput");
  const output = document.getElementById("playgroundOutput");
  const statusEl = document.getElementById("pgStatusCode");
  const latencyEl = document.getElementById("pgLatency");
  const sizeEl = document.getElementById("pgPayloadSize");
  const rawLink = document.getElementById("pgRawLink");

  const safeUrl = sanitizeSameOriginApiUrl(customPath ?? input.value);
  const reqPath = `${safeUrl.pathname}${safeUrl.search}`;
  pgState.currentPath = reqPath;
  input.value = reqPath;
  // Mutate pathname & search on the same-origin anchor so protocol/origin can never be tainted
  rawLink.pathname = safeUrl.pathname;
  rawLink.search = safeUrl.search;
  rawLink.hash = "";

  statusEl.textContent = "Fetching...";
  statusEl.className = "text-zinc-400";
  const t0 = performance.now();

  try {
    const res = await fetch(reqPath);
    const text = await res.text();
    const elapsedMs = Math.round(performance.now() - t0);
    const bytes = new TextEncoder().encode(text).length;

    statusEl.textContent = `${res.status} ${res.statusText || (res.ok ? "OK" : "Error")}`;
    statusEl.className = res.ok ? "text-emerald-400" : "text-amber-400";
    latencyEl.textContent = `${elapsedMs} ms`;
    sizeEl.textContent = formatBytes(bytes);

    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("xml") || text.trim().startsWith("<?xml") || text.trim().startsWith("<alert")) {
      output.innerHTML = highlightXml(text);
    } else {
      try {
        const parsed = JSON.parse(text);
        output.innerHTML = highlightJson(parsed);
      } catch {
        output.textContent = text;
      }
    }
  } catch (err) {
    statusEl.textContent = "Network Error";
    statusEl.className = "text-red-400";
    latencyEl.textContent = "—";
    sizeEl.textContent = "—";
    output.textContent = `Request failed: ${err.message}`;
  }
}

function updatePresetButtons(activeKey) {
  document.querySelectorAll(".preset-btn").forEach((btn) => {
    const isActive = btn.dataset.preset === activeKey;
    btn.setAttribute("aria-selected", String(isActive));
    btn.className = isActive
      ? "preset-btn shrink-0 whitespace-nowrap rounded-md bg-white/[0.1] px-2 py-1 text-xs font-medium text-white transition-colors"
      : "preset-btn shrink-0 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium text-zinc-400 transition-colors hover:text-white";
  });
}

function updateLangButtons(activeLang) {
  document.querySelectorAll(".pg-lang-btn").forEach((btn) => {
    const isActive = btn.dataset.lang === activeLang;
    btn.className = isActive
      ? "pg-lang-btn rounded px-2 py-0.5 bg-white text-[#09090b] font-semibold"
      : "pg-lang-btn rounded px-2 py-0.5 text-zinc-400 hover:text-white";
  });
}

async function hydrateLiveTelemetry() {
  try {
    const summary = await fetch("/v1/summary").then((r) => r.json());

    const sources = summary.meta?.sources || {};
    const sourceEntries = Object.entries(sources);
    const totalFeeds = sourceEntries.length || 6;
    const liveFeeds = sourceEntries.filter(([, info]) => info.status === "live").length;
    const totalAlerts = summary.total_alerts ?? 0;
    const highAlerts = summary.high_severity_count ?? 0;
    const sitrepDistricts = summary.sitrep_totals?.district_count ?? 0;
    const droughtSitrepDistricts = summary.drought_sitrep_totals?.district_count ?? 0;

    document.getElementById("heroActiveAlerts").textContent = String(totalAlerts);
    document.getElementById("heroHighSeverity").textContent = String(highAlerts);
    document.getElementById("heroFeedsOnline").textContent = `${liveFeeds}/${totalFeeds}`;

    const statusLine = document.getElementById("liveStatusLine");
    const statusColor = liveFeeds === totalFeeds ? "text-emerald-400" : "text-amber-400";
    const sitrepParts = [
      sitrepDistricts > 0
        ? `${escHtml(sitrepDistricts)} regular district${sitrepDistricts === 1 ? "" : "s"}`
        : "",
      droughtSitrepDistricts > 0
        ? `${escHtml(droughtSitrepDistricts)} drought district${droughtSitrepDistricts === 1 ? "" : "s"}`
        : "",
    ].filter(Boolean);
    const sitrepNote = sitrepParts.length
      ? `<span class="mx-2 text-zinc-600">·</span><span>${sitrepParts.join(" · ")} in SitRep</span>`
      : "";
    statusLine.innerHTML =
      `<span class="${statusColor}">${escHtml(liveFeeds)}/${escHtml(totalFeeds)} official feeds live</span>` +
      `<span class="mx-2 text-zinc-600">·</span>` +
      `<span>${escHtml(totalAlerts)} active alerts</span>` +
      `<span class="mx-2 text-zinc-600">·</span>` +
      `<span>${escHtml(highAlerts)} high severity</span>` +
      sitrepNote;

    const countsBySource = {};
    if (Array.isArray(summary.by_source)) {
      for (const row of summary.by_source) {
        if (row && row.source_system) {
          const bucketKey =
            row.bulletin_type === "river_flood_warning" ||
            row.bulletin_type === "river_flood_withdrawal"
              ? "irrigation_flood"
              : row.source_system;
          countsBySource[bucketKey] =
            (countsBySource[bucketKey] || 0) + Number(row.cnt || 0);
        }
      }
    } else if (summary.by_source && typeof summary.by_source === "object") {
      Object.assign(countsBySource, summary.by_source);
    }

    const feedsGrid = document.getElementById("feedsGrid");
    feedsGrid.innerHTML = FEED_CATALOG.map((feed) => {
      const info = sources[feed.key];
      const feedStatus = info?.status || "unknown";
      const isLive = feedStatus === "live";
      const isSitrepFeed = feed.key === "dmc_sitrep";
      const count = isSitrepFeed ? sitrepDistricts : (countsBySource[feed.key] ?? 0);
      const sitrepFamilies = [
        sitrepDistricts > 0
          ? `${sitrepDistricts} regular district${sitrepDistricts === 1 ? "" : "s"}`
          : "",
        droughtSitrepDistricts > 0
          ? `${droughtSitrepDistricts} drought district${droughtSitrepDistricts === 1 ? "" : "s"}`
          : "",
      ].filter(Boolean);
      const alertLabel = isSitrepFeed
        ? (sitrepFamilies.length ? sitrepFamilies.join(" + ") : "0 districts")
        : (count === 1 ? "1 alert" : `${count} alerts`);
      const statusText = isLive ? "Live" : feedStatus === "degraded" ? "Degraded" : "Pending";
      const statusTone = isLive ? "text-emerald-400" : feedStatus === "degraded" ? "text-amber-400" : "text-zinc-500";
      const lastChecked = info?.last_checked_at ? formatSlst(info.last_checked_at) : "Awaiting check";

      return `
        <div class="flex flex-col justify-between bg-[#0e0e11] p-5 transition-colors hover:bg-[#131317]">
          <div>
            <div class="flex items-center justify-between gap-3">
              <h3 class="text-sm font-semibold text-white">${escHtml(feed.name)}</h3>
              <span class="shrink-0 font-mono text-[11px] font-medium ${statusTone}">${escHtml(statusText)}</span>
            </div>
            <p class="mt-1.5 text-xs leading-relaxed text-zinc-400">${escHtml(feed.desc)}</p>
          </div>
          <div class="mt-4 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3 font-mono text-[11px] text-zinc-500 tabular-nums">
            <span>${escHtml(feed.key)}</span>
            <span>${escHtml(alertLabel)} · ${escHtml(lastChecked)}</span>
          </div>
        </div>
      `;
    }).join("");
  } catch {
    const statusLine = document.getElementById("liveStatusLine");
    statusLine.textContent = "Sri Lanka DMC, NBRO, Meteorology & Irrigation Open Data API";
  }
}

function bindPlaygroundEvents() {
  const mobileMenuBtn = document.getElementById("mobileMenuBtn");
  const mobileMenu = document.getElementById("mobileMenu");
  if (mobileMenuBtn && mobileMenu) {
    mobileMenuBtn.addEventListener("click", () => {
      const isHidden = mobileMenu.classList.toggle("hidden");
      mobileMenuBtn.setAttribute("aria-expanded", String(!isHidden));
    });
  }

  document.querySelectorAll(".preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.preset;
      const cfg = PRESETS[key];
      if (!cfg) return;
      pgState.preset = key;
      updatePresetButtons(key);
      const nextPath = buildPathWithLang(cfg.path, pgState.lang, cfg.supportsLang);
      runPlayground(nextPath);
    });
  });

  document.querySelectorAll(".pg-lang-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      pgState.lang = btn.dataset.lang;
      updateLangButtons(pgState.lang);
      const currentInput = document.getElementById("playgroundUrlInput").value.trim() || PRESETS.point.path;
      const supportsLang = !currentInput.startsWith("/v1/places/search");
      const nextPath = buildPathWithLang(currentInput, pgState.lang, supportsLang);
      runPlayground(nextPath);
    });
  });

  document.getElementById("playgroundRunBtn").addEventListener("click", () => {
    runPlayground();
  });

  document.getElementById("playgroundUrlInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      runPlayground();
    }
  });

  document.getElementById("playgroundCopyBtn").addEventListener("click", async () => {
    const btn = document.getElementById("playgroundCopyBtn");
    const fullUrl = `${window.location.origin}${pgState.currentPath}`;
    const curlCmd = `curl -s "${fullUrl}"`;
    try {
      await navigator.clipboard.writeText(curlCmd);
      btn.textContent = "Copied!";
      setTimeout(() => {
        btn.textContent = "Copy curl";
      }, 1600);
    } catch {
      btn.textContent = "Copy failed";
      setTimeout(() => {
        btn.textContent = "Copy curl";
      }, 1600);
    }
  });

  document.querySelectorAll(".try-endpoint-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const path = btn.dataset.try;
      if (!path) return;
      updatePresetButtons("");
      const supportsLang = !path.startsWith("/v1/places/search");
      const nextPath = buildPathWithLang(path, pgState.lang, supportsLang);
      runPlayground(nextPath);
      document.getElementById("playground").scrollIntoView({ behavior: "smooth", block: "center" });
    });
  });
}

function bindScrollTopButton() {
  const btn = document.getElementById("scrollTopBtn");
  if (!btn) return;
  const toggle = () => {
    btn.classList.toggle("is-visible", window.scrollY > 280);
  };
  window.addEventListener("scroll", toggle, { passive: true });
  btn.addEventListener("click", () => {
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
  });
  toggle();
}

(function initLanding() {
  bindPlaygroundEvents();
  bindScrollTopButton();
  hydrateLiveTelemetry();
  runPlayground(pgState.currentPath);
})();
