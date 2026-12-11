import { lazy, Suspense, useState, useEffect } from "react";
import { Link, Outlet, useLocation, useMatch } from "react-router";
import { useLiveQuery } from "dexie-react-hooks";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ChevronRight,
  Grid2X2,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Settings2,
  X,
  Zap,
} from "lucide-react";
import { database } from "./infrastructure/app-context";
import { useProductUI } from "./ui-state";
import { runDeletionJobs, garbageCollectBlobs } from "@flash/toolbox-core";
import { OfflineStatus } from "./OfflineStatus";
import { BackupReminder } from "./BackupReminder";
import { InstallOffer } from "./platform/InstallOffer";
const Settings = lazy(() =>
  import("./settings/Settings").then((module) => ({ default: module.Settings })),
);
export interface ShellContext {
  toolbarMount: HTMLDivElement | null;
}
export function Shell() {
  const ui = useProductUI(),
    location = useLocation(),
    edit = useMatch("/projects/:projectId/edit"),
    [mobile, setMobile] = useState(false),
    [toolbarMount, setToolbarMount] = useState<HTMLDivElement | null>(null);
  const project = useLiveQuery(
    () => (edit ? database.projects.get(edit.params.projectId!) : undefined),
    [edit?.params.projectId],
  );
  const count =
    useLiveQuery(() =>
      database.projects.filter((project) => !project.deletedAt).count(),
    ) ?? 0;
  useEffect(() => {
    void runDeletionJobs(database).catch(() => {});
    void garbageCollectBlobs(database).catch(() => {});
  }, []);
  const navigation = (
    <>
      <Link
        className="brand"
        to="/"
        aria-label="Flash 首页"
        onClick={() => setMobile(false)}
      >
        <span>
          <Zap size={21} fill="currentColor" />
        </span>
        <span className="brand-name">Flash</span>
      </Link>
      <nav aria-label="主导航">
        <Link
          to="/"
          className={location.pathname === "/" ? "selected" : ""}
          aria-label="我的应用"
          onClick={() => setMobile(false)}
        >
          <Grid2X2 size={18} />
          <span className="nav-label">我的应用</span>
          <span className="nav-count">{count}</span>
        </Link>
        <Link
          to="/new"
          className={location.pathname === "/new" ? "selected" : ""}
          aria-label="新建应用"
          onClick={() => setMobile(false)}
        >
          <Plus size={19} />
          <span className="nav-label">新建应用</span>
        </Link>
      </nav>
      <button
        className="sidebar-bottom profile-settings"
        aria-label="模型与本地数据"
        onClick={() => {
          setMobile(false);
          ui.setSettingsOpen(true);
        }}
      >
        <span className="profile">
          <Settings2 size={15} />
        </span>
        <span className="profile-name">
          个人空间<small>模型与本地数据</small>
        </span>
      </button>
    </>
  );
  return (
    <div
      className={`app-shell product-shell ${ui.collapsed ? "sidebar-collapsed" : ""}`}
    >
      <aside className="sidebar">
        {navigation}
        <button
          className="sidebar-toggle icon-button"
          aria-label={ui.collapsed ? "展开侧栏" : "收起侧栏"}
          aria-expanded={!ui.collapsed}
          onClick={() => ui.setCollapsed(!ui.collapsed)}
        >
          {ui.collapsed ? (
            <PanelLeftOpen size={19} />
          ) : (
            <PanelLeftClose size={19} />
          )}
        </button>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <button
            className="icon-button mobile-menu"
            aria-label="打开导航"
            onClick={() => setMobile(true)}
          >
            <Menu size={20} />
          </button>
          {location.pathname === "/" ? (
            <span>个人空间</span>
          ) : (
            <Link to="/">我的应用</Link>
          )}
          {project ? (
            <>
              <ChevronRight size={14} />
              <span>{project.name}</span>
            </>
          ) : location.pathname === "/new" ? (
            <>
              <ChevronRight size={14} />
              <span>新建应用</span>
            </>
          ) : null}
          <div className="editor-actions" ref={setToolbarMount}>
            {location.pathname === "/" && <BackupReminder />}
          </div>
        </header>
        <InstallOffer placement="banner" />
        <OfflineStatus />
        <Outlet context={{ toolbarMount } satisfies ShellContext} />
      </div>
      <Dialog.Root open={mobile} onOpenChange={setMobile}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="mobile-navigation">
            <Dialog.Title className="sr-only">应用导航</Dialog.Title>
            <Dialog.Description className="sr-only">
              查看应用、创建应用或配置模型。
            </Dialog.Description>
            <Dialog.Close
              className="icon-button close-navigation"
              aria-label="关闭导航"
            >
              <X size={18} />
            </Dialog.Close>
            {navigation}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {ui.settingsOpen && (
        <Suspense fallback={null}>
          <Settings />
        </Suspense>
      )}
      {ui.toast && (
        <div className="toast" role="status">
          {ui.toast}
          <button
            className="icon-button"
            aria-label="关闭提示"
            onClick={() => ui.notify(null)}
          >
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
