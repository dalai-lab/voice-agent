import { Check } from "lucide-react";

import { cn } from "@/lib/utils";
import { RadioValue } from "@/types/filters";

interface RadioFilterProps {
  value: RadioValue;
  onChange: (value: RadioValue) => void;
  error?: string;
  options: { label: string; value: string }[];
}

function getStatusDotClass(val: string): string {
  const v = val.toLowerCase();
  if (v === "completed") return "bg-emerald-500";
  if (v === "in_progress" || v === "running") return "bg-orange-500 animate-pulse";
  if (v === "failed" || v === "error") return "bg-rose-500";
  return "bg-zinc-400";
}

export const RadioFilter: React.FC<RadioFilterProps> = ({
  value,
  onChange,
  error,
  options,
}) => {
  return (
    <div className="space-y-2">
      <span className="text-xs font-medium text-foreground block">Select Status</span>
      <div className="space-y-1">
        {options.map((option) => {
          const isSelected = value.status === option.value;
          return (
            <button
              key={option.value}
              type="button"
              onClick={() => onChange({ status: option.value })}
              className={cn(
                "w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-xs text-left transition-colors cursor-pointer",
                isSelected
                  ? "border-orange-500/45 bg-orange-500/10 text-foreground font-medium"
                  : "border-border/70 bg-background hover:bg-muted/60 text-foreground/90"
              )}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className={cn("h-2 w-2 rounded-full shrink-0", getStatusDotClass(option.value))} />
                <span className="truncate">{option.label}</span>
              </span>
              {isSelected && <Check className="h-3.5 w-3.5 text-orange-500 shrink-0" />}
            </button>
          );
        })}
      </div>

      {error && (
        <p className="text-[11px] text-rose-500 font-medium">{error}</p>
      )}
    </div>
  );
};
