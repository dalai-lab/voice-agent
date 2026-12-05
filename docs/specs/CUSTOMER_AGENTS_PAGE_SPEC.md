# Production Specification: Customer-Only Voice Agents & Read-Only Architecture Page

**Target Projects:**
- `/Users/arnav/Internship/voice-agent/ui` (Next.js App Router: `/agents`, `/agents/[id]`, `AppSidebar.tsx`, `AppLayout.tsx`)
- `/Users/arnav/Internship/voice-agent/api` (FastAPI read-only sanitized endpoint so prompts, API keys, and webhook URLs never leak to customer browsers)

**Status:** Proposed for Production Implementation  
**Audience:** Non-admin Talkar customers (`!isAdmin` / `isTalkarCustomer`)  
**Admin Compatibility:** Admins (`isAdminBypass`) retain full access to `/workflow` and `/workflow/[id]` untouched.

---

## 1. Security & Data-Sanitization Principle (Zero Leakage)

In a managed SaaS platform, **do not** rely on hiding fields only in React — raw system prompts, `model_overrides` (LLM/STT/TTS providers like Sarvam/Smallest/Deepgram), API keys, and webhook URLs must **never** be sent to non-admin customer browsers on `/agents` or `/agents/[id]`.

### Backend Sanitized Endpoint (`voice-agent/api/routes/workflow.py`)
Add `GET /api/v1/workflow/{workflow_id}/customer-overview` (authenticated via `get_user`, scoped to `user.selected_organization_id`):
- **Returns ONLY safe, customer-facing fields:**
  - `id`, `name`, `status`, `created_at`
  - `phone_numbers`: assigned inbound/outbound numbers (if any)
  - `metrics`: `{ total_calls, completed_calls, total_minutes, last_call_at }`
  - `nodes`: `[ { id, type, label, category } ]` — **strictly** node `id`, `type` (`startCall`, `agentNode`, `endCall`), and display `name` (`label`). **Omit** `prompt`, `greeting` system instructions, `extraction_prompt`, `model_overrides`, `api_key`, and `tool_uuids` URLs.
  - `edges`: `[ { id, source, target, label } ]` — transition labels only (`"Book Test Drive"`, `"Service Booking"`, etc.).
  - `capabilities`: human-readable action labels derived from attached tools (e.g. `"WhatsApp Confirmations"`, `"Test Drive & Appointment Booking"`, `"Support Ticket Logging"`, `"Knowledge Base"`), with **zero** raw tool names, webhook URLs, or credentials.

---

## 2. Routing & Navigation (`AppSidebar.tsx` & `AppLayout.tsx`)

1. **`AppSidebar.tsx`:**
   - For `!isAdmin` (`isTalkarCustomer`), show **Voice Agents** in the main navigation pointing to **`/agents`** (currently hidden or pointing to `/workflow` which is blocked).
   - For `isAdmin`, keep **Voice Agents** pointing to `/workflow` as today.
2. **`AppLayout.tsx` (`TalkarRouteGuard`):**
   - Allow `/agents` and `/agents/\d+` in `isTalkarPathAllowed` and exempt them from `isDirectBlocked`.
   - Keep `/workflow` and `/workflow/\d+` strictly blocked for non-admins (redirecting to `/overview`), while keeping `/workflow/\d+/run/\d+` allowed for Call Details.

---

## 3. UI Design Specification (B2B SaaS, Zero Tech Jargon)

Design standard: **Stripe / Linear / Retell** — clean `bg-background` / `bg-card` / `border-border`, `tabular-nums`, dark & light mode parity, **zero** `animate-pulse`, **zero** provider names (`Sarvam`, `Smallest`, `Deepgram`, `OpenAI`), **zero** raw prompts or JSON.

### 3.1 Agents List Page (`/agents`)
- **Header:** `Voice Agents` + count badge + subtle subtitle (*"Active voice agents and call performance for your workspace"*). No Create/Delete/Import buttons.
- **Agent Cards / List:**
  - Agent Name + Status indicator (`● Active` / `● Draft`)
  - Assigned Phone Number(s) (or `Web & Telephony`)
  - `Total Calls` · `Total Minutes` · `Last Active` (`tabular-nums`)
  - Action: `View Agent →` (navigates to `/agents/[id]`) and quick link `Call History` (navigates to `/runs` filtered or `/agents/[id]#history`).
- **Empty State:** Clean card explaining *"Your voice agent is being configured by the Talkar team"* if no active workflows exist yet.

### 3.2 Agent Detail Page (`/agents/[id]`)
1. **Top Header:**
   - Breadcrumb: `← Back` · `Voice Agents / {Agent Name}` + `● Active` dot.
   - Right CTA: `Request Update` button (opens a simple modal submitting a change request to your n8n/support webhook — never `Customize Agent`).
2. **Overview & Metrics Strip (Unified `divide-x` Bar):**
   - `Phone Number` · `Total Calls` · `Total Minutes` · `Last Call` (`tabular-nums`).
3. **Capabilities Strip (What This Agent Does):**
   - Clean neutral tags with icons (e.g., *WhatsApp Confirmations*, *Appointment Booking*, *Knowledge Base*, *Support Escalation*).
4. **Read-Only Conversation Flow (Nodes & Paths Only):**
   - Clean, modern **node-graph / step-flow view** (horizontal/vertical connected SaaS cards with crisp `1px` borders and directional arrows — **not** the draggable ReactFlow editor):
     - **Start Node** (`startCall`): subtle emerald dot + stage name (e.g., *Greeting & Intent*).
     - **Conversation Stages** (`agentNode`): clean cards showing node `label` and outgoing transition pills (`→ Book Test Drive`, `→ Service Slot`).
     - **End Node** (`endCall`): subtle slate dot + *Wrap Up & Summary*.
   - **Zero** prompts, **zero** editable handles, **zero** model/LLM settings.
5. **Call History for This Agent (Full Embedded Table):**
   - Reuses `<WorkflowRunsTable workflowId={id} isAdmin={false} showFilters={true} ... />` (already redesigned to 6 clean columns with scroll/state preservation) fetching `GET /api/v1/workflow/{id}/runs` (paginated, filterable by `All Calls`, `Completed`, `In Progress`, `Telephony`, `Web Calls`).
   - Clicking any row opens `/workflow/{id}/run/{runId}` (the redesigned Customer Call Details + WhatsApp-style Transcript page), and clicking `← Back` returns cleanly to `/agents/{id}` with scroll preserved.

---

## 4. Edge Cases & Production Readiness

1. **Multi-tenant Isolation:** `GET /api/v1/workflow/{id}/customer-overview` and `GET /api/v1/workflow/{id}/runs` must verify `workflow.organization_id == user.selected_organization_id` (404/403 otherwise).
2. **Large Workflows (15+ Nodes):** Group/wrap nodes cleanly in a responsive topological order (BFS from `startCall`) with `overflow-x-auto` fallback so the flow never breaks on mobile or tablet.
3. **Unpublished / Draft Agents:** If a workflow has no published version yet, show `● Setup in progress` gracefully instead of crashing on empty `nodes`/`edges`.
4. **Backwards Compatibility:**
   - Admins (`isAdmin`) continue using `/workflow` and `/workflow/[id]` unchanged.
   - Existing `/runs` and `/workflow/[id]/run/[runId]` routes remain untouched and work seamlessly from `/agents/[id]`.

---

## 5. Verification Plan

1. **Backend (`pytest`):**
   - Test `GET /api/v1/workflow/{id}/customer-overview` returns `nodes` (`id`, `type`, `label`), `edges`, `capabilities`, and `metrics`, and **asserts** `prompt`, `api_key`, `model_overrides`, and `webhook` URLs are absent from the JSON response.
   - Test cross-org access returns `403`/`404`.
2. **Frontend (`npx tsc --noEmit` + Browser Check):**
   - Verify `/agents` and `/agents/[id]` render cleanly in both **dark** and **light** mode with zero TypeScript errors.
   - Verify non-admin customer sees **Voice Agents** in sidebar → `/agents` → `/agents/[id]` → **Call History for that agent** → `/workflow/[id]/run/[runId]` → `← Back`.
