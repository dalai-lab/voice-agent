import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div className="w-full px-4 sm:px-6 lg:px-10 py-8 space-y-6 bg-background text-foreground">
      {/* Top Bar Skeleton */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-border pb-5">
        <div className="space-y-2">
          <Skeleton className="h-7 w-24 rounded-lg" />
          <div className="flex items-center gap-3">
            <Skeleton className="h-7 w-56" />
            <Skeleton className="h-5 w-20 rounded-full" />
          </div>
          <Skeleton className="h-3 w-36" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Skeleton className="h-9 w-24 rounded-lg" />
          <Skeleton className="h-9 w-20 rounded-lg" />
          <Skeleton className="h-9 w-24 rounded-lg" />
          <Skeleton className="h-9 w-9 rounded-lg" />
        </div>
      </div>

      {/* Progress & 4-Stat Strip */}
      <div className="rounded-xl border border-border bg-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <Skeleton className="h-4 w-44" />
          <Skeleton className="h-4 w-12" />
        </div>
        <Skeleton className="h-2 w-full rounded-full" />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="rounded-lg border border-border/60 p-3 space-y-1.5">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-5 w-14" />
            </div>
          ))}
        </div>
      </div>

      {/* Tabs Skeleton */}
      <div className="border-b border-border flex items-center gap-6 pb-2.5">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-4 w-36" />
      </div>

      {/* Call History Table Skeleton */}
      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <div className="bg-muted/20 border-b border-border px-4 py-3 grid grid-cols-12 gap-3">
          <Skeleton className="h-3 col-span-3" />
          <Skeleton className="h-3 col-span-3" />
          <Skeleton className="h-3 col-span-2" />
          <Skeleton className="h-3 col-span-2" />
          <Skeleton className="h-3 col-span-2" />
        </div>
        <div className="divide-y divide-border/50">
          {Array.from({ length: 8 }, (_, idx) => idx + 1).map((i) => (
            <div key={i} className="px-4 py-3 flex items-center justify-between gap-4">
              <div className="space-y-1.5 flex-1 max-w-[220px]">
                <Skeleton className="h-3.5 w-32" />
                <Skeleton className="h-2.5 w-24" />
              </div>
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-3.5 w-12" />
              <Skeleton className="h-3.5 w-12 hidden sm:block" />
              <Skeleton className="h-3 w-16" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
