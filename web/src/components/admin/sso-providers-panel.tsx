'use client'

import { Check, Copy, Plus } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { Panel } from '@/components/admin/page-header'
import { StatusLabel } from '@/components/admin/status'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { useAdminSsoProviders, useUpdateSsoProvider } from '@/hooks/use-admin'
import { useCopy } from '@/hooks/use-copy'
import { getSsoPreset, SSO_PRESETS, type SsoPreset } from '@/lib/sso-presets'
import { updateSsoProviderSchema } from '@/lib/validations/sso'
import { isCustomSsoProviderId, isOidcSsoProvider, type SsoProviderSettings } from '@/types/sso'

const SLUG_PATTERN = '[a-z0-9]+(-[a-z0-9]+)*'

interface ProviderDraft {
  /** New providers only: a preset id, or `custom` for a typed issuer. */
  preset?: string
  /** The one value the preset turns into an issuer. */
  presetValue?: string
  enabled?: boolean
  clientId?: string
  issuer?: string
  internalIssuer?: string
  name?: string
  slug?: string
}

interface ProviderFormProps {
  provider?: SsoProviderSettings
  publicUrl?: string
  existingProviders?: SsoProviderSettings[]
  onSaved?: () => void
}

function ProviderForm({ provider, publicUrl, existingProviders, onSaved }: ProviderFormProps) {
  const update = useUpdateSsoProvider()
  const { copied, copy } = useCopy()
  const [draft, setDraft] = useState<ProviderDraft>({})
  const [clientSecret, setClientSecret] = useState('')
  const [saveError, setSaveError] = useState<string>()

  const slug = draft.slug ?? ''
  const id = provider?.id ?? (`oidc-${slug}` as const)
  const isNew = !provider
  const isOidc = isNew || isOidcSsoProvider(id)
  const fieldId = provider?.id ?? 'new-oidc'
  const name = draft.name ?? provider?.name ?? ''
  const enabled = draft.enabled ?? provider?.enabled ?? false
  const clientId = draft.clientId ?? provider?.clientId ?? ''
  const preset = isNew ? getSsoPreset(draft.preset ?? '') : undefined
  const presetValue = draft.presetValue ?? preset?.field.defaultValue ?? ''
  const presetIssuer = preset?.issuer(presetValue)
  const issuer = preset ? presetIssuer ?? '' : draft.issuer ?? provider?.issuer ?? ''
  const internalIssuer = draft.internalIssuer ?? provider?.internalIssuer ?? ''
  const hasSecret = provider?.hasSecret ?? false
  const secretUnreadable = provider?.secretStatus === 'unreadable'

  const clientIdChanged = clientId.trim() !== (provider?.clientId ?? '')
  const wasLegacy = provider?.callbackPath === '/api/auth/callback/keycloak'
  const issuerChanged = wasLegacy
    ? issuer.trim().replace(/\/$/, '') !== provider.issuer
    : issuer.trim() !== (provider?.issuer ?? '')
  const internalIssuerChanged = internalIssuer.trim() !== (provider?.internalIssuer ?? '')
  const nameChanged = name.trim() !== (provider?.name ?? '')
  const dirty =
    enabled !== (provider?.enabled ?? false) ||
    clientIdChanged || issuerChanged || internalIssuerChanged || nameChanged || Boolean(clientSecret)
  const idTaken = isNew && existingProviders?.some((entry) => entry.id === id)

  const callbackPath = isNew
    ? isCustomSsoProviderId(id) && !idTaken ? `/api/auth/callback/${id}` : ''
    : id === 'oidc' && issuerChanged ? '/api/auth/callback/oidc' : provider.callbackPath
  const origin = publicUrl ?? (typeof window === 'undefined' ? undefined : window.location.origin)
  const callbackUrl = callbackPath && origin ? new URL(callbackPath, origin).href : callbackPath
  const needsNewSecret = hasSecret && (issuerChanged || internalIssuerChanged)
  const canSave = isNew ? Boolean(name.trim()) && Boolean(callbackPath) : dirty

  function choosePreset(value: string) {
    const next = getSsoPreset(value)
    setDraft((current) => {
      const previous = getSsoPreset(current.preset ?? '')
      // Replace the suggested name and ID, never ones the admin typed.
      const keep = (typed: string | undefined, suggested: (p: SsoPreset) => string) =>
        typed && typed !== (previous ? suggested(previous) : undefined) ? typed : undefined
      return {
        ...current,
        preset: value,
        presetValue: undefined,
        name: keep(current.name, (p) => p.name) ?? next?.name ?? current.name,
        slug: keep(current.slug, (p) => p.slug) ?? next?.slug ?? current.slug,
      }
    })
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSave || update.isPending) return
    setSaveError(undefined)
    if (preset && !presetIssuer) {
      setSaveError(preset.invalid)
      return
    }
    const input = updateSsoProviderSchema.safeParse({
      id,
      enabled,
      ...(isNew ? { create: true } : {}),
      ...(clientIdChanged ? { clientId } : {}),
      ...(issuerChanged ? { issuer } : {}),
      ...(internalIssuerChanged ? { internalIssuer: internalIssuer.trim() || null } : {}),
      ...(nameChanged ? { name } : {}),
      ...(clientSecret ? { clientSecret } : {}),
    })
    if (!input.success) {
      setSaveError(input.error.issues[0]?.message ?? 'Check the provider settings and try again.')
      return
    }
    update.mutate(input.data, {
      onSuccess: () => {
        setDraft({})
        onSaved?.()
      },
      onError: (error) => setSaveError(error.message),
      onSettled: () => {
        setClientSecret('')
        update.reset()
      },
    })
  }

  return (
    <form aria-label={provider ? `${provider.name} settings` : 'New OpenID Connect provider'} autoComplete="off" onSubmit={save}>
      <fieldset disabled={update.isPending} className={isNew ? 'space-y-4' : 'space-y-4 p-4'}>
        {isNew && (
          <div className="space-y-2">
            <Label htmlFor={`${fieldId}-preset`}>Provider type</Label>
            <Select value={preset?.id ?? 'custom'} onValueChange={choosePreset}>
              <SelectTrigger id={`${fieldId}-preset`} className="sm:w-72">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="custom">Custom OpenID Connect</SelectItem>
                {SSO_PRESETS.map((entry) => (
                  <SelectItem key={entry.id} value={entry.id}>{entry.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {isOidc && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor={`${fieldId}-name`}>Display name</Label>
              <Input
                id={`${fieldId}-name`}
                value={name}
                onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
                placeholder="Company sign-in"
                maxLength={80}
                required
              />
            </div>
            {isNew && (
              <div className="space-y-2">
                <Label htmlFor={`${fieldId}-slug`}>Provider ID</Label>
                <div className="flex">
                  <span aria-hidden="true" className="flex h-9 items-center rounded-l-md border border-r-0 border-input bg-muted px-3 font-mono text-xs">
                    oidc-
                  </span>
                  <Input
                    id={`${fieldId}-slug`}
                    value={slug}
                    onChange={(event) => setDraft((current) => ({ ...current, slug: event.target.value }))}
                    placeholder="company"
                    pattern={SLUG_PATTERN}
                    maxLength={59}
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    aria-invalid={idTaken || undefined}
                    aria-describedby={`${fieldId}-slug-hint`}
                    className="rounded-l-none font-mono"
                  />
                </div>
                <p id={`${fieldId}-slug-hint`} className={idTaken ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
                  {idTaken ? 'This provider ID is already in use.' : 'Starts with oidc-. Use lowercase letters, numbers, and hyphens.'}
                </p>
              </div>
            )}
          </div>
        )}

        <div className="space-y-2">
          <Label htmlFor={`${fieldId}-callback`}>Authorized callback URL</Label>
          <div className="flex gap-2">
            <Input
              id={`${fieldId}-callback`}
              readOnly
              value={callbackUrl}
              placeholder="Set a provider ID to generate the URL"
              onFocus={(event) => event.currentTarget.select()}
              className="font-mono text-xs"
            />
            <Button
              variant="secondary"
              size="icon"
              className="shrink-0"
              disabled={!callbackUrl}
              onClick={() => void copy(callbackUrl, 'Callback URL copied')}
            >
              {copied ? <Check className="text-emerald-500" /> : <Copy />}
              <span className="sr-only">Copy {provider?.name ?? 'provider'} callback URL</span>
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">Register this URL with your identity provider.</p>
        </div>

        {isOidc && (
          <div className="grid gap-4 sm:grid-cols-2">
            {preset ? (
              <>
                <div className="space-y-2">
                  <Label htmlFor={`${fieldId}-preset-value`}>{preset.field.label}</Label>
                  <Input
                    id={`${fieldId}-preset-value`}
                    value={presetValue}
                    onChange={(event) => setDraft((current) => ({ ...current, presetValue: event.target.value }))}
                    placeholder={preset.field.placeholder}
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    aria-invalid={(presetValue.trim() !== '' && !presetIssuer) || undefined}
                    aria-describedby={`${fieldId}-preset-value-hint`}
                  />
                  <p id={`${fieldId}-preset-value-hint`} className="text-xs text-muted-foreground">
                    {preset.field.hint}
                  </p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor={`${fieldId}-issuer`}>Issuer URL</Label>
                  <Input
                    id={`${fieldId}-issuer`}
                    readOnly
                    value={issuer}
                    placeholder={`Filled in from the ${preset.field.label.toLowerCase()}`}
                    className="font-mono text-xs"
                  />
                </div>
              </>
            ) : (
              <>
                <div className="space-y-2">
                  <Label htmlFor={`${fieldId}-issuer`}>Issuer URL</Label>
                  <Input
                    id={`${fieldId}-issuer`}
                    type="url"
                    value={issuer}
                    onChange={(event) => setDraft((current) => ({ ...current, issuer: event.target.value }))}
                    placeholder="https://sso.example.com/realms/company"
                    autoCapitalize="none"
                    spellCheck={false}
                    required={enabled}
                    aria-describedby={`${fieldId}-issuer-hint`}
                  />
                  <p id={`${fieldId}-issuer-hint`} className="text-xs text-muted-foreground">
                    Use the issuer listed in your provider’s OpenID Connect discovery document.
                  </p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor={`${fieldId}-internal-issuer`}>Internal issuer URL (optional)</Label>
                  <Input
                    id={`${fieldId}-internal-issuer`}
                    type="url"
                    value={internalIssuer}
                    onChange={(event) => setDraft((current) => ({ ...current, internalIssuer: event.target.value }))}
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-describedby={`${fieldId}-internal-issuer-hint`}
                  />
                  <p id={`${fieldId}-internal-issuer-hint`} className="text-xs text-muted-foreground">
                    Private address the server uses to reach the same identity provider.
                  </p>
                </div>
              </>
            )}
            {wasLegacy && issuerChanged && (
              <p className="text-xs text-destructive sm:col-span-2">
                Changing the issuer moves this provider off its original Keycloak connection, and it
                cannot be moved back. People who signed in through it before will not be able to
                sign in with those accounts through it again.
              </p>
            )}
            <p className="text-xs text-muted-foreground sm:col-span-2">
              With <code>AUTH_SSO_CREATE_USERS=true</code>, anyone who can sign in to this
              identity provider gets an account here, even while registration is closed. Only
              connect an identity provider you control.
            </p>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor={`${fieldId}-client-id`}>Client ID</Label>
            <Input
              id={`${fieldId}-client-id`}
              value={clientId}
              onChange={(event) => setDraft((current) => ({ ...current, clientId: event.target.value }))}
              maxLength={512}
              autoCapitalize="none"
              spellCheck={false}
              required={enabled}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${fieldId}-client-secret`}>Client secret</Label>
            <Input
              id={`${fieldId}-client-secret`}
              type="password"
              value={clientSecret}
              onChange={(event) => setClientSecret(event.target.value)}
              maxLength={4096}
              autoComplete="new-password"
              required={(enabled && !hasSecret) || needsNewSecret}
              aria-describedby={hasSecret || secretUnreadable ? `${fieldId}-secret-hint` : undefined}
            />
            {secretUnreadable && (
              <p id={`${fieldId}-secret-hint`} className="text-xs text-destructive">
                The saved secret can’t be read because <code>AUTH_SECRET</code> changed. Set{' '}
                <code>AUTH_SECRET_PREVIOUS</code> to the old value and restart, or enter the secret
                again.
              </p>
            )}
            {hasSecret && (
              <p id={`${fieldId}-secret-hint`} className="text-xs text-muted-foreground">
                {needsNewSecret ? 'Enter a client secret for the updated issuer configuration.' : 'A secret is saved. Enter a new one to replace it.'}
              </p>
            )}
          </div>
        </div>
        {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <div className="flex items-center gap-2">
            <Switch
              id={`${fieldId}-enabled`}
              checked={enabled}
              onCheckedChange={(checked) => setDraft((current) => ({ ...current, enabled: checked }))}
              disabled={update.isPending}
            />
            <Label htmlFor={`${fieldId}-enabled`}>Enable sign-in</Label>
          </div>
          <Button type="submit" disabled={!canSave || update.isPending}>
            {update.isPending ? 'Saving…' : isNew ? 'Add provider' : 'Save settings'}
          </Button>
        </div>
      </fieldset>
    </form>
  )
}

function providerDescription(provider: SsoProviderSettings) {
  if (provider.source === 'environment') return 'Configured through the environment. Save here to manage it from the admin console.'
  if (provider.id === 'github') return 'Use a GitHub OAuth app.'
  if (provider.id === 'google') return 'Use a Google OAuth client for Gmail and Google Workspace accounts.'
  if (isCustomSsoProviderId(provider.id)) return `OpenID Connect · ${provider.id}`
  return 'Use a confidential OpenID Connect client from your identity provider.'
}

export function SsoProvidersPanel({ publicUrl }: { publicUrl?: string }) {
  const providers = useAdminSsoProviders()
  const [adding, setAdding] = useState(false)

  if (providers.isPending) {
    return (
      <div role="status" aria-label="Loading sign-in providers" aria-busy="true" className="max-w-3xl space-y-4">
        <Skeleton className="h-52 w-full" />
        <Skeleton className="h-52 w-full" />
        <Skeleton className="h-52 w-full" />
      </div>
    )
  }

  if (!providers.data) {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-destructive">
          Could not load sign-in providers. {providers.error?.message}
        </p>
        <Button variant="outline" onClick={() => void providers.refetch()}>Retry</Button>
      </div>
    )
  }

  return (
    <div className="max-w-3xl space-y-4">
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogTrigger asChild>
          <Button variant="outline">
            <Plus />
            Add OpenID Connect provider
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Add OpenID Connect provider</DialogTitle>
            <DialogDescription>
              Pick Microsoft Entra ID, Okta, GitLab or Auth0 to fill in the issuer, or enter any
              OpenID Connect issuer. Then choose a display name and a permanent ID.
            </DialogDescription>
          </DialogHeader>
          {adding && (
            <ProviderForm
              publicUrl={publicUrl}
              existingProviders={providers.data}
              onSaved={() => setAdding(false)}
            />
          )}
        </DialogContent>
      </Dialog>
      {providers.data.map((provider) => (
        <Panel
          key={provider.id}
          headingId={`panel-sso-${provider.id}`}
          title={provider.name}
          description={providerDescription(provider)}
          actions={
            <StatusLabel status={provider.enabled ? 'ok' : 'off'} label={provider.enabled ? 'Enabled' : 'Disabled'} />
          }
        >
          <ProviderForm provider={provider} publicUrl={publicUrl} />
        </Panel>
      ))}
    </div>
  )
}
