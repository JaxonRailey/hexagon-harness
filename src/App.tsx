import { ConfirmDialog } from "./components/ConfirmDialog";
import { DialogHost } from "./components/DialogHost";
import { IconRail } from "./components/IconRail";
import { Sidebar } from "./components/Sidebar";
import { SpacePanel } from "./components/SpacePanel";
import { UpdateBanner } from "./components/UpdateBanner";
import { t } from "./i18n";
import { features } from "./lib/storage";
import { ChatPage } from "./pages/ChatPage";
import { useApp } from "./state";
import { lazyView } from "./components/lazyView";

const AssistantsPage = lazyView(() => import("./pages/AssistantsPage").then(m => m.AssistantsPage));
const KnowledgePage = lazyView(() => import("./pages/KnowledgePage").then(m => m.KnowledgePage));
const McpPage = lazyView(() => import("./pages/McpPage").then(m => m.McpPage));
const MemoryPage = lazyView(() => import("./pages/MemoryPage").then(m => m.MemoryPage));
const ProvidersPage = lazyView(() => import("./pages/ProvidersPage").then(m => m.ProvidersPage));
const SettingsPage = lazyView(() => import("./pages/SettingsPage").then(m => m.SettingsPage));
const SkillsPage = lazyView(() => import("./pages/SkillsPage").then(m => m.SkillsPage));
const TasksPage = lazyView(() => import("./pages/TasksPage").then(m => m.TasksPage));

export function App() {
  const { view, desktop, config, maintenance } = useApp();
  return (
    <>
    <div className="app" inert={!!maintenance}>
      <IconRail />
      {!config.sidebarHidden && <Sidebar />}
      <main className="main">
        {!desktop && <div className="banner banner-info">{t.app.browserMode}</div>}
        <UpdateBanner />
        {view === "chat" && <ChatPage />}
        {view === "assistants" && <AssistantsPage />}
        {view === "knowledge" && <KnowledgePage />}
        {view === "skills" && <SkillsPage />}
        {view === "tasks" && <TasksPage />}
        {view === "providers" && <ProvidersPage />}
        {view === "memory" && <MemoryPage />}
        {view === "mcp" && <McpPage />}
        {view === "settings" && <SettingsPage />}
      </main>
      <ConfirmDialog />
      {features(config).spaces && <SpacePanel />}
      <DialogHost />
    </div>
    {maintenance && (
      <div className="modal-backdrop dialog-backdrop">
        <div className="modal dialog" role="status">{maintenance}</div>
      </div>
    )}
    </>
  );
}
