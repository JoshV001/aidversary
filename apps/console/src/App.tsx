import { ReactNode, useEffect, useState } from "react";
import { Route, Routes } from "react-router-dom";
import { fetchAuthStatus, subscribeAuth, token, usesLocalAuth, type AuthStatus } from "./auth";
import { AppLayout } from "./components/Layout";
import { apiUrl } from "./config";
import { AgentMapPage } from "./pages/AgentMapPage";
import { BenchmarkPage } from "./pages/BenchmarkPage";
import { AuditPage } from "./pages/AuditPage";
import { Callback } from "./pages/Callback";
import {
  AgentsHub,
  AuditHub,
  ChainsHub,
  DetectionHub,
  ExportsHub,
  FeaturePage,
  FindingsHub,
  GovernanceHub,
  LabHub,
  OperatorStatusHub,
  OrgKillPage,
  ProofsHub,
  RetestsHub,
  SandboxesHub,
  UsagePage,
} from "./pages/FeaturePage";
import { EvalHub } from "./pages/EvalHub";
import { FindingDetail } from "./pages/FindingDetail";
import { VectorHub } from "./pages/VectorHub";
import { Login } from "./pages/Login";
import { MissionCreate } from "./pages/MissionCreate";
import { MissionDetail } from "./pages/MissionDetail";
import { MissionList } from "./pages/MissionList";
import { GrcCoveragePage } from "./pages/GrcCoveragePage";
import { OrgPage } from "./pages/OrgPage";
import { Setup } from "./pages/Setup";

function RequireAuth({ children }: { children: ReactNode }) {
  const [, bump] = useState(0);
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [setupDone, setSetupDone] = useState(false);

  useEffect(() => subscribeAuth(() => bump((value) => value + 1)), []);

  useEffect(() => {
    let cancelled = false;
    fetchAuthStatus(apiUrl)
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch((error: unknown) => {
        if (!cancelled) setStatusError(error instanceof Error ? error.message : "Could not read sign-in status");
      });
    return () => {
      cancelled = true;
    };
  }, [setupDone]);

  if (statusError) return <Login />;
  if (!status) {
    return (
      <div className="shell shell-brand">
        <div className="atmosphere" aria-hidden="true" />
        <main className="hero-stage">
          <p className="hero-copy">Checking install status…</p>
        </main>
      </div>
    );
  }
  if (usesLocalAuth() && status.needsSetup) {
    return (
      <Setup
        onComplete={() => {
          setSetupDone(true);
          setStatus({ ...status, initialized: true, needsSetup: false });
        }}
      />
    );
  }
  if (!token()) return <Login setupDone={setupDone} />;
  return <>{children}</>;
}

export function App() {
  return (
    <Routes>
      <Route path="/callback" element={<Callback />} />
      <Route
        element={
          <RequireAuth>
            <AppLayout />
          </RequireAuth>
        }
      >
        <Route index element={<MissionList />} />
        <Route path="missions" element={<MissionList />} />
        <Route path="missions/new" element={<MissionCreate />} />
        <Route path="missions/:id" element={<MissionDetail />} />
        <Route path="missions/:id/audit" element={<AuditPage />} />
        <Route path="missions/:id/map" element={<AgentMapPage />} />
        <Route path="agent-map" element={<AgentMapPage />} />
        <Route path="missions/:id/findings/:findingId" element={<FindingDetail />} />
        <Route path="findings" element={<FindingsHub />} />
        <Route path="audit" element={<AuditHub />} />
        <Route path="grc" element={<GrcCoveragePage />} />
        <Route path="exports" element={<ExportsHub />} />
        <Route path="org" element={<OrgPage />} />
        <Route path="org/members" element={<OrgPage />} />
        <Route path="org/profiles" element={<OrgPage />} />
        <Route path="org/keys" element={<OrgPage />} />
        <Route path="org/usage" element={<UsagePage />} />
        <Route path="org/kill" element={<OrgKillPage />} />
        <Route path="agents" element={<AgentsHub />} />
        <Route path="sandboxes" element={<SandboxesHub />} />
        <Route path="lab" element={<LabHub />} />
        <Route path="chains" element={<ChainsHub />} />
        <Route path="retests" element={<RetestsHub />} />
        <Route path="proofs" element={<ProofsHub />} />
        <Route path="platform/detection" element={<DetectionHub />} />
        <Route path="platform/gateway" element={<OperatorStatusHub featureId="gateway" />} />
        <Route path="platform/proxy" element={<OperatorStatusHub featureId="proxy" />} />
        <Route path="platform/broker" element={<OperatorStatusHub featureId="broker" />} />
        <Route path="platform/orchestrator" element={<OperatorStatusHub featureId="orchestrator" />} />
        <Route path="platform/eval" element={<EvalHub />} />
        <Route path="platform/benchmark" element={<BenchmarkPage />} />
        <Route path="platform/:featureId" element={<FeaturePage />} />
        <Route path="deploy/compose" element={<OperatorStatusHub featureId="compose" />} />
        <Route path="deploy/openshell" element={<OperatorStatusHub featureId="openshell" />} />
        <Route path="deploy/spiffe" element={<OperatorStatusHub featureId="spiffe" />} />
        <Route path="deploy/:featureId" element={<FeaturePage />} />
        <Route path="governance/roe" element={<GovernanceHub kind="roe" />} />
        <Route path="governance/dpa" element={<GovernanceHub kind="dpa" />} />
        <Route path="governance/vector" element={<VectorHub />} />
        <Route path="governance/:featureId" element={<FeaturePage />} />
      </Route>
    </Routes>
  );
}
