import { CalendarIcon, RotateCcw } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { getDatePresetValue } from "@/lib/filters";
import { cn } from "@/lib/utils";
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

export const DateRangeFilter: React.FC<DateRangeFilterProps> = ({
  value,
  onChange,
  error,
  presets = ["today", "yesterday", "last7days", "last30days", "thisMonth"],
}) => {
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [draftRange, setDraftRange] = useState<{ from?: Date; to?: Date } | undefined>(undefined);

  const formatDateDisplay = (date: Date | null | undefined) => {
    if (!date) return "Select";
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  };

  const handlePresetClick = (preset: string) => {
    const presetValue = getDatePresetValue(preset);
    onChange(presetValue);
  };

  const handleApplyDraft = () => {
    if (!draftRange?.from) return;
    const fromDate = new Date(
      draftRange.from.getFullYear(),
      draftRange.from.getMonth(),
      draftRange.from.getDate(),
      0,
      0,
      0,
      0
    );
    const endSrc = draftRange.to ?? draftRange.from;
    const toDate = new Date(
      endSrc.getFullYear(),
      endSrc.getMonth(),
      endSrc.getDate(),
      23,
      59,
      59,
      999
    );
    onChange({ from: fromDate, to: toDate });
    setCalendarOpen(false);
  };

  const handleClearDates = () => {
    onChange({ from: null, to: null });
  };

  return (
    <div className="space-y-3">
      {/* 1-Click Quick Presets */}
      {presets.length > 0 && (
        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground font-medium">Quick Presets</Label>
          <div className="flex flex-wrap gap-1.5">
            {presets.map((preset) => {
              const label = PRESET_LABELS[preset] || preset;
              return (
                <Button
                  key={preset}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-xs font-medium rounded-lg hover:bg-accent cursor-pointer"
                  onClick={() => handlePresetClick(preset)}
                >
                  {label}
                </Button>
              );
            })}
          </div>
        </div>
      )}

      {/* Unified From -> To Range Picker */}
      <div className="space-y-1.5 pt-1">
        <div className="flex items-center justify-between">
          <Label className="text-xs font-medium text-foreground">Date Range</Label>
          {(value.from || value.to) && (
            <button
              type="button"
              onClick={handleClearDates}
              className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              Reset
            </button>
          )}
        </div>
        <Popover
          open={calendarOpen}
          onOpenChange={(open) => {
            setCalendarOpen(open);
            if (open) {
              setDraftRange({
                from: value.from ?? undefined,
                to: value.to ?? undefined,
              });
            }
          }}
        >
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              className={cn(
                "w-full h-9 justify-start text-left text-xs font-medium rounded-lg gap-2 cursor-pointer",
                !value.from && "text-muted-foreground font-normal"
              )}
            >
              <CalendarIcon className="h-3.5 w-3.5 text-orange-500 shrink-0" />
              {value.from ? (
                <span className="flex items-center gap-1.5 tabular-nums truncate">
                  <span className="text-muted-foreground font-normal">From</span>
                  <span>{formatDateDisplay(value.from)}</span>
                  <span className="text-muted-foreground">→</span>
                  <span className="text-muted-foreground font-normal">To</span>
                  <span>{formatDateDisplay(value.to ?? value.from)}</span>
                </span>
              ) : (
                <span>Select From → To dates</span>
              )}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0" align="start">
            <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5 text-xs bg-muted/20">
              <div className="flex items-center gap-2 tabular-nums">
                <span className="text-muted-foreground">From:</span>
                <span className="font-medium text-foreground">
                  {draftRange?.from ? formatDateDisplay(draftRange.from) : "Select start"}
                </span>
                <span className="text-muted-foreground">→</span>
                <span className="text-muted-foreground">To:</span>
                <span className="font-medium text-foreground">
                  {draftRange?.to ? formatDateDisplay(draftRange.to) : "Select end"}
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                disabled={!draftRange?.from}
                onClick={handleApplyDraft}
                className="h-7 px-3 text-xs bg-orange-500 hover:bg-orange-600 text-white cursor-pointer"
              >
                Apply
              </Button>
            </div>
            <Calendar
              mode="range"
              defaultMonth={draftRange?.from ?? value.from ?? undefined}
              selected={draftRange as any}
              onSelect={(range) => setDraftRange(range)}
              disabled={(d) => d > new Date()}
              numberOfMonths={2}
              initialFocus
            />
          </PopoverContent>
        </Popover>
      </div>

      {error && <p className="text-[11px] text-destructive">{error}</p>}
    </div>
  );
};
