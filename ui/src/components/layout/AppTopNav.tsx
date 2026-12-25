"use client";

import * as PhosphorIcons from "@phosphor-icons/react";
import {
  ChevronDown,
  Command,
  CornerDownLeft,
  LogOut,
  Plus,
  Search,
  Settings,
  ShieldAlert,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import React, { useEffect, useMemo, useState } from "react";

import { BrandLogo } from "@/components/BrandLogo";
import { NotificationBell } from "@/components/layout/NotificationBell";
import { SidebarTeamSwitcher } from "@/components/layout/SidebarTeamSwitcher";
import ThemeToggle from "@/components/ThemeSwitcher";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useOrgConfig } from "@/context/OrgConfigContext";
import { useTalkarCustomer } from "@/context/TalkarCustomerContext";
import { useRealtimeWallet } from "@/hooks/useRealtimeWallet";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

type NavItem = {
  title: string;
  url: string;
  icon: React.ComponentType<any>;
  keywords?: string;
  external?: boolean;
};

export function AppTopNav() {
  const pathname = usePathname();
  const router = useRouter();
  const { provider, logout, user } = useAuth();
  const { orgContext } = useOrgConfig();
  const { isTalkarCustomer, isAdminBypass } = useTalkarCustomer();
  const wallet = useRealtimeWallet();

  const [crmLinks, setCrmLinks] = useState<Array<{ name: string; url: string }>>([]);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState("");
  const [cmdIndex, setCmdIndex] = useState(0);
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);

  useEffect(() => {
    setPendingUrl(null);
  }, [pathname]);

  const dograhOrgId = orgContext?.organization_id;
  useEffect(() => {
    if (!user || !isTalkarCustomer || !dograhOrgId) return;
    fetch(`/api/talkar/customers/by-org/${dograhOrgId}/crm-links`)
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data) && data.length > 0) {
          setCrmLinks(data);
        }
      })
      .catch(() => {});
  }, [user, isTalkarCustomer, dograhOrgId]);

  // Global Cmd+K / Ctrl+K shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const isCustomerView = isTalkarCustomer && !isAdminBypass;

  const primaryNav = useMemo<NavItem[]>(() => {
    if (isCustomerView) {
      return [
        { title: "Overview", url: "/overview", icon: PhosphorIcons.SquaresFour, keywords: "home dashboard stats" },
        { title: "Agents", url: "/agents", icon: PhosphorIcons.Robot, keywords: "voice agents bots" },
        { title: "Campaigns", url: "/campaigns", icon: PhosphorIcons.Megaphone, keywords: "outbound calling" },
        { title: "Call History", url: "/runs", icon: PhosphorIcons.PhoneCall, keywords: "runs logs recordings transcripts" },
        { title: "Reports", url: "/reports", icon: PhosphorIcons.ChartBar, keywords: "analytics export csv pdf" },
        { title: "Voice Studio", url: "/voice-studio", icon: PhosphorIcons.Waveform, keywords: "tts voices audio" },
      ];
    }
    return [
      { title: "Overview", url: "/overview", icon: PhosphorIcons.SquaresFour },
      { title: "Voice Agents", url: "/workflow", icon: PhosphorIcons.Robot },
      { title: "Campaigns", url: "/campaigns", icon: PhosphorIcons.Megaphone },
      { title: "Call History", url: "/runs", icon: PhosphorIcons.PhoneCall },
      { title: "Reports", url: "/reports", icon: PhosphorIcons.ChartBar },
      { title: "Voice Studio", url: "/voice-studio", icon: PhosphorIcons.Waveform },
    ];
  }, [isCustomerView]);

  const commandItems = useMemo<NavItem[]>(() => {
    const base: NavItem[] = [
      ...primaryNav,
      { title: "New Campaign", url: "/campaigns/new", icon: Plus, keywords: "create launch outbound" },
      { title: "Wallet & Credits", url: "/wallet", icon: PhosphorIcons.Wallet, keywords: "balance topup billing credits" },
      { title: "Settings", url: "/settings", icon: PhosphorIcons.Gear, keywords: "workspace account config" },
      { title: "Contact Support", url: "/support?type=support", icon: PhosphorIcons.Envelope, keywords: "help ticket" },
      { title: "Feature Requests", url: "/support?type=feature", icon: PhosphorIcons.Lightbulb, keywords: "feedback idea" },
    ];
    if (!isCustomerView) {
      base.push(
        { title: "Tools & Integrations", url: "/tools", icon: PhosphorIcons.Wrench },
        { title: "Knowledge Base", url: "/files", icon: PhosphorIcons.Database },
        { title: "Audio Library", url: "/recordings", icon: PhosphorIcons.VinylRecord },
        { title: "Telephony & Providers", url: "/telephony-configurations", icon: PhosphorIcons.Phone },
        { title: "Models Configuration", url: "/model-configurations", icon: PhosphorIcons.Brain },
        { title: "API Keys", url: "/api-keys", icon: PhosphorIcons.Key },
      );
    }
    crmLinks.forEach((crm) => {
      base.push({
        title: crm.name || "Open CRM",
        url: crm.url.startsWith("http") ? crm.url : `https://${crm.url}`,
        icon: PhosphorIcons.LinkSimple,
        external: true,
      });
    });
    return base;
  }, [primaryNav, isCustomerView, crmLinks]);

  const filteredCommands = useMemo(() => {
    const q = cmdQuery.trim().toLowerCase();
    if (!q) return commandItems;
    return commandItems.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.url.toLowerCase().includes(q) ||
        (item.keywords && item.keywords.toLowerCase().includes(q))
    );
  }, [commandItems, cmdQuery]);

  useEffect(() => {
    setCmdIndex(0);
  }, [cmdQuery, cmdOpen]);

  const isActive = (path: string) => {
    const activePath = pendingUrl ?? pathname;
    return activePath === path || activePath.startsWith(`${path}/`);
  };

  const navigateTo = (url: string, external?: boolean) => {
    setCmdOpen(false);
    setCmdQuery("");
    if (external) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    if (pathname !== url) {
      setPendingUrl(url);
      window.dispatchEvent(new CustomEvent("talkar:nav-start", { detail: url }));
    }
    router.push(url);
  };

  const displayEmail = (user as any)?.primaryEmail || (user as any)?.email || "Account";
  const displayInitial = ((user as any)?.displayName || displayEmail || "T")[0].toUpperCase();

  return (
    <>
      <header className="hidden md:flex sticky top-0 z-40 h-11 w-full items-center justify-between gap-3 border-b border-border/70 bg-background/90 px-4 backdrop-blur-md supports-[backdrop-filter]:bg-background/75">
        {/* Left: Brand + Workspace + Primary Nav */}
        <div className="flex items-center gap-2.5 min-w-0">
          <Link
            href="/overview"
            onClick={() => {
              if (pathname !== "/overview") {
                setPendingUrl("/overview");
                window.dispatchEvent(new CustomEvent("talkar:nav-start", { detail: "/overview" }));
              }
            }}
            className="shrink-0 flex items-center"
          >
            <BrandLogo className="text-foreground" />
          </Link>

          {provider === "stack" && (
            <>
              <span className="text-border text-sm select-none">/</span>
              <div className="notranslate shrink-0" translate="no">
                <SidebarTeamSwitcher compact />
              </div>
            </>
          )}

          <nav className="flex items-center gap-0.5 ml-1 overflow-x-auto no-scrollbar" aria-label="Main navigation">
            {primaryNav.map((item) => {
              const active = isActive(item.url);
              const Icon = item.icon;
              return (
                <Link
                  key={item.url}
                  href={item.url}
                  onClick={() => {
                    if (pathname !== item.url) {
                      setPendingUrl(item.url);
                      window.dispatchEvent(new CustomEvent("talkar:nav-start", { detail: item.url }));
                    }
                  }}
                  className={cn(
                    "inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs whitespace-nowrap transition-colors",
                    active
                      ? "bg-orange-500/12 text-orange-600 dark:text-orange-400 font-semibold"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/60 font-medium"
                  )}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" weight={active ? "fill" : "regular"} />
                  <span>{item.title}</span>
                </Link>
              );
            })}

            {crmLinks.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <span>CRM</span>
                    <ChevronDown className="h-3 w-3" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-44">
                  {crmLinks.map((crm, i) => (
                    <DropdownMenuItem
                      key={i}
                      onClick={() => navigateTo(crm.url.startsWith("http") ? crm.url : `https://${crm.url}`, true)}
                      className="text-xs cursor-pointer"
                    >
                      {crm.name || "Open CRM"}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </nav>
        </div>

        {/* Right: Cmd+K + Wallet + New Campaign + Bell + Theme + Avatar */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setCmdOpen(true)}
            className="inline-flex items-center gap-2 h-7 px-2.5 rounded-lg border border-border/80 bg-muted/40 hover:bg-muted/80 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
            title="Quick jump (⌘K)"
          >
            <Search className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">Jump to…</span>
            <kbd className="inline-flex items-center gap-0.5 rounded border border-border/80 bg-background px-1 py-0.25 text-[10px] font-mono text-muted-foreground">
              <Command className="h-2.5 w-2.5" />K
            </kbd>
          </button>

          {isTalkarCustomer && !wallet.isLoading && (
            <Link
              href="/wallet"
              onClick={() => {
                if (pathname !== "/wallet") {
                  setPendingUrl("/wallet");
                  window.dispatchEvent(new CustomEvent("talkar:nav-start", { detail: "/wallet" }));
                }
              }}
              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border border-border/80 bg-card hover:bg-muted/60 text-xs font-medium tabular-nums text-foreground transition-colors"
              title="Wallet & Credits"
            >
              <Wallet className="h-3 w-3 text-orange-500" />
              <span>₹{((wallet.balancePaise ?? 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
            </Link>
          )}

          <Link
            href="/campaigns/new"
            onClick={() => {
              if (pathname !== "/campaigns/new") {
                setPendingUrl("/campaigns/new");
                window.dispatchEvent(new CustomEvent("talkar:nav-start", { detail: "/campaigns/new" }));
              }
            }}
            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold shadow-xs transition-colors whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New Campaign</span>
          </Link>

          <NotificationBell />
          <ThemeToggle />

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-orange-500/15 text-orange-600 dark:text-orange-400 border border-orange-500/30 text-xs font-semibold hover:bg-orange-500/25 transition-colors cursor-pointer"
                title={displayEmail}
              >
                {displayInitial}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuLabel className="text-xs font-medium truncate">
                {displayEmail}
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => navigateTo("/settings")} className="text-xs cursor-pointer gap-2">
                <Settings className="h-3.5 w-3.5 text-muted-foreground" />
                Settings
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => navigateTo("/wallet")} className="text-xs cursor-pointer gap-2">
                <Wallet className="h-3.5 w-3.5 text-muted-foreground" />
                Wallet & Credits
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => navigateTo("/support?type=support")} className="text-xs cursor-pointer gap-2">
                <PhosphorIcons.Envelope className="h-3.5 w-3.5 text-muted-foreground" />
                Contact Support
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => navigateTo("/support?type=feature")} className="text-xs cursor-pointer gap-2">
                <PhosphorIcons.Lightbulb className="h-3.5 w-3.5 text-muted-foreground" />
                Feature Requests
              </DropdownMenuItem>
              {process.env.NODE_ENV === "development" && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => {
                      if (isAdminBypass) {
                        document.cookie = "talkar_admin_bypass=; Max-Age=0; path=/";
                      } else {
                        document.cookie = "talkar_admin_bypass=true; path=/";
                      }
                      window.location.reload();
                    }}
                    className="text-xs cursor-pointer gap-2 text-amber-600 dark:text-amber-400"
                  >
                    <ShieldAlert className="h-3.5 w-3.5" />
                    {isAdminBypass ? "Disable Admin Bypass" : "Enable Admin Bypass"}
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => void logout()} className="text-xs cursor-pointer gap-2 text-destructive">
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {/* Cmd+K Quick Jump Palette */}
      <Dialog open={cmdOpen} onOpenChange={setCmdOpen}>
        <DialogContent className="p-0 gap-0 max-w-lg overflow-hidden rounded-xl border border-border bg-popover shadow-2xl">
          <DialogTitle className="sr-only">Quick Navigation</DialogTitle>
          <div className="flex items-center gap-2.5 border-b border-border px-3.5 py-2.5">
            <Search className="h-4 w-4 text-muted-foreground shrink-0" />
            <input
              type="text"
              value={cmdQuery}
              onChange={(e) => setCmdQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setCmdIndex((prev) => Math.min(filteredCommands.length - 1, prev + 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setCmdIndex((prev) => Math.max(0, prev - 1));
                } else if (e.key === "Enter" && filteredCommands[cmdIndex]) {
                  e.preventDefault();
                  navigateTo(filteredCommands[cmdIndex].url, filteredCommands[cmdIndex].external);
                }
              }}
              placeholder="Jump to page, settings, or action…"
              autoFocus
              className="flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
            />
            <kbd className="text-[10px] font-mono text-muted-foreground border border-border rounded px-1.5 py-0.5">
              ESC
            </kbd>
          </div>
          <div className="max-h-72 overflow-y-auto p-1.5">
            {filteredCommands.length === 0 ? (
              <div className="py-8 text-center text-xs text-muted-foreground">
                No matching pages found.
              </div>
            ) : (
              filteredCommands.map((item, idx) => {
                const Icon = item.icon;
                const selected = idx === cmdIndex;
                return (
                  <button
                    key={item.url}
                    type="button"
                    onMouseEnter={() => setCmdIndex(idx)}
                    onClick={() => navigateTo(item.url, item.external)}
                    className={cn(
                      "w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs transition-colors cursor-pointer text-left",
                      selected
                        ? "bg-orange-500/12 text-orange-600 dark:text-orange-400 font-medium"
                        : "text-foreground hover:bg-muted/60"
                    )}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="truncate">{item.title}</span>
                    </div>
                    {selected && <CornerDownLeft className="h-3.5 w-3.5 shrink-0 opacity-70" />}
                  </button>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
