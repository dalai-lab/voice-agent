import { Skeleton } from "@/components/ui/skeleton";

export function PageSkeleton() {
  return (
    <div className="w-full px-4 sm:px-6 lg:px-10 py-8 space-y-6 bg-background text-foreground">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-2">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-3.5 w-72" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-24 rounded-lg" />
          <Skeleton className="h-8 w-28 rounded-lg" />
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border rounded-lg border border-border bg-card">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="p-4 space-y-2">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-6 w-16" />
          </div>
        ))}
      </div>

      {/* Table / Content Skeleton */}
      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <div className="bg-muted/20 border-b border-border px-4 py-3 grid grid-cols-12 gap-3">
          <Skeleton className="h-3.5 col-span-3" />
          <Skeleton className="h-3.5 col-span-3" />
          <Skeleton className="h-3.5 col-span-2" />
          <Skeleton className="h-3.5 col-span-2" />
          <Skeleton className="h-3.5 col-span-2" />
        </div>
        <div className="divide-y divide-border">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className="px-4 py-3.5 flex items-center justify-between gap-4">
              <div className="space-y-1.5 flex-1 max-w-[220px]">
                <Skeleton className="h-3.5 w-36" />
                <Skeleton className="h-2.5 w-24" />
              </div>
              <Skeleton className="h-3.5 w-28 hidden sm:block" />
              <Skeleton className="h-3.5 w-20" />
              <Skeleton className="h-3.5 w-14" />
              <Skeleton className="h-6 w-6 rounded-md shrink-0" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
