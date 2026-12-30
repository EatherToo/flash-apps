import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate } from "react-router";
import { cloudApi } from "../infrastructure/cloud-api";
import type { CloudModel } from "../infrastructure/cloud-api";
import { useProductUI } from "../ui-state";

interface CloudSession {
  user: { id: string; email: string; emailVerified: boolean } | null;
  models: CloudModel[];
  selectedModel: CloudModel | null;
  setSelectedModel(id: string): void;
  refresh(): Promise<void>;
  signOut(): Promise<void>;
  loading: boolean;
}

const CloudSessionContext = createContext<CloudSession | null>(null);

export function CloudSessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<CloudSession["user"]>(null);
  const [models, setModels] = useState<CloudModel[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(
    useProductUI.getState().selected?.modelId ?? null,
  );
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();

  async function refresh() {
    setLoading(true);
    try {
      const session = await cloudApi.session();
      setUser(session?.user ?? null);
      if (session?.user) {
        const catalog = await cloudApi.models();
        setModels(catalog.models);
        setSelectedId(current =>
          current && catalog.models.some(model => model.id === current)
            ? current
            : catalog.models[0]?.id ?? null,
        );
      } else {
        setModels([]);
      }
    } catch {
      setUser(null);
      setModels([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    const onUnauthorized = () => {
      setUser(null);
      setModels([]);
      navigate("/login", { replace: true });
    };
    window.addEventListener("flash:unauthorized", onUnauthorized);
    return () => window.removeEventListener("flash:unauthorized", onUnauthorized);
  }, [navigate]);

  function setSelectedModel(id: string) {
    if (!models.some(model => model.id === id)) return;
    setSelectedId(id);
    useProductUI.getState().setSelected({ providerId: "cloud", modelId: id });
  }

  async function signOut() {
    try {
      await cloudApi.signOut();
    } catch {
      // The session may already be invalidated (for example after account deletion).
    }
    setUser(null);
    setModels([]);
    navigate("/login", { replace: true });
  }

  const selectedModel = models.find(model => model.id === selectedId) ?? models[0] ?? null;
  return (
    <CloudSessionContext.Provider value={{ user, models, selectedModel, setSelectedModel, refresh, signOut, loading }}>
      {children}
    </CloudSessionContext.Provider>
  );
}

export function useCloudSession(): CloudSession {
  const context = useContext(CloudSessionContext);
  if (!context) throw new Error("useCloudSession must be used inside CloudSessionProvider");
  return context;
}

export function RequireCloudAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useCloudSession();
  const navigate = useNavigate();
  useEffect(() => {
    if (!loading && !user) navigate("/login", { replace: true });
  }, [loading, user, navigate]);
  if (loading)
    return <main className="empty-state" role="status">正在连接云端服务…</main>;
  if (!user) return null;
  return <>{children}</>;
}
