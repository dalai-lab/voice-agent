import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div className="w-full px-4 sm:px-6 lg:px-10 py-6 bg-background text-foreground min-h-[calc(100vh-2.75rem)] flex flex-col justify-between gap-4">
      <div className="flex items-start gap-3 flex-1 min-w-0">
        {/* Left: Campaigns List Skeleton */}
        <div className="flex-1 min-w-0 min-h-[calc(100vh-140px)] rounded-lg border border-border bg-card overflow-hidden">
          <div className="divide-y divide-border/50">
            {Array.from({ length: 10 }, (_, idx) => idx + 1).map((i) => (
              <div key={i} className="px-4 py-3.5 flex items-center justify-between gap-4">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <Skeleton className="h-3.5 w-3.5 rounded-sm shrink-0" />
                  <Skeleton className="h-2 w-2 rounded-full shrink-0" />
                  <div className="space-y-1.5 flex-1 max-w-[260px]">
                    <Skeleton className="h-3.5 w-44" />
                    <Skeleton className="h-3 w-32" />
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <div className="w-36 space-y-1.5 hidden sm:block">
                    <Skeleton className="h-3 w-20 ml-auto" />
                    <Skeleton className="h-1.5 w-full rounded-full" />
                  </div>
                  <Skeleton className="h-7 w-7 rounded-lg" />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right: Campaign Split Inspector Skeleton */}
        <aside className="hidden xl:flex xl:w-[400px] 2xl:w-[440px] shrink-0 h-[calc(100vh-140px)] rounded-xl border border-border bg-card flex-col overflow-hidden">
          <div className="shrink-0 px-4 py-3 border-b border-border bg-muted/20 flex items-center justify-between gap-2">
            <div className="space-y-1.5">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-3 w-48" />
            </div>
            <div className="flex items-center gap-1">
              <Skeleton className="h-7 w-14 rounded-md" />
              <Skeleton className="h-7 w-7 rounded-md" />
            </div>
          </div>
          <div className="shrink-0 px-4 py-3 border-b border-border space-y-2.5">
            <div className="flex items-center justify-between">
              <Skeleton className="h-3.5 w-28" />
              <div className="flex items-center gap-1">
                <Skeleton className="h-6 w-16 rounded-md" />
                <Skeleton className="h-6 w-12 rounded-md" />
                <Skeleton className="h-6 w-6 rounded-md" />
              </div>
            </div>
            <Skeleton className="h-1.5 w-full rounded-full" />
            <div className="flex items-center gap-3 pt-0.5">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-3 w-14" />
              <Skeleton className="h-3 w-14" />
              <Skeleton className="h-3 w-12" />
            </div>
          </div>
          <div className="shrink-0 px-4 py-2.5 border-b border-border flex items-center gap-4">
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="h-3.5 w-24" />
          </div>
          <div className="flex-1 divide-y divide-border/50 overflow-hidden">
            {Array.from({ length: 7 }, (_, idx) => idx + 1).map((i) => (
              <div key={i} className="px-4 py-3 flex items-center justify-between gap-2">
                <div className="space-y-1.5">
                  <Skeleton className="h-3.5 w-28" />
                  <Skeleton className="h-2.5 w-24" />
                </div>
                <Skeleton className="h-3.5 w-20" />
                <Skeleton className="h-3.5 w-10" />
              </div>
            ))}
          </div>
        </aside>
      </div>
    </div>
  );
}
