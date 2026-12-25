import { RotateCcw } from "lucide-react";
import React from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getDatePresetValue } from "@/lib/filters";
import { DateRangeValue } from "@/types/filters";

interface DateRangeFilterProps {
  value: DateRangeValue;
  onChange: (value: DateRangeValue) => void;
  error?: string;
  presets?: string[];
}

const PRESET_LABELS: Record<string, string> = {
  today: "Today",
  yesterday: "Yesterday",
  last7days: "Last 7 Days",
  last30days: "Last 30 Days",
  thisMonth: "This Month",
};

function toDateInputValue(d: Date | null | undefined): string {
  if (!d) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseDateInput(val: string, endOfDay: boolean): Date | null {
  if (!val) return null;
  const [y, m, d] = val.split("-").map(Number);
  if (!y || !m || !d) return null;
  return endOfDay
    ? new Date(y, m - 1, d, 23, 59, 59, 999)
    : new Date(y, m - 1, d, 0, 0, 0, 0);
}

export const DateRangeFilter: React.FC<DateRangeFilterProps> = ({
  value,
  onChange,
  error,
  presets = ["today", "yesterday", "last7days", "last30days", "thisMonth"],
}) => {
  const todayStr = toDateInputValue(new Date());

  const handlePresetClick = (preset: string) => {
    onChange(getDatePresetValue(preset));
  };

  const handleFromChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextFrom = parseDateInput(e.target.value, false);
    if (!nextFrom) {
      onChange({ from: null, to: value.to ?? null });
      return;
    }
    const nextTo =
      value.to && value.to >= nextFrom
        ? value.to
        : parseDateInput(e.target.value, true);
    onChange({ from: nextFrom, to: nextTo });
  };

  const handleToChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextTo = parseDateInput(e.target.value, true);
    if (!nextTo) {
      onChange({ from: value.from ?? null, to: null });
      return;
    }
    const nextFrom =
      value.from && value.from <= nextTo
        ? value.from
        : parseDateInput(e.target.value, false);
    onChange({ from: nextFrom, to: nextTo });
  };

  return (
    <div className="space-y-3">
      {presets.length > 0 && (
        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground font-medium">Quick Presets</Label>
          <div className="flex flex-wrap gap-1.5">
            {presets.map((preset) => {
              const label = PRESET_LABELS[preset] || preset;
              const presetVal = getDatePresetValue(preset);
              const isActive =
                Boolean(value.from && value.to && presetVal.from && presetVal.to) &&
                toDateInputValue(value.from) === toDateInputValue(presetVal.from) &&
                toDateInputValue(value.to) === toDateInputValue(presetVal.to);
              return (
                <button
                  key={preset}
                  type="button"
                  className={`h-7 px-2.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                    isActive
                      ? "border-orange-500/45 bg-orange-500/10 text-orange-600 dark:text-orange-400"
                      : "border-border bg-background hover:bg-muted/60 text-foreground/90"
                  }`}
                  onClick={() => handlePresetClick(preset)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="space-y-2 pt-1">
        <div className="flex items-center justify-between">
          <Label className="text-xs font-medium text-foreground">Custom Range</Label>
          {(value.from || value.to) && (
            <button
              type="button"
              onClick={() => onChange({ from: null, to: null })}
              className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              Reset
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label htmlFor="filter-date-from" className="text-[11px] text-muted-foreground">
              From
            </Label>
            <Input
              id="filter-date-from"
              type="date"
              max={todayStr}
              value={toDateInputValue(value.from)}
              onChange={handleFromChange}
              className="h-8 text-xs px-2.5"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="filter-date-to" className="text-[11px] text-muted-foreground">
              To
            </Label>
            <Input
              id="filter-date-to"
              type="date"
              max={todayStr}
              value={toDateInputValue(value.to)}
              onChange={handleToChange}
              className="h-8 text-xs px-2.5"
            />
          </div>
        </div>
      </div>

      {error && <p className="text-[11px] text-destructive">{error}</p>}
    </div>
  );
};
