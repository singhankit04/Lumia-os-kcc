"use client";

import { useCallback, useEffect, useState } from "react";
import { onOpenProject, takePendingProject } from "@/lib/handoff";
import { describeError, ideApi } from "./ideApi";
import ProjectLauncher from "./ProjectLauncher";
import type { IDEProject } from "./types";
import Workspace from "./Workspace";

/** Lumia IDE: pick or create a project, then work in the sandbox with the agent. */
export default function IDEApp() {
  const [project, setProject] = useState<IDEProject | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // A project requested by another app ("Open in IDE" on a chat tool card).
  const openById = useCallback((id: string) => {
    ideApi
      .get(id)
      .then((p) => {
        setNotice(null);
        setProject(p);
      })
      .catch((e) => setNotice(`Could not open that project: ${describeError(e).message}`));
  }, []);

  useEffect(() => {
    const pending = takePendingProject("ide");
    if (pending) openById(pending);
    return onOpenProject("ide", openById);
  }, [openById]);

  if (!project) return <ProjectLauncher onOpen={setProject} notice={notice} />;
  // `key` gives each project its own panels, terminals and editor state.
  return <Workspace key={project.id} project={project} onBack={() => setProject(null)} />;
}
