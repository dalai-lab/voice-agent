import * as DialogPrimitive from '@radix-ui/react-dialog';
import { BaseEdge, type Edge, EdgeLabelRenderer, type EdgeProps, getSmoothStepPath, useReactFlow } from '@xyflow/react';
import { AlertCircle, Pencil, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { useWorkflow, useWorkflowOptional } from "@/app/workflow/[workflowId]/contexts/WorkflowContext";
import { useWorkflowStore } from "@/app/workflow/[workflowId]/stores/workflowStore";
import { StaticTextWarning, TextOrAudioInput } from "@/components/flow/TextOrAudioInput";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from '@/components/ui/textarea';
import { cn } from "@/lib/utils";

import { FlowEdge, FlowEdgeData, FlowNode } from '../types';
type CustomEdge = Edge<{ value: number }, 'custom'>;


interface EdgeDetailsDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    data?: FlowEdgeData;
    onSave: (value: FlowEdgeData) => void;
}

const EdgeDetailsDialog = ({ open, onOpenChange, data, onSave }: EdgeDetailsDialogProps) => {
    const readOnly = useWorkflowOptional()?.readOnly ?? false;
    const { recordings } = useWorkflow();
    const [condition, setCondition] = useState(data?.condition ?? '');
    const [label, setLabel] = useState(data?.label ?? '');
    const [transitionSpeech, setTransitionSpeech] = useState(data?.transition_speech ?? '');
    const [transitionSpeechType, setTransitionSpeechType] = useState<'text' | 'audio'>(data?.transition_speech_type ?? 'text');
    const [transitionSpeechRecordingId, setTransitionSpeechRecordingId] = useState(data?.transition_speech_recording_id ?? '');

    // Update form state when data changes (e.g., from undo/redo)
    useEffect(() => {
        if (open) {
            setCondition(data?.condition ?? '');
            setLabel(data?.label ?? '');
            setTransitionSpeech(data?.transition_speech ?? '');
            setTransitionSpeechType(data?.transition_speech_type ?? 'text');
            setTransitionSpeechRecordingId(data?.transition_speech_recording_id ?? '');
        }
    }, [data, open]);

    const handleSave = useCallback(() => {
        onSave({
            condition,
            label,
            transition_speech: transitionSpeechType === 'text' ? (transitionSpeech || undefined) : undefined,
            transition_speech_type: transitionSpeechType,
            transition_speech_recording_id: transitionSpeechType === 'audio' ? (transitionSpeechRecordingId || undefined) : undefined,
        });
        onOpenChange(false);
    }, [condition, label, transitionSpeech, transitionSpeechType, transitionSpeechRecordingId, onSave, onOpenChange]);

    // Handle Cmd+S / Ctrl+S keyboard shortcut to save
    useEffect(() => {
        if (!open || readOnly) return;

        const handleKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 's') {
                e.preventDefault();
                e.stopImmediatePropagation();
                handleSave();
            }
        };

        window.addEventListener('keydown', handleKeyDown, true);
        return () => window.removeEventListener('keydown', handleKeyDown, true);
    }, [open, readOnly, handleSave]);

    return (
        <DialogPrimitive.Root open={open} onOpenChange={onOpenChange} modal={false}>
            <DialogPrimitive.Portal>
                <DialogPrimitive.Content
                    onOpenAutoFocus={(e) => e.preventDefault()}
                    onInteractOutside={(e) => e.preventDefault()}
                    className="fixed right-0 top-0 bottom-0 z-40 w-[92vw] sm:w-[480px] max-w-full bg-background border-l border-border shadow-2xl flex flex-col overflow-hidden data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right duration-200 focus:outline-none"
                >
                    <div className="px-5 py-3.5 border-b border-border bg-card/80 flex items-center justify-between gap-3 shrink-0">
                        <div className="space-y-0.5 min-w-0">
                            <DialogPrimitive.Title className="text-sm font-semibold tracking-tight text-foreground">
                                Edit Condition
                            </DialogPrimitive.Title>
                            <DialogPrimitive.Description className="text-[11px] text-muted-foreground">
                                Configure pathway condition and optional transition speech.
                            </DialogPrimitive.Description>
                        </div>
                        <button
                            type="button"
                            onClick={() => onOpenChange(false)}
                            aria-label="Close condition editor"
                            className="h-7 w-7 rounded-md flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>

                    {data?.invalid && data.validationMessage && (
                        <div className="mx-5 mt-3 flex items-center gap-2 rounded-lg bg-destructive/10 p-2.5 text-xs text-destructive border border-destructive/20">
                            <AlertCircle className="h-4 w-4 shrink-0" />
                            <span>{data.validationMessage}</span>
                        </div>
                    )}

                    <div className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden px-5 pb-5 pt-0 space-y-4">
                        <div className="sticky top-0 z-20 -mx-5 px-5 py-3 bg-background border-b border-border space-y-1.5">
                            <div className="flex items-center justify-between">
                                <Label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                                    Condition Label
                                </Label>
                                <span className="text-[10px] text-muted-foreground tabular-nums">{label.length}/64</span>
                            </div>
                            <Input
                                type="text"
                                value={label}
                                maxLength={64}
                                onChange={(e) => setLabel(e.target.value)}
                                placeholder="e.g. Sales & Test Drive"
                                className="h-8 text-xs bg-card"
                            />
                        </div>

                        <div className="rounded-xl border border-border bg-card/50 p-4 space-y-2">
                            <div>
                                <Label className="text-xs font-semibold text-foreground">Routing Condition</Label>
                                <p className="text-[11px] text-muted-foreground mt-0.5">
                                    Describe when the agent should take this pathway.
                                </p>
                            </div>
                            <Textarea
                                value={condition}
                                onChange={(e) => setCondition(e.target.value)}
                                placeholder="e.g. Caller asks about new car pricing, variants, or booking a test drive."
                                className="min-h-[130px] text-xs leading-relaxed resize-y bg-background"
                            />
                        </div>

                        <div className="rounded-xl border border-border bg-card/50 p-4 space-y-2">
                            <div>
                                <Label className="text-xs font-semibold text-foreground">Transition Speech</Label>
                                <p className="text-[11px] text-muted-foreground mt-0.5">
                                    Optional phrase or audio played before moving to the next node.
                                </p>
                            </div>
                            <TextOrAudioInput
                                type={transitionSpeechType}
                                onTypeChange={setTransitionSpeechType}
                                recordingId={transitionSpeechRecordingId}
                                onRecordingIdChange={setTransitionSpeechRecordingId}
                                recordings={recordings ?? []}
                            >
                                <>
                                    <StaticTextWarning />
                                    <Textarea
                                        value={transitionSpeech}
                                        placeholder="e.g. Let me connect you with our sales desk..."
                                        onChange={(e) => setTransitionSpeech(e.target.value)}
                                        className="min-h-[90px] text-xs leading-relaxed resize-y mt-2 bg-background"
                                    />
                                </>
                            </TextOrAudioInput>
                        </div>
                    </div>

                    <div className="px-5 py-3 border-t border-border bg-card/80 flex items-center justify-between gap-3 shrink-0">
                        <span className="text-[11px] text-muted-foreground hidden sm:inline">
                            <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px]">⌘S</kbd> to save
                        </span>
                        <div className="flex items-center gap-2 ml-auto">
                            <Button
                                variant="outline"
                                size="sm"
                                className="px-3.5 h-8 text-xs rounded-lg"
                                onClick={() => onOpenChange(false)}
                            >
                                Cancel
                            </Button>
                            <Button
                                onClick={handleSave}
                                size="sm"
                                className="px-4 h-8 text-xs rounded-lg bg-orange-500 text-white hover:bg-orange-600 font-semibold cursor-pointer"
                                disabled={readOnly}
                            >
                                {readOnly ? "Read Only" : "Save Changes"}
                            </Button>
                        </div>
                    </div>
                </DialogPrimitive.Content>
            </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
    );
};

interface CustomEdgeProps extends EdgeProps {
    data: FlowEdgeData;
}

export default function CustomEdge(props: CustomEdgeProps) {
    const { id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, style, selected } = props;

    const { getEdges, setNodes } = useReactFlow<FlowNode, FlowEdge>();
    const { saveWorkflow } = useWorkflow();
    const updateEdge = useWorkflowStore((state) => state.updateEdge);
    const deleteEdge = useWorkflowStore((state) => state.deleteEdge);
    const [open, setOpen] = useState(false);
    const [isHovered, setIsHovered] = useState(false);

    const parallel = getEdges().filter(
        (e) =>
            (e.source === source && e.target === target) ||
            (e.source === target && e.target === source)
    );

    // 2) if there are two, sort by id and pick an index
    let offsetX = 0;
    let offsetY = 0;
    if (parallel.length > 1) {
        const sorted = parallel.slice().sort((a, b) => a.id.localeCompare(b.id));
        const idx = sorted.findIndex((e) => e.id === id);

        // first edge (idx 0) moves right & down;
        // second edge (idx 1) moves left & up
        if (idx === 0) {
            offsetX = 100;
            offsetY = 0;
        } else {
            offsetX = 0;
            offsetY = -50;
        }
    }

    // Check if this is a self-loop (source and target are the same node)
    const isSelfLoop = source === target;

    // 3) draw the edge path + get label coords
    // Use custom arc path for self-loops, smoothstep for regular edges
    let edgePath: string;
    let labelX: number;
    let labelY: number;

    if (isSelfLoop) {
        // Create a loop arc that goes out and around the node
        const loopRadius = 50;
        const loopOffsetX = 80;
        // Arc path: start from source, curve out and back to target
        edgePath = `M ${sourceX} ${sourceY}
                    C ${sourceX + loopOffsetX} ${sourceY - loopRadius},
                      ${targetX + loopOffsetX} ${targetY + loopRadius},
                      ${targetX} ${targetY}`;
        labelX = sourceX + loopOffsetX;
        labelY = sourceY;
    } else {
        // Use smoothstep path for orthogonal/elbow edges
        // borderRadius: 8 gives slightly rounded corners for a clean look
        // offset: 20 provides spacing before the first bend
        const [path, lx, ly] = getSmoothStepPath({
            sourceX,
            sourceY,
            sourcePosition,
            targetX,
            targetY,
            targetPosition,
            borderRadius: 12,
            offset: 24,
        });
        edgePath = path;
        labelX = lx;
        labelY = ly;
    }

    // Update connected nodes when edge is selected or hovered
    useEffect(() => {
        setNodes((nodes) => {
            return nodes.map((node) => {
                if (node.id === source || node.id === target) {
                    // Update both properties based on edge state
                    const shouldSelectThroughEdge = selected || false;
                    const shouldHoverThroughEdge = isHovered || false;

                    // Only update if state actually changed
                    if (
                        node.data.selected_through_edge !== shouldSelectThroughEdge ||
                        node.data.hovered_through_edge !== shouldHoverThroughEdge
                    ) {
                        return {
                            ...node,
                            data: {
                                ...node.data,
                                selected_through_edge: shouldSelectThroughEdge,
                                hovered_through_edge: shouldHoverThroughEdge
                            }
                        };
                    }
                }
                return node;
            });
        });
    }, [selected, isHovered, source, target, setNodes]);

    const handleSaveEdgeData = useCallback(async (updatedData: FlowEdgeData) => {
        // Use the workflow store's updateEdge method to properly track history
        updateEdge(id, { data: updatedData });
        await saveWorkflow();
    }, [id, updateEdge, saveWorkflow]);

    const handleDeleteEdge = useCallback(() => {
        deleteEdge(id);
    }, [id, deleteEdge]);

    return (
        <>
            <g
                onMouseEnter={() => setIsHovered(true)}
                onMouseLeave={() => setIsHovered(false)}
                onDoubleClick={() => setOpen(true)}
            >
                <BaseEdge
                    id={id}
                    path={edgePath}
                    style={{
                        ...style,
                        strokeDasharray: data?.invalid ? '5 4' : 'none',
                        stroke: selected
                            ? '#f97316'
                            : isHovered
                                ? '#f97316'
                                : data?.invalid ? '#EF4444' : 'var(--muted-foreground)',
                        strokeWidth: selected ? 2.5 : isHovered ? 2.25 : 1.75,
                        opacity: selected || isHovered || data?.invalid ? 1 : 0.55,
                        filter: selected
                            ? 'drop-shadow(0 0 6px rgba(249,115,22,0.35))'
                            : 'none',
                        transition: 'stroke 0.2s ease, stroke-width 0.2s ease, opacity 0.2s ease, filter 0.2s ease',
                    }}
                    interactionWidth={20}
                />
            </g>
            {/* Always show label, expand on select/hover */}
            <EdgeLabelRenderer>
                <div
                    style={{
                        position: 'absolute',
                        pointerEvents: 'all',
                        transformOrigin: 'center',
                        transform: `translate(-50%, -50%) translate(${labelX + offsetX}px, ${labelY + offsetY}px)`,
                        zIndex: 1000,
                    }}
                    className="nodrag nopan"
                    onMouseEnter={() => setIsHovered(true)}
                    onMouseLeave={() => setIsHovered(false)}
                    onDoubleClick={() => setOpen(true)}
                >
                    {/* Show full EdgeLabel when selected or hovered, otherwise show simple label */}
                    {(selected || isHovered) ? (
                        <div
                            onClick={() => setOpen(true)}
                            className={cn(
                                "w-64 rounded-xl border bg-white dark:bg-zinc-900 shadow-lg overflow-hidden cursor-pointer transition-all duration-150",
                                data?.invalid
                                    ? "border-destructive/60"
                                    : "border-orange-500/60 ring-2 ring-orange-500/15"
                            )}
                        >
                            <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border/70 bg-muted/30">
                                <div className="flex items-center gap-1.5 min-w-0">
                                    <span className={cn(
                                        "h-1.5 w-1.5 rounded-full shrink-0",
                                        data?.invalid ? "bg-destructive" : "bg-orange-500"
                                    )} />
                                    <span className="text-xs font-semibold text-foreground truncate">
                                        {data?.label || "Condition"}
                                    </span>
                                </div>
                                <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-6 w-6 p-0 hover:bg-muted text-muted-foreground hover:text-foreground"
                                        onClick={() => setOpen(true)}
                                        title="Edit condition"
                                    >
                                        <Pencil className="h-3 w-3" />
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-6 w-6 p-0 hover:bg-destructive/10 hover:text-destructive text-muted-foreground"
                                        onClick={handleDeleteEdge}
                                        title="Delete edge"
                                    >
                                        <Trash2 className="h-3 w-3" />
                                    </Button>
                                </div>
                            </div>
                            <div className="px-3 py-2 space-y-1">
                                <p className="text-[11px] text-muted-foreground line-clamp-3 leading-relaxed">
                                    {data?.condition || "Click to set condition"}
                                </p>
                            </div>
                        </div>
                    ) : (
                        /* Simple label shown by default - theme-aware flat rounded card */
                        <div className={cn(
                            "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border shadow-sm backdrop-blur-xs transition-all duration-150 select-none cursor-pointer",
                            data?.invalid
                                ? "bg-destructive/15 border-destructive/40 text-destructive"
                                : "bg-white/95 dark:bg-zinc-900/95 border-zinc-300/90 dark:border-zinc-700/90 text-foreground hover:border-orange-500/60"
                        )}>
                            <span className={cn(
                                "h-1.5 w-1.5 rounded-full shrink-0",
                                data?.invalid ? "bg-destructive" : "bg-orange-500"
                            )} />
                            <span>{data?.label || data?.condition || 'No condition'}</span>
                        </div>
                    )}
                </div>
            </EdgeLabelRenderer>
            <EdgeDetailsDialog
                open={open}
                onOpenChange={setOpen}
                data={data}
                onSave={handleSaveEdgeData}
            />
        </>
    );
}
