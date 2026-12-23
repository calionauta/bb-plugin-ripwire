import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assignLayers, bestSystemRipwire, buildBoard, externalKey, inspectRipwire, parseArchXml, parseGraphDoc,
  parseRules, renderBoard, renderMap, ruleViolates, which, writeBaseline,
} from "../src/engine.ts";

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "ripwire-board-test-"));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return dir;
}

test("parseArchXml reads violations, rules, metrics and pain modules", () => {
  const xml = `<!-- x --><arch schema="ripwire.arch/v1" violations="2" baselined="1" no_file_edges="go">
    <v from="a/x.ts" to="b/y.ts" fromLayer="a" toLayer="b"/>
    <v from="a/z.ts" to="b/y.ts" fromLayer="a" toLayer="b" baselined="1"/>
    <rule text="deny a -&gt; b" verdict="deny" rule="a->b"/>
    <metrics modules="41" zone_pain="2" propagation_cost="0.019"/>
    <m path="." ca="0" ce="0" zone="n/a"/>
    <m path="clients" ca="3" ce="2" zone="pain" I="0.40" A="0.20" D="0.80"/>
    <m path="dead" ca="0" ce="0" zone="useless"/>
  </arch>`;
  const a = parseArchXml(xml);
  assert.equal(a.violations.length, 2);
  assert.equal(a.violations[1].baselined, true);
  assert.equal(a.rules.length, 1);
  assert.equal(a.metrics.propagation_cost, "0.019");
  assert.equal(a.moduleRows, 3);
  assert.deepEqual(a.pain.map((p: any) => p.path), ["clients", "dead"]);
});

test("parseGraphDoc maps ids to paths and rejects wrong schema/role", () => {
  const doc = {
    schema: "ripwire.graph/v1", role: "import", schemaVersion: 1,
    nodes: [{ id: 1, path: "a/x.ts", lang: "ts" }, { id: 2, path: "b/y.ts", lang: "ts" }],
    edges: [{ from: 1, to: 2, role: "import" }],
    languages: [{ lang: "ts", fileEdges: "ok" }],
    omitted: { unresolvedImports: 2 },
  };
  const g = parseGraphDoc(doc)!;
  assert.ok(g.pairs.has("a/x.ts\0b/y.ts"));
  assert.equal(g.langByPath["a/x.ts"], "ts");
  assert.equal(g.edges, 1);
  assert.equal(g.omitted.unresolvedImports, 2);
  assert.equal(parseGraphDoc({ ...doc, schema: "other/v1" }), null);
  assert.equal(parseGraphDoc({ ...doc, schema: "ripwire.graph/v2" }), null);
  assert.equal(parseGraphDoc({ ...doc, role: "call" }), null);
  assert.equal(parseGraphDoc({ ...doc, role: undefined }), null);
});

test("rules mirror ripwire: first layer wins, deny wins, allow is a whitelist", () => {
  const dir = fixture({
    "rules.txt": "layer a = a/\nlayer b = b/\nlayer c = c/\ndeny a -> b\nallow c -> a\n",
  });
  try {
    const rules = parseRules(path.join(dir, "rules.txt"));
    const files = [{ p: "a/x.ts" }, { p: "b/y.ts" }, { p: "c/z.ts" }, { p: "root.ts" }];
    assignLayers(files, rules);
    assert.deepEqual(files.map((f: any) => f.layer), ["a", "b", "c", null]);
    assert.equal(ruleViolates("a", "b", rules), true);
    assert.equal(ruleViolates("a", "c", rules), false);
    assert.equal(ruleViolates("c", "b", rules), true);
    assert.equal(ruleViolates("c", "a", rules), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("external key helpers", () => {
  assert.equal(externalKey("react/jsx-runtime", "ts"), "react");
  assert.equal(externalKey("@scope/pkg/sub", "ts"), "@scope/pkg");
  assert.equal(externalKey("pkg.sub.mod", "py"), "pkg");
  assert.equal(externalKey("github.com/acme/proj/x", "go"), "github.com/acme/proj");
});

const supportedBin = bestSystemRipwire();
const hasRipwire = Boolean(supportedBin && inspectRipwire(supportedBin).supportsGraph && inspectRipwire(supportedBin).supportsBaseline);

test("e2e TS fixture: graph edges, layers, baseline exceptions, HTML render", { skip: !hasRipwire }, () => {
  const dir = fixture({
    "rules.txt": "layer a = a/\nlayer b = b/\ndeny a -> b\n",
    "a/x.ts": 'import { y } from "../b/y";\nexport const x = y;\n',
    "b/y.ts": "export const y = 2;\n",
  });
  try {
    const rules = path.join(dir, "rules.txt");
    const m = buildBoard(dir, { rules, lint: false });
    assert.equal(m.meta.graph.source, "ripwire --dump-graph --role=import");
    assert.equal(m.edges.length, 1);
    assert.equal(m.edges[0].st, "forbidden");
    assert.equal(m.totals.errors, 1);
    assert.equal(m.totals.score, 50);

    const html = renderBoard(m);
    assert.ok(html.includes('"hasRules":true'));
    assert.ok(html.includes('data-mode="iso"'));
    assert.ok(html.includes('Flat 2D'));
    assert.ok(html.includes('aria-pressed="true"'));
    assert.ok(html.includes('id="exportPng"'));
    assert.ok(html.includes('id="zoomIn"') && html.includes('id="zoomOut"') && html.includes('id="zoomReset"'));
    assert.ok(html.includes('function buildFlatModuleOverview') && html.includes('function buildIsoModuleOverview'));
    assert.ok(html.includes("act === 'clear-module'") && html.includes("kind === 'module'"));
    assert.ok(!html.includes("__NAME__") && !html.includes("__DATA__"));

    writeBaseline(dir, rules);
    assert.ok(existsSync(path.join(dir, ".ripwire_arch_baseline")));
    const m2 = buildBoard(dir, { rules, lint: false });
    assert.equal(m2.totals.errors, 0);
    assert.equal(m2.totals.exceptions, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const hasGo = Boolean(which("go"));

test("e2e Go fixture uses go list package edges", { skip: !hasRipwire || !hasGo }, () => {
  const dir = fixture({
    "go.mod": "module example.com/fix\n\ngo 1.22\n",
    "rules.txt": "layer a = a/\nlayer b = b/\ndeny a -> b\n",
    "a/a.go": 'package a\n\nimport "example.com/fix/b"\n\nvar raw = `import "example.com/fix/c"`\nvar rune = \'"\'\nvar X = b.Y\n',
    "b/b.go": "package b\n\nvar Y = 2\n",
    "c/c.go": "package c\n\nvar Z = 3\n",
  });
  try {
    const m = buildBoard(dir, { rules: path.join(dir, "rules.txt"), lint: false });
    assert.equal(m.meta.go.method, "go list");
    assert.equal(m.meta.go.parserErrors, 0);
    const goEdges = m.edges.filter((e: any) => e.lg === "go");
    assert.equal(goEdges.length, 1, "raw-string fake import must not become an edge");
    assert.equal(m.files[goEdges[0].t].p, "b/b.go");
    assert.equal(goEdges[0].st, "forbidden");
    assert.equal(goEdges[0].vw, 1);
    assert.ok(Array.isArray(goEdges[0].tp) && goEdges[0].tp.length >= 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("e2e map: ripwire --html produces a self-contained map document", { skip: !hasRipwire || !inspectRipwire(supportedBin!).supportsHtml }, () => {
  const dir = fixture({
    "a.ts": "export function a(n: number): number { return n + 1; }\n",
    "b.ts": 'import { a } from "./a";\nexport function b(n: number): number { return a(n) * 2; }\n',
  });
  try {
    const html = renderMap(dir, { bin: supportedBin! });
    assert.ok(html.startsWith("<!DOCTYPE html>"));
    assert.ok(html.includes("<html"));
    assert.ok(!/<script\s+src=/i.test(html));
    assert.ok(!/<link[^>]+href=["']https?:/i.test(html));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
