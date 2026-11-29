"use client";

import dynamic from "next/dynamic";
import { APPS } from "@/lib/apps";
import type { AppId } from "@/lib/types";
import ChatApp from "./ChatApp";

function Loading() {
  return (
    <div className="grid h-full place-items-center text-[13px] text-fg-2" role="status">
      Loading…
    </div>
  );
}

/* Heavy apps (editor, terminal, video player) load on first open. */
const IDEApp = dynamic(() => import("./ide/IDEApp"), { ssr: false, loading: Loading });
const VideoApp = dynamic(() => import("./video/VideoApp"), { ssr: false, loading: Loading });
const DocsApp = dynamic(() => import("./agents/DocsApp"), { ssr: false, loading: Loading });
const FilesApp = dynamic(() => import("./agents/FilesApp"), { ssr: false, loading: Loading });
const MemoryApp = dynamic(() => import("./agents/MemoryApp"), { ssr: false, loading: Loading });
const SettingsApp = dynamic(() => import("./agents/SettingsApp"), { ssr: false, loading: Loading });
const AutomationApp = dynamic(() => import("./automation/AutomationApp"), { ssr: false, loading: Loading });
const BrowserApp = dynamic(() => import("./browser/BrowserApp"), { ssr: false, loading: Loading });

/* Agent workspaces: each owns its layout, toolbar and empty state on top of the shared agent session. */
const AssistantApp = dynamic(() => import("./assistant/AssistantApp"), { ssr: false, loading: Loading });
const ResearchApp = dynamic(() => import("./research/ResearchApp"), { ssr: false, loading: Loading });
const DataApp = dynamic(() => import("./data/DataApp"), { ssr: false, loading: Loading });
const DesignerApp = dynamic(() => import("./designer/DesignerApp"), { ssr: false, loading: Loading });
const CrewApp = dynamic(() => import("./crew/CrewApp"), { ssr: false, loading: Loading });
const CreateApp = dynamic(() => import("./create/CreateApp"), { ssr: false, loading: Loading });

/** The content of an app window, chosen by the app's kind. */
export function AppView({ appId }: { appId: AppId }) {
  switch (APPS[appId].kind) {
    case "ide":
      return <IDEApp />;
    case "video":
      return <VideoApp />;
    case "docs":
      return <DocsApp />;
    case "files":
      return <FilesApp />;
    case "memory":
      return <MemoryApp />;
    case "settings":
      return <SettingsApp />;
    case "assistant":
      return <AssistantApp />;
    case "research":
      return <ResearchApp />;
    case "data":
      return <DataApp />;
    case "designer":
      return <DesignerApp />;
    case "crew":
      return <CrewApp />;
    case "create":
      return <CreateApp />;
    case "browser":
      return <BrowserApp />;
    case "automation":
      return <AutomationApp />;
    default:
      return <ChatApp appId={appId} />;
  }
}
