"use client";

import {
    Archive,
    ChevronRight,
    ExternalLink,
    Folder,
    FolderOpen,
    FolderPlus,
    Layers,
    Plus,
    Puzzle,
    RotateCcw,
    Search,
    Sparkles,
    Trash2,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
    createToolApiV1ToolsPost,
    deleteToolApiV1ToolsToolUuidDelete,
    listToolsApiV1ToolsGet,
    unarchiveToolApiV1ToolsToolUuidUnarchivePost,
    updateToolApiV1ToolsToolUuidPut,
} from "@/client/sdk.gen";
import type { CreateToolRequest, ToolResponse } from "@/client/types.gen";
import { CredentialSelector } from "@/components/http";
import { ToolIconPicker } from "@/components/tools/ToolIconPicker";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { detailFromError } from "@/lib/apiError";
import { useAuth } from "@/lib/auth";

import {
    createMcpDefinition,
    createToolDefinition,
    getCategoryConfig,
    getMcpToolFolders,
    getMcpToolsList,
    getToolFolder,
    MCP_URL_PATTERN,
    TOOL_CATEGORIES,
    withMcpToolFolder,
    withToolFolder,
    type ToolCategory,
} from "./config";

type SidebarView =
    | { kind: "all" }
    | { kind: "uncategorized" }
    | { kind: "archived" }
    | { kind: "folder"; name: string }
    | { kind: "mcp"; toolUuid: string };

const CUSTOM_FOLDERS_STORAGE_KEY = "talkar_tool_folders";

export default function ToolsPage() {
    const { user, getAccessToken, redirectToLogin, loading } = useAuth();
    const router = useRouter();

    const [tools, setTools] = useState<ToolResponse[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [searchQuery, setSearchQuery] = useState("");
    const [categoryFilter, setCategoryFilter] = useState<string>("all");
    const [sidebarView, setSidebarView] = useState<SidebarView>({ kind: "all" });

    // Folders state (combined from tool definitions + local user-created folders)
    const [localFolders, setLocalFolders] = useState<string[]>(() => {
        if (typeof window === "undefined") return [];
        try {
            const raw = localStorage.getItem(CUSTOM_FOLDERS_STORAGE_KEY);
            return raw ? JSON.parse(raw) : [];
        } catch {
            return [];
        }
    });
    const [isAddingFolder, setIsAddingFolder] = useState(false);
    const [newFolderInput, setNewFolderInput] = useState("");
    const [savingToolUuid, setSavingToolUuid] = useState<string | null>(null);

    // Create dialog state
    const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false);
    const [newToolName, setNewToolName] = useState("");
    const [newToolDescription, setNewToolDescription] = useState("");
    const [newToolCategory, setNewToolCategory] = useState<ToolCategory>("http_api");
    const [newToolFolder, setNewToolFolder] = useState<string>("");
    const [newToolIcon, setNewToolIcon] = useState<string>("globe");
    const [newToolIconColor, setNewToolIconColor] = useState<string>("#3B82F6");
    const [isCreating, setIsCreating] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [createError, setCreateError] = useState<string | null>(null);

    // MCP-specific create dialog state
    const [mcpUrl, setMcpUrl] = useState("");
    const [mcpCredentialUuid, setMcpCredentialUuid] = useState("");
    const [mcpToolsFilter, setMcpToolsFilter] = useState("");

    useEffect(() => {
        if (!loading && !user) {
            redirectToLogin();
        }
    }, [loading, user, redirectToLogin]);

    const persistLocalFolders = (folders: string[]) => {
        setLocalFolders(folders);
        try {
            localStorage.setItem(CUSTOM_FOLDERS_STORAGE_KEY, JSON.stringify(folders));
        } catch {
            // ignore storage errors
        }
    };

    const fetchTools = useCallback(async () => {
        if (loading || !user) return;
        try {
            setIsLoading(true);
            setError(null);
            const accessToken = await getAccessToken();

            const response = await listToolsApiV1ToolsGet({
                headers: { Authorization: `Bearer ${accessToken}` },
                query: { status: "active,archived" },
            });

            if (response.data) {
                setTools(response.data);
            }
        } catch (err) {
            setError("Failed to fetch tools");
            console.error("Error fetching tools:", err);
        } finally {
            setIsLoading(false);
        }
    }, [loading, user, getAccessToken]);

    useEffect(() => {
        fetchTools();
    }, [fetchTools]);

    const activeTools = useMemo(() => tools.filter((t) => t.status === "active"), [tools]);
    const archivedTools = useMemo(() => tools.filter((t) => t.status === "archived"), [tools]);
    const mcpServers = useMemo(() => activeTools.filter((t) => t.category === "mcp"), [activeTools]);

    // Collect all folder names from tools, MCP child tool mappings, and localFolders
    const allFolders = useMemo(() => {
        const set = new Set<string>(localFolders);
        for (const tool of activeTools) {
            const f = getToolFolder(tool.definition);
            if (f) set.add(f);
            if (tool.category === "mcp") {
                const mcpMap = getMcpToolFolders(tool.definition);
                Object.values(mcpMap).forEach((val) => {
                    if (val?.trim()) set.add(val.trim());
                });
            }
        }
        return Array.from(set).sort((a, b) => a.localeCompare(b));
    }, [activeTools, localFolders]);

    const handleCreateFolder = () => {
        const trimmed = newFolderInput.trim();
        if (!trimmed) {
            setIsAddingFolder(false);
            return;
        }
        if (!localFolders.includes(trimmed)) {
            persistLocalFolders([...localFolders, trimmed]);
        }
        setNewFolderInput("");
        setIsAddingFolder(false);
        setSidebarView({ kind: "folder", name: trimmed });
    };

    const handleMoveToolToFolder = async (tool: ToolResponse, folder: string | null) => {
        try {
            setSavingToolUuid(tool.tool_uuid);
            const accessToken = await getAccessToken();
            const updatedDef = withToolFolder((tool.definition || {}) as Record<string, any>, folder);

            const res = await updateToolApiV1ToolsToolUuidPut({
                path: { tool_uuid: tool.tool_uuid },
                body: { definition: updatedDef as any },
                headers: { Authorization: `Bearer ${accessToken}` },
            });

            if (res.data) {
                setTools((prev) => prev.map((t) => (t.tool_uuid === tool.tool_uuid ? res.data! : t)));
            }
        } catch (err) {
            setError("Failed to move tool to folder");
            console.error(err);
        } finally {
            setSavingToolUuid(null);
        }
    };

    const handleMoveMcpChildToFolder = async (
        mcpTool: ToolResponse,
        childToolName: string,
        folder: string | null
    ) => {
        try {
            setSavingToolUuid(mcpTool.tool_uuid);
            const accessToken = await getAccessToken();
            const updatedDef = withMcpToolFolder(
                (mcpTool.definition || {}) as Record<string, any>,
                childToolName,
                folder
            );

            const res = await updateToolApiV1ToolsToolUuidPut({
                path: { tool_uuid: mcpTool.tool_uuid },
                body: { definition: updatedDef as any },
                headers: { Authorization: `Bearer ${accessToken}` },
            });

            if (res.data) {
                setTools((prev) => prev.map((t) => (t.tool_uuid === mcpTool.tool_uuid ? res.data! : t)));
            }
        } catch (err) {
            setError("Failed to assign MCP tool folder");
            console.error(err);
        } finally {
            setSavingToolUuid(null);
        }
    };

    const handleUpdateToolIcon = async (tool: ToolResponse, icon: string, iconColor: string) => {
        try {
            setSavingToolUuid(tool.tool_uuid);
            const accessToken = await getAccessToken();
            const res = await updateToolApiV1ToolsToolUuidPut({
                path: { tool_uuid: tool.tool_uuid },
                body: { icon, icon_color: iconColor },
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (res.data) {
                setTools((prev) => prev.map((t) => (t.tool_uuid === tool.tool_uuid ? res.data! : t)));
            }
        } catch (err) {
            setError("Failed to update tool logo");
            console.error(err);
        } finally {
            setSavingToolUuid(null);
        }
    };

    const handleCreateTool = async () => {
        if (!newToolName.trim()) {
            setCreateError("Please enter a name for the tool");
            return;
        }
        if (newToolCategory === "mcp" && !mcpUrl.trim()) {
            setCreateError("Please enter the MCP server URL");
            return;
        }
        if (newToolCategory === "mcp" && !MCP_URL_PATTERN.test(mcpUrl.trim())) {
            setCreateError("MCP server URL must start with http:// or https://");
            return;
        }

        try {
            setIsCreating(true);
            setCreateError(null);
            const accessToken = await getAccessToken();
            const categoryConfig = getCategoryConfig(newToolCategory);

            const baseDef =
                newToolCategory === "mcp"
                    ? createMcpDefinition(mcpUrl, mcpCredentialUuid, mcpToolsFilter)
                    : createToolDefinition(newToolCategory);

            const definition = withToolFolder(baseDef as Record<string, any>, newToolFolder || null);

            const requestBody: CreateToolRequest = {
                name: newToolName,
                description: newToolDescription || undefined,
                category: newToolCategory as any,
                icon: newToolIcon || categoryConfig?.iconName || "globe",
                icon_color: newToolIconColor || categoryConfig?.iconColor || "#3B82F6",
                definition: definition as any,
            };

            const response = await createToolApiV1ToolsPost({
                body: requestBody,
                headers: { Authorization: `Bearer ${accessToken}` },
            });

            if (response.error) {
                setCreateError(detailFromError(response.error, "Failed to create tool"));
                return;
            }

            if (response.data) {
                setIsCreateDialogOpen(false);
                setNewToolName("");
                setNewToolDescription("");
                setNewToolCategory("http_api");
                setNewToolFolder("");
                setNewToolIcon("globe");
                setNewToolIconColor("#3B82F6");
                setMcpUrl("");
                setMcpCredentialUuid("");
                setMcpToolsFilter("");
                router.push(`/tools/${response.data.tool_uuid}`);
            }
        } catch (err: unknown) {
            setCreateError(detailFromError(err, "Failed to create tool"));
        } finally {
            setIsCreating(false);
        }
    };

    const handleDeleteTool = async (toolUuid: string, e: React.MouseEvent) => {
        e.stopPropagation();
        if (!confirm("Are you sure you want to archive this tool?")) return;
        try {
            setError(null);
            const accessToken = await getAccessToken();
            await deleteToolApiV1ToolsToolUuidDelete({
                path: { tool_uuid: toolUuid },
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            fetchTools();
        } catch {
            setError("Failed to archive tool");
        }
    };

    const handleUnarchiveTool = async (toolUuid: string, e: React.MouseEvent) => {
        e.stopPropagation();
        try {
            setError(null);
            const accessToken = await getAccessToken();
            await unarchiveToolApiV1ToolsToolUuidUnarchivePost({
                path: { tool_uuid: toolUuid },
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            fetchTools();
        } catch {
            setError("Failed to unarchive tool");
        }
    };

    // Count items per folder (including MCP child tools assigned to that folder)
    const getFolderCount = (folderName: string) => {
        let count = activeTools.filter((t) => getToolFolder(t.definition) === folderName).length;
        for (const mcp of mcpServers) {
            const childMap = getMcpToolFolders(mcp.definition);
            const childList = getMcpToolsList(mcp.definition);
            count += childList.filter((name) => childMap[name] === folderName).length;
        }
        return count;
    };

    const uncategorizedCount = activeTools.filter((t) => !getToolFolder(t.definition)).length;

    // Filter visible tools for the current view
    const visibleTools = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        const base = sidebarView.kind === "archived" ? archivedTools : activeTools;

        return base.filter((tool) => {
            if (categoryFilter !== "all" && tool.category !== categoryFilter) return false;
            if (sidebarView.kind === "uncategorized" && getToolFolder(tool.definition)) return false;
            if (sidebarView.kind === "folder" && getToolFolder(tool.definition) !== sidebarView.name) {
                return false;
            }
            if (sidebarView.kind === "mcp" && tool.tool_uuid !== sidebarView.toolUuid) return false;

            if (!q) return true;
            const childMatch =
                tool.category === "mcp" &&
                getMcpToolsList(tool.definition).some((name) => name.toLowerCase().includes(q));
            return (
                tool.name.toLowerCase().includes(q) ||
                Boolean(tool.description?.toLowerCase().includes(q)) ||
                childMatch
            );
        });
    }, [activeTools, archivedTools, sidebarView, categoryFilter, searchQuery]);

    // Child MCP tools assigned to the currently selected custom folder
    const folderMcpChildren = useMemo(() => {
        if (sidebarView.kind !== "folder") return [];
        const q = searchQuery.trim().toLowerCase();
        const items: Array<{ mcpTool: ToolResponse; childName: string }> = [];
        for (const mcp of mcpServers) {
            const childMap = getMcpToolFolders(mcp.definition);
            for (const childName of getMcpToolsList(mcp.definition)) {
                if (childMap[childName] === sidebarView.name) {
                    if (!q || childName.toLowerCase().includes(q) || mcp.name.toLowerCase().includes(q)) {
                        items.push({ mcpTool: mcp, childName });
                    }
                }
            }
        }
        return items;
    }, [sidebarView, mcpServers, searchQuery]);

    const selectedMcpServer =
        sidebarView.kind === "mcp"
            ? mcpServers.find((m) => m.tool_uuid === sidebarView.toolUuid) ?? null
            : null;

    const getCategoryBadge = (category: string) => {
        switch (category) {
            case "http_api":
                return <Badge variant="secondary" className="text-[10px] font-medium">HTTP API</Badge>;
            case "end_call":
                return <Badge variant="destructive" className="text-[10px] font-medium">End Call</Badge>;
            case "calculator":
                return <Badge variant="secondary" className="text-[10px] font-medium">Calculator</Badge>;
            case "native":
                return <Badge variant="secondary" className="text-[10px] font-medium">Native</Badge>;
            case "mcp":
                return (
                    <Badge variant="outline" className="text-[10px] font-medium border-orange-500/40 text-orange-500 bg-orange-500/10">
                        MCP Server
                    </Badge>
                );
            default:
                return <Badge variant="outline" className="text-[10px] font-medium">{category}</Badge>;
        }
    };

    const viewTitle =
        sidebarView.kind === "all"
            ? "All Tools"
            : sidebarView.kind === "uncategorized"
              ? "Uncategorized"
              : sidebarView.kind === "archived"
                ? "Archived Tools"
                : sidebarView.kind === "folder"
                  ? sidebarView.name
                  : selectedMcpServer?.name || "MCP Server";

    return (
        <div className="flex h-full min-h-[calc(100vh-4rem)] bg-background">
            {/* Left Folder & MCP Sidebar */}
            <aside className="hidden md:flex sticky top-0 h-[calc(100vh-4rem)] overflow-y-auto w-60 shrink-0 flex-col border-r border-border bg-card/40 p-3.5 space-y-5">
                <div className="space-y-1">
                    <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        Library
                    </p>
                    <button
                        type="button"
                        onClick={() => setSidebarView({ kind: "all" })}
                        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                            sidebarView.kind === "all"
                                ? "bg-orange-500/10 text-orange-500"
                                : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                        }`}
                    >
                        <span className="flex items-center gap-2">
                            <Layers className="h-3.5 w-3.5" />
                            All Tools
                        </span>
                        <span className="text-[11px] tabular-nums opacity-75">{activeTools.length}</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setSidebarView({ kind: "uncategorized" })}
                        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                            sidebarView.kind === "uncategorized"
                                ? "bg-orange-500/10 text-orange-500"
                                : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                        }`}
                    >
                        <span className="flex items-center gap-2">
                            <Sparkles className="h-3.5 w-3.5" />
                            Uncategorized
                        </span>
                        <span className="text-[11px] tabular-nums opacity-75">{uncategorizedCount}</span>
                    </button>
                </div>

                {/* Custom Folders */}
                <div className="space-y-1">
                    <div className="flex items-center justify-between px-2.5 pb-1">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                            Folders
                        </p>
                        <button
                            type="button"
                            onClick={() => setIsAddingFolder((v) => !v)}
                            title="New folder"
                            className="text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                            <FolderPlus className="h-3.5 w-3.5" />
                        </button>
                    </div>

                    {isAddingFolder && (
                        <div className="px-1 pb-1.5 flex items-center gap-1">
                            <Input
                                value={newFolderInput}
                                onChange={(e) => setNewFolderInput(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter") handleCreateFolder();
                                    if (e.key === "Escape") setIsAddingFolder(false);
                                }}
                                placeholder="Folder name..."
                                autoFocus
                                className="h-7 text-xs px-2"
                            />
                            <Button size="sm" className="h-7 px-2 text-[11px]" onClick={handleCreateFolder}>
                                Add
                            </Button>
                        </div>
                    )}

                    {allFolders.length === 0 && !isAddingFolder ? (
                        <p className="px-2.5 py-1 text-[11px] text-muted-foreground/60">
                            No folders yet
                        </p>
                    ) : (
                        allFolders.map((folderName) => {
                            const isSelected = sidebarView.kind === "folder" && sidebarView.name === folderName;
                            return (
                                <button
                                    key={folderName}
                                    type="button"
                                    onClick={() => setSidebarView({ kind: "folder", name: folderName })}
                                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                                        isSelected
                                            ? "bg-orange-500/10 text-orange-500"
                                            : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                                    }`}
                                >
                                    <span className="flex items-center gap-2 min-w-0">
                                        {isSelected ? (
                                            <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                                        ) : (
                                            <Folder className="h-3.5 w-3.5 shrink-0" />
                                        )}
                                        <span className="truncate">{folderName}</span>
                                    </span>
                                    <span className="text-[11px] tabular-nums opacity-75 shrink-0">
                                        {getFolderCount(folderName)}
                                    </span>
                                </button>
                            );
                        })
                    )}
                </div>

                {/* MCP Servers as Smart Folders */}
                <div className="space-y-1">
                    <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        MCP Servers
                    </p>
                    {mcpServers.length === 0 ? (
                        <p className="px-2.5 py-1 text-[11px] text-muted-foreground/60">
                            No MCP servers
                        </p>
                    ) : (
                        mcpServers.map((mcp) => {
                            const isSelected = sidebarView.kind === "mcp" && sidebarView.toolUuid === mcp.tool_uuid;
                            const childCount = getMcpToolsList(mcp.definition).length;
                            return (
                                <button
                                    key={mcp.tool_uuid}
                                    type="button"
                                    onClick={() => setSidebarView({ kind: "mcp", toolUuid: mcp.tool_uuid })}
                                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                                        isSelected
                                            ? "bg-orange-500/10 text-orange-500"
                                            : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                                    }`}
                                >
                                    <span className="flex items-center gap-2 min-w-0">
                                        <Puzzle className="h-3.5 w-3.5 shrink-0" />
                                        <span className="truncate">{mcp.name}</span>
                                    </span>
                                    <span className="text-[11px] tabular-nums opacity-75 shrink-0">
                                        {childCount > 0 ? childCount : "All"}
                                    </span>
                                </button>
                            );
                        })
                    )}
                </div>

                <div className="pt-2 border-t border-border/60 mt-auto">
                    <button
                        type="button"
                        onClick={() => setSidebarView({ kind: "archived" })}
                        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                            sidebarView.kind === "archived"
                                ? "bg-orange-500/10 text-orange-500"
                                : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                        }`}
                    >
                        <span className="flex items-center gap-2">
                            <Archive className="h-3.5 w-3.5" />
                            Archived
                        </span>
                        <span className="text-[11px] tabular-nums opacity-75">{archivedTools.length}</span>
                    </button>
                </div>
            </aside>

            {/* Main Workspace */}
            <main className="flex-1 min-w-0 px-6 md:px-8 pb-8 space-y-6">
                {/* Sticky Header + Search & Filter Bar */}
                <div className="sticky top-0 z-20 -mx-6 md:-mx-8 px-6 md:px-8 pt-6 pb-4 bg-background/95 backdrop-blur-xs border-b border-border/60 space-y-4">
                    {/* Header */}
                    <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="space-y-1">
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <button
                                type="button"
                                onClick={() => setSidebarView({ kind: "all" })}
                                className="hover:text-foreground cursor-pointer"
                            >
                                Tools
                            </button>
                            {sidebarView.kind !== "all" && (
                                <>
                                    <ChevronRight className="h-3 w-3" />
                                    <span className="text-foreground font-medium">{viewTitle}</span>
                                </>
                            )}
                        </div>
                        <h1 className="text-xl font-semibold tracking-tight text-foreground">{viewTitle}</h1>
                    </div>

                    <Button
                        onClick={() => {
                            if (sidebarView.kind === "folder") {
                                setNewToolFolder(sidebarView.name);
                            }
                            setIsCreateDialogOpen(true);
                        }}
                        className="h-9 px-4 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold gap-1.5 cursor-pointer"
                    >
                        <Plus className="h-4 w-4" />
                        New Tool
                    </Button>
                </div>

                {/* Search & Category Filter Bar */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="relative flex-1 min-w-[220px] max-w-md">
                        <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                        <Input
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="Search tools or MCP endpoints..."
                            className="h-9 pl-9 text-xs bg-card"
                        />
                    </div>

                    {sidebarView.kind !== "mcp" && (
                        <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-0.5">
                            {[
                                { id: "all", label: "All" },
                                { id: "http_api", label: "HTTP API" },
                                { id: "mcp", label: "MCP" },
                                { id: "transfer_call", label: "Transfer" },
                                { id: "end_call", label: "End Call" },
                            ].map((pill) => (
                                <button
                                    key={pill.id}
                                    type="button"
                                    onClick={() => setCategoryFilter(pill.id)}
                                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                                        categoryFilter === pill.id
                                            ? "bg-muted text-foreground"
                                            : "text-muted-foreground hover:text-foreground"
                                    }`}
                                >
                                    {pill.label}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
                </div>

                {error && (
                    <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs text-destructive font-medium">
                        {error}
                    </div>
                )}

                {/* MCP Server Folder Detail View */}
                {selectedMcpServer ? (
                    <div className="space-y-4">
                        <div className="rounded-xl border border-border bg-card p-4 flex flex-wrap items-center justify-between gap-4">
                            <div className="space-y-1 min-w-0">
                                <div className="flex items-center gap-2">
                                    <Puzzle className="h-4 w-4 text-orange-500" />
                                    <span className="text-sm font-semibold text-foreground">{selectedMcpServer.name}</span>
                                    {getCategoryBadge("mcp")}
                                </div>
                                <p className="text-xs text-muted-foreground font-mono truncate">
                                    {(selectedMcpServer.definition as any)?.config?.url || "No endpoint configured"}
                                </p>
                            </div>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => router.push(`/tools/${selectedMcpServer.tool_uuid}`)}
                                className="h-8 text-xs gap-1.5"
                            >
                                Configure Server <ExternalLink className="h-3.5 w-3.5" />
                            </Button>
                        </div>

                        <div className="space-y-2">
                            <div className="flex items-center justify-between">
                                <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                    MCP Tools & Folder Mapping
                                </h2>
                                <span className="text-[11px] text-muted-foreground">
                                    Assign individual MCP tools to folders
                                </span>
                            </div>

                            {getMcpToolsList(selectedMcpServer.definition).length === 0 ? (
                                <div className="rounded-xl border border-dashed border-border p-8 text-center space-y-2">
                                    <p className="text-xs font-medium text-foreground">
                                        All server tools exposed (no tools filter set)
                                    </p>
                                    <p className="text-[11px] text-muted-foreground">
                                        Add tool names in Configure Server → Tools Filter to assign individual MCP tools to folders.
                                    </p>
                                </div>
                            ) : (
                                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                                    {getMcpToolsList(selectedMcpServer.definition).map((childName) => {
                                        const assignedFolder = getMcpToolFolders(selectedMcpServer.definition)[childName] || "";
                                        return (
                                            <div
                                                key={childName}
                                                className="rounded-xl border border-border bg-card p-3.5 flex flex-col justify-between gap-3"
                                            >
                                                <div className="flex items-start justify-between gap-2">
                                                    <div className="min-w-0">
                                                        <p className="text-xs font-semibold font-mono text-foreground truncate">
                                                            {childName}
                                                        </p>
                                                        <p className="text-[11px] text-muted-foreground">
                                                            via {selectedMcpServer.name}
                                                        </p>
                                                    </div>
                                                    <Puzzle className="h-3.5 w-3.5 text-orange-500 shrink-0" />
                                                </div>
                                                <Select
                                                    value={assignedFolder || "__none__"}
                                                    disabled={savingToolUuid === selectedMcpServer.tool_uuid}
                                                    onValueChange={(val) =>
                                                        handleMoveMcpChildToFolder(
                                                            selectedMcpServer,
                                                            childName,
                                                            val === "__none__" ? null : val
                                                        )
                                                    }
                                                >
                                                    <SelectTrigger className="h-7 text-[11px] bg-background">
                                                        <SelectValue placeholder="Assign folder..." />
                                                    </SelectTrigger>
                                                    <SelectContent>
                                                        <SelectItem value="__none__" className="text-xs">
                                                            No folder
                                                        </SelectItem>
                                                        {allFolders.map((f) => (
                                                            <SelectItem key={f} value={f} className="text-xs">
                                                                {f}
                                                            </SelectItem>
                                                        ))}
                                                    </SelectContent>
                                                </Select>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </div>
                ) : isLoading ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                        {[...Array(6)].map((_, i) => (
                            <Skeleton key={i} className="h-36 rounded-xl" />
                        ))}
                    </div>
                ) : visibleTools.length === 0 && folderMcpChildren.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-border bg-card/40 p-12 text-center space-y-2">
                        <Folder className="h-7 w-7 text-muted-foreground/40 mx-auto" />
                        <p className="text-sm font-medium text-foreground">No tools found</p>
                        <p className="text-xs text-muted-foreground">
                            {searchQuery
                                ? "Try a different search term or clear filters."
                                : "Create a new tool or move tools into this folder."}
                        </p>
                    </div>
                ) : (
                    <div className="space-y-6">
                        {visibleTools.length > 0 && (
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                                {visibleTools.map((tool) => {
                                    const currentFolder = getToolFolder(tool.definition);
                                    const mcpChildCount =
                                        tool.category === "mcp" ? getMcpToolsList(tool.definition).length : 0;

                                    return (
                                        <div
                                            key={tool.tool_uuid}
                                            onClick={() => router.push(`/tools/${tool.tool_uuid}`)}
                                            className="group rounded-xl border border-border bg-card p-4 flex flex-col justify-between gap-4 hover:border-orange-500/40 transition-all cursor-pointer"
                                        >
                                            <div className="space-y-2.5">
                                                <div className="flex items-start justify-between gap-2">
                                                    <div className="flex items-center gap-2.5 min-w-0">
                                                        <ToolIconPicker
                                                            compact
                                                            icon={tool.icon || "globe"}
                                                            iconColor={tool.icon_color || "#3B82F6"}
                                                            onChange={(nextIcon, nextColor) =>
                                                                handleUpdateToolIcon(tool, nextIcon, nextColor)
                                                            }
                                                        />
                                                        <div className="min-w-0">
                                                            <h3 className="text-sm font-semibold text-foreground truncate group-hover:text-orange-500 transition-colors">
                                                                {tool.name}
                                                            </h3>
                                                            <div className="flex items-center gap-1.5 mt-0.5">
                                                                {getCategoryBadge(tool.category)}
                                                                {mcpChildCount > 0 && (
                                                                    <span className="text-[10px] text-muted-foreground">
                                                                        {mcpChildCount} tools
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                    </div>

                                                    {tool.status === "archived" ? (
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            className="h-7 w-7 text-muted-foreground hover:text-foreground"
                                                            onClick={(e) => handleUnarchiveTool(tool.tool_uuid, e)}
                                                            title="Restore tool"
                                                        >
                                                            <RotateCcw className="h-3.5 w-3.5" />
                                                        </Button>
                                                    ) : (
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            className="h-7 w-7 text-muted-foreground hover:text-destructive opacity-0 group-hover:opacity-100 transition-opacity"
                                                            onClick={(e) => handleDeleteTool(tool.tool_uuid, e)}
                                                            title="Archive tool"
                                                        >
                                                            <Trash2 className="h-3.5 w-3.5" />
                                                        </Button>
                                                    )}
                                                </div>

                                                <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                                                    {tool.description || "No description provided."}
                                                </p>
                                            </div>

                                            <div
                                                className="pt-2.5 border-t border-border/60 flex items-center justify-between gap-2"
                                                onClick={(e) => e.stopPropagation()}
                                            >
                                                <Select
                                                    value={currentFolder || "__none__"}
                                                    disabled={savingToolUuid === tool.tool_uuid}
                                                    onValueChange={(val) =>
                                                        handleMoveToolToFolder(tool, val === "__none__" ? null : val)
                                                    }
                                                >
                                                    <SelectTrigger className="h-7 w-auto min-w-[125px] text-[11px] bg-background border-border/70">
                                                        <Folder className="h-3 w-3 mr-1 text-muted-foreground shrink-0" />
                                                        <SelectValue placeholder="No folder" />
                                                    </SelectTrigger>
                                                    <SelectContent>
                                                        <SelectItem value="__none__" className="text-xs">
                                                            No folder
                                                        </SelectItem>
                                                        {allFolders.map((f) => (
                                                            <SelectItem key={f} value={f} className="text-xs">
                                                                {f}
                                                            </SelectItem>
                                                        ))}
                                                    </SelectContent>
                                                </Select>

                                                <span className="text-[11px] text-muted-foreground group-hover:text-orange-500 inline-flex items-center gap-1">
                                                    Open <ExternalLink className="h-3 w-3" />
                                                </span>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        {/* MCP Child Tools assigned to this folder */}
                        {folderMcpChildren.length > 0 && (
                            <div className="space-y-3">
                                <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                    MCP Tools in {sidebarView.kind === "folder" ? sidebarView.name : ""}
                                </h2>
                                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                                    {folderMcpChildren.map(({ mcpTool, childName }) => (
                                        <div
                                            key={`${mcpTool.tool_uuid}-${childName}`}
                                            onClick={() => setSidebarView({ kind: "mcp", toolUuid: mcpTool.tool_uuid })}
                                            className="rounded-xl border border-border bg-card p-3.5 flex items-center justify-between gap-3 hover:border-orange-500/40 transition-colors cursor-pointer"
                                        >
                                            <div className="min-w-0">
                                                <p className="text-xs font-semibold font-mono text-foreground truncate">
                                                    {childName}
                                                </p>
                                                <p className="text-[11px] text-muted-foreground truncate">
                                                    MCP: {mcpTool.name}
                                                </p>
                                            </div>
                                            <Puzzle className="h-4 w-4 text-orange-500 shrink-0" />
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </main>

            {/* Create Tool Dialog */}
            <Dialog
                open={isCreateDialogOpen}
                onOpenChange={(open) => {
                    setIsCreateDialogOpen(open);
                    if (open) {
                        setCreateError(null);
                    } else {
                        setMcpUrl("");
                        setMcpCredentialUuid("");
                        setMcpToolsFilter("");
                    }
                }}
            >
                <DialogContent className="max-w-md rounded-xl bg-background border border-border shadow-lg p-6">
                    <DialogHeader className="space-y-1.5">
                        <DialogTitle className="text-base font-bold text-foreground">Create New Tool</DialogTitle>
                        <DialogDescription className="text-xs text-muted-foreground leading-relaxed">
                            Create a new tool that can be used in your workflows.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4 py-3">
                        <div className="space-y-2">
                            <Label className="text-xs font-bold text-foreground">Tool Type</Label>
                            <Select
                                value={newToolCategory}
                                onValueChange={(v) => {
                                    const category = v as ToolCategory;
                                    setNewToolCategory(category);
                                    setCreateError(null);
                                    const categoryConfig = getCategoryConfig(category);
                                    if (categoryConfig) {
                                        setNewToolIcon(categoryConfig.iconName);
                                        setNewToolIconColor(categoryConfig.iconColor);
                                    }
                                    if (categoryConfig?.autoFill) {
                                        setNewToolName(categoryConfig.autoFill.name);
                                        setNewToolDescription(categoryConfig.autoFill.description);
                                    }
                                }}
                            >
                                <SelectTrigger className="h-9 rounded-lg border-border bg-background text-xs">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent className="rounded-lg text-xs">
                                    {TOOL_CATEGORIES.map((category) => (
                                        <SelectItem
                                            key={category.value}
                                            value={category.value}
                                            disabled={category.disabled}
                                            className="text-xs"
                                        >
                                            {category.label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>

                        <div className="space-y-2">
                            <Label htmlFor="name" className="text-xs font-bold text-foreground">Tool Name</Label>
                            <Input
                                id="name"
                                value={newToolName}
                                onChange={(e) => setNewToolName(e.target.value)}
                                placeholder="e.g., Book Appointment, Check Inventory"
                                className="h-9 rounded-lg border-border bg-background text-xs"
                            />
                        </div>

                        <div className="space-y-2">
                            <Label htmlFor="description" className="text-xs font-bold text-foreground">Description (Optional)</Label>
                            <Input
                                id="description"
                                value={newToolDescription}
                                onChange={(e) => setNewToolDescription(e.target.value)}
                                placeholder="What does this tool do?"
                                className="h-9 rounded-lg border-border bg-background text-xs"
                            />
                        </div>

                        <div className="space-y-2">
                            <Label className="text-xs font-bold text-foreground">Logo / Icon</Label>
                            <ToolIconPicker
                                icon={newToolIcon}
                                iconColor={newToolIconColor}
                                onChange={(nextIcon, nextColor) => {
                                    setNewToolIcon(nextIcon);
                                    setNewToolIconColor(nextColor);
                                }}
                            />
                        </div>

                        <div className="space-y-2">
                            <Label className="text-xs font-bold text-foreground">Folder (Optional)</Label>
                            <Select
                                value={newToolFolder || "__none__"}
                                onValueChange={(v) => setNewToolFolder(v === "__none__" ? "" : v)}
                            >
                                <SelectTrigger className="h-9 rounded-lg border-border bg-background text-xs">
                                    <SelectValue placeholder="No folder" />
                                </SelectTrigger>
                                <SelectContent className="rounded-lg text-xs">
                                    <SelectItem value="__none__" className="text-xs">No folder</SelectItem>
                                    {allFolders.map((f) => (
                                        <SelectItem key={f} value={f} className="text-xs">{f}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>

                        {newToolCategory === "mcp" && (
                            <div className="space-y-4 pt-2 border-t border-border">
                                <div className="space-y-2">
                                    <Label htmlFor="mcp-url" className="text-xs font-bold text-foreground">MCP Server URL</Label>
                                    <Input
                                        id="mcp-url"
                                        value={mcpUrl}
                                        onChange={(e) => setMcpUrl(e.target.value)}
                                        placeholder="https://your-mcp-server.example.com/mcp"
                                        className="h-9 rounded-lg border-border bg-background text-xs"
                                    />
                                </div>
                                <CredentialSelector
                                    value={mcpCredentialUuid}
                                    onChange={setMcpCredentialUuid}
                                    label="Credential (Optional)"
                                    description="Select a credential for authenticating with the MCP server, or leave empty for no auth."
                                />
                                <div className="space-y-2">
                                    <Label htmlFor="mcp-tools-filter" className="text-xs font-bold text-foreground">Tools Filter (Optional)</Label>
                                    <Input
                                        id="mcp-tools-filter"
                                        value={mcpToolsFilter}
                                        onChange={(e) => setMcpToolsFilter(e.target.value)}
                                        placeholder="e.g., tool_one, tool_two"
                                        className="h-9 rounded-lg border-border bg-background text-xs"
                                    />
                                </div>
                            </div>
                        )}
                    </div>
                    {createError && (
                        <div className="p-3 bg-destructive/10 border border-destructive/20 rounded-lg text-destructive text-xs font-semibold">
                            {createError}
                        </div>
                    )}
                    <DialogFooter className="mt-4 gap-3">
                        <Button
                            variant="outline"
                            onClick={() => setIsCreateDialogOpen(false)}
                            className="h-9 px-4 rounded-lg text-xs font-semibold"
                        >
                            Cancel
                        </Button>
                        <Button
                            onClick={handleCreateTool}
                            disabled={isCreating}
                            className="h-9 px-4 rounded-lg bg-orange-500 hover:bg-orange-600 text-white shadow-sm font-semibold text-xs cursor-pointer"
                        >
                            {isCreating ? "Creating..." : "Create Tool"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
