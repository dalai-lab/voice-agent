"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Script from "next/script";
import { toast } from "sonner";
import {
  AlertCircle,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Bot,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  Loader2,
  Mail,
  MessageSquare,
  PhoneIncoming,
  PhoneOutgoing,
  ShieldAlert,
  Sparkles,
  UploadCloud,
  User,
  Wrench,
  XCircle,
} from "lucide-react";

import { BrandLogo } from "@/components/BrandLogo";
import { SidebarTeamSwitcher } from "@/components/layout/SidebarTeamSwitcher";
import ThemeToggle from "@/components/ThemeSwitcher";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useOrgConfig } from "@/context/OrgConfigContext";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

const TALKAR_API = "/api/talkar";

const SUGGESTED_LANGUAGES = ["English", "Hindi", "Hinglish", "Marathi", "Gujarati", "Tamil", "Telugu"];

export default function OnboardingPage() {
  const router = useRouter();
  const { user, logout } = useAuth();
  const { orgContext } = useOrgConfig();
  const dograhOrgId = orgContext?.organization_id;
  const email = (user as any)?.primaryEmail ?? (user as any)?.email;

  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<string>("pending_approval");
  const [customerData, setCustomerData] = useState<any>(null);
  const [submitting, setSubmitting] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);

  // Form State — preserving all original fields
  const [formData, setFormData] = useState({
    businessName: "",
    industry: "",
    gstNumber: "",
    companySize: "",
    websiteUrl: "",
    pocName: "",
    pocPhone: "",
    pocDesignation: "",
    useCaseType: "both",
    useCaseDescription: "",
    callVolume: "",
    languages: "English, Hindi",
    integrations: "",
    needsApiIntegration: false,
    apiIntegrationDetails: "",
    gstCertificateUrl: "",
    businessRegistrationUrl: "",
  });

  // Step Wizards
  const [activeStep, setActiveStep] = useState(1); // 1..4 for main onboarding
  const [briefStep, setBriefStep] = useState(1);   // 1..2 for 2nd agent brief

  // Upload State
  const [uploadProgress, setUploadProgress] = useState({ gst: 0, reg: 0 });
  const [uploadedFiles, setUploadedFiles] = useState<{ gst: File | null; reg: File | null }>({ gst: null, reg: null });
  const [switchingBillingType, setSwitchingBillingType] = useState(false);
  const [clarificationText, setClarificationText] = useState("");
  const [submittingClarification, setSubmittingClarification] = useState(false);

  const toggleLanguageChip = (lang: string) => {
    const current = formData.languages
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const exists = current.some((item) => item.toLowerCase() === lang.toLowerCase());
    const next = exists
      ? current.filter((item) => item.toLowerCase() !== lang.toLowerCase())
      : [...current, lang];
    setFormData((prev) => ({ ...prev, languages: next.join(", ") }));
    setStepError(null);
  };

  const handleSwitchToIndependent = async () => {
    if (!dograhOrgId) return;
    setSwitchingBillingType(true);
    try {
      const res = await fetch(`${TALKAR_API}/customers/by-org/${dograhOrgId}/billing-account-type`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account_type: "independent" }),
      });
      if (res.ok) {
        setCustomerData((prev: any) => ({
          ...prev,
          is_sub_org: false,
          account_type: "independent",
          billing_org_id: null,
          master_customer_id: null,
        }));
        setStatus("pending_approval");
        setActiveStep(1);
        setStepError(null);
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.detail || "Failed to switch to independent billing.");
      }
    } catch {
      toast.error("Error switching billing account type.");
    } finally {
      setSwitchingBillingType(false);
    }
  };

  const handleSwitchToShared = async () => {
    if (!dograhOrgId) return;
    setSwitchingBillingType(true);
    try {
      const res = await fetch(`${TALKAR_API}/customers/by-org/${dograhOrgId}/billing-account-type`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account_type: "shared" }),
      });
      if (res.ok) {
        const data = await res.json();
        setCustomerData((prev: any) => ({
          ...prev,
          is_sub_org: true,
          account_type: "shared",
          billing_org_id: data.billing_org_id,
          master_customer_id: data.billing_org_id,
        }));
        setStatus("new_agent_brief");
        setBriefStep(1);
        setStepError(null);
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.detail || "Failed to link to shared wallet.");
      }
    } catch {
      toast.error("Error linking to shared billing account.");
    } finally {
      setSwitchingBillingType(false);
    }
  };

  useEffect(() => {
    if (!dograhOrgId && !email) {
      setLoading(false);
      return;
    }

    let cancelled = false;

    async function checkStatus() {
      try {
        let url = `${TALKAR_API}/customers/status?`;
        if (dograhOrgId) url += `dograh_org_id=${dograhOrgId}`;
        else url += `contact_email=${encodeURIComponent(email)}`;

        const res = await fetch(url);
        if (res.ok) {
          const data = await res.json();
          if (cancelled) return;
          setCustomerData(data);

          if (data.is_sub_org && data.status === "pending_approval" && !data.has_onboarding_form) {
            setStatus("new_agent_brief");
          } else {
            setStatus(data.status);
          }

          if (data.onboarding_form) {
            setFormData((prev) => ({ ...prev, ...data.onboarding_form }));
          }

          if (data.status === "active") {
            router.push("/overview");
          } else if (data.status === "pending_deposit" || data.status === "suspended") {
            router.push("/wallet");
          } else if (data.status === "agent_building") {
            if (!data.has_onboarding_form) {
              setStatus("new_agent_brief");
            } else {
              router.push("/overview");
            }
          }

          if (email) {
            fetch(`${TALKAR_API}/customers/existing?contact_email=${encodeURIComponent(email)}`)
              .then((r) => (r.ok ? r.json() : null))
              .then((ex) => {
                if (ex && !cancelled) {
                  setCustomerData((prev: any) => ({
                    ...prev,
                    has_existing_master: true,
                    existing_master: ex,
                    existing_company_name: ex.company_name,
                  }));
                }
              })
              .catch(() => {});
          }
        } else if (res.status === 404 && dograhOrgId && email) {
          const existingRes = await fetch(`${TALKAR_API}/customers/existing?contact_email=${encodeURIComponent(email)}`);
          if (existingRes.ok) {
            const existingData = await existingRes.json();
            if (cancelled) return;
            setCustomerData({
              master_customer_id: existingData.customer_id,
              existing_master: existingData,
              has_existing_master: true,
              existing_company_name: existingData.company_name,
              is_sub_org: true,
            });
            setStatus("new_agent_brief");
          } else if (!cancelled) {
            setStatus("pending_approval");
          }
        } else if (!cancelled) {
          setStatus("pending_approval");
        }
      } catch (err) {
        console.warn("Failed to fetch onboarding status", err);
        if (!cancelled) setStatus("pending_approval");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    checkStatus();
    return () => {
      cancelled = true;
    };
  }, [router, dograhOrgId, email]);

  // Step Validation Handlers
  const validateStep = (step: number) => {
    if (step === 1) {
      if (!formData.businessName.trim() || !formData.industry) {
        setStepError("Please enter your Company Name and select an Industry.");
        return false;
      }
    } else if (step === 2) {
      if (!formData.pocName.trim() || !formData.pocPhone.trim()) {
        setStepError("Please provide your Full Name and Phone Number.");
        return false;
      }
    } else if (step === 3) {
      if (!formData.useCaseDescription.trim() || !formData.callVolume || !formData.languages.trim()) {
        setStepError("Please describe what the agent should do, select expected volume, and list languages.");
        return false;
      }
    }
    setStepError(null);
    return true;
  };

  const handleNextStep = () => {
    if (validateStep(activeStep)) {
      setActiveStep((prev) => Math.min(4, prev + 1));
    }
  };

  const handlePrevStep = () => {
    setStepError(null);
    setActiveStep((prev) => Math.max(1, prev - 1));
  };

  // Submission Handler for Main Application
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (activeStep < 4) {
      handleNextStep();
      return;
    }

    if (!validateStep(1) || !validateStep(2) || !validateStep(3)) return;

    if (formData.needsApiIntegration && !formData.apiIntegrationDetails.trim()) {
      setStepError("Please provide details for your custom CRM or API integration.");
      return;
    }

    setStepError(null);
    setSubmitting(true);
    try {
      const endpoint = customerData?.customer_id
        ? `${TALKAR_API}/customers/${customerData.customer_id}/onboarding`
        : `${TALKAR_API}/customers/by-org/${dograhOrgId}/onboarding`;

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ form: formData, documents: [] }),
      });
      if (res.ok) {
        setCustomerData((prev: any) => ({ ...prev, onboarding_form: formData }));
        setStatus("under_review");
        toast.success("Activation request submitted");
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(`Failed to submit: ${err.detail || res.statusText}`);
      }
    } catch {
      toast.error("Failed to submit application. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  // Submission Handler for 2nd Agent Brief
  const handleSubmitBrief = async (e: React.FormEvent) => {
    e.preventDefault();

    if (briefStep < 2) {
      if (!formData.useCaseDescription.trim() || !formData.callVolume || !formData.languages.trim()) {
        setStepError("Please complete all required agent fields before continuing.");
        return;
      }
      setStepError(null);
      setBriefStep(2);
      return;
    }

    if (!formData.useCaseDescription.trim() || !formData.callVolume || !formData.languages.trim()) {
      setStepError("Please fill in all use case fields so we can configure your agent correctly.");
      return;
    }
    if (formData.needsApiIntegration && !formData.apiIntegrationDetails.trim()) {
      setStepError("Please provide integration details for custom systems.");
      return;
    }

    setStepError(null);
    setSubmitting(true);
    try {
      const endpoint = customerData?.customer_id
        ? `${TALKAR_API}/customers/by-org/${dograhOrgId}/new-agent-brief`
        : `${TALKAR_API}/customers/by-org/${dograhOrgId}/new-agent-request`;

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ form: formData, master_customer_id: customerData?.master_customer_id }),
      });
      if (res.ok) {
        setCustomerData((prev: any) => ({ ...prev, onboarding_form: formData }));
        setStatus("brief_submitted");
        toast.success("Agent brief submitted");
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(`Failed to submit brief: ${err.detail || res.statusText}`);
      }
    } catch {
      toast.error("Failed to submit brief. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  // Payment Handlers
  const handlePaySetupFee = async () => {
    if (!customerData?.setup_fee_order_id || !customerData?.razorpay_key_id) {
      toast.error("Missing payment order details. Please contact support.");
      return;
    }

    if (!(window as any).Razorpay) {
      toast.error("Payment gateway not loaded yet. Please try again in a moment.");
      return;
    }

    const options = {
      key: customerData.razorpay_key_id,
      name: "Talkar Integration Fee",
      description: "One-time custom API integration fee",
      order_id: customerData.setup_fee_order_id,
      handler: function (response: any) {
        (async () => {
          try {
            const res = await fetch(`${TALKAR_API}/billing/confirm-payment`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_order_id: response.razorpay_order_id,
                razorpay_signature: response.razorpay_signature,
              }),
            });
            if (res.ok) {
              window.location.href = "/overview";
            } else {
              const err = await res.json().catch(() => ({}));
              toast.error(`Payment confirmed but setup failed: ${err.detail || "Please contact support."}`);
            }
          } catch {
            toast.error("Payment received but could not reach server. Please refresh the page.");
          }
        })();
      },
      prefill: {
        name: formData.pocName || "Talkar Customer",
        contact: formData.pocPhone || "",
      },
      theme: { color: "#f97316" },
    };

    const rzp = new (window as any).Razorpay(options);
    rzp.open();
  };

  const handleFileSelect = async (type: "gst" | "reg", e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadedFiles((prev) => ({ ...prev, [type]: file }));
    setUploadProgress((prev) => ({ ...prev, [type]: 15 }));

    try {
      const presignedRes = await fetch("/api/upload/presigned-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: file.name,
          fileType: file.type || "application/pdf",
          fileSize: file.size,
          documentType: type,
        }),
      });

      if (!presignedRes.ok) {
        const err = await presignedRes.json().catch(() => ({}));
        throw new Error(err.error || err.detail || "Failed to get presigned upload URL");
      }

      const { uploadUrl, fileUrl } = await presignedRes.json();
      setUploadProgress((prev) => ({ ...prev, [type]: 45 }));

      const uploadRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": file.type || "application/octet-stream",
        },
        body: file,
      });

      if (!uploadRes.ok) {
        throw new Error(`Upload failed with status ${uploadRes.status}`);
      }

      setUploadProgress((prev) => ({ ...prev, [type]: 100 }));

      const cleanUrl = fileUrl || uploadUrl.split("?")[0];
      if (type === "gst") {
        setFormData((prev) => ({ ...prev, gstCertificateUrl: cleanUrl }));
      } else {
        setFormData((prev) => ({ ...prev, businessRegistrationUrl: cleanUrl }));
      }
      toast.success(`${file.name} uploaded`);
    } catch (err: any) {
      console.warn(`Failed to upload ${type} document:`, err);
      toast.error(`Document upload failed: ${err.message || "Please try again."}`);
      setUploadProgress((prev) => ({ ...prev, [type]: 0 }));
      setUploadedFiles((prev) => ({ ...prev, [type]: null }));
    }
  };

  const handleSubmitClarification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clarificationText.trim() && !formData.gstCertificateUrl && !formData.businessRegistrationUrl) {
      setStepError("Please provide a clarification message or upload requested documents.");
      return;
    }

    setStepError(null);
    setSubmittingClarification(true);
    try {
      const updatedForm = {
        ...formData,
        clarification_response: clarificationText.trim(),
        info_requested_reply: clarificationText.trim(),
      };
      const endpoint = dograhOrgId
        ? `${TALKAR_API}/customers/by-org/${dograhOrgId}/onboarding`
        : `${TALKAR_API}/customers/${customerData?.customer_id}/onboarding`;

      const docs = [
        ...(formData.gstCertificateUrl ? [{ type: "gst_certificate", url: formData.gstCertificateUrl }] : []),
        ...(formData.businessRegistrationUrl ? [{ type: "business_registration", url: formData.businessRegistrationUrl }] : []),
      ];

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          form: updatedForm,
          documents: docs,
        }),
      });

      if (res.ok) {
        setCustomerData((prev: any) => ({
          ...prev,
          status: "under_review",
          onboarding_form: updatedForm,
          documents: docs,
        }));
        setStatus("under_review");
        toast.success("Clarification submitted");
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(`Failed to submit clarification: ${err.detail || res.statusText}`);
      }
    } catch {
      toast.error("Failed to submit clarification. Please try again.");
    } finally {
      setSubmittingClarification(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-background text-foreground flex flex-col items-center justify-center gap-4">
        <Loader2 className="h-7 w-7 animate-spin text-orange-500" />
        <p className="text-xs font-medium text-muted-foreground">Loading your Talkar workspace...</p>
      </div>
    );
  }

  const mainSteps = [
    { num: 1, label: "Company Profile", desc: "Business & industry", icon: Building2 },
    { num: 2, label: "Contact Details", desc: "Primary point of contact", icon: User },
    { num: 3, label: "Agent Settings", desc: "Call flow & languages", icon: Bot },
    { num: 4, label: "Integrations & Docs", desc: "APIs & optional docs", icon: Wrench },
  ];

  const selectedLanguageSet = new Set(
    formData.languages
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );

  const isMainWizard = status === "pending_approval" || status === "new" || status === "editing";

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col lg:flex-row font-sans">
      <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="lazyOnload" />

      {/* Left Editorial Rail (Desktop) */}
      <aside className="hidden lg:flex lg:w-[340px] xl:w-[370px] shrink-0 flex-col justify-between border-r border-border bg-muted/25 p-7">
        <div className="space-y-8">
          <div className="flex items-center justify-between">
            <BrandLogo size="md" className="h-6" />
          </div>

          {isMainWizard ? (
            <div className="space-y-6">
              <div className="space-y-1">
                <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  Workspace Setup
                </p>
                <h2 className="text-base font-semibold tracking-tight text-foreground">
                  Configure your voice line
                </h2>
              </div>

              <nav className="relative space-y-1">
                {mainSteps.map((s) => {
                  const isDone = activeStep > s.num;
                  const isCurrent = activeStep === s.num;
                  const canJump = isDone || isCurrent;
                  return (
                    <button
                      key={s.num}
                      type="button"
                      disabled={!canJump}
                      onClick={() => {
                        if (canJump) {
                          setStepError(null);
                          setActiveStep(s.num);
                        }
                      }}
                      className={cn(
                        "w-full text-left rounded-lg px-3 py-2.5 flex items-center gap-3 transition-colors",
                        isCurrent
                          ? "bg-background border border-border shadow-2xs"
                          : isDone
                            ? "hover:bg-background/60 cursor-pointer"
                            : "opacity-50 cursor-not-allowed"
                      )}
                    >
                      <span
                        className={cn(
                          "h-6 w-6 rounded-md text-[11px] font-semibold tabular-nums flex items-center justify-center shrink-0 transition-colors",
                          isCurrent
                            ? "bg-orange-500 text-white"
                            : isDone
                              ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                              : "bg-muted text-muted-foreground"
                        )}
                      >
                        {isDone ? <Check className="h-3.5 w-3.5" /> : `0${s.num}`}
                      </span>
                      <div className="min-w-0">
                        <p className={cn("text-xs font-medium truncate", isCurrent ? "text-foreground" : "text-foreground/80")}>
                          {s.label}
                        </p>
                        <p className="text-[11px] text-muted-foreground truncate">{s.desc}</p>
                      </div>
                    </button>
                  );
                })}
              </nav>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                Talkar Workspace
              </p>
              <h2 className="text-base font-semibold tracking-tight text-foreground">
                {customerData?.organization?.name || formData.businessName || "Your Organization"}
              </h2>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Dedicated AI telephony, real-time call transcripts, and CRM integration managed in one place.
              </p>
            </div>
          )}
        </div>

        {/* What happens next + Support */}
        <div className="space-y-4 pt-6">
          {isMainWizard && (
            <div className="rounded-xl border border-border bg-background p-4 space-y-3">
              <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                What happens next
              </p>
              <div className="space-y-2.5 text-xs">
                <div className="flex items-start gap-2.5">
                  <span className="h-4 w-4 rounded-full bg-muted text-[10px] font-semibold tabular-nums flex items-center justify-center shrink-0 mt-0.5 text-muted-foreground">
                    1
                  </span>
                  <span className="text-foreground/85 leading-snug">
                    Team reviews your details &amp; reserves your phone number
                  </span>
                </div>
                <div className="flex items-start gap-2.5">
                  <span className="h-4 w-4 rounded-full bg-muted text-[10px] font-semibold tabular-nums flex items-center justify-center shrink-0 mt-0.5 text-muted-foreground">
                    2
                  </span>
                  <span className="text-foreground/85 leading-snug">
                    We configure your voice agent &amp; CRM integrations
                  </span>
                </div>
                <div className="flex items-start gap-2.5">
                  <span className="h-4 w-4 rounded-full bg-muted text-[10px] font-semibold tabular-nums flex items-center justify-center shrink-0 mt-0.5 text-muted-foreground">
                    3
                  </span>
                  <span className="text-foreground/85 leading-snug">
                    Test dial your agent &amp; go live (typically 2–4 hours)
                  </span>
                </div>
              </div>
            </div>
          )}

          <p className="text-[11px] text-muted-foreground">
            Need help?{" "}
            <a href="mailto:support@talkar.in" className="text-foreground hover:underline font-medium">
              support@talkar.in
            </a>
          </p>
        </div>
      </aside>

      {/* Right Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Minimal Top Utility Bar */}
        <header className="w-full border-b border-border/70 bg-background/85 backdrop-blur-md sticky top-0 z-30">
          <div className="px-4 sm:px-8 h-14 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="lg:hidden">
                <BrandLogo size="md" className="h-5" />
              </div>
              {isMainWizard && (
                <span className="text-xs text-muted-foreground tabular-nums">
                  Step <strong className="font-medium text-foreground">{activeStep}</strong> of {mainSteps.length}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div className="w-36 sm:w-44">
                <SidebarTeamSwitcher />
              </div>
              <ThemeToggle />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void logout()}
                className="h-8 px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer"
              >
                Sign Out
              </Button>
            </div>
          </div>
        </header>

        {/* Main Content Area */}
        <main className="flex-1 w-full max-w-2xl mx-auto px-4 sm:px-8 py-8 sm:py-12">
          {/* ── 1. MAIN ONBOARDING WIZARD ── */}
          {isMainWizard && (
            <div className="space-y-6">
              {/* Optional Banner to switch to Shared Wallet */}
              {(customerData?.has_existing_master || customerData?.existing_master) && (
                <div className="rounded-xl border border-blue-500/25 bg-blue-500/[0.05] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <p className="text-xs font-medium text-foreground">
                      Independent billing enabled
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Want to share your existing wallet ({customerData?.existing_company_name || "Primary Account"}) instead?
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={switchingBillingType}
                    onClick={handleSwitchToShared}
                    className="h-8 px-3 text-xs font-medium shrink-0 cursor-pointer"
                  >
                    {switchingBillingType ? "Linking..." : "Use Shared Wallet"}
                  </Button>
                </div>
              )}

              {/* Mobile Progress Bar */}
              <div className="lg:hidden space-y-1.5">
                <div className="h-1 w-full rounded-full bg-muted overflow-hidden">
                  <div
                    className="h-full bg-orange-500 rounded-full transition-all duration-300"
                    style={{ width: `${(activeStep / mainSteps.length) * 100}%` }}
                  />
                </div>
                <p className="text-xs font-medium text-foreground">{mainSteps[activeStep - 1]?.label}</p>
              </div>

              <form onSubmit={handleSubmit} className="space-y-7">
                {stepError && (
                  <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 flex items-center gap-2 text-xs text-rose-600 dark:text-rose-400">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{stepError}</span>
                  </div>
                )}

                {/* STEP 1: COMPANY PROFILE */}
                {activeStep === 1 && (
                  <div className="space-y-6 animate-in fade-in-50 duration-200">
                    <div>
                      <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
                        Tell us about your company
                      </h1>
                      <p className="text-xs text-muted-foreground mt-1">
                        We use this to personalize your voice agent and workspace billing.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <Label htmlFor="businessName" className="text-xs font-medium text-foreground">
                          Company Name <span className="text-orange-500">*</span>
                        </Label>
                        <Input
                          id="businessName"
                          required
                          value={formData.businessName}
                          onChange={(e) => {
                            setFormData({ ...formData, businessName: e.target.value });
                            setStepError(null);
                          }}
                          placeholder="Acme Healthcare Pvt Ltd"
                          className="h-10 rounded-lg bg-muted/20 focus:bg-background"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="industry" className="text-xs font-medium text-foreground">
                          Industry <span className="text-orange-500">*</span>
                        </Label>
                        <Select
                          required
                          value={formData.industry}
                          onValueChange={(val) => {
                            setFormData({ ...formData, industry: val });
                            setStepError(null);
                          }}
                        >
                          <SelectTrigger className="w-full h-10 rounded-lg bg-muted/20 focus:bg-background">
                            <SelectValue placeholder="Select industry" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="Healthcare">Healthcare &amp; Biotech</SelectItem>
                            <SelectItem value="Hospitality">Hospitality &amp; Tourism</SelectItem>
                            <SelectItem value="Real Estate">Real Estate</SelectItem>
                            <SelectItem value="Education">Education &amp; E-learning</SelectItem>
                            <SelectItem value="Retail">Retail &amp; E-commerce</SelectItem>
                            <SelectItem value="Finance">Finance</SelectItem>
                            <SelectItem value="Other">Other</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="gstNumber" className="text-xs font-medium text-foreground">
                          Tax ID / GST <span className="text-muted-foreground font-normal">(optional)</span>
                        </Label>
                        <Input
                          id="gstNumber"
                          value={formData.gstNumber}
                          onChange={(e) => setFormData({ ...formData, gstNumber: e.target.value })}
                          placeholder="27AAAAA0000A1Z5"
                          className="h-10 rounded-lg bg-muted/20 focus:bg-background"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="websiteUrl" className="text-xs font-medium text-foreground">
                          Website <span className="text-muted-foreground font-normal">(optional)</span>
                        </Label>
                        <Input
                          id="websiteUrl"
                          type="url"
                          placeholder="https://company.com"
                          value={formData.websiteUrl}
                          onChange={(e) => setFormData({ ...formData, websiteUrl: e.target.value })}
                          className="h-10 rounded-lg bg-muted/20 focus:bg-background"
                        />
                      </div>

                      <div className="space-y-1.5 sm:col-span-2">
                        <Label className="text-xs font-medium text-foreground">
                          Team Size <span className="text-muted-foreground font-normal">(optional)</span>
                        </Label>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          {[
                            { value: "1-10", label: "1–10" },
                            { value: "11-50", label: "11–50" },
                            { value: "51-200", label: "51–200" },
                            { value: "200+", label: "200+" },
                          ].map((opt) => {
                            const selected = formData.companySize === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() => setFormData({ ...formData, companySize: selected ? "" : opt.value })}
                                className={cn(
                                  "h-9 rounded-lg border text-xs font-medium transition-colors cursor-pointer",
                                  selected
                                    ? "border-orange-500 bg-orange-500/10 text-orange-600 dark:text-orange-400"
                                    : "border-border bg-muted/20 text-muted-foreground hover:text-foreground hover:bg-muted/40"
                                )}
                              >
                                {opt.label} people
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* STEP 2: CONTACT DETAILS */}
                {activeStep === 2 && (
                  <div className="space-y-6 animate-in fade-in-50 duration-200">
                    <div>
                      <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
                        Who should we coordinate with?
                      </h1>
                      <p className="text-xs text-muted-foreground mt-1">
                        We&apos;ll send your dedicated line credentials and test-call details here.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <Label htmlFor="pocName" className="text-xs font-medium text-foreground">
                          Full Name <span className="text-orange-500">*</span>
                        </Label>
                        <Input
                          id="pocName"
                          required
                          value={formData.pocName}
                          onChange={(e) => {
                            setFormData({ ...formData, pocName: e.target.value });
                            setStepError(null);
                          }}
                          placeholder="Alex Johnson"
                          className="h-10 rounded-lg bg-muted/20 focus:bg-background"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="pocPhone" className="text-xs font-medium text-foreground">
                          Phone Number <span className="text-orange-500">*</span>
                        </Label>
                        <Input
                          id="pocPhone"
                          type="tel"
                          required
                          value={formData.pocPhone}
                          onChange={(e) => {
                            setFormData({ ...formData, pocPhone: e.target.value });
                            setStepError(null);
                          }}
                          placeholder="+91 98765 43210"
                          className="h-10 rounded-lg bg-muted/20 focus:bg-background"
                        />
                      </div>

                      <div className="space-y-1.5 sm:col-span-2">
                        <Label htmlFor="pocDesignation" className="text-xs font-medium text-foreground">
                          Role / Job Title <span className="text-muted-foreground font-normal">(optional)</span>
                        </Label>
                        <Input
                          id="pocDesignation"
                          placeholder="Founder, Operations Head"
                          value={formData.pocDesignation}
                          onChange={(e) => setFormData({ ...formData, pocDesignation: e.target.value })}
                          className="h-10 rounded-lg bg-muted/20 focus:bg-background"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* STEP 3: AGENT SETTINGS */}
                {activeStep === 3 && (
                  <div className="space-y-6 animate-in fade-in-50 duration-200">
                    <div>
                      <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
                        How will your voice agent operate?
                      </h1>
                      <p className="text-xs text-muted-foreground mt-1">
                        Choose call direction, volume, and the languages your callers speak.
                      </p>
                    </div>

                    <div className="space-y-2">
                      <Label className="text-xs font-medium text-foreground">
                        Call Type <span className="text-orange-500">*</span>
                      </Label>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        {[
                          { value: "inbound", label: "Inbound", sub: "Answer customer calls", icon: PhoneIncoming },
                          { value: "outbound", label: "Outbound", sub: "Run outreach calls", icon: PhoneOutgoing },
                          { value: "both", label: "Both", sub: "Inbound & outbound", icon: ArrowLeftRight },
                        ].map((opt) => {
                          const Icon = opt.icon;
                          const selected = formData.useCaseType === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => setFormData({ ...formData, useCaseType: opt.value })}
                              className={cn(
                                "text-left rounded-xl border p-3 flex items-start gap-2.5 transition-all cursor-pointer",
                                selected
                                  ? "border-orange-500 bg-orange-500/10"
                                  : "border-border bg-muted/15 hover:bg-muted/35"
                              )}
                            >
                              <Icon className={cn("h-4 w-4 mt-0.5 shrink-0", selected ? "text-orange-500" : "text-muted-foreground")} />
                              <div>
                                <p className="text-xs font-semibold text-foreground">{opt.label}</p>
                                <p className="text-[11px] text-muted-foreground">{opt.sub}</p>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="useCaseDescription" className="text-xs font-medium text-foreground">
                        Agent Goal &amp; Flow <span className="text-orange-500">*</span>
                      </Label>
                      <Textarea
                        id="useCaseDescription"
                        placeholder="e.g. Answer incoming patient calls, collect name & preferred slot, and book an appointment."
                        value={formData.useCaseDescription}
                        onChange={(e) => {
                          setFormData({ ...formData, useCaseDescription: e.target.value });
                          setStepError(null);
                        }}
                        rows={4}
                        className="rounded-lg bg-muted/20 focus:bg-background resize-none leading-relaxed"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <Label htmlFor="callVolume" className="text-xs font-medium text-foreground">
                          Expected Calls / Month <span className="text-orange-500">*</span>
                        </Label>
                        <Select
                          value={formData.callVolume}
                          onValueChange={(val) => {
                            setFormData({ ...formData, callVolume: val });
                            setStepError(null);
                          }}
                        >
                          <SelectTrigger className="w-full h-10 rounded-lg bg-muted/20 focus:bg-background">
                            <SelectValue placeholder="Select volume" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="<100">Less than 100</SelectItem>
                            <SelectItem value="100-500">100 – 500</SelectItem>
                            <SelectItem value="500-2000">500 – 2,000</SelectItem>
                            <SelectItem value="2000+">2,000+</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="integrations" className="text-xs font-medium text-foreground">
                          Tools / CRM <span className="text-muted-foreground font-normal">(optional)</span>
                        </Label>
                        <Input
                          id="integrations"
                          placeholder="Zoho, HubSpot, Google Sheets"
                          value={formData.integrations}
                          onChange={(e) => setFormData({ ...formData, integrations: e.target.value })}
                          className="h-10 rounded-lg bg-muted/20 focus:bg-background"
                        />
                      </div>

                      <div className="space-y-2 sm:col-span-2">
                        <Label htmlFor="languages" className="text-xs font-medium text-foreground">
                          Languages Required <span className="text-orange-500">*</span>
                        </Label>
                        <Input
                          id="languages"
                          placeholder="English, Hindi"
                          value={formData.languages}
                          onChange={(e) => {
                            setFormData({ ...formData, languages: e.target.value });
                            setStepError(null);
                          }}
                          className="h-10 rounded-lg bg-muted/20 focus:bg-background"
                        />
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {SUGGESTED_LANGUAGES.map((lang) => {
                            const active = selectedLanguageSet.has(lang.toLowerCase());
                            return (
                              <button
                                key={lang}
                                type="button"
                                onClick={() => toggleLanguageChip(lang)}
                                className={cn(
                                  "rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                                  active
                                    ? "border-orange-500/40 bg-orange-500/15 text-orange-600 dark:text-orange-400"
                                    : "border-border bg-muted/20 text-muted-foreground hover:text-foreground"
                                )}
                              >
                                {active ? `✓ ${lang}` : `+ ${lang}`}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* STEP 4: INTEGRATIONS & SETUP */}
                {activeStep === 4 && (
                  <div className="space-y-6 animate-in fade-in-50 duration-200">
                    <div>
                      <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
                        Integrations &amp; verification
                      </h1>
                      <p className="text-xs text-muted-foreground mt-1">
                        Connect custom APIs if needed and optionally attach business docs.
                      </p>
                    </div>

                    <div className="rounded-xl border border-border bg-muted/15 p-4 space-y-4">
                      <div className="flex items-center justify-between gap-4">
                        <div>
                          <Label htmlFor="needsApiIntegration" className="text-sm font-medium text-foreground cursor-pointer">
                            Custom API / Webhook Integration
                          </Label>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            Enable if Talkar should push or fetch live data from your CRM or software.
                          </p>
                        </div>
                        <Switch
                          id="needsApiIntegration"
                          checked={formData.needsApiIntegration}
                          onCheckedChange={(val) => {
                            setFormData({ ...formData, needsApiIntegration: val });
                            setStepError(null);
                          }}
                          className="data-[state=checked]:bg-orange-500"
                        />
                      </div>

                      {formData.needsApiIntegration && (
                        <div className="space-y-1.5 pt-3 border-t border-border">
                          <Label htmlFor="apiIntegrationDetails" className="text-xs font-medium text-foreground">
                            API / Webhook Details <span className="text-orange-500">*</span>
                          </Label>
                          <Textarea
                            id="apiIntegrationDetails"
                            placeholder="Briefly describe the endpoints, CRM, or workflows to connect..."
                            value={formData.apiIntegrationDetails}
                            onChange={(e) => {
                              setFormData({ ...formData, apiIntegrationDetails: e.target.value });
                              setStepError(null);
                            }}
                            rows={3}
                            className="rounded-lg bg-background resize-none"
                          />
                        </div>
                      )}
                    </div>

                    <div className="space-y-2">
                      <Label className="text-xs font-medium text-foreground">
                        Company Documents <span className="text-muted-foreground font-normal">(optional)</span>
                      </Label>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                        {[
                          { id: "gst-upload", type: "gst" as const, title: "Tax / GST Certificate" },
                          { id: "reg-upload", type: "reg" as const, title: "Company Incorporation Doc" },
                        ].map((doc) => {
                          const file = uploadedFiles[doc.type];
                          const prog = uploadProgress[doc.type];
                          return (
                            <label
                              key={doc.id}
                              htmlFor={doc.id}
                              className={cn(
                                "border border-dashed rounded-xl p-5 flex flex-col items-center justify-center text-center transition-colors cursor-pointer",
                                file
                                  ? "border-emerald-500/50 bg-emerald-500/[0.06]"
                                  : "border-border hover:border-foreground/30 bg-muted/10 hover:bg-muted/25"
                              )}
                            >
                              <input
                                type="file"
                                id={doc.id}
                                className="hidden"
                                accept=".pdf,.jpg,.jpeg,.png"
                                onChange={(e) => handleFileSelect(doc.type, e)}
                              />
                              {file ? (
                                <>
                                  <div className="w-8 h-8 rounded-full bg-emerald-500/15 flex items-center justify-center mb-2">
                                    <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                                  </div>
                                  <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 max-w-full truncate px-2">
                                    {file.name}
                                  </p>
                                  <p className="text-[11px] text-muted-foreground mt-0.5">
                                    {(file.size / 1024).toFixed(1)} KB · Click to replace
                                  </p>
                                </>
                              ) : (
                                <>
                                  <UploadCloud className="w-5 h-5 text-muted-foreground mb-2" />
                                  <p className="text-xs font-medium text-foreground">{doc.title}</p>
                                  <p className="text-[11px] text-muted-foreground mt-0.5">PDF, JPG or PNG</p>
                                </>
                              )}
                              {prog > 0 && prog < 100 && (
                                <div className="w-full mt-3 bg-muted rounded-full h-1 overflow-hidden">
                                  <div className="bg-orange-500 h-full transition-all duration-150" style={{ width: `${prog}%` }} />
                                </div>
                              )}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {/* Footer Actions */}
                <div className="flex items-center justify-between pt-5 border-t border-border">
                  {activeStep > 1 ? (
                    <Button type="button" variant="ghost" onClick={handlePrevStep} className="h-9 px-3 rounded-lg text-xs cursor-pointer">
                      <ArrowLeft className="w-3.5 h-3.5 mr-1.5" /> Back
                    </Button>
                  ) : (
                    <div />
                  )}

                  {activeStep < 4 ? (
                    <Button
                      key="next-step-btn"
                      type="button"
                      onClick={handleNextStep}
                      className="bg-foreground text-background hover:bg-foreground/90 h-9 px-5 rounded-lg text-xs font-medium cursor-pointer"
                    >
                      Continue <ArrowRight className="w-3.5 h-3.5 ml-1.5" />
                    </Button>
                  ) : (
                    <Button
                      key="submit-btn"
                      type="button"
                      disabled={submitting}
                      onClick={handleSubmit as any}
                      className="bg-orange-500 hover:bg-orange-600 text-white h-9 px-5 rounded-lg text-xs font-semibold cursor-pointer"
                    >
                      {submitting ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                          Submitting...
                        </>
                      ) : (
                        "Submit Activation Request"
                      )}
                    </Button>
                  )}
                </div>
              </form>
            </div>
          )}

        {/* ── 2. NEW AGENT BRIEF (Sub-org or Returning Customer) ── */}
        {(status === "new_agent_brief" || (status === "agent_building" && customerData?.is_sub_org && !customerData?.has_onboarding_form)) && (
          <div className="max-w-2xl mx-auto space-y-6">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h1 className="text-xl font-semibold text-foreground flex items-center gap-2">
                  <Bot className="w-5 h-5 text-orange-500" />
                  Configure New Voice Agent
                </h1>
                <p className="text-xs text-muted-foreground mt-0.5">Tell us what this workspace agent should handle.</p>
              </div>
              <Badge variant="outline" className="border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400 text-[11px] px-2.5 py-0.5 rounded-full">
                Step {briefStep} of 2
              </Badge>
            </div>

            {/* Shared Wallet Banner */}
            <div className="rounded-xl border border-amber-500/25 bg-amber-500/[0.06] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300 text-[11px] font-semibold">
                    Shared Wallet
                  </Badge>
                  <span className="text-xs text-muted-foreground">Linked to primary company billing</span>
                </div>
                <p className="text-xs text-foreground/85 leading-relaxed">
                  Credits draw from your master organization wallet. Need separate GST invoicing or a dedicated budget?
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={switchingBillingType}
                onClick={handleSwitchToIndependent}
                className="h-8 px-3 text-xs font-medium shrink-0 cursor-pointer"
              >
                {switchingBillingType ? "Updating..." : "Set Up Independent Billing →"}
              </Button>
            </div>

            <form onSubmit={handleSubmitBrief} className="rounded-2xl border border-border bg-card p-5 sm:p-7 shadow-xs space-y-6">
              {stepError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 flex items-center gap-2 text-xs text-rose-600 dark:text-rose-400">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{stepError}</span>
                </div>
              )}

              {briefStep === 1 ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <Label htmlFor="briefCallType" className="text-xs font-medium text-foreground">
                        Call Type <span className="text-orange-500">*</span>
                      </Label>
                      <Select value={formData.useCaseType} onValueChange={(val) => setFormData({ ...formData, useCaseType: val })}>
                        <SelectTrigger className="w-full h-10 rounded-lg">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="inbound">Incoming Calls Only</SelectItem>
                          <SelectItem value="outbound">Outgoing Calls Only</SelectItem>
                          <SelectItem value="both">Both (Incoming &amp; Outgoing)</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="briefCallVolume" className="text-xs font-medium text-foreground">
                        Expected Call Minutes <span className="text-orange-500">*</span>
                      </Label>
                      <Select
                        value={formData.callVolume}
                        onValueChange={(val) => {
                          setFormData({ ...formData, callVolume: val });
                          setStepError(null);
                        }}
                      >
                        <SelectTrigger className="w-full h-10 rounded-lg">
                          <SelectValue placeholder="Select volume" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="<1000">Less than 1,000 minutes</SelectItem>
                          <SelectItem value="1000-5000">1,000 – 5,000 minutes</SelectItem>
                          <SelectItem value="5000-10000">5,000 – 10,000 minutes</SelectItem>
                          <SelectItem value="10000+">10,000+ minutes</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="briefLanguages" className="text-xs font-medium text-foreground">
                      Agent Languages <span className="text-orange-500">*</span>
                    </Label>
                    <Input
                      id="briefLanguages"
                      className="h-10 rounded-lg"
                      placeholder="e.g. English, Hindi"
                      value={formData.languages}
                      onChange={(e) => {
                        setFormData({ ...formData, languages: e.target.value });
                        setStepError(null);
                      }}
                    />
                    <div className="flex flex-wrap gap-1.5">
                      {SUGGESTED_LANGUAGES.map((lang) => {
                        const active = selectedLanguageSet.has(lang.toLowerCase());
                        return (
                          <button
                            key={lang}
                            type="button"
                            onClick={() => toggleLanguageChip(lang)}
                            className={cn(
                              "rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                              active
                                ? "border-orange-500/40 bg-orange-500/15 text-orange-600 dark:text-orange-400"
                                : "border-border bg-muted/30 text-muted-foreground hover:text-foreground"
                            )}
                          >
                            {active ? `✓ ${lang}` : `+ ${lang}`}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="briefDesc" className="text-xs font-medium text-foreground">
                      What should this agent do? <span className="text-orange-500">*</span>
                    </Label>
                    <Textarea
                      id="briefDesc"
                      placeholder="e.g. Answer booking questions, capture customer name, check availability, book slot."
                      value={formData.useCaseDescription}
                      onChange={(e) => {
                        setFormData({ ...formData, useCaseDescription: e.target.value });
                        setStepError(null);
                      }}
                      rows={4}
                      className="rounded-lg resize-none leading-relaxed"
                    />
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-border bg-muted/20 p-4 space-y-4">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <Label htmlFor="briefApiToggle" className="text-sm font-medium text-foreground cursor-pointer">
                        CRM / Database Connection Needed?
                      </Label>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Enable if the agent needs to read or write live details to your CRM or custom API.
                      </p>
                    </div>
                    <Switch
                      id="briefApiToggle"
                      checked={formData.needsApiIntegration}
                      onCheckedChange={(checked) => {
                        setFormData({ ...formData, needsApiIntegration: checked });
                        setStepError(null);
                      }}
                      className="data-[state=checked]:bg-orange-500"
                    />
                  </div>

                  {formData.needsApiIntegration && (
                    <div className="space-y-1.5 pt-3 border-t border-border">
                      <Label htmlFor="briefApiDetails" className="text-xs font-medium text-foreground">
                        API / Webhook Details <span className="text-orange-500">*</span>
                      </Label>
                      <Textarea
                        id="briefApiDetails"
                        placeholder="Provide details about endpoints, tools, or webhooks you need to connect..."
                        value={formData.apiIntegrationDetails}
                        onChange={(e) => {
                          setFormData({ ...formData, apiIntegrationDetails: e.target.value });
                          setStepError(null);
                        }}
                        rows={4}
                        className="rounded-lg resize-none"
                      />
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between pt-4 border-t border-border">
                {briefStep > 1 ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setStepError(null);
                      setBriefStep(1);
                    }}
                    className="h-10 px-4 rounded-lg text-xs cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5 mr-1.5" /> Back
                  </Button>
                ) : (
                  <div />
                )}

                {briefStep < 2 ? (
                  <Button
                    key="next-brief-btn"
                    type="button"
                    onClick={() => {
                      if (!formData.useCaseDescription.trim() || !formData.callVolume || !formData.languages.trim()) {
                        setStepError("Please complete all required fields on Step 1.");
                        return;
                      }
                      setStepError(null);
                      setBriefStep(2);
                    }}
                    className="bg-orange-500 hover:bg-orange-600 text-white h-10 px-6 rounded-lg text-xs font-semibold cursor-pointer"
                  >
                    Continue <ArrowRight className="w-3.5 h-3.5 ml-1.5" />
                  </Button>
                ) : (
                  <Button
                    key="submit-brief-btn"
                    type="button"
                    disabled={submitting}
                    onClick={handleSubmitBrief as any}
                    className="bg-orange-500 hover:bg-orange-600 text-white h-10 px-6 rounded-lg text-xs font-semibold cursor-pointer"
                  >
                    {submitting ? "Submitting..." : "Submit Agent Details"}
                  </Button>
                )}
              </div>
            </form>
          </div>
        )}

        {/* ── 3. BRIEF SUBMITTED CONFIRMATION ── */}
        {status === "brief_submitted" && (
          <div className="max-w-lg mx-auto rounded-2xl border border-border bg-card p-8 text-center space-y-5 shadow-xs">
            <div className="w-12 h-12 rounded-full bg-emerald-500/15 text-emerald-500 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-xl font-semibold text-foreground">Information Saved</h2>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Your voice agent details have been saved. Our team is configuring your workspace now.
              </p>
            </div>
            <Button onClick={() => router.push("/overview")} className="bg-orange-500 hover:bg-orange-600 text-white rounded-lg h-10 px-6 text-xs font-semibold cursor-pointer">
              Return to Dashboard
            </Button>
          </div>
        )}

        {/* ── 4. INFO REQUESTED SCREEN ── */}
        {status === "info_requested" && (
          <div className="max-w-xl mx-auto space-y-6">
            <div className="text-center space-y-2.5">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/25 text-amber-600 dark:text-amber-400 text-xs font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                Quick clarification needed
              </div>
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                Additional Information Requested
              </h1>
              <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
                Our onboarding team reviewed your setup request and needs a quick detail before activating your line.
              </p>
            </div>

            <div className="rounded-2xl border border-border bg-card p-5 shadow-xs space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-lg bg-orange-500/10 border border-orange-500/20 text-orange-500 flex items-center justify-center shrink-0">
                  <MessageSquare className="w-4 h-4" />
                </div>
                <div className="space-y-1.5 w-full">
                  <p className="text-xs font-semibold text-foreground">Message from Onboarding Team</p>
                  <div className="p-3 rounded-xl bg-amber-500/[0.08] border border-amber-500/20">
                    <p className="text-xs text-foreground/90 leading-relaxed whitespace-pre-line">
                      {customerData?.info_requested_message ||
                        "We reviewed your onboarding application and need a brief clarification regarding your call flow or business verification."}
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <form onSubmit={handleSubmitClarification} className="rounded-2xl border border-border bg-card p-5 shadow-xs space-y-4">
              {stepError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 flex items-center gap-2 text-xs text-rose-600 dark:text-rose-400">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{stepError}</span>
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="clarification-response" className="text-xs font-medium text-foreground">
                  Your Clarification / Response <span className="text-orange-500">*</span>
                </Label>
                <Textarea
                  id="clarification-response"
                  rows={4}
                  value={clarificationText}
                  onChange={(e) => {
                    setClarificationText(e.target.value);
                    setStepError(null);
                  }}
                  placeholder="Provide answers to the team's questions or share additional business details..."
                  className="rounded-lg text-xs resize-none"
                />
              </div>

              <div className="space-y-2">
                <Label className="text-xs font-medium text-foreground">
                  Re-upload Verification Documents <span className="text-muted-foreground font-normal">(optional)</span>
                </Label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {[
                    { id: "clarification-gst-upload", type: "gst" as const, title: "GST / Tax Document" },
                    { id: "clarification-reg-upload", type: "reg" as const, title: "Business Registration" },
                  ].map((doc) => {
                    const file = uploadedFiles[doc.type];
                    return (
                      <label
                        key={doc.id}
                        htmlFor={doc.id}
                        className={cn(
                          "border border-dashed rounded-xl p-4 flex flex-col items-center justify-center text-center transition-colors cursor-pointer",
                          file ? "border-emerald-500/50 bg-emerald-500/[0.06]" : "border-border hover:border-foreground/30 bg-background"
                        )}
                      >
                        <input
                          type="file"
                          id={doc.id}
                          className="hidden"
                          accept=".pdf,.jpg,.jpeg,.png"
                          onChange={(e) => handleFileSelect(doc.type, e)}
                        />
                        {file ? (
                          <>
                            <Check className="w-4 h-4 text-emerald-500 mb-1" />
                            <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400 truncate max-w-[180px]">{file.name}</p>
                            <p className="text-[11px] text-muted-foreground">Click to replace</p>
                          </>
                        ) : (
                          <>
                            <UploadCloud className="w-5 h-5 text-orange-500 mb-1" />
                            <p className="text-xs font-medium text-foreground">{doc.title}</p>
                            <p className="text-[11px] text-muted-foreground">PDF, JPG, PNG</p>
                          </>
                        )}
                      </label>
                    );
                  })}
                </div>
              </div>

              <Button
                type="submit"
                disabled={submittingClarification}
                className="w-full h-10 bg-orange-500 hover:bg-orange-600 text-white font-semibold rounded-lg text-xs cursor-pointer"
              >
                {submittingClarification ? "Submitting..." : "Submit Clarification & Update Application"}
              </Button>
            </form>
          </div>
        )}

        {/* ── 5. UNDER REVIEW SCREEN ── */}
        {status === "under_review" && (
          <div className="max-w-xl mx-auto space-y-6">
            <div className="text-center space-y-2.5">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/25 text-amber-600 dark:text-amber-400 text-xs font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                Application in review
              </div>
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                We&apos;re setting up your phone line
              </h1>
              <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
                Our team is checking your details and preparing your voice agent. Usually completed within 2 to 4 hours.
              </p>
            </div>

            <div className="rounded-2xl border border-border bg-card p-6 shadow-xs space-y-5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                What happens next
              </h3>
              <div className="space-y-5">
                <div className="flex items-start gap-3">
                  <div className="w-7 h-7 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0 mt-0.5">
                    <Check className="w-3.5 h-3.5" />
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-foreground">Details received</p>
                    <p className="text-xs text-muted-foreground">Your business profile and call requirements are saved.</p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <div className="w-7 h-7 rounded-full bg-orange-500/15 text-orange-500 flex items-center justify-center shrink-0 mt-0.5">
                    <span className="w-2 h-2 rounded-full bg-orange-500 animate-pulse" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="text-xs font-semibold text-foreground">Phone line &amp; agent setup</p>
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-orange-500/15 text-orange-600 dark:text-orange-400">
                        In progress
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">We assign your phone number and configure the agent greeting.</p>
                  </div>
                </div>

                <div className="flex items-start gap-3 opacity-60">
                  <div className="w-7 h-7 rounded-full bg-muted text-muted-foreground flex items-center justify-center shrink-0 mt-0.5 text-xs font-semibold">
                    3
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-foreground">Test call &amp; launch</p>
                    <p className="text-xs text-muted-foreground">You&apos;ll receive an email to test dial your agent and go live.</p>
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-border bg-card p-4 text-xs grid grid-cols-2 gap-3">
              <div>
                <span className="text-muted-foreground">Business:</span>{" "}
                <span className="font-medium text-foreground">
                  {customerData?.organization?.name || formData.businessName || "Your Organization"}
                </span>
              </div>
              <div>
                <span className="text-muted-foreground">Calls:</span>{" "}
                <span className="font-medium text-foreground capitalize">
                  {formData.useCaseType === "both" ? "Inbound & Outbound" : formData.useCaseType}
                </span>
              </div>
              <div>
                <span className="text-muted-foreground">Languages:</span>{" "}
                <span className="font-medium text-foreground">{formData.languages || "English, Hindi"}</span>
              </div>
              <div>
                <span className="text-muted-foreground">Volume:</span>{" "}
                <span className="font-medium text-foreground">{formData.callVolume || "1,000 – 5,000"} / mo</span>
              </div>
            </div>

            <p className="text-center text-xs text-muted-foreground">
              Need to update anything?{" "}
              <a href="mailto:support@talkar.in" className="text-orange-500 hover:underline font-medium">
                support@talkar.in
              </a>
            </p>
          </div>
        )}

        {/* ── 6. APPROVED SCREEN: Setup Fee Activation ── */}
        {status === "approved" && (
          <div className="max-w-xl mx-auto space-y-6">
            <div className="text-center space-y-2.5">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-600 dark:text-emerald-400 text-xs font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                Application approved
              </div>
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                Activate your voice agent
              </h1>
              <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
                Complete the one-time setup fee to receive your active phone number and go live.
              </p>
            </div>

            <div className="rounded-2xl border border-border bg-card p-6 shadow-xs space-y-5">
              <div className="flex items-start justify-between gap-4 pb-4 border-b border-border">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-foreground">Dedicated Phone Line &amp; Workspace</h3>
                  <p className="text-xs text-muted-foreground">
                    {customerData?.onboarding_form?.integration_description ||
                      "Includes virtual number allocation, prompt calibration, and testing."}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-xl font-bold tabular-nums text-foreground">
                    {customerData?.onboarding_form?.integration_fee_paise
                      ? `₹${(customerData.onboarding_form.integration_fee_paise / 100).toLocaleString()}`
                      : "₹15,000"}
                  </div>
                  <span className="text-[11px] text-muted-foreground">one-time</span>
                </div>
              </div>

              <div className="space-y-2.5 text-xs text-foreground/90">
                {[
                  "Dedicated business phone number (Inbound & Outbound)",
                  "Custom greeting and conversation flow",
                  "Live test dialing with our onboarding engineer",
                  "Direct WhatsApp & phone support channel",
                ].map((item) => (
                  <div key={item} className="flex items-center gap-2.5">
                    <Check className="w-4 h-4 text-emerald-500 shrink-0" />
                    <span>{item}</span>
                  </div>
                ))}
              </div>

              <Button
                className="w-full bg-orange-500 hover:bg-orange-600 text-white font-semibold h-10 rounded-lg text-xs cursor-pointer"
                onClick={handlePaySetupFee}
              >
                <CreditCard className="w-4 h-4 mr-2" /> Pay Setup Fee &amp; Activate
              </Button>
              <p className="text-center text-[11px] text-muted-foreground">
                Secure checkout via Razorpay · Instant activation upon completion
              </p>
            </div>
          </div>
        )}

        {/* ── 7. REJECTED SCREEN ── */}
        {status === "rejected" && (() => {
          const remainingDays =
            typeof customerData?.remaining_days === "number"
              ? customerData.remaining_days
              : typeof customerData?.reapply_countdown_days === "number"
                ? customerData.reapply_countdown_days
                : customerData?.reapply_countdown === "0d 0h"
                  ? 0
                  : 30;
          const isEligible = remainingDays <= 0;

          return (
            <div className="max-w-xl mx-auto space-y-6">
              <div className="text-center space-y-2.5">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-rose-500/10 border border-rose-500/25 text-rose-600 dark:text-rose-400 text-xs font-medium">
                  <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                  Application not approved
                </div>
                <h1 className="text-2xl font-semibold tracking-tight text-foreground">Application Status Update</h1>
                <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
                  We are unable to approve your voice agent onboarding application at this time.
                </p>
              </div>

              <div className="rounded-2xl border border-border bg-card p-6 shadow-xs space-y-4">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-500 flex items-center justify-center shrink-0">
                    <XCircle className="w-4 h-4" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-foreground">Reason</p>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {customerData?.rejection_reason ||
                        "Verification details did not satisfy our telecom compliance and verification policies."}
                    </p>
                  </div>
                </div>

                <div className="border-t border-border pt-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Reapplication Eligible</span>
                    <span className={cn("font-semibold flex items-center gap-1.5", isEligible ? "text-emerald-500" : "text-rose-500")}>
                      <Clock className="w-3.5 h-3.5" />
                      {isEligible ? "Eligible now" : customerData?.reapply_countdown || "30d 0h"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Registered Business</span>
                    <span className="font-medium text-foreground">
                      {customerData?.company_name || formData.businessName || "Your Organization"}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2.5">
                {isEligible && (
                  <Button
                    className="h-10 px-5 bg-orange-500 hover:bg-orange-600 text-white font-semibold rounded-lg text-xs cursor-pointer"
                    onClick={() => {
                      setActiveStep(1);
                      setStatus("editing");
                    }}
                  >
                    <Sparkles className="w-3.5 h-3.5 mr-1.5" /> Re-Apply Now
                  </Button>
                )}
                <a
                  href="mailto:support@talkar.in?subject=Application%20Rejection%20Inquiry"
                  className="inline-flex items-center justify-center gap-2 h-10 px-5 border border-border bg-card hover:bg-muted text-foreground font-medium rounded-lg text-xs transition-colors"
                >
                  <Mail className="w-3.5 h-3.5 text-orange-500" />
                  Contact Support
                </a>
              </div>
            </div>
          );
        })()}

        {/* ── 8. CHURNED SCREEN ── */}
        {status === "churned" && (
          <div className="max-w-xl mx-auto space-y-6">
            <div className="text-center space-y-2.5">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-muted border border-border text-muted-foreground text-xs font-medium">
                Account Closed
              </div>
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">Workspace Decommissioned</h1>
              <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
                This account was permanently closed following prolonged suspension exceeding 45 days.
              </p>
            </div>

            <div className="rounded-2xl border border-border bg-card p-6 shadow-xs space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-lg bg-muted border border-border text-muted-foreground flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-4 h-4" />
                </div>
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-foreground">Resource Release Notice</p>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    All reserved telephony lines, speech models, and agent configurations associated with this organization have been released.
                  </p>
                </div>
              </div>

              <div className="border-t border-border pt-3 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Account ID</span>
                  <span className="font-mono text-foreground">{customerData?.id || dograhOrgId || "—"}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Status</span>
                  <span className="font-medium text-rose-500">Churned (Permanent)</span>
                </div>
              </div>
            </div>

            <div className="flex justify-center">
              <a
                href="mailto:support@talkar.in?subject=Reopen%20Churned%20Account%20Inquiry"
                className="inline-flex items-center justify-center gap-2 h-10 px-5 border border-border bg-card hover:bg-muted text-foreground font-medium rounded-lg text-xs transition-colors"
              >
                <Mail className="w-3.5 h-3.5 text-orange-500" />
                Contact Talkar Support
              </a>
            </div>
          </div>
        )}
        </main>
      </div>
    </div>
  );
}
