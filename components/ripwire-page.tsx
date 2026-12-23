import { useCallback, useEffect, useMemo, useState } from "react";
import { useBbContext } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

const API = "/api/v1/plugins/ripwire/http";
const PROJECT_KEY = "ripwire:selected-project";

type View = "board" | "map";

type ProjectRow = {
  id: string;
  name: string;
  root: string;
  rules: string | null;
};

type RipwireInfo = {
  path: string | null;
  version: string | null;
  supportsGraph: boolean;
  supportsBaseline: boolean;
  supportsHtml: boolean;
  source: string;
};

type ProjectsPayload = {
  projects: ProjectRow[];
  ripwire: RipwireInfo;
};

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

async function fetchProjects(): Promise<ProjectsPayload> {
  const response = await fetch(`${API}/projects`, { cache: "no-store" });
  const body = (await response.json().catch(() => null)) as (ProjectsPayload & { error?: string }) | null;
  if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
  if (!body || !Array.isArray(body.projects) || !body.ripwire) throw new Error("Unexpected response from /projects");
  return body;
}

function readStoredProject(): string {
  try {
    return localStorage.getItem(PROJECT_KEY) ?? "";
  } catch {
    return "";
  }
}

function storeProject(projectId: string): void {
  try {
    localStorage.setItem(PROJECT_KEY, projectId);
  } catch {
    // localStorage can be unavailable in a sandboxed frame.
  }
}

function initialProject(payload: ProjectsPayload, contextProjectId: string | null): string {
  const projects = payload.projects;
  const stored = readStoredProject();
  return (
    projects.find((project) => project.id === contextProjectId)?.id ??
    projects.find((project) => project.id === stored)?.id ??
    projects[0]?.id ??
    ""
  );
}

function LoadingVeil({ view, projectName }: { view: View; projectName: string }) {
  const label = view === "board" ? "architecture board" : "ripwire map";
  return (
    <div
      role="status"
      aria-live="polite"
      className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-6 bg-background/95 p-6 backdrop-blur-sm"
    >
      <div className="flex items-center gap-2 text-xs font-medium text-foreground">
        <Icon name="Loader" aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
        <span>
          Rendering {label} for <span className="font-semibold">{projectName}</span>…
        </span>
      </div>
      <div aria-hidden className="grid w-full max-w-xl grid-cols-2 gap-3 sm:grid-cols-3">
        {[2, 3, 2].map((rows, col) => (
          <div
            key={col}
            className="rounded-xl border border-border bg-card/70 p-3"
            style={{ animationDelay: `${col * 140}ms` }}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <div
                className="h-2 w-1/2 animate-pulse rounded-full bg-muted motion-reduce:animate-none"
                style={{ animationDelay: `${col * 120}ms` }}
              />
              <div
                className="h-2 w-6 animate-pulse rounded-full bg-muted/70 motion-reduce:animate-none"
                style={{ animationDelay: `${col * 120 + 80}ms` }}
              />
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {Array.from({ length: rows * 4 }, (_, tile) => (
                <div
                  key={tile}
                  className={cn(
                    "animate-pulse rounded-sm motion-reduce:animate-none",
                    tile % 7 === 0 ? "bg-destructive/35" : tile % 4 === 0 ? "bg-amber-400/35" : "bg-primary/25",
                  )}
                  style={{
                    height: `${8 + ((tile * 7 + col * 5) % 16)}px`,
                    animationDelay: `${(col * 4 + tile) * 45}ms`,
                  }}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
      <div aria-hidden className="h-1 w-48 overflow-hidden rounded-full bg-muted">
        <div className="h-full w-1/2 animate-pulse rounded-full bg-primary/70 motion-reduce:animate-none" />
      </div>
    </div>
  );
}

export function RipwirePage() {
  const context = useBbContext();
  const [payload, setPayload] = useState<ProjectsPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadNonce, setLoadNonce] = useState(0);
  const [projectId, setProjectId] = useState("");
  const [tab, setTab] = useState<View>("board");
  const [visited, setVisited] = useState<Record<View, boolean>>({ board: true, map: false });
  const [refresh, setRefresh] = useState<Record<View, number>>({ board: 0, map: 0 });
  const [loading, setLoading] = useState<Record<View, boolean>>({ board: true, map: false });

  useEffect(() => {
    let alive = true;
    setLoadError(null);
    void fetchProjects()
      .then((next) => {
        if (!alive) return;
        setPayload(next);
        setProjectId((current) => {
          if (next.projects.some((project) => project.id === current)) return current;
          return initialProject(next, context.projectId);
        });
      })
      .catch((cause) => {
        if (!alive) return;
        setLoadError(errorText(cause));
      });
    return () => {
      alive = false;
    };
  }, [context.projectId, loadNonce]);

  const projects = payload?.projects ?? [];
  const project = useMemo(
    () => projects.find((item) => item.id === projectId) ?? null,
    [projects, projectId],
  );

  const chooseProject = useCallback((next: string) => {
    if (next === projectId) return;
    setProjectId(next);
    storeProject(next);
    // Keep only the active view mounted across a project switch: generating the
    // hidden view too would run a second ripwire pass and add memory pressure.
    setVisited((current) => ({
      board: tab === "board" ? current.board : false,
      map: tab === "map" ? current.map : false,
    }));
    setLoading({ board: true, map: true });
  }, [projectId, tab]);

  const chooseTab = useCallback((next: string) => {
    if (next !== "board" && next !== "map") return;
    setTab(next);
    setVisited((current) => (current[next] ? current : { ...current, [next]: true }));
    setLoading((current) => (current[next] ? current : { ...current, [next]: true }));
  }, []);

  const refreshActive = useCallback(() => {
    setRefresh((current) => ({ ...current, [tab]: Date.now() }));
    setLoading((current) => ({ ...current, [tab]: true }));
  }, [tab]);

  const srcFor = useCallback(
    (view: View) =>
      `${API}/${view}?projectId=${encodeURIComponent(projectId)}&refresh=${refresh[view]}`,
    [projectId, refresh],
  );

  const ripwire = payload?.ripwire ?? null;

  return (
    <Tabs value={tab} onValueChange={chooseTab} className="flex h-full min-h-0 flex-1 flex-col">
      <header className="shrink-0 border-b border-border px-3 py-1.5 md:px-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <TabsList className="h-8">
            <TabsTrigger value="board" className="h-6 gap-1.5 px-2.5 text-xs">
              <Icon name="Columns" aria-hidden className="size-3.5" />
              Board
            </TabsTrigger>
            <TabsTrigger value="map" className="h-6 gap-1.5 px-2.5 text-xs">
              <Icon name="Workflow" aria-hidden className="size-3.5" />
              Map
            </TabsTrigger>
          </TabsList>
          <label className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className="sr-only">Project</span>
            <select
              aria-label="Project"
              value={projectId}
              onChange={(event) => chooseProject(event.target.value)}
              disabled={projects.length === 0}
              className="h-8 max-w-[240px] rounded-lg border border-border bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
            >
              {projects.length === 0 ? <option value="">No local projects</option> : null}
              {projects.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={refreshActive}
            disabled={!project}
            title={`Regenerate the ${tab} from the repository`}
            className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
          >
            <Icon name="RefreshCw" aria-hidden className="size-3.5" />
            Refresh
          </button>
        </div>
        {project ? (
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span className="min-w-0 truncate" title={project.root}>
              {project.root}
            </span>
            <span aria-hidden>·</span>
            <span>{project.rules ? `rules: ${project.rules}` : "no rules file detected — metrics and lint only"}</span>
            {ripwire?.version ? (
              <>
                <span aria-hidden>·</span>
                <span>ripwire {ripwire.version}</span>
              </>
            ) : null}
          </div>
        ) : null}
        {ripwire && !ripwire.path ? (
          <p role="alert" className="mt-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            ripwire binary not found. Install it with <code className="font-mono">bb ripwire install</code> (or set RIPWIRE_BIN), then reload this page.
          </p>
        ) : null}
      </header>

      {loadError ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <div role="alert" className="grid max-w-md gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-xs text-destructive">
            <span className="flex items-start gap-2">
              <Icon name="AlertTriangle" aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span>{loadError}</span>
            </span>
            <button
              type="button"
              onClick={() => setLoadNonce((value) => value + 1)}
              className="justify-self-start rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
            >
              Retry
            </button>
          </div>
        </div>
      ) : payload === null ? (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 p-6 text-xs text-muted-foreground" role="status" aria-live="polite">
          <Icon name="Loader" aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
          Loading projects…
        </div>
      ) : projects.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <p className="max-w-md rounded-xl border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
            No projects with a local source folder on this BB server machine. Add a project or open one from this machine and reload.
          </p>
        </div>
      ) : (
        <>
          {(["board", "map"] as const).map((view) =>
            visited[view] ? (
              <TabsContent
                key={view}
                value={view}
                forceMount
                className={cn(
                  "mt-0 flex min-h-0 flex-1 flex-col overflow-hidden",
                  tab !== view && "hidden",
                )}
              >
                {projectId ? (
                  <div className="relative flex min-h-0 flex-1">
                    <iframe
                      key={`${view}:${projectId}:${refresh[view]}`}
                      title={`${view === "board" ? "Architecture board" : "Ripwire map"} — ${project?.name ?? projectId}`}
                      src={srcFor(view)}
                      onLoad={() =>
                        setLoading((current) => (current[view] ? { ...current, [view]: false } : current))
                      }
                      className="h-full min-h-0 w-full flex-1 border-0 bg-background"
                    />
                    {loading[view] ? <LoadingVeil view={view} projectName={project?.name ?? "project"} /> : null}
                  </div>
                ) : null}
              </TabsContent>
            ) : null,
          )}
        </>
      )}
    </Tabs>
  );
}
