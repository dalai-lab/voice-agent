"use client";

import React from "react";
import Link from "next/link";
import {
  ArrowRight,
  Brain,
  Check,
  Ear,
  Globe,
  Mic,
  Phone,
  ShieldCheck,
  Sparkles,
  Volume2,
  Zap,
} from "lucide-react";

import { Navbar } from "@/components/landing-page/Navbar";
import { HeroVoiceOrb } from "@/components/landing-page/HeroVoiceOrb";
import { FooterCtaSection } from "@/components/landing-page/FooterCtaSection";

interface PlanItem {
  id: string;
  name: string;
  badge: string;
  popular?: boolean;
  rate: string;
  deposit: string;
  stack: string;
  models: string;
  summary: string;
  features: string[];
}

const PLANS: PlanItem[] = [
  {
    id: "shuru",
    name: "Shuru",
    badge: "India · Standard",
    rate: "₹5",
    deposit: "Min. ₹5,000 deposit",
    stack: "Swadeshi Stack",
    models: "Samajh · Awaaz · Guru",
    summary: "Built for teams launching Indian voice operations with predictable pricing.",
    features: [
      "3 concurrent calls",
      "1 phone number included",
      "Standard pacing (≥ 1.2s)",
      "Hindi, Hinglish & regional voices",
    ],
  },
  {
    id: "tez",
    name: "Tez",
    badge: "Most Popular",
    popular: true,
    rate: "₹7",
    deposit: "Min. ₹7,000 deposit",
    stack: "Swadeshi Pro Stack",
    models: "Samajh · Awaaz · Guru",
    summary: "Low-latency Indian voice agents with natural ambient audio for high-volume teams.",
    features: [
      "10 concurrent calls",
      "1 phone number included",
      "Low latency + Ambient Audio",
      "Priority Indian voice routing",
    ],
  },
  {
    id: "safar",
    name: "Safar",
    badge: "Global · Standard",
    rate: "₹9",
    deposit: "Min. ₹8,000 deposit",
    stack: "Passport Stack",
    models: "Clarity · Echo · Guru",
    summary: "Reliable international voice operations across global accents and languages.",
    features: [
      "5 concurrent calls",
      "1 phone number included",
      "Standard pacing (≥ 1.2s)",
      "US, UK, AU & European voices",
    ],
  },
  {
    id: "vishwa",
    name: "Vishwa",
    badge: "Global · Pro",
    rate: "₹12",
    deposit: "Min. ₹10,000 deposit",
    stack: "Passport Pro Stack",
    models: "Clarity · Echo · Guru",
    summary: "Maximum concurrency and ultra-low latency for global enterprise deployments.",
    features: [
      "15 concurrent calls",
      "2 phone numbers included",
      "Low latency + Ambient Audio",
      "Multi-region global voice quality",
    ],
  },
];

const STACKS = [
  {
    name: "Swadeshi & Swadeshi Pro",
    region: "India-First",
    pipeline: "Samajh (Listener) → Guru (Brain) → Awaaz (Voice)",
    description:
      "Engineered for Indian phone networks, Hinglish conversations, and regional accents. Choose Standard for steady pacing or Pro for low-latency responses with ambient audio.",
    plans: "Included in Shuru & Tez",
  },
  {
    name: "Passport & Passport Pro",
    region: "Global",
    pipeline: "Clarity (Listener) → Guru (Brain) → Echo (Voice)",
    description:
      "Built for international teams serving customers across the US, UK, Europe, and APAC. Choose Standard for predictable pacing or Pro for maximum speed and realism.",
    plans: "Included in Safar & Vishwa",
  },
];

export default function PlansPage() {
  return (
    <div className="min-h-screen bg-black text-white font-sans selection:bg-orange-500 selection:text-white">
      <div className="border-b border-white/10">
        <Navbar />
      </div>

      {/* Hero */}
      <section className="pt-20 pb-14 px-4 sm:px-6 border-b border-white/10">
        <div className="max-w-6xl mx-auto">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/5 border border-white/10 text-xs font-medium text-zinc-300 mb-6">
            <Sparkles className="w-3.5 h-3.5 text-orange-400" />
            Talkar Plans &amp; Models
          </div>
          <h1 className="text-4xl sm:text-5xl lg:text-6xl font-semibold tracking-tight text-white max-w-3xl leading-[1.1]">
            Simple, transparent pricing.{" "}
            <span className="text-zinc-400">Purpose-built voice models.</span>
          </h1>
          <p className="mt-5 text-base sm:text-lg text-zinc-400 max-w-2xl leading-relaxed">
            Pay only for the minutes you use. Every plan pairs our conversational brain{" "}
            <span className="text-white font-medium">Guru</span> with dedicated Indian or global
            voice and listening models.
          </p>
        </div>
      </section>

      {/* Plans Grid */}
      <section className="py-16 sm:py-20 px-4 sm:px-6 border-b border-white/10">
        <div className="max-w-6xl mx-auto">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-10">
            <div>
              <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white">
                Choose your plan
              </h2>
              <p className="mt-1.5 text-sm text-zinc-400">
                No hidden fees. Top up your wallet and scale concurrent calls anytime.
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              All plans include dashboard, analytics &amp; call recordings
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
            {PLANS.map((plan) => (
              <div
                key={plan.id}
                className={`rounded-2xl p-6 flex flex-col justify-between border transition-colors ${
                  plan.popular
                    ? "bg-zinc-900/90 border-orange-500/60"
                    : "bg-zinc-950 border-white/10 hover:border-white/20"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2 mb-4">
                    <h3 className="text-xl font-semibold text-white">{plan.name}</h3>
                    <span
                      className={`text-[11px] font-medium px-2.5 py-0.5 rounded-full border ${
                        plan.popular
                          ? "bg-orange-500/15 text-orange-300 border-orange-500/30"
                          : "bg-white/5 text-zinc-300 border-white/10"
                      }`}
                    >
                      {plan.badge}
                    </span>
                  </div>

                  <div className="flex items-baseline gap-1.5">
                    <span className="text-4xl font-semibold tracking-tight text-white">
                      {plan.rate}
                    </span>
                    <span className="text-sm text-zinc-400">/ min</span>
                  </div>
                  <p className="mt-1 text-xs text-zinc-400">{plan.deposit}</p>

                  <div className="mt-5 pt-4 border-t border-white/10">
                    <div className="text-xs font-medium text-white">{plan.stack}</div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">{plan.models}</div>
                  </div>

                  <p className="mt-4 text-xs text-zinc-400 leading-relaxed">{plan.summary}</p>

                  <ul className="mt-5 space-y-2.5">
                    {plan.features.map((feat) => (
                      <li key={feat} className="flex items-start gap-2 text-xs text-zinc-300">
                        <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <Link
                  href="/handler/sign-up"
                  className={`mt-7 w-full inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold transition-colors ${
                    plan.popular
                      ? "bg-white text-black hover:bg-zinc-200"
                      : "bg-white/10 text-white hover:bg-white/15 border border-white/10"
                  }`}
                >
                  Get Started
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Split 1: Left = Meet Guru, Right = Intelligence Visual */}
      <section className="py-16 sm:py-24 px-4 sm:px-6 border-b border-white/10">
        <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          <div className="lg:col-span-6">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-orange-300 mb-3">
              <Brain className="w-4 h-4" />
              Conversational Intelligence
            </div>
            <h2 className="text-3xl sm:text-4xl font-semibold tracking-tight text-white">
              Meet Guru
            </h2>
            <p className="mt-4 text-base text-zinc-400 leading-relaxed">
              Guru is the brain behind every Talkar call. It understands customer intent, follows
              your exact business rules, and executes real-time actions mid-conversation — without
              sounding scripted.
            </p>
            <ul className="mt-6 space-y-3">
              {[
                "Handles interruptions, context switches, and multi-turn memory",
                "Triggers live bookings, CRM updates, and WhatsApp links mid-call",
                "Consistent, reliable reasoning across Indian and global languages",
              ].map((item) => (
                <li key={item} className="flex items-start gap-2.5 text-sm text-zinc-300">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="lg:col-span-6">
            <div className="rounded-2xl bg-zinc-950 border border-white/10 p-6 sm:p-8">
              <div className="flex items-center justify-between pb-5 border-b border-white/10">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-orange-500/15 border border-orange-500/30 flex items-center justify-center">
                    <Brain className="w-4 h-4 text-orange-400" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-white">Guru</div>
                    <div className="text-xs text-zinc-400">Live Call Assistant</div>
                  </div>
                </div>
                <span className="text-xs text-emerald-300 font-medium">Always on</span>
              </div>

              <div className="mt-6 space-y-4">
                <div className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-white/10 px-4 py-3 text-sm text-zinc-100">
                    “Hey, can you move my appointment to tomorrow at 4 PM?”
                  </div>
                </div>

                <div className="flex justify-start">
                  <div className="max-w-[85%] rounded-2xl rounded-bl-sm bg-zinc-900 border border-white/10 px-4 py-3 text-sm text-zinc-200">
                    “Done! I’ve rescheduled you for tomorrow at 4:00 PM and sent a confirmation on WhatsApp.”
                  </div>
                </div>
              </div>

              <div className="mt-6 pt-5 border-t border-white/10 flex flex-wrap gap-2">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/5 border border-white/10 text-xs text-zinc-300">
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  Calendar updated
                </span>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/5 border border-white/10 text-xs text-zinc-300">
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  WhatsApp confirmation sent
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Split 2: Left = Live Voice Orb, Right = Meet Our Voices (Awaaz & Echo) */}
      <section className="py-16 sm:py-24 px-4 sm:px-6 border-b border-white/10">
        <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          <div className="lg:col-span-6 order-2 lg:order-1">
            <div className="rounded-2xl bg-zinc-950 border border-white/10 p-4 sm:p-6">
              <HeroVoiceOrb orbOnly />
            </div>
          </div>

          <div className="lg:col-span-6 order-1 lg:order-2">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-orange-300 mb-3">
              <Volume2 className="w-4 h-4" />
              Expressive Voice Synthesis
            </div>
            <h2 className="text-3xl sm:text-4xl font-semibold tracking-tight text-white">
              Meet Our Voices
            </h2>
            <p className="mt-4 text-base text-zinc-400 leading-relaxed">
              Natural, human-sounding voices tuned for real phone lines — not robotic text-to-speech.
              Pick Indian or international voices depending on your customers.
            </p>

            <div className="mt-6 space-y-4">
              <div className="rounded-xl bg-zinc-950 border border-white/10 p-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">Awaaz · Indian Voices</h3>
                  <span className="text-[11px] text-zinc-400">Shuru &amp; Tez</span>
                </div>
                <p className="mt-1.5 text-xs text-zinc-400 leading-relaxed">
                  Warm, expressive Hindi, Hinglish, and regional voices built for Indian telephony.
                </p>
              </div>

              <div className="rounded-xl bg-zinc-950 border border-white/10 p-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">Echo · International Voices</h3>
                  <span className="text-[11px] text-zinc-400">Safar &amp; Vishwa</span>
                </div>
                <p className="mt-1.5 text-xs text-zinc-400 leading-relaxed">
                  Studio-grade US, UK, Australian, Spanish, French, and German voices for global
                  teams.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Listeners & Stacks */}
      <section className="py-16 sm:py-20 px-4 sm:px-6 border-b border-white/10">
        <div className="max-w-6xl mx-auto">
          <div className="mb-10">
            <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white">
              Listeners &amp; Stacks
            </h2>
            <p className="mt-1.5 text-sm text-zinc-400">
              Dedicated speech recognition (<span className="text-white">Samajh</span> for India,{" "}
              <span className="text-white">Clarity</span> for Global) paired with Guru and your
              chosen voice.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 mb-6">
            <div className="rounded-2xl bg-zinc-950 border border-white/10 p-6">
              <div className="flex items-center gap-2.5 mb-2">
                <Ear className="w-4 h-4 text-orange-400" />
                <h3 className="text-base font-semibold text-white">Samajh · Indian Listener</h3>
              </div>
              <p className="text-sm text-zinc-400 leading-relaxed">
                Tuned for Hindi, Hinglish, and Indian regional accents even on noisy mobile lines.
              </p>
            </div>
            <div className="rounded-2xl bg-zinc-950 border border-white/10 p-6">
              <div className="flex items-center gap-2.5 mb-2">
                <Mic className="w-4 h-4 text-orange-400" />
                <h3 className="text-base font-semibold text-white">Clarity · Global Listener</h3>
              </div>
              <p className="text-sm text-zinc-400 leading-relaxed">
                Fast, accurate speech recognition across international English and global languages.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {STACKS.map((stack) => (
              <div
                key={stack.name}
                className="rounded-2xl bg-zinc-950 border border-white/10 p-6 flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <span className="text-xs font-medium text-orange-300">{stack.region}</span>
                    <span className="text-xs text-zinc-400">{stack.plans}</span>
                  </div>
                  <h3 className="text-xl font-semibold text-white">{stack.name}</h3>
                  <div className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white/5 border border-white/10 text-xs font-mono text-zinc-200">
                    <Zap className="w-3.5 h-3.5 text-orange-400 shrink-0" />
                    {stack.pipeline}
                  </div>
                  <p className="mt-4 text-sm text-zinc-400 leading-relaxed">{stack.description}</p>
                </div>

                <div className="mt-6 pt-4 border-t border-white/10 flex items-center justify-between text-xs text-zinc-400">
                  <span className="inline-flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-zinc-500" />
                    Ready for inbound &amp; outbound
                  </span>
                  <Link
                    href="/handler/sign-up"
                    className="text-white font-medium hover:text-orange-300 transition-colors"
                  >
                    Deploy now →
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <FooterCtaSection />
    </div>
  );
}
