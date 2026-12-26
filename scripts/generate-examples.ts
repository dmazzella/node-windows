import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";

interface ExampleSpec {
  readonly id: string;
  readonly winapp?: boolean;
}

const EXAMPLES: readonly ExampleSpec[] = [
  // ── Win32 (Windows.Win32.winmd) ──────────────────────────────────────
  { id: "win32/system-info" },
  { id: "win32/direct2d-wic" },
  { id: "win32/uiautomation" },

  // ── WinRT (C:\Windows\System32\WinMetadata) ──────────────────────────
  { id: "winrt/windows-hello" },
  { id: "winrt/ocr-image" },
  { id: "winrt/toast-notification" },
  { id: "winrt/bluetooth-scan" },

  // ── WinUI 3 (Windows App SDK, --winapp) ──────────────────────────────
  { id: "winui3/hello", winapp: true },
  { id: "winui3/async", winapp: true },
  { id: "winui3/gallery", winapp: true },
];

const filters = process.argv.slice(2).map((arg) => arg.replace(/\\/g, "/").replace(/\/+$/, ""));
const selected = filters.length === 0 ? EXAMPLES : EXAMPLES.filter((ex) => filters.some((f) => ex.id === f || ex.id.startsWith(`${f}/`)));

if (selected.length === 0) {
  console.error(`No examples matched: ${filters.join(", ")}`);
  console.error(`Available: ${EXAMPLES.map((e) => e.id).join(", ")}`);
  process.exit(1);
}

const root = resolve(import.meta.dirname, "..");
const cliPath = join(root, "dist", "cli", "index.js");

for (const ex of selected) {
  const exampleDir = join(root, "examples", ...ex.id.split("/"));
  const outDir = join(exampleDir, "generated");
  rmSync(outDir, { recursive: true, force: true });

  const args = [cliPath, "generate", "--scan", exampleDir, "--out", outDir];
  if (ex.winapp) args.push("--winapp");

  console.log(`\n==> Scanning & generating examples/${ex.id}/generated`);
  const res = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}
