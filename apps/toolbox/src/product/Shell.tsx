import { useState } from "react";
import { Link, Outlet, useLocation } from "react-router";
import * as Dialog from "@radix-ui/react-dialog";
import {
  Grid2X2,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Zap,
} from "lucide-react";
import { useProductUI } from "./ui-state";
import { OfflineStatus } from "./OfflineStatus";
import { InstallOffer } from "./platform/InstallOffer";
import { CloudAccountButton } from "./cloud/CloudUI";
import { useCloudSession } from "./cloud/CloudSessionContext";
export interface ShellContext {
  toolbarMount: HTMLDivElement | null;
}
export function Shell() {
  const ui = useProductUI(),
    location = useLocation(),
    [mobile, setMobile] = useState(false),
    [toolbarMount, setToolbarMount] = useState<HTMLDivElement | null>(null);
  const { user } = useCloudSession();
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
      <div className="sidebar-bottom profile-settings">
        <CloudAccountButton />
      </div>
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
          {location.pathname === "/new" ? <span>新建应用</span> : null}
          <div className="editor-actions" ref={setToolbarMount} />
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
            />
            {navigation}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {ui.toast && (
        <div className="toast" role="status">
          {ui.toast}
          <button
            className="icon-button"
            aria-label="关闭提示"
            onClick={() => ui.notify(null)}
          />
        </div>
      )}
    </div>
  );
}
