"use client";

import { PlusIcon, Trash2Icon } from "lucide-react";

import type { ToolParameter as ApiToolParameter } from "@/client/types.gen";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";

export type ParameterType = ApiToolParameter["type"];

export interface ToolParameter {
    name: string;
    type: ParameterType;
    description: string;
    required: boolean;
}

export interface PresetToolParameter {
    name: string;
    type: ParameterType;
    valueTemplate: string;
    required: boolean;
}

interface ParameterEditorProps {
    parameters: ToolParameter[];
    onChange: (parameters: ToolParameter[]) => void;
    disabled?: boolean;
}

export function ParameterEditor({
    parameters,
    onChange,
    disabled = false,
}: ParameterEditorProps) {
    const addParameter = () => {
        onChange([
            ...parameters,
            { name: "", type: "string", description: "", required: true },
        ]);
    };

    const updateParameter = (
        index: number,
        field: keyof ToolParameter,
        value: string | boolean
    ) => {
        const newParams = [...parameters];
        newParams[index] = { ...newParams[index], [field]: value };
        onChange(newParams);
    };

    const removeParameter = (index: number) => {
        onChange(parameters.filter((_, i) => i !== index));
    };

    return (
        <div className="space-y-2.5">
            {parameters.length === 0 ? (
                <div className="text-xs text-muted-foreground py-5 text-center border border-dashed border-border rounded-lg bg-muted/10">
                    No LLM parameters yet. Add one to define what the agent should extract and pass.
                </div>
            ) : (
                <div className="rounded-lg border border-border overflow-hidden bg-background">
                    {/* Table Header */}
                    <div className="hidden sm:grid sm:grid-cols-12 gap-2 px-3 py-2 bg-muted/40 border-b border-border text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        <div className="col-span-3">Name</div>
                        <div className="col-span-2">Type</div>
                        <div className="col-span-5">LLM Description</div>
                        <div className="col-span-1 text-center">Req</div>
                        <div className="col-span-1" />
                    </div>

                    {/* Rows */}
                    <div className="divide-y divide-border/60">
                        {parameters.map((param, index) => (
                            <div
                                key={index}
                                className="group grid grid-cols-1 sm:grid-cols-12 gap-2 px-3 py-2 items-center hover:bg-muted/20 transition-colors"
                            >
                                <div className="sm:col-span-3">
                                    <Input
                                        placeholder="order_id"
                                        value={param.name}
                                        onChange={(e) =>
                                            updateParameter(index, "name", e.target.value.trim())
                                        }
                                        disabled={disabled}
                                        className="h-8 text-xs font-mono bg-background"
                                    />
                                </div>
                                <div className="sm:col-span-2">
                                    <Select
                                        value={param.type}
                                        onValueChange={(value: ParameterType) =>
                                            updateParameter(index, "type", value)
                                        }
                                        disabled={disabled}
                                    >
                                        <SelectTrigger className="h-8 text-xs bg-background">
                                            <SelectValue placeholder="Type" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="string" className="text-xs">string</SelectItem>
                                            <SelectItem value="number" className="text-xs">number</SelectItem>
                                            <SelectItem value="boolean" className="text-xs">boolean</SelectItem>
                                            <SelectItem value="object" className="text-xs">object</SelectItem>
                                            <SelectItem value="array" className="text-xs">array</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div className="sm:col-span-5">
                                    <Input
                                        placeholder="What value should the agent pass?"
                                        value={param.description}
                                        onChange={(e) =>
                                            updateParameter(index, "description", e.target.value)
                                        }
                                        disabled={disabled}
                                        className="h-8 text-xs bg-background"
                                    />
                                </div>
                                <div className="sm:col-span-1 flex items-center sm:justify-center gap-2">
                                    <Switch
                                        aria-label={`Required ${param.name || index + 1}`}
                                        checked={param.required}
                                        onCheckedChange={(checked) =>
                                            updateParameter(index, "required", checked)
                                        }
                                        disabled={disabled}
                                    />
                                    <span className="text-xs text-muted-foreground sm:hidden">Required</span>
                                </div>
                                <div className="sm:col-span-1 flex justify-end">
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        onClick={() => removeParameter(index)}
                                        disabled={disabled}
                                        className="h-7 w-7 text-muted-foreground hover:text-destructive"
                                    >
                                        <Trash2Icon className="h-3.5 w-3.5" />
                                    </Button>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addParameter}
                className="h-8 text-xs gap-1.5"
                disabled={disabled}
            >
                <PlusIcon className="h-3.5 w-3.5" /> Add Parameter
            </Button>
        </div>
    );
}

interface PresetParameterEditorProps {
    parameters: PresetToolParameter[];
    onChange: (parameters: PresetToolParameter[]) => void;
    disabled?: boolean;
}

export function PresetParameterEditor({
    parameters,
    onChange,
    disabled = false,
}: PresetParameterEditorProps) {
    const addParameter = () => {
        onChange([
            ...parameters,
            { name: "", type: "string", valueTemplate: "", required: true },
        ]);
    };

    const updateParameter = (
        index: number,
        field: keyof PresetToolParameter,
        value: string | boolean
    ) => {
        const newParams = [...parameters];
        newParams[index] = { ...newParams[index], [field]: value };
        onChange(newParams);
    };

    const removeParameter = (index: number) => {
        onChange(parameters.filter((_, i) => i !== index));
    };

    return (
        <div className="space-y-2.5">
            {parameters.length === 0 ? (
                <div className="text-xs text-muted-foreground py-5 text-center border border-dashed border-border rounded-lg bg-muted/10">
                    No preset parameters. Add one to inject fixed values or <code className="font-mono">{`{{initial_context.*}}`}</code>.
                </div>
            ) : (
                <div className="rounded-lg border border-border overflow-hidden bg-background">
                    {/* Table Header */}
                    <div className="hidden sm:grid sm:grid-cols-12 gap-2 px-3 py-2 bg-muted/40 border-b border-border text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        <div className="col-span-3">Key</div>
                        <div className="col-span-2">Type</div>
                        <div className="col-span-5">Value / Template</div>
                        <div className="col-span-1 text-center">Req</div>
                        <div className="col-span-1" />
                    </div>

                    {/* Rows */}
                    <div className="divide-y divide-border/60">
                        {parameters.map((param, index) => (
                            <div
                                key={index}
                                className="group grid grid-cols-1 sm:grid-cols-12 gap-2 px-3 py-2 items-center hover:bg-muted/20 transition-colors"
                            >
                                <div className="sm:col-span-3">
                                    <Input
                                        placeholder="phone_number"
                                        value={param.name}
                                        onChange={(e) =>
                                            updateParameter(index, "name", e.target.value.trim())
                                        }
                                        disabled={disabled}
                                        className="h-8 text-xs font-mono bg-background"
                                    />
                                </div>
                                <div className="sm:col-span-2">
                                    <Select
                                        value={param.type}
                                        onValueChange={(value: ParameterType) =>
                                            updateParameter(index, "type", value)
                                        }
                                        disabled={disabled}
                                    >
                                        <SelectTrigger className="h-8 text-xs bg-background">
                                            <SelectValue placeholder="Type" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="string" className="text-xs">string</SelectItem>
                                            <SelectItem value="number" className="text-xs">number</SelectItem>
                                            <SelectItem value="boolean" className="text-xs">boolean</SelectItem>
                                            <SelectItem value="object" className="text-xs">object</SelectItem>
                                            <SelectItem value="array" className="text-xs">array</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div className="sm:col-span-5">
                                    <Input
                                        placeholder="{{initial_context.phone_number}}"
                                        value={param.valueTemplate}
                                        onChange={(e) =>
                                            updateParameter(index, "valueTemplate", e.target.value)
                                        }
                                        disabled={disabled}
                                        className="h-8 text-xs font-mono bg-background"
                                    />
                                </div>
                                <div className="sm:col-span-1 flex items-center sm:justify-center gap-2">
                                    <Switch
                                        aria-label={`Required ${param.name || index + 1}`}
                                        checked={param.required}
                                        onCheckedChange={(checked) =>
                                            updateParameter(index, "required", checked)
                                        }
                                        disabled={disabled}
                                    />
                                    <span className="text-xs text-muted-foreground sm:hidden">Required</span>
                                </div>
                                <div className="sm:col-span-1 flex justify-end">
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        onClick={() => removeParameter(index)}
                                        disabled={disabled}
                                        className="h-7 w-7 text-muted-foreground hover:text-destructive"
                                    >
                                        <Trash2Icon className="h-3.5 w-3.5" />
                                    </Button>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addParameter}
                className="h-8 text-xs gap-1.5"
                disabled={disabled}
            >
                <PlusIcon className="h-3.5 w-3.5" /> Add Preset Parameter
            </Button>
        </div>
    );
}
