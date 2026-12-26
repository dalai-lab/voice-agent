import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div className="w-full px-4 sm:px-6 lg:px-10 py-5 bg-background text-foreground min-h-[calc(100vh-2.75rem)] flex flex-col justify-between gap-3">
      <div className="flex items-start gap-3 flex-1 min-w-0">
        {/* Left: Call History Table Skeleton */}
        <div className="flex-1 min-w-0 min-h-[calc(100vh-130px)] rounded-lg border border-border bg-card overflow-hidden">
          <div className="bg-muted/20 border-b border-border px-3 py-2.5 grid grid-cols-12 gap-3">
            <Skeleton className="h-3 col-span-3" />
            <Skeleton className="h-3 col-span-3" />
            <Skeleton className="h-3 col-span-2" />
            <Skeleton className="h-3 col-span-2" />
            <Skeleton className="h-3 col-span-2" />
          </div>
          <div className="divide-y divide-border/50">
            {Array.from({ length: 16 }, (_, idx) => idx + 1).map((i) => (
              <div key={i} className="px-3 py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <Skeleton className="h-3.5 w-3.5 rounded-sm shrink-0" />
                  <Skeleton className="h-3.5 w-28" />
                  <Skeleton className="h-3 w-20 hidden sm:block" />
                </div>
                <Skeleton className="h-3.5 w-32 hidden md:block" />
                <div className="flex items-center gap-2 w-28">
                  <Skeleton className="h-2 w-2 rounded-full shrink-0" />
                  <Skeleton className="h-3.5 w-20" />
                </div>
                <Skeleton className="h-3.5 w-11" />
                <Skeleton className="h-3.5 w-10 hidden sm:block" />
                <Skeleton className="h-3 w-14" />
              </div>
            ))}
          </div>
        </div>

        {/* Right: Split Inspector Skeleton */}
        <aside className="hidden xl:flex xl:w-[380px] 2xl:w-[440px] shrink-0 h-[calc(100vh-90px)] rounded-xl border border-border bg-card flex-col overflow-hidden">
          <div className="shrink-0 px-4 py-3 border-b border-border bg-muted/20 flex items-center justify-between gap-2">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-3 w-14" />
              </div>
              <Skeleton className="h-3 w-40" />
            </div>
            <div className="flex items-center gap-1.5">
              <Skeleton className="h-7 w-14 rounded-md" />
              <Skeleton className="h-7 w-7 rounded-md" />
            </div>
          </div>
          <div className="shrink-0 px-4 py-3 border-b border-border space-y-2.5">
            <div className="flex items-center gap-2.5">
              <Skeleton className="h-8 w-8 rounded-full shrink-0" />
              <Skeleton className="h-10 flex-1 rounded-lg" />
              <Skeleton className="h-3 w-16 shrink-0" />
            </div>
            <div className="flex items-center justify-between">
              <Skeleton className="h-5 w-32 rounded-md" />
              <Skeleton className="h-6 w-16 rounded-md" />
            </div>
          </div>
          <div className="shrink-0 px-4 py-2.5 border-b border-border flex items-center gap-5">
            <Skeleton className="h-3.5 w-16" />
            <Skeleton className="h-3.5 w-16" />
          </div>
          <div className="flex-1 p-4 space-y-3 overflow-hidden">
            <Skeleton className="h-12 w-3/4 rounded-xl" />
            <Skeleton className="h-10 w-2/3 rounded-xl ml-auto" />
            <Skeleton className="h-16 w-4/5 rounded-xl" />
            <Skeleton className="h-10 w-1/2 rounded-xl ml-auto" />
            <Skeleton className="h-14 w-3/4 rounded-xl" />
          </div>
        </aside>
      </div>
    </div>
  );
}
