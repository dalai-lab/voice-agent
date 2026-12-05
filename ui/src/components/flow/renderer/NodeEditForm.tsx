import { useCallback } from "react";
import { BookOpen, Database, FileText, Sliders, Wrench } from "lucide-react";

import type { NodeSpec } from "@/client/types.gen";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { evaluateDisplayOptions } from "./displayOptions";
import { PropertyInput, type RendererContext } from "./PropertyInput";
import { getPropertyColumnSpan } from "./propertyRendererOptions";

export interface NodeEditFormProps {
    spec: NodeSpec;
    /** Current form values keyed by property name. */
    values: Record<string, unknown>;
    onChange: (next: Record<string, unknown>) => void;
    context: RendererContext;
    crossNodeVariableInjectionEnabled?: boolean;
}

const COLUMN_SPAN_CLASS: Record<number, string> = {
    1: "sm:col-span-1",
    2: "sm:col-span-2",
    3: "sm:col-span-3",
    4: "sm:col-span-4",
    5: "sm:col-span-5",
    6: "sm:col-span-6",
    7: "sm:col-span-7",
    8: "sm:col-span-8",
    9: "sm:col-span-9",
    10: "sm:col-span-10",
    11: "sm:col-span-11",
    12: "sm:col-span-12",
};

/**
 * Generic node-edit form. Walks `spec.properties` once, evaluates each
 * property's `display_options` against current values, and renders the
 * visible properties through `<PropertyInput>`.
 */
export function NodeEditForm({
    spec,
    values,
    onChange,
    context,
    crossNodeVariableInjectionEnabled,
}: NodeEditFormProps) {
    const setProp = useCallback(
        (propName: string, propValue: unknown) => {
            onChange({ ...values, [propName]: propValue });
        },
        [values, onChange],
    );

    const visibleProps = spec.properties.filter((p) =>
        evaluateDisplayOptions(p.display_options, values),
    );

    const mainProps = visibleProps.filter(
        (p) =>
            p.name === "prompt" ||
            p.name === "greeting_text" ||
            p.editor === "textarea" ||
            p.type === "mention_textarea",
    );

    if (mainProps.length > 0) {
        const nameProp = visibleProps.find((p) => p.name === "name");
        const sidebarProps = visibleProps.filter(
            (p) => !mainProps.some((m) => m.name === p.name) && p.name !== "name",
        );

        const toolProps = sidebarProps.filter(
            (p) => p.type === "tool_refs" || p.name.includes("tool"),
        );
        const kbProps = sidebarProps.filter(
            (p) =>
                !toolProps.some((t) => t.name === p.name) &&
                (p.type === "document_refs" || p.name.includes("document")),
        );
        const extractionProps = sidebarProps.filter(
            (p) =>
                !toolProps.some((t) => t.name === p.name) &&
                !kbProps.some((k) => k.name === p.name) &&
                (p.name.includes("extraction") ||
                    p.name.includes("pre_call_fetch") ||
                    p.name.includes("variable")),
        );
        const behaviorProps = sidebarProps.filter(
            (p) =>
                !toolProps.some((t) => t.name === p.name) &&
                !kbProps.some((k) => k.name === p.name) &&
                !extractionProps.some((e) => e.name === p.name),
        );

        const selectedToolsCount = Array.isArray(values.tool_uuids) ? values.tool_uuids.length : 0;
        const selectedDocsCount = Array.isArray(values.document_uuids)
            ? values.document_uuids.length
            : 0;

        const behaviorInputs = behaviorProps.filter((p) => p.type !== "boolean");
        const behaviorToggles = behaviorProps.filter((p) => p.type === "boolean");

        return (
            <Tabs defaultValue="prompt" className="w-full max-w-full min-w-0">
                <div className="sticky top-0 z-20 -mx-5 px-5 pt-3.5 bg-background border-b border-border mb-4 space-y-3">
                    {nameProp && (
                        <div className="flex items-center gap-3">
                            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground shrink-0">
                                Name
                            </span>
                            <input
                                type="text"
                                value={(values[nameProp.name] as string | undefined) ?? ""}
                                onChange={(e) => setProp(nameProp.name, e.target.value)}
                                placeholder={nameProp.placeholder ?? "Node name"}
                                className="h-8 flex-1 min-w-0 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-orange-500/60"
                            />
                        </div>
                    )}
                    <TabsList className="h-auto bg-transparent p-0 gap-4 flex-wrap justify-start">
                        <TabsTrigger
                            value="prompt"
                            className="rounded-none border-b-2 border-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground data-[state=active]:border-orange-500 data-[state=active]:text-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none gap-1.5 cursor-pointer"
                        >
                            <FileText className="h-3.5 w-3.5" />
                            Prompt
                        </TabsTrigger>
                        {behaviorProps.length > 0 && (
                            <TabsTrigger
                                value="behavior"
                                className="rounded-none border-b-2 border-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground data-[state=active]:border-orange-500 data-[state=active]:text-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none gap-1.5 cursor-pointer"
                            >
                                <Sliders className="h-3.5 w-3.5" />
                                Behavior
                            </TabsTrigger>
                        )}
                        {toolProps.length > 0 && (
                            <TabsTrigger
                                value="tools"
                                className="rounded-none border-b-2 border-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground data-[state=active]:border-orange-500 data-[state=active]:text-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none gap-1.5 cursor-pointer"
                            >
                                <Wrench className="h-3.5 w-3.5" />
                                Tools
                                {selectedToolsCount > 0 && (
                                    <span className="rounded-full bg-orange-500/15 text-orange-500 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">
                                        {selectedToolsCount}
                                    </span>
                                )}
                            </TabsTrigger>
                        )}
                        {kbProps.length > 0 && (
                            <TabsTrigger
                                value="kb"
                                className="rounded-none border-b-2 border-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground data-[state=active]:border-orange-500 data-[state=active]:text-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none gap-1.5 cursor-pointer"
                            >
                                <BookOpen className="h-3.5 w-3.5" />
                                KB
                                {selectedDocsCount > 0 && (
                                    <span className="rounded-full bg-orange-500/15 text-orange-500 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">
                                        {selectedDocsCount}
                                    </span>
                                )}
                            </TabsTrigger>
                        )}
                        {extractionProps.length > 0 && (
                            <TabsTrigger
                                value="data"
                                className="rounded-none border-b-2 border-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground data-[state=active]:border-orange-500 data-[state=active]:text-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none gap-1.5 cursor-pointer"
                            >
                                <Database className="h-3.5 w-3.5" />
                                Data
                            </TabsTrigger>
                        )}
                    </TabsList>
                </div>

                <TabsContent value="prompt" className="mt-0 space-y-4 min-w-0">
                    {mainProps.map((p) => (
                        <div key={p.name}>
                            <PropertyInput
                                spec={p}
                                value={values[p.name]}
                                onChange={(v) => setProp(p.name, v)}
                                context={context}
                                crossNodeVariableInjectionEnabled={crossNodeVariableInjectionEnabled}
                            />
                        </div>
                    ))}
                </TabsContent>

                {behaviorProps.length > 0 && (
                    <TabsContent value="behavior" className="mt-0 space-y-5 min-w-0">
                        {behaviorInputs.length > 0 && (
                            <div className="space-y-3">
                                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                                    Options
                                </h4>
                                <div className="flex flex-col gap-3">
                                    {behaviorInputs.map((p) => (
                                        <PropertyInput
                                            key={p.name}
                                            spec={p}
                                            value={values[p.name]}
                                            onChange={(v) => setProp(p.name, v)}
                                            context={context}
                                            crossNodeVariableInjectionEnabled={crossNodeVariableInjectionEnabled}
                                        />
                                    ))}
                                </div>
                            </div>
                        )}

                        {behaviorToggles.length > 0 && (
                            <div className="space-y-2">
                                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                                    Toggles
                                </h4>
                                <div className="flex flex-col gap-1.5">
                                    {behaviorToggles.map((p) => (
                                        <PropertyInput
                                            key={p.name}
                                            spec={p}
                                            value={values[p.name]}
                                            onChange={(v) => setProp(p.name, v)}
                                            context={context}
                                            crossNodeVariableInjectionEnabled={crossNodeVariableInjectionEnabled}
                                        />
                                    ))}
                                </div>
                            </div>
                        )}
                    </TabsContent>
                )}

                {toolProps.length > 0 && (
                    <TabsContent value="tools" className="mt-0 space-y-5 min-w-0">
                        {toolProps.map((p) => (
                            <PropertyInput
                                key={p.name}
                                spec={p}
                                value={values[p.name]}
                                onChange={(v) => setProp(p.name, v)}
                                context={context}
                                crossNodeVariableInjectionEnabled={crossNodeVariableInjectionEnabled}
                            />
                        ))}
                    </TabsContent>
                )}

                {kbProps.length > 0 && (
                    <TabsContent value="kb" className="mt-0 space-y-5 min-w-0">
                        {kbProps.map((p) => (
                            <PropertyInput
                                key={p.name}
                                spec={p}
                                value={values[p.name]}
                                onChange={(v) => setProp(p.name, v)}
                                context={context}
                                crossNodeVariableInjectionEnabled={crossNodeVariableInjectionEnabled}
                            />
                        ))}
                    </TabsContent>
                )}

                {extractionProps.length > 0 && (
                    <TabsContent value="data" className="mt-0 space-y-5 min-w-0">
                        {extractionProps.map((p) => (
                            <PropertyInput
                                key={p.name}
                                spec={p}
                                value={values[p.name]}
                                onChange={(v) => setProp(p.name, v)}
                                context={context}
                                crossNodeVariableInjectionEnabled={crossNodeVariableInjectionEnabled}
                            />
                        ))}
                    </TabsContent>
                )}
            </Tabs>
        );
    }

    // Default Grid fallback for nodes without a primary prompt/textarea
    return (
        <div className="grid grid-cols-12 gap-3 w-full pt-5">
            {visibleProps.map((p) => {
                const columnSpan = getPropertyColumnSpan(p.renderer_options);
                return (
                    <div
                        key={p.name}
                        className={`col-span-12 ${COLUMN_SPAN_CLASS[columnSpan]}`}
                    >
                        <PropertyInput
                            spec={p}
                            value={values[p.name]}
                            onChange={(v) => setProp(p.name, v)}
                            context={context}
                            crossNodeVariableInjectionEnabled={crossNodeVariableInjectionEnabled}
                        />
                    </div>
                );
            })}
        </div>
    );
}
