import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

// `tsx --test tests/*.test.ts` exits 0 and reports "0 tests" when the glob matches
// nothing - which silently turns the test gate green (e.g. when a deployment
// context excludes tests/). Refuse to report success unless tests actually ran.
const testsDir = path.join(process.cwd(), "tests");

let testFiles = [];
try {
  testFiles = fs
    .readdirSync(testsDir)
    .filter((name) => name.endsWith(".test.ts"))
    .sort();
} catch {
  testFiles = [];
}

if (testFiles.length === 0) {
  console.error(
    `test: no *.test.ts files found in ${testsDir} - refusing to report a green run with zero tests`
  );
  process.exit(1);
}

const isWindows = process.platform === "win32";
const tsx = path.join("node_modules", ".bin", isWindows ? "tsx.cmd" : "tsx");
const result = spawnSync(tsx, ["--test", ...testFiles.map((name) => path.join("tests", name))], {
  stdio: "inherit",
  shell: isWindows,
});

if (result.error) {
  console.error(`test: failed to start tsx: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 1);
