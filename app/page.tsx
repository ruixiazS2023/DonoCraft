"use client";

import { useUiTranslation } from "./components/ui-language-provider";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useWorkspace } from "./components/workspace-provider";

function WorkspaceEntryPage() {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const router = useRouter();

  useEffect(() => {
    if (ws.loading) return;
    router.replace(
      !ws.project
        ? "/projects"
        : "/agent",
    );
  }, [router, ws.loading, ws.project, ws.state.view]);

  return (
    <div className="workbench-empty workspace-entry" role="status">
      {t("正在打开工作区")}</div>
  );
}

export default WorkspaceEntryPage;
