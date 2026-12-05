import { Position } from "@xyflow/react";
import { ReactNode } from "react";

import { BaseHandle } from "@/components/flow/nodes/BaseHandle";
import { BaseNode } from "@/components/flow/nodes/BaseNode";
import { cn } from "@/lib/utils";

interface NodeContentProps {
    selected: boolean;
    invalid?: boolean;
    selected_through_edge?: boolean;
    hovered_through_edge?: boolean;
    runtimeActive?: boolean;
    title: string;
    icon: ReactNode;
    badgeLabel?: string;
    badgeClassName?: string;
    accentClassName?: string;
    contentLabel?: string;
    hasSourceHandle?: boolean;
    hasTargetHandle?: boolean;
    children?: ReactNode;
    className?: string;
    onDoubleClick?: () => void;
    nodeId?: string;
}

const DEFAULT_BADGE = { label: "Node", className: "bg-zinc-500 text-white" };

export const NodeContent = ({
    selected,
    invalid,
    selected_through_edge,
    hovered_through_edge,
    runtimeActive,
    title,
    icon,
    badgeLabel,
    badgeClassName,
    accentClassName,
    hasSourceHandle = false,
    hasTargetHandle = false,
    children,
    className = "",
    onDoubleClick,
}: NodeContentProps) => {
    const badge = {
        label: badgeLabel ?? DEFAULT_BADGE.label,
        className: badgeClassName ?? DEFAULT_BADGE.className,
    };

    return (
        <BaseNode
            selected={selected}
            invalid={invalid}
            selected_through_edge={selected_through_edge}
            hovered_through_edge={hovered_through_edge}
            runtimeActive={runtimeActive}
            className={cn("px-4 py-3 flex flex-col justify-between gap-2.5 h-full", className)}
            onDoubleClick={onDoubleClick}
        >
            {hasTargetHandle && <BaseHandle type="target" position={Position.Top} />}

            <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span
                        className={cn(
                            "h-7 w-7 rounded-full flex items-center justify-center shrink-0 text-white shadow-2xs",
                            accentClassName ?? "bg-orange-500",
                        )}
                    >
                        <span className="[&>*]:w-3.5 [&>*]:h-3.5">{icon}</span>
                    </span>
                    <div className="min-w-0 flex-1">
                        <h3 className="text-[15px] font-bold text-foreground leading-tight tracking-tight truncate">
                            {title}
                        </h3>
                        <span className="text-[10px] font-medium text-muted-foreground">
                            {badge.label}
                        </span>
                    </div>
                </div>
            </div>

            {children && (
                <div className="text-[11px] text-muted-foreground space-y-1.5">
                    {children}
                </div>
            )}

            {hasSourceHandle && <BaseHandle type="source" position={Position.Bottom} />}
        </BaseNode>
    );
};
