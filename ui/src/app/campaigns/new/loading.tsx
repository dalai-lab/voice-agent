import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
    return (
        <div className="w-full px-4 sm:px-6 lg:px-10 py-8 space-y-6 bg-background text-foreground">
            <div className="border-b border-border pb-5 space-y-2">
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="h-7 w-44" />
                <Skeleton className="h-3.5 w-72" />
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
                <div className="lg:col-span-2 space-y-5">
                    <Skeleton className="h-44 w-full rounded-lg" />
                    <Skeleton className="h-48 w-full rounded-lg" />
                    <Skeleton className="h-36 w-full rounded-lg" />
                </div>
                <Skeleton className="h-64 w-full rounded-lg" />
            </div>
        </div>
    );
}
