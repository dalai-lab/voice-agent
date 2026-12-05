"use client";

import { Calculator, Cog, Globe, type LucideIcon, PhoneForwarded, PhoneOff, Puzzle, Wrench } from "lucide-react";
import { type ReactNode } from "react";
import { BrandSvgIcon, getSimpleIconBySlug } from "@/components/tools/ToolIconPicker";

import type {
    CalculatorToolDefinition,
    EndCallConfig,
    EndCallToolDefinition,
    HttpApiToolDefinition,
    McpToolDefinition,
    PresetToolParameter,
    ToolParameter,
    TransferCallConfig,
    TransferCallToolDefinition,
    WaitToolDefinition,
} from "@/client/types.gen";

export type ToolCategory = "http_api" | "end_call" | "transfer_call" | "calculator" | "wait" | "native" | "integration" | "mcp";

export type EndCallMessageType = "none" | "custom" | "audio";
export type TransferDestinationSource = "static" | "dynamic" | "context_mapping";

export interface ContextDestinationRoute {
    context_value: string;
    destination: string;
}

export interface ContextDestinationRouteRow extends ContextDestinationRoute {
    id: string;
}

export interface ContextDestinationMappingConfig {
    context_path: string;
    routes: ContextDestinationRoute[];
    fallback_destination?: string | null;
}

export interface TransferResolverConfig {
    type: "http";
    url: string;
    headers?: Record<string, string> | null;
    credential_uuid?: string | null;
    timeout_ms: number;
    wait_message?: string | null;
    parameters?: ToolParameter[] | null;
    preset_parameters?: PresetToolParameter[] | null;
}

export interface ExtendedTransferCallConfig extends TransferCallConfig {
    destination_source?: TransferDestinationSource;
    resolver?: TransferResolverConfig | null;
    context_mapping?: ContextDestinationMappingConfig | null;
}

export interface ToolCategoryConfig {
    value: ToolCategory;
    label: string;
    description: string;
    icon: LucideIcon;
    iconName: string; // String name for storing in database
    iconColor: string;
    disabled?: boolean;
    autoFill?: {
        name: string;
        description: string;
    };
}

export const TOOL_CATEGORIES: ToolCategoryConfig[] = [
    {
        value: "http_api",
        label: "External HTTP API",
        description: "Make HTTP requests to external APIs",
        icon: Wrench,
        iconName: "wrench",
        iconColor: "#3B82F6",
    },
    {
        value: "end_call",
        label: "End Call",
        description: "End the call when conditions are met",
        icon: PhoneOff,
        iconName: "phone-off",
        iconColor: "#EF4444",
        autoFill: {
            name: "End Call",
            description: "End the call when either user asks to disconnect the call, or when you believe its time to end the conversation",
        },
    },
    {
        value: "transfer_call",
        label: "Transfer Call",
        description: "Transfer the call to another phone number (Twilio, Plivo)",
        icon: PhoneForwarded,
        iconName: "phone-forwarded",
        iconColor: "#10B981",
        autoFill: {
            name: "Transfer Call",
            description: "Transfer the caller to another phone number when requested",
        },
    },
    {
        value: "calculator",
        label: "Calculator",
        description: "Built-in calculator for arithmetic operations",
        icon: Calculator,
        iconName: "calculator",
        iconColor: "#F59E0B",
        autoFill: {
            name: "Calculator",
            description: "Perform arithmetic calculations (supports +, -, *, /, **, %, and parentheses)",
        },
    },
    {
        value: "mcp",
        label: "MCP Server",
        description: "Connect a customer MCP server; its tools become available to the agent",
        icon: Puzzle,
        iconName: "puzzle",
        iconColor: "#8B5CF6",
    },
    {
        value: "wait",
        label: "Dynamic Wait",
        description: "Built-in dynamic wait tool to pause the agent when the user asks to wait.",
        icon: Cog,
        iconName: "cog",
        iconColor: "#8B5CF6",
        autoFill: {
            name: "Wait",
            description: "Wait for a specified number of seconds when the user asks you to hold on.",
        },
    },
    {
        value: "native",
        label: "Native (Coming Soon)",
        description: "Built-in tools like call transfer, DTMF input",
        icon: Cog,
        iconName: "cog",
        iconColor: "#6B7280",
        disabled: true,
    },
    {
        value: "integration",
        label: "Integration (Coming Soon)",
        description: "Third-party integrations like Google Calendar",
        icon: Puzzle,
        iconName: "puzzle",
        iconColor: "#8B5CF6",
        disabled: true,
    },
];

export function getCategoryConfig(category: ToolCategory): ToolCategoryConfig | undefined {
    return TOOL_CATEGORIES.find(c => c.value === category);
}

export function getToolIcon(category: string): LucideIcon {
    const config = TOOL_CATEGORIES.find(c => c.value === category);
    return config?.icon ?? Wrench;
}

export function getToolIconColor(category: string, fallbackColor?: string): string {
    const config = TOOL_CATEGORIES.find(c => c.value === category);
    return config?.iconColor ?? fallbackColor ?? "#3B82F6";
}

export function renderToolIcon(iconOrCategory: string, className: string = "w-4 h-4"): ReactNode {
    const brand = getSimpleIconBySlug(iconOrCategory);
    if (brand) {
        return <BrandSvgIcon icon={brand} className={className} />;
    }
    const Icon = getToolIcon(iconOrCategory);
    return <Icon className={className} />;
}

export function getToolTypeLabel(category: string): string {
    switch (category) {
        case "end_call":
            return "End Call Tool";
        case "transfer_call":
            return "Transfer Call Tool";
        case "http_api":
            return "HTTP API Tool";
        case "calculator":
            return "Calculator Tool";
        case "wait":
            return "Wait Tool";
        case "native":
            return "Native Tool";
        case "integration":
            return "Integration Tool";
        case "mcp":
            return "MCP Server Tool";
        default:
            return "Tool";
    }
}

export const DEFAULT_END_CALL_REASON_DESCRIPTION =
    "The reason for ending the call (e.g., 'voicemail_detected', 'issue_resolved', 'customer_requested')";

export const DEFAULT_END_CALL_CONFIG: EndCallConfig = {
    messageType: "none",
    customMessage: "",
    endCallReason: false,
};

export const DEFAULT_TRANSFER_CALL_CONFIG: TransferCallConfig = {
    destination: "",
    messageType: "none",
    customMessage: "",
    timeout: 30,
};

export type ToolDefinition =
    | HttpApiToolDefinition
    | EndCallToolDefinition
    | TransferCallToolDefinition
    | CalculatorToolDefinition
    | WaitToolDefinition
    | McpToolDefinition;

export function createEndCallDefinition(config: EndCallConfig): EndCallToolDefinition {
    return {
        schema_version: 1,
        type: "end_call",
        config,
    };
}

export function createTransferCallDefinition(config: TransferCallConfig): TransferCallToolDefinition {
    return {
        schema_version: 1,
        type: "transfer_call",
        config,
    };
}

export function createHttpApiDefinition(): HttpApiToolDefinition {
    return {
        schema_version: 1,
        type: "http_api",
        config: {
            method: "POST",
            url: "",
        },
    };
}

export function createCalculatorDefinition(): CalculatorToolDefinition {
    return {
        schema_version: 1,
        type: "calculator",
    };
}

export function createWaitDefinition(): WaitToolDefinition {
    return {
        type: "wait",
    };
}

export const MCP_URL_PATTERN = /^https?:\/\//i;

export function createMcpDefinition(
    url: string,
    credentialUuid: string,
    toolsFilterCsv: string,
): McpToolDefinition {
    return {
        schema_version: 1,
        type: "mcp" as const,
        config: {
            transport: "streamable_http" as const,
            url: url.trim(),
            credential_uuid: credentialUuid || null,
            tools_filter: toolsFilterCsv
                .split(",")
                .map((s) => s.trim())
                .filter((s) => s.length > 0),
        },
    };
}

export function createToolDefinition(category: ToolCategory): ToolDefinition {
    switch (category) {
        case "end_call":
            return createEndCallDefinition(DEFAULT_END_CALL_CONFIG);
        case "transfer_call":
            return createTransferCallDefinition(DEFAULT_TRANSFER_CALL_CONFIG);
        case "calculator":
            return createCalculatorDefinition();
        case "wait":
            return createWaitDefinition();
        case "mcp":
            return createMcpDefinition("", "", "");
        case "http_api":
        default:
            return createHttpApiDefinition();
    }
}

export function getToolFolder(definition: unknown): string | null {
    if (!definition || typeof definition !== "object") return null;
    const f = (definition as Record<string, unknown>).folder;
    return typeof f === "string" && f.trim() ? f.trim() : null;
}

export function withToolFolder<T extends Record<string, any>>(definition: T, folder: string | null): T {
    const next: Record<string, any> = { ...definition };
    if (folder && folder.trim()) {
        next.folder = folder.trim();
    } else {
        delete next.folder;
    }
    return next as T;
}

export function getMcpToolsList(definition: unknown): string[] {
    if (!definition || typeof definition !== "object") return [];
    const cfg = (definition as Record<string, any>).config;
    if (!cfg) return [];
    if (Array.isArray(cfg.tools_filter) && cfg.tools_filter.length > 0) {
        return cfg.tools_filter.filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0);
    }
    if (Array.isArray(cfg.discovered_tools)) {
        return cfg.discovered_tools
            .map((t: any) => (typeof t === "string" ? t : t?.name))
            .filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0);
    }
    return [];
}

export function getMcpToolFolders(definition: unknown): Record<string, string> {
    if (!definition || typeof definition !== "object") return {};
    const cfg = (definition as Record<string, any>).config;
    if (!cfg || typeof cfg.tool_folders !== "object" || !cfg.tool_folders) return {};
    return cfg.tool_folders as Record<string, string>;
}

export function withMcpToolFolder<T extends Record<string, any>>(
    definition: T,
    mcpToolName: string,
    folder: string | null
): T {
    const cfg = { ...(definition.config || {}) };
    const nextMap: Record<string, string> = { ...(cfg.tool_folders || {}) };
    if (folder && folder.trim()) {
        nextMap[mcpToolName] = folder.trim();
    } else {
        delete nextMap[mcpToolName];
    }
    cfg.tool_folders = nextMap;
    return { ...definition, config: cfg };
}
