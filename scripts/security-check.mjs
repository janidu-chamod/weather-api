import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const errors = [];

function fail(msg) {
  errors.push(msg);
}

// 1. Verify exact pinned versions in package.json (no ^, ~, *, git+, URLs, etc.)
const pkgPath = path.join(ROOT, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
const EXACT_SEMVER_RE = /^\d+\.\d+\.\d+$/;

for (const section of ["dependencies", "devDependencies"]) {
  const deps = pkg[section] || {};
  for (const [name, version] of Object.entries(deps)) {
    if (typeof version !== "string" || !EXACT_SEMVER_RE.test(version)) {
      fail(`package.json ${section}.${name} must be an exact pinned version (got "${version}")`);
    }
  }
}

// 1b. Verify overrides (security pins for transitive deps) are exact too
for (const [name, version] of Object.entries(pkg.overrides || {})) {
  if (typeof version === "string" && !EXACT_SEMVER_RE.test(version)) {
    fail(`package.json overrides.${name} must be an exact pinned version (got "${version}")`);
  }
}

// 2. Verify .npmrc pins versions, disables auto-updates/scripts, and enforces cooldown
const npmrcPath = path.join(ROOT, ".npmrc");
if (!fs.existsSync(npmrcPath)) {
  fail("Missing .npmrc with ignore-scripts=true, save-exact=true and package-lock=true");
} else {
  const npmrc = fs.readFileSync(npmrcPath, "utf8");
  if (!/^ignore-scripts\s*=\s*true\b/m.test(npmrc)) {
    fail(".npmrc must set ignore-scripts=true to prevent third-party install script execution");
  }
  if (!/^save-exact\s*=\s*true\b/m.test(npmrc)) {
    fail(".npmrc must set save-exact=true to prevent floating dependency ranges");
  }
  if (!/^package-lock\s*=\s*true\b/m.test(npmrc)) {
    fail(".npmrc must set package-lock=true so installs resolve from package-lock.json");
  }
  if (/^save-prefix\s*=\s*[\^~]/m.test(npmrc)) {
    fail(".npmrc save-prefix must be empty (no ^ or ~ ranges)");
  }
  // npm's min-release-age is expressed in days (npm >= 11.10).
  const cooldown = npmrc.match(/^min-release-age\s*=\s*(\d+)\s*$/m);
  if (!cooldown || Number(cooldown[1]) < 1) {
    fail(".npmrc must set min-release-age to at least 1 (day) to avoid fresh compromised releases");
  }
}

// 3. Verify package-lock.json integrity, sync with package.json, and trusted npmjs registry
const lockPath = path.join(ROOT, "package-lock.json");
if (!fs.existsSync(lockPath)) {
  fail("Missing package-lock.json");
} else {
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  const packages = lock.packages || {};
  const rootEntry = packages[""] || {};

  if (lock.lockfileVersion !== 3) {
    fail(`package-lock.json must use lockfileVersion 3 (got ${lock.lockfileVersion})`);
  }

  for (const section of ["dependencies", "devDependencies"]) {
    const pkgDeps = pkg[section] || {};
    const lockDeps = rootEntry[section] || {};
    for (const [name, version] of Object.entries(pkgDeps)) {
      if (lockDeps[name] !== version) {
        fail(
          `package-lock.json root ${section}.${name} ("${lockDeps[name]}") is out of sync with package.json ("${version}")`
        );
      }
      const lockedPkg = packages[`node_modules/${name}`];
      if (!lockedPkg || lockedPkg.version !== version) {
        fail(
          `package-lock.json node_modules/${name} version ("${lockedPkg?.version}") does not match package.json ("${version}")`
        );
      }
    }
  }

  for (const [overrideName, overrideVersion] of Object.entries(pkg.overrides || {})) {
    if (typeof overrideVersion !== "string") continue;
    const matchingKeys = Object.keys(packages).filter(
      (k) => k === `node_modules/${overrideName}` || k.endsWith(`/node_modules/${overrideName}`)
    );
    if (matchingKeys.length === 0) {
      fail(
        `package-lock.json is missing overridden package "${overrideName}" (expected "${overrideVersion}")`
      );
      continue;
    }
    for (const k of matchingKeys) {
      if (packages[k]?.version !== overrideVersion) {
        fail(
          `package-lock.json ${k} version ("${packages[k]?.version}") does not match package.json overrides.${overrideName} ("${overrideVersion}")`
        );
      }
    }
  }

  for (const [pkgKey, entry] of Object.entries(packages)) {
    if (!pkgKey || !entry || typeof entry !== "object") continue;
    if (entry.link) {
      fail(`package-lock.json contains local symlink package "${pkgKey}"`);
    }
    if (entry.resolved) {
      if (!entry.resolved.startsWith("https://registry.npmjs.org/")) {
        fail(`package-lock.json package "${pkgKey}" resolves from untrusted URL: ${entry.resolved}`);
      }
      if (!entry.integrity || !/^sha(512|256)-/.test(entry.integrity)) {
        fail(`package-lock.json package "${pkgKey}" is missing a strong SHA integrity hash`);
      }
    }
  }
}

// 4. Verify GitHub Actions workflows enforce least privilege, persist-credentials: false, --ignore-scripts, and timeouts
const workflowsDir = path.join(ROOT, ".github", "workflows");
const workflowFiles = fs.existsSync(workflowsDir)
  ? fs.readdirSync(workflowsDir).filter((f) => /\.ya?ml$/i.test(f))
  : [];
if (workflowFiles.length === 0) {
  fail(
    "No GitHub Actions workflows found under .github/workflows - cannot verify action SHA pinning or token hygiene (is a .vercelignore/.dockerignore rule excluding them?)"
  );
}
if (workflowFiles.length > 0) {
  for (const file of workflowFiles) {
    const full = path.join(workflowsDir, file);
    const rel = path.relative(ROOT, full);
    const text = fs.readFileSync(full, "utf8");

    if (!/^permissions:\s*$/m.test(text) && !/^\s+permissions:\s*$/m.test(text)) {
      fail(`${rel}: missing explicit permissions block`);
    }
    if (/write-all|contents:\s*write/i.test(text)) {
      fail(`${rel}: grants excessive write permissions`);
    }
    if (/uses:\s*actions\/checkout@/.test(text) && !/persist-credentials:\s*false/.test(text)) {
      fail(`${rel}: actions/checkout must set persist-credentials: false so GITHUB_TOKEN is not persisted on disk`);
    }
    // Tags and branches are mutable; pin every third-party action to an immutable commit SHA.
    for (const line of text.split("\n")) {
      const match = line.match(/^\s*-?\s*uses:\s*([^\s#]+)/);
      if (!match) continue;
      const ref = match[1];
      if (ref.startsWith("./") || ref.startsWith("docker://")) continue;
      const at = ref.lastIndexOf("@");
      const sha = at === -1 ? "" : ref.slice(at + 1);
      if (!/^[0-9a-f]{40}$/.test(sha)) {
        fail(`${rel}: action "${ref}" must be pinned to a full 40-character commit SHA`);
      }
    }
    if (/npm\s+install\b/.test(text)) {
      fail(`${rel}: use "npm ci --ignore-scripts" instead of "npm install"`);
    }
    if (/npm\s+ci\b/.test(text) && !/--ignore-scripts/.test(text)) {
      fail(`${rel}: npm ci must include --ignore-scripts`);
    }
    if (/\bnpx\b/.test(text)) {
      fail(`${rel}: avoid npx in workflows; execute local ./node_modules/.bin/<tool> instead`);
    }
    if (!/timeout-minutes:\s*\d+/.test(text)) {
      fail(`${rel}: jobs should specify timeout-minutes`);
    }
  }
}

// 5. Scan tracked source/config files for accidentally committed secrets or tokens
const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "public_vercel",
  "data",
  ".playwright-cli",
  ".aistudio",
  "public",
  "coverage",
]);
const SKIP_FILES = new Set(["package-lock.json", "security-check.mjs"]);
const TEXT_EXT_RE = /\.(ts|tsx|js|mjs|cjs|json|yml|yaml|md|html|css|sh|env|example|txt)$/i;

const SECRET_PATTERNS = [
  { label: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { label: "OpenRouter API key", re: /\bsk-or-v1-[0-9a-f]{32,}\b/ },
  { label: "Groq API key", re: /\bgsk_[0-9A-Za-z]{30,}\b/ },
  { label: "GitHub personal access token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[0-9A-Za-z]{30,}\b/ },
  { label: "GitHub fine-grained PAT", re: /\bgithub_pat_[0-9A-Za-z_]{30,}\b/ },
  { label: "Private key block", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { label: "Embedded JWT token", re: /\beyJhbGciOi[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\b/ },
  { label: "Embedded database credentials", re: /\blibsql:\/\/[^/\s:@]+:[^/\s@]+@/i },
];

function walkAndScan(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkAndScan(full);
    } else if (entry.isFile()) {
      if (SKIP_FILES.has(entry.name)) continue;
      if (entry.name === ".env" || (entry.name.startsWith(".env.") && entry.name !== ".env.example")) continue;
      if (!TEXT_EXT_RE.test(entry.name) && entry.name !== ".npmrc" && entry.name !== "Dockerfile") continue;
      const content = fs.readFileSync(full, "utf8");
      const rel = path.relative(ROOT, full);
      for (const { label, re } of SECRET_PATTERNS) {
        if (re.test(content)) {
          fail(`${rel}: possible hardcoded ${label} detected`);
        }
      }
    }
  }
}

walkAndScan(ROOT);

// 6. The static Vercel pages (/ and /map) are served by the CDN, not Express, so their
// security headers live in vercel.json. Keep that copy in lockstep with APP_PAGE_CSP.
const vercelConfigPath = path.join(ROOT, "vercel.json");
const appSourcePath = path.join(ROOT, "src", "app.ts");
if (fs.existsSync(vercelConfigPath) && fs.existsSync(appSourcePath)) {
  const appSource = fs.readFileSync(appSourcePath, "utf8");
  const cspAssignment = appSource.match(
    /const APP_PAGE_CSP\s*=\s*([\s\S]*?);\s*\n\s*\n\s*function docsCsp/
  );
  const expectedCsp = cspAssignment
    ? [...cspAssignment[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]).join("")
    : null;

  if (!expectedCsp) {
    fail("src/app.ts: could not extract APP_PAGE_CSP to compare it with vercel.json");
  } else {
    const vercelConfig = JSON.parse(fs.readFileSync(vercelConfigPath, "utf8"));
    const pageRules = (vercelConfig.headers || []).filter((rule) => rule.source === "/" || rule.source === "/map");
    if (pageRules.length !== 2) {
      fail(`vercel.json: expected security header rules for both "/" and "/map" (found ${pageRules.length})`);
    }
    for (const rule of pageRules) {
      const headers = new Map((rule.headers || []).map((h) => [String(h.key).toLowerCase(), h.value]));
      const csp = headers.get("content-security-policy");
      if (!csp) {
        fail(`vercel.json: header rule for "${rule.source}" is missing Content-Security-Policy`);
      } else if (csp !== expectedCsp) {
        fail(
          `vercel.json: Content-Security-Policy for "${rule.source}" has drifted from APP_PAGE_CSP in src/app.ts`
        );
      }
      for (const key of [
        "x-content-type-options",
        "referrer-policy",
        "x-frame-options",
        "permissions-policy",
        "cross-origin-opener-policy",
      ]) {
        if (!headers.has(key)) {
          fail(`vercel.json: header rule for "${rule.source}" is missing ${key}`);
        }
      }
    }

    // Static assets also bypass Express, so their nosniff and long-lived edge TTL
    // can only come from vercel.json.
    const staticRule = (vercelConfig.headers || []).find((rule) => rule.source === "/static/(.*)");
    if (!staticRule) {
      fail('vercel.json: missing header rule for "/static/(.*)"');
    } else {
      const headers = new Map((staticRule.headers || []).map((h) => [String(h.key).toLowerCase(), h.value]));
      if (headers.get("x-content-type-options") !== "nosniff") {
        fail('vercel.json: "/static/(.*)" must send X-Content-Type-Options: nosniff');
      }
      const sMaxAge = Number.parseInt(
        String(headers.get("cache-control") || "").match(/s-maxage=(\d+)/)?.[1] ?? "",
        10
      );
      if (!Number.isFinite(sMaxAge) || sMaxAge < 3600) {
        fail('vercel.json: "/static/(.*)" must be edge-cached for at least one hour (s-maxage >= 3600)');
      }
    }

    const installCmd = String(vercelConfig.installCommand || "");
    if (!/\bnpm\s+ci\b/.test(installCmd) || !installCmd.includes("--ignore-scripts")) {
      fail('vercel.json: installCommand must use "npm ci" with "--ignore-scripts"');
    }
    if (installCmd.length > 256) {
      fail(`vercel.json: installCommand exceeds Vercel's 256-character limit (${installCmd.length})`);
    }
    const buildCmd = String(vercelConfig.buildCommand || "");
    if (!buildCmd.includes("npm run security:check")) {
      fail('vercel.json: buildCommand must run "npm run security:check"');
    }
    if (buildCmd.length > 256) {
      fail(`vercel.json: buildCommand exceeds Vercel's 256-character limit (${buildCmd.length})`);
    }
    if (/\bcp\s+-r\s+frontend\s+public_vercel\/static\b/.test(buildCmd)) {
      fail(
        "vercel.json: buildCommand must copy only runtime static assets to public_vercel/static (never HTML files or dotfiles)"
      );
    }
  }
}

// 7. Verify Dockerfile enforces --ignore-scripts, copies .npmrc, and drops root privileges
const dockerfilePath = path.join(ROOT, "Dockerfile");
if (fs.existsSync(dockerfilePath)) {
  const dockerfile = fs.readFileSync(dockerfilePath, "utf8");
  if (!/^COPY\b[^\n]*\.npmrc\b/m.test(dockerfile)) {
    fail("Dockerfile: copy .npmrc before running npm ci so supply-chain guardrails apply in image builds");
  }
  if (/\bnpm\s+install\b/.test(dockerfile)) {
    fail('Dockerfile: use "npm ci --ignore-scripts" instead of "npm install"');
  }
  if (/\bnpm\s+ci\b/.test(dockerfile) && !/npm\s+ci\b[^\n]*--ignore-scripts/.test(dockerfile)) {
    fail("Dockerfile: npm ci must include --ignore-scripts");
  }
  const userMatches = [...dockerfile.matchAll(/^USER\s+([^\s#]+)/gm)];
  const finalUser = userMatches.length ? userMatches[userMatches.length - 1][1].toLowerCase() : "root";
  if (finalUser === "root" || finalUser === "0" || finalUser.startsWith("0:")) {
    fail("Dockerfile: run the container as a non-root user (e.g. USER node)");
  }
  const fromImages = [...dockerfile.matchAll(/^FROM\s+(\S+)/gim)].map((m) => m[1]);
  if (!fromImages.length) {
    fail("Dockerfile: expected at least one FROM instruction");
  }
  for (const image of fromImages) {
    if (!/@sha256:[a-f0-9]{64}$/i.test(image)) {
      fail(`Dockerfile: base image "${image}" must be pinned by digest (name@sha256:...)`);
    }
  }
}

if (errors.length > 0) {
  console.error("Security check failed:");
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  "Security check passed: exact pins (deps + overrides), .npmrc hardening (lockfile, no scripts, release cooldown), lockfile integrity & override sync, workflow token hygiene, action SHA pinning, Dockerfile hardening, vercel.json page CSP parity, static asset headers, and secret scan all OK."
);
