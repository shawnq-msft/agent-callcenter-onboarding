import { useCallback, useEffect, useState } from "react";
import { Sidebar, type NavTab } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { api } from "./lib/api";
import type {
  Blueprint,
  CanaryRolloutState,
  EvalRunSummary,
  HealthResponse,
  PRRecord,
  ProjectMetadata,
  SpoilerCheckReport
} from "./lib/types";
import { BlueprintStudioPage } from "./pages/BlueprintStudioPage";
import { EvalDashboardPage } from "./pages/EvalDashboardPage";
import { ImproveAndCanaryPage } from "./pages/ImproveAndCanaryPage";
import { OnboardingPage } from "./pages/OnboardingPage";
import { SimulatorPage } from "./pages/SimulatorPage";

export function App() {
  const [activeTab, setActiveTab] = useState<NavTab>("onboarding");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [projects, setProjects] = useState<ProjectMetadata[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);

  const [blueprint, setBlueprint] = useState<Blueprint | null>(null);
  const [spoilerCheck, setSpoilerCheck] = useState<SpoilerCheckReport | null>(null);
  const [canaryState, setCanaryState] = useState<CanaryRolloutState | null>(null);
  const [runs, setRuns] = useState<EvalRunSummary[]>([]);
  const [prs, setPrs] = useState<PRRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const [simGitRef, setSimGitRef] = useState<string | undefined>(undefined);

  const loadProjectDetails = useCallback(async (projectId: string) => {
    setLoading(true);
    try {
      const [projRes, runsRes, prsRes] = await Promise.all([
        api.getProject(projectId),
        api.listEvalRuns(projectId),
        api.listPRs(projectId)
      ]);
      setBlueprint(projRes.blueprint);
      setSpoilerCheck(projRes.spoilerCheck);
      setCanaryState(projRes.canary);
      setRuns(runsRes.runs);
      setPrs(prsRes.prs);
    } catch {
      setBlueprint(null);
      setSpoilerCheck(null);
      setCanaryState(null);
      setRuns([]);
      setPrs([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshProjects = useCallback(
    async (preferProjectId?: string) => {
      setLoading(true);
      try {
        const [h, pRes] = await Promise.all([api.getHealth(), api.listProjects()]);
        setHealth(h);
        setProjects(pRes.projects);
        const nextId =
          preferProjectId ??
          (selectedProjectId && pRes.projects.some((p) => p.id === selectedProjectId)
            ? selectedProjectId
            : (pRes.projects[0]?.id ?? null));
        setSelectedProjectId(nextId);
        if (nextId) {
          await loadProjectDetails(nextId);
        }
      } finally {
        setLoading(false);
      }
    },
    [loadProjectDetails, selectedProjectId]
  );

  useEffect(() => {
    void refreshProjects();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSelectProject = (id: string) => {
    setSelectedProjectId(id);
    void loadProjectDetails(id);
  };

  const handleOpenSimulatorWithRef = (gitRef?: string) => {
    setSimGitRef(gitRef);
    setActiveTab("simulator");
  };

  const openPrCount = prs.filter((p) => p.status === "open").length;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-950 text-slate-100">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        openPrCount={openPrCount}
        canaryWeightPercent={canaryState?.canaryWeightPercent ?? 0}
      />
      <div className="flex flex-1 flex-col min-w-0">
        <TopBar
          health={health}
          projects={projects}
          selectedProjectId={selectedProjectId}
          onSelectProject={handleSelectProject}
          canaryState={canaryState}
          onRefresh={() => void refreshProjects()}
          loading={loading}
        />

        <main className="flex-1 overflow-y-auto p-6">
          <div className="mx-auto max-w-[1440px]">
            {activeTab === "onboarding" && (
              <OnboardingPage
                projects={projects}
                selectedProjectId={selectedProjectId}
                currentBlueprint={blueprint}
                currentSpoilerCheck={spoilerCheck}
                onProjectCreated={async (pid) => {
                  await refreshProjects(pid);
                }}
                onSelectProject={handleSelectProject}
                onNavigateTab={(tab) => setActiveTab(tab)}
              />
            )}

            {activeTab === "studio" && (
              <BlueprintStudioPage
                projectId={selectedProjectId}
                blueprint={blueprint}
                spoilerCheck={spoilerCheck}
                onBlueprintUpdated={async () => {
                  if (selectedProjectId) await loadProjectDetails(selectedProjectId);
                }}
                onOpenSimulator={handleOpenSimulatorWithRef}
                onOpenPRs={() => setActiveTab("improve")}
              />
            )}

            {activeTab === "simulator" && (
              <SimulatorPage
                projectId={selectedProjectId}
                blueprint={blueprint}
                prs={prs}
                canaryState={canaryState}
                initialGitRef={simGitRef}
                onTelemetryRefresh={() => {
                  if (selectedProjectId) void loadProjectDetails(selectedProjectId);
                }}
              />
            )}

            {activeTab === "eval" && (
              <EvalDashboardPage
                projectId={selectedProjectId}
                blueprint={blueprint}
                prs={prs}
                runs={runs}
                onRunsChanged={async () => {
                  if (selectedProjectId) await loadProjectDetails(selectedProjectId);
                }}
              />
            )}

            {activeTab === "improve" && (
              <ImproveAndCanaryPage
                projectId={selectedProjectId}
                blueprint={blueprint}
                prs={prs}
                canaryState={canaryState}
                onRefreshAll={async () => {
                  if (selectedProjectId) await loadProjectDetails(selectedProjectId);
                }}
                onOpenSimulatorWithRef={handleOpenSimulatorWithRef}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

export default App;
