"use client";

import { useState, useEffect, useCallback } from "react";
import { Camera, CheckCircle2, Copy, Fingerprint, KeyRound, Laptop, LogOut, Mail, Shield, ShieldCheck, Smartphone, Trash2, User, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/lib/auth";

function toBase32(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  let output = "";
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      output += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += alphabet[(value << (5 - bits)) & 31];
  }
  return output;
}

export function AuthSettingsSection() {
  const { user, provider, logout } = useAuth();
  const stackUser = user as any;

  const [displayName, setDisplayName] = useState("");
  const [profileImageUrl, setProfileImageUrl] = useState<string | null>(null);
  const [isSavingProfile, setIsSavingProfile] = useState(false);

  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [isSavingPassword, setIsSavingPassword] = useState(false);

  const [inviteEmail, setInviteEmail] = useState("");
  const [isInviting, setIsInviting] = useState(false);
  const [teamMembers, setTeamMembers] = useState<Array<{ id: string; displayName?: string | null; teamProfile?: { displayName?: string | null } }>>([]);
  const [pendingInvites, setPendingInvites] = useState<Array<{ id: string; recipientEmail: string }>>([]);
  const [sessions, setSessions] = useState<Array<{ id: string; isCurrentSession?: boolean; lastUsedAt?: string | Date | null }>>([]);

  // 2FA / OTP / Passkey / Delete Account state
  const [mfaEnabled, setMfaEnabled] = useState(false);
  const [pendingMfaSecret, setPendingMfaSecret] = useState<Uint8Array | null>(null);
  const [isUpdatingMfa, setIsUpdatingMfa] = useState(false);
  const [otpEnabled, setOtpEnabled] = useState(false);
  const [passkeyEnabled, setPasskeyEnabled] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    if (stackUser?.displayName) {
      setDisplayName(stackUser.displayName);
    }
    if (stackUser?.profileImageUrl !== undefined) {
      setProfileImageUrl(stackUser.profileImageUrl ?? null);
    }
    if (stackUser) {
      setMfaEnabled(Boolean(stackUser.isMultiFactorRequired));
      setOtpEnabled(Boolean(stackUser.otpAuthEnabled));
      setPasskeyEnabled(Boolean(stackUser.passkeyAuthEnabled));
    }
  }, [stackUser]);

  const email = stackUser?.primaryEmail || stackUser?.email || "—";
  const isVerified = Boolean(stackUser?.primaryEmailVerified);
  const hasPassword = Boolean(stackUser?.hasPassword);
  const selectedTeam = stackUser?.selectedTeam;
  const initials = (displayName || email || "U").slice(0, 2).toUpperCase();

  const loadTeamData = useCallback(async () => {
    if (!selectedTeam) return;
    try {
      const [usersRes, invitesRes] = await Promise.all([
        selectedTeam.listUsers ? selectedTeam.listUsers() : Promise.resolve([]),
        selectedTeam.listInvitations ? selectedTeam.listInvitations() : Promise.resolve([]),
      ]);
      if (Array.isArray(usersRes)) setTeamMembers(usersRes);
      if (Array.isArray(invitesRes)) setPendingInvites(invitesRes);
    } catch {
      // Non-fatal if user lacks team read permission
    }
  }, [selectedTeam]);

  useEffect(() => {
    loadTeamData();
  }, [loadTeamData]);

  useEffect(() => {
    if (!stackUser?.getActiveSessions) return;
    stackUser
      .getActiveSessions()
      .then((res: any) => {
        if (Array.isArray(res)) setSessions(res);
      })
      .catch(() => {});
  }, [stackUser]);

  const handleProfileImageChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 1024 * 1024) {
      toast.error("Profile image must be under 1MB");
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result as string;
      setProfileImageUrl(dataUrl);
      if (stackUser?.update) {
        try {
          await stackUser.update({ profileImageUrl: dataUrl });
          toast.success("Profile picture updated");
        } catch (err: any) {
          toast.error(err?.message || "Failed to update profile picture");
        }
      }
    };
    reader.readAsDataURL(file);
  };

  const handleRemoveProfileImage = async () => {
    setProfileImageUrl(null);
    if (stackUser?.update) {
      try {
        await stackUser.update({ profileImageUrl: null });
        toast.success("Profile picture removed");
      } catch (err: any) {
        toast.error(err?.message || "Failed to remove profile picture");
      }
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stackUser?.update) {
      toast.error("Profile updates are not available in this auth mode");
      return;
    }
    setIsSavingProfile(true);
    try {
      await stackUser.update({ displayName: displayName.trim() });
      toast.success("Profile updated");
    } catch (err: any) {
      toast.error(err?.message || "Failed to update profile");
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      toast.error("New password must be at least 8 characters");
      return;
    }
    setIsSavingPassword(true);
    try {
      const err = hasPassword
        ? await stackUser.updatePassword?.({ oldPassword, newPassword })
        : await stackUser.setPassword?.({ password: newPassword });

      if (err) {
        toast.error(err.message || "Incorrect current password");
      } else {
        toast.success(hasPassword ? "Password updated" : "Password set");
        setOldPassword("");
        setNewPassword("");
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to update password");
    } finally {
      setIsSavingPassword(false);
    }
  };

  const handleInviteMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTeam?.inviteUser) {
      toast.error("Team invitations are not available");
      return;
    }
    if (!inviteEmail.trim()) return;
    setIsInviting(true);
    try {
      await selectedTeam.inviteUser({ email: inviteEmail.trim() });
      toast.success(`Invitation sent to ${inviteEmail.trim()}`);
      setInviteEmail("");
      await loadTeamData();
    } catch (err: any) {
      toast.error(err?.message || "Failed to send invitation");
    } finally {
      setIsInviting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* 1. Personal Profile */}
      <form onSubmit={handleSaveProfile} className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <label className="relative group cursor-pointer shrink-0" title="Change profile picture">
              {profileImageUrl ? (
                <img
                  src={profileImageUrl}
                  alt={displayName || "Profile"}
                  className="h-12 w-12 rounded-full object-cover border border-border"
                />
              ) : (
                <div className="h-12 w-12 rounded-full bg-orange-500/10 border border-orange-500/20 flex items-center justify-center text-xs font-semibold text-orange-600 dark:text-orange-400">
                  {initials}
                </div>
              )}
              <span className="absolute inset-0 rounded-full bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                <Camera className="h-4 w-4 text-white" />
              </span>
              <input
                type="file"
                accept="image/*"
                onChange={handleProfileImageChange}
                className="hidden"
              />
            </label>
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground truncate">
                {displayName || "Your Account"}
              </p>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="truncate">{email}</span>
                {isVerified && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 shrink-0">
                    <CheckCircle2 className="h-3 w-3" />
                    Verified
                  </span>
                )}
              </div>
            </div>
          </div>
          {profileImageUrl && (
            <button
              type="button"
              onClick={handleRemoveProfileImage}
              className="text-[11px] text-muted-foreground hover:text-rose-600 transition-colors cursor-pointer shrink-0"
            >
              Remove photo
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
          <div className="space-y-1.5">
            <Label htmlFor="acc-display-name" className="text-xs font-medium text-foreground flex items-center gap-1.5">
              <User className="h-3.5 w-3.5 text-muted-foreground" />
              Full Name
            </Label>
            <Input
              id="acc-display-name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Enter your name"
              className="h-9 text-xs bg-background"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="acc-email" className="text-xs font-medium text-foreground flex items-center gap-1.5">
              <Mail className="h-3.5 w-3.5 text-muted-foreground" />
              Email Address
            </Label>
            <Input
              id="acc-email"
              value={email}
              disabled
              className="h-9 text-xs bg-muted/40 text-muted-foreground"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <Button
            type="submit"
            disabled={isSavingProfile}
            className="h-8 px-4 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-medium cursor-pointer"
          >
            {isSavingProfile ? "Saving..." : "Save Profile"}
          </Button>
        </div>
      </form>

      {/* 2. Password, 2FA & Sign-In Methods */}
      {provider === "stack" && (
        <div className="border-t border-border pt-6 space-y-6">
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-muted-foreground" />
              <div>
                <h3 className="text-xs font-medium text-foreground">Password</h3>
                <p className="text-[11px] text-muted-foreground">
                  {hasPassword
                    ? "Update your password to keep your account secure."
                    : "Set a password so you can also sign in with email and password."}
                </p>
              </div>
            </div>

            <form onSubmit={handleUpdatePassword} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {hasPassword && (
                <div className="space-y-1.5">
                  <Label htmlFor="acc-old-pw" className="text-xs font-medium text-foreground">
                    Current Password
                  </Label>
                  <Input
                    id="acc-old-pw"
                    type="password"
                    value={oldPassword}
                    onChange={(e) => setOldPassword(e.target.value)}
                    placeholder="••••••••"
                    className="h-9 text-xs bg-background"
                    required
                  />
                </div>
              )}
              <div className={`space-y-1.5 ${!hasPassword ? "sm:col-span-2 max-w-md" : ""}`}>
                <Label htmlFor="acc-new-pw" className="text-xs font-medium text-foreground">
                  New Password
                </Label>
                <Input
                  id="acc-new-pw"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  className="h-9 text-xs bg-background"
                  required
                />
              </div>
              <div className="sm:col-span-2 flex justify-end">
                <Button
                  type="submit"
                  variant="outline"
                  disabled={isSavingPassword || (hasPassword && !oldPassword) || !newPassword}
                  className="h-8 px-4 rounded-lg text-xs font-medium cursor-pointer"
                >
                  {isSavingPassword ? "Saving..." : hasPassword ? "Update Password" : "Set Password"}
                </Button>
              </div>
            </form>
          </div>

          {/* 2FA, OTP & Passkeys */}
          <div className="rounded-lg border border-border divide-y divide-border overflow-hidden">
            {/* Two-Factor Authentication */}
            <div className="p-4 space-y-3 bg-background">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-2.5">
                  <ShieldCheck className="h-4 w-4 text-muted-foreground shrink-0" />
                  <div>
                    <p className="text-xs font-medium text-foreground">Two-Factor Authentication (2FA)</p>
                    <p className="text-[11px] text-muted-foreground">
                      {mfaEnabled ? "Authenticator app 2FA is active on your account." : "Add an extra layer of security with an authenticator app."}
                    </p>
                  </div>
                </div>
                {mfaEnabled ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isUpdatingMfa}
                    onClick={async () => {
                      setIsUpdatingMfa(true);
                      try {
                        await stackUser.update({ totpMultiFactorSecret: null });
                        setMfaEnabled(false);
                        toast.success("Two-factor authentication disabled");
                      } catch (err: any) {
                        toast.error(err?.message || "Failed to disable 2FA");
                      } finally {
                        setIsUpdatingMfa(false);
                      }
                    }}
                    className="h-8 text-xs text-rose-600 dark:text-rose-400 border-rose-500/25 hover:bg-rose-500/10 cursor-pointer shrink-0"
                  >
                    Disable 2FA
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setPendingMfaSecret(crypto.getRandomValues(new Uint8Array(20)))}
                    className="h-8 text-xs cursor-pointer shrink-0"
                  >
                    Set Up 2FA
                  </Button>
                )}
              </div>

              {pendingMfaSecret && !mfaEnabled && (
                <div className="rounded-md border border-border bg-muted/25 p-3.5 space-y-3">
                  <p className="text-[11px] text-muted-foreground">
                    Add this setup key to your authenticator app (Google Authenticator, 1Password, Authy), then click Confirm:
                  </p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 rounded bg-background border border-border px-2.5 py-1.5 text-xs font-mono text-foreground select-all truncate">
                      {toBase32(pendingMfaSecret)}
                    </code>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        navigator.clipboard.writeText(toBase32(pendingMfaSecret));
                        toast.success("Setup key copied");
                      }}
                      className="h-8 px-2.5 text-xs cursor-pointer"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setPendingMfaSecret(null)}
                      className="h-8 text-xs"
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={isUpdatingMfa}
                      onClick={async () => {
                        setIsUpdatingMfa(true);
                        try {
                          await stackUser.update({ totpMultiFactorSecret: pendingMfaSecret });
                          setMfaEnabled(true);
                          setPendingMfaSecret(null);
                          toast.success("Two-factor authentication enabled");
                        } catch (err: any) {
                          toast.error(err?.message || "Failed to enable 2FA");
                        } finally {
                          setIsUpdatingMfa(false);
                        }
                      }}
                      className="h-8 px-3 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs cursor-pointer"
                    >
                      {isUpdatingMfa ? "Enabling..." : "Confirm & Enable"}
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {/* Magic Link / OTP Sign-In */}
            <div className="p-4 flex items-center justify-between gap-4 bg-background">
              <div className="flex items-center gap-2.5">
                <Smartphone className="h-4 w-4 text-muted-foreground shrink-0" />
                <div>
                  <p className="text-xs font-medium text-foreground">Email OTP / Magic Link Sign-In</p>
                  <p className="text-[11px] text-muted-foreground">
                    Allow signing in with a one-time code sent to your email.
                  </p>
                </div>
              </div>
              <Switch
                checked={otpEnabled}
                onCheckedChange={async (checked) => {
                  const hasOauth = (stackUser?.oauthProviders?.length ?? 0) > 0;
                  if (!checked && !hasPassword && !hasOauth && !passkeyEnabled) {
                    toast.error("Cannot disable your only sign-in method");
                    return;
                  }
                  try {
                    await stackUser.update({ otpAuthEnabled: checked });
                    setOtpEnabled(checked);
                    toast.success(checked ? "OTP sign-in enabled" : "OTP sign-in disabled");
                  } catch (err: any) {
                    toast.error(err?.message || "Failed to update OTP setting");
                  }
                }}
              />
            </div>

            {/* Passkey Sign-In (hidden: not enabled for this workspace) */}
            {false && (
            <div className="p-4 flex items-center justify-between gap-4 bg-background">
              <div className="flex items-center gap-2.5">
                <Fingerprint className="h-4 w-4 text-muted-foreground shrink-0" />
                <div>
                  <p className="text-xs font-medium text-foreground">Passkey Sign-In</p>
                  <p className="text-[11px] text-muted-foreground">
                    {passkeyEnabled ? "Passkey authentication is enabled." : "Sign in faster using Face ID, Touch ID, or a security key."}
                  </p>
                </div>
              </div>
              {passkeyEnabled ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={async () => {
                    const hasOauth = (stackUser?.oauthProviders?.length ?? 0) > 0;
                    if (!hasPassword && !hasOauth && !otpEnabled) {
                      toast.error("Cannot disable your only sign-in method");
                      return;
                    }
                    try {
                      await stackUser.update({ passkeyAuthEnabled: false });
                      setPasskeyEnabled(false);
                      toast.success("Passkey disabled");
                    } catch (err: any) {
                      toast.error(err?.message || "Failed to disable passkey");
                    }
                  }}
                  className="h-8 text-xs cursor-pointer shrink-0"
                >
                  Disable
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={async () => {
                    try {
                      await stackUser.registerPasskey?.();
                      setPasskeyEnabled(true);
                      toast.success("Passkey registered");
                    } catch (err: any) {
                      toast.error(err?.message || "Failed to register passkey");
                    }
                  }}
                  className="h-8 text-xs cursor-pointer shrink-0"
                >
                  Add Passkey
                </Button>
              )}
            </div>
            )}
          </div>
        </div>
      )}

      {/* 3. Team Members */}
      {selectedTeam && (
        <div className="border-t border-border pt-6 space-y-4">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-muted-foreground" />
            <div>
              <h3 className="text-xs font-medium text-foreground">
                Team · {selectedTeam.displayName}
              </h3>
              <p className="text-[11px] text-muted-foreground">
                Invite teammates to collaborate on your voice agents and campaigns.
              </p>
            </div>
          </div>

          <form onSubmit={handleInviteMember} className="flex flex-col sm:flex-row gap-2">
            <Input
              type="email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="colleague@company.com"
              className="h-9 text-xs bg-background flex-1"
              required
            />
            <Button
              type="submit"
              disabled={isInviting || !inviteEmail.trim()}
              className="h-9 px-4 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-medium cursor-pointer shrink-0"
            >
              {isInviting ? "Sending..." : "Send Invite"}
            </Button>
          </form>

          {(teamMembers.length > 0 || pendingInvites.length > 0) && (
            <div className="rounded-lg border border-border divide-y divide-border overflow-hidden">
              {teamMembers.map((member) => {
                const memberName = member.teamProfile?.displayName || member.displayName || "Team Member";
                return (
                  <div key={member.id} className="px-3.5 py-2.5 flex items-center justify-between text-xs bg-background">
                    <span className="font-medium text-foreground truncate">{memberName}</span>
                    <span className="text-[11px] text-emerald-600 dark:text-emerald-400">Active</span>
                  </div>
                );
              })}
              {pendingInvites.map((inv) => (
                <div key={inv.id} className="px-3.5 py-2.5 flex items-center justify-between text-xs bg-muted/20">
                  <span className="text-muted-foreground truncate">{inv.recipientEmail}</span>
                  <span className="text-[11px] text-amber-600 dark:text-amber-400">Invited</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 4. Active Sessions */}
      {sessions.length > 0 && (
        <div className="border-t border-border pt-6 space-y-3">
          <div className="flex items-center gap-2">
            <Laptop className="h-4 w-4 text-muted-foreground" />
            <div>
              <h3 className="text-xs font-medium text-foreground">Active Sessions</h3>
              <p className="text-[11px] text-muted-foreground">
                Devices currently signed in to your account.
              </p>
            </div>
          </div>
          <div className="rounded-lg border border-border divide-y divide-border overflow-hidden">
            {sessions.map((s) => (
              <div key={s.id} className="px-3.5 py-2.5 flex items-center justify-between text-xs bg-background">
                <div className="space-y-0.5">
                  <span className="font-medium text-foreground">
                    {s.isCurrentSession ? "Current Session" : `Session ${s.id.slice(0, 8)}`}
                  </span>
                  {s.lastUsedAt && (
                    <p className="text-[11px] text-muted-foreground tabular-nums">
                      Last active {new Date(s.lastUsedAt).toLocaleString()}
                    </p>
                  )}
                </div>
                {!s.isCurrentSession && stackUser?.revokeSession && (
                  <button
                    type="button"
                    onClick={async () => {
                      await stackUser.revokeSession(s.id);
                      setSessions((prev) => prev.filter((item) => item.id !== s.id));
                      toast.success("Session signed out");
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-rose-600 hover:underline cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                    Revoke
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 5. Session & Account Actions */}
      <div className="border-t border-border pt-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Shield className="h-3.5 w-3.5" />
          <span>Signed in via {provider === "stack" ? "Talkar Auth" : "Local Session"}</span>
        </div>
        <div className="flex items-center gap-2">
          {provider === "stack" && stackUser?.delete && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setIsDeleteOpen(true)}
              className="h-8 px-3 rounded-lg text-xs font-medium text-muted-foreground hover:text-rose-600 hover:bg-rose-500/10 cursor-pointer"
            >
              Delete Account
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => logout()}
            className="h-8 px-3 rounded-lg text-xs font-medium text-rose-600 dark:text-rose-400 border-rose-500/25 hover:bg-rose-500/10 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5 mr-1.5" />
            Sign Out
          </Button>
        </div>
      </div>

      <Dialog open={isDeleteOpen} onOpenChange={setIsDeleteOpen}>
        <DialogContent className="max-w-sm rounded-lg bg-card border border-border p-6">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold text-foreground">Delete Account</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground leading-relaxed">
              This permanently deletes your personal account and cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 pt-2">
            <Button variant="outline" onClick={() => setIsDeleteOpen(false)} className="h-8 text-xs">
              Cancel
            </Button>
            <Button
              disabled={isDeleting}
              onClick={async () => {
                setIsDeleting(true);
                try {
                  await stackUser.delete();
                  toast.success("Account deleted");
                  logout();
                } catch (err: any) {
                  toast.error(err?.message || "Failed to delete account");
                } finally {
                  setIsDeleting(false);
                }
              }}
              className="h-8 px-3 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs cursor-pointer"
            >
              {isDeleting ? "Deleting..." : "Confirm Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
