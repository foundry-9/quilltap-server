import type { Metadata, Viewport } from "next";
import "./globals.css";
// KaTeX styles for rendered math ($$…$$ / \(...\) / \[...\]) in chat messages,
// help docs, and Scriptorium file previews. Loaded globally because server
// pre-rendered messages arrive as HTML that already contains KaTeX markup.
import "katex/dist/katex.min.css";
import { Providers } from "@/components/providers/session-provider";
import { AutoLockProvider } from "@/components/providers/auto-lock-provider";
import { PluginInitializer, PluginUpgradeNotifier, MigrationWarningNotifier } from "@/components/startup";
import { PepperVaultGate } from "@/components/startup/pepper-vault-gate";
import { InstanceLockGate } from "@/components/startup/instance-lock-gate";
import { VersionGuardGate } from "@/components/startup/version-guard-gate";
import { AppLayout } from "@/components/layout/app-layout";

export const metadata: Metadata = {
  title: "Quilltap - AI Chat Platform",
  description: "AI-powered roleplay chat with multiple LLM providers",
};

// A phone lays the page out at its own width, and an on-screen keyboard
// shrinks the layout instead of covering it (the narrow layout, `_narrow.css`;
// `NarrowLayoutProvider` covers browsers that ignore interactive-widget).
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning data-scroll-behavior="smooth">
      <body className="font-sans" suppressHydrationWarning>
        <PepperVaultGate />
        <InstanceLockGate />
        <VersionGuardGate />
        <Providers>
          <AutoLockProvider />
          <PluginInitializer />
          <PluginUpgradeNotifier />
          <MigrationWarningNotifier />
          <AppLayout>
            {children}
          </AppLayout>
        </Providers>
      </body>
    </html>
  );
}

