import { useEffect, useRef, useState } from "react";
import type { Artifact } from "@flash/toolbox-contracts";
const remembered = new Map<string, "chat" | "preview">();
export function useMobileEditorPane(projectId: string, ready: boolean, artifact: Artifact | undefined, sourceHash: string | undefined, loaded: { artifactId: string; sourceHash: string } | undefined, preferChat: boolean) {
  const [pane, setPane] = useState<"chat" | "preview">("chat");
  const [unseen, setUnseen] = useState(false);
  const initialized = useRef(false), announced = useRef("");
  useEffect(() => {
    if (!ready || initialized.current) return;
    initialized.current = true;
    let stored = remembered.get(projectId);
    try {
      const value = sessionStorage.getItem(`flash:pane:${projectId}`);
      if (value === "chat" || value === "preview") stored = value;
    } catch {}
    setPane(preferChat ? "chat" : stored ?? (artifact ? "preview" : "chat"));
  }, [ready, artifact?.id, projectId]);
  useEffect(() => {
    if (!initialized.current || !artifact || loaded?.artifactId !== artifact.id || loaded.sourceHash !== sourceHash || announced.current === artifact.id) return;
    announced.current = artifact.id;
    if (pane === "chat") setUnseen(true);
  }, [artifact?.id, loaded?.artifactId, loaded?.sourceHash, sourceHash, pane]);
  const select = (value: "chat" | "preview") => {
    setPane(value);
    remembered.set(projectId, value);
    if (remembered.size > 100) remembered.delete(remembered.keys().next().value!);
    if (value === "preview") setUnseen(false);
    try { sessionStorage.setItem(`flash:pane:${projectId}`, value); } catch {}
  };
  return { pane, setPane: select, unseenPreview: unseen };
}
