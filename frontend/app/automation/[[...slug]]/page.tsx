"use client";

import { useEffect, useRef } from "react";
import Home from "@/app/page";
import { useAuth } from "@/hooks/useAuth";
import { useOS } from "@/hooks/useOS";
import { requestAutomation } from "@/lib/handoff";
import { parseAutomationLink } from "@/lib/automation/graph";

/** `/automation/{workflow}` and `/automation/{workflow}/runs/{run}?node=`: the links in failure alerts.
 *  Shows the desktop, opens the Automation app on that workflow (or run, focusing the failing node), then
 *  rewrites the URL to `/` so a reload does not reopen it. Guests land on the login like any other route. */
export default function AutomationDeepLink() {
  const { phase } = useAuth();
  const { launch, state } = useOS();
  const done = useRef(false);

  useEffect(() => {
    if (done.current || phase !== "authed" || !state.hydrated) return;
    done.current = true;
    const link = parseAutomationLink(window.location.pathname + window.location.search);
    if (link) {
      requestAutomation(link);
      launch("automation");
    }
    window.history.replaceState(null, "", "/");
  }, [phase, state.hydrated, launch]);

  return <Home />;
}
