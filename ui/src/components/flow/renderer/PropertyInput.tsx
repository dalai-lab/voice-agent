import { ChevronDown, PlusIcon, Search, Trash2Icon } from "lucide-react";
import { useState } from "react";

import type {
    DocumentResponseSchema,
    PropertySpec,
    RecordingResponseSchema,
    ToolResponse,
} from "@/client/types.gen";
import { DocumentSelector } from "@/components/flow/DocumentSelector";
import { MentionTextarea } from "@/components/flow/MentionTextarea";
import { RecordingSelect } from "@/components/flow/TextOrAudioInput";
import { ToolSelector } from "@/components/flow/ToolSelector";
import { CredentialSelector, UrlInput } from "@/components/http";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

import { evaluateDisplayOptions } from "./displayOptions";
import {
    getPropertyColumnSpan,
    isFractionalNumberInput,
} from "./propertyRendererOptions";

export interface RendererContext {
    tools: ToolResponse[];
    documents: DocumentResponseSchema[];
    recordings: RecordingResponseSchema[];
    /** Per-node MCP function allowlist (sibling of tool_uuids on node data). */
    mcpToolFilters?: Record<string, string[]>;
    /** Persist a new mcp_tool_filters object onto the node form values. */
    onMcpToolFiltersChange?: (next: Record<string, string[]>) => void;
}

export interface PropertyInputProps {
    spec: PropertySpec;
    value: unknown;
    onChange: (value: unknown) => void;
    context: RendererContext;
    crossNodeVariableInjectionEnabled?: boolean;
}

/**
 * Generic property dispatcher. Renders the right widget based on
 * `spec.type` and the standard label/description layout. Widgets that
 * already own their own label structure (Tool/DocumentSelector) are told
 * to suppress it via `showLabel={false}`.
 *
 * Caller is responsible for evaluating `display_options` — `PropertyInput`
 * always renders. NodeEditForm filters out hidden properties before
 * mounting them.
 */
export function PropertyInput({ spec, value, onChange, context, crossNodeVariableInjectionEnabled }: PropertyInputProps) {
    switch (spec.type) {
        case "string":
            return <StringWidget spec={spec} value={value} onChange={onChange} crossNodeVariableInjectionEnabled={crossNodeVariableInjectionEnabled} />;
        case "number":
            return <NumberWidget spec={spec} value={value} onChange={onChange} />;
        case "boolean":
            return <BooleanWidget spec={spec} value={value} onChange={onChange} />;
        case "options":
            return <OptionsWidget spec={spec} value={value} onChange={onChange} />;
        case "multi_options":
            return <MultiOptionsWidget spec={spec} value={value} onChange={onChange} />;
        case "fixed_collection":
            return (
                <FixedCollectionWidget
                    spec={spec}
                    value={value}
                    onChange={onChange}
                    context={context}
                />
            );
        case "json":
            return <JsonWidget spec={spec} value={value} onChange={onChange} />;
        case "url":
            return <UrlWidget spec={spec} value={value} onChange={onChange} />;
        case "mention_textarea":
            return (
                <MentionWidget
                    spec={spec}
                    value={value}
                    onChange={onChange}
                    recordings={context.recordings}
                    crossNodeVariableInjectionEnabled={crossNodeVariableInjectionEnabled}
                />
            );
        case "tool_refs":
            return (
                <ToolRefsWidget
                    spec={spec}
                    value={value}
                    onChange={onChange}
                    tools={context.tools}
                    mcpToolFilters={context.mcpToolFilters ?? {}}
                    onMcpToolFiltersChange={
                        context.onMcpToolFiltersChange ?? (() => {})
                    }
                />
            );
        case "document_refs":
            return (
                <DocumentRefsWidget
                    spec={spec}
                    value={value}
                    onChange={onChange}
                    documents={context.documents}
                />
            );
        case "recording_ref":
            return (
                <RecordingRefWidget
                    spec={spec}
                    value={value}
                    onChange={onChange}
                    recordings={context.recordings}
                />
            );
        case "credential_ref":
            return <CredentialRefWidget spec={spec} value={value} onChange={onChange} />;
        default: {
            const exhaustiveCheck: never = spec.type;
            return (
                <div className="text-xs text-destructive">
                    Unknown property type: {String(exhaustiveCheck)}
                </div>
            );
        }
    }
}

// ─── Layout helpers ──────────────────────────────────────────────────────

function StackedLabel({ spec }: { spec: PropertySpec }) {
    return (
        <div className="space-y-0.5">
            <Label className="text-xs font-semibold text-foreground">
                {spec.display_name}
                {spec.required && <span className="text-orange-500 ml-1">*</span>}
            </Label>
            {spec.description && (
                <p className="text-[11px] text-muted-foreground leading-snug">{spec.description}</p>
            )}
        </div>
    );
}

// ─── Widgets ─────────────────────────────────────────────────────────────

interface WidgetProps {
    spec: PropertySpec;
    value: unknown;
    onChange: (v: unknown) => void;
    crossNodeVariableInjectionEnabled?: boolean;
}

const PROMPT_VARIABLE_HINT_SPECS = new Set(["prompt", "greeting", "extraction_prompt"]);

function VariableHint() {
    return (
        <details className="text-[10px] text-muted-foreground">
            <summary className="cursor-pointer select-none hover:text-foreground transition-colors">
                Available template variables
            </summary>
            <div className="mt-1.5 space-y-0.5 pl-2 border-l border-border/50">
                <div><code className="font-mono">{"{{"} initial_context.field_name {"}}"}</code> — data passed in before the call starts</div>
                <div><code className="font-mono">{"{{"} gathered_context.variable_name {"}}"}</code> — data extracted by an earlier node in this call</div>
                <div><code className="font-mono">{"{{"} current_time {"}}"}</code> — current UTC time</div>
                <div><code className="font-mono">{"{{"} current_weekday {"}}"}</code> — current day of week</div>
                <div className="pt-0.5 text-muted-foreground/70">Add <code className="font-mono">| fallback</code> for a default: <code className="font-mono">{"{{"} gathered_context.name | Guest {"}}"}</code></div>
            </div>
        </details>
    );
}

function StringWidget({ spec, value, onChange, crossNodeVariableInjectionEnabled }: WidgetProps) {
    const v = (value as string | undefined) ?? "";
    const isMultiline = spec.editor === "textarea";
    const showVariableHint = isMultiline && PROMPT_VARIABLE_HINT_SPECS.has(spec.name) && (crossNodeVariableInjectionEnabled ?? false);

    return (
        <div className="grid gap-2">
            <StackedLabel spec={spec} />
            {isMultiline ? (
                <Textarea
                    value={v}
                    onChange={(e) => onChange(e.target.value)}
                    placeholder={spec.placeholder ?? undefined}
                    className="min-h-[160px] text-xs leading-relaxed resize-y bg-background"
                />
            ) : (
                <Input
                    value={v}
                    onChange={(e) => onChange(e.target.value)}
                    placeholder={spec.placeholder ?? undefined}
                    className="h-8 text-xs bg-background"
                />
            )}
            {showVariableHint && <VariableHint />}
        </div>
    );
}

function NumberWidget({ spec, value, onChange }: WidgetProps) {
    const v = (value as number | undefined) ?? "";
    const isCompact = getPropertyColumnSpan(spec.renderer_options) < 12;
    const isFractional = isFractionalNumberInput(spec.renderer_options);
    return (
        <div className="grid gap-2">
            <StackedLabel spec={spec} />
            <Input
                type="number"
                value={v as number | string}
                step={
                    isFractional
                        ? "any"
                        : spec.min_value && spec.min_value < 1
                          ? 0.1
                          : 1
                }
                min={spec.min_value ?? undefined}
                max={spec.max_value ?? undefined}
                onChange={(e) => {
                    const next = e.target.value;
                    onChange(next === "" ? undefined : parseFloat(next));
                }}
                placeholder={spec.placeholder ?? undefined}
                className={isCompact ? "w-full" : "w-32"}
            />
        </div>
    );
}

function BooleanWidget({ spec, value, onChange }: WidgetProps) {
    const v = !!value;
    return (
        <div className="flex items-center justify-between gap-4 rounded-lg border border-border/70 bg-card/70 px-3.5 py-2.5">
            <div className="flex flex-col gap-0.5 pr-2">
                <Label htmlFor={`prop-${spec.name}`} className="font-medium text-xs leading-snug cursor-pointer text-foreground">
                    {spec.display_name}
                </Label>
                {spec.description && (
                    <span className="text-[10px] text-muted-foreground leading-relaxed">
                        {spec.description}
                    </span>
                )}
            </div>
            <Switch id={`prop-${spec.name}`} checked={v} onCheckedChange={onChange} className="shrink-0 mt-0.5" />
        </div>
    );
}

function OptionsWidget({ spec, value, onChange, compact }: WidgetProps & { compact?: boolean }) {
    return (
        <div className="grid gap-2">
            {!compact && <StackedLabel spec={spec} />}
            <select
                className={
                    compact
                        ? "h-8 w-full rounded-md border border-border px-2 text-xs bg-background"
                        : "h-9 rounded-md border border-border px-2.5 text-xs bg-background"
                }
                value={(value as string | number | undefined) ?? ""}
                onChange={(e) => {
                    const raw = e.target.value;
                    const opt = spec.options?.find((o) => String(o.value) === raw);
                    onChange(opt?.value ?? raw);
                }}
            >
                {spec.options?.map((o) => (
                    <option key={String(o.value)} value={String(o.value)}>
                        {o.label}
                    </option>
                ))}
            </select>
        </div>
    );
}

function MultiOptionsWidget({ spec, value, onChange }: WidgetProps) {
    const selected = new Set(((value as unknown[]) ?? []).map((v) => String(v)));
    return (
        <div className="grid gap-2">
            <StackedLabel spec={spec} />
            <div className="flex flex-col gap-1 border rounded-md p-2">
                {spec.options?.map((o) => {
                    const key = String(o.value);
                    return (
                        <label key={key} className="flex items-center gap-2 text-sm">
                            <input
                                type="checkbox"
                                checked={selected.has(key)}
                                onChange={(e) => {
                                    const next = new Set(selected);
                                    if (e.target.checked) next.add(key);
                                    else next.delete(key);
                                    onChange(
                                        spec.options
                                            ?.filter((opt) => next.has(String(opt.value)))
                                            .map((opt) => opt.value) ?? [],
                                    );
                                }}
                            />
                            {o.label}
                        </label>
                    );
                })}
            </div>
        </div>
    );
}

function FixedCollectionWidget({
    spec,
    value,
    onChange,
    context,
}: WidgetProps & { context: RendererContext }) {
    const rows = (value as Array<Record<string, unknown>> | undefined) ?? [];
    const subProps = spec.properties ?? [];
    const [searchQuery, setSearchQuery] = useState("");
    const [expandedIndices, setExpandedIndices] = useState<Set<number>>(() =>
        rows.length <= 2 ? new Set(rows.map((_, i) => i)) : new Set([0]),
    );

    const toggleRow = (idx: number) => {
        setExpandedIndices((prev) => {
            const next = new Set(prev);
            if (next.has(idx)) next.delete(idx);
            else next.add(idx);
            return next;
        });
    };

    const allExpanded = rows.length > 0 && rows.every((_, i) => expandedIndices.has(i));
    const toggleAll = () => {
        if (allExpanded) {
            setExpandedIndices(new Set());
        } else {
            setExpandedIndices(new Set(rows.map((_, i) => i)));
        }
    };

    const handleRowChange = (idx: number, propName: string, propValue: unknown) => {
        const next = rows.map((row, i) =>
            i === idx ? { ...row, [propName]: propValue } : row,
        );
        onChange(next);
    };

    const handleRemove = (idx: number) => {
        onChange(rows.filter((_, i) => i !== idx));
        setExpandedIndices((prev) => {
            const next = new Set<number>();
            prev.forEach((i) => {
                if (i < idx) next.add(i);
                else if (i > idx) next.add(i - 1);
            });
            return next;
        });
    };

    const handleAdd = () => {
        const blank: Record<string, unknown> = {};
        for (const p of subProps) blank[p.name] = p.default ?? undefined;
        const newIdx = rows.length;
        onChange([...rows, blank]);
        setExpandedIndices((prev) => new Set([...prev, newIdx]));
    };

    const q = searchQuery.trim().toLowerCase();
    const indexedRows = rows
        .map((row, idx) => ({ row, idx }))
        .filter(({ row }) => {
            if (!q) return true;
            return Object.values(row).some(
                (v) => typeof v === "string" && v.toLowerCase().includes(q),
            );
        });

    return (
        <div className="space-y-3 min-w-0 w-full">
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <Label className="text-xs font-semibold text-foreground">
                            {spec.display_name}
                            {spec.required && <span className="text-orange-500 ml-1">*</span>}
                        </Label>
                        {rows.length > 0 && (
                            <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground tabular-nums">
                                {rows.length}
                            </span>
                        )}
                    </div>
                    {spec.description && (
                        <p className="text-[11px] text-muted-foreground leading-snug mt-0.5">{spec.description}</p>
                    )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    {rows.length > 1 && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                            onClick={toggleAll}
                        >
                            {allExpanded ? "Collapse all" : "Expand all"}
                        </Button>
                    )}
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2.5 text-xs gap-1"
                        onClick={handleAdd}
                    >
                        <PlusIcon className="w-3.5 h-3.5" /> Add
                    </Button>
                </div>
            </div>

            {/* At-a-glance variable pills + search */}
            {rows.length > 0 && (
                <div className="space-y-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                        {rows.map((row, idx) => {
                            const label =
                                (row.name as string | undefined) ||
                                (row.key as string | undefined) ||
                                `Item ${idx + 1}`;
                            const isOpen = expandedIndices.has(idx);
                            return (
                                <button
                                    key={idx}
                                    type="button"
                                    onClick={() => toggleRow(idx)}
                                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                                        isOpen
                                            ? "border-orange-500/50 bg-orange-500/10 text-orange-500"
                                            : "border-border bg-muted/40 text-muted-foreground hover:text-foreground"
                                    }`}
                                >
                                    {label}
                                </button>
                            );
                        })}
                    </div>

                    {rows.length > 3 && (
                        <div className="relative">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                            <Input
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                placeholder="Filter variables..."
                                className="h-7 pl-8 text-xs bg-background"
                            />
                        </div>
                    )}
                </div>
            )}

            {rows.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border bg-muted/10 px-4 py-5 text-center text-xs text-muted-foreground">
                    No entries yet. Click <span className="font-medium text-foreground">+ Add</span> to define one.
                </div>
            ) : (
                <div className="divide-y divide-border/70 rounded-lg border border-border overflow-hidden bg-background min-w-0">
                    {indexedRows.map(({ row, idx }) => {
                        const visibleSubs = subProps.filter((sub) =>
                            evaluateDisplayOptions(sub.display_options, row),
                        );
                        const nameSub = visibleSubs.find((s) => s.name === "name" || s.name === "key");
                        const typeSub = visibleSubs.find((s) => s.name === "type");
                        const otherSubs = visibleSubs.filter(
                            (s) => s.name !== nameSub?.name && s.name !== typeSub?.name,
                        );
                        const isExpanded = expandedIndices.has(idx);
                        const displayName =
                            (nameSub && (row[nameSub.name] as string | undefined)) || `Variable ${idx + 1}`;
                        const displayType = typeSub ? (row[typeSub.name] as string | undefined) : undefined;
                        const previewText =
                            otherSubs
                                .map((s) => row[s.name])
                                .find((v) => typeof v === "string" && v.trim().length > 0) as string | undefined;

                        return (
                            <div key={idx} className="bg-background">
                                {/* 1-line Summary Header */}
                                <div
                                    onClick={() => toggleRow(idx)}
                                    className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-muted/30 transition-colors"
                                >
                                    <span className="h-4 w-4 rounded bg-muted text-[10px] font-semibold text-muted-foreground flex items-center justify-center shrink-0">
                                        {idx + 1}
                                    </span>
                                    <span className="text-xs font-medium text-foreground truncate">
                                        {displayName}
                                    </span>
                                    {displayType && (
                                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground shrink-0">
                                            {displayType}
                                        </span>
                                    )}
                                    {!isExpanded && previewText && (
                                        <span className="text-[11px] text-muted-foreground truncate flex-1 min-w-0">
                                            — {previewText}
                                        </span>
                                    )}
                                    <div className="ml-auto flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            onClick={() => handleRemove(idx)}
                                            aria-label={`Remove row ${idx + 1}`}
                                            className="h-6 w-6 text-muted-foreground hover:text-destructive"
                                        >
                                            <Trash2Icon className="w-3 h-3" />
                                        </Button>
                                        <button
                                            type="button"
                                            onClick={() => toggleRow(idx)}
                                            className="h-6 w-6 flex items-center justify-center text-muted-foreground hover:text-foreground cursor-pointer"
                                        >
                                            <ChevronDown
                                                className={`h-3.5 w-3.5 transition-transform ${
                                                    isExpanded ? "rotate-180" : ""
                                                }`}
                                            />
                                        </button>
                                    </div>
                                </div>

                                {/* Expanded Editor */}
                                {isExpanded && (
                                    <div className="px-3 pb-3 pt-1.5 border-t border-border/50 bg-muted/15 space-y-2">
                                        {(nameSub || typeSub) && (
                                            <div className="flex items-center gap-2">
                                                {nameSub && (
                                                    <div className="flex-1 min-w-0">
                                                        <Input
                                                            value={(row[nameSub.name] as string | undefined) ?? ""}
                                                            onChange={(e) =>
                                                                handleRowChange(idx, nameSub.name, e.target.value)
                                                            }
                                                            placeholder={nameSub.placeholder ?? nameSub.display_name}
                                                            className="h-7 text-xs bg-background"
                                                        />
                                                    </div>
                                                )}
                                                {typeSub && (
                                                    <div className="w-24 shrink-0">
                                                        <OptionsWidget
                                                            spec={{ ...typeSub, description: "" }}
                                                            value={row[typeSub.name]}
                                                            onChange={(v) =>
                                                                handleRowChange(idx, typeSub.name, v)
                                                            }
                                                            compact
                                                        />
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                        {otherSubs.map((sub) => {
                                            if (sub.type === "string" && sub.editor !== "textarea") {
                                                return (
                                                    <Input
                                                        key={sub.name}
                                                        value={(row[sub.name] as string | undefined) ?? ""}
                                                        onChange={(e) =>
                                                            handleRowChange(idx, sub.name, e.target.value)
                                                        }
                                                        placeholder={sub.placeholder ?? sub.display_name}
                                                        className="h-7 text-xs bg-background"
                                                    />
                                                );
                                            }
                                            return (
                                                <PropertyInput
                                                    key={sub.name}
                                                    spec={sub}
                                                    value={row[sub.name]}
                                                    onChange={(v) =>
                                                        handleRowChange(idx, sub.name, v)
                                                    }
                                                    context={context}
                                                />
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}

function JsonWidget({ spec, value, onChange }: WidgetProps) {
    // Render as a textarea with JSON serialization. Invalid JSON keeps the
    // raw text so the user can finish editing without losing input.
    const text = (() => {
        if (value === undefined || value === null) return "";
        if (typeof value === "string") return value;
        try {
            return JSON.stringify(value, null, 2);
        } catch {
            return String(value);
        }
    })();

    return (
        <div className="grid gap-2">
            <StackedLabel spec={spec} />
            <Textarea
                value={text}
                onChange={(e) => {
                    const raw = e.target.value;
                    try {
                        onChange(raw === "" ? undefined : JSON.parse(raw));
                    } catch {
                        // Keep raw string in state until it parses; downstream
                        // serialization picks it up as-is.
                        onChange(raw);
                    }
                }}
                placeholder={spec.placeholder ?? "{ }"}
                className="font-mono text-xs min-h-[120px]"
            />
        </div>
    );
}

function UrlWidget({ spec, value, onChange }: WidgetProps) {
    return (
        <div className="grid gap-2">
            <StackedLabel spec={spec} />
            <UrlInput
                value={(value as string | undefined) ?? ""}
                onChange={onChange}
                placeholder={spec.placeholder ?? undefined}
                showValidation
            />
        </div>
    );
}

function MentionWidget({
    spec,
    value,
    onChange,
    recordings,
    crossNodeVariableInjectionEnabled
}: WidgetProps & { recordings: RecordingResponseSchema[] }) {
    const showVariableHint = PROMPT_VARIABLE_HINT_SPECS.has(spec.name) && (crossNodeVariableInjectionEnabled ?? false);
    return (
        <div className="grid gap-2">
            <StackedLabel spec={spec} />
            <MentionTextarea
                value={(value as string | undefined) ?? ""}
                onChange={onChange}
                placeholder={spec.placeholder ?? undefined}
                className="min-h-[220px] resize-y overflow-y-auto"
                recordings={recordings}
            />
            {showVariableHint && <VariableHint />}
        </div>
    );
}

function ToolRefsWidget({
    spec,
    value,
    onChange,
    tools,
    mcpToolFilters,
    onMcpToolFiltersChange,
}: WidgetProps & {
    tools: ToolResponse[];
    mcpToolFilters: Record<string, string[]>;
    onMcpToolFiltersChange: (next: Record<string, string[]>) => void;
}) {
    return (
        <ToolSelector
            value={(value as string[] | undefined) ?? []}
            onChange={onChange}
            tools={tools}
            label={spec.display_name}
            description={spec.description}
            mcpToolFilters={mcpToolFilters}
            onMcpToolFiltersChange={onMcpToolFiltersChange}
        />
    );
}

function DocumentRefsWidget({
    spec,
    value,
    onChange,
    documents,
}: WidgetProps & { documents: DocumentResponseSchema[] }) {
    return (
        <DocumentSelector
            value={(value as string[] | undefined) ?? []}
            onChange={onChange}
            documents={documents}
            label={spec.display_name}
            description={spec.description}
        />
    );
}

function RecordingRefWidget({
    spec,
    value,
    onChange,
    recordings,
}: WidgetProps & { recordings: RecordingResponseSchema[] }) {
    return (
        <div className="grid gap-2">
            <StackedLabel spec={spec} />
            <RecordingSelect
                value={(value as string | undefined) ?? ""}
                onChange={onChange}
                recordings={recordings}
            />
        </div>
    );
}

function CredentialRefWidget({ spec, value, onChange }: WidgetProps) {
    return (
        <div className="grid gap-2">
            <StackedLabel spec={spec} />
            <CredentialSelector
                value={(value as string | undefined) ?? ""}
                onChange={onChange}
                showLabel={false}
            />
        </div>
    );
}
