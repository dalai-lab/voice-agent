import { X } from "lucide-react";
import { useState } from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MultiSelectValue } from "@/types/filters";

interface TagInputFilterProps {
  value: MultiSelectValue;
  onChange: (value: MultiSelectValue) => void;
  error?: string;
  placeholder?: string;
}

export const TagInputFilter: React.FC<TagInputFilterProps> = ({
  value,
  onChange,
  error,
  placeholder = "Type a tag & press Enter...",
}) => {
  const [draft, setDraft] = useState("");

  const addTags = (raw: string) => {
    const incoming = raw
      .split(/[,\n]/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (incoming.length === 0) return;
    onChange({ codes: Array.from(new Set([...value.codes, ...incoming])) });
    setDraft("");
  };

  const removeTag = (tag: string) => {
    onChange({ codes: value.codes.filter((t) => t !== tag) });
  };

  return (
    <div className="space-y-2">
      <Label className="text-xs font-medium text-foreground">Tags</Label>
      <Input
        value={draft}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            addTags(draft);
          }
        }}
        onBlur={() => addTags(draft)}
        className="h-8 text-xs bg-background"
      />
      {value.codes.length > 0 && (
        <div className="flex flex-wrap gap-1 pt-0.5">
          {value.codes.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-foreground"
            >
              {tag}
              <button
                type="button"
                onClick={() => removeTag(tag)}
                className="text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      {error && <p className="text-[11px] text-rose-500 font-medium">{error}</p>}
    </div>
  );
};
