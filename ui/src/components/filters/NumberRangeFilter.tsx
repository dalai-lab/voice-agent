import { ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { NumberRangeValue } from "@/types/filters";

interface NumberRangeFilterProps {
  value: NumberRangeValue;
  onChange: (value: NumberRangeValue) => void;
  error?: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  presets?: { label: string; min: number; max: number }[];
}

const SLIDER_CAP_SECONDS = 600; // 10 minutes cap on visual slider

function formatDurationShort(secs: number): string {
  if (secs >= 86400) return "24h";
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  if (m === 0) return `${s}s`;
  if (s === 0) return `${m}m`;
  return `${m}m ${s}s`;
}

export const NumberRangeFilter: React.FC<NumberRangeFilterProps> = ({
  value,
  onChange,
  error,
  unit,
  min = 0,
  max = 999999,
  step = 1,
  presets = [],
}) => {
  const isDuration = unit === "seconds";
  const [localMin, setLocalMin] = useState<string>(value.min?.toString() ?? "");
  const [localMax, setLocalMax] = useState<string>(value.max?.toString() ?? "");
  const [showCustomDuration, setShowCustomDuration] = useState(false);
  const [dragRange, setDragRange] = useState<{ min: number; max: number } | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setLocalMin(value.min?.toString() ?? "");
    setLocalMax(value.max?.toString() ?? "");
    setDragRange(null);
  }, [value.min, value.max]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, []);

  const commitSliderRange = (nextMin: number, nextMax: number) => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    onChange({ min: nextMin, max: nextMax });
  };

  const scheduleSliderCommit = (nextMin: number, nextMax: number) => {
    setDragRange({ min: nextMin, max: nextMax });
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      onChange({ min: nextMin, max: nextMax });
    }, 220);
  };

  const handlePresetClick = (preset: { min: number; max: number }) => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    setDragRange(null);
    onChange({ min: preset.min, max: preset.max });
  };

  const effectiveMin = dragRange ? dragRange.min : value.min;
  const effectiveMax = dragRange ? dragRange.max : value.max;
  const hasValue = effectiveMin !== null || effectiveMax !== null;

  // Dual-handle slider state for Call Duration
  const sliderMin = Math.max(0, Math.min(SLIDER_CAP_SECONDS, effectiveMin ?? 0));
  const sliderMax =
    effectiveMax === null || effectiveMax >= SLIDER_CAP_SECONDS
      ? SLIDER_CAP_SECONDS
      : Math.max(sliderMin, effectiveMax);

  const minPct = (sliderMin / SLIDER_CAP_SECONDS) * 100;
  const maxPct = (sliderMax / SLIDER_CAP_SECONDS) * 100;

  const durationSummary = (() => {
    if (!hasValue) return "Any duration";
    const lo = effectiveMin ?? 0;
    if (effectiveMax === null || effectiveMax >= 86400) {
      return `${formatDurationShort(lo)}+`;
    }
    if (lo === 0) {
      return `Under ${formatDurationShort(effectiveMax)}`;
    }
    return `${formatDurationShort(lo)} – ${formatDurationShort(effectiveMax)}`;
  })();

  return (
    <div className="space-y-3">
      {/* Live Summary Header (for Duration) */}
      {isDuration && (
        <div className="flex items-center justify-between rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1.5">
          <span className="text-[11px] text-muted-foreground">Selected range</span>
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-foreground tabular-nums">
              {durationSummary}
            </span>
            {hasValue && (
              <button
                type="button"
                onClick={() => onChange({ min: null, max: null })}
                className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                title="Reset duration"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Quick Presets */}
      {presets.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label className="text-[11px] text-muted-foreground font-medium">Quick Presets</Label>
            {!isDuration && hasValue && (
              <button
                type="button"
                onClick={() => onChange({ min: null, max: null })}
                className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {presets.map((preset, index) => {
              const isActive = value.min === preset.min && value.max === preset.max;
              return (
                <button
                  key={index}
                  type="button"
                  onClick={() => handlePresetClick(preset)}
                  className={cn(
                    "h-7 px-2.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer",
                    isActive
                      ? "border-orange-500/50 bg-orange-500/10 text-orange-600 dark:text-orange-400"
                      : "border-border bg-background hover:bg-muted/60 text-foreground/90"
                  )}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Interactive Dual-Thumb Range Slider (Call Duration) */}
      {isDuration && (
        <div className="space-y-1.5 pt-0.5">
          <div className="relative h-6 flex items-center select-none">
            <div className="w-full h-1.5 rounded-full bg-muted overflow-hidden relative">
              <div
                className="absolute top-0 bottom-0 bg-orange-500 rounded-full"
                style={{ left: `${minPct}%`, right: `${100 - maxPct}%` }}
              />
            </div>

            <input
              type="range"
              aria-label="Minimum duration in seconds"
              min={0}
              max={SLIDER_CAP_SECONDS}
              step={5}
              value={sliderMin}
              onChange={(e) => {
                const nextMin = Math.min(Number(e.target.value), sliderMax);
                const nextMax = effectiveMax === null ? 86400 : effectiveMax;
                scheduleSliderCommit(nextMin, nextMax);
              }}
              onPointerUp={() => {
                if (dragRange) commitSliderRange(dragRange.min, dragRange.max);
              }}
              onKeyUp={() => {
                if (dragRange) commitSliderRange(dragRange.min, dragRange.max);
              }}
              className="pointer-events-none absolute inset-0 w-full appearance-none bg-transparent [&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-orange-500 [&::-webkit-slider-thumb]:shadow-sm [&::-webkit-slider-thumb]:cursor-grab active:[&::-webkit-slider-thumb]:cursor-grabbing"
            />
            <input
              type="range"
              aria-label="Maximum duration in seconds"
              min={0}
              max={SLIDER_CAP_SECONDS}
              step={5}
              value={sliderMax}
              onChange={(e) => {
                const rawMax = Math.max(Number(e.target.value), sliderMin);
                const nextMax = rawMax >= SLIDER_CAP_SECONDS ? 86400 : rawMax;
                scheduleSliderCommit(effectiveMin ?? 0, nextMax);
              }}
              onPointerUp={() => {
                if (dragRange) commitSliderRange(dragRange.min, dragRange.max);
              }}
              onKeyUp={() => {
                if (dragRange) commitSliderRange(dragRange.min, dragRange.max);
              }}
              className="pointer-events-none absolute inset-0 w-full appearance-none bg-transparent [&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-orange-500 [&::-webkit-slider-thumb]:shadow-sm [&::-webkit-slider-thumb]:cursor-grab active:[&::-webkit-slider-thumb]:cursor-grabbing"
            />
          </div>
          <div className="flex justify-between text-[10px] text-muted-foreground tabular-nums px-0.5">
            <span>0s</span>
            <span>2m</span>
            <span>5m</span>
            <span>10m+</span>
          </div>
        </div>
      )}

      {/* Exact Min / Max Inputs (collapsed & in minutes for Duration, always visible for other ranges) */}
      {isDuration ? (
        <div className="pt-0.5">
          <button
            type="button"
            onClick={() => setShowCustomDuration((prev) => !prev)}
            className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
          >
            {showCustomDuration ? (
              <ChevronDown className="h-3 w-3" />
            ) : (
              <ChevronRight className="h-3 w-3" />
            )}
            <span>Custom range (minutes)</span>
          </button>

          {showCustomDuration && (
            <div className="grid grid-cols-2 gap-2 mt-2">
              <div className="space-y-1">
                <Label htmlFor="min-value-min" className="text-[11px] text-muted-foreground">
                  Min (min)
                </Label>
                <Input
                  id="min-value-min"
                  type="number"
                  placeholder="0"
                  step="0.5"
                  min={0}
                  value={value.min !== null ? String(Math.round((value.min / 60) * 100) / 100) : ""}
                  onChange={(e) => {
                    const mins = e.target.value === "" ? null : Number(e.target.value);
                    const nextSec = mins === null || Number.isNaN(mins) ? null : Math.max(0, Math.round(mins * 60));
                    onChange({ min: nextSec, max: value.max ?? 86400 });
                  }}
                  className="h-8 text-xs bg-background tabular-nums"
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor="max-value-min" className="text-[11px] text-muted-foreground">
                  Max (min)
                </Label>
                <Input
                  id="max-value-min"
                  type="number"
                  placeholder="No limit"
                  step="0.5"
                  min={0}
                  value={value.max !== null && value.max < 86400 ? String(Math.round((value.max / 60) * 100) / 100) : ""}
                  onChange={(e) => {
                    const mins = e.target.value === "" ? null : Number(e.target.value);
                    const nextSec = mins === null || Number.isNaN(mins) ? 86400 : Math.max(0, Math.round(mins * 60));
                    onChange({ min: value.min ?? 0, max: nextSec });
                  }}
                  className="h-8 text-xs bg-background tabular-nums"
                />
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label htmlFor="min-value" className="text-[11px] text-muted-foreground">
              Min {unit ? `(${unit})` : ""}
            </Label>
            <Input
              id="min-value"
              type="number"
              placeholder="0"
              value={localMin}
              onChange={(e) => {
                setLocalMin(e.target.value);
                const newValue = e.target.value === "" ? null : Number(e.target.value);
                onChange({ ...value, min: newValue });
              }}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              min={min}
              max={max}
              step={step}
              className="h-8 text-xs bg-background tabular-nums"
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="max-value" className="text-[11px] text-muted-foreground">
              Max {unit ? `(${unit})` : ""}
            </Label>
            <Input
              id="max-value"
              type="number"
              placeholder="Max"
              value={localMax}
              onChange={(e) => {
                setLocalMax(e.target.value);
                const newValue = e.target.value === "" ? null : Number(e.target.value);
                onChange({ ...value, max: newValue });
              }}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              min={min}
              max={max}
              step={step}
              className="h-8 text-xs bg-background tabular-nums"
            />
          </div>
        </div>
      )}

      {error && (
        <p className="text-[11px] text-rose-500 font-medium">{error}</p>
      )}
    </div>
  );
};
