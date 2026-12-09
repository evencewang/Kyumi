import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronDown, Copy, Plus, RefreshCw, Settings, X } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useAuth } from '@/hooks/use-auth'
import { roleLabelFor } from '@/lib/author-utils'
import { createShareLink, listShareLinks, revokeShareLink, updateShareLink } from './share-api'
import { shareUrl } from './share-location'
import type { ShareLink, ShareRole, ShareSettings, ShareTarget } from './share-types'
import { ShareProposalReview } from './ShareProposalReview'

const field = 'h-9 w-full min-w-0 appearance-none rounded-lg border border-input bg-background pl-2.5 pr-9 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50'
const selectChevron = 'pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground'
function localDateTime(value: string) {
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
function newSettings(name: string): ShareSettings {
  return {
    access_mode: 'project_guest', audience: 'restricted', role: 'view', allow_download: true,
    recipient_grants: [{ email: '', role: 'view' }], label: name,
    expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
  }
}
function matchesTarget(link: ShareLink, target: ShareTarget) {
  return link.part_id === target.partId
    && link.draft_id === target.draftId
    && (target.draftId !== null || link.release_node_id === target.releaseNodeId)
    && link.structure_mode === target.structureMode
    && link.occurrence_path !== undefined
    && link.occurrence_path.length === target.occurrencePath.length
    && link.occurrence_path.every((id, index) => id === target.occurrencePath[index])
    && (link.context_root_part_id ?? null) === (target.contextRootPartId ?? null)
    && (link.context_release_node_id ?? null) === (target.contextReleaseNodeId ?? null)
}
function permissionLabel(link: ShareLink) {
  const roles = link.access_mode === 'project_guest' && link.audience === 'restricted'
    ? [...new Set(link.recipient_grants.map((grant) => grant.role))] : [link.role]
  return roles.map((role) => role.charAt(0).toUpperCase() + role.slice(1)).join(' / ')
}
function RoleSelect({ label, role, allowEdit = false, onChange }: { label: string; role: ShareRole; allowEdit?: boolean; onChange: (role: ShareRole) => void }) {
  return <span className="relative block min-w-0">
    <select aria-label={label} className={field} value={role} onChange={(event) => onChange(event.target.value as ShareRole)}>
      <option value="view">View</option><option value="comment">Comment</option>{allowEdit ? <option value="edit">Edit</option> : null}
    </select>
    <ChevronDown className={selectChevron} aria-hidden="true" />
  </span>
}

export function NodeShareSheet({ projectId, target, onClose }: { projectId: string; target: ShareTarget; onClose: () => void }) {
  const audienceRef = useRef<HTMLSelectElement>(null)
  const fallbackRef = useRef<HTMLInputElement>(null)
  const { user } = useAuth()
  const client = useQueryClient()
  const key = ['node-share-links', user?.id, projectId]
  const links = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => listShareLinks(projectId, signal),
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    refetchInterval: (query) => query.state.data?.links.some((link) => link.part_id === target.partId
      && link.access_mode === 'project_guest' && !link.revoked_at && Date.parse(link.expires_at) > Date.now()) ? 10_000 : false,
    refetchIntervalInBackground: false,
  })
  const [editing, setEditing] = useState<ShareLink | null>(null)
  const [settings, setSettings] = useState<ShareSettings>(() => newSettings(target.name))
  const [copied, setCopied] = useState<string | null>(null)
  const [copying, setCopying] = useState<string | null>(null)
  const [copyError, setCopyError] = useState<string | null>(null)
  const [copyFallback, setCopyFallback] = useState<ShareLink | null>(null)
  const [created, setCreated] = useState<ShareLink | null>(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { if (editing) audienceRef.current?.focus() }, [editing])
  useEffect(() => { if (copyFallback) { fallbackRef.current?.focus(); fallbackRef.current?.select() } }, [copyFallback])
  const legacy = editing?.access_mode !== 'project_guest' && Boolean(editing)
  const nodeLinks = links.data?.links.filter((link) => link.part_id === target.partId) ?? []
  const visibleLinks = created && !nodeLinks.some((link) => link.id === created.id) ? [created, ...nodeLinks] : nodeLinks
  const nextExpiry = Math.min(...visibleLinks.filter((link) => !link.revoked_at && Date.parse(link.expires_at) > now).map((link) => Date.parse(link.expires_at)))
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, nextExpiry - Date.now()), 2_147_483_647))
    return () => window.clearTimeout(timer)
  }, [nextExpiry, now])
  const usable = (link: ShareLink) => !link.revoked_at && Date.parse(link.expires_at) > now
  const latestFallback = copyFallback && (visibleLinks.find((link) => link.id === copyFallback.id) ?? copyFallback)
  const availableFallback = latestFallback && usable(latestFallback) ? latestFallback : null
  const copiedAvailable = copied && visibleLinks.some((link) => link.id === copied && usable(link))
  const currentLinks = visibleLinks.filter((link) => usable(link) && link.access_mode === 'project_guest'
    && (matchesTarget(link, target) || link.id === created?.id))
  const sortedLinks = [...currentLinks, ...visibleLinks.filter((link) => !currentLinks.includes(link))]
  const refresh = () => { void client.invalidateQueries({ queryKey: key }) }
  const resetForm = () => { setEditing(null); setSettings(newSettings(target.name)) }
  const copy = async (link: ShareLink) => {
    if (!usable(link)) return
    setCopyError(null)
    setCopyFallback(null)
    setCopying(link.id)
    try { await navigator.clipboard.writeText(shareUrl(link.capability)); setCopied(link.id) }
    catch { setCopied(null); setCopyError('Select and copy this link.'); setCopyFallback(link) }
    finally { setCopying(null) }
  }
  const save = useMutation({
    mutationFn: ({ link, settings, legacy }: { link: ShareLink | null; settings: ShareSettings; legacy: boolean }) => {
      const payload: ShareSettings = legacy ? settings : {
        ...settings, access_mode: 'project_guest', allow_download: true,
        recipient_grants: settings.audience === 'anyone' ? [] : settings.recipient_grants,
      }
      return link ? updateShareLink(projectId, link.id, payload) : createShareLink(projectId, target, payload)
    },
    onSuccess: async (link, variables) => {
      client.setQueryData<{ links: ShareLink[] }>(key, (previous) => ({ links: [link, ...(previous?.links.filter((item) => item.id !== link.id) ?? [])] }))
      const isNew = !variables.link
      if (isNew) setCreated(link)
      resetForm()
      if (isNew) await copy(link)
      refresh()
    },
  })
  const revoke = useMutation({
    mutationFn: (id: string) => revokeShareLink(projectId, id),
    onSuccess: (link, id) => {
      setCreated((previous) => previous?.id === id ? null : previous)
      setCopyFallback((previous) => previous?.id === id ? null : previous)
      setCopied((previous) => previous === id ? null : previous)
      if (editing?.id === id) resetForm()
      client.setQueryData<{ links: ShareLink[] }>(key, (previous) => previous && ({ links: previous.links.map((item) => item.id === id ? link : item) }))
      refresh()
    },
  })
  const busy = save.isPending || revoke.isPending || copying !== null
  const editLink = (link: ShareLink) => {
    save.reset()
    setEditing(link)
    setSettings({ access_mode: link.access_mode ?? 'snapshot', audience: link.audience, role: link.role, label: link.label ?? '', allow_download: link.allow_download, recipient_grants: link.recipient_grants.length || link.access_mode !== 'project_guest' ? link.recipient_grants : [{ email: '', role: link.role }], expires_at: link.expires_at })
  }
  const linkCard = (link: ShareLink) => {
    const active = usable(link)
    const status = link.revoked_at ? 'Revoked' : 'Expired'
    const label = link.label || target.name
    const members = link.invited_members ?? []
    const memberEmails = new Set(members.map((member) => member.email.toLowerCase()))
    const guests = (link.accepted_guests ?? []).filter((guest) => !memberEmails.has(guest.email.toLowerCase()))
    const knownEmails = new Set([...memberEmails, ...guests.map((guest) => guest.email.toLowerCase())])
    const effectiveGrants = link.access_mode === 'project_guest' && link.audience === 'anyone' ? [] : link.recipient_grants
    const mixedPermissions = new Set(effectiveGrants.map((grant) => grant.role)).size > 1
    const pending = effectiveGrants.filter((grant) => !knownEmails.has(grant.email.toLowerCase()))
    const recipientPermission = (email: string) => {
      const role = effectiveGrants.find((grant) => grant.email.toLowerCase() === email.toLowerCase())?.role ?? link.role
      return role.charAt(0).toUpperCase() + role.slice(1)
    }
    const scope = link.access_mode !== 'project_guest' ? 'Legacy snapshot link'
      : link.occurrence_path === undefined || link.structure_mode === undefined ? 'Older link'
      : matchesTarget(link, target) ? 'This node and descendants' : 'Other revision or placement'
    const recipientRow = (email: string, userId?: string, description?: string, accessEnds?: string) => <li className="min-w-0" key={userId ?? email}>
      <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-xs leading-5 text-muted-foreground">
        <span className="break-all font-medium text-foreground">{email}</span>
        {description && (userId || mixedPermissions) ? <span>{description}</span> : null}
        {userId ? <span className="min-w-0 break-all">User ID <span className="font-mono text-[11px]">{userId}</span></span> : null}
        <span>Link expires <time dateTime={link.expires_at}>{new Date(link.expires_at).toLocaleString()}</time></span>
        <span>Link created <time dateTime={link.created_at}>{new Date(link.created_at).toLocaleString()}</time></span>
        {accessEnds && Date.parse(accessEnds) !== Date.parse(link.expires_at) ? <span>Access ends <time dateTime={accessEnds}>{new Date(accessEnds).toLocaleString()}</time></span> : null}
      </div>
    </li>
    return <article aria-label={label} className="flex min-w-0 items-center gap-4 rounded-lg border p-3" key={link.id}>
      <div className="min-w-0 flex-1">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-sm font-medium">{label}</h3>
          <div className="flex flex-wrap gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>{link.audience === 'anyone' ? 'Anyone with the link' : link.access_mode === 'project_guest' ? 'Specific people' : 'Restricted'}{permissionLabel(link) ? ` · ${permissionLabel(link)}` : ''}</span>
            <span aria-hidden="true">·</span><span>{scope}</span>
          </div>
        </div>
        {!link.revoked_at ? <div className="flex shrink-0 items-center gap-1">
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Settings" title="Link settings" disabled={busy} className="text-muted-foreground" onClick={() => editLink(link)}><Settings className="size-3.5" aria-hidden="true" /></Button>
          {active ? <Button type="button" size="sm" disabled={busy} onClick={() => { void copy(link) }}>{copied === link.id ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{copying === link.id ? 'Copying…' : copied === link.id ? 'Copied' : 'Copy link'}</Button> : null}
        </div> : null}
      </div>
        <div className="mt-2 min-w-0 space-y-3">
          {guests.length > 0 ? <ul className="space-y-3" aria-label={`Accepted guests for ${label}`}>{guests.map((guest) => recipientRow(guest.email, guest.user_id, `Guest · ${recipientPermission(guest.email)}`, guest.expires_at))}</ul> : null}
          {members.length > 0 ? <ul className="space-y-3" aria-label={`Invited organization members for ${label}`}>{members.map((member) => recipientRow(member.email, member.user_id, `${roleLabelFor(undefined, member.role_key)} · Already has organization access`))}</ul> : null}
          {pending.length > 0 ? <ul className="space-y-3" aria-label={`Invited people for ${label}`}>{pending.map((grant) => recipientRow(grant.email, undefined, `${active ? 'Invited · ' : ''}${grant.role.charAt(0).toUpperCase() + grant.role.slice(1)}`))}</ul> : null}
          {!guests.length && !members.length && !pending.length ? <ul aria-label={`Access for ${label}`}>{recipientRow(link.audience === 'anyone' ? 'Anyone with the link' : 'Organization members', undefined, link.access_mode === 'project_guest' && active ? 'No active guests.' : undefined)}</ul> : null}
        </div>
      </div>
      {active ? <Button type="button" variant="ghost" size="lg" disabled={busy} title="Revoke this link for everyone" className="min-w-22 shrink-0 px-3 text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => revoke.mutate(link.id)}>Revoke</Button> : <span className="inline-flex h-9 min-w-22 shrink-0 items-center justify-center rounded-full bg-muted px-3 text-sm font-medium text-muted-foreground">{status}</span>}
    </article>
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose() }}>
    <DialogContent className="flex max-h-[92dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[56rem]">
      <header className="min-w-0 shrink-0 border-b px-5 py-4 pr-20">
        <DialogTitle className="line-clamp-2 break-words leading-6" title={`Share ${target.name}`}>Share {target.name}</DialogTitle>
        <DialogDescription className="mt-1 text-xs">Share this node and its descendants.</DialogDescription>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Refresh status" title={links.isFetching ? 'Refreshing…' : 'Refresh status'} disabled={links.isFetching} className="absolute top-2 right-10 text-muted-foreground" onClick={() => { void links.refetch() }}><RefreshCw className={`size-3.5${links.isFetching ? ' motion-safe:animate-spin' : ''}`} aria-hidden="true" /></Button>
      </header>
      <div className="min-h-0 min-w-0 overflow-y-auto">
        <form aria-label="Link settings" className="min-w-0 space-y-3 px-5 py-4" onSubmit={(event) => { event.preventDefault(); if (!busy) save.mutate({ link: editing, settings, legacy }) }}>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold">{editing ? 'Edit link' : 'Add person'}</h2>
            {editing ? <span className="min-w-0 break-words text-xs text-muted-foreground">{editing.label || target.name}</span> : null}
          </div>
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1.4fr]">
              <label className="min-w-0 space-y-1.5"><span className="text-xs font-medium">Who can open</span><span className="relative block min-w-0">
                <select ref={audienceRef} className={field} value={settings.audience} onChange={(event) => {
                  const audience = event.target.value as ShareSettings['audience']
                  setSettings({ ...settings, audience, recipient_grants: !legacy && audience === 'restricted' && !settings.recipient_grants.length ? [{ email: '', role: settings.role }] : settings.recipient_grants })
                }}>
                  <option value="restricted">{legacy ? 'Organization and invited people' : 'Specific people'}</option><option value="anyone">Anyone with the link</option>
                </select>
                <ChevronDown className={selectChevron} aria-hidden="true" />
              </span></label>
              <label className="min-w-0 space-y-1.5"><span className="text-xs font-medium">{!legacy && settings.audience === 'restricted' ? 'Default for new people' : 'Link permission'}</span><RoleSelect label={!legacy && settings.audience === 'restricted' ? 'Default for new people' : 'Link permission'} role={settings.role} allowEdit={legacy} onChange={(role) => setSettings({ ...settings, role })} /></label>
              <label className="min-w-0 space-y-1.5"><span className="text-xs font-medium">Link name</span><Input className="h-9 text-sm" value={settings.label} onChange={(event) => setSettings({ ...settings, label: event.target.value })} /></label>
              <label className="min-w-0 space-y-1.5"><span className="text-xs font-medium">Expires</span><Input className="h-9 min-w-0 text-sm" type="datetime-local" required min={localDateTime(new Date().toISOString())} value={localDateTime(settings.expires_at)} onChange={(event) => { if (event.target.value) setSettings({ ...settings, expires_at: new Date(event.target.value).toISOString() }) }} /></label>
            </div>
            {legacy || settings.audience === 'restricted' ? <fieldset className="min-w-0 space-y-2">
              <legend className="mb-1.5 text-xs font-medium">Invited people and permissions</legend>
              {settings.recipient_grants.map((grant, index) => <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2" key={index}>
                <Input aria-label={`Invited email ${index + 1}`} className="h-9 text-sm" type="email" placeholder="name@company.com" required value={grant.email} onChange={(event) => setSettings({ ...settings, recipient_grants: settings.recipient_grants.map((item, position) => position === index ? { ...item, email: event.target.value } : item) })} />
                <div className="w-28 min-w-0"><RoleSelect label={`Permission for invited email ${index + 1}`} role={grant.role} allowEdit={legacy} onChange={(role) => setSettings({ ...settings, recipient_grants: settings.recipient_grants.map((item, position) => position === index ? { ...item, role } : item) })} /></div>
                <Button type="button" variant="ghost" size="icon" aria-label={`Remove invited email ${index + 1}`} className="text-muted-foreground hover:text-destructive" onClick={() => {
                  const remaining = settings.recipient_grants.filter((_, position) => position !== index)
                  setSettings({ ...settings, recipient_grants: remaining.length || legacy ? remaining : [{ email: '', role: settings.role }] })
                }}><X aria-hidden="true" /></Button>
              </div>)}
            </fieldset> : null}
            {legacy ? <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={settings.allow_download} onChange={(event) => setSettings({ ...settings, allow_download: event.target.checked })} />Allow source downloads</label> : null}
            <p className="text-xs leading-5 text-muted-foreground">{legacy ? 'This snapshot retains its previous permissions.' : settings.audience === 'restricted' ? 'Each person gets the permission beside their email. The default applies to people added next. Verified sign-in required. Members keep their existing access.' : `${settings.role === 'comment' ? 'Browse, download, and comment.' : 'Browse and download.'} Verified sign-in required. Members keep their existing access.`}</p>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {legacy || settings.audience === 'restricted' ? <Button type="button" variant="ghost" size="sm" className="mr-auto" onClick={() => setSettings({ ...settings, recipient_grants: [...settings.recipient_grants, { email: '', role: legacy ? 'view' : settings.role }] })}><Plus aria-hidden="true" />Add person</Button> : null}
              {editing ? <Button type="button" variant="outline" disabled={busy} onClick={() => { save.reset(); resetForm() }}>Cancel editing</Button> : null}
              <Button disabled={busy || (!legacy && settings.audience === 'restricted' && (!settings.recipient_grants.length || settings.recipient_grants.some((grant) => !grant.email.trim())))} type="submit">{save.isPending ? 'Saving…' : editing ? 'Save link settings' : 'Create & copy link'}</Button>
            </div>
          </fieldset>
          {save.error ? <p role="alert" className="break-words text-xs text-destructive">{save.error.message}</p> : null}
          {copyError && availableFallback ? <div className="space-y-1.5"><p role="alert" className="text-xs">{copyError}</p><div className="flex min-w-0 gap-2"><Input ref={fallbackRef} aria-label="Share link" className="text-xs" readOnly value={shareUrl(availableFallback.capability)} /><Button type="button" variant="outline" disabled={busy} onClick={() => { void copy(availableFallback) }}><Copy aria-hidden="true" />Copy</Button></div></div> : copiedAvailable ? <p role="status" className="flex items-center gap-2 text-xs"><Check className="size-4" aria-hidden="true" />Link copied</p> : null}
        </form>
        <section className="min-w-0 border-t" aria-label="Shared links">
          <div className="flex items-center justify-between gap-2 px-5 py-3">
            <h2 className="text-sm font-semibold">Shared links <span className="font-normal text-muted-foreground">{visibleLinks.length}</span></h2>
            <p className="text-xs text-muted-foreground">Current and previous links</p>
          </div>
          <div className="max-h-[34dvh] min-h-24 space-y-3 overflow-y-auto overscroll-contain px-5 pb-4" role="region" aria-label="Shared link history" tabIndex={0}>
            {links.isPending ? <p role="status" className="text-xs text-muted-foreground">Loading links…</p> : null}
            {links.error ? <p role="alert" className="break-words text-xs text-destructive">{links.data ? 'Could not refresh link status. Showing the last loaded status. ' : ''}{links.error.message}</p> : null}
            {revoke.error ? <p role="alert" className="break-words text-xs text-destructive">{revoke.error.message}</p> : null}
            {!links.isPending && !links.error && !visibleLinks.length ? <p className="text-xs text-muted-foreground">No shared links yet.</p> : null}
            {sortedLinks.map(linkCard)}
            {nodeLinks.some((link) => link.access_mode !== 'project_guest') ? <ShareProposalReview partId={target.partId} /> : null}
          </div>
        </section>
      </div>
    </DialogContent>
  </Dialog>
}
