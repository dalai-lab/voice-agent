import { X } from "lucide-react";
import { useEffect, useState } from "react";

import { Input } from "@/components/ui/input";
import { TextValue } from "@/types/filters";

interface TextFilterProps {
  value: TextValue;
  onChange: (value: TextValue) => void;
  error?: string;
  placeholder?: string;
  maxLength?: number;
}

export const TextFilter: React.FC<TextFilterProps> = ({
  value,
  onChange,
  error,
  placeholder = "Enter text",
  maxLength,
}) => {
  const [localValue, setLocalValue] = useState(value.value || "");

  useEffect(() => {
    setLocalValue(value.value || "");
  }, [value.value]);

  return (
    <div className="space-y-2">
      <div className="relative">
        <Input
          type="text"
          value={localValue}
          onChange={(e) => {
            setLocalValue(e.target.value);
            onChange({ value: e.target.value });
          }}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          placeholder={placeholder}
          maxLength={maxLength}
          className={`h-8 text-xs bg-background pr-7 ${error ? "border-rose-500" : ""}`}
        />
        {localValue && (
          <button
            type="button"
            onClick={() => {
              setLocalValue("");
              onChange({ value: "" });
            }}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {error && <p className="text-[11px] text-rose-500 font-medium">{error}</p>}
    </div>
  );
};
