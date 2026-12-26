"use client";

import * as PhosphorIcons from "@phosphor-icons/react";
import {
  AlertTriangle,
  ArrowUpCircle,
  ChevronLeft,
  ChevronRight,
  LogOut,
  Settings,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import React from "react";

import { BrandLogo } from "@/components/BrandLogo";
import { NotificationBell } from "@/components/layout/NotificationBell";
import { SidebarTeamSwitcher } from "@/components/layout/SidebarTeamSwitcher";
import { SidebarWalletWidget } from "@/components/layout/SidebarWalletWidget";
import ThemeToggle from "@/components/ThemeSwitcher";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  getSavedSidebarManualPref,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppConfig } from "@/context/AppConfigContext";
import { useOrgConfig } from "@/context/OrgConfigContext";
import { useTalkarCustomer } from "@/context/TalkarCustomerContext";
import { useTelephonyConfigWarnings } from "@/context/TelephonyConfigWarningsContext";
import { useLatestReleaseVersion } from "@/hooks/useLatestReleaseVersion";
import { useRealtimeWallet } from "@/hooks/useRealtimeWallet";
import type { LocalUser } from "@/lib/auth";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

type SidebarSingleItem = {
  type?: "single";
  title: string;
  url: string;
  icon: React.ComponentType<any>;
  showsTelephonyWarning?: boolean;
};

type SidebarGroupItem = {
  type: "group";
  title: string;
  icon: React.ComponentType<any>;
  items: SidebarSingleItem[];
};

type SidebarNavItem = SidebarSingleItem | SidebarGroupItem;

type SidebarNavSection = {
  label?: string;
  items: SidebarNavItem[];
};

const TELEPHONY_WARNING_COPY = "Action required";

const ADMIN_NAV_SECTIONS: SidebarNavSection[] = [
  {
    items: [
      { title: "Overview", url: "/overview", icon: PhosphorIcons.SquaresFour },
      { title: "Voice Agents", url: "/workflow", icon: PhosphorIcons.Robot },
      { title: "Campaigns", url: "/campaigns", icon: PhosphorIcons.Megaphone },
      { title: "Reports & Analytics", url: "/reports", icon: PhosphorIcons.ChartBar },
    ],
  },
  {
    label: "OPERATIONS",
    items: [
      { title: "Call History", url: "/runs", icon: PhosphorIcons.PhoneCall },
      {
        type: "group",
        title: "Agent Resources",
        icon: PhosphorIcons.Wrench,
        items: [
          { title: "Tools & Integrations", url: "/tools", icon: PhosphorIcons.Wrench },
          { title: "Knowledge Base", url: "/files", icon: PhosphorIcons.Database },
          { title: "Audio Library", url: "/recordings", icon: PhosphorIcons.VinylRecord },
        ],
      },
    ],
  },
  {
    label: "ADMINISTRATION",
    items: [
      {
        type: "group",
        title: "Account & Settings",
        icon: PhosphorIcons.Gear,
        items: [
          { title: "Settings", url: "/settings", icon: PhosphorIcons.Gear },
          {
            title: "Telephony & Providers",
            url: "/telephony-configurations",
            icon: PhosphorIcons.Phone,
            showsTelephonyWarning: true,
          },
          { title: "Voice Studio", url: "/voice-studio", icon: PhosphorIcons.Waveform },
          { title: "Models Configuration", url: "/model-configurations", icon: PhosphorIcons.Brain },
          { title: "API Keys", url: "/api-keys", icon: PhosphorIcons.Key },
          { title: "Usage & Logs", url: "/usage", icon: PhosphorIcons.TrendUp },
          { title: "Billing & Plans", url: "/billing", icon: PhosphorIcons.CreditCard },
        ],
      },
    ],
  },
];

function DevBypassToggle({ isAdminBypass }: { isAdminBypass: boolean }) {
  if (process.env.NODE_ENV !== "development") return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => {
            if (isAdminBypass) {
              document.cookie = "talkar_admin_bypass=; Max-Age=0; path=/";
            } else {
              document.cookie = "talkar_admin_bypass=true; path=/";
            }
            window.location.reload();
          }}
          className={cn(
            "h-8 w-8 shrink-0 rounded-lg border transition-colors",
            isAdminBypass
              ? "border-amber-500/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-600 dark:text-amber-400"
              : "border-border/60 bg-background hover:bg-muted text-muted-foreground hover:text-foreground"
          )}
        >
          <PhosphorIcons.ShieldWarning className="h-4 w-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right">
        <p>{isAdminBypass ? "Disable Admin Bypass" : "Enable Admin Bypass"}</p>
      </TooltipContent>
    </Tooltip>
  );
}

export function AppSidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const { state, isMobile, setOpen, setOpenMobile, hoverReveal, setHoverReveal } = useSidebar();
  const { provider, logout, user } = useAuth();
  const { config } = useAppConfig();
  const { orgContext } = useOrgConfig();
  const {
    telnyxMissingWebhookPublicKeyCount,
    vonageMissingSignatureSecretCount,
  } = useTelephonyConfigWarnings();
  const hasTelephonyWarning =
    telnyxMissingWebhookPublicKeyCount > 0 || vonageMissingSignatureSecretCount > 0;
  const isCollapsed = !isMobile && state === "collapsed" && !hoverReveal;

  const { isTalkarCustomer, isAdminBypass } = useTalkarCustomer();
  const dograhOrgId = orgContext?.organization_id;
  const wallet = useRealtimeWallet();

  const [crmLinks, setCrmLinks] = React.useState<Array<{ name: string; url: string }>>([]);
  const [openGroups, setOpenGroups] = React.useState<Record<string, boolean>>({});
  const [pendingUrl, setPendingUrl] = React.useState<string | null>(null);

  React.useEffect(() => {
    setPendingUrl(null);
  }, [pathname]);

  React.useEffect(() => {
    if (!user || !isTalkarCustomer || !dograhOrgId) return;
    fetch(`/api/talkar/customers/by-org/${dograhOrgId}/crm-links`)
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data) && data.length > 0) {
          setCrmLinks(data);
          setOpenGroups((prev) => ({ ...prev, CRM: true }));
        }
      })
      .catch(() => {});
  }, [user, isTalkarCustomer, dograhOrgId]);

  const isCustomerView = isTalkarCustomer && !isAdminBypass;

  const filteredNavSections = React.useMemo<SidebarNavSection[]>(() => {
    if (!isCustomerView) {
      const sections = ADMIN_NAV_SECTIONS.map((s) => ({ ...s, items: [...s.items] }));
      if (isTalkarCustomer && sections.length > 0) {
        sections[0].items.push({
          title: "Wallet & Credits",
          url: "/wallet",
          icon: PhosphorIcons.Wallet,
        });
      }
      return sections;
    }

    const customerSections: SidebarNavSection[] = [
      {
        items: [
          { title: "Overview", url: "/overview", icon: PhosphorIcons.SquaresFour },
          { title: "Voice Agents", url: "/agents", icon: PhosphorIcons.Robot },
          { title: "Campaigns", url: "/campaigns", icon: PhosphorIcons.Megaphone },
          { title: "Call History", url: "/runs", icon: PhosphorIcons.PhoneCall },
          { title: "Reports", url: "/reports", icon: PhosphorIcons.ChartBar },
          { title: "Voice Studio", url: "/voice-studio", icon: PhosphorIcons.Waveform },
          { title: "Wallet & Credits", url: "/wallet", icon: PhosphorIcons.Wallet },
        ],
      },
    ];

    if (crmLinks.length > 0) {
      customerSections[0].items.push({
        type: "group",
        title: "CRM",
        icon: PhosphorIcons.ShareNetwork,
        items: crmLinks.map((crm) => ({
          type: "single",
          title: crm.name || "Open CRM",
          url: crm.url.startsWith("http") ? crm.url : `https://${crm.url}`,
          icon: PhosphorIcons.LinkSimple,
        })),
      });
    }

    customerSections.push({
      label: "WORKSPACE",
      items: [
        { title: "Settings", url: "/settings", icon: PhosphorIcons.Gear },
        { title: "Contact Support", url: "/support?type=support", icon: PhosphorIcons.Envelope },
        { title: "Feature Requests", url: "/support?type=feature", icon: PhosphorIcons.Lightbulb },
      ],
    });

    return customerSections;
  }, [isCustomerView, isTalkarCustomer, crmLinks]);

  const versionInfo = config ? { ui: config.uiVersion, api: config.apiVersion } : null;
  const { latest: latestRelease, isBehind, isLatest } = useLatestReleaseVersion(
    versionInfo?.ui,
    { enabled: config?.deploymentMode === "oss" }
  );

  const isActive = (path: string) => {
    const activePath = pendingUrl ?? pathname;
    if (path.includes("?")) {
      return typeof window !== "undefined" && `${activePath}${window.location.search}` === path;
    }
    return activePath === path || activePath.startsWith(`${path}/`);
  };

  const handleMobileNavClick = () => {
    if (isMobile) setOpenMobile(false);
  };

  React.useEffect(() => {
    const nextState: Record<string, boolean> = {};
    filteredNavSections.forEach((section) => {
      section.items.forEach((item) => {
        if (item.type === "group") {
          if (item.items.some((child) => isActive(child.url))) {
            nextState[item.title] = true;
          }
        }
      });
    });
    setOpenGroups((prev) => ({ ...nextState, ...prev }));
  }, [pathname, filteredNavSections]);

  const toggleGroup = (title: string) => {
    setOpenGroups((prev) => ({ ...prev, [title]: !prev[title] }));
  };

  const SidebarSingleLink = ({
    item,
    isSubItem = false,
  }: {
    item: SidebarSingleItem;
    isSubItem?: boolean;
  }) => {
    const isItemActive = isActive(item.url);
    const Icon = item.icon;
    const showWarningDot = item.showsTelephonyWarning && hasTelephonyWarning;

    const tooltip = {
      children: (
        <div className="notranslate" translate="no">
          <p>{item.title}</p>
          {showWarningDot && <p className="text-rose-500">{TELEPHONY_WARNING_COPY}</p>}
        </div>
      ),
    };

    const warningIndicator = (
      <AlertTriangle
        aria-label="Action required on a telephony configuration"
        className={cn(
          "text-rose-500",
          isCollapsed ? "absolute -right-0.5 -top-0.5 h-3 w-3" : "ml-auto h-3.5 w-3.5"
        )}
      />
    );

    return (
      <SidebarMenuButton
        asChild
        tooltip={tooltip}
        className={cn(
          "rounded-lg transition-all duration-150 ease-out text-xs select-none relative active:scale-[0.99]",
          isCollapsed
            ? "mx-2 h-8 w-7 justify-center"
            : isSubItem
            ? "ml-5 mr-2 w-[calc(100%-28px)] h-7"
            : "mx-2 w-[calc(100%-16px)] h-8",
          isItemActive
            ? "bg-sidebar-accent text-sidebar-foreground font-medium"
            : "text-sidebar-foreground/70 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground font-normal"
        )}
      >
        <Link
          href={item.url}
          target={item.url.startsWith("http") ? "_blank" : undefined}
          rel={item.url.startsWith("http") ? "noopener noreferrer" : undefined}
          onClick={() => {
            if (!item.url.startsWith("http") && item.url !== pathname) {
              setPendingUrl(item.url);
              window.dispatchEvent(new CustomEvent("talkar:nav-start", { detail: item.url }));
              const targetIsAutoHide =
                item.url.startsWith("/campaigns") || item.url.startsWith("/runs");
              if (!targetIsAutoHide && getSavedSidebarManualPref() !== false) {
                // Keep sidebar expanded seamlessly when leaving auto-hide routes (unless user manually collapsed it)
                setOpen(true);
              } else {
                setHoverReveal(false);
              }
            } else {
              setHoverReveal(false);
            }
            handleMobileNavClick();
          }}
          className={cn(
            "flex items-center gap-2.5 px-2.5",
            isCollapsed && "justify-center px-0 w-full h-full"
          )}
          translate="no"
        >
          <Icon
            weight={isItemActive ? "fill" : "regular"}
            className={cn(
              "shrink-0 transition-colors",
              isSubItem ? "h-3.5 w-3.5" : "h-4 w-4",
              isItemActive ? "text-orange-500" : "text-muted-foreground"
            )}
          />
          <span
            className={cn("notranslate truncate text-[12.5px]", isCollapsed && "hidden")}
            translate="no"
          >
            {item.title}
          </span>
          {item.url.startsWith("http") && !isCollapsed && (
            <PhosphorIcons.ArrowSquareOut className="ml-auto h-3.5 w-3.5 opacity-60 shrink-0" />
          )}
          {showWarningDot &&
            (isCollapsed ? (
              warningIndicator
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>{warningIndicator}</TooltipTrigger>
                <TooltipContent side="right">
                  <p>{TELEPHONY_WARNING_COPY}</p>
                </TooltipContent>
              </Tooltip>
            ))}
        </Link>
      </SidebarMenuButton>
    );
  };

  const SidebarGroupMenu = ({ group }: { group: SidebarGroupItem }) => {
    const isExpanded = !!openGroups[group.title];
    const hasActiveChild = group.items.some((child) => isActive(child.url));
    const hasGroupWarning = group.items.some(
      (child) => child.showsTelephonyWarning && hasTelephonyWarning
    );
    const Icon = group.icon;

    if (isCollapsed) {
      return (
        <div className="space-y-1">
          {group.items.map((child) => (
            <SidebarMenuItem key={child.title}>
              <SidebarSingleLink item={child} />
            </SidebarMenuItem>
          ))}
        </div>
      );
    }

    return (
      <div className="space-y-0.5">
        <SidebarMenuButton
          onClick={() => toggleGroup(group.title)}
          className={cn(
            "mx-2 w-[calc(100%-16px)] h-9 rounded-lg transition-colors duration-150 text-[13px] select-none px-2.5 flex items-center justify-between text-sidebar-foreground/80 hover:bg-muted/60 hover:text-sidebar-foreground cursor-pointer",
            hasActiveChild && "text-foreground font-medium"
          )}
        >
          <div className="flex items-center gap-2.5 truncate">
            <Icon
              className={cn(
                "h-4 w-4 shrink-0",
                hasActiveChild ? "text-orange-500" : "text-muted-foreground"
              )}
            />
            <span className="truncate">{group.title}</span>
            {hasGroupWarning && (
              <span className="h-1.5 w-1.5 rounded-full bg-rose-500 shrink-0" />
            )}
          </div>
          <ChevronRight
            className={cn(
              "h-3.5 w-3.5 text-muted-foreground transition-transform duration-200 shrink-0",
              isExpanded && "rotate-90 text-foreground"
            )}
          />
        </SidebarMenuButton>

        {isExpanded && (
          <div className="space-y-0.5 relative before:absolute before:left-5 before:top-1 before:bottom-1 before:w-px before:bg-border">
            {group.items.map((child) => (
              <SidebarMenuItem key={child.title}>
                <SidebarSingleLink item={child} isSubItem />
              </SidebarMenuItem>
            ))}
          </div>
        )}
      </div>
    );
  };

  const displayIdentity =
    user?.displayName ||
    (user as { primaryEmail?: string } | undefined)?.primaryEmail ||
    (user as LocalUser | undefined)?.email ||
    "Account";
  const userEmail =
    (user as { primaryEmail?: string } | undefined)?.primaryEmail ||
    (user as LocalUser | undefined)?.email ||
    "";
  const userInitials =
    displayIdentity
      .split(/[\s@]/)
      .filter(Boolean)
      .slice(0, 2)
      .map((s: string) => s[0]?.toUpperCase())
      .join("") || "U";
  const profileImageUrl = (user as any)?.profileImageUrl;

  return (
    <Sidebar
      collapsible="icon"
      variant="sidebar"
      className="border-r border-sidebar-border/80 bg-sidebar/95 backdrop-blur-xs transition-all duration-200 ease-out"
    >
      <SidebarHeader
        className={cn(
          "notranslate border-b border-sidebar-border flex flex-col justify-between",
          provider === "stack" ? "h-[104px]" : "h-[56px]",
          isCollapsed ? "px-2 py-3" : "px-4 py-3"
        )}
        translate="no"
      >
        <div className="flex items-center justify-between w-full h-8">
          {isCollapsed ? (
            <Link href="/overview" className="mx-auto flex items-center justify-center">
              <BrandLogo mark className="h-6 w-6 text-sidebar-foreground" />
            </Link>
          ) : (
            <div className="flex items-center gap-2">
              <Link href="/overview">
                <BrandLogo className="text-sidebar-foreground" />
              </Link>
              {versionInfo && process.env.NODE_ENV !== "production" && (
                <span className="text-[10px] font-normal text-muted-foreground mt-0.5">
                  v{versionInfo.ui}
                </span>
              )}
            </div>
          )}

          <div className={cn("flex items-center gap-1.5", isCollapsed && "hidden")}>
            {isBehind && latestRelease && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <a
                    href="https://docs.dograh.com/deployment/update"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-md border bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200"
                  >
                    <ArrowUpCircle className="h-3 w-3" />
                    Update
                  </a>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <p>Latest: {latestRelease} - click to see the update guide</p>
                </TooltipContent>
              </Tooltip>
            )}
            {isLatest && (
              <span className="inline-flex items-center rounded-md border bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">
                Latest
              </span>
            )}
          </div>

          {!isCollapsed && (
            <SidebarTrigger className="h-7 w-7 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors">
              <ChevronLeft className="h-4 w-4" />
            </SidebarTrigger>
          )}
        </div>

        {provider === "stack" && (
          <div className="mt-2 notranslate h-9 flex items-center" translate="no">
            {isCollapsed ? (
              <div className="mx-auto flex h-7 w-7 items-center justify-center rounded-md border border-sidebar-border/80 bg-muted/40 text-[11px] font-semibold text-sidebar-foreground/80">
                {userInitials}
              </div>
            ) : (
              <div className="w-full">
                <SidebarTeamSwitcher />
              </div>
            )}
          </div>
        )}
      </SidebarHeader>

      <SidebarContent className="notranslate py-2.5 space-y-3 no-scrollbar" translate="no">
        <div className={isCollapsed ? "px-2" : "px-3"}>
          <Link
            href="/campaigns/new"
            title="New Campaign"
            onClick={() => {
              if (pathname !== "/campaigns/new") {
                setPendingUrl("/campaigns/new");
                window.dispatchEvent(new CustomEvent("talkar:nav-start", { detail: "/campaigns/new" }));
              }
              setHoverReveal(false);
              handleMobileNavClick();
            }}
            className={cn(
              "flex items-center justify-center gap-2 h-8 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-medium shadow-xs transition-all active:scale-[0.98]",
              isCollapsed ? "w-7 mx-auto" : "w-full"
            )}
          >
            <PhosphorIcons.Plus className="h-3.5 w-3.5 shrink-0" weight="bold" />
            {!isCollapsed && <span>New Campaign</span>}
          </Link>
        </div>
        {filteredNavSections.map((section) => (
          <SidebarGroup key={section.label ?? "main"} className="p-0 space-y-1">
            {section.label && (
              <SidebarGroupLabel
                className={cn(
                  "notranslate text-[10px] font-semibold tracking-wider text-muted-foreground/60 px-4 h-5 uppercase transition-opacity duration-150",
                  isCollapsed && "opacity-0 pointer-events-none"
                )}
                translate="no"
              >
                {section.label}
              </SidebarGroupLabel>
            )}
            <SidebarMenu className="space-y-0.5">
              {section.items.map((item) =>
                item.type === "group" ? (
                  <SidebarGroupMenu key={item.title} group={item} />
                ) : (
                  <SidebarMenuItem key={item.title}>
                    <SidebarSingleLink item={item} />
                  </SidebarMenuItem>
                )
              )}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter
        className={cn(
          "border-t border-sidebar-border bg-sidebar",
          isCollapsed ? "p-2 space-y-2" : "p-2.5 space-y-2"
        )}
        translate="no"
      >
        <SidebarWalletWidget isCollapsed={isCollapsed} />
        <div
          className={cn(
            "flex items-center justify-between gap-1.5",
            isCollapsed && "flex-col gap-2"
          )}
        >
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className={cn(
                  "flex items-center gap-2 rounded-lg p-1 text-left hover:bg-muted/60 transition-colors cursor-pointer min-w-0",
                  isCollapsed ? "justify-center" : "flex-1"
                )}
              >
                <span className="h-7 w-7 shrink-0 rounded-full bg-orange-500/10 border border-orange-500/20 flex items-center justify-center overflow-hidden">
                  {profileImageUrl ? (
                    <img
                      src={profileImageUrl}
                      alt="Profile"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="text-[11px] font-semibold text-orange-600 dark:text-orange-400">
                      {userInitials}
                    </span>
                  )}
                </span>
                {!isCollapsed && (
                  <div className="min-w-0 flex-1">
                    <p className="text-[11.5px] font-medium text-foreground truncate">
                      {displayIdentity}
                    </p>
                    {userEmail && userEmail !== displayIdentity && (
                      <p className="text-[10.5px] text-muted-foreground truncate">
                        {userEmail}
                      </p>
                    )}
                  </div>
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-56">
              <DropdownMenuLabel className="font-normal">
                <div className="flex flex-col space-y-0.5">
                  {user?.displayName && (
                    <p className="text-xs font-medium text-foreground">{user.displayName}</p>
                  )}
                  {userEmail && (
                    <p className="text-[11px] text-muted-foreground truncate">{userEmail}</p>
                  )}
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => router.push("/settings")} className="cursor-pointer text-xs">
                <Settings className="mr-2 h-3.5 w-3.5" />
                Settings
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => logout()}
                className="cursor-pointer text-xs text-rose-600 focus:text-rose-600"
              >
                <LogOut className="mr-2 h-3.5 w-3.5" />
                Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <div className={cn("flex items-center gap-1 shrink-0", isCollapsed && "flex-col")}>
            <NotificationBell />
            <ThemeToggle
              showLabel={false}
              className="h-7 w-7 rounded-lg border border-border/60 bg-background hover:bg-muted text-muted-foreground hover:text-foreground"
            />
            <DevBypassToggle isAdminBypass={isAdminBypass} />
          </div>
        </div>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
