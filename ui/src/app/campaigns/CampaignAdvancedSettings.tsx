"use client";

import { Copy, Plus, X } from 'lucide-react';
import Link from 'next/link';
import { useId } from 'react';
import TimezoneSelect, { type ITimezoneOption } from 'react-timezone-select';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

export type TimeSlot = { day_of_week: number; start_time: string; end_time: string };

export interface CampaignAdvancedSettingsProps {
    // Concurrency
    maxConcurrency: string;
    onMaxConcurrencyChange: (value: string) => void;
    effectiveLimit: number;
    orgConcurrentLimit: number;
    fromNumbersCount: number;
    // Retry config
    retryEnabled: boolean;
    onRetryEnabledChange: (value: boolean) => void;
    maxRetries: string;
    onMaxRetriesChange: (value: string) => void;
    retryDelaySeconds: string;
    onRetryDelaySecondsChange: (value: string) => void;
    retryOnBusy: boolean;
    onRetryOnBusyChange: (value: boolean) => void;
    retryOnNoAnswer: boolean;
    onRetryOnNoAnswerChange: (value: boolean) => void;
    retryOnVoicemail: boolean;
    onRetryOnVoicemailChange: (value: boolean) => void;
    // Schedule config
    scheduleEnabled: boolean;
    onScheduleEnabledChange: (value: boolean) => void;
    scheduleTimezone: ITimezoneOption | string;
    onScheduleTimezoneChange: (value: ITimezoneOption | string) => void;
    timeSlots: TimeSlot[];
    onTimeSlotsChange: (value: TimeSlot[]) => void;
    // Circuit breaker config
    circuitBreakerEnabled: boolean;
    onCircuitBreakerEnabledChange: (value: boolean) => void;
    circuitBreakerFailureThreshold: string;
    onCircuitBreakerFailureThresholdChange: (value: string) => void;
    circuitBreakerWindowSeconds: string;
    onCircuitBreakerWindowSecondsChange: (value: string) => void;
    circuitBreakerMinCalls: string;
    onCircuitBreakerMinCallsChange: (value: string) => void;
}

const TIME_OPTIONS = Array.from({ length: 48 }, (_, i) => {
    const h24 = Math.floor(i / 2);
    const m = i % 2 === 0 ? '00' : '30';
    const value = `${String(h24).padStart(2, '0')}:${m}`;
    const period = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return { value, label: `${h12}:${m} ${period}` };
});

function formatTimeOptionLabel(value: string): string {
    const found = TIME_OPTIONS.find((t) => t.value === value);
    if (found) return found.label;
    const [hStr, mStr] = value.split(':');
    const h24 = parseInt(hStr, 10);
    if (isNaN(h24)) return value;
    const period = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${h12}:${mStr || '00'} ${period}`;
}

/** Extract the string timezone value from ITimezoneOption | string */
export function getTimezoneValue(tz: ITimezoneOption | string): string {
    const val = typeof tz === 'string' ? tz : tz.value;

    const tzMap: Record<string, string> = {
        'Asia/Calcutta': 'Asia/Kolkata',
        'Asia/Katmandu': 'Asia/Kathmandu',
        'Asia/Saigon': 'Asia/Ho_Chi_Minh',
        'Asia/Rangoon': 'Asia/Yangon',
        'Asia/Macao': 'Asia/Macau',
        'Europe/Kiev': 'Europe/Kyiv',
    };

    return tzMap[val] || val;
}

const timezoneSelectStyles = {
    control: (base: Record<string, unknown>, state: { isFocused: boolean }) => ({
        ...base,
        minHeight: '36px',
        fontSize: '12px',
        backgroundColor: 'var(--background)',
        borderColor: state.isFocused ? 'var(--ring)' : 'var(--border)',
        boxShadow: 'none',
        '&:hover': { borderColor: 'var(--border)' },
    }),
    menu: (base: Record<string, unknown>) => ({
        ...base,
        zIndex: 9999,
        fontSize: '12px',
        backgroundColor: 'var(--popover)',
        border: '1px solid var(--border)',
        boxShadow: '0 4px 12px rgb(0 0 0 / 0.1)',
    }),
    menuList: (base: Record<string, unknown>) => ({
        ...base,
        backgroundColor: 'var(--popover)',
        padding: 0,
    }),
    option: (base: Record<string, unknown>, state: { isSelected: boolean; isFocused: boolean }) => ({
        ...base,
        backgroundColor: state.isSelected || state.isFocused ? 'var(--accent)' : 'var(--popover)',
        color: 'var(--foreground)',
        cursor: 'pointer',
    }),
    singleValue: (base: Record<string, unknown>) => ({ ...base, color: 'var(--foreground)' }),
    input: (base: Record<string, unknown>) => ({ ...base, color: 'var(--foreground)' }),
    placeholder: (base: Record<string, unknown>) => ({ ...base, color: 'var(--muted-foreground)' }),
    indicatorSeparator: (base: Record<string, unknown>) => ({ ...base, backgroundColor: 'var(--border)' }),
    dropdownIndicator: (base: Record<string, unknown>) => ({
        ...base,
        color: 'var(--muted-foreground)',
        '&:hover': { color: 'var(--foreground)' },
    }),
};

export default function CampaignAdvancedSettings({
    maxConcurrency, onMaxConcurrencyChange, effectiveLimit, orgConcurrentLimit, fromNumbersCount,
    retryEnabled, onRetryEnabledChange, maxRetries, onMaxRetriesChange,
    retryDelaySeconds, onRetryDelaySecondsChange,
    retryOnBusy, onRetryOnBusyChange, retryOnNoAnswer, onRetryOnNoAnswerChange,
    retryOnVoicemail, onRetryOnVoicemailChange,
    scheduleEnabled, onScheduleEnabledChange, scheduleTimezone, onScheduleTimezoneChange,
    timeSlots, onTimeSlotsChange,
    circuitBreakerEnabled, onCircuitBreakerEnabledChange,
    circuitBreakerFailureThreshold, onCircuitBreakerFailureThresholdChange,
    circuitBreakerWindowSeconds, onCircuitBreakerWindowSecondsChange,
    circuitBreakerMinCalls, onCircuitBreakerMinCallsChange,
}: CampaignAdvancedSettingsProps) {
    const timezoneSelectId = useId();

    return (
        <div className="divide-y divide-border">
            {/* 1. Simultaneous Calls */}
            <div className="pb-5 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-0.5">
                        <Label htmlFor="max-concurrency" className="text-xs font-medium text-foreground">
                            Simultaneous Calls
                        </Label>
                        <p className="text-xs text-muted-foreground">
                            How many calls can run at the same time (max {effectiveLimit}).
                        </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => onMaxConcurrencyChange('')}
                            className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                                !maxConcurrency
                                    ? 'border-orange-500/40 bg-orange-500/10 text-orange-600 dark:text-orange-400'
                                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                            }`}
                        >
                            Auto ({effectiveLimit})
                        </button>
                        {[1, 2, 5, 10]
                            .filter((n) => n <= effectiveLimit)
                            .map((n) => (
                                <button
                                    key={n}
                                    type="button"
                                    onClick={() => onMaxConcurrencyChange(String(n))}
                                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium tabular-nums transition-colors cursor-pointer ${
                                        maxConcurrency === String(n)
                                            ? 'border-orange-500/40 bg-orange-500/10 text-orange-600 dark:text-orange-400'
                                            : 'border-border bg-background text-muted-foreground hover:text-foreground'
                                    }`}
                                >
                                    {n}
                                </button>
                            ))}
                        <Input
                            id="max-concurrency"
                            type="number"
                            placeholder="Custom"
                            value={maxConcurrency}
                            onChange={(e) => onMaxConcurrencyChange(e.target.value)}
                            min={1}
                            max={effectiveLimit}
                            className="h-8 w-20 rounded-lg border-border bg-background text-xs tabular-nums"
                        />
                    </div>
                </div>
                {fromNumbersCount > 0 &&
                    (maxConcurrency ? parseInt(maxConcurrency, 10) : effectiveLimit) > fromNumbersCount && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400">
                        Running {maxConcurrency ? parseInt(maxConcurrency, 10) : effectiveLimit} concurrent calls across{' '}
                        {fromNumbersCount} phone number(s) — calls will share caller IDs, which may trigger carrier
                        spam/rate limits. Add more in{' '}
                        <Link href="/telephony-configurations" className="underline font-medium">
                            Phone Settings
                        </Link>{' '}
                        for 1-to-1 caller IDs.
                    </p>
                )}
                {fromNumbersCount === 0 && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400 font-medium">
                        No phone numbers configured. Add numbers in{' '}
                        <Link href="/telephony-configurations" className="underline">
                            Phone Settings
                        </Link>{' '}
                        before launching.
                    </p>
                )}
            </div>

            {/* 2. Automatic Retries */}
            <div className="py-5 space-y-4">
                <div className="flex items-center justify-between gap-4">
                    <div className="space-y-0.5">
                        <Label htmlFor="retry-enabled" className="text-xs font-medium text-foreground">
                            Automatic Retries
                        </Label>
                        <p className="text-xs text-muted-foreground">
                            Call back automatically when a customer doesn&apos;t pick up.
                        </p>
                    </div>
                    <Switch
                        id="retry-enabled"
                        checked={retryEnabled}
                        onCheckedChange={onRetryEnabledChange}
                    />
                </div>

                {retryEnabled && (
                    <div className="space-y-4">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div className="space-y-2">
                                <span className="text-[11px] font-medium text-muted-foreground block">
                                    Max Attempts
                                </span>
                                <div className="flex items-center gap-1.5">
                                    {['1', '2', '3', '5'].map((val) => (
                                        <button
                                            key={val}
                                            type="button"
                                            onClick={() => onMaxRetriesChange(val)}
                                            className={`flex-1 py-1.5 rounded-lg border text-xs font-medium tabular-nums transition-colors cursor-pointer ${
                                                maxRetries === val
                                                    ? 'border-orange-500/40 bg-orange-500/10 text-orange-600 dark:text-orange-400'
                                                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                                            }`}
                                        >
                                            {val}x
                                        </button>
                                    ))}
                                    <Input
                                        id="max-retries"
                                        type="number"
                                        placeholder="Custom"
                                        value={['1', '2', '3', '5'].includes(maxRetries) ? '' : maxRetries}
                                        onChange={(e) => onMaxRetriesChange(e.target.value)}
                                        min={0}
                                        max={10}
                                        className="h-8 w-16 rounded-lg border-border bg-background text-xs tabular-nums"
                                    />
                                </div>
                            </div>

                            <div className="space-y-2">
                                <span className="text-[11px] font-medium text-muted-foreground block">
                                    Wait Before Retry
                                </span>
                                <div className="flex flex-wrap items-center gap-1.5">
                                    {[
                                        { label: '2m', sec: '120' },
                                        { label: '5m', sec: '300' },
                                        { label: '15m', sec: '900' },
                                        { label: '30m', sec: '1800' },
                                        { label: '1h', sec: '3600' },
                                    ].map((preset) => (
                                        <button
                                            key={preset.sec}
                                            type="button"
                                            onClick={() => onRetryDelaySecondsChange(preset.sec)}
                                            className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium tabular-nums transition-colors cursor-pointer ${
                                                retryDelaySeconds === preset.sec
                                                    ? 'border-orange-500/40 bg-orange-500/10 text-orange-600 dark:text-orange-400'
                                                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                                            }`}
                                        >
                                            {preset.label}
                                        </button>
                                    ))}
                                    <Input
                                        id="retry-delay"
                                        type="number"
                                        placeholder="Sec"
                                        value={['120', '300', '900', '1800', '3600'].includes(retryDelaySeconds) ? '' : retryDelaySeconds}
                                        onChange={(e) => onRetryDelaySecondsChange(e.target.value)}
                                        min={30}
                                        max={3600}
                                        className="h-8 w-16 rounded-lg border-border bg-background text-xs tabular-nums"
                                    />
                                </div>
                            </div>
                        </div>

                        <div className="space-y-2">
                            <span className="text-[11px] font-medium text-muted-foreground block">
                                Retry when call ends as
                            </span>
                            <div className="flex flex-wrap gap-2">
                                {[
                                    { label: 'Busy Signal', checked: retryOnBusy, onChange: onRetryOnBusyChange },
                                    { label: 'No Answer', checked: retryOnNoAnswer, onChange: onRetryOnNoAnswerChange },
                                    { label: 'Voicemail', checked: retryOnVoicemail, onChange: onRetryOnVoicemailChange },
                                ].map((item) => (
                                    <button
                                        key={item.label}
                                        type="button"
                                        onClick={() => item.onChange(!item.checked)}
                                        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                                            item.checked
                                                ? 'border-orange-500/40 bg-orange-500/10 text-orange-600 dark:text-orange-400'
                                                : 'border-border bg-background text-muted-foreground hover:text-foreground'
                                        }`}
                                    >
                                        <span
                                            className={`h-1.5 w-1.5 rounded-full ${
                                                item.checked ? 'bg-orange-500' : 'bg-muted-foreground/40'
                                            }`}
                                        />
                                        {item.label}
                                    </button>
                                ))}
                            </div>
                            <p className="text-[11px] text-muted-foreground">
                                Note: If the agent leaves a custom voicemail message, that contact will not be retried as a voicemail.
                            </p>
                        </div>
                    </div>
                )}
            </div>

            {/* 3. Calling Hours */}
            <div className="py-5 space-y-4">
                <div className="flex items-center justify-between gap-4">
                    <div className="space-y-0.5">
                        <Label htmlFor="schedule-enabled" className="text-xs font-medium text-foreground">
                            Calling Hours
                        </Label>
                        <p className="text-xs text-muted-foreground">
                            Only place calls during specific days and hours.
                        </p>
                    </div>
                    <Switch
                        id="schedule-enabled"
                        checked={scheduleEnabled}
                        onCheckedChange={onScheduleEnabledChange}
                    />
                </div>

                {scheduleEnabled && (
                    <div className="space-y-4">
                        <div className="space-y-1.5">
                            <Label className="text-[11px] font-medium text-muted-foreground">Timezone</Label>
                            <TimezoneSelect
                                instanceId={timezoneSelectId}
                                value={scheduleTimezone}
                                onChange={onScheduleTimezoneChange}
                                styles={timezoneSelectStyles}
                            />
                        </div>

                        <div className="space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <Label className="text-[11px] font-medium text-muted-foreground">Weekly Schedule</Label>
                                <div className="flex items-center gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() =>
                                            onTimeSlotsChange(
                                                [0, 1, 2, 3, 4].map((d) => ({
                                                    day_of_week: d,
                                                    start_time: '09:00',
                                                    end_time: '17:00',
                                                }))
                                            )
                                        }
                                        className="rounded-md border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                                    >
                                        Weekdays 9–5
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            onTimeSlotsChange(
                                                [0, 1, 2, 3, 4, 5].map((d) => ({
                                                    day_of_week: d,
                                                    start_time: '09:00',
                                                    end_time: '18:00',
                                                }))
                                            )
                                        }
                                        className="rounded-md border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                                    >
                                        Mon–Sat 9–6
                                    </button>
                                </div>
                            </div>

                            <div className="rounded-lg border border-border bg-background divide-y divide-border overflow-hidden">
                                {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(
                                    (dayName, dayIdx) => {
                                        const daySlots = timeSlots
                                            .map((s, idx) => ({ ...s, _idx: idx }))
                                            .filter((s) => s.day_of_week === dayIdx);
                                        const isDayEnabled = daySlots.length > 0;

                                        return (
                                            <div
                                                key={dayIdx}
                                                className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-2.5 transition-colors ${
                                                    isDayEnabled ? 'bg-background' : 'bg-muted/20'
                                                }`}
                                            >
                                                <div className="flex items-center gap-3 min-w-[130px]">
                                                    <Switch
                                                        checked={isDayEnabled}
                                                        onCheckedChange={(checked) => {
                                                            if (checked) {
                                                                onTimeSlotsChange([
                                                                    ...timeSlots,
                                                                    { day_of_week: dayIdx, start_time: '09:00', end_time: '17:00' },
                                                                ]);
                                                            } else {
                                                                onTimeSlotsChange(
                                                                    timeSlots.filter((s) => s.day_of_week !== dayIdx)
                                                                );
                                                            }
                                                        }}
                                                    />
                                                    <span
                                                        className={`text-xs font-medium ${
                                                            isDayEnabled ? 'text-foreground' : 'text-muted-foreground'
                                                        }`}
                                                    >
                                                        {dayName}
                                                    </span>
                                                </div>

                                                {isDayEnabled ? (
                                                    <div className="flex flex-col gap-2">
                                                        {daySlots.map((slot, slotPos) => {
                                                            const startOptions = TIME_OPTIONS.some((t) => t.value === slot.start_time)
                                                                ? TIME_OPTIONS
                                                                : [{ value: slot.start_time, label: formatTimeOptionLabel(slot.start_time) }, ...TIME_OPTIONS];
                                                            const endOptions = TIME_OPTIONS.some((t) => t.value === slot.end_time)
                                                                ? TIME_OPTIONS
                                                                : [{ value: slot.end_time, label: formatTimeOptionLabel(slot.end_time) }, ...TIME_OPTIONS];

                                                            return (
                                                                <div key={slot._idx} className="flex items-center gap-1.5">
                                                                    <Select
                                                                        value={slot.start_time}
                                                                        onValueChange={(val) => {
                                                                            const updated = [...timeSlots];
                                                                            updated[slot._idx] = {
                                                                                ...updated[slot._idx],
                                                                                start_time: val,
                                                                            };
                                                                            onTimeSlotsChange(updated);
                                                                        }}
                                                                    >
                                                                        <SelectTrigger className="w-[108px] h-8 rounded-md text-xs bg-muted/25 border-border tabular-nums">
                                                                            <SelectValue />
                                                                        </SelectTrigger>
                                                                        <SelectContent className="max-h-60">
                                                                            {startOptions.map((opt) => (
                                                                                <SelectItem key={opt.value} value={opt.value} className="text-xs tabular-nums">
                                                                                    {opt.label}
                                                                                </SelectItem>
                                                                            ))}
                                                                        </SelectContent>
                                                                    </Select>
                                                                    <span className="text-xs text-muted-foreground px-0.5">–</span>
                                                                    <Select
                                                                        value={slot.end_time}
                                                                        onValueChange={(val) => {
                                                                            const updated = [...timeSlots];
                                                                            updated[slot._idx] = {
                                                                                ...updated[slot._idx],
                                                                                end_time: val,
                                                                            };
                                                                            onTimeSlotsChange(updated);
                                                                        }}
                                                                    >
                                                                        <SelectTrigger className="w-[108px] h-8 rounded-md text-xs bg-muted/25 border-border tabular-nums">
                                                                            <SelectValue />
                                                                        </SelectTrigger>
                                                                        <SelectContent className="max-h-60">
                                                                            {endOptions.map((opt) => (
                                                                                <SelectItem key={opt.value} value={opt.value} className="text-xs tabular-nums">
                                                                                    {opt.label}
                                                                                </SelectItem>
                                                                            ))}
                                                                        </SelectContent>
                                                                    </Select>
                                                                    {slotPos === 0 ? (
                                                                        <div className="flex items-center">
                                                                            <button
                                                                                type="button"
                                                                                title="Add another window for this day"
                                                                                onClick={() =>
                                                                                    onTimeSlotsChange([
                                                                                        ...timeSlots,
                                                                                        { day_of_week: dayIdx, start_time: '18:00', end_time: '20:00' },
                                                                                    ])
                                                                                }
                                                                                className="h-8 w-8 inline-flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                                                                            >
                                                                                <Plus className="h-3.5 w-3.5" />
                                                                            </button>
                                                                            <button
                                                                                type="button"
                                                                                title="Apply these hours to all active days"
                                                                                onClick={() => {
                                                                                    const activeDays = Array.from(new Set(timeSlots.map((s) => s.day_of_week)));
                                                                                    onTimeSlotsChange(
                                                                                        activeDays.map((d) => ({
                                                                                            day_of_week: d,
                                                                                            start_time: slot.start_time,
                                                                                            end_time: slot.end_time,
                                                                                        }))
                                                                                    );
                                                                                }}
                                                                                className="h-8 w-8 inline-flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                                                                            >
                                                                                <Copy className="h-3.5 w-3.5" />
                                                                            </button>
                                                                        </div>
                                                                    ) : (
                                                                        <button
                                                                            type="button"
                                                                            title="Remove window"
                                                                            onClick={() =>
                                                                                onTimeSlotsChange(
                                                                                    timeSlots.filter((_, i) => i !== slot._idx)
                                                                                )
                                                                            }
                                                                            className="h-8 w-8 inline-flex items-center justify-center rounded-md text-muted-foreground hover:text-rose-600 hover:bg-rose-500/10 transition-colors cursor-pointer"
                                                                        >
                                                                            <X className="h-3.5 w-3.5" />
                                                                        </button>
                                                                    )}
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                ) : (
                                                    <span className="text-xs text-muted-foreground">Unavailable</span>
                                                )}
                                            </div>
                                        );
                                    }
                                )}
                            </div>
                        </div>
                    </div>
                )}
            </div>

            {/* 4. Safety Auto-Pause */}
            <div className="pt-5 space-y-4">
                <div className="flex items-center justify-between gap-4">
                    <div className="space-y-0.5">
                        <Label htmlFor="circuit-breaker-enabled" className="text-xs font-medium text-foreground">
                            Safety Auto-Pause
                        </Label>
                        <p className="text-xs text-muted-foreground">
                            Automatically pause the campaign if too many calls fail in a row.
                        </p>
                    </div>
                    <Switch
                        id="circuit-breaker-enabled"
                        checked={circuitBreakerEnabled}
                        onCheckedChange={onCircuitBreakerEnabledChange}
                    />
                </div>

                {circuitBreakerEnabled && (
                    <div className="space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                            <div className="space-y-2">
                                <span className="text-[11px] font-medium text-muted-foreground block">
                                    Failure Rate Limit
                                </span>
                                <div className="flex items-center gap-1.5">
                                    {['25', '50', '75'].map((pct) => (
                                        <button
                                            key={pct}
                                            type="button"
                                            onClick={() => onCircuitBreakerFailureThresholdChange(pct)}
                                            className={`flex-1 py-1.5 rounded-lg border text-xs font-medium tabular-nums transition-colors cursor-pointer ${
                                                circuitBreakerFailureThreshold === pct
                                                    ? 'border-orange-500/40 bg-orange-500/10 text-orange-600 dark:text-orange-400'
                                                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                                            }`}
                                        >
                                            {pct}%
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <div className="space-y-2">
                                <span className="text-[11px] font-medium text-muted-foreground block">
                                    Time Window
                                </span>
                                <div className="flex items-center gap-1.5">
                                    {[
                                        { label: '1m', sec: '60' },
                                        { label: '2m', sec: '120' },
                                        { label: '5m', sec: '300' },
                                    ].map((w) => (
                                        <button
                                            key={w.sec}
                                            type="button"
                                            onClick={() => onCircuitBreakerWindowSecondsChange(w.sec)}
                                            className={`flex-1 py-1.5 rounded-lg border text-xs font-medium tabular-nums transition-colors cursor-pointer ${
                                                circuitBreakerWindowSeconds === w.sec
                                                    ? 'border-orange-500/40 bg-orange-500/10 text-orange-600 dark:text-orange-400'
                                                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                                            }`}
                                        >
                                            {w.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <div className="space-y-2">
                                <Label htmlFor="cb-min-calls" className="text-[11px] font-medium text-muted-foreground block">
                                    After at least (calls)
                                </Label>
                                <Input
                                    id="cb-min-calls"
                                    type="number"
                                    value={circuitBreakerMinCalls}
                                    onChange={(e) => onCircuitBreakerMinCallsChange(e.target.value)}
                                    min={1}
                                    max={100}
                                    className="h-8 rounded-lg border-border bg-background text-xs tabular-nums"
                                />
                            </div>
                        </div>
                        <p className="text-[11px] text-muted-foreground bg-muted/30 rounded-md px-3 py-2 border border-border/60">
                            Pauses automatically if more than{' '}
                            <span className="font-medium text-foreground">{circuitBreakerFailureThreshold || '50'}%</span> of calls fail within{' '}
                            <span className="font-medium text-foreground">
                                {Math.round((parseInt(circuitBreakerWindowSeconds, 10) || 120) / 60)} min
                            </span>{' '}
                            (once at least <span className="font-medium text-foreground">{circuitBreakerMinCalls || '5'}</span> calls are placed).
                        </p>
                    </div>
                )}
            </div>
        </div>
    );
}
