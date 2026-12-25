import { Check, Search, X } from "lucide-react";
import { useMemo, useState } from "react";

import { Input } from "@/components/ui/input";
import { formatDispositionLabel, getDispositionBadge } from "@/lib/dispositionLabels";
import { cn } from "@/lib/utils";
import { MultiSelectValue } from "@/types/filters";

interface MultiSelectFilterProps {
  options: string[];
  value: MultiSelectValue;
  onChange: (value: MultiSelectValue) => void;
  error?: string;
  showSelectAll?: boolean;
  searchable?: boolean;
}

export const MultiSelectFilter: React.FC<MultiSelectFilterProps> = ({
  options,
  value,
  onChange,
  error,
  showSelectAll = true,
  searchable = true,
}) => {
  const [searchTerm, setSearchTerm] = useState("");

  // Group raw codes by display label so duplicate labels never appear in the list
  const groupedOptions = useMemo(() => {
    const map = new Map<string, { label: string; codes: string[]; dotClass: string }>();
    for (const opt of options) {
      const label = formatDispositionLabel(opt);
      const badge = getDispositionBadge(opt);
      const existing = map.get(label);
      if (existing) {
        if (!existing.codes.includes(opt)) existing.codes.push(opt);
      } else {
        map.set(label, { label, codes: [opt], dotClass: badge.dotClass });
      }
    }
    return Array.from(map.values());
  }, [options]);

  const filteredGroups = useMemo(() => {
    if (!searchable || !searchTerm.trim()) return groupedOptions;
    const q = searchTerm.toLowerCase().trim();
    return groupedOptions.filter(
      ({ label, codes }) =>
        label.toLowerCase().includes(q) || codes.some((c) => c.toLowerCase().includes(q))
    );
  }, [groupedOptions, searchable, searchTerm]);

  const handleSelectAll = () => {
    onChange({ codes: Array.from(new Set(options)) });
  };

  const handleSelectNone = () => {
    onChange({ codes: [] });
  };

  const handleToggleGroup = (groupCodes: string[]) => {
    const allSelected = groupCodes.every((c) => value.codes.includes(c));
    const newCodes = allSelected
      ? value.codes.filter((c) => !groupCodes.includes(c))
      : Array.from(new Set([...value.codes, ...groupCodes]));
    onChange({ codes: newCodes });
  };

  const selectedGroupCount = groupedOptions.filter((g) =>
    g.codes.some((c) => value.codes.includes(c))
  ).length;

  return (
    <div className="space-y-2.5">
      {/* Header + Quick Actions */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">
          Select options
          {selectedGroupCount > 0 && (
            <span className="ml-1.5 inline-flex items-center rounded-md bg-orange-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-orange-600 dark:text-orange-400 tabular-nums">
              {selectedGroupCount}
            </span>
          )}
        </span>
        {showSelectAll && (
          <div className="flex items-center gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={handleSelectAll}
              className="px-1.5 py-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
            >
              All
            </button>
            {selectedGroupCount > 0 && (
              <>
                <span className="text-border">·</span>
                <button
                  type="button"
                  onClick={handleSelectNone}
                  className="px-1.5 py-0.5 rounded hover:bg-muted text-orange-600 dark:text-orange-400 transition-colors cursor-pointer"
                >
                  Clear
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Inline Search */}
      {searchable && (
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
          <Input
            placeholder="Search outcomes..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="h-8 pl-8 pr-7 text-xs bg-background"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}

      {/* Inline Option List with Semantic Dots */}
      <div className="max-h-[220px] overflow-y-auto space-y-0.5 pr-0.5">
        {filteredGroups.length === 0 ? (
          <p className="text-xs text-muted-foreground text-center py-4">
            No matching options
          </p>
        ) : (
          filteredGroups.map((group) => {
            const isChecked = group.codes.some((c) => value.codes.includes(c));
            return (
              <button
                key={group.label}
                type="button"
                onClick={() => handleToggleGroup(group.codes)}
                className={cn(
                  "w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors cursor-pointer",
                  isChecked
                    ? "bg-orange-500/10 text-foreground font-medium"
                    : "hover:bg-muted/70 text-foreground/90"
                )}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <span className={cn("h-2 w-2 rounded-full shrink-0", group.dotClass)} />
                  <span className="truncate">{group.label}</span>
                </span>
                <span
                  className={cn(
                    "flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors",
                    isChecked
                      ? "border-orange-500 bg-orange-500 text-white"
                      : "border-border bg-background"
                  )}
                >
                  {isChecked && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                </span>
              </button>
            );
          })
        )}
      </div>

      {error && (
        <p className="text-[11px] text-rose-500 font-medium">{error}</p>
      )}
    </div>
  );
};
