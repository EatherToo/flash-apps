import { create } from "zustand";
import { preferences } from "./infrastructure/preferences";
interface Preferences {
  collapsed: boolean;
  settingsOpen: boolean;
  settingsSection: "models" | "data";
  selected: { providerId: string; modelId: string } | null;
  toast: string | null;
  databaseOutdated: boolean;
  setDatabaseOutdated(value: boolean): void;
  setCollapsed(value: boolean): void;
  setSettingsOpen(value: boolean, section?: "models" | "data"): void;
  setSettingsSection(value: "models" | "data"): void;
  setSelected(value: { providerId: string; modelId: string } | null): void;
  notify(text: string | null): void;
}
export const useProductUI = create<Preferences>((set) => ({
  collapsed: preferences.sidebarCollapsed.read(),
  selected: preferences.selectedModel.read(),
  settingsOpen: false,
  settingsSection: "models",
  toast: null,
  databaseOutdated: false,
  setDatabaseOutdated: (databaseOutdated) => set({ databaseOutdated }),
  setCollapsed: (collapsed) => {
    preferences.sidebarCollapsed.write(collapsed);
    set({ collapsed });
  },
  setSettingsOpen: (settingsOpen, section = "models") => set({ settingsOpen, ...(settingsOpen ? { settingsSection: section } : {}) }),
  setSettingsSection: (settingsSection) => set({ settingsSection }),
  setSelected: (selected) => {
    preferences.selectedModel.write(selected);
    set({ selected });
  },
  notify: (toast) => set({ toast }),
}));
