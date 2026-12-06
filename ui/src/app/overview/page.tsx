"use client";

import { BarChart3, LayoutGrid, Plus } from 'lucide-react';
import Link from 'next/link';

import { OverviewAnalytics } from '@/components/analytics/OverviewAnalytics';
import { Button } from '@/components/ui/button';

export default function OverviewPage() {
    return (
        <div className="w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 bg-background text-foreground">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-5">
                <div className="space-y-1">
                    <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground flex items-center gap-2.5">
                        <LayoutGrid className="h-5 w-5 text-orange-500 shrink-0" />
                        Overview
                    </h1>
                    <p className="text-xs text-muted-foreground">
                        Monitor call volume, outcomes, and live campaign activity across your voice agents.
                    </p>
                </div>
                <div className="flex items-center gap-2 self-start sm:self-auto">
                    <Button asChild variant="outline" size="sm" className="h-9 px-3.5 rounded-lg text-xs font-medium">
                        <Link href="/reports">
                            <BarChart3 className="h-3.5 w-3.5 mr-1.5 text-muted-foreground" />
                            Daily Reports
                        </Link>
                    </Button>
                    <Button asChild size="sm" className="h-9 px-4 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-medium">
                        <Link href="/campaigns/new">
                            <Plus className="h-3.5 w-3.5 mr-1.5" />
                            New Campaign
                        </Link>
                    </Button>
                </div>
            </div>

            {/* Central Dashboard */}
            <OverviewAnalytics />
        </div>
    );
}
