import { ConfirmDialog } from "./components/ConfirmDialog";
import { DialogHost } from "./components/DialogHost";
import { IconRail } from "./components/IconRail";
import { Sidebar } from "./components/Sidebar";
import { SpacePanel } from "./components/SpacePanel";
import { UpdateBanner } from "./components/UpdateBanner";
import { t } from "./i18n";
import { features } from "./lib/storage";
import { AssistantsPage } from "./pages/AssistantsPage";
import { ChatPage } from "./pages/ChatPage";
import { KnowledgePage } from "./pages/KnowledgePage";
import { McpPage } from "./pages/McpPage";
import { MemoryPage } from "./pages/MemoryPage";
import { ProvidersPage } from "./pages/ProvidersPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SkillsPage } from "./pages/SkillsPage";
import { TasksPage } from "./pages/TasksPage";
import { useApp } from "./state";

export function App() {
  const { view, desktop, config } = useApp();
  return (
    <div className="app">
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
  );
}
