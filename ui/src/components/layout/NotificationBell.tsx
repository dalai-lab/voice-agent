"use client";

import React, { useEffect, useState } from "react";
import { Bell, CheckCircle2, AlertTriangle, Info, Sparkles, AlertCircle, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { useOrgConfig } from "@/context/OrgConfigContext";
import { useTalkarCustomer } from "@/context/TalkarCustomerContext";
import { formatDistanceToNow } from "date-fns";

type Notification = {
  id: number;
  title: string;
  body: string;
  type: string;
  is_read: boolean;
  created_at: string;
};

export function NotificationBell() {
  const { orgContext } = useOrgConfig();
  const dograhOrgId = orgContext?.organization_id;
  const { isTalkarCustomer, isAdminBypass } = useTalkarCustomer();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [isOpen, setIsOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(true);

  useEffect(() => {
    if (!dograhOrgId || (!isTalkarCustomer && !isAdminBypass)) return;

    const fetchNotifications = async () => {
      try {
        const res = await fetch(`/api/talkar/notifications?dograh_org_id=${dograhOrgId}&limit=20&offset=0`);
        if (res.ok) {
          const data = await res.json();
          setNotifications(data.notifications || []);
          setUnreadCount(data.unread_count || 0);
          setHasMore((data.notifications?.length || 0) === 20);
          setOffset(20);
        }
      } catch (err) {
        console.error("Failed to fetch notifications", err);
      }
    };

    fetchNotifications();
    
    // Poll every 1 minute
    const interval = setInterval(fetchNotifications, 60000);
    return () => clearInterval(interval);
  }, [dograhOrgId, isTalkarCustomer, isAdminBypass]);

  // Don't render for non-Talkar users at all
  if (!isTalkarCustomer && !isAdminBypass) return null;

  const markAsRead = async (id: number) => {
    try {
      await fetch(`/api/talkar/notifications/${id}/read?dograh_org_id=${dograhOrgId}`, {
        method: "PATCH",
      });
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, is_read: true } : n))
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch (err) {
      console.error("Failed to mark notification as read", err);
    }
  };

  const markAllAsRead = async () => {
    try {
      await fetch(`/api/talkar/notifications/read-all?dograh_org_id=${dograhOrgId}`, {
        method: "POST",
      });
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
      setUnreadCount(0);
    } catch (err) {
      console.error("Failed to mark all as read", err);
    }
  };

  const loadMore = async () => {
    try {
      const res = await fetch(`/api/talkar/notifications?dograh_org_id=${dograhOrgId}&limit=20&offset=${offset}`);
      if (res.ok) {
        const data = await res.json();
        if (data.notifications && data.notifications.length > 0) {
          setNotifications((prev) => [...prev, ...data.notifications]);
          setOffset((prev) => prev + 20);
          setHasMore(data.notifications.length === 20);
        } else {
          setHasMore(false);
        }
      }
    } catch (err) {
      console.error("Failed to fetch more notifications", err);
    }
  };

  const getCategoryConfig = (type: string) => {
    switch (type) {
      case "success":
        return { icon: CheckCircle2, color: "text-emerald-500", bg: "bg-emerald-50 dark:bg-emerald-500/10" };
      case "warning":
        return { icon: AlertTriangle, color: "text-amber-500", bg: "bg-amber-50 dark:bg-amber-500/10" };
      case "critical":
        return { icon: AlertCircle, color: "text-red-500", bg: "bg-red-50 dark:bg-red-500/10" };
      case "update":
        return { icon: Sparkles, color: "text-purple-500", bg: "bg-purple-50 dark:bg-purple-500/10" };
      case "maintenance":
        return { icon: Wrench, color: "text-orange-500", bg: "bg-orange-50 dark:bg-orange-500/10" };
      case "info":
      default:
        return { icon: Info, color: "text-orange-500", bg: "bg-orange-500/10" };
    }
  };

  return (
    <DropdownMenu open={isOpen} onOpenChange={setIsOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative h-8 w-8 rounded-lg border border-border/60 bg-background hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
        >
          <Bell className="h-4 w-4" />
          {unreadCount > 0 && (
            <span className="absolute -right-1 -top-1 flex h-4 min-w-4 px-1 items-center justify-center rounded-full bg-orange-500 text-[10px] font-semibold text-white ring-2 ring-background tabular-nums">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 sm:w-96 p-0 rounded-lg border border-border bg-popover shadow-md overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-muted/30">
          <div className="flex items-center gap-2">
            <DropdownMenuLabel className="p-0 text-xs font-semibold text-foreground">Notifications</DropdownMenuLabel>
            {unreadCount > 0 && (
              <span className="rounded-full bg-orange-500/10 border border-orange-500/20 px-1.5 py-0.5 text-[10px] font-medium text-orange-600 dark:text-orange-400 tabular-nums">
                {unreadCount} new
              </span>
            )}
          </div>
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={markAllAsRead}
              className="text-[11px] font-medium text-orange-600 dark:text-orange-400 hover:underline cursor-pointer"
            >
              Mark all read
            </button>
          )}
        </div>
        <div className="max-h-[60vh] overflow-y-auto no-scrollbar">
          {notifications.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 text-center px-4">
              <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center mb-2.5">
                <Bell className="h-4 w-4 text-muted-foreground" />
              </div>
              <p className="text-xs font-medium text-foreground">No notifications</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">You&apos;re all caught up.</p>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {notifications.map((notif) => {
                const config = getCategoryConfig(notif.type);
                const Icon = config.icon;

                return (
                  <div
                    key={notif.id}
                    className={`flex gap-3 px-4 py-3 transition-colors cursor-pointer ${
                      !notif.is_read ? "bg-muted/35 hover:bg-muted/50" : "hover:bg-muted/25"
                    }`}
                    onClick={() => !notif.is_read && markAsRead(notif.id)}
                    role="button"
                    tabIndex={0}
                  >
                    <div className={`mt-0.5 shrink-0 flex items-center justify-center h-7 w-7 rounded-full ${config.bg}`}>
                      <Icon className={`h-3.5 w-3.5 ${config.color}`} />
                    </div>
                    <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className={`text-xs leading-snug ${!notif.is_read ? "font-medium text-foreground" : "text-foreground/80"}`}>
                          {notif.title}
                        </p>
                        <div className="flex items-center gap-1.5 shrink-0 mt-0.5">
                          <span className="text-[10px] text-muted-foreground tabular-nums whitespace-nowrap">
                            {formatDistanceToNow(new Date(notif.created_at), { addSuffix: true })}
                          </span>
                          {!notif.is_read && (
                            <span className="h-1.5 w-1.5 rounded-full bg-orange-500" />
                          )}
                        </div>
                      </div>
                      <p className="text-[11px] text-muted-foreground line-clamp-2 leading-relaxed">
                        {notif.body}
                      </p>
                    </div>
                  </div>
                );
              })}

              {hasMore && (
                <div className="p-2 flex justify-center">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={(e) => { e.stopPropagation(); loadMore(); }}
                    className="h-7 text-xs text-muted-foreground hover:text-foreground"
                  >
                    Load more
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
