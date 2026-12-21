import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { LocalAdminBranch, LocalAdminMember, LocalInvitation, LocalInvitationBranch, LocalInvitationRole, LocalWorkspaceUser } from '../../../preload/index.js';

type Props = {
  apiOnline: boolean;
  onAccepted: (user: LocalWorkspaceUser) => void;
};

export default function IdentityManagement({ apiOnline, onAccepted }: Props) {
  const [roles, setRoles] = useState<LocalInvitationRole[]>([]);
  const [branches, setBranches] = useState<LocalInvitationBranch[]>([]);
  const [invitations, setInvitations] = useState<LocalInvitation[]>([]);
  const [adminBranches, setAdminBranches] = useState<LocalAdminBranch[]>([]);
  const [adminMembers, setAdminMembers] = useState<LocalAdminMember[]>([]);
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [roleId, setRoleId] = useState('');
  const [branchIds, setBranchIds] = useState<string[]>([]);
  const [acceptanceToken, setAcceptanceToken] = useState('');
  const [previewToken, setPreviewToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyInvitationId, setBusyInvitationId] = useState('');
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [roleResult, branchResult, invitationResult] = await Promise.all([
        window.biasharaOne.listInvitationRoles(),
        window.biasharaOne.listInvitationBranches(),
        window.biasharaOne.listInvitations()
      ]);
      setRoles(roleResult.data);
      setBranches(branchResult.data);
      setInvitations(invitationResult.data);
      setRoleId(current => roleResult.data.some(role => role.id === current) ? current : roleResult.data[0]?.id ?? '');
      const [branchesResult, membersResult] = await Promise.allSettled([
        window.biasharaOne.listAdminBranches(),
        window.biasharaOne.listAdminMembers()
      ]);
      if (branchesResult.status === 'fulfilled') setAdminBranches(branchesResult.value.data);
      if (membersResult.status === 'fulfilled') setAdminMembers(membersResult.value.data);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Invitation administration is unavailable.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function createInvitation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!roleId) {
      setError('Choose an authorized role before inviting a member.');
      return;
    }
    setBusy(true);
    setError('');
    setStatus('');
    setPreviewToken('');
    try {
      const result = await window.biasharaOne.createInvitation({
        email: email.trim(),
        ...(fullName.trim() ? { fullName: fullName.trim() } : {}),
        roleId,
        branchIds
      });
      setEmail('');
      setFullName('');
      setBranchIds([]);
      setPreviewToken(result.data.previewToken ?? '');
      setStatus(result.data.invitation.deliveryStatus === 'captured'
        ? 'Invitation saved in the development capture adapter. No email was sent.'
        : 'Invitation accepted by the configured email provider. Recipient delivery is not confirmed.');
      await load();
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'The invitation could not be created.');
    } finally {
      setBusy(false);
    }
  }

  async function resend(invitationId: string) {
    setBusyInvitationId(invitationId);
    setError('');
    setStatus('');
    setPreviewToken('');
    try {
      const result = await window.biasharaOne.resendInvitation(invitationId);
      setPreviewToken(result.data.previewToken ?? '');
      setStatus(result.data.invitation.deliveryStatus === 'captured'
        ? 'A fresh token was captured for development; no email was sent.'
        : 'A fresh invitation was accepted by the configured email provider.');
      await load();
    } catch (resendError) {
      setError(resendError instanceof Error ? resendError.message : 'The invitation could not be resent.');
    } finally {
      setBusyInvitationId('');
    }
  }

  async function revoke(invitationId: string) {
    setBusyInvitationId(invitationId);
    setError('');
    setStatus('');
    try {
      await window.biasharaOne.revokeInvitation(invitationId);
      setStatus('Invitation revoked. Its token can no longer be used.');
      await load();
    } catch (revokeError) {
      setError(revokeError instanceof Error ? revokeError.message : 'The invitation could not be revoked.');
    } finally {
      setBusyInvitationId('');
    }
  }

  async function acceptExistingInvitation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const result = await window.biasharaOne.acceptInvitation({ token: acceptanceToken.trim() });
      setAcceptanceToken('');
      onAccepted(result.user);
      setStatus('Invitation accepted. Your business membership is active.');
      await load();
    } catch (acceptError) {
      setError(acceptError instanceof Error ? acceptError.message : 'The invitation could not be accepted.');
    } finally {
      setBusy(false);
    }
  }

  function toggleBranch(branchId: string) {
    setBranchIds(current => current.includes(branchId)
      ? current.filter(id => id !== branchId)
      : [...current, branchId]);
  }

  return <article className="panel identity-management-panel">
    <div className="panel-heading">
      <div>
        <p className="panel-eyebrow">TEAM ACCESS</p>
        <h2>Business invitations</h2>
        <p className="panel-description">Invite teammates with only the role permissions and branch access you are authorized to grant.</p>
      </div>
      <span className="heading-icon" aria-hidden="true">+</span>
    </div>

    {error && <p className="identity-feedback identity-error" role="alert">{error}</p>}
    {status && <p className="identity-feedback identity-status" role="status">{status}</p>}
    {previewToken && <div className="identity-token-preview">
      <strong>Development invitation token</strong>
      <code>{previewToken}</code>
      <small>This capture adapter does not send email. Share this token only with the intended invitee.</small>
    </div>}

    <form className="identity-invite-form" onSubmit={createInvitation}>
      <label>Email address<input type="email" autoComplete="email" maxLength={254} value={email} onChange={event => setEmail(event.target.value)} required /></label>
      <label>Full name <span className="identity-optional">OPTIONAL</span><input autoComplete="name" maxLength={120} value={fullName} onChange={event => setFullName(event.target.value)} placeholder="Name shown in the invitation" /></label>
      <label>Custom role<select value={roleId} onChange={event => setRoleId(event.target.value)} required disabled={loading || roles.length === 0}>
        {roles.length === 0 && <option value="">No authorized roles available</option>}
        {roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
      </select></label>
      <fieldset className="identity-branches">
        <legend>Branch access <small>Leave all unchecked to allow every branch you can manage.</small></legend>
        {branches.length === 0
          ? <small>No assignable active branches.</small>
          : branches.map(branch => <label key={branch.id}>
            <input type="checkbox" checked={branchIds.includes(branch.id)} onChange={() => toggleBranch(branch.id)} />
            <span>{branch.name}</span>
          </label>)}
      </fieldset>
      <button className="primary-button" type="submit" disabled={!apiOnline || busy || loading || roles.length === 0}>
        {busy ? 'Creating invitation…' : 'Create invitation'}
      </button>
    </form>

    <div className="identity-invitation-list">
      <div className="identity-list-heading">
        <h3>Invitation history</h3>
        <button className="icon-button" type="button" onClick={() => void load()} disabled={loading || !apiOnline}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>
      {invitations.length === 0 && !loading
        ? <p className="identity-empty">No invitations are visible for your authorized branch scope.</p>
        : invitations.map(invitation => <div className="identity-invitation-row" key={invitation.id}>
          <div className="identity-invitation-info">
            <strong>{invitation.fullName}</strong>
            <span>{invitation.email} · {invitation.roleName}</span>
            <small>{invitation.branchIds.length ? `${invitation.branchIds.length} restricted branch(es)` : 'All authorized branches'} · {invitation.deliveryStatus === 'captured' ? 'Development capture only' : `Email ${invitation.deliveryStatus}`}</small>
          </div>
          <span className={`identity-invitation-status status-${invitation.status.replaceAll('_', '-')}`}>{invitation.status.replaceAll('_', ' ')}</span>
          {(invitation.status === 'pending' || invitation.status === 'expired' || invitation.status === 'delivery_failed') && <div className="identity-actions">
            <button type="button" className="secondary-button" disabled={!apiOnline || busyInvitationId === invitation.id} onClick={() => void resend(invitation.id)}>
              {busyInvitationId === invitation.id ? 'Working…' : 'Resend'}
            </button>
            {invitation.status === 'pending' && <button type="button" className="text-danger-button" disabled={!apiOnline || busyInvitationId === invitation.id} onClick={() => void revoke(invitation.id)}>Revoke</button>}
          </div>}
        </div>)}
    </div>

    {(adminBranches.length > 0 || adminMembers.length > 0) && <div className="identity-admin-lists">
      {adminBranches.length > 0 && <div>
        <h3>Branches</h3>
        {adminBranches.map(branch => <div className="identity-invitation-row" key={branch.id}>
          <div className="identity-invitation-info"><strong>{branch.name}</strong><span>{branch.code} · {branch.timezone}</span></div>
          <span className={`identity-invitation-status status-${branch.status}`}>{branch.status}</span>
        </div>)}
      </div>}
      {adminMembers.length > 0 && <div>
        <h3>Members</h3>
        {adminMembers.map(member => <div className="identity-invitation-row" key={member.id}>
          <div className="identity-invitation-info"><strong>{member.fullName}</strong><span>{member.email} · {member.role}</span><small>{member.branchIds.length} branch assignment(s)</small></div>
          <span className={`identity-invitation-status status-${member.active ? 'active' : 'inactive'}`}>{member.active ? 'active' : 'inactive'}</span>
        </div>)}
      </div>}
    </div>}

    <form className="identity-accept-form" onSubmit={acceptExistingInvitation}>
      <label>Accept an invitation while signed in<input value={acceptanceToken} onChange={event => setAcceptanceToken(event.target.value)} placeholder="Paste the one-time invitation token" pattern="[A-Za-z0-9_-]{43}" required /></label>
      <button className="secondary-button" type="submit" disabled={!apiOnline || busy || acceptanceToken.length !== 43}>
        {busy ? 'Accepting…' : 'Accept invitation'}
      </button>
    </form>
  </article>;
}
