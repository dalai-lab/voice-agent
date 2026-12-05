"use client";

import React from "react";
import Link from "next/link";
import * as PhosphorIcons from "@phosphor-icons/react";
import { ArrowUpRight } from "lucide-react";
import { useRealtimeWallet } from "@/hooks/useRealtimeWallet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface SidebarWalletWidgetProps {
  isCollapsed?: boolean;
  className?: string;
}

export function SidebarWalletWidget({ isCollapsed = false, className }: SidebarWalletWidgetProps) {
  const wallet = useRealtimeWallet();

  const balancePaise = wallet.balancePaise ?? 0;
  const balanceNum = balancePaise / 100;
  const lastRechargePaise = wallet.lastRechargePaise;
  const healthPct = wallet.isLoading
    ? 0
    : lastRechargePaise && lastRechargePaise > 0
    ? Math.min(100, Math.max(balancePaise > 0 ? 4 : 0, Math.round((balancePaise / lastRechargePaise) * 100)))
    : balancePaise > 0
    ? 100
    : 0;
  const estMinutes = Math.max(0, Math.floor(balanceNum / 6));

  const barColor =
    wallet.status === "empty"
      ? "bg-rose-500"
      : wallet.status === "low"
      ? "bg-amber-500"
      : "bg-orange-500";

  const statusDot =
    wallet.status === "empty"
      ? "bg-rose-500"
      : wallet.status === "low"
      ? "bg-amber-500"
      : "bg-emerald-500";

  if (isCollapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            href="/wallet"
            className={cn(
              "mx-auto flex h-9 w-9 items-center justify-center rounded-lg border border-border/60 bg-background text-sidebar-foreground/80 transition-colors hover:bg-muted hover:text-foreground",
              className
            )}
          >
            <PhosphorIcons.Wallet className="h-4 w-4 text-orange-500" />
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right" className="py-1.5 px-3 bg-popover text-popover-foreground border border-border">
          <p className="text-xs font-medium text-popover-foreground tabular-nums">
            Wallet · {wallet.currency}{wallet.balanceRupees}
          </p>
          <p className="text-[11px] text-muted-foreground capitalize">
            {wallet.plan} Plan · {wallet.planStatus}
          </p>
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <div className={cn("w-full select-none", className)}>
      <Link
        href="/wallet"
        className="group block rounded-lg border border-border bg-background/80 hover:bg-muted/40 p-3 transition-colors space-y-2.5"
      >
        {/* Top Row: Plan & Status */}
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-foreground">
            <span className={`h-1.5 w-1.5 rounded-full ${statusDot}`} />
            <span className="capitalize">{wallet.plan} Plan</span>
          </span>
          <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground capitalize">
            {wallet.planStatus}
          </span>
        </div>

        {/* Balance & Add Funds */}
        <div className="flex items-baseline justify-between gap-2">
          <div className="text-base font-semibold tracking-tight text-foreground tabular-nums">
            <span className="text-xs font-normal text-muted-foreground mr-0.5">
              {wallet.currency}
            </span>
            {wallet.balanceRupees}
          </div>
          <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-orange-600 dark:text-orange-400 group-hover:underline">
            Top up
            <ArrowUpRight className="h-3 w-3" />
          </span>
        </div>

        {/* Credit / Remaining Calls Bar */}
        <div className="space-y-1">
          <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
            <div
              className={cn("h-full rounded-full transition-all duration-300", barColor)}
              style={{ width: `${healthPct}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[10px] text-muted-foreground tabular-nums">
            <span>
              {lastRechargePaise && lastRechargePaise > 0
                ? `${healthPct}% of last ${wallet.currency}${Math.round(lastRechargePaise / 100).toLocaleString()} top-up`
                : `~${estMinutes.toLocaleString()} mins left`}
            </span>
            {wallet.autoRechargeEnabled && (
              <span className="text-emerald-600 dark:text-emerald-400 font-medium">Auto-reload</span>
            )}
          </div>
        </div>
      </Link>
    </div>
  );
}
