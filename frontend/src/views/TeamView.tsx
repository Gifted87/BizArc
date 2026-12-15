import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  UserPlus,
  RefreshCw,
  Shield,
  ChevronDown,
  ChevronUp,
  Trash2,
  Mail,
  Check,
  X,
} from "lucide-react";
import {
  Panel,
  Button,
  Badge,
  DataTable,
  CopyChip,
  Banner,
  Field,
  TextInput,
  Select,
  EmptyState,
  Skeleton,
  type Column,
  type Tone,
} from "../primitives";
import {
  listTeamMembers,
  listTeamInvitations,
  listTeamRoles,
  inviteTeamMember,
  updateTeamMemberRole,
  removeTeamMember,
  revokeTeamInvitation,
  type TeamMemberRecord,
  type TeamInvitationRecord,
  type TeamRoleDefinition,
} from "../api/settingsPhase6Api";
import { useAuth } from "../context/AuthContext";

const BACKEND_ROLE_OPTIONS: { value: string; label: string }[] = [
  { value: "OWNER", label: "OWNER — Full Ownership & Governance" },
  { value: "CFO", label: "CFO — Executive Signer & Policy Governance" },
  { value: "TREASURY_OFFICER", label: "TREASURY_OFFICER — Accounts, Yield & Liabilities" },
  { value: "AP_SPECIALIST", label: "AP_SPECIALIST — Bills, Intake & Vendors" },
  { value: "AUDITOR_VIEWER", label: "AUDITOR_VIEWER — Read-Only Audit & Ledger" },
];

function getRoleBadgeTone(role: string): Tone {
  switch ((role || "").toUpperCase()) {
    case "OWNER":
      return "invested";
    case "CFO":
      return "danger";
    case "TREASURY_OFFICER":
      return "liquid";
    case "AP_SPECIALIST":
      return "gate";
    case "AUDITOR_VIEWER":
    case "API_SERVICE":
    default:
      return "neutral";
  }
}

function formatDate(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function TeamView() {
  const { user, role, permissions } = useAuth();
  const upperRole = (role || "").trim().toUpperCase();
  const canManageTeam =
    upperRole === "OWNER" ||
    upperRole === "MASTER_ADMIN" ||
    permissions.includes("TEAM_MANAGE") ||
    permissions.includes("*");

  const [members, setMembers] = useState<TeamMemberRecord[]>([]);
  const [invitations, setInvitations] = useState<TeamInvitationRecord[]>([]);
  const [rolesMatrix, setRolesMatrix] = useState<TeamRoleDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: Tone; title: string; detail: string } | null>(
    null
  );

  // Invite modal state
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("TREASURY_OFFICER");
  const [inviting, setInviting] = useState(false);
  const [generatedInviteLink, setGeneratedInviteLink] = useState<{
    email: string;
    role: string;
    url: string;
  } | null>(null);

  // Inline mutation tracking
  const [updatingRoleUserId, setUpdatingRoleUserId] = useState<string | null>(null);
  const [confirmRemoveUserId, setConfirmRemoveUserId] = useState<string | null>(null);
  const [removingUserId, setRemovingUserId] = useState<string | null>(null);
  const [revokingInviteId, setRevokingInviteId] = useState<string | null>(null);

  // Expandable RBAC matrix
  const [showMatrix, setShowMatrix] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);

    const [membersRes, invitesRes, rolesRes] = await Promise.all([
      listTeamMembers(),
      listTeamInvitations(),
      listTeamRoles(),
    ]);

    if (membersRes.success && Array.isArray(membersRes.data)) {
      setMembers(membersRes.data);
    } else {
      setError(membersRes.error || "Failed to load organization members.");
    }

    if (invitesRes.success && Array.isArray(invitesRes.data)) {
      setInvitations(invitesRes.data);
    }

    if (rolesRes.success && Array.isArray(rolesRes.data)) {
      setRolesMatrix(rolesRes.data);
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const ownerCount = useMemo(
    () => members.filter((m) => m.role === "OWNER" && m.status !== "SUSPENDED").length,
    [members]
  );

  const allUniquePermissions = useMemo(() => {
    const set = new Set<string>();
    rolesMatrix.forEach((r) => {
      r.permissions.forEach((p) => set.add(p));
    });
    return Array.from(set);
  }, [rolesMatrix]);

  async function handleInviteSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canManageTeam) return;
    setError(null);
    setFeedback(null);

    const trimmedEmail = inviteEmail.trim().toLowerCase();
    if (!trimmedEmail || !trimmedEmail.includes("@")) {
      setError("Please enter a valid corporate email address.");
      return;
    }

    setInviting(true);
    try {
      const res = await inviteTeamMember({ email: trimmedEmail, role: inviteRole });
      if (!res.success || !res.data) {
        setError(res.error || "Failed to create team invitation.");
        return;
      }

      const token = res.data.inviteToken;
      const fullInviteUrl = token
        ? `${window.location.origin}/accept-invite?token=${encodeURIComponent(token)}`
        : `${window.location.origin}${res.data.inviteUrl || "/accept-invite"}`;

      setGeneratedInviteLink({
        email: trimmedEmail,
        role: inviteRole,
        url: fullInviteUrl,
      });
      setInviteEmail("");
      setShowInviteModal(false);
      await loadAll();
    } finally {
      setInviting(false);
    }
  }

  async function handleRoleChange(member: TeamMemberRecord, newRole: string) {
    if (!canManageTeam || newRole === member.role) return;
    setError(null);
    setFeedback(null);

    if (member.role === "OWNER" && newRole !== "OWNER" && ownerCount <= 1) {
      setError("Cannot demote the sole remaining OWNER of the organization.");
      return;
    }

    setUpdatingRoleUserId(member.user_id);
    try {
      const res = await updateTeamMemberRole(member.user_id, newRole);
      if (!res.success) {
        setError(res.error || "Failed to update member role.");
        return;
      }
      setMembers((prev) =>
        prev.map((m) => (m.user_id === member.user_id ? { ...m, role: newRole } : m))
      );
      setFeedback({
        tone: "auto",
        title: "Member Role Updated",
        detail: `${member.full_name || member.email} is now assigned ${newRole}.`,
      });
    } finally {
      setUpdatingRoleUserId(null);
    }
  }

  async function handleRemoveMember(member: TeamMemberRecord) {
    if (!canManageTeam) return;
    setError(null);
    setFeedback(null);

    if (member.role === "OWNER" && ownerCount <= 1) {
      setError("Cannot remove the sole remaining OWNER of the organization.");
      setConfirmRemoveUserId(null);
      return;
    }

    setRemovingUserId(member.user_id);
    try {
      const res = await removeTeamMember(member.user_id);
      if (!res.success) {
        setError(res.error || "Failed to remove team member.");
        return;
      }
      setMembers((prev) => prev.filter((m) => m.user_id !== member.user_id));
      setConfirmRemoveUserId(null);
      setFeedback({
        tone: "auto",
        title: "Member Removed",
        detail: `${member.full_name || member.email} has been removed from this organization.`,
      });
    } finally {
      setRemovingUserId(null);
    }
  }

  async function handleRevokeInvitation(inv: TeamInvitationRecord) {
    if (!canManageTeam) return;
    setError(null);
    setFeedback(null);

    setRevokingInviteId(inv.invitation_id);
    try {
      const res = await revokeTeamInvitation(inv.invitation_id);
      if (!res.success) {
        setError(res.error || "Failed to revoke invitation.");
        return;
      }
      setInvitations((prev) => prev.filter((i) => i.invitation_id !== inv.invitation_id));
      setFeedback({
        tone: "info",
        title: "Invitation Revoked",
        detail: `Pending invite for ${inv.email} has been revoked.`,
      });
    } finally {
      setRevokingInviteId(null);
    }
  }

  const memberColumns: Column<TeamMemberRecord>[] = [
    {
      key: "member",
      header: "Member",
      render: (m) => {
        const isSelf = user?.id === m.user_id || user?.email === m.email;
        return (
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <strong style={{ color: "var(--ink)" }}>{m.full_name || m.email}</strong>
              {isSelf && <Badge tone="info" hollow>You</Badge>}
            </div>
            <div className="bz-faint" style={{ fontSize: "0.8rem" }}>
              {m.email}
            </div>
          </div>
        );
      },
    },
    {
      key: "role",
      header: "Role (RBAC)",
      render: (m) => {
        const isSoleOwner = m.role === "OWNER" && ownerCount <= 1;
        const roleSelectDisabled =
          !canManageTeam || isSoleOwner || updatingRoleUserId === m.user_id;

        if (!canManageTeam) {
          return <Badge tone={getRoleBadgeTone(m.role)}>{m.role}</Badge>;
        }

        return (
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 190 }}>
            <Badge tone={getRoleBadgeTone(m.role)}>{m.role}</Badge>
            <select
              aria-label={`Change role for ${m.email}`}
              className="bz-input"
              style={{ width: "auto", minWidth: 150, padding: "4px 8px", fontSize: "var(--fs-0)" }}
              value={m.role}
              disabled={roleSelectDisabled}
              title={
                isSoleOwner
                  ? "Sole OWNER cannot be demoted. Promote another OWNER first."
                  : "Change member role"
              }
              onChange={(e) => handleRoleChange(m, e.target.value)}
            >
              {BACKEND_ROLE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.value}
                </option>
              ))}
            </select>
          </div>
        );
      },
    },
    {
      key: "status",
      header: "Status",
      render: (m) => (
        <Badge tone={m.status === "ACTIVE" ? "auto" : "danger"}>{m.status || "ACTIVE"}</Badge>
      ),
    },
    {
      key: "joined",
      header: "Joined",
      render: (m) => (
        <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>
          {formatDate(m.joined_at)}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      align: "r",
      render: (m) => {
        const isSoleOwner = m.role === "OWNER" && ownerCount <= 1;
        const isConfirming = confirmRemoveUserId === m.user_id;

        if (!canManageTeam) {
          return <span className="bz-faint">—</span>;
        }

        if (isConfirming) {
          return (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Button
                variant="danger"
                type="button"
                loading={removingUserId === m.user_id}
                onClick={() => handleRemoveMember(m)}
                style={{ padding: "4px 10px", fontSize: "var(--fs-0)" }}
              >
                Confirm Remove
              </Button>
              <Button
                variant="quiet"
                type="button"
                onClick={() => setConfirmRemoveUserId(null)}
                style={{ padding: "4px 8px", fontSize: "var(--fs-0)" }}
              >
                Cancel
              </Button>
            </div>
          );
        }

        return (
          <Button
            variant="quiet"
            type="button"
            disabled={isSoleOwner}
            title={
              isSoleOwner
                ? "Sole remaining OWNER cannot be removed."
                : `Remove ${m.email} from organization`
            }
            onClick={() => setConfirmRemoveUserId(m.user_id)}
            style={{
              padding: "4px 8px",
              fontSize: "var(--fs-0)",
              color: isSoleOwner ? "var(--ink-3)" : "var(--danger)",
            }}
          >
            <Trash2 size={14} />
            <span>Remove</span>
          </Button>
        );
      },
    },
  ];

  const invitationColumns: Column<TeamInvitationRecord>[] = [
    {
      key: "email",
      header: "Invited Email",
      render: (inv) => <strong style={{ color: "var(--ink)" }}>{inv.email}</strong>,
    },
    {
      key: "role",
      header: "Assigned Role",
      render: (inv) => <Badge tone={getRoleBadgeTone(inv.role)}>{inv.role}</Badge>,
    },
    {
      key: "status",
      header: "Status",
      render: (inv) => <Badge tone="gate">{inv.status || "PENDING"}</Badge>,
    },
    {
      key: "expires",
      header: "Expires",
      render: (inv) => (
        <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>
          {formatDate(inv.expires_at)}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      align: "r",
      render: (inv) =>
        canManageTeam ? (
          <Button
            variant="quiet"
            type="button"
            loading={revokingInviteId === inv.invitation_id}
            onClick={() => handleRevokeInvitation(inv)}
            style={{ padding: "4px 8px", fontSize: "var(--fs-0)", color: "var(--danger)" }}
          >
            Revoke
          </Button>
        ) : (
          <span className="bz-faint">—</span>
        ),
    },
  ];

  return (
    <div style={{ display: "grid", gap: 24 }}>
      {/* Header */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div>
          <h1 style={{ fontSize: "var(--fs-3)", fontWeight: 700, margin: 0, color: "var(--ink)" }}>
            Team Management & Role-Based Access Control
          </h1>
          <p className="bz-faint" style={{ margin: "4px 0 0", fontSize: "var(--fs-0)" }}>
            Manage organization memberships, invite operators, enforce sole-owner guardrails, and inspect RBAC permissions.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Button variant="secondary" type="button" onClick={loadAll} loading={loading}>
            <RefreshCw size={14} />
            <span>Refresh</span>
          </Button>
          <Button
            variant="primary"
            type="button"
            disabled={!canManageTeam}
            onClick={() => setShowInviteModal(true)}
          >
            <UserPlus size={15} />
            <span>Invite Member</span>
          </Button>
        </div>
      </div>

      {!canManageTeam && (
        <Banner tone="gate" title="Read-Only Team View">
          Your current role (<strong>{upperRole || "VIEWER"}</strong>) cannot invite members, modify roles,
          or revoke invitations. Only organization <strong>OWNER</strong> accounts can manage team access.
        </Banner>
      )}

      {error && (
        <Banner tone="danger" title="Team Management Error">
          {error}
        </Banner>
      )}

      {feedback && (
        <Banner tone={feedback.tone} title={feedback.title}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <span>{feedback.detail}</span>
            <Button variant="quiet" type="button" onClick={() => setFeedback(null)} style={{ padding: "2px 8px" }}>
              Dismiss
            </Button>
          </div>
        </Banner>
      )}

      {generatedInviteLink && (
        <Banner tone="auto" title={`Invitation Created for ${generatedInviteLink.email}`}>
          <div style={{ display: "grid", gap: 8 }}>
            <div style={{ fontSize: "var(--fs-0)" }}>
              Share this single-use acceptance link for role{" "}
              <strong>{generatedInviteLink.role}</strong> (valid for 7 days):
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <CopyChip value={generatedInviteLink.url} label="invitation link" />
              <span className="bz-hash bz-faint" style={{ fontSize: "0.75rem", wordBreak: "break-all" }}>
                {generatedInviteLink.url}
              </span>
              <Button
                variant="quiet"
                type="button"
                onClick={() => setGeneratedInviteLink(null)}
                style={{ padding: "2px 8px", marginLeft: "auto" }}
              >
                Dismiss
              </Button>
            </div>
          </div>
        </Banner>
      )}

      {/* Members Table */}
      <Panel
        title="Organization Members"
        actions={
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Badge tone="invested">{ownerCount} Owner{ownerCount === 1 ? "" : "s"}</Badge>
            <Badge tone="neutral">{members.length} Total</Badge>
          </div>
        }
      >
        {loading ? (
          <div style={{ display: "grid", gap: 10 }}>
            <Skeleton h={36} />
            <Skeleton h={36} />
            <Skeleton h={36} />
          </div>
        ) : (
          <DataTable
            columns={memberColumns}
            rows={members}
            rowKey={(m) => m.membership_id || m.user_id}
            empty={<EmptyState title="No team members found" />}
          />
        )}
      </Panel>

      {/* Pending Invitations */}
      <Panel
        title={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Mail size={16} />
            <span>Pending Invitations</span>
          </span>
        }
        actions={<Badge tone={invitations.length > 0 ? "gate" : "neutral"}>{invitations.length} Pending</Badge>}
      >
        {loading ? (
          <Skeleton h={48} />
        ) : (
          <DataTable
            columns={invitationColumns}
            rows={invitations}
            rowKey={(inv) => inv.invitation_id}
            empty={
              <EmptyState title="No pending invitations">
                <span style={{ fontSize: "var(--fs-0)" }}>
                  Use &ldquo;Invite Member&rdquo; to generate a role-scoped onboarding link.
                </span>
              </EmptyState>
            }
          />
        )}
      </Panel>

      {/* Expandable RBAC Role Permissions Matrix */}
      <Panel
        title={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Shield size={16} />
            <span>RBAC Role Permissions Matrix</span>
          </span>
        }
        actions={
          <Button
            variant="secondary"
            type="button"
            onClick={() => setShowMatrix((v) => !v)}
            style={{ padding: "5px 10px", fontSize: "var(--fs-0)" }}
          >
            {showMatrix ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            <span>{showMatrix ? "Hide Matrix" : "Inspect Permissions Matrix"}</span>
          </Button>
        }
      >
        {!showMatrix ? (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            {rolesMatrix.map((r) => (
              <Badge key={r.role} tone={getRoleBadgeTone(r.role)}>
                {r.role} ({r.permissions.length})
              </Badge>
            ))}
            <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>
              Click &ldquo;Inspect Permissions Matrix&rdquo; to view full role-by-permission authorization rules.
            </span>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 16 }}>
            <div style={{ display: "grid", gap: 8 }}>
              {rolesMatrix.map((r) => (
                <div
                  key={r.role}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 8,
                    padding: "8px 12px",
                    borderRadius: "var(--r-ctl)",
                    backgroundColor: "var(--paper)",
                    border: "1px solid var(--rule)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <Badge tone={getRoleBadgeTone(r.role)}>{r.role}</Badge>
                    <span style={{ fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>{r.description}</span>
                  </div>
                </div>
              ))}
            </div>

            {allUniquePermissions.length > 0 && (
              <div className="bz-tablewrap">
                <table className="bz-table">
                  <thead>
                    <tr>
                      <th>Permission</th>
                      {rolesMatrix.map((r) => (
                        <th key={r.role} style={{ textAlign: "center" }}>
                          {r.role}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {allUniquePermissions.map((perm) => (
                      <tr key={perm}>
                        <td>
                          <span className="bz-hash">{perm}</span>
                        </td>
                        {rolesMatrix.map((r) => {
                          const has = r.permissions.includes(perm);
                          return (
                            <td key={r.role} style={{ textAlign: "center" }}>
                              {has ? (
                                <Check
                                  size={15}
                                  aria-label="Allowed"
                                  style={{ color: "var(--auto)", display: "inline" }}
                                />
                              ) : (
                                <span className="bz-faint" aria-label="Not granted">
                                  —
                                </span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Panel>

      {/* Invite Member Modal */}
      {showInviteModal && (
        <div className="bz-modal-backdrop" onClick={() => setShowInviteModal(false)}>
          <div
            className="bz-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="invite-modal-title"
            style={{ padding: 24 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
              <h3 id="invite-modal-title" style={{ margin: 0, fontSize: "var(--fs-2)" }}>
                Invite Team Member
              </h3>
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                aria-label="Close modal"
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--ink-3)",
                  cursor: "pointer",
                  padding: 4,
                }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleInviteSubmit} style={{ display: "grid", gap: 16 }}>
              <Field label="Corporate Email Address">
                {(id) => (
                  <TextInput
                    id={id}
                    type="email"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="colleague@company.com"
                    required
                    disabled={inviting}
                  />
                )}
              </Field>

              <Field label="Assigned Role (RBAC)">
                {(id) => (
                  <Select
                    id={id}
                    value={inviteRole}
                    onChange={setInviteRole}
                    disabled={inviting}
                    options={BACKEND_ROLE_OPTIONS}
                  />
                )}
              </Field>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 6 }}>
                <Button variant="quiet" type="button" onClick={() => setShowInviteModal(false)}>
                  Cancel
                </Button>
                <Button variant="primary" type="submit" loading={inviting}>
                  Generate Invitation Link
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
