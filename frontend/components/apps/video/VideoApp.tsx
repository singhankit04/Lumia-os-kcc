"use client";

import { LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { onOpenProject, takePendingProject } from "@/lib/handoff";
import type { VideoProject } from "@/lib/video/types";
import ProjectLauncher from "./ProjectLauncher";
import VideoEditor from "./VideoEditor";
import { useTimelineStore } from "./useTimelineStore";

/** Lumia Studio: project launcher, then the editor for the chosen project. */
export default function VideoApp() {
  const [openId, setOpenId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const open = useCallback(async (id: string) => {
    setLoading(true);
    setNotice(null);
    try {
      const project = await api.get<VideoProject>(`/api/video/projects/${id}`);
      useTimelineStore.getState().load(project);
      setOpenId(id);
    } catch (e) {
      setNotice(e instanceof Error ? `Could not open the project: ${e.message}` : "Could not open the project.");
      setOpenId(null);
    } finally {
      setLoading(false);
    }
  }, []);

  // "Open in Studio" from a chat, or a request that arrived before this window mounted.
  useEffect(() => {
    // Take the pending id inside the frame callback so a cancelled (strict-mode) pass does not consume it.
    const raf = requestAnimationFrame(() => {
      const id = takePendingProject("video");
      if (id) void open(id);
    });
    const off = onOpenProject("video", (id) => void open(id));
    return () => {
      cancelAnimationFrame(raf);
      off();
    };
  }, [open]);

  if (loading) {
    return (
      <div className="grid h-full place-items-center text-[13px] text-fg-2" role="status">
        <span className="flex items-center gap-2"><LoaderCircle size={15} className="animate-spin" /> Opening project…</span>
      </div>
    );
  }
  if (openId) return <VideoEditor onBack={() => setOpenId(null)} />;
  return <ProjectLauncher onOpen={(id) => void open(id)} notice={notice} />;
}
