import { ElsieWorkerControls } from '@/components/office/ElsieWorkerControls';
import { createFileRoute } from "@tanstack/react-router";
import { RoomShell } from "@/components/office/RoomShell";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ClaudeBuildPanel } from "@/components/office/ClaudeBuildPanel";
import { CodexBuildPanel } from "@/components/office/CodexBuildPanel";
import { OfficeHealthPanel } from "@/components/office/OfficeHealthPanel";
import { ViewAccessPanel } from "@/components/office/ViewAccessPanel";
import { AssistantConnectionsPanel } from "@/components/office/AssistantConnectionsPanel";
import { RoomConnectionCheck } from "@/components/office/RoomConnectionCheck";
import { RoomBox } from "@/components/office/RoomLayout";

export const Route = createFileRoute("/_office/build-testing")({
  head: () => ({
    meta: [
      { title: "CanX Office" },
      { name: "description", content: "Owner-only CanX operations workspace." },
      { property: "og:title", content: "CanX Office" },
      { property: "og:description", content: "Owner-only CanX operations workspace." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: BuildTesting,
});

const GATES = [
  { name: "Brief", state: "Sample brief drafted" },
  { name: "Review findings", state: "Pending independent review" },
  { name: "Tests", state: "Not run" },
  { name: "Release gate", state: "Blocked — Phase 1 only" },
  { name: "Rollback plan", state: "To be documented" },
];

function BuildTesting() {
  return (
    <RoomShell>
      <div className="space-y-6">
        <RoomBox id="build-testing.codex" name="Codex builder"><div id="codex-builder"><CodexBuildPanel /></div></RoomBox>
        <RoomBox id="build-testing.claude" name="Claude builder"><div id="claude-builder"><ClaudeBuildPanel /></div></RoomBox>
        <RoomBox id="build-testing.connections" name="Assistant connections"><AssistantConnectionsPanel /></RoomBox>
        <RoomBox id="build-testing.view-access" name="View access"><ViewAccessPanel /></RoomBox>
        <RoomBox id="build-testing.health" name="Office health"><OfficeHealthPanel /></RoomBox>
        <ElsieWorkerControls />
        <RoomBox id="build-testing.room-check" name="Room connection check"><RoomConnectionCheck /></RoomBox>
        <RoomBox id="build-testing.examples" name="Planning examples — not live build status"><Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="text-base">Planning examples — not live build status</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {GATES.map((gate) => (
              <div key={gate.name} className="flex items-center justify-between rounded-lg border border-border/50 p-3">
                <span className="font-medium">{gate.name}</span>
                <span className="text-sm text-muted-foreground">{gate.state}</span>
              </div>
            ))}
          </CardContent>
        </Card></RoomBox>
      </div>
    </RoomShell>
  );
}
