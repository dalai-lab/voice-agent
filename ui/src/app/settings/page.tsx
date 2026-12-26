"use client";

import { useEffect, useState } from "react";
import {
  Bell,
  Building2,
  Code2,
  ExternalLink,
  Mail,
  UserCog,
} from "lucide-react";

import { AuthSettingsSection } from "@/components/AuthSettingsSection";
import { MCPSection } from "@/components/MCPSection";
import { NotificationSettingsSection } from "@/components/NotificationSettingsSection";
import { OrganizationPreferencesSection } from "@/components/OrganizationPreferencesSection";
import { OrganizationProfileSection } from "@/components/OrganizationProfileSection";
import { ScheduledReportsSection } from "@/components/ScheduledReportsSection";
import { TelemetrySection } from "@/components/TelemetrySection";
import { useOrgConfig } from "@/context/OrgConfigContext";
import { buildSettingsTitle, useDocumentTitle } from "@/lib/pageTitle";

type SettingsTab = "general" | "account" | "notifications" | "reports" | "developer";

export default function SettingsPage() {
  const { orgContext } = useOrgConfig();
  const dograhOrgId = orgContext?.organization_id;
  const [isTalkarCustomer, setIsTalkarCustomer] = useState(false);
  const [activeTab, setActiveTab] = useState<SettingsTab>("general");
  useDocumentTitle(buildSettingsTitle(activeTab));

  useEffect(() => {
    if (!dograhOrgId) return;
    const isAdminBypass = document.cookie.includes("talkar_admin_bypass=true");
    if (isAdminBypass) return; // Admins see everything

    fetch(`/api/talkar/customers/status?dograh_org_id=${dograhOrgId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.status) setIsTalkarCustomer(true);
      })
      .catch(() => {});
  }, [dograhOrgId]);

  const navItems: Array<{
    id: SettingsTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    visible: boolean;
  }> = [
    { id: "general", label: "General", icon: Building2, visible: true },
    { id: "account", label: "Account & Team", icon: UserCog, visible: true },
    { id: "notifications", label: "Notifications", icon: Bell, visible: isTalkarCustomer },
    { id: "reports", label: "Scheduled Reports", icon: Mail, visible: isTalkarCustomer },
    { id: "developer", label: "Developer", icon: Code2, visible: !isTalkarCustomer },
  ];

  const visibleNavItems = navItems.filter((item) => item.visible);

  return (
    <div className="w-full px-4 sm:px-6 lg:px-10 py-8 space-y-6 bg-background text-foreground">
      {/* Header */}
      <div className="border-b border-border pb-5 space-y-1">
        <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
          Settings
        </h1>
        <p className="text-xs text-muted-foreground">
          Manage your organization profile, workspace preferences, account security, and alerts.
        </p>
      </div>

      {/* 2-Column Settings Shell */}
      <div className="grid grid-cols-1 md:grid-cols-[220px_1fr] gap-8 items-start">
        {/* Left Sticky Nav */}
        <aside className="md:sticky md:top-6 flex md:flex-col gap-1 overflow-x-auto pb-2 md:pb-0">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer text-left ${
                  isActive
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    isActive ? "text-orange-500" : "text-muted-foreground"
                  }`}
                />
                <span>{item.label}</span>
              </button>
            );
          })}
        </aside>

        {/* Right Focused Content Pane */}
        <main className="min-w-0 max-w-3xl space-y-6">
          {activeTab === "general" && (
            <>
              {isTalkarCustomer && (
                <section className="rounded-lg border border-border bg-card p-6 space-y-5">
                  <div className="border-b border-border pb-3">
                    <h2 className="text-sm font-medium text-foreground">Organization Profile</h2>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Company details and primary contact information.
                    </p>
                  </div>
                  <OrganizationProfileSection dograhOrgId={dograhOrgId} />
                </section>
              )}

              <section className="rounded-lg border border-border bg-card p-6 space-y-5">
                <div className="border-b border-border pb-3">
                  <h2 className="text-sm font-medium text-foreground">Workspace Preferences</h2>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {isTalkarCustomer
                      ? "Set your default timezone for reports, call logs, and schedules."
                      : "Set organization-wide defaults such as test phone number and timezone."}
                  </p>
                </div>
                <OrganizationPreferencesSection
                  hidePbx={isTalkarCustomer}
                  hideTestPhone={isTalkarCustomer}
                />
              </section>
            </>
          )}

          {activeTab === "account" && (
            <section className="rounded-lg border border-border bg-card p-6 space-y-5">
              <div className="border-b border-border pb-3">
                <h2 className="text-sm font-medium text-foreground">Account &amp; Security</h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Manage your personal profile, email, sign-in methods, and team members.
                </p>
              </div>
              <AuthSettingsSection />
            </section>
          )}

          {activeTab === "notifications" && isTalkarCustomer && (
            <section className="rounded-lg border border-border bg-card p-6 space-y-5">
              <div className="border-b border-border pb-3">
                <h2 className="text-sm font-medium text-foreground">Notifications &amp; Alerts</h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Customize how and when you receive billing and system alerts.
                </p>
              </div>
              <NotificationSettingsSection dograhOrgId={dograhOrgId} />
            </section>
          )}

          {activeTab === "reports" && isTalkarCustomer && (
            <ScheduledReportsSection dograhOrgId={dograhOrgId} />
          )}

          {activeTab === "developer" && !isTalkarCustomer && (
            <>
              <section className="rounded-lg border border-border bg-card p-6 space-y-5">
                <div className="border-b border-border pb-3">
                  <h2 className="text-sm font-medium text-foreground">MCP Server</h2>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Let AI agents access your workspace and documentation via Model Context Protocol.{" "}
                    <a
                      href="https://docs.dograh.com/integrations/mcp"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 underline font-medium text-foreground"
                    >
                      Learn more <ExternalLink className="h-3 w-3" />
                    </a>
                  </p>
                </div>
                <MCPSection />
              </section>

              <section className="rounded-lg border border-border bg-card p-6 space-y-5">
                <div className="border-b border-border pb-3">
                  <h2 className="text-sm font-medium text-foreground">Telemetry</h2>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Configure Langfuse tracing for your voice agent calls.{" "}
                    <a
                      href="https://docs.dograh.com/configurations/tracing"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 underline font-medium text-foreground"
                    >
                      Learn more <ExternalLink className="h-3 w-3" />
                    </a>
                  </p>
                </div>
                <TelemetrySection />
              </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
