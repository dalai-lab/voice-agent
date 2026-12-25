// Configuration specific to each attribute type
export interface AttributeConfig {
  // For dateRange
  maxRangeDays?: number;
  datePresets?: string[]; // e.g., ["today", "last7days", "last30days"]

  // For multiSelect
  options?: string[]; // Available options to select from
  searchable?: boolean;
  maxSelections?: number;
  showSelectAll?: boolean; // Show select all/none buttons

  // For numberRange
  min?: number;
  max?: number;
  step?: number;
  unit?: string; // e.g., "seconds", "tokens"
  numberPresets?: { label: string; min: number; max: number }[];

  // For number (single value)
  placeholder?: string;
  numberSelectLabel?: string;
  numberSelectOptions?: NumberFilterOption[];
  numberSelectOptionsLoading?: boolean;

  // For radio
  radioOptions?: { label: string; value: string }[];
  defaultValue?: string;

  // For text
  maxLength?: number;
}

export interface FilterAttribute {
  id: string;
  type: "dateRange" | "multiSelect" | "numberRange" | "number" | "numberSelect" | "radio" | "tags" | "text";
  label: string;
  field?: string; // Database field to filter on (optional, backend will resolve)
  config: AttributeConfig;
}

export interface NumberFilterOption {
  label: string;
  value: number;
}

// Type-safe value types for each filter attribute
export interface DateRangeValue {
  from: Date | null;
  to: Date | null;
}

export interface MultiSelectValue {
  codes: string[];
}

export interface NumberRangeValue {
  min: number | null;
  max: number | null;
}

export interface RadioValue {
  status?: string;
  mode?: string;
  value?: string;
}

export interface NumberValue {
  value: number | null;
}

export interface TextValue {
  value: string;
}

export type FilterValue =
  | DateRangeValue
  | MultiSelectValue
  | NumberRangeValue
  | NumberValue
  | RadioValue
  | TextValue;

export interface ActiveFilter {
  attribute: FilterAttribute;
  value: FilterValue;
  isValid: boolean;
}

export interface FilterBuilderState {
  availableAttributes: FilterAttribute[];
  activeFilters: ActiveFilter[];
  isExecuting: boolean;
}

// Filter templates/presets
export interface FilterTemplate {
  id: string;
  name: string;
  description: string;
  filters: {
    attributeId: string;
    value: FilterValue;
  }[];
}

// Import the workflow filter attributes from the shared lib (used as default)
import { workflowFilterAttributes } from "@/lib/filterAttributes";

// Re-export as availableAttributes for backward compatibility
export const availableAttributes: FilterAttribute[] = workflowFilterAttributes;

// Filter templates
export const filterTemplates: FilterTemplate[] = [
  {
    id: "calls-completed",
    name: "Calls Completed",
    description: "Completed or transferred conversations",
    filters: [
      {
        attributeId: "dispositionCode",
        value: {
          codes: ["completed", "transferred"],
        } as MultiSelectValue,
      },
    ],
  },
  {
    id: "meaningful-calls",
    name: "Meaningful Conversations (1m+)",
    description: "Calls lasting 1 minute or longer",
    filters: [
      {
        attributeId: "duration",
        value: {
          min: 60,
          max: 86400,
        } as NumberRangeValue,
      },
    ],
  },
  {
    id: "quick-hangups",
    name: "Quick Hangups (< 15s)",
    description: "Short calls or immediate hangups under 15 seconds",
    filters: [
      {
        attributeId: "duration",
        value: {
          min: 0,
          max: 15,
        } as NumberRangeValue,
      },
    ],
  },
  {
    id: "unreached-leads",
    name: "Unreached (Busy / No Answer / Voicemail)",
    description: "Leads to follow up or redial",
    filters: [
      {
        attributeId: "dispositionCode",
        value: {
          codes: ["busy", "no_answer", "voicemail"],
        } as MultiSelectValue,
      },
    ],
  },
  {
    id: "failed-errors",
    name: "Errors & Failed Calls",
    description: "Failed calls or connection errors",
    filters: [
      {
        attributeId: "dispositionCode",
        value: {
          codes: ["failed", "system_connect_error"],
        } as MultiSelectValue,
      },
    ],
  },
  {
    id: "transferred-calls",
    name: "Transferred to Human",
    description: "Calls handed off to a live agent",
    filters: [
      {
        attributeId: "dispositionCode",
        value: {
          codes: ["transferred"],
        } as MultiSelectValue,
      },
    ],
  },
  {
    id: "high-cost-calls",
    name: "High-Cost Calls (₹50+)",
    description: "Calls costing ₹50 or more",
    filters: [
      {
        attributeId: "costRange",
        value: {
          min: 50,
          max: 50000,
        } as NumberRangeValue,
      },
    ],
  },
  {
    id: "todays-calls",
    name: "Today's Calls",
    description: "All calls from today",
    filters: [
      {
        attributeId: "dateRange",
        value: {
          from: new Date(new Date().setHours(0, 0, 0, 0)),
          to: new Date(),
        } as DateRangeValue,
      },
    ],
  },
];
