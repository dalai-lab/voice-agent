"use client";

import React, { useState, useEffect } from "react";
import Script from "next/script";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { useOrgConfig } from "@/context/OrgConfigContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from "@/components/ui/dialog";
import {
  Wallet,
  CreditCard,
  ArrowUpRight,
  ShieldCheck,
  Check,
  Download,
  AlertCircle,
  Clock,
  PhoneCall,
  Zap,
  RefreshCw,
  Building2,
  ChevronLeft,
  ChevronRight,
  Sparkles,
  Sliders,
  Users,
  Search,
  X
} from "lucide-react";

export default function WalletPage() {
  const { user, redirectToLogin, loading: authLoading } = useAuth();
  const { orgContext } = useOrgConfig();
  const email = (user as any)?.primaryEmail ?? (user as any)?.email;
  const searchParams = useSearchParams();
  const isActivation = searchParams.get("activation") === "true";
  const plan = searchParams.get("plan") || "starter";
  const PLAN_MINIMUMS: Record<string, number> = {
    shuru: 5000,
    tez: 7000,
    safar: 8000,
    vishwa: 10000,
    starter: 6000,
    growth: 6000,
    pro: 8000,
  };
  const TALKAR = "/api/talkar";

  useEffect(() => {
    if (!authLoading && !user) {
      try {
        if (typeof window !== "undefined") {
          sessionStorage.setItem("talkar_redirect_after_login", "/wallet");
        }
      } catch { }
      redirectToLogin();
    }
  }, [authLoading, user, redirectToLogin]);

  const [wallet, setWallet] = useState<any>(null);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [recentTransactions, setRecentTransactions] = useState<any[]>([]);
  const [txTotal, setTxTotal] = useState<number>(0);
  const [txCounts, setTxCounts] = useState<Record<string, number>>({
    all: 0,
    top_up: 0,
    call_deduction: 0,
    refund: 0,
    grant: 0,
  });
  const [isLoadingTx, setIsLoadingTx] = useState(false);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [filter, setFilter] = useState<string>("all");
  const [txSearch, setTxSearch] = useState<string>("");
  const [page, setPage] = useState<number>(1);
  const [walletTab, setWalletTab] = useState<"billing" | "transactions" | "invoices" | "plans" | "suborgs">("billing");
  const [subscription, setSubscription] = useState<any>(null);
  const [usage, setUsage] = useState<any>(null);

  const [topupAmount, setTopupAmount] = useState<string>(String(PLAN_MINIMUMS[plan] ?? 6000));
  const [buyerGstin, setBuyerGstin] = useState<string>("");
  const [showGstinInput, setShowGstinInput] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);

  const [autoRechargeEnabled, setAutoRechargeEnabled] = useState(false);
  const [threshold, setThreshold] = useState("1000");
  const [rechargeAmount, setRechargeAmount] = useState("5000");
  const [isSavingRecharge, setIsSavingRecharge] = useState(false);
  const [hasSavedCard, setHasSavedCard] = useState(false);
  const [isRequestingUpgrade, setIsRequestingUpgrade] = useState(false);
  const [selectedTierToSwitch, setSelectedTierToSwitch] = useState<string | null>(null);

  const [resolvedOrgId, setResolvedOrgId] = useState<number | null>(null);
  const [customerStatus, setCustomerStatus] = useState<string | null>(null);

  // Sub-Org Limits & Sub-Orgs Management (Issue 5 / Caveat 4)
  const [subOrgLimits, setSubOrgLimits] = useState<any>(null);
  const [subOrgs, setSubOrgs] = useState<any[]>([]);
  const [editingSubOrg, setEditingSubOrg] = useState<any | null>(null);
  const [editCapRupees, setEditCapRupees] = useState<string>("");
  const [editConcurrencyLimit, setEditConcurrencyLimit] = useState<string>("");
  const [isSavingLimits, setIsSavingLimits] = useState(false);
  const [saveLimitsSuccess, setSaveLimitsSuccess] = useState(false);

  useEffect(() => {
    if (!user) return;

    if (orgContext?.organization_id) {
      setResolvedOrgId(orgContext.organization_id);
    } else {
      setResolvedOrgId(null);
    }
  }, [user, orgContext?.organization_id]);

  useEffect(() => {
    if (!resolvedOrgId) return;

    Promise.all([
      fetch(`${TALKAR}/billing/wallet/by-org/${resolvedOrgId}`).then(r => r.json()),
      fetch(`${TALKAR}/billing/subscription/by-org/${resolvedOrgId}`).then(r => r.json()),
      fetch(`${TALKAR}/billing/transactions/by-org/${resolvedOrgId}?page=1&limit=5`).then(r => r.json()),
      fetch(`${TALKAR}/billing/usage/by-org/${resolvedOrgId}`).then(r => r.json()),
      fetch(`${TALKAR}/customers/status?dograh_org_id=${resolvedOrgId}`).then(r => r.ok ? r.json() : null),
      fetch(`${TALKAR}/invoices/by-org/${resolvedOrgId}`).then(r => r.ok ? r.json() : { invoices: [] }),
      Promise.all(
        (["all", "top_up", "call_deduction", "refund", "grant"] as const).map(async (t) => {
          const r = await fetch(`${TALKAR}/billing/transactions/by-org/${resolvedOrgId}?page=1&limit=1${t !== "all" ? `&type=${t}` : ""}`);
          if (!r.ok) return [t, 0] as const;
          const d = await r.json();
          return [t, Number(d?.total ?? 0)] as const;
        })
      ),
    ]).then(([walletData, subData, recentTxnData, usageData, statusData, invoiceData, countEntries]) => {
      setWallet(walletData);
      setSubscription(subData);
      setRecentTransactions(recentTxnData?.transactions || []);
      setUsage(usageData);
      setInvoices(invoiceData.invoices || []);
      setTxCounts(Object.fromEntries(countEntries));
      if (statusData?.status) setCustomerStatus(statusData.status);
      if (statusData?.gstin) setBuyerGstin(statusData.gstin);

      setAutoRechargeEnabled(walletData.auto_recharge_enabled);
      setThreshold(String((walletData.auto_recharge_threshold_paise || 100000) / 100));
      setRechargeAmount(String((walletData.auto_recharge_amount_paise || 500000) / 100));
      setHasSavedCard(walletData.has_saved_card);

      if (walletData.is_sub_org) {
        fetch(`${TALKAR}/customers/by-org/${resolvedOrgId}/spending-limits`)
          .then(r => r.ok ? r.json() : null)
          .then(limits => { if (limits) setSubOrgLimits(limits); })
          .catch(console.error);
      } else {
        fetch(`${TALKAR}/customers/by-org/${resolvedOrgId}/sub-orgs`)
          .then(r => r.ok ? r.json() : null)
          .then(data => { if (data?.sub_orgs) setSubOrgs(data.sub_orgs); })
          .catch(console.error);
      }
    }).catch(console.error);
  }, [resolvedOrgId]);

  const refreshSubOrgs = async () => {
    if (!resolvedOrgId) return;
    try {
      const res = await fetch(`${TALKAR}/customers/by-org/${resolvedOrgId}/sub-orgs`);
      if (res.ok) {
        const data = await res.json();
        setSubOrgs(data.sub_orgs || []);
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleSaveSubOrgLimits = async () => {
    if (!editingSubOrg) return;
    setIsSavingLimits(true);
    setSaveLimitsSuccess(false);
    try {
      const capPaise = editCapRupees.trim() === "" ? 0 : Math.round(parseFloat(editCapRupees) * 100);
      const concurrency = editConcurrencyLimit.trim() === "" ? null : parseInt(editConcurrencyLimit, 10);

      const payload: any = {
        monthly_spending_cap_paise: capPaise,
      };
      if (concurrency !== null && !isNaN(concurrency)) {
        payload.concurrent_call_limit = concurrency;
      }

      const res = await fetch(`${TALKAR}/customers/by-org/${editingSubOrg.dograh_org_id}/spending-limits`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.detail || "Failed to update spending limits");
      }

      setSaveLimitsSuccess(true);
      await refreshSubOrgs();
      setTimeout(() => {
        setEditingSubOrg(null);
        setSaveLimitsSuccess(false);
      }, 700);
    } catch (err: any) {
      alert(err.message || "Could not save spending limits.");
    } finally {
      setIsSavingLimits(false);
    }
  };

  const currentPlan = subscription?.tier || plan || "starter";
  const isCustomPlan = subscription?.is_custom;
  const isSubOrg = Boolean(wallet?.is_sub_org || wallet?.can_manage_billing === false);

  useEffect(() => {
    if (subscription) {
      const isActivationNeeded = customerStatus === "pending_deposit" || customerStatus === "pending_plan_selection" || isActivation;
      if (isActivationNeeded) {
        const p = subscription.plan || "starter";
        const min = isCustomPlan
          ? (subscription.custom_activation_deposit_paise ?? 600000) / 100
          : (PLAN_MINIMUMS[p] ?? 6000);
        if (parseInt(topupAmount || "0") < min) {
          setTopupAmount(String(min));
        }
      }
    }
  }, [subscription, customerStatus, isCustomPlan]);

  const balancePaise = wallet && typeof wallet.balance_paise === 'number' ? wallet.balance_paise : 0;
  const balanceRupeesNumber = balancePaise / 100;
  const balanceRupees = balanceRupeesNumber.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const isZero = balancePaise === 0;
  const isLow = balancePaise > 0 && balancePaise < 50000;

  const isActivationNeeded = customerStatus === "pending_deposit" || customerStatus === "pending_plan_selection" || isActivation;
  const minNetTopup = isActivationNeeded
    ? (isCustomPlan
      ? (subscription?.custom_activation_deposit_paise ?? 600000) / 100
      : PLAN_MINIMUMS[currentPlan] ?? 6000)
    : 500;
  const minTopup = isActivationNeeded ? Math.ceil(minNetTopup * 1.18) : 500;

  const currentMinuteRate = subscription?.per_minute_rate_paise ? subscription.per_minute_rate_paise / 100 : (currentPlan === "pro" ? 18 : 6);
  const parsedTopupAmount = parseInt(topupAmount) || 0;
  const parsedGrossPaise = parsedTopupAmount * 100;
  const parsedNetCreditsPaise = Math.round(parsedGrossPaise / 1.18);
  const parsedTaxPaise = parsedGrossPaise - parsedNetCreditsPaise;
  const parsedNetCreditsRupees = parsedNetCreditsPaise / 100;
  const parsedTaxRupees = parsedTaxPaise / 100;
  const estimatedMinutes = parsedNetCreditsRupees > 0 && currentMinuteRate > 0 ? Math.floor(parsedNetCreditsRupees / currentMinuteRate) : 0;

  const handleTopup = async (isMock = false, isLiveTest = false) => {
    if (!resolvedOrgId) return;
    const dograhOrgId = resolvedOrgId;
    const amount = isLiveTest ? 1 : parseInt(topupAmount);
    if (!isLiveTest && amount < minTopup) {
      alert(`Minimum top-up is ₹${minTopup}`);
      return;
    }

    const isGstinInvalid = buyerGstin.trim().length > 0 && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(buyerGstin.trim());
    if (isGstinInvalid) {
      alert("Please enter a valid 15-character Indian GSTIN (e.g. 27AABCU9603R1ZM) or leave it blank.");
      return;
    }

    setIsProcessing(true);
    try {
      const orderRes = await fetch(`${TALKAR}/billing/topup/create-order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dograh_org_id: dograhOrgId,
          amount_rupees: amount,
          buyer_gstin: buyerGstin.trim().toUpperCase() || undefined
        })
      });
      const order = await orderRes.json();

      if (!order.razorpay_order_id) {
        throw new Error(order.detail || "Failed to create order");
      }

      const statusRes = await fetch(`${TALKAR}/customers/status?dograh_org_id=${dograhOrgId}`);
      const statusData = await statusRes.json();
      const rzpKey = statusData.razorpay_key_id;

      const handleTopupSuccess = async (newBalance: number) => {
        setWallet((prev: any) => ({ ...prev, balance_paise: newBalance }));
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("talkar:wallet-updated"));
          window.dispatchEvent(new Event("talkar-status-invalidate"));
        }
        setTopupAmount("");
        setIsProcessing(false);
        alert(isMock ? "Test deposit completed." : "Funds added to wallet successfully.");

        if (isActivation && plan) {
          const activateRes = await fetch(`${TALKAR}/customers/by-org/${dograhOrgId}/select-tier`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tier: plan })
          });
          if (activateRes.ok) {
            const activateData = await activateRes.json();
            if (activateData.status === "active") {
              window.location.href = "/overview";
              return;
            }
          }
        }

        fetch(`${TALKAR}/billing/transactions/by-org/${dograhOrgId}?limit=100`)
          .then(r => r.json())
          .then(data => setTransactions(data.transactions || []));
        fetch(`${TALKAR}/invoices/by-org/${dograhOrgId}`)
          .then(r => r.ok ? r.json() : { invoices: [] })
          .then(data => setInvoices(data.invoices || []));
      };

      if (isMock) {
        const confirmRes = await fetch(`${TALKAR}/billing/confirm-topup`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            razorpay_payment_id: "mock_payment_id",
            razorpay_order_id: order.razorpay_order_id,
            razorpay_signature: "mock_signature",
            dograh_org_id: dograhOrgId,
            amount_paise: order.amount_paise,
          })
        });
        if (!confirmRes.ok) {
          const err = await confirmRes.json().catch(() => ({}));
          throw new Error(err.detail || "Mock confirmation failed.");
        }
        const result = await confirmRes.json();
        await handleTopupSuccess(result.new_balance_paise);
        return;
      }

      if (!rzpKey) {
        alert("Payment gateway configuration missing. Please verify Razorpay keys.");
        setIsProcessing(false);
        return;
      }

      const rzp = new (window as any).Razorpay({
        key: rzpKey,
        amount: order.amount_paise,
        currency: order.currency,
        name: "Talkar AI Voice",
        description: `Wallet top-up (₹${amount.toLocaleString('en-IN')} incl. 18% GST)`,
        order_id: order.razorpay_order_id,
        handler: async (response: any) => {
          const confirmRes = await fetch(`${TALKAR}/billing/confirm-topup`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_order_id: response.razorpay_order_id,
              razorpay_signature: response.razorpay_signature,
              dograh_org_id: dograhOrgId,
              amount_paise: order.amount_paise,
            })
          });
          if (!confirmRes.ok) {
            const err = await confirmRes.json().catch(() => ({}));
            throw new Error(err.detail || "Failed to confirm payment on server");
          }
          const result = await confirmRes.json();
          await handleTopupSuccess(result.new_balance_paise);
        },
        modal: {
          ondismiss: () => {
            setIsProcessing(false);
          }
        },
        prefill: {
          name: (user as any)?.name || (user as any)?.displayName,
          email: (user as any)?.email || (user as any)?.primaryEmail,
        }
      });
      rzp.open();
    } catch (err: any) {
      console.error(err);
      alert(err.message || "An error occurred");
      setIsProcessing(false);
    }
  };

  const handleSaveAutoRecharge = async () => {
    if (!resolvedOrgId) return;
    if (isSubOrg) {
      alert("Payment cards and auto-recharge settings can only be managed by the Master Organization owner.");
      return;
    }
    if (autoRechargeEnabled && !hasSavedCard) {
      alert("Please add and verify a card before enabling auto-recharge.");
      return;
    }
    const dograhOrgId = resolvedOrgId;
    setIsSavingRecharge(true);
    try {
      const res = await fetch(`${TALKAR}/billing/wallet/auto-recharge/by-org/${dograhOrgId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: autoRechargeEnabled,
          threshold_paise: parseInt(threshold) * 100,
          amount_paise: parseInt(rechargeAmount) * 100,
        })
      });
      if (res.ok) {
        alert("Auto-recharge settings updated successfully.");
      } else {
        const errorData = await res.json();
        alert(errorData.detail || "Failed to save settings");
      }
    } catch (err) {
      console.error(err);
      alert("Failed to save settings");
    } finally {
      setIsSavingRecharge(false);
    }
  };

  const handleRemoveCard = async () => {
    if (!resolvedOrgId) return;
    if (isSubOrg) {
      alert("Payment cards can only be managed by the Master Organization owner.");
      return;
    }
    if (!confirm("Are you sure you want to remove the saved payment card? Auto-reload will be disabled.")) {
      return;
    }
    try {
      const res = await fetch(`${TALKAR}/billing/wallet/remove-card/by-org/${resolvedOrgId}`, {
        method: "POST"
      });
      if (res.ok) {
        setHasSavedCard(false);
        setAutoRechargeEnabled(false);
        alert("Payment card removed.");
      } else {
        const err = await res.json().catch(() => ({}));
        alert(err.detail || "Failed to remove payment card");
      }
    } catch (err) {
      console.error(err);
      alert("Failed to remove payment card");
    }
  };

  const handleAddCard = async (isMock = false) => {
    if (!resolvedOrgId) return;
    if (isSubOrg) {
      alert("Payment cards can only be managed by the Master Organization owner.");
      return;
    }
    const dograhOrgId = resolvedOrgId;
    try {
      const userName =
        (user as any)?.name ||
        (user as any)?.displayName ||
        email?.split("@")[0] ||
        "Customer";
      const userEmail =
        email ||
        (user as any)?.email ||
        (user as any)?.primaryEmail ||
        "";

      let customerId: string | undefined;
      try {
        const custRes = await fetch(`${TALKAR}/billing/razorpay-customer/create`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dograh_org_id: dograhOrgId,
            name: userName,
            email: userEmail
          })
        });
        if (custRes.ok) {
          const customer = await custRes.json().catch(() => ({}));
          customerId = customer.razorpay_customer_id;
        }
      } catch (e) {
        console.warn("Failed to create Razorpay customer ahead of session:", e);
      }

      const sessionRes = await fetch(`${TALKAR}/billing/wallet/add-card/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dograh_org_id: dograhOrgId })
      });

      if (!sessionRes.ok) {
        const errText = await sessionRes.text().catch(() => "");
        let errMsg = "Failed to initiate card setup";
        try {
          const errData = JSON.parse(errText);
          errMsg = errData.detail || errData.message || errMsg;
        } catch {
          if (errText) errMsg = errText;
        }
        throw new Error(errMsg);
      }
      const session = await sessionRes.json();

      if (isMock) {
        const confirmRes = await fetch(`${TALKAR}/billing/confirm-add-card`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            razorpay_payment_id: "mock_payment_id",
            razorpay_signature: "mock_signature",
            razorpay_order_id: session.razorpay_order_id,
            dograh_org_id: dograhOrgId
          })
        });
        if (!confirmRes.ok) throw new Error("Mock failed");
        setHasSavedCard(true);
        alert("Test payment method verified.");
        return;
      }

      const statusRes = await fetch(`${TALKAR}/customers/status?dograh_org_id=${dograhOrgId}`);
      const statusData = await statusRes.json().catch(() => ({}));
      const rzpKey = statusData?.razorpay_key_id;

      if (!rzpKey) {
        alert("Payment gateway key missing.");
        return;
      }

      if (!session.razorpay_order_id) {
        throw new Error("Missing verification order ID from gateway session");
      }

      const finalCustomerId = session.razorpay_customer_id || customerId;

      const rzpOptions: any = {
        key: rzpKey,
        amount: session.amount_paise || 200,
        currency: "INR",
        name: "Verify Payment Method",
        description: "Zero-charge authorization for automated reloads",
        order_id: session.razorpay_order_id,
        recurring: "1",
        ...(session.max_amount_paise ? { max_amount: session.max_amount_paise } : {}),
        handler: async (response: any) => {
          const confirmRes = await fetch(`${TALKAR}/billing/confirm-add-card`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
              razorpay_order_id: session.razorpay_order_id,
              dograh_org_id: dograhOrgId
            })
          });
          if (confirmRes.ok) {
            setHasSavedCard(true);
            alert("Card authorized successfully.");
          } else {
            const err = await confirmRes.json().catch(() => ({}));
            alert(err.detail || "Failed to confirm card verification");
          }
        },
        prefill: {
          name: userName,
          email: userEmail,
        }
      };

      if (finalCustomerId) {
        rzpOptions.customer_id = finalCustomerId;
      }

      const rzp = new (window as any).Razorpay(rzpOptions);
      rzp.open();
    } catch (err: any) {
      console.error(err);
      alert(err.message || "Failed to initiate card setup");
    }
  };

  const handleUpgradeRequest = async (requestedTier: string) => {
    if (!resolvedOrgId) return;
    const dograhOrgId = resolvedOrgId;

    setIsRequestingUpgrade(true);
    try {
      const orderRes = await fetch(`${TALKAR}/billing/upgrade/create-order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dograh_org_id: dograhOrgId, requested_tier: requestedTier })
      });

      if (!orderRes.ok) {
        const err = await orderRes.json().catch(() => ({}));
        throw new Error(err.detail || "Failed to switch plan");
      }

      const order = await orderRes.json();

      if (order.status === "upgraded_from_wallet") {
        alert(`Plan switched to ${requestedTier.charAt(0).toUpperCase() + requestedTier.slice(1)}.`);
        fetch(`${TALKAR}/billing/subscription/by-org/${dograhOrgId}`).then(r => r.json()).then(setSubscription);
        if (typeof window !== "undefined") {
          window.dispatchEvent(new Event("talkar-status-invalidate"));
        }
      } else if (order.status === "payment_required" && order.razorpay_order_id) {
        const statusRes = await fetch(`${TALKAR}/customers/status?dograh_org_id=${dograhOrgId}`);
        const statusData = await statusRes.json().catch(() => ({}));
        const rzpKey = statusData?.razorpay_key_id;
        if (!rzpKey) {
          alert(`Deposit shortfall of ₹${order.shortfall_inr} required to activate ${requestedTier}. Please top up your wallet.`);
          return;
        }
        const rzp = new (window as any).Razorpay({
          key: rzpKey,
          amount: order.amount_paise,
          currency: "INR",
          name: "Talkar AI Voice",
          description: `Tier upgrade deposit shortfall (₹${order.shortfall_inr})`,
          order_id: order.razorpay_order_id,
          handler: async (response: any) => {
            const confirmRes = await fetch(`${TALKAR}/billing/confirm-topup`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_order_id: response.razorpay_order_id,
                razorpay_signature: response.razorpay_signature,
                dograh_org_id: dograhOrgId,
                amount_paise: order.amount_paise,
                requested_tier: requestedTier,
              })
            });
            if (confirmRes.ok) {
              alert(`Payment successful. Plan switched to ${requestedTier.charAt(0).toUpperCase() + requestedTier.slice(1)}.`);
              fetch(`${TALKAR}/billing/subscription/by-org/${dograhOrgId}`).then(r => r.json()).then(setSubscription);
              fetch(`${TALKAR}/billing/wallet/by-org/${dograhOrgId}`).then(r => r.json()).then(w => setWallet(w));
              if (typeof window !== "undefined") {
                window.dispatchEvent(new Event("talkar-status-invalidate"));
              }
            } else {
              const err = await confirmRes.json().catch(() => ({}));
              alert(err.detail || "Failed to confirm upgrade payment");
            }
          },
          prefill: {
            name: (user as any)?.name || "",
            email: (user as any)?.email || "",
          }
        });
        rzp.open();
      }
    } catch (err: any) {
      console.error(err);
      alert(err.message || "An error occurred during plan update");
    } finally {
      setIsRequestingUpgrade(false);
    }
  };

  useEffect(() => {
    if (!resolvedOrgId) return;
    let cancelled = false;
    const loadFilteredTransactions = async () => {
      setIsLoadingTx(true);
      try {
        const typeParam = filter !== "all" ? `&type=${encodeURIComponent(filter)}` : "";
        const res = await fetch(`${TALKAR}/billing/transactions/by-org/${resolvedOrgId}?page=${page}&limit=15${typeParam}`);
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (cancelled) return;
        setTransactions(data?.transactions || []);
        setTxTotal(Number(data?.total ?? 0));
      } catch (err) {
        console.error("Failed to fetch filtered transactions", err);
      } finally {
        if (!cancelled) setIsLoadingTx(false);
      }
    };
    loadFilteredTransactions();
    return () => { cancelled = true; };
  }, [resolvedOrgId, filter, page]);

  const itemsPerPage = 15;
  const totalPages = Math.max(1, Math.ceil(txTotal / itemsPerPage));
  const currentTransactions = transactions;
  const currentMinutesLeft =
    currentMinuteRate > 0 ? Math.floor(balanceRupeesNumber / currentMinuteRate) : 0;

  const formatTransactionDisplay = (tx: any): {
    label: string;
    badge: string;
    badgeClass: string;
  } => {
    const rawType = String(tx.type ?? "").toLowerCase();
    const rawDesc = String(tx.description ?? "").trim();

    const formatSecs = (s: number) => {
      const m = Math.floor(s / 60);
      const rem = s % 60;
      return m > 0 ? `${m}m ${rem}s` : `${rem}s`;
    };

    // Strip internal admin email suffix like "(by it@4thorbit.in)"
    const cleanedDesc = rawDesc
      .replace(/\s*\(by\s+[^)]+@[^)]+\)/gi, "")
      .replace(/^\[Auto\]\s*/i, "")
      .replace(/^Admin deduction:\s*/i, "")
      .replace(/^Admin credit:\s*/i, "")
      .trim();

    // Call deduction: "Call deduction for run 14930 (316s)" -> "Voice Call · 5m 16s"
    const callMatch = rawDesc.match(/call deduction.*?\((\d+)s\)/i);
    if (callMatch || rawType === "call_deduction" || rawType === "deduction") {
      const durLabel = callMatch ? ` · ${formatSecs(Number(callMatch[1]))}` : "";
      return {
        label: `Voice Call${durLabel}`,
        badge: "Call Usage",
        badgeClass: "bg-muted text-muted-foreground border-border",
      };
    }

    if (rawType === "manual_deduct" || /^admin deduction:/i.test(rawDesc)) {
      return {
        label: cleanedDesc ? `Account Adjustment · ${cleanedDesc}` : "Account Adjustment",
        badge: "Adjustment",
        badgeClass: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20",
      };
    }

    if (rawType === "refund" || /refund/i.test(rawDesc)) {
      return {
        label: cleanedDesc || "Call / Invoice Refund",
        badge: "Refund",
        badgeClass: "bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20",
      };
    }

    if (rawType === "grant" || rawType === "manual_credit" || rawType === "credit") {
      return {
        label: cleanedDesc || "Promotional Credit",
        badge: "Credit",
        badgeClass: "bg-orange-500/10 text-orange-600 dark:text-orange-400 border-orange-500/20",
      };
    }

    if (/^\[Auto\]/i.test(rawDesc) || rawType.includes("auto")) {
      return {
        label: cleanedDesc || "Auto-Reload Deposit",
        badge: "Auto-Reload",
        badgeClass: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20",
      };
    }

    return {
      label: cleanedDesc || "Wallet Top-Up",
      badge: "Deposit",
      badgeClass: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20",
    };
  };

  const quickPresets = isActivationNeeded
    ? [minTopup, minTopup + 5000, minTopup + 10000, minTopup + 20000]
    : [2000, 5000, 10000, 25000];

  return (
    <div className="w-full px-4 sm:px-6 lg:px-10 py-8 space-y-6 bg-background text-foreground">
      <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="lazyOnload" />

      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 border-b border-border pb-5">
        <div className="space-y-1">
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground flex items-center gap-2.5">
            <Wallet className="h-5 w-5 text-orange-500 shrink-0" />
            Wallet &amp; Billing
          </h1>
          <p className="text-xs text-muted-foreground">
            Manage your call balance, voice tier rates, auto-reload settings, and tax invoices.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {process.env.NODE_ENV !== "production" && (
            <Button
              onClick={() => handleTopup(true)}
              variant="outline"
              size="sm"
              className="h-9 text-xs font-medium border-border text-muted-foreground hover:text-foreground"
            >
              Dev Test Deposit
            </Button>
          )}
          <Button
            onClick={() => {
              setWalletTab("billing");
              setTimeout(() => {
                document.getElementById("add-funds-card")?.scrollIntoView({ behavior: "smooth" });
              }, 50);
            }}
            className="text-xs font-medium bg-orange-500 hover:bg-orange-600 text-white rounded-lg px-4 h-9 cursor-pointer"
          >
            Add Funds
          </Button>
        </div>
      </div>

      {/* Alerts */}
      {isActivationNeeded && (
        <div className="border border-blue-500/20 bg-blue-500/5 dark:bg-blue-500/10 p-4 rounded-xl flex items-start gap-3.5 text-blue-900 dark:text-blue-300 shadow-2xs">
          <div className="p-2 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-xs font-semibold text-foreground">Activation Deposit Required</h4>
            <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
              Your workspace is awaiting activation. A minimum deposit of <strong className="text-foreground">₹{minTopup.toLocaleString()}</strong> is required to initialize your voice lines, configure AI models, and complete onboarding.
            </p>
          </div>
        </div>
      )}

      {isZero && !isActivationNeeded && (customerStatus === "active" || customerStatus === "suspended") && (
        <div className="border border-rose-500/20 bg-rose-500/5 dark:bg-rose-500/10 p-4 rounded-xl flex items-start gap-3.5 text-rose-800 dark:text-rose-300">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <div>
            <h4 className="text-xs font-semibold">Zero Balance — Inbound & Outbound Calling Paused</h4>
            <p className="text-xs opacity-90 mt-0.5 leading-relaxed">
              Your wallet is empty. Add funds to immediately resume real-time agent call handling.
            </p>
          </div>
        </div>
      )}

      {isLow && !isZero && (customerStatus === "active" || customerStatus === "suspended") && (
        <div className="border border-amber-500/20 bg-amber-500/5 dark:bg-amber-500/10 p-4 rounded-xl flex items-start gap-3.5 text-amber-800 dark:text-amber-300">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <div>
            <h4 className="text-xs font-semibold">Low Balance Notice</h4>
            <p className="text-xs opacity-90 mt-0.5 leading-relaxed">
              Your balance is under ₹500. Maintain a healthy reserve to prevent sudden line suspensions during live peak volume.
            </p>
          </div>
        </div>
      )}

      {/* Sub-Org Spending Limit & Concurrency Policy Card */}
      {isSubOrg && (
        <div className="rounded-xl border border-border/80 bg-gradient-to-r from-card via-card to-muted/20 p-5 shadow-2xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-primary/10 text-primary">
                <Building2 className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-foreground">Workspace Spending Limit & Live Concurrency</h3>
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20">
                    Master Agency Managed
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  This workspace draws credits directly from your Master Agency shared wallet.
                </p>
              </div>
            </div>
            {subOrgLimits?.is_blocked_by_cap ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold bg-rose-500/10 text-rose-600 border border-rose-500/20">
                <AlertCircle className="w-3.5 h-3.5" /> Monthly Cap Reached
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold bg-emerald-500/10 text-emerald-600 border border-emerald-500/20">
                <ShieldCheck className="w-3.5 h-3.5" /> Policy Active & Healthy
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
            <div className="p-3.5 rounded-lg bg-background border border-border/60">
              <span className="text-[11px] font-medium text-muted-foreground">Monthly Spending Cap</span>
              <div className="text-lg font-bold text-foreground mt-1">
                {subOrgLimits?.monthly_spending_cap_paise && subOrgLimits.monthly_spending_cap_paise > 0
                  ? `₹${(subOrgLimits.monthly_spending_cap_paise / 100).toLocaleString("en-IN")}`
                  : "Unlimited"}
              </div>
              <p className="text-[10px] text-muted-foreground mt-0.5">Reset at 00:00 UTC on 1st of month</p>
            </div>

            <div className="p-3.5 rounded-lg bg-background border border-border/60">
              <span className="text-[11px] font-medium text-muted-foreground">Current Month Spend</span>
              <div className="text-lg font-bold text-foreground mt-1">
                ₹{((subOrgLimits?.current_month_spend_paise ?? 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
              </div>
              <div className="mt-1.5">
                {subOrgLimits?.monthly_spending_cap_paise && subOrgLimits.monthly_spending_cap_paise > 0 ? (
                  <div className="w-full bg-muted rounded-full h-1.5 overflow-hidden">
                    <div
                      className={`h-1.5 rounded-full ${subOrgLimits.is_blocked_by_cap ? "bg-rose-500" : "bg-primary"
                        }`}
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round(((subOrgLimits.current_month_spend_paise || 0) / subOrgLimits.monthly_spending_cap_paise) * 100)
                        )}%`,
                      }}
                    />
                  </div>
                ) : (
                  <span className="text-[10px] text-muted-foreground">No ceiling active</span>
                )}
              </div>
            </div>

            <div className="p-3.5 rounded-lg bg-background border border-border/60">
              <span className="text-[11px] font-medium text-muted-foreground">Max Concurrent Calls</span>
              <div className="text-lg font-bold text-foreground mt-1">
                {subOrgLimits?.concurrent_call_limit
                  ? `${subOrgLimits.concurrent_call_limit} channels`
                  : "Fleet Default (Shared)"}
              </div>
              <p className="text-[10px] text-muted-foreground mt-0.5">Concurrent live calls cap</p>
            </div>
          </div>
        </div>
      )}

      {/* Unified KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-border rounded-lg border border-border bg-card">
        <div className="p-4 sm:p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Available balance</span>
            <Wallet className="h-3.5 w-3.5 text-muted-foreground/60" />
          </div>
          <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
            <span className="text-sm font-normal text-muted-foreground mr-0.5">₹</span>
            {balanceRupees}
          </p>
          <p className="text-[11px] text-muted-foreground tabular-nums">
            {balanceRupeesNumber >= 500
              ? currentMinuteRate > 0
                ? `~${Math.floor(balanceRupeesNumber / currentMinuteRate).toLocaleString()} mins runway`
                : "Active for live calls"
              : "Min. ₹500 required"}
          </p>
        </div>

        <div className="p-4 sm:p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Active plan</span>
            <PhoneCall className="h-3.5 w-3.5 text-muted-foreground/60" />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-2xl font-semibold tracking-tight text-foreground capitalize">
              {subscription?.tier === "custom" ? (subscription?.custom_plan_label || "Custom") : currentPlan}
            </p>
            {!isCustomPlan && (
              <button
                type="button"
                onClick={() => setWalletTab("plans")}
                className="text-[11px] font-medium text-orange-600 dark:text-orange-400 hover:underline cursor-pointer"
              >
                Change
              </button>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground tabular-nums">
            ₹{currentMinuteRate.toFixed(2)}/min · {subscription?.tier === "pro" ? "10 lines" : "2 lines"}
          </p>
        </div>

        <div className="p-4 sm:p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>This month</span>
            <Clock className="h-3.5 w-3.5 text-muted-foreground/60" />
          </div>
          <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
            {usage?.total_minutes ?? 0} <span className="text-xs font-normal text-muted-foreground">mins</span>
          </p>
          <p className="text-[11px] text-muted-foreground tabular-nums">
            ₹{((usage?.total_spend_paise ?? 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })} spent
          </p>
        </div>

        <div className="p-4 sm:p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Auto-reload</span>
            <RefreshCw className="h-3.5 w-3.5 text-muted-foreground/60" />
          </div>
          <p className="text-2xl font-semibold tracking-tight text-foreground">
            {autoRechargeEnabled ? "Enabled" : "Off"}
          </p>
          <p className="text-[11px] text-muted-foreground truncate tabular-nums">
            {autoRechargeEnabled ? `Triggers at ₹${Number(threshold).toLocaleString()}` : "Manual reload only"}
          </p>
        </div>
      </div>

      {/* Top-Level Underline Navigation Tabs */}
      <div className="border-b border-border flex items-center gap-6 overflow-x-auto overflow-y-hidden">
        {(
          [
            { id: "billing" as const, label: "Wallet & Ledger", visible: true },
            { id: "transactions" as const, label: "Transactions", visible: false },
            { id: "invoices" as const, label: `Invoices (${invoices.length})`, visible: true },
            { id: "plans" as const, label: "Plans & Capacity", visible: !isCustomPlan },
            { id: "suborgs" as const, label: `Workspaces (${subOrgs.length})`, visible: !isSubOrg && subOrgs.length > 0 },
          ].filter((t) => t.visible)
        ).map((tab) => {
          const active = walletTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setWalletTab(tab.id)}
              className={`pb-2.5 text-xs font-medium whitespace-nowrap transition-colors border-b-2 -mb-px cursor-pointer ${active
                  ? "border-orange-500 text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab 1: 2-Column Wide-Screen Cockpit (Left: Balance KPI + Live Ledger, Right Sticky: Quick Top-Up + Auto-Reload) */}
      {walletTab === "billing" && (
        <div className="grid grid-cols-1 xl:grid-cols-[1fr_400px] gap-6 items-start">
          {/* Left Main Column: Runway KPI + Live Transaction Ledger + Floating Pill */}
          <div className="min-h-[calc(100vh-14rem)] flex flex-col justify-between gap-4 min-w-0">
            <div className="space-y-4">
              {/* Runway & Balance KPI Strip */}
              <div className="rounded-xl border border-border bg-card overflow-hidden divide-y sm:divide-y-0 sm:divide-x divide-border grid grid-cols-1 sm:grid-cols-3">
                <div className="p-4 sm:p-5 space-y-1">
                  <span className="text-[11px] font-medium text-muted-foreground">Available Balance</span>
                  <div className="text-2xl font-bold tracking-tight tabular-nums text-foreground">
                    ₹{balanceRupees}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {isZero ? (
                      <span className="text-rose-500 font-medium">Calling paused — add funds</span>
                    ) : isLow ? (
                      <span className="text-amber-600 dark:text-amber-400 font-medium">Low balance (&lt; ₹500)</span>
                    ) : (
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium">Active &amp; ready</span>
                    )}
                  </div>
                </div>
                <div className="p-4 sm:p-5 space-y-1">
                  <span className="text-[11px] font-medium text-muted-foreground">Est. Talk-Time Left</span>
                  <div className="text-2xl font-bold tracking-tight tabular-nums text-foreground">
                    ~{currentMinutesLeft.toLocaleString()} <span className="text-sm font-medium text-muted-foreground">mins</span>
                  </div>
                  <div className="text-[11px] text-muted-foreground tabular-nums">
                    At ₹{currentMinuteRate}/min rate
                  </div>
                </div>
                <div className="p-4 sm:p-5 space-y-1">
                  <span className="text-[11px] font-medium text-muted-foreground">Active Plan</span>
                  <div className="text-lg font-semibold capitalize text-foreground truncate">
                    {isCustomPlan ? "Custom Enterprise" : `${currentPlan} Plan`}
                  </div>
                  <button
                    type="button"
                    onClick={() => !isCustomPlan && setWalletTab("plans")}
                    className="text-[11px] font-medium text-orange-600 dark:text-orange-400 hover:underline cursor-pointer"
                  >
                    {isCustomPlan ? "Enterprise rates active" : "Compare plans →"}
                  </button>
                </div>
              </div>

              {/* Live Transaction Ledger (Grouped by Date, Call-History Density & Shimmer) */}
              <div className="rounded-lg border border-border bg-card overflow-hidden">
                {(() => {
                  const q = txSearch.trim().toLowerCase();
                  const filteredList = q
                    ? currentTransactions.filter((tx) => {
                      const info = formatTransactionDisplay(tx);
                      return (
                        info.label.toLowerCase().includes(q) ||
                        info.badge.toLowerCase().includes(q)
                      );
                    })
                    : currentTransactions;

                  const formatTxDateGroup = (iso: string) => {
                    const d = new Date(iso);
                    const today = new Date();
                    const yesterday = new Date();
                    yesterday.setDate(today.getDate() - 1);
                    const sameDay = (a: Date, b: Date) =>
                      a.getFullYear() === b.getFullYear() &&
                      a.getMonth() === b.getMonth() &&
                      a.getDate() === b.getDate();
                    const formatted = d.toLocaleDateString("en-IN", {
                      weekday: "long",
                      month: "long",
                      day: "numeric",
                      year: "numeric",
                    });
                    if (sameDay(d, today)) return `Today, ${d.toLocaleDateString("en-IN", { month: "long", day: "numeric", year: "numeric" })}`;
                    if (sameDay(d, yesterday)) return `Yesterday, ${d.toLocaleDateString("en-IN", { month: "long", day: "numeric", year: "numeric" })}`;
                    return formatted;
                  };

                  const groupedTx: Array<{ dateLabel: string; items: any[] }> = [];
                  filteredList.forEach((tx) => {
                    const label = formatTxDateGroup(tx.created_at);
                    const last = groupedTx[groupedTx.length - 1];
                    if (last && last.dateLabel === label) last.items.push(tx);
                    else groupedTx.push({ dateLabel: label, items: [tx] });
                  });

                  return (
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow className="bg-muted/20 border-b border-border hover:bg-transparent">
                            <TableHead className="text-xs font-medium text-muted-foreground py-2.5 px-3.5 whitespace-nowrap">Description</TableHead>
                            <TableHead className="text-xs font-medium text-muted-foreground py-2.5 px-3 whitespace-nowrap">Type</TableHead>
                            <TableHead className="text-xs font-medium text-muted-foreground py-2.5 px-3 whitespace-nowrap">Time</TableHead>
                            <TableHead className="text-xs font-medium text-muted-foreground py-2.5 px-3.5 text-right whitespace-nowrap">Amount</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {isLoadingTx ? (
                            Array.from({ length: 8 }).map((_, i) => (
                              <TableRow key={i} className="border-b border-border/40 hover:bg-transparent">
                                <TableCell className="py-2.5 px-3.5"><Skeleton className="h-3.5 w-44" /></TableCell>
                                <TableCell className="py-2.5 px-3"><Skeleton className="h-5 w-20 rounded-md" /></TableCell>
                                <TableCell className="py-2.5 px-3"><Skeleton className="h-3 w-14" /></TableCell>
                                <TableCell className="py-2.5 px-3.5 text-right"><Skeleton className="h-3.5 w-16 ml-auto" /></TableCell>
                              </TableRow>
                            ))
                          ) : filteredList.length === 0 ? (
                            <TableRow>
                              <TableCell colSpan={4} className="text-center text-xs text-muted-foreground py-12">
                                {txCounts.all === 0
                                  ? "No transactions recorded yet."
                                  : "No transactions match this filter."}
                              </TableCell>
                            </TableRow>
                          ) : (
                            groupedTx.map((group) => (
                              <React.Fragment key={group.dateLabel}>
                                <TableRow className="hover:bg-transparent border-y border-orange-500/30">
                                  <TableCell colSpan={4} className="bg-orange-500/10 py-1.5 px-3.5 border-l-4 border-l-orange-500">
                                    <div className="flex items-center gap-2 text-xs">
                                      <span className="font-semibold text-orange-600 dark:text-orange-400">
                                        {group.dateLabel}
                                      </span>
                                      <span className="text-muted-foreground tabular-nums">
                                        · {group.items.length} {group.items.length === 1 ? "entry" : "entries"}
                                      </span>
                                    </div>
                                  </TableCell>
                                </TableRow>
                                {group.items.map((tx) => {
                                  const info = formatTransactionDisplay(tx);
                                  return (
                                    <TableRow key={tx.id} className="border-b border-border/40 last:border-none hover:bg-muted/75 dark:hover:bg-muted/60 transition-colors">
                                      <TableCell className="text-[13px] font-medium text-foreground py-2 px-3.5">
                                        {info.label}
                                      </TableCell>
                                      <TableCell className="py-2 px-3 whitespace-nowrap">
                                        <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium border ${info.badgeClass}`}>
                                          {info.badge}
                                        </span>
                                      </TableCell>
                                      <TableCell className="text-xs text-muted-foreground py-2 px-3 whitespace-nowrap tabular-nums">
                                        {new Date(tx.created_at).toLocaleTimeString("en-IN", {
                                          hour: "2-digit",
                                          minute: "2-digit",
                                        })}
                                      </TableCell>
                                      <TableCell
                                        className={`text-[13px] font-semibold text-right py-2 px-3.5 tabular-nums whitespace-nowrap ${tx.amount_paise > 0
                                            ? "text-emerald-600 dark:text-emerald-400"
                                            : "text-foreground"
                                          }`}
                                      >
                                        {tx.amount_paise > 0 ? "+" : "-"}₹
                                        {(Math.abs(tx.amount_paise) / 100).toLocaleString("en-IN", {
                                          minimumFractionDigits: 2,
                                          maximumFractionDigits: 2,
                                        })}
                                      </TableCell>
                                    </TableRow>
                                  );
                                })}
                              </React.Fragment>
                            ))
                          )}
                        </TableBody>
                      </Table>
                    </div>
                  );
                })()}
              </div>
            </div>

            {/* Floating Bottom Command Pill for Transaction Ledger */}
            <div className="mt-auto sticky bottom-4 z-30 flex justify-center pointer-events-none pt-1">
              <div className="pointer-events-auto max-w-full rounded-xl border border-border bg-card/95 ring-1 ring-black/5 shadow-[0_14px_38px_-6px_rgba(15,23,42,0.22),0_4px_12px_-2px_rgba(15,23,42,0.08)] dark:border-zinc-700/90 dark:bg-zinc-900/95 dark:ring-white/10 dark:shadow-[0_18px_50px_rgba(0,0,0,0.85)] backdrop-blur-md px-2 py-1.5 flex flex-wrap items-center justify-center gap-1.5">
                <div className="flex items-center gap-0.5 rounded-lg bg-muted/70 p-0.5 border border-border/60 overflow-x-auto">
                  {(
                    [
                      { id: "all", label: "All" },
                      { id: "top_up", label: "Deposits" },
                      { id: "call_deduction", label: "Call Charges" },
                      { id: "refund", label: "Refunds" },
                      { id: "grant", label: "Grants" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setFilter(opt.id);
                        setPage(1);
                      }}
                      className={`inline-flex items-center gap-1.5 h-6 px-2.5 rounded-md text-[11px] transition-all cursor-pointer whitespace-nowrap ${filter === opt.id
                          ? "bg-orange-500 text-white font-semibold shadow-xs"
                          : "text-muted-foreground hover:text-foreground hover:bg-background/60 font-medium"
                        }`}
                    >
                      <span>{opt.label}</span>
                      <span className={`text-[10px] tabular-nums ${filter === opt.id ? "text-white/85 font-medium" : "text-muted-foreground/80"}`}>
                        {txCounts[opt.id]}
                      </span>
                    </button>
                  ))}
                </div>

                <div className="relative w-36 sm:w-44">
                  <Search className="h-3 w-3 text-muted-foreground absolute left-2 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={txSearch}
                    onChange={(e) => setTxSearch(e.target.value)}
                    placeholder="Search ledger..."
                    className="h-7 w-full rounded-lg border border-border bg-background pl-6.5 pr-6 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground/20"
                  />
                  {txSearch && (
                    <button
                      type="button"
                      onClick={() => setTxSearch("")}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>

                {totalPages > 1 && (
                  <div className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-background px-1 h-7 text-xs text-muted-foreground">
                    <button
                      type="button"
                      disabled={page === 1 || isLoadingTx}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="inline-flex items-center justify-center h-5 w-5 rounded-md hover:bg-muted hover:text-foreground disabled:opacity-40 cursor-pointer"
                      title="Previous page"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <span className="px-1.5 text-[11px] tabular-nums font-medium text-foreground/85">
                      {page} / {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={page === totalPages || isLoadingTx}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      className="inline-flex items-center justify-center h-5 w-5 rounded-md hover:bg-muted hover:text-foreground disabled:opacity-40 cursor-pointer"
                      title="Next page"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right Sticky Column: Quick Top-Up & Auto-Reload Dock */}
          <div className="xl:sticky xl:top-6 space-y-5">
            {/* Add Funds */}
            <div id="add-funds-card" className="rounded-xl border border-border bg-card overflow-hidden shadow-xs">
              <div className="h-1 w-full bg-gradient-to-r from-orange-500 via-amber-500 to-orange-400" />
              <div className="p-5 space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-foreground">Add Funds</h2>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      Instant top-up via UPI, cards, or net banking
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-md bg-orange-500/10 border border-orange-500/25 px-2 py-0.5 text-[10px] font-semibold text-orange-600 dark:text-orange-400 shrink-0">
                    <Zap className="h-3 w-3" />
                    Instant
                  </span>
                </div>

                {/* Quick Presets */}
                <div className="space-y-1.5">
                  <label className="text-[11px] font-medium text-muted-foreground">Preset Amount</label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                    {quickPresets.map((amt) => {
                      const isSelected = topupAmount === String(amt);
                      return (
                        <button
                          key={amt}
                          type="button"
                          onClick={() => setTopupAmount(String(amt))}
                          className={`px-2.5 py-2 rounded-lg text-xs font-semibold border transition-all text-center cursor-pointer tabular-nums ${isSelected
                              ? "border-orange-500 bg-orange-500 text-white shadow-xs"
                              : "border-border/80 hover:border-orange-500/50 bg-background text-foreground"
                            }`}
                        >
                          ₹{amt.toLocaleString()}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Custom Input */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[11px] font-medium text-muted-foreground">Custom Amount</label>
                    {isActivationNeeded && (
                      <span className="text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                        Min. ₹{minTopup.toLocaleString()}
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-muted-foreground font-semibold">₹</span>
                    <Input
                      type="number"
                      min={minTopup}
                      value={topupAmount}
                      onChange={(e) => setTopupAmount(e.target.value)}
                      placeholder={`Minimum ₹${minTopup.toLocaleString()}`}
                      className="pl-8 h-9 rounded-lg text-sm font-semibold tabular-nums bg-background border-border"
                    />
                  </div>
                  {isActivationNeeded && parseInt(topupAmount || "0") < minTopup && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400 font-medium">
                      A minimum deposit of ₹{minTopup.toLocaleString()} is required to activate your workspace lines.
                    </p>
                  )}
                </div>

                {/* Collapsible Optional GSTIN Input for B2B ITC */}
                {!showGstinInput && !buyerGstin ? (
                  <button
                    type="button"
                    onClick={() => setShowGstinInput(true)}
                    className="text-[11px] font-medium text-muted-foreground hover:text-orange-600 dark:hover:text-orange-400 transition-colors cursor-pointer"
                  >
                    + Add B2B GSTIN for Input Tax Credit (Optional)
                  </button>
                ) : (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-[11px] font-medium text-muted-foreground">GSTIN (B2B ITC)</label>
                      <button
                        type="button"
                        onClick={() => {
                          setBuyerGstin("");
                          setShowGstinInput(false);
                        }}
                        className="text-[10px] text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        Remove
                      </button>
                    </div>
                    <Input
                      type="text"
                      value={buyerGstin}
                      onChange={(e) => setBuyerGstin(e.target.value.toUpperCase())}
                      placeholder="e.g. 20AAACB1234A1Z5"
                      maxLength={15}
                      className="h-9 rounded-lg text-xs uppercase bg-background border-border font-mono tracking-wider"
                    />
                    {buyerGstin.trim().length > 0 && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(buyerGstin.trim()) && (
                      <p className="text-[11px] text-amber-600 dark:text-amber-400 font-medium">
                        Enter a valid 15-character Indian GSTIN or remove.
                      </p>
                    )}
                  </div>
                )}

                {/* Unified Order Summary & Call Capacity Card */}
                {parsedTopupAmount > 0 && (
                  <div className="rounded-xl border border-orange-500/20 bg-orange-500/[0.04] p-3.5 space-y-2">
                    <div className="flex justify-between items-center text-xs text-muted-foreground">
                      <span>Checkout Total (incl. GST)</span>
                      <span className="font-medium text-foreground tabular-nums">₹{parsedTopupAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                    <div className="flex justify-between items-center text-xs text-muted-foreground">
                      <span className="flex items-center gap-1.5">
                        <span>18% GST</span>
                        <span className="text-[10px] bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 px-1.5 py-0.5 rounded font-medium">ITC Eligible</span>
                      </span>
                      <span className="font-medium text-foreground tabular-nums">-₹{parsedTaxRupees.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                    <div className="h-px w-full bg-border/60" />
                    <div className="flex justify-between items-center">
                      <span className="text-xs font-semibold text-foreground">Credits Added</span>
                      <span className="text-base font-bold text-foreground tabular-nums">₹{parsedNetCreditsRupees.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                    {estimatedMinutes > 0 && (
                      <div className="flex items-center justify-between pt-1 border-t border-orange-500/15 text-[11px]">
                        <span className="text-muted-foreground">Estimated Talk-Time</span>
                        <span className="font-semibold text-orange-600 dark:text-orange-400 tabular-nums">
                          ~{estimatedMinutes.toLocaleString()} mins @ ₹{currentMinuteRate}/min
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Submit */}
                <Button
                  onClick={() => handleTopup(false)}
                  disabled={
                    !topupAmount ||
                    parseInt(topupAmount) < minTopup ||
                    isProcessing ||
                    (buyerGstin.trim().length > 0 && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(buyerGstin.trim()))
                  }
                  className="w-full h-10 rounded-lg text-xs font-semibold bg-orange-500 hover:bg-orange-600 text-white shadow-xs cursor-pointer"
                >
                  {isProcessing
                    ? "Opening Checkout..."
                    : isActivationNeeded
                      ? `Pay ₹${parsedTopupAmount > 0 ? parsedTopupAmount.toLocaleString('en-IN') : "0"} & Activate Workspace`
                      : `Pay ₹${parsedTopupAmount > 0 ? parsedTopupAmount.toLocaleString('en-IN') : "0"} · Add ₹${parsedNetCreditsRupees.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Credits`}
                </Button>
              </div>
            </div>

            {/* Auto-Reload Settings */}
            <div className="rounded-xl border border-border bg-card p-5 space-y-4 shadow-xs">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-foreground">Auto-Reload</h2>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Automatically recharge your account when it falls below a threshold.
                  </p>
                </div>
                <Switch
                  checked={autoRechargeEnabled}
                  onCheckedChange={setAutoRechargeEnabled}
                  disabled={isSubOrg}
                />
              </div>

              {isSubOrg && (
                <div className="p-3 rounded-lg bg-muted/60 border border-border/50 text-xs text-muted-foreground leading-relaxed">
                  <span className="font-semibold text-foreground">Sub-Organization:</span> Payment methods and auto-reload configurations are centrally managed and billed to your Master Organization.
                </div>
              )}

              <div className="space-y-4 pt-1">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">Trigger when balance drops below</label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">₹</span>
                    <Input
                      type="number"
                      disabled={!autoRechargeEnabled || isSubOrg}
                      value={threshold}
                      onChange={(e) => setThreshold(e.target.value)}
                      className="pl-7 h-9 text-xs rounded-lg bg-background"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">Amount to recharge</label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">₹</span>
                    <Input
                      type="number"
                      disabled={!autoRechargeEnabled || isSubOrg}
                      value={rechargeAmount}
                      onChange={(e) => setRechargeAmount(e.target.value)}
                      className="pl-7 h-9 text-xs rounded-lg bg-background"
                    />
                  </div>
                </div>

                {/* Saved Card Section */}
                <div className="pt-2 border-t border-border/50">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">Payment Method</span>
                    {isSubOrg ? (
                      <span className="text-xs text-muted-foreground italic">
                        Managed by Master Organization
                      </span>
                    ) : hasSavedCard ? (
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                          <Check className="h-3 w-3" /> Card on file
                        </span>
                        <button
                          type="button"
                          onClick={handleRemoveCard}
                          className="text-[11px] text-muted-foreground hover:text-destructive underline ml-1"
                        >
                          Remove
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleAddCard(false)}
                        className="text-xs font-medium text-foreground hover:underline"
                      >
                        + Add Card
                      </button>
                    )}
                  </div>
                </div>

                <Button
                  onClick={handleSaveAutoRecharge}
                  disabled={isSubOrg || isSavingRecharge || (autoRechargeEnabled && !hasSavedCard)}
                  variant="outline"
                  className="w-full h-9 rounded-lg text-xs font-medium border-border/80"
                >
                  {isSubOrg
                    ? "Managed by Master Organization"
                    : isSavingRecharge
                      ? "Saving..."
                      : "Save Auto-Reload Settings"}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Plan Selection Section */}
      {walletTab === "plans" && !isCustomPlan && (
        <div className="space-y-4">
          <div>
            <h2 className="text-base font-semibold text-foreground">Calling Plans & Capacity</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Choose the tier that matches your call volume and language requirements.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              {
                key: "shuru",
                name: "Shuru",
                tag: "India · Standard",
                rate: "₹5",
                deposit: "Min. ₹5,000 deposit",
                stack: "Swadeshi Stack",
                description: "India-first calling for Hindi, Hinglish & Indian English.",
                features: [
                  "3 concurrent calling channels",
                  "1 dedicated phone number",
                  "Standard pacing (≥ 1.2s)",
                  "Samajh · Awaaz · Guru",
                ],
                highlight: false,
              },
              {
                key: "tez",
                name: "Tez",
                tag: "Most Popular",
                rate: "₹7",
                deposit: "Min. ₹7,000 deposit",
                stack: "Swadeshi Pro Stack",
                description: "Ultra-low latency India calling with ambient audio.",
                features: [
                  "10 concurrent calling channels",
                  "1 dedicated phone number",
                  "Low latency + Ambient Audio",
                  "Samajh · Awaaz · Guru",
                ],
                highlight: true,
              },
              {
                key: "safar",
                name: "Safar",
                tag: "Global · Standard",
                rate: "₹9",
                deposit: "Min. ₹8,000 deposit",
                stack: "Passport Stack",
                description: "Global calling for US, UK, UAE & international English.",
                features: [
                  "5 concurrent calling channels",
                  "1 dedicated phone number",
                  "Standard pacing (≥ 1.2s)",
                  "Clarity · Echo · Guru",
                ],
                highlight: false,
              },
              {
                key: "vishwa",
                name: "Vishwa",
                tag: "Global · Pro",
                rate: "₹12",
                deposit: "Min. ₹10,000 deposit",
                stack: "Passport Pro Stack",
                description: "High-speed global calling with ambient audio.",
                features: [
                  "15 concurrent calling channels",
                  "2 dedicated phone numbers",
                  "Low latency + Ambient Audio",
                  "Clarity · Echo · Guru",
                ],
                highlight: false,
              },
            ].map((p) => {
              const isCurrent = subscription?.tier === p.key;
              return (
                <div
                  key={p.key}
                  className={`rounded-2xl border p-5 flex flex-col justify-between space-y-5 transition-colors ${isCurrent
                      ? "border-primary bg-primary/[0.03] ring-1 ring-primary/25"
                      : p.highlight
                        ? "border-foreground/40 bg-card shadow-sm"
                        : "border-border/70 bg-card hover:border-foreground/30"
                    }`}
                >
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded-md bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        {p.tag}
                      </span>
                      {isCurrent && (
                        <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-[10px] font-semibold text-primary">
                          Current Plan
                        </span>
                      )}
                    </div>

                    <div>
                      <h3 className="text-lg font-bold tracking-tight text-foreground">{p.name}</h3>
                      <div className="mt-1 flex items-baseline gap-1">
                        <span className="text-2xl font-bold tracking-tight text-foreground">{p.rate}</span>
                        <span className="text-xs text-muted-foreground">/ min</span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">{p.deposit}</div>
                    </div>

                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {p.description}
                    </p>

                    <div className="rounded-lg bg-muted/50 px-2.5 py-1.5 text-[11px] font-semibold text-foreground">
                      Includes: {p.stack}
                    </div>

                    <div className="pt-2 border-t border-border/50 space-y-2 text-xs">
                      {p.features.map((feat) => (
                        <div key={feat} className="flex items-center gap-2 text-muted-foreground">
                          <Check className="h-3.5 w-3.5 text-primary shrink-0" />
                          <span>{feat}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {!isCurrent && (
                    <Button
                      onClick={() => setSelectedTierToSwitch(p.key)}
                      variant={p.highlight ? "default" : "outline"}
                      size="sm"
                      className={`w-full text-xs font-semibold rounded-lg ${p.highlight ? "bg-foreground text-background hover:bg-foreground/90" : ""
                        }`}
                    >
                      Switch to {p.name}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Tab 4: Sub-Organizations Management Section */}
      {walletTab === "suborgs" && !isSubOrg && subOrgs.length > 0 && (
        <div className="rounded-xl border border-border/70 bg-card p-5 sm:p-6 shadow-2xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border/50">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-semibold text-foreground">Sub-Organization Spending & Concurrency Controls</h3>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-primary/10 text-primary">
                  {subOrgs.length} Connected Sub-Orgs
                </span>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                Manage monthly spending caps and concurrency limits for client workspaces connected to your shared wallet.
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="border-border/40 hover:bg-transparent">
                  <TableHead className="text-xs font-medium text-muted-foreground py-3">Sub-Organization</TableHead>
                  <TableHead className="text-xs font-medium text-muted-foreground py-3">Month-to-Date Spend</TableHead>
                  <TableHead className="text-xs font-medium text-muted-foreground py-3">Monthly Cap</TableHead>
                  <TableHead className="text-xs font-medium text-muted-foreground py-3">Concurrent Channels</TableHead>
                  <TableHead className="text-xs font-medium text-muted-foreground py-3">Status</TableHead>
                  <TableHead className="text-xs font-medium text-muted-foreground py-3 text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {subOrgs.map((so) => {
                  const spendRupees = (so.current_month_spend_paise || 0) / 100;
                  const capRupees = so.monthly_spending_cap_paise ? so.monthly_spending_cap_paise / 100 : null;
                  const pct = capRupees ? Math.min(100, Math.round((spendRupees / capRupees) * 100)) : 0;

                  return (
                    <TableRow key={so.id} className="border-border/30 hover:bg-muted/20">
                      <TableCell className="py-3">
                        <div>
                          <div className="text-xs font-semibold text-foreground">{so.company_name}</div>
                          <div className="text-[11px] text-muted-foreground">Org ID: #{so.dograh_org_id} {so.contact_email ? `· ${so.contact_email}` : ""}</div>
                        </div>
                      </TableCell>
                      <TableCell className="py-3">
                        <div className="text-xs font-medium text-foreground">
                          ₹{spendRupees.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                        </div>
                        {capRupees && (
                          <div className="w-24 bg-muted rounded-full h-1 mt-1 overflow-hidden">
                            <div
                              className={`h-1 rounded-full ${so.is_blocked_by_cap ? "bg-rose-500" : "bg-primary"}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="py-3 text-xs text-foreground">
                        {capRupees ? `₹${capRupees.toLocaleString("en-IN")}` : <span className="text-muted-foreground italic">No cap</span>}
                      </TableCell>
                      <TableCell className="py-3 text-xs text-foreground">
                        {so.concurrent_call_limit ? `${so.concurrent_call_limit} calls` : <span className="text-muted-foreground italic">Fleet Default</span>}
                      </TableCell>
                      <TableCell className="py-3">
                        {so.is_blocked_by_cap ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold bg-rose-500/10 text-rose-600 border border-rose-500/20">
                            Cap Exceeded
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-emerald-500/10 text-emerald-600 border border-emerald-500/20">
                            Active
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="py-3 text-right">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setEditingSubOrg(so);
                            setEditCapRupees(so.monthly_spending_cap_paise ? String(so.monthly_spending_cap_paise / 100) : "");
                            setEditConcurrencyLimit(so.concurrent_call_limit ? String(so.concurrent_call_limit) : "");
                          }}
                          className="h-7 text-xs px-2.5 rounded-lg border-border/80 hover:bg-muted"
                        >
                          Configure Caps
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </div>
      )}

      {/* Tab: Transactions */}
      {walletTab === "transactions" && (
        <div className="rounded-lg border border-border bg-card p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border/60">
            <div>
              <h2 className="text-base font-semibold text-foreground">Transaction History</h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                Deposits, call deductions, refunds, and credits
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "top_up", label: "Deposits" },
                  { id: "call_deduction", label: "Call Usage" },
                  { id: "refund", label: "Refunds" },
                  { id: "grant", label: "Grants" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setFilter(opt.id);
                    setPage(1);
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5 ${filter === opt.id
                      ? "bg-foreground text-background"
                      : "bg-muted/50 text-muted-foreground hover:text-foreground hover:bg-muted"
                    }`}
                >
                  <span>{opt.label}</span>
                  <span className={`text-[10px] tabular-nums ${filter === opt.id ? "opacity-75" : "text-muted-foreground"}`}>
                    {txCounts[opt.id]}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="border-border/40 hover:bg-transparent">
                  <TableHead className="text-xs font-medium text-muted-foreground py-3">Date &amp; Time</TableHead>
                  <TableHead className="text-xs font-medium text-muted-foreground py-3">Type</TableHead>
                  <TableHead className="text-xs font-medium text-muted-foreground py-3">Description</TableHead>
                  <TableHead className="text-xs font-medium text-muted-foreground py-3 text-right">Amount</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {currentTransactions.map((tx) => {
                  const info = formatTransactionDisplay(tx);
                  return (
                    <TableRow key={tx.id} className="border-border/30 hover:bg-muted/20">
                      <TableCell className="text-xs text-muted-foreground py-3 whitespace-nowrap tabular-nums">
                        {new Date(tx.created_at).toLocaleString("en-IN", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                          hour: "numeric",
                          minute: "2-digit",
                        })}
                      </TableCell>
                      <TableCell className="py-3 whitespace-nowrap">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium border ${info.badgeClass}`}>
                          {info.badge}
                        </span>
                      </TableCell>
                      <TableCell className="text-xs font-medium text-foreground py-3">
                        {info.label}
                      </TableCell>
                      <TableCell
                        className={`text-xs font-semibold text-right py-3 tabular-nums ${tx.amount_paise > 0
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-foreground"
                          }`}
                      >
                        {tx.amount_paise > 0 ? "+" : "-"}₹
                        {(Math.abs(tx.amount_paise) / 100).toLocaleString("en-IN", {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2
                        })}
                      </TableCell>
                    </TableRow>
                  );
                })}
                {isLoadingTx ? (
                  <TableRow>
                    <TableCell colSpan={4} className="text-center text-xs text-muted-foreground py-8">
                      Loading transactions...
                    </TableCell>
                  </TableRow>
                ) : currentTransactions.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={4} className="text-center text-xs text-muted-foreground py-8">
                      {txCounts.all === 0
                        ? "No transactions recorded yet."
                        : "No transactions match this filter."}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>

          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/40 text-xs">
              <span className="text-muted-foreground tabular-nums">
                Page {page} of {totalPages} ({txTotal.toLocaleString()} total)
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage(1)}
                  disabled={page === 1 || isLoadingTx}
                  className="h-7 text-xs px-2"
                >
                  First
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page === 1 || isLoadingTx}
                  className="h-7 text-xs"
                >
                  Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page === totalPages || isLoadingTx}
                  className="h-7 text-xs"
                >
                  Next
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage(totalPages)}
                  disabled={page === totalPages || isLoadingTx}
                  className="h-7 text-xs px-2"
                >
                  Last
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab: Tax Invoices */}
      {walletTab === "invoices" && (
        <div className="rounded-lg border border-border bg-card p-5 sm:p-6 space-y-4">
          <div className="pb-3 border-b border-border/60">
            <h2 className="text-base font-semibold text-foreground">Tax Invoices</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Download GST-compliant PDF receipts for your deposits
            </p>
          </div>

          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="border-border/40 hover:bg-transparent">
                  <TableHead className="text-xs font-medium text-muted-foreground py-3">Date</TableHead>
                  <TableHead className="text-xs font-medium text-muted-foreground py-3">Invoice Number</TableHead>
                  <TableHead className="text-xs font-medium text-muted-foreground py-3">Amount</TableHead>
                  <TableHead className="text-xs font-medium text-muted-foreground py-3">Status</TableHead>
                  <TableHead className="text-xs font-medium text-muted-foreground py-3 text-right">Receipt</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invoices.map((inv) => (
                  <TableRow key={inv.id} className="border-border/30 hover:bg-muted/20">
                    <TableCell className="text-xs text-muted-foreground py-3">
                      {new Date(inv.created_at).toLocaleDateString("en-IN", {
                        day: "numeric",
                        month: "short",
                        year: "numeric"
                      })}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-foreground py-3">
                      {inv.invoice_number}
                    </TableCell>
                    <TableCell className="text-xs font-semibold text-foreground py-3 tabular-nums">
                      ₹{(inv.amount_paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                    </TableCell>
                    <TableCell className="text-xs py-3">
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                        {inv.status}
                      </span>
                    </TableCell>
                    <TableCell className="text-right py-3">
                      <a
                        href={`/invoice/${inv.id}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
                      >
                        <Download className="h-3 w-3" />
                        <span>PDF</span>
                      </a>
                    </TableCell>
                  </TableRow>
                ))}
                {invoices.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center text-xs text-muted-foreground py-8">
                      No invoices generated yet.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </div>
      )}

      {/* Switch Plan Confirmation Modal */}
      {selectedTierToSwitch && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-in fade-in duration-150">
          <div className="bg-card border border-border rounded-xl max-w-sm w-full p-6 shadow-xl space-y-4 animate-in zoom-in-95 duration-150">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-foreground">Confirm Plan Switch</h3>
              <p className="text-xs text-muted-foreground">
                Switching to the <span className="font-semibold text-foreground capitalize">{selectedTierToSwitch}</span> plan updates your per-minute rate and concurrency limits immediately.
              </p>
            </div>

            <div className="bg-muted/40 p-3 rounded-lg text-xs space-y-2 border border-border/40 text-muted-foreground">
              <div className="flex justify-between">
                <span>New Call Rate:</span>
                <span className="font-semibold text-foreground">
                  ₹{selectedTierToSwitch === "pro" ? "18.00" : "6.00"} / min
                </span>
              </div>
              <div className="flex justify-between">
                <span>Concurrent Channels:</span>
                <span className="font-semibold text-foreground">
                  {selectedTierToSwitch === "pro" ? "10 call lines" : "2 call lines"}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Available Balance:</span>
                <span className="font-semibold text-foreground">₹{balanceRupees}</span>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                onClick={() => setSelectedTierToSwitch(null)}
                variant="outline"
                size="sm"
                className="h-8 text-xs font-medium rounded-lg"
                disabled={isRequestingUpgrade}
              >
                Cancel
              </Button>
              <Button
                onClick={async () => {
                  await handleUpgradeRequest(selectedTierToSwitch);
                  setSelectedTierToSwitch(null);
                }}
                size="sm"
                className="h-8 text-xs font-semibold rounded-lg bg-foreground text-background hover:bg-foreground/90"
                disabled={isRequestingUpgrade}
              >
                {isRequestingUpgrade ? "Updating..." : "Confirm Switch"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Sub-Organization Limits Dialog */}
      <Dialog open={Boolean(editingSubOrg)} onOpenChange={(open) => !open && setEditingSubOrg(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm font-semibold">
              Configure Sub-Organization Controls
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Set monthly spending caps and concurrency limits for <span className="font-semibold text-foreground">{editingSubOrg?.company_name}</span> (Org #{editingSubOrg?.dograh_org_id}).
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">Monthly Spending Cap (₹)</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground font-medium">₹</span>
                <Input
                  type="number"
                  min="0"
                  step="100"
                  placeholder="e.g. 10000 (Leave empty or 0 for unlimited)"
                  value={editCapRupees}
                  onChange={(e) => setEditCapRupees(e.target.value)}
                  className="pl-7 h-9 text-xs rounded-lg bg-background"
                />
              </div>
              <p className="text-[11px] text-muted-foreground">
                When reached, outbound campaigns and agent calls for this sub-org are paused until the 1st of next month.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">Max Concurrent Calls</label>
              <Input
                type="number"
                min="1"
                placeholder="e.g. 5 (Leave empty for fleet default)"
                value={editConcurrencyLimit}
                onChange={(e) => setEditConcurrencyLimit(e.target.value)}
                className="h-9 text-xs rounded-lg bg-background"
              />
              <p className="text-[11px] text-muted-foreground">
                Restricts simultaneous live calls to prevent this sub-org from exhausting the agency channel capacity.
              </p>
            </div>

            {saveLimitsSuccess && (
              <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-600 dark:text-emerald-400 font-medium flex items-center gap-2">
                <Check className="w-4 h-4" /> Limits updated successfully!
              </div>
            )}
          </div>

          <DialogFooter className="flex sm:justify-end gap-2 pt-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setEditingSubOrg(null)}
              className="text-xs h-8 rounded-lg"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={isSavingLimits}
              onClick={handleSaveSubOrgLimits}
              className="text-xs h-8 rounded-lg bg-foreground text-background hover:bg-foreground/90"
            >
              {isSavingLimits ? "Saving..." : "Save Limits"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
