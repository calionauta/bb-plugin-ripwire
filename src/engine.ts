import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export type Dict = Record<string, any>;
export type EdgePair = [string, string];

const TS_EXT = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const CODE_EXT = new Set([
  ...TS_EXT, ".py", ".pyi", ".go", ".rs", ".java", ".kt", ".kts", ".cs",
  ".c", ".h", ".cc", ".ccx", ".cpp", ".cxx", ".hpp", ".hh", ".rb", ".php",
  ".swift", ".sh", ".bash", ".zsh", ".lua", ".ex", ".exs", ".dart", ".gd",
  ".clj", ".cljs", ".cljc", ".scala", ".zig", ".smali",
]);
const UNPLACED = "(unplaced)";

// ---------------------------------------------------------------- ripwire exec

export function which(cmd: string): string | null {
  if (cmd.includes("/")) return existsSync(cmd) ? cmd : null;
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, cmd);
    try {
      if (statSync(p).isFile()) return p;
    } catch {}
  }
  return null;
}

export function versionAtLeast(got: string, min: string): boolean {
  const a = got.split(".").map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) > (b[i] || 0)) return true;
    if ((a[i] || 0) < (b[i] || 0)) return false;
  }
  return true;
}

export function inspectRipwire(bin: string): { path: string; version: string | null; supportsGraph: boolean; supportsBaseline: boolean; supportsHtml: boolean } {
  const r = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 15_000 });
  const text = `${r.stdout || ""} ${r.stderr || ""}`;
  const m = text.match(/ripwire\s+(\d+\.\d+\.\d+)/);
  const version = m ? m[1] : null;
  const bh = spawnSync(bin, ["--help=--arch"], { encoding: "utf8", timeout: 15_000 });
  const baselineText = `${bh.stdout || ""} ${bh.stderr || ""}`;
  const hh = spawnSync(bin, ["--help=--html"], { encoding: "utf8", timeout: 15_000 });
  const htmlText = `${hh.stdout || ""}`;
  return {
    path: bin,
    version,
    supportsGraph: Boolean(version && versionAtLeast(version, "0.7.2")),
    supportsBaseline: /--baseline-update/.test(baselineText) && /--baseline\b/.test(baselineText),
    supportsHtml: hh.status === 0 && /--html\b/.test(htmlText),
  };
}

function systemCandidates(): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (p: string) => {
    if (!p || seen.has(p)) return;
    seen.add(p);
    try {
      if (statSync(p).isFile()) out.push(p);
    } catch {}
  };
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (dir) add(path.join(dir, "ripwire"));
  }
  for (const fixed of ["/usr/local/bin/ripwire", path.join(process.env.HOME || "", ".local/bin/ripwire"), path.join(process.env.HOME || "", "bin/ripwire")]) {
    add(fixed);
  }
  return out;
}

export function bestSystemRipwire(): string | null {
  const cands = systemCandidates();
  if (!cands.length) return null;
  let bestSupported: { path: string; version: string } | null = null;
  for (const c of cands) {
    const info = inspectRipwire(c);
    if (info.version && info.supportsGraph) {
      if (!bestSupported || versionAtLeast(info.version, bestSupported.version)) {
        bestSupported = { path: c, version: info.version };
      }
    }
  }
  return bestSupported ? bestSupported.path : cands[0];
}

export function ripwireBinary(explicit?: string): string {
  if (explicit && existsSync(explicit)) return explicit;
  if (process.env.RIPWIRE_BIN && existsSync(process.env.RIPWIRE_BIN)) return process.env.RIPWIRE_BIN;
  const best = bestSystemRipwire();
  if (best) return best;
  throw new Error("ripwire binary not found (install ripwire >=0.7.2 or set RIPWIRE_BIN)");
}

let cachedMemLimit: string | null = null;
function runRipwire(root: string, args: string[], opts: { ok?: number[]; quiet?: boolean; bin?: string } = {}): string {
  const bin = ripwireBinary(opts.bin);
  const ok = opts.ok ?? [0];
  let last = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (cachedMemLimit) env.RIPWIRE_MAX_MEMORY = cachedMemLimit;
    const r = spawnSync(bin, [".", ...args], { cwd: root, encoding: "utf8", timeout: 240_000, maxBuffer: 256 * 1024 * 1024, env });
    if (r.error) throw r.error;
    const code = r.status ?? 1;
    if (ok.includes(code)) return r.stdout || "";
    last = `${r.stderr || ""}\n${r.stdout || ""}`;
    const m = last.match(/--max-memory=(\d+[KMG]?)\s+fits/);
    if (attempt === 0 && m) {
      cachedMemLimit = m[1].match(/[KMG]$/) ? m[1] : `${m[1]}M`;
      continue;
    }
    break;
  }
  if (!opts.quiet) {
    const first = last.split("\n").find((l) => l.trim()) || "ripwire failed";
    process.stderr.write(`ripwire-board: ${first.slice(0, 300)}\n`);
  }
  throw new Error(`ripwire ${args[0] || ""} failed: ${last.slice(0, 300)}`);
}

function tryRipwire(root: string, args: string[], opts: { ok?: number[]; bin?: string } = {}): string | null {
  try {
    return runRipwire(root, args, { ...opts, quiet: true });
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- parsers

function decodeXml(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function attrs(tag: string): Dict {
  const out: Dict = {};
  const re = /([\w:-]+)="([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag))) out[m[1]] = decodeXml(m[2]);
  return out;
}

export function parseGraphDoc(doc: any): Dict | null {
  if (!doc || typeof doc !== "object") return null;
  if (doc.schema !== "ripwire.graph/v1") return null;
  if (doc.role !== "import") return null;
  if (!Array.isArray(doc.nodes) || !Array.isArray(doc.edges)) return null;
  const pathById = new Map<any, string>();
  const langByPath: Record<string, string> = {};
  for (const n of doc.nodes) {
    if (!n || typeof n !== "object" || n.id == null || typeof n.path !== "string") continue;
    pathById.set(n.id, n.path);
    if (typeof n.lang === "string") langByPath[n.path] = n.lang;
  }
  const pairs = new Set<string>();
  const byLang: Record<string, number> = {};
  for (const e of doc.edges) {
    if (!e || typeof e !== "object") continue;
    const a = pathById.get(e.from);
    const b = pathById.get(e.to);
    if (!a || !b || a === b) continue;
    pairs.add(`${a}\0${b}`);
    const lang = langByPath[a] || "other";
    byLang[lang] = (byLang[lang] || 0) + 1;
  }
  const languages = Array.isArray(doc.languages)
    ? doc.languages.filter((l: any) => l && l.lang != null).map((l: any) => ({ lang: l.lang, fileEdges: l.fileEdges }))
    : [];
  return {
    pairs, byLang, langByPath, languages,
    omitted: doc.omitted && typeof doc.omitted === "object" ? doc.omitted : {},
    nodes: doc.nodes.length, edges: pairs.size, schema: doc.schema, schemaVersion: doc.schemaVersion,
  };
}

export function loadGraph(root: string, bin?: string): Dict | null {
  const text = tryRipwire(root, ["--dump-graph", "--role=import"], { bin });
  if (!text) return null;
  try {
    return parseGraphDoc(JSON.parse(text));
  } catch {
    return null;
  }
}

export function parseArchXml(text: string): Dict {
  const clean = text.replace(/<!--[\s\S]*?-->/g, "");
  const rootM = clean.match(/<arch\b([^>]*)>/);
  const rootAttrs = rootM ? attrs(rootM[1]) : {};
  const violations: Dict[] = [];
  for (const m of clean.matchAll(/<v\b([^>]*?)\/?>/g)) {
    const a = attrs(m[1]);
    violations.push({ from: a.from, to: a.to, fromLayer: a.fromLayer, toLayer: a.toLayer, baselined: a.baselined === "1" });
  }
  const rules: Dict[] = [];
  for (const m of clean.matchAll(/<rule\b([^>]*?)\/?>/g)) {
    const a = attrs(m[1]);
    rules.push({ text: a.text, verdict: a.verdict, rule: a.rule, unqualified: a.unqualified === "1" });
  }
  const metricsM = clean.match(/<metrics\b([^>]*?)\/?>/);
  const metrics = metricsM ? attrs(metricsM[1]) : {};
  const pain: Dict[] = [];
  let moduleRows = 0;
  for (const m of clean.matchAll(/<m\b([^>]*?)\/?>/g)) {
    moduleRows++;
    const a = attrs(m[1]);
    if (a.zone === "pain" || a.zone === "useless") {
      if (a.path !== ".") {
        pain.push({ path: a.path, zone: a.zone, ca: Number(a.ca || 0), ce: Number(a.ce || 0), I: a.I, A: a.A, D: a.D });
      }
    }
  }
  pain.sort((x, y) => (y.ca + y.ce) - (x.ca + x.ce) || x.path.localeCompare(y.path));
  return { violations, rules, attrs: rootAttrs, metrics, pain: pain.slice(0, 8), moduleRows };
}

function loadArch(root: string, rulesPath: string, bin?: string): Dict {
  const text = runRipwire(root, [`--arch=${path.resolve(rulesPath)}`], { ok: [0, 2], bin });
  return parseArchXml(text);
}

function loadLint(root: string, bin: string | undefined, extra: string[]): { lint: Dict[]; meta: Dict } {
  const rows: Dict[] = [];
  let meta: Dict = {};
  let offset = 0;
  for (let page = 0; page < 200; page++) {
    const text = runRipwire(root, ["--lint", ...extra, "--limit=5000", `--offset=${offset}`], { bin });
    const clean = text.replace(/<!--[\s\S]*?-->/g, "");
    const head = clean.match(/<lint\b([^>]*)>/);
    const ha = head ? attrs(head[1]) : {};
    if (offset === 0) meta = { ...ha };
    for (const m of clean.matchAll(/<f\b([^>]*?)\/?>/g)) {
      const a = attrs(m[1]);
      const p = a.p || "";
      const mm = p.match(/^(.*):(\d+)$/);
      rows.push({ file: mm ? mm[1] : p, line: mm ? Number(mm[2]) : 0, rule: a.rule || "", sym: a.in || "" });
    }
    if (ha.has_more !== "1") break;
    const nxt = Number(ha.next_offset || 0);
    if (nxt <= offset) {
      meta.truncated = "1";
      break;
    }
    offset = nxt;
  }
  meta.loaded = String(rows.length);
  if (meta.truncated !== "1") {
    meta.truncated = rows.length < Number(meta.findings || meta.count || 0) ? "1" : "0";
  }
  return { lint: rows, meta };
}

function loadDeps(root: string, bin: string | undefined): { deps: Record<string, string[]>; meta: Dict } {
  const deps: Record<string, string[]> = {};
  let meta: Dict = {};
  let offset = 0;
  for (let page = 0; page < 200; page++) {
    const text = runRipwire(root, ["--deps", "--limit=10000", `--offset=${offset}`], { bin });
    const clean = text.replace(/<!--[\s\S]*?-->/g, "");
    const head = clean.match(/<deps\b([^>]*)>/);
    const ha = head ? attrs(head[1]) : {};
    if (offset === 0) {
      meta = { ...ha };
      const h = clean.match(/<health\b([^>]*?)\/?>/);
      if (h) meta.health = attrs(h[1]);
    }
    for (const fm of clean.matchAll(/<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/g)) {
      const fa = attrs(fm[1]);
      const p = fa.p;
      if (!p) continue;
      const list = (deps[p] ||= []);
      for (const im of (fm[2] || "").matchAll(/<inc\b([^>]*?)\/?>/g)) {
        const ia = attrs(im[1]);
        if (ia.t) list.push(ia.t);
      }
    }
    if (ha.has_more !== "1") break;
    const nxt = Number(ha.next_offset || 0);
    if (nxt <= offset) {
      meta.truncated = "1";
      break;
    }
    offset = nxt;
  }
  return { deps, meta };
}

function loadCc(root: string, bin: string | undefined): Dict[] {
  const dir = mkdtempSync(path.join(tmpdir(), "ripwire-cc-"));
  try {
    const out = path.join(dir, "cc.json");
    runRipwire(root, [`--export=cc.json:${out}`], { bin });
    const doc = JSON.parse(readFileSync(out, "utf8"));
    const files: Dict[] = [];
    const walk = (node: Dict, prefix: string) => {
      const name = node?.name || "";
      const p = prefix ? `${prefix}/${name}` : name;
      if (node.type === "File") {
        const a = node.attributes || {};
        files.push({
          p,
          loc: Number(a.loc || 0), sym: Number(a.symbols || 0), cx: Number(a.cx || 0),
          ccx: Number(a.cognitive_cx || 0), churn: Number(a.churn || 0),
          fin: Number(a.fan_in || 0), fout: Number(a.fan_out || 0),
        });
        return;
      }
      for (const c of node.children || []) walk(c, p);
    };
    for (const top of doc.nodes || []) for (const c of top.children || []) walk(c, "");
    if (!files.length) throw new Error("ripwire --export produced no files");
    return files;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- Go via go list

const GO_MODULE_RE = /^\s*module\s+(\S+)/m;

function goModuleDirs(root: string, paths: Set<string>): string[] {
  const cand = new Set<string>([""]);
  for (const p of paths) {
    if (!p.endsWith(".go")) continue;
    let d = path.posix.dirname(p);
    if (d === ".") d = "";
    while (d) {
      cand.add(d);
      d = path.posix.dirname(d);
      if (d === ".") {
        cand.add("");
        break;
      }
    }
  }
  const out: string[] = [];
  for (const d of [...cand].sort()) {
    const parts = d ? d.split("/") : [];
    if (parts.some((x) => ["vendor", "node_modules", ".git"].includes(x))) continue;
    if (existsSync(path.join(root, d, "go.mod"))) out.push(d);
  }
  return out;
}

function* iterJsonStream(text: string): Generator<any> {
  let i = 0;
  const n = text.length;
  while (i < n) {
    while (i < n && /\s/.test(text[i])) i++;
    if (i >= n) break;
    const start = i;
    if (text[i] !== "{") {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? n : nl + 1;
      continue;
    }
    let depth = 0, inStr = false, esc = false;
    while (i < n) {
      const c = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) {
          i++;
          break;
        }
      }
      i++;
    }
    yield JSON.parse(text.slice(start, i));
  }
}

function loadGoList(root: string, paths: Set<string>): { pkgs: Dict[]; info: Dict } {
  const go = which("go");
  const mods = goModuleDirs(root, paths);
  const info: Dict = { method: "fallback", reason: "", modules: mods.length };
  if (!go) {
    info.reason = "go command not found";
    return { pkgs: [], info };
  }
  if (!mods.length) {
    info.reason = "no go.mod at or above a .go file";
    return { pkgs: [], info };
  }
  const pkgs: Dict[] = [];
  let failed = 0;
  for (const md of mods) {
    const r = spawnSync(go, ["list", "-e", "-json", "./..."], {
      cwd: path.join(root, md), encoding: "utf8", timeout: 120_000, maxBuffer: 64 * 1024 * 1024,
    });
    if (r.error || !r.stdout.trim()) {
      failed++;
      continue;
    }
    try {
      for (const obj of iterJsonStream(r.stdout)) pkgs.push(obj);
    } catch {
      failed++;
    }
  }
  if (failed || !pkgs.length) {
    info.reason = `go list failed in ${failed} of ${mods.length} module(s)`;
    return { pkgs, info };
  }
  info.method = "go list";
  info.packages = pkgs.length;
  return { pkgs, info };
}

function loadGoFileImports(root: string, files: string[], goBin: string): { imports: Record<string, string[]>; errors: number } | null {
  if (!files.length) return { imports: {}, errors: 0 };
  let tmp = "";
  try {
    const helper = readFileSync(new URL("../assets/go-imports.go.txt", import.meta.url), "utf8");
    tmp = mkdtempSync(path.join(tmpdir(), "ripwire-goimports-"));
    writeFileSync(path.join(tmp, "go-imports.go"), helper);
    const abs = files.map((f) => path.resolve(root, f));
    const r = spawnSync(goBin, ["run", "go-imports.go"], {
      cwd: tmp,
      encoding: "utf8",
      input: JSON.stringify({ files: abs }),
      env: { ...process.env, GOWORK: "off" },
      timeout: 120_000,
      maxBuffer: 32 * 1024 * 1024,
    });
    if (r.error || r.status !== 0) return null;
    const doc = JSON.parse(r.stdout);
    const imports: Record<string, string[]> = {};
    for (let i = 0; i < files.length; i++) {
      const raw = doc.imports?.[abs[i]];
      imports[files[i]] = Array.isArray(raw) ? raw : [];
    }
    return { imports, errors: doc.errors ? Object.keys(doc.errors).length : 0 };
  } catch {
    return null;
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

export function externalKey(spec: string, lang: string): string {
  const s = (spec || "").trim();
  if (!s) return "?";
  if (lang === "ts" || lang === "js") {
    if (s.startsWith("@")) return s.split("/").slice(0, 2).join("/");
    return s.split("/")[0];
  }
  if (lang === "py") return s.replace(/^\.+/, "").split(".")[0] || s;
  if (lang === "go") {
    const first = s.split("/")[0];
    if (first.includes(".")) return s.split("/").slice(0, 3).join("/");
    return first;
  }
  if (lang === "rust") return s.split("::")[0].split("/")[0];
  return s.split("/")[0];
}

function resolveGoViaList(root: string, paths: Set<string>, pkgs: Dict[]): Dict | null {
  const local = new Map<string, Dict>();
  const modPaths = new Set<string>();
  let missingFiles = 0;
  for (const p of pkgs) {
    const d = p.Dir || "";
    const mod = p.Module || {};
    if (mod.Path) modPaths.add(mod.Path);
    let rel = path.relative(root, d).split(path.sep).join("/");
    if (rel === ".") rel = "";
    if (rel.startsWith("..")) continue;
    const imp = p.ImportPath || "";
    if (!imp || p.Standard) continue;
    const owned = (names: string[] | undefined) => {
      const out: string[] = [];
      for (const nm of names || []) {
        const q = rel ? path.posix.join(rel, nm) : nm;
        if (paths.has(q)) out.push(q);
        else missingFiles++;
      }
      return out;
    };
    const prod = owned([...(p.GoFiles || []), ...(p.CgoFiles || [])]);
    const tests = owned([...(p.TestGoFiles || []), ...(p.XTestGoFiles || [])]);
    const files = [...new Set([...prod, ...tests])].sort();
    if (!files.length) continue;
    const members = (prod.length ? prod : tests).sort();
    if (!local.has(imp)) {
      local.set(imp, {
        imp, dir: rel, prod: [...prod].sort(), tests: [...tests].sort(), files, members, rep: members[0],
        imap: p.ImportMap || {},
        imports: new Set([...(p.Imports || []), ...(p.TestImports || []), ...(p.XTestImports || [])]),
      });
    }
  }
  const go = which("go");
  if (!go) return null;
  const goFiles = [...new Set([...local.values()].flatMap((P) => P.files as string[]))].sort();
  const parsed = loadGoFileImports(root, goFiles, go);
  if (!parsed) return null;
  const prefixes = [...modPaths];
  const edges: Dict[] = [];
  const seen = new Set<string>();
  const unres: Record<string, string[]> = {};
  const ext: Record<string, string[]> = {};
  let inferred = 0;

  const resolve = (P: Dict, raw: string): Dict | undefined => {
    if (raw === "C") return undefined;
    return local.get(P.imap[raw] ?? raw) ?? local.get(raw);
  };
  const localLike = (raw: string) => prefixes.some((m) => raw === m || raw.startsWith(`${m}/`));
  const addEdge = (src: string, Q: Dict, raw: string, flag = false) => {
    if (!src || src === Q.rep || Q.members.includes(src)) return;
    const k = `${src}\0${Q.imp}`;
    if (seen.has(k)) return;
    seen.add(k);
    if (flag) inferred++;
    edges.push({ src, tgt: Q.rep, tp: Q.members, pkg: Q.dir || ".", imp: Q.imp, spec: raw, ...(flag ? { inferred: 1 } : {}) });
  };

  for (const P of local.values()) {
    const parsedLocal = new Set<string>();
    for (const f of P.files) {
      for (const raw of parsed.imports[f] || []) {
        if (raw === "C") continue;
        const Q = resolve(P, raw);
        if (Q) {
          addEdge(f, Q, raw);
          parsedLocal.add(Q.imp);
        } else {
          const resolved = P.imap[raw] ?? raw;
          if (localLike(resolved)) (unres[f] ||= []).push(raw);
          else (ext[f] ||= []).push(externalKey(raw, "go"));
        }
      }
    }
    const srcRep = P.prod[0] ?? P.tests[0];
    for (const raw of [...P.imports].sort()) {
      const Q = resolve(P, raw);
      if (Q && !parsedLocal.has(Q.imp) && srcRep) addEdge(srcRep, Q, raw, true);
    }
  }
  const unresCount = Object.values(unres).reduce((n, v) => n + v.length, 0);
  return { edges, unres, ext, stats: {
    localPackages: local.size, missingFiles, inferred, unresolved: unresCount, parserErrors: parsed.errors,
    goModules: [...modPaths].join(","),
  } };
}

export function parseGoModule(root: string): string | null {
  const p = path.join(root, "go.mod");
  if (!existsSync(p)) return null;
  const m = readFileSync(p, "utf8").match(GO_MODULE_RE);
  return m ? m[1] : null;
}

// ---------------------------------------------------------------- rules / layers

export function parseRules(file?: string | null): Dict {
  const rules: Dict = { declared: [], layers: [], allow: [], deny: [] };
  if (!file) return rules;
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.split("#", 1)[0].trim();
    if (!line) continue;
    const lm = line.match(/^layer\s+(\S+)\s*=\s*(.+)$/);
    if (lm) {
      rules.declared.push({ name: lm[1], patterns: lm[2].split(/\s+/) });
      rules.layers.push(lm[1]);
      continue;
    }
    const rm = line.match(/^(allow|deny)\s+(\S+)\s*->\s*(.+)$/);
    if (rm) {
      for (const b of rm[3].match(/[^,\s]+/g) || []) rules[rm[1]].push([rm[2], b]);
    }
  }
  return rules;
}

const BUILTIN_LAYERS = new Set(["game", "infra", "render", "math", "audio", "ai", "test"]);

export function assignLayers(files: Dict[], rules: Dict): void {
  if (rules.declared.length) {
    for (const f of files) {
      f.layer = null;
      for (const d of rules.declared) {
        if (d.patterns.some((pat: string) => f.p.includes(pat))) {
          f.layer = d.name;
          break;
        }
      }
    }
    rules.layers = rules.declared.map((d: Dict) => d.name);
  } else if (rules.layers.length || rules.allow.length || rules.deny.length) {
    const names: string[] = [];
    for (const [a, b] of [...rules.allow, ...rules.deny]) {
      for (const n of [a, b]) {
        if (BUILTIN_LAYERS.has(n) && !names.includes(n)) names.push(n);
      }
    }
    const listed = [...BUILTIN_LAYERS].filter((n) => names.includes(n));
    rules.layers = listed;
    for (const f of files) {
      const segs = f.p.split("/");
      f.layer = null;
      for (const n of listed) {
        const testMatch = n === "test" && (segs[segs.length - 1].startsWith("test_") ||
          segs[segs.length - 1].endsWith("_test.py") || segs[segs.length - 1].includes(".test."));
        if (segs.slice(0, -1).includes(n) || testMatch) {
          f.layer = n;
          break;
        }
      }
    }
  } else {
    for (const f of files) f.layer = f.p.includes("/") ? f.p.split("/")[0] : "(root)";
    rules.layers = [...new Set(files.map((f) => f.layer))].sort((a, b) => {
      const ar = a !== "(root)", br = b !== "(root)";
      if (ar !== br) return ar ? 1 : -1;
      const cf = files.filter((f) => f.layer === b).length - files.filter((f) => f.layer === a).length;
      return cf || a.localeCompare(b);
    });
  }
}

export function ruleViolates(la: string | null, lb: string | null, rules: Dict): boolean {
  if (!la || !lb || la === lb) return false;
  const allow = new Set((rules.allow || []).map((p: string[]) => p.join("\0")));
  const deny = new Set((rules.deny || []).map((p: string[]) => p.join("\0")));
  if (deny.has(`${la}\0${lb}`)) return true;
  const whitelisted = (rules.allow || []).some((p: string[]) => p[0] === la);
  return whitelisted && !allow.has(`${la}\0${lb}`);
}

// ---------------------------------------------------------------- deps helpers

function tsAliases(root: string): { baseUrl: string | null; prefixes: string[] } {
  for (const name of ["tsconfig.json", "jsconfig.json"]) {
    const p = path.join(root, name);
    if (!existsSync(p)) continue;
    try {
      let text = readFileSync(p, "utf8");
      text = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1").replace(/,(\s*[}\]])/g, "$1");
      const cfg = JSON.parse(text);
      const co = cfg.compilerOptions || {};
      const prefixes: string[] = [];
      for (const k of Object.keys(co.paths || {})) {
        const prefix = k.replace(/\*$/, "");
        if (prefix) prefixes.push(prefix);
      }
      return { baseUrl: co.baseUrl || null, prefixes };
    } catch {
      return { baseUrl: null, prefixes: [] };
    }
  }
  return { baseUrl: null, prefixes: [] };
}

function projectTopModules(paths: Set<string>): Set<string> {
  const tops = new Set<string>();
  for (const p of paths) {
    const segs = p.split("/");
    for (const root of ["", "src/", "lib/"]) {
      if (!p.startsWith(root)) continue;
      const rest = p.slice(root.length).split("/");
      if (!rest.length) continue;
      const base = rest[rest.length - 1].replace(/\.(py|pyi)$/, "");
      const parentDir = rest.slice(0, -1).join("/");
      if (rest.length === 1) tops.add(base);
      else {
        tops.add(parentDir.split("/")[0]);
        if (rest[rest.length - 1] === "__init__.py") tops.add(rest[rest.length - 2]);
      }
    }
  }
  return tops;
}

// ---------------------------------------------------------------- cycles

function computeCycles(n: number, edges: { f: number; t: number }[], cap = 80): [number[][], number, number] {
  const adj: number[][] = Array.from({ length: n }, () => []);
  const radj: number[][] = Array.from({ length: n }, () => []);
  for (const e of edges) {
    if (e.f !== e.t) {
      adj[e.f].push(e.t);
      radj[e.t].push(e.f);
    }
  }
  const seen = new Array(n).fill(false);
  const order: number[] = [];
  for (let s = 0; s < n; s++) {
    if (seen[s] || !adj[s].length) continue;
    const stack: [number, number][] = [[s, 0]];
    seen[s] = true;
    while (stack.length) {
      const top = stack[stack.length - 1];
      const v = top[0], i = top[1];
      if (i < adj[v].length) {
        const w = adj[v][i];
        top[1] = i + 1;
        if (!seen[w]) {
          seen[w] = true;
          stack.push([w, 0]);
        }
      } else {
        order.push(v);
        stack.pop();
      }
    }
  }
  const comp = new Array(n).fill(-1);
  let cid = 0;
  const sizes: number[][] = [];
  for (const s of order.slice().reverse()) {
    if (comp[s] !== -1) continue;
    const stack = [s];
    comp[s] = cid;
    const members: number[] = [];
    while (stack.length) {
      const v = stack.pop()!;
      members.push(v);
      for (const w of radj[v]) {
        if (comp[w] === -1) {
          comp[w] = cid;
          stack.push(w);
        }
      }
    }
    if (members.length > 1) sizes.push(members);
    cid++;
  }
  sizes.sort((a, b) => b.length - a.length || Math.min(...a) - Math.min(...b));
  return [sizes.slice(0, cap), sizes.length, sizes.reduce((sum, m) => sum + m.length, 0)];
}

// ---------------------------------------------------------------- build model

export interface BuildOptions {
  rules?: string | null;
  lint?: boolean;
  lintArgs?: string[];
  bin?: string;
}

export function buildBoard(root: string, opts: BuildOptions = {}): Dict {
  root = path.resolve(root);
  const bin = opts.bin;
  const useLint = opts.lint !== false;
  const rulesPath = opts.rules ? path.resolve(root, opts.rules) : null;
  if (rulesPath && !existsSync(rulesPath)) throw new Error(`rules file not found: ${rulesPath}`);
  const files = loadCc(root, bin);
  const byPath: Record<string, Dict> = Object.fromEntries(files.map((f) => [f.p, f]));
  const paths = new Set(files.map((f) => f.p));

  const rules = parseRules(rulesPath);
  const hasRules = Boolean(rulesPath);
  assignLayers(files, rules);

  const arch = hasRules ? loadArch(root, rulesPath!, bin) : { violations: [], rules: [], attrs: { metrics: {} }, metrics: {}, pain: [], moduleRows: 0 };
  const { lint, meta: lintMeta } = useLint ? loadLint(root, bin, opts.lintArgs || []) : { lint: [], meta: {} };
  const graph = loadGraph(root, bin);
  const { deps, meta: depsMeta } = loadDeps(root, bin);
  const tsCfg = tsAliases(root);
  const projectMods = projectTopModules(paths);
  const warnings: string[] = [];
  if (!graph) warnings.push("ripwire --dump-graph --role=import unavailable or unsupported schema (expects ripwire.graph/v1, ripwire >=0.7.2): non-Go edges are missing");
  if (!useLint) warnings.push("lint skipped (--no-lint)");

  const perFileUnres: Record<string, string[]> = {};
  const perFileExt: Record<string, string[]> = {};
  const perFileUnresN: Record<string, number> = {};
  const perFileExtN: Record<string, number> = {};
  const extCount: Record<string, number> = {};
  const outsideExport = new Set<string>();
  let unsupportedDirectives = 0;
  for (const src of Object.keys(deps)) if (!paths.has(src)) outsideExport.add(src);

  const recordExt = (src: string, key: string) => {
    (perFileExt[src] ||= []).push(key);
    perFileExtN[src] = (perFileExtN[src] || 0) + 1;
    extCount[key] = (extCount[key] || 0) + 1;
  };
  const recordUnres = (src: string, spec: string) => {
    (perFileUnres[src] ||= []).push(spec);
    perFileUnresN[src] = (perFileUnresN[src] || 0) + 1;
  };

  const detectLang = (p: string): string => {
    const ext = path.posix.extname(p).toLowerCase();
    if (TS_EXT.has(ext)) return "ts";
    if (ext === ".py" || ext === ".pyi") return "py";
    if (ext === ".go") return "go";
    if (ext === ".rs") return "rust";
    return "other";
  };
  const normalizeLang = (lang?: string): string => {
    if (lang === "js") return "ts";
    if (lang === "rs") return "rust";
    if (lang === "py" || lang === "ts" || lang === "go" || lang === "rust") return lang;
    return lang || "other";
  };

  // ---- Go edges: go list (authoritative) > dump-graph (expanded) > none
  const goEdgesRaw: Dict[] = [];
  const goArchRows: Record<string, Dict[]> = {};
  const goMeta: Dict = {
    method: "none", packages: 0, localPackages: 0, edges: 0, unresolved: 0,
    inferred: 0, mixedLayers: 0, missingFiles: 0, modules: 0,
  };
  let goUseList = false;
  let goGraphFallback = false;
  const hasGo = [...paths].some((p) => p.endsWith(".go"));
  if (hasGo) {
    const { pkgs, info } = loadGoList(root, paths);
    const resolved = info.method === "go list" ? resolveGoViaList(root, paths, pkgs) : null;
    if (resolved) {
      goEdgesRaw.push(...resolved.edges);
      for (const [src, specs] of Object.entries(resolved.unres as Record<string, string[]>)) for (const sp of specs) recordUnres(src, sp);
      for (const [src, keys] of Object.entries(resolved.ext as Record<string, string[]>)) for (const k of keys) recordExt(src, k);
      goUseList = true;
      Object.assign(goMeta, info, resolved.stats);
    } else if (graph && (info.method === "go list" || info.method === "fallback") && [...graph.pairs].some((k: string) => {
      const [a] = k.split("\0");
      return paths.has(a) && detectLang(a) === "go";
    })) {
      goGraphFallback = true;
      goMeta.method = "fallback (ripwire dump-graph, package-expanded)";
      goMeta.reason = info.method === "go list" ? "Go parser helper failed" : (info.reason || "");
    } else {
      goMeta.reason = info.method === "go list" ? "Go parser helper failed" : (info.reason || "go list unavailable and no Go edges in dump-graph");
    }
    if (!goUseList) {
      if (goGraphFallback) warnings.push(`Go edges fallback: ${goMeta.reason || "go unavailable"}; using --dump-graph package-expanded edges`);
      else warnings.push(`Go edges unavailable: ${goMeta.reason || "no Go edges"}`);
    }
  }

  // ---- pair aggregation: graph is edge authority for non-Go; go list for Go
  const pairSpecs: Record<string, string[]> = {};
  const pairLang: Record<string, string> = {};
  const goPair = new Map<string, Dict>();
  const pkey = (a: string, b: string) => `${a}\0${b}`;

  for (const ge of goEdgesRaw) {
    const src = ge.src, tgt = ge.tgt;
    if (!paths.has(src) || src === tgt) continue;
    const tp = (ge.tp || []).filter((m: string) => paths.has(m));
    const members = tp.length ? tp : [tgt];
    const key = pkey(src, tgt);
    (pairSpecs[key] ||= []).push(ge.spec);
    pairLang[key] ||= "go";
    if (goPair.has(key)) continue;
    const layers = members.map((m: string) => byPath[m].layer);
    const tl = layers.some((x: any) => x == null)
      ? null
      : layers.sort((a: string, b: string) => layers.filter((x: string) => x === b).length - layers.filter((x: string) => x === a).length)[0];
    if (new Set(layers).size > 1) goMeta.mixedLayers++;
    goPair.set(key, { tp: members, pn: ge.pkg || ".", pi: ge.imp, tl, inferred: Boolean(ge.inferred) });
  }

  let graphMeta: Dict = { source: "none" };
  if (graph) {
    let usedEdges = 0;
    for (const key of graph.pairs) {
      const [a, b] = (key as string).split("\0");
      if (!paths.has(a) || !paths.has(b)) continue;
      if (goUseList && detectLang(a) === "go") continue;
      if (pairSpecs[key] === undefined) {
        pairSpecs[key] = [""];
        pairLang[key] = normalizeLang(graph.langByPath[a]);
        usedEdges++;
      } else if (!goPair.has(key)) {
        usedEdges++;
      }
    }
    graphMeta = {
      source: "ripwire --dump-graph --role=import",
      schema: graph.schema, schemaVersion: graph.schemaVersion,
      nodes: graph.nodes, edges: graph.edges, usedEdges,
      languages: graph.languages, omitted: graph.omitted, byLang: graph.byLang,
    };
  }

  // ---- arch rows (authoritative); Go rows fold into package edges when go list is active
  const newRows: Record<string, Dict[]> = {};
  const baseRows: Record<string, Dict[]> = {};
  const outsideRow = (p: string | undefined) => {
    if (p && !paths.has(p)) outsideExport.add(p);
  };
  const goPairBySrc = new Map<string, Dict[]>();
  for (const [key, gm] of goPair) {
    const src = key.split("\0")[0];
    const list = goPairBySrc.get(src) || [];
    list.push(gm);
    goPairBySrc.set(src, list);
  }
  const goRowMatches = (gm: Dict, to: string) =>
    (gm.tp as string[]).includes(to) || to === gm.pn || path.posix.dirname(to) === gm.pn;
  let goArchRowCount = 0;
  for (const v of arch.violations) {
    const a = v.from, b = v.to;
    if (!a || !b) continue;
    if (goUseList && detectLang(a) === "go") {
      if (!paths.has(a)) {
        outsideRow(a);
        continue;
      }
      if (!paths.has(b)) {
        outsideRow(b);
        continue;
      }
      goArchRowCount++;
      const matched = (goPairBySrc.get(a) || []).some((gm) => goRowMatches(gm, b));
      if (matched) {
        (goArchRows[a] ||= []).push(v);
        continue;
      }
      // Preserve an authoritative ripwire violation even if go list produced no matching edge.
      const key = pkey(a, b);
      const bucket = v.baselined ? baseRows : newRows;
      (bucket[key] ||= []).push(v);
      pairLang[key] ||= "go";
      continue;
    }
    if (!paths.has(a) || !paths.has(b)) {
      outsideRow(!paths.has(a) ? a : b);
      continue;
    }
    const bucket = v.baselined ? baseRows : newRows;
    (bucket[pkey(a, b)] ||= []).push(v);
  }
  let archOnly = 0;
  for (const key of [...Object.keys(newRows), ...Object.keys(baseRows)]) {
    if (pairSpecs[key] === undefined) {
      archOnly++;
      pairSpecs[key] = [""];
      pairLang[key] ||= "other";
    }
  }

  const layerOf = (p: string): string | null => byPath[p].layer;
  const edges: Dict[] = [];
  let localForbidden = 0;
  for (const key of Object.keys(pairSpecs).sort()) {
    const [a, b] = key.split("\0");
    const gm = goPair.get(key);
    const la = layerOf(a);
    const lb = gm ? gm.tl : layerOf(b);
    let nNew = (newRows[key] || []).length;
    let nBase = (baseRows[key] || []).length;
    let local = false;
    let st: string;
    if (gm) {
      const rows = goArchRows[a] || [];
      const newHit = rows.some((v) => !v.baselined && goRowMatches(gm, v.to)) || nNew > 0;
      const baseHit = rows.some((v) => v.baselined && goRowMatches(gm, v.to)) || nBase > 0;
      if (!hasRules) st = "allowed";
      else if (newHit) {
        st = "forbidden";
        nNew = 1;
      } else if (baseHit) {
        st = "exc";
        nBase = 1;
      } else if (la == null || lb == null || la === UNPLACED || lb === UNPLACED) st = "offmap";
      else if (la === lb) st = "intra";
      else if (ruleViolates(la, lb, rules)) {
        st = "forbidden";
        local = true;
        localForbidden++;
        nNew = 1;
      } else st = "allowed";
    } else if (nNew) st = "forbidden";
    else if (nBase) st = "exc";
    else if (!hasRules) st = "allowed";
    else if (la == null || lb == null || la === UNPLACED || lb === UNPLACED) st = "offmap";
    else if (la === lb) st = "intra";
    else if (ruleViolates(la, lb, rules)) {
      st = "forbidden";
      local = true;
      localForbidden++;
      nNew = 1;
    } else st = "allowed";

    const specs: string[] = [];
    for (const sp of pairSpecs[key]) {
      if (sp && !specs.includes(sp) && specs.length < 4) specs.push(sp);
    }
    const rec: Dict = {
      f: a, t: b, st, w: pairSpecs[key].length, vw: nNew, vb: nBase, sp: specs,
      lg: pairLang[key] || "other", tl: lb, ...(local ? { loc: 1 } : {}),
    };
    if (gm) {
      rec.tp = gm.tp;
      rec.pn = gm.pn;
      rec.pi = gm.pi;
      if (gm.inferred) rec.inferred = 1;
    }
    edges.push(rec);
  }

  // ---- raw --deps specifier counters (heuristic labels for non-Go languages)
  const outgoing = new Set(edges.map((e) => e.f));
  for (const [src, specs] of Object.entries(deps)) {
    if (!paths.has(src) || !specs.length) continue;
    const lang = detectLang(src);
    if (lang === "other") {
      unsupportedDirectives += specs.length;
      continue;
    }
    if (lang === "go") {
      if (goUseList) continue;
      const mod = parseGoModule(root);
      for (const raw of specs) {
        const sp = raw.trim();
        if (!sp || sp === "C") continue;
        const local = Boolean(mod && (sp === mod || sp.startsWith(`${mod}/`)));
        if (!local) recordExt(src, externalKey(sp, "go"));
        else if (!outgoing.has(src)) recordUnres(src, sp);
      }
      continue;
    }
    for (const raw of specs) {
      const sp = raw.trim();
      if (!sp) continue;
      let local = false;
      if (lang === "ts") {
        local = sp.startsWith(".") || sp.startsWith("/") || sp.startsWith("#") ||
          tsCfg.prefixes.some((pr) => sp.startsWith(pr));
        if (!local) recordExt(src, externalKey(sp, "ts"));
        else if (!outgoing.has(src)) recordUnres(src, sp);
      } else if (lang === "py") {
        const top = sp.replace(/^\.+/, "").split(".")[0];
        local = sp.startsWith(".") || projectMods.has(top);
        if (!local) recordExt(src, externalKey(sp, "py"));
        else if (!outgoing.has(src)) recordUnres(src, sp);
      } else if (lang === "rust") {
        local = /^(crate|self|super|mod)::/.test(sp) || sp.startsWith(".");
        if (!local) recordExt(src, externalKey(sp, "rust"));
        else if (!outgoing.has(src)) recordUnres(src, sp);
      }
    }
  }

  // ---- layer order + UNPLACED assignment
  let layerOrder: string[];
  if (hasRules) {
    layerOrder = [...rules.layers];
    if (files.some((f) => f.layer == null)) {
      for (const f of files) if (f.layer == null) f.layer = UNPLACED;
      layerOrder.push(UNPLACED);
    }
  } else layerOrder = [...rules.layers];

  // ---- lint rows
  const warnByFile: Record<string, Dict[]> = {};
  let lintOutside = 0;
  for (const w of lint) {
    if (paths.has(w.file)) (warnByFile[w.file] ||= []).push(w);
    else {
      lintOutside++;
      outsideExport.add(w.file);
    }
  }

  // ---- per-file counters / status
  const errByFile: Record<string, number> = {};
  const excByFile: Record<string, number> = {};
  for (const e of edges) {
    if (e.st === "forbidden") errByFile[e.f] = (errByFile[e.f] || 0) + (e.vw || 1);
    else if (e.st === "exc") excByFile[e.f] = (excByFile[e.f] || 0) + (e.vb || 1);
  }
  for (const f of files) {
    const p = f.p;
    f.code = CODE_EXT.has(path.posix.extname(p).toLowerCase()) ? 1 : 0;
    f.warnCount = (warnByFile[p] || []).length;
    f.errCount = errByFile[p] || 0;
    f.excCount = excByFile[p] || 0;
    f.extCount = perFileExtN[p] || 0;
    f.unresCount = perFileUnresN[p] || 0;
    f.xs = [...new Set(perFileExt[p] || [])].sort().slice(0, 10);
    f.us = [...new Set(perFileUnres[p] || [])].sort().slice(0, 10);
    if (hasRules && f.layer === UNPLACED) f.status = "offmap";
    else if (f.errCount) f.status = "err";
    else if (f.excCount) f.status = "exc";
    else if (f.warnCount) f.status = "warn";
    else f.status = "ok";
  }
  const idx: Record<string, number> = Object.fromEntries(files.map((f, i) => [f.p, i]));

  // ---- layer stats
  const allowPairs = new Set<string>((rules.allow || []).map((p: string[]) => p.join("\0")));
  const denyPairs = new Set<string>((rules.deny || []).map((p: string[]) => p.join("\0")));
  const usedPairs = new Set<string>(), allowedPairs = new Set<string>(), forbiddenPairs = new Set<string>();
  const depsOn: Record<string, Set<string>> = {};
  const dependedBy: Record<string, Set<string>> = {};
  const presentLayers = new Set(files.map((f) => f.layer));
  const targetLayer = (e: Dict): string | null => (e.tp ? (e.tl ?? UNPLACED) : layerOf(e.t));

  for (const e of edges) {
    const la = layerOf(e.f), lb = targetLayer(e);
    if (la && lb) {
      const pk = `${la}\0${lb}`;
      usedPairs.add(pk);
      if (e.st === "allowed") allowedPairs.add(pk);
      else if (e.st === "forbidden") forbiddenPairs.add(pk);
      if (la !== lb && presentLayers.has(la) && presentLayers.has(lb) && la !== UNPLACED && lb !== UNPLACED) {
        (depsOn[la] ||= new Set()).add(lb);
        (dependedBy[lb] ||= new Set()).add(la);
      }
    }
  }
  const layersJson: Dict[] = [];
  for (const name of layerOrder) {
    const fs = files.filter((f) => f.layer === name);
    const ca = (dependedBy[name] || new Set()).size;
    const ce = (depsOn[name] || new Set()).size;
    layersJson.push({
      name, files: fs.length, codeFiles: fs.reduce((n, f) => n + f.code, 0),
      loc: fs.reduce((n, f) => n + f.loc, 0), cx: fs.reduce((n, f) => n + f.cx, 0),
      err: fs.reduce((n, f) => n + f.errCount, 0), warn: fs.reduce((n, f) => n + f.warnCount, 0),
      exc: fs.reduce((n, f) => n + f.excCount, 0), ca, ce, I: ca + ce ? Math.round((ce / (ca + ce)) * 100) / 100 : null,
    });
  }
  const modNames = new Set(layerOrder);
  const absences = [...allowPairs].sort().filter((pk) => {
    const [a, b] = pk.split("\0");
    return a !== b && !usedPairs.has(pk) && modNames.has(a) && modNames.has(b);
  }).map((pk) => {
    const [a, b] = pk.split("\0");
    return { a, b };
  });
  const divergences = forbiddenPairs.size;
  const convergences = hasRules
    ? allowedPairs.size
    : new Set<string>([...usedPairs].filter((pk: string) => {
        const [a, b] = pk.split("\0");
        return a !== b;
      })).size;

  // ---- deviations
  const errors: Dict[] = [], exceptions: Dict[] = [];
  for (const e of edges) {
    const pkgx = e.tp ? { pn: e.pn, nt: e.tp.length, pi: e.pi } : {};
    if (e.st === "forbidden") {
      errors.push({ f: idx[e.f], t: idx[e.t], fl: layerOf(e.f), tl: targetLayer(e), n: e.vw || 1, ...pkgx, ...(e.loc ? { local: 1 } : {}) });
    } else if (e.st === "exc") {
      exceptions.push({ f: idx[e.f], t: idx[e.t], fl: layerOf(e.f), tl: targetLayer(e), n: e.vb || 1, ...pkgx });
    }
  }
  const warningsJson: Dict[] = [];
  for (const w of lint) if (paths.has(w.file)) warningsJson.push({ f: idx[w.file], line: w.line, rule: w.rule, sym: w.sym });

  // ---- totals / score
  const codeFiles = files.filter((f) => f.code);
  let scoreNum = 0, scoreDenom = 0, scoreBasis = "", scoreKind = "";
  if (hasRules) {
    let placedCode = files.filter((f) => f.code && f.layer !== UNPLACED);
    if (!placedCode.length) placedCode = files.filter((f) => f.layer !== UNPLACED);
    scoreDenom = placedCode.length;
    scoreNum = placedCode.filter((f) => f.errCount === 0).length;
    scoreBasis = `${scoreNum}/${scoreDenom} placed code files have no new forbidden import`;
    scoreKind = "rule-conformance";
  } else {
    scoreDenom = codeFiles.length || files.length;
    if (useLint) {
      scoreNum = (codeFiles.length ? codeFiles : files).filter((f) => f.warnCount === 0).length;
      scoreBasis = `${scoreNum}/${scoreDenom} code files have no lint warnings (no rules file)`;
      scoreKind = "lint-clean";
    } else {
      scoreNum = 0;
      scoreBasis = "no rules file and lint skipped — nothing to evaluate";
      scoreKind = "not-evaluated";
    }
  }
  const offmapFiles = files.filter((f) => f.status === "offmap");
  const errorsTotal = errors.reduce((n, e) => n + e.n, 0);
  const exceptionsTotal = exceptions.reduce((n, e) => n + e.n, 0);
  const warningsTotal = warningsJson.length;

  const cycleEdges: { f: number; t: number }[] = [];
  for (const e of edges) {
    if (e.tp) {
      for (const m of e.tp) if (m !== e.f) cycleEdges.push({ f: idx[e.f], t: idx[m] });
    } else cycleEdges.push({ f: idx[e.f], t: idx[e.t] });
  }
  const [cycles, cycleCount, cycleFiles] = computeCycles(files.length, cycleEdges);

  const langStats: Dict = {};
  for (const [key, exts] of [["ts", TS_EXT], ["py", new Set([".py", ".pyi"])], ["go", new Set([".go"])], ["rust", new Set([".rs"])]] as [string, Set<string>][]) {
    const fs = files.filter((f) => exts.has(path.posix.extname(f.p).toLowerCase()));
    langStats[key] = {
      files: fs.length,
      edges: edges.filter((e) => e.lg === key).length,
      unresolved: fs.reduce((n, f) => n + f.unresCount, 0),
      external: fs.reduce((n, f) => n + f.extCount, 0),
    };
  }

  const totals: Dict = {
    files: files.length, codeFiles: codeFiles.length,
    loc: files.reduce((n, f) => n + f.loc, 0), symbols: files.reduce((n, f) => n + f.sym, 0), cx: files.reduce((n, f) => n + f.cx, 0),
    errors: errorsTotal, exceptions: exceptionsTotal, warnings: warningsTotal,
    offmap: offmapFiles.length, offmapCode: offmapFiles.filter((f) => f.code).length,
    offmapOther: offmapFiles.filter((f) => !f.code).length,
    unresolved: Object.values(perFileUnresN).reduce((n, v) => n + v, 0),
    externalTotal: Object.values(extCount).reduce((n, v) => n + v, 0),
    divergences, absences: absences.length, convergences,
    score: scoreKind === "not-evaluated" ? null : scoreDenom ? Math.floor((scoreNum * 100) / scoreDenom) : 0,
    scoreNum, scoreDenom, scoreBasis, scoreKind, cycles: cycleCount, cycleFiles,
  };
  const meta: Dict = {
    arch: { ...(arch.attrs || {}), metrics: arch.metrics || {}, pain: arch.pain || [], moduleRows: arch.moduleRows || 0 },
    graph: graphMeta,
    archRules: arch.rules || [],
    deps: depsMeta,
    lint: lintMeta,
    outsideExport: outsideExport.size,
    archOnlyEdges: archOnly,
    localForbidden,
    lintOutside,
    unsupportedDirectives,
    hasLint: useLint,
    warnings,
    go: {
      ...goMeta,
      files: files.filter((f) => f.p.endsWith(".go")).length,
      edges: edges.filter((e) => e.lg === "go").length,
      localForbidden: edges.filter((e) => e.lg === "go" && e.loc).length,
      archRows: goArchRowCount,
    },
    tsConfig: { baseUrl: tsCfg.baseUrl, aliases: tsCfg.prefixes.length },
  };

  return {
    name: path.basename(root),
    hasRules,
    files,
    edges: edges.map((e) => ({
      f: idx[e.f], t: idx[e.t], st: e.st, w: e.w, vw: e.vw, vb: e.vb, sp: e.sp, lg: e.lg,
      ...(e.tp ? { tp: e.tp.filter((m: string) => idx[m] != null).map((m: string) => idx[m]), pn: e.pn, pi: e.pi } : {}),
    })),
    layerOrder,
    layers: layersJson,
    absences,
    rules: { declared: rules.declared, allow: rules.allow, deny: rules.deny },
    deviations: { errors, exceptions, warnings: warningsJson },
    totals,
    externals: Object.entries(extCount).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 12).map(([name, count]) => ({ name, count })),
    langStats,
    cycles: cycles.map((grp) => grp.slice(0, 24).map((i) => files[i].p)),
    meta,
  };
}

export function writeBaseline(root: string, rules: string, update = false, bin?: string): string {
  root = path.resolve(root);
  const absRules = path.resolve(root, rules);
  if (!existsSync(absRules)) throw new Error(`rules file not found: ${absRules}`);
  runRipwire(root, [`--arch=${absRules}`, update ? "--baseline-update" : "--baseline"], { bin });
  return path.join(root, ".ripwire_arch_baseline");
}

export function renderBoard(model: Dict, templatePath?: string): string {
  const tpl = templatePath
    ? readFileSync(templatePath, "utf8")
    : readFileSync(new URL("../assets/board-template.html", import.meta.url), "utf8");
  const data = JSON.stringify(model).replace(/<\//g, "<\\/").replace(/<!--/g, "<\\!--");
  return tpl.split("__NAME__").join(model.name).replace("__DATA__", data);
}

export function renderMap(root: string, opts: { bin?: string } = {}): string {
  const dir = mkdtempSync(path.join(tmpdir(), "ripwire-map-"));
  try {
    const out = path.join(dir, "map.html");
    runRipwire(root, [`--html=${out}`], { bin: opts.bin, quiet: true });
    if (!existsSync(out)) throw new Error("ripwire --html produced no output file");
    return readFileSync(out, "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
