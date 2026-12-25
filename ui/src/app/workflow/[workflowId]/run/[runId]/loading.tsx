import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
    return (
        <div className="flex h-full w-full min-h-[calc(100vh-48px)] overflow-hidden bg-background">
            <div className="flex-1 min-w-0 p-6 lg:p-8 space-y-6">
                <div className="space-y-2">
                    <Skeleton className="h-6 w-56" />
                    <Skeleton className="h-4 w-40" />
                </div>
                <Skeleton className="h-36 w-full rounded-xl" />
                <Skeleton className="h-24 w-full rounded-xl" />
                <Skeleton className="h-48 w-full rounded-xl" />
            </div>
            <div className="hidden lg:block w-[420px] shrink-0 border-l border-border p-5 space-y-4">
                <Skeleton className="h-5 w-28" />
                <Skeleton className="h-14 w-64 rounded-xl" />
                <Skeleton className="h-10 w-48 rounded-xl ml-auto" />
                <Skeleton className="h-16 w-72 rounded-xl" />
            </div>
        </div>
    );
}
