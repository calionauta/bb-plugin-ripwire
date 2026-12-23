import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BbPluginApi, PluginCliContext, PluginCliResult } from "@get-bb/plugin-sdk";
import { bestSystemRipwire, buildBoard, inspectRipwire, renderBoard, renderMap, writeBaseline } from "./src/engine.ts";

const PINNED_RIPWIRE = "0.7.3";
const MIN_RIPWIRE = "0.7.2";

function ok(stdout: string): PluginCliResult {
  return { exitCode: 0, stdout, stderr: "" };
}
function fail(stderr: string, exitCode = 1): PluginCliResult {
  return { exitCode, stdout: "", stderr };
}

function parseFlags(args: string[], valued: Set<string>, booleans: Set<string>): { pos: string[]; vals: Record<string, string>; flags: Set<string> } {
  const pos: string[] = [];
  const vals: Record<string, string> = {};
  const flags = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    let a = args[i];
    if (a === "--") {
      pos.push(...args.slice(i + 1));
      break;
    }
    if (a === "-o") a = "--out";
    if (a.startsWith("--") && a.includes("=")) {
      const [k, ...rest] = a.split("=");
      if (valued.has(k)) {
        vals[k] = rest.join("=");
        continue;
      }
    }
    if (booleans.has(a)) {
      flags.add(a);
      continue;
    }
    if (valued.has(a)) {
      const v = args[i + 1];
      if (v === undefined) throw new Error(`${a} needs a value`);
      vals[a] = v;
      i++;
      continue;
    }
    if (a.startsWith("-") && a !== "-") throw new Error(`unknown option ${a}`);
    pos.push(a);
  }
  return { pos, vals, flags };
}

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("ripwire-board loaded");
  const dataDir = bb.storage.experimental_directory();
  const cachedBinary = (version = PINNED_RIPWIRE) => path.join(dataDir, "bin", `ripwire-${version}`);

  function resolveBin(explicit?: string): string | undefined {
    if (explicit) return explicit;
    if (process.env.RIPWIRE_BIN) return process.env.RIPWIRE_BIN;
    const cached = cachedBinary();
    if (existsSync(cached)) return cached;
    return bestSystemRipwire() || undefined;
  }

  function binaryInfo(explicit?: string): { path: string | null; version: string | null; supportsGraph: boolean; supportsBaseline: boolean; supportsHtml: boolean; source: string } {
    let bin: string | null = null;
    let source = "missing";
    if (explicit) {
      bin = existsSync(explicit) ? explicit : null;
      source = "flag";
    } else if (process.env.RIPWIRE_BIN) {
      bin = existsSync(process.env.RIPWIRE_BIN) ? process.env.RIPWIRE_BIN : null;
      source = "env";
    } else if (existsSync(cachedBinary())) {
      bin = cachedBinary();
      source = "cached";
    } else {
      bin = bestSystemRipwire();
      source = bin ? "system" : "missing";
    }
    if (!bin) return { path: null, version: null, supportsGraph: false, supportsBaseline: false, supportsHtml: false, source };
    const info = inspectRipwire(bin);
    return { ...info, source };
  }

  async function downloadChecked(url: string, timeoutMs = 120_000): Promise<Buffer> {
    const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) throw new Error(`GET ${url} -> HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  }

  async function installRipwire(version: string, force: boolean): Promise<string> {
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`invalid version ${version} (expected X.Y.Z)`);
    const plat = process.platform === "darwin" ? "macos" : process.platform === "linux" ? "linux" : process.platform;
    const arch = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "x64" : process.arch;
    if (!(plat === "linux" && (arch === "x64" || arch === "arm64")) && !(plat === "macos" && arch === "arm64")) {
      throw new Error(`no pinned binary asset for ${plat}-${arch}; supported: linux-x64, linux-arm64, macos-arm64`);
    }
    const dest = cachedBinary(version);
    if (existsSync(dest) && !force) return dest;
    const asset = `ripwire-${version}-${plat}-${arch}.tar.gz`;
    const base = `https://github.com/redhat-et/ripwire/releases/download/v${version}/${asset}`;
    const [archive, shaText] = await Promise.all([
      downloadChecked(base),
      downloadChecked(`${base}.sha256`, 30_000).then((b) => b.toString("utf8")),
    ]);
    const expected = (shaText.match(/[0-9a-fA-F]{64}/) || [""])[0].toLowerCase();
    if (!expected) throw new Error(`no sha256 found at ${base}.sha256`);
    const actual = createHash("sha256").update(archive).digest("hex");
    if (actual !== expected) throw new Error(`sha256 mismatch for ${asset}: got ${actual}, expected ${expected}`);
    const tmp = mkdtempSync(path.join(tmpdir(), "ripwire-install-"));
    try {
      const tgz = path.join(tmp, asset);
      writeFileSync(tgz, archive);
      const tar = spawnSync("tar", ["-xzf", tgz, "-C", tmp], { encoding: "utf8", timeout: 60_000 });
      if (tar.error || tar.status !== 0) throw new Error(`tar failed: ${tar.error?.message || tar.stderr || "unknown"}`);
      const findBin = (dir: string, depth: number): string | null => {
        if (depth < 0) return null;
        for (const name of readdirSync(dir)) {
          const p = path.join(dir, name);
          let st;
          try {
            st = statSync(p);
          } catch {
            continue;
          }
          if (st.isFile() && name === "ripwire") return p;
          if (st.isDirectory() && name !== "bin" && name !== "lib") {
            const hit = findBin(p, depth - 1);
            if (hit) return hit;
          }
        }
        return null;
      };
      const found = findBin(tmp, 3);
      if (!found) throw new Error(`no ripwire binary inside ${asset}`);
      chmodSync(found, 0o755);
      const gotVersion = inspectRipwire(found).version;
      if (gotVersion !== version) throw new Error(`downloaded binary reports ${gotVersion || "unknown"}, expected ${version}`);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, readFileSync(found));
      chmodSync(dest, 0o755);
      return dest;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  const usage = [
    "Usage:",
    "  bb ripwire board [root] [--rules FILE] [--out FILE] [--no-lint] [--json]",
    "                     [--lint-select LIST] [--lint-ignore LIST] [--lint-rules DIR] [--bin FILE]",
    "  bb ripwire baseline [root] --rules FILE [--update] [--bin FILE]",
    "  bb ripwire install [--version X.Y.Z] [--force]",
    "  bb ripwire doctor [--json] [--bin FILE]",
  ].join("\n");

  bb.cli.register({
    name: "ripwire",
    summary: "Architecture board and call-graph map from ripwire evidence",
    commands: [
      { name: "board", summary: "Scan a repo and write a self-contained HTML board", usage: "bb ripwire board [root] [--rules FILE] [--out FILE] [--no-lint]" },
      { name: "baseline", summary: "Write or update .ripwire_arch_baseline (explicit action)", usage: "bb ripwire baseline [root] --rules FILE [--update]" },
      { name: "install", summary: "Download, verify and cache a pinned ripwire release", usage: "bb ripwire install [--version X.Y.Z] [--force]" },
      { name: "doctor", summary: "Show ripwire path, version and dump-graph support", usage: "bb ripwire doctor [--json] [--bin FILE]" },
    ],
    rendersHelp: false,
    async run(argv: string[], ctx: PluginCliContext): Promise<PluginCliResult> {
      const [command, ...rest] = argv;
      if (!command || command === "help" || command === "--help" || command === "-h") return ok(usage);
      const cwd = ctx.cwd || process.cwd();
      if (rest.includes("--help") || rest.includes("-h")) return ok(usage);
      try {
        if (command === "board") {
          const { pos, vals, flags } = parseFlags(rest, new Set(["--rules", "--out", "--lint-select", "--lint-ignore", "--lint-rules", "--bin"]), new Set(["--no-lint", "--json"]));
          if (pos.length > 1) return fail("board takes at most one root path\n" + usage);
          const root = path.resolve(cwd, pos[0] || ".");
          if (!existsSync(root) || !statSync(root).isDirectory()) return fail(`not a directory: ${root}`);
          const rulesAbs = vals["--rules"] ? path.resolve(cwd, vals["--rules"]) : undefined;
          const outAbs = path.resolve(cwd, vals["--out"] || `ripwire-board-${path.basename(root)}.html`);
          const lintArgs: string[] = [];
          for (const flag of ["--lint-select", "--lint-ignore", "--lint-rules"]) {
            if (!vals[flag]) continue;
            const v = flag === "--lint-rules" ? path.resolve(cwd, vals[flag]!) : vals[flag]!;
            lintArgs.push(`${flag}=${v}`);
          }
          const model = buildBoard(root, {
            rules: rulesAbs,
            lint: !flags.has("--no-lint"),
            lintArgs,
            bin: resolveBin(vals["--bin"] ? path.resolve(cwd, vals["--bin"]!) : undefined),
          });
          const html = renderBoard(model);
          mkdirSync(path.dirname(outAbs), { recursive: true });
          writeFileSync(outAbs, html);
          const tot = model.totals;
          const summary = {
            out: outAbs,
            root,
            name: model.name,
            bytes: Buffer.byteLength(html),
            totals: tot,
            graphEdges: model.meta.graph.usedEdges ?? 0,
            graphSource: model.meta.graph.source,
            goMethod: model.meta.go.method,
            warnings: model.meta.warnings || [],
          };
          if (flags.has("--json")) return ok(JSON.stringify(summary));
          const lines = [
            `wrote ${outAbs} — ${tot.files} files (${tot.codeFiles} code), score ${tot.score == null ? "n/a" : tot.score + "%"}, ${tot.errors} errors, ${tot.warnings} warnings, ${tot.exceptions} exceptions (${Math.max(1, Math.round(summary.bytes / 1024))} KB)`,
          ];
          for (const w of summary.warnings) lines.push(`note: ${w}`);
          return ok(lines.join("\n"));
        }
        if (command === "baseline") {
          const { pos, vals, flags } = parseFlags(rest, new Set(["--rules", "--bin"]), new Set(["--update"]));
          if (pos.length > 1) return fail("baseline takes at most one root path\n" + usage);
          if (!vals["--rules"]) return fail("baseline requires --rules FILE");
          const root = path.resolve(cwd, pos[0] || ".");
          const file = writeBaseline(root, path.resolve(cwd, vals["--rules"]), flags.has("--update"), resolveBin(vals["--bin"] ? path.resolve(cwd, vals["--bin"]!) : undefined));
          return ok(`baseline ${flags.has("--update") ? "updated" : "written"}: ${file}`);
        }
        if (command === "install") {
          const { pos, vals, flags } = parseFlags(rest, new Set(["--version"]), new Set(["--force"]));
          if (pos.length) return fail("install takes no positional arguments");
          const version = vals["--version"] || PINNED_RIPWIRE;
          const dest = await installRipwire(version, flags.has("--force"));
          return ok(`installed ripwire ${version} -> ${dest} (sha256 verified)`);
        }
        if (command === "doctor") {
          const { vals, flags, pos } = parseFlags(rest, new Set(["--bin"]), new Set(["--json"]));
          if (pos.length) return fail("doctor takes no positional arguments");
          const info = binaryInfo(vals["--bin"] ? path.resolve(cwd, vals["--bin"]) : undefined);
          const report = {
            ...info,
            minVersion: MIN_RIPWIRE,
            pinnedVersion: PINNED_RIPWIRE,
            cachedPath: cachedBinary(),
            node: process.version,
            platform: `${process.platform}-${process.arch}`,
            dataDir,
          };
          if (flags.has("--json")) return ok(JSON.stringify(report));
          const lines = [
            `ripwire: ${info.path || "not found"} (${info.source})`,
            `version: ${info.version || "unknown"} (minimum ${MIN_RIPWIRE}${info.supportsGraph ? ", --dump-graph supported" : ", --dump-graph NOT supported"}${info.supportsBaseline ? ", --baseline supported" : ", --baseline NOT supported"}${info.supportsHtml ? ", --html supported" : ", --html NOT supported"})`,
            `node: ${report.node} on ${report.platform}`,
            `cache: ${report.cachedPath}`,
          ];
          if (!info.path) lines.push("next: run `bb ripwire install` (or install ripwire manually / set RIPWIRE_BIN)");
          else if (!info.supportsGraph) lines.push("next: run `bb ripwire install` to get a supported release");
          return ok(lines.join("\n"));
        }
        return fail(`unknown command ${command}\n${usage}`);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  });

  // ---------------------------------------------------------------- sidebar UI

  const RULES_FILES = [".ripwire.rules", "ripwire.rules", "ripwire.arch.rules", ".ripwire/arch.rules"];
  type LocalProject = { id: string; name: string; root: string; rules: string | null };
  type SourceLike = { hostId?: string | null; path?: string | null; isDefault?: boolean };
  type ProjectLike = { id?: string; name?: string; sources?: SourceLike[] };

  function localSource(project: ProjectLike, primaryHostId: string | null): SourceLike | null {
    const sources = (project.sources ?? []).filter((s) => typeof s.path === "string" && s.path !== "");
    let candidates = sources;
    if (primaryHostId) {
      const matching = sources.filter((s) => s.hostId === primaryHostId);
      if (matching.length) candidates = matching;
    }
    if (!primaryHostId || !candidates.length) {
      const existing = sources.filter((s) => existsSync(path.resolve(s.path!)));
      if (existing.length) candidates = existing;
    }
    const usable = candidates.filter((s) => {
      try {
        return statSync(path.resolve(s.path!)).isDirectory();
      } catch {
        return false;
      }
    });
    return usable.find((s) => s.isDefault) ?? usable[0] ?? null;
  }

  function detectRules(root: string): string | null {
    for (const rel of RULES_FILES) {
      try {
        if (statSync(path.join(root, rel)).isFile()) return rel;
      } catch {}
    }
    return null;
  }

  async function listLocalProjects(): Promise<LocalProject[]> {
    const cfg = await bb.sdk.system.config();
    const primary = cfg.primaryHostId ?? null;
    const projects = (await bb.sdk.projects.list({ includePersonal: false })) as ProjectLike[];
    const out: LocalProject[] = [];
    for (const project of projects) {
      if (!project.id || !project.name) continue;
      const source = localSource(project, primary);
      if (!source?.path) continue;
      const root = path.resolve(source.path);
      out.push({ id: project.id, name: project.name, root, rules: detectRules(root) });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  async function resolveProject(projectId: string): Promise<LocalProject> {
    const cfg = await bb.sdk.system.config();
    const project = (await bb.sdk.projects.get({ projectId })) as ProjectLike;
    const source = localSource(project, cfg.primaryHostId ?? null);
    if (!source?.path) throw new Error("This project has no source folder on the BB server machine.");
    const root = path.resolve(source.path);
    return { id: projectId, name: project.name ?? projectId, root, rules: detectRules(root) };
  }

  function gitHead(root: string): string {
    const r = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 5_000 });
    return r.status === 0 ? (r.stdout || "").trim() || "nogit" : "nogit";
  }

  function artifactStamp(root: string, rules: string | null, bin: string | undefined): string {
    let rulesStamp = "no-rules";
    if (rules) {
      try {
        const st = statSync(path.join(root, rules));
        rulesStamp = `${rules}:${st.size}:${Math.trunc(st.mtimeMs)}`;
      } catch {}
    }
    let binStamp = "auto";
    if (bin) {
      try {
        const st = statSync(bin);
        binStamp = `${bin}:${st.size}:${Math.trunc(st.mtimeMs)}`;
      } catch {
        binStamp = bin;
      }
    }
    return `${gitHead(root)}|${rulesStamp}|${binStamp}`;
  }

  type Artifact = { stamp: string; html: string; bytes: number; generatedAt: number; refreshToken: string };
  const artifactCache = new Map<string, Artifact>();

  async function getArtifact(kind: "board" | "map", projectId: string, refreshToken: string): Promise<Artifact> {
    const project = await resolveProject(projectId);
    const bin = resolveBin();
    const stamp = artifactStamp(project.root, project.rules, bin);
    const key = `${projectId}:${kind}`;
    const cached = artifactCache.get(key);
    const force = refreshToken !== "" && refreshToken !== cached?.refreshToken;
    if (cached && !force && cached.stamp === stamp) return cached;
    let html: string;
    if (kind === "board") {
      const model = buildBoard(project.root, {
        rules: project.rules ? path.join(project.root, project.rules) : undefined,
        bin,
      });
      html = renderBoard(model);
    } else {
      const info = bin ? inspectRipwire(bin) : null;
      if (info && !info.supportsHtml) throw new Error("Installed ripwire does not support --html. Upgrade with `bb ripwire install`.");
      html = renderMap(project.root, { bin });
    }
    const entry: Artifact = {
      stamp,
      html,
      bytes: Buffer.byteLength(html),
      generatedAt: Date.now(),
      refreshToken: refreshToken || cached?.refreshToken || "",
    };
    artifactCache.delete(key);
    artifactCache.set(key, entry);
    while (artifactCache.size > 12) {
      const oldest = artifactCache.keys().next().value;
      if (oldest === undefined) break;
      artifactCache.delete(oldest);
    }
    return entry;
  }

  function htmlResponse(html: string, status = 200): Response {
    return new Response(html, {
      status,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  function escapeHtml(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function errorPage(title: string, message: string): string {
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:light dark;--bg:#f7f7f8;--fg:#18181b;--mut:#52525b;--card:#fff;--line:#d4d4d8;--err:#b91c1c}
@media(prefers-color-scheme:dark){:root{--bg:#111214;--fg:#e4e4e7;--mut:#a1a1aa;--card:#18181b;--line:#3f3f46;--err:#fca5a5}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:13px/1.5 system-ui,sans-serif;padding:24px}
main{max-width:560px;border:1px solid var(--line);background:var(--card);border-radius:12px;padding:20px 22px}h1{margin:0 0 8px;font-size:15px}p{margin:0;color:var(--mut);white-space:pre-wrap;word-break:break-word}strong{color:var(--err)}
</style></head><body><main><h1>${escapeHtml(title)}</h1><p><strong>Could not render this view.</strong>

${escapeHtml(message)}</p></main></body></html>`;
  }

  function queryFrom(url: string): URLSearchParams {
    try {
      return new URL(url).searchParams;
    } catch {
      return new URLSearchParams();
    }
  }

  bb.http.route("GET", "/projects", async () => {
    try {
      const projects = await listLocalProjects();
      const info = binaryInfo();
      return new Response(JSON.stringify({ projects, ripwire: info }), {
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return new Response(JSON.stringify({ error: message }), {
        status: 500,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
  });

  for (const kind of ["board", "map"] as const) {
    bb.http.route("GET", `/${kind}`, async (c) => {
      const query = queryFrom(c.req.url);
      const projectId = (query.get("projectId") ?? "").trim();
      if (!projectId) return htmlResponse(errorPage(kind === "board" ? "Board unavailable" : "Map unavailable", "Missing projectId query parameter."), 400);
      try {
        const artifact = await getArtifact(kind, projectId, query.get("refresh") ?? "");
        return htmlResponse(artifact.html);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return htmlResponse(errorPage(kind === "board" ? "Board unavailable" : "Map unavailable", message), 500);
      }
    });
  }

  bb.onDispose(() => bb.log.info("disposed"));
}

