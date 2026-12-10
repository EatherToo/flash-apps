import { create } from "zustand";
import { preferences } from "./infrastructure/preferences";
interface Preferences {
  collapsed: boolean;
  settingsOpen: boolean;
  selected: { providerId: string; modelId: string } | null;
  toast: string | null;
  databaseOutdated: boolean;
  setDatabaseOutdated(value: boolean): void;
  setCollapsed(value: boolean): void;
  setSettingsOpen(value: boolean): void;
  setSelected(value: { providerId: string; modelId: string } | null): void;
  notify(text: string | null): void;
}
export const useProductUI = create<Preferences>((set) => ({
  collapsed: preferences.sidebarCollapsed.read(),
  selected: preferences.selectedModel.read(),
  settingsOpen: false,
  toast: null,
  databaseOutdated: false,
  setDatabaseOutdated: (databaseOutdated) => set({ databaseOutdated }),
  setCollapsed: (collapsed) => {
    preferences.sidebarCollapsed.write(collapsed);
    set({ collapsed });
  },
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setSelected: (selected) => {
    preferences.selectedModel.write(selected);
    set({ selected });
  },
  notify: (toast) => set({ toast }),
}));
