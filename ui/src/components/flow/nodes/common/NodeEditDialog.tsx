import * as DialogPrimitive from "@radix-ui/react-dialog";
import { AlertCircle, ExternalLink, X } from "lucide-react";
import { ReactNode, useCallback, useEffect, useState } from "react";

import { useWorkflowOptional } from "@/app/workflow/[workflowId]/contexts/WorkflowContext";
import { FlowNodeData } from "@/components/flow/types";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

interface NodeEditDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    nodeData: FlowNodeData;
    title: string;
    children: ReactNode;
    onSave?: () => void;
    error?: string | null;
    isDirty?: boolean;
    documentationUrl?: string;
}

export const NodeEditDialog = ({
    open,
    onOpenChange,
    nodeData,
    title,
    children,
    onSave,
    error,
    isDirty = false,
    documentationUrl,
}: NodeEditDialogProps) => {
    const readOnly = useWorkflowOptional()?.readOnly ?? false;
    const [showDiscardAlert, setShowDiscardAlert] = useState(false);

    const handleClose = () => onOpenChange(false);

    const handleSave = useCallback(() => {
        if (onSave) {
            onSave();
        }
    }, [onSave]);

    // Intercept dialog close attempts when dirty
    const handleOpenChange = useCallback((newOpen: boolean) => {
        // If trying to close and form is dirty, show confirmation
        if (!newOpen && isDirty) {
            setShowDiscardAlert(true);
            return;
        }
        onOpenChange(newOpen);
    }, [isDirty, onOpenChange]);

    // Handle confirmed discard
    const handleConfirmDiscard = useCallback(() => {
        setShowDiscardAlert(false);
        onOpenChange(false);
    }, [onOpenChange]);

    // Handle Cmd+S / Ctrl+S keyboard shortcut to save
    useEffect(() => {
        if (!open || readOnly) return;

        const handleKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 's') {
                e.preventDefault();
                e.stopImmediatePropagation();
                handleSave();
            }
        };

        window.addEventListener('keydown', handleKeyDown, true);
        return () => window.removeEventListener('keydown', handleKeyDown, true);
    }, [open, readOnly, handleSave]);

    return (
        <>
            <DialogPrimitive.Root open={open} onOpenChange={handleOpenChange} modal={false}>
                <DialogPrimitive.Portal>
                    <DialogPrimitive.Content
                        onOpenAutoFocus={(e) => e.preventDefault()}
                        onInteractOutside={(e) => {
                            // Keep docked inspector open when interacting with canvas or Radix popovers
                            e.preventDefault();
                        }}
                        className="fixed right-0 top-0 bottom-0 z-40 w-[92vw] sm:w-[540px] lg:w-[600px] max-w-full bg-background border-l border-border shadow-2xl flex flex-col overflow-hidden data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right duration-200 focus:outline-none"
                    >
                        {/* Docked Inspector Header */}
                        <div className="px-5 py-3.5 border-b border-border bg-card/80 flex items-center justify-between gap-3 shrink-0">
                            <div className="space-y-0.5 min-w-0">
                                <div className="flex items-center gap-2">
                                    <DialogPrimitive.Title className="text-sm font-semibold tracking-tight text-foreground truncate">
                                        {title}
                                    </DialogPrimitive.Title>
                                    {isDirty && (
                                        <span className="inline-flex items-center gap-1 rounded-full bg-orange-500/10 px-2 py-0.5 text-[10px] font-semibold text-orange-500 border border-orange-500/25 shrink-0">
                                            <span className="h-1.5 w-1.5 rounded-full bg-orange-500" />
                                            Unsaved
                                        </span>
                                    )}
                                </div>
                                <DialogPrimitive.Description className="text-[11px] text-muted-foreground truncate">
                                    Canvas stays live on the left while editing.
                                </DialogPrimitive.Description>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                                {documentationUrl && (
                                    <a
                                        href={documentationUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                                    >
                                        Docs
                                        <ExternalLink className="h-3 w-3" />
                                    </a>
                                )}
                                <button
                                    type="button"
                                    onClick={() => handleOpenChange(false)}
                                    aria-label="Close inspector"
                                    className="h-7 w-7 rounded-md flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                                >
                                    <X className="h-4 w-4" />
                                </button>
                            </div>
                        </div>

                        {/* Invalid State Alert Banner */}
                        {nodeData.invalid && nodeData.validationMessage && (
                            <div className="mx-5 mt-3 flex items-center gap-2 rounded-lg bg-destructive/10 p-2.5 text-xs text-destructive border border-destructive/20 font-medium shrink-0">
                                <AlertCircle className="h-4 w-4 shrink-0" />
                                <span>{nodeData.validationMessage}</span>
                            </div>
                        )}

                        {/* Scrollable Inspector Body */}
                        <div className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden px-5 pb-5 pt-0">
                            {children}
                        </div>

                        {error && (
                            <div className="mx-5 mb-3 flex items-center gap-2 rounded-lg bg-destructive/10 p-2.5 text-xs text-destructive border border-destructive/20 font-medium shrink-0">
                                <AlertCircle className="h-4 w-4 shrink-0" />
                                <span>{error}</span>
                            </div>
                        )}

                        {/* Sticky Footer */}
                        <div className="px-5 py-3 border-t border-border bg-card/80 flex items-center justify-between gap-3 shrink-0">
                            <span className="text-[11px] text-muted-foreground hidden sm:inline">
                                <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px]">⌘S</kbd> to save
                            </span>
                            <div className="flex items-center gap-2 ml-auto">
                                <Button
                                    variant="outline"
                                    size="sm"
                                    className="px-3.5 h-8 text-xs rounded-lg font-medium"
                                    onClick={isDirty ? () => setShowDiscardAlert(true) : handleClose}
                                >
                                    Cancel
                                </Button>
                                <Button
                                    onClick={handleSave}
                                    size="sm"
                                    className="px-4 h-8 text-xs rounded-lg bg-orange-500 text-white hover:bg-orange-600 shadow-sm font-semibold transition-all cursor-pointer"
                                    disabled={readOnly}
                                >
                                    {readOnly ? "Read Only" : "Save Changes"}
                                </Button>
                            </div>
                        </div>
                    </DialogPrimitive.Content>
                </DialogPrimitive.Portal>
            </DialogPrimitive.Root>

            {/* Discard changes confirmation dialog */}
            <AlertDialog open={showDiscardAlert} onOpenChange={setShowDiscardAlert}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Discard changes?</AlertDialogTitle>
                        <AlertDialogDescription>
                            You have unsaved changes. Are you sure you want to discard them?
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Keep Editing</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={handleConfirmDiscard}
                            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                        >
                            Discard
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    );
};
