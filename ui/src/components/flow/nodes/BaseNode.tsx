import { forwardRef, HTMLAttributes } from "react";

import { cn } from "@/lib/utils";

export const BaseNode = forwardRef<
    HTMLDivElement,
    HTMLAttributes<HTMLDivElement> & {
        selected?: boolean;
        invalid?: boolean;
        selected_through_edge?: boolean;
        hovered_through_edge?: boolean;
        runtimeActive?: boolean;
    }
>(({ children, className, selected, invalid, selected_through_edge, hovered_through_edge, runtimeActive, ...props }, ref) => (
    <div
        ref={ref}
        className={cn(
            "relative rounded-xl border border-zinc-300/90 dark:border-zinc-700/80 bg-white dark:bg-zinc-900/95 text-card-foreground min-w-[260px] max-w-[340px] shadow-md dark:shadow-[0_4px_20px_rgba(0,0,0,0.45)] transition-all duration-200 select-none",
            className,
            // Selected state - crisp Talkar orange ring
            selected ? "border-orange-500 dark:border-orange-500 ring-2 ring-orange-500/25 shadow-lg scale-[1.01]" : "",
            // Invalid state
            invalid ? "border-destructive dark:border-destructive ring-1 ring-destructive/20" : "",
            // Edge highlights
            hovered_through_edge ? "border-orange-400 dark:border-orange-400 ring-1 ring-orange-400/20" : "",
            !hovered_through_edge && selected_through_edge ? "border-zinc-400 dark:border-zinc-500" : "",
            runtimeActive ? "border-sky-500 ring-2 ring-sky-500/20" : "",
            !selected_through_edge && !hovered_through_edge && "hover:border-zinc-400 dark:hover:border-zinc-500 hover:shadow-lg",
        )}
        tabIndex={0}
        {...props}
    >
        {children}
    </div>
));

BaseNode.displayName = "BaseNode";
