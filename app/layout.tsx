import type { Metadata } from "next";
import "./globals.css";
import "@xyflow/react/dist/style.css";
import './workbench.css';
import './agent-workspace.css';
import './studio-controls.css';
import './themes.css';
import './creation-workspace.css';
import './script-workspace.css';
import './agent-conversation-controls.css';
import './workspace-polish.css';
import { themeInitializationScript } from './lib/theme';
import { OfficialWorkbenchProvider } from './components/official-workbench-provider';
import { WorkspaceProvider } from './components/workspace-provider';
import { WorkspaceShell } from './components/workspace-shell';
import { UiLanguageProvider } from './components/ui-language-provider';

export const metadata: Metadata = {
  description: "DonoCraft 本地优先 AI 视频制作工作台",
  icons: { icon: "/app-icon.png" },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN" data-theme="dark" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeInitializationScript }} /></head>
      <body><UiLanguageProvider><OfficialWorkbenchProvider><WorkspaceProvider><WorkspaceShell>{children}</WorkspaceShell></WorkspaceProvider></OfficialWorkbenchProvider></UiLanguageProvider></body>
    </html>
  );
}
