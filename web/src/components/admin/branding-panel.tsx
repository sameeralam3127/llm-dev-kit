'use client'

import { Check, RotateCcw, Trash2, Upload } from 'lucide-react'
import { useRouter } from 'next/navigation'
import * as React from 'react'
import { toast } from 'sonner'

import { Panel } from '@/components/admin/page-header'
import { BrandMark } from '@/components/brand/brand-mark'
import { BrandingProvider } from '@/components/brand/branding-provider'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { api } from '@/lib/api-client'
import {
  ACCENT_PRESETS,
  type Branding,
  BRANDING_LOGO_MAX_BYTES,
  checkAccentContrast,
  isSafeLogoUrl,
  resolveAccentTheme,
  sanitizeLogoUrl,
} from '@/lib/branding'
import { cn } from '@/lib/utils'
import type { BrandingSettingsDTO } from '@/lib/validations/branding'

function isExternalUrl(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.startsWith('https://') || trimmed.startsWith('http://')
}

export function BrandingPanel({ initial }: { initial: BrandingSettingsDTO }) {
  const router = useRouter()
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)

  const [settings, setSettings] = React.useState(initial)
  const [appName, setAppName] = React.useState(initial.overrides.appName ?? '')
  const [tagline, setTagline] = React.useState(initial.overrides.tagline ?? '')
  const [assistantName, setAssistantName] = React.useState(initial.overrides.assistantName ?? '')
  const [logoUrl, setLogoUrl] = React.useState(initial.overrides.logoUrl ?? '')
  const [accentColor, setAccentColor] = React.useState(initial.overrides.accentColor ?? '')

  const [saving, setSaving] = React.useState(false)
  const [uploading, setUploading] = React.useState(false)
  const [resetOpen, setResetOpen] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const syncFromSettings = React.useCallback((next: BrandingSettingsDTO) => {
    setSettings(next)
    setAppName(next.overrides.appName ?? '')
    setTagline(next.overrides.tagline ?? '')
    setAssistantName(next.overrides.assistantName ?? '')
    setLogoUrl(next.overrides.logoUrl ?? '')
    setAccentColor(next.overrides.accentColor ?? '')
  }, [])

  const trimmedLogo = logoUrl.trim()
  const trimmedAccent = accentColor.trim()
  const logoValid = !trimmedLogo || isSafeLogoUrl(trimmedLogo)
  const accentCheck = trimmedAccent ? checkAccentContrast(trimmedAccent) : null
  const accentValid = !trimmedAccent || Boolean(accentCheck?.ok)

  const effectiveAccentHex =
    (trimmedAccent && accentCheck?.ok ? accentCheck.hex : null) ?? settings.defaults.accentColor
  const previewAccent = effectiveAccentHex ? resolveAccentTheme(effectiveAccentHex) : null

  const previewLogoUrl =
    settings.overrides.uploadedLogoUrl ??
    (trimmedLogo ? sanitizeLogoUrl(trimmedLogo) : null) ??
    settings.defaults.logoUrl

  const previewBranding: Branding = {
    appName: appName.trim() || settings.defaults.appName,
    tagline: tagline.trim() || settings.defaults.tagline,
    assistantName: assistantName.trim() || settings.defaults.assistantName,
    logoUrl: previewLogoUrl,
    accent: previewAccent,
  }

  const isDirty =
    (appName.trim() || null) !== settings.overrides.appName ||
    (tagline.trim() || null) !== settings.overrides.tagline ||
    (assistantName.trim() || null) !== settings.overrides.assistantName ||
    (trimmedLogo || null) !== settings.overrides.logoUrl ||
    (trimmedAccent ? (accentCheck?.hex ?? trimmedAccent) : null) !== settings.overrides.accentColor

  const hasAnyOverride = Boolean(
    settings.overrides.appName ||
      settings.overrides.tagline ||
      settings.overrides.assistantName ||
      settings.overrides.logoUrl ||
      settings.overrides.hasUploadedLogo ||
      settings.overrides.accentColor,
  )

  async function handleSave(event: React.FormEvent) {
    event.preventDefault()
    if (!logoValid || !accentValid) return

    setSaving(true)
    setError(null)
    try {
      const updated = await api.admin.updateBranding({
        appName: appName.trim() || null,
        tagline: tagline.trim() || null,
        assistantName: assistantName.trim() || null,
        logoUrl: trimmedLogo || null,
        accentColor: trimmedAccent || null,
      })
      syncFromSettings(updated)
      toast.success('Branding saved')
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save branding')
    } finally {
      setSaving(false)
    }
  }

  async function handleUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    if (file.size > BRANDING_LOGO_MAX_BYTES) {
      setError('Logo must be 256 KB or smaller')
      return
    }

    setUploading(true)
    setError(null)
    try {
      const updated = await api.admin.uploadBrandingLogo(file)
      syncFromSettings(updated)
      toast.success('Logo uploaded')
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not upload logo')
    } finally {
      setUploading(false)
    }
  }

  async function handleRemoveUploadedLogo() {
    setUploading(true)
    setError(null)
    try {
      const updated = await api.admin.removeBrandingLogo()
      syncFromSettings(updated)
      toast.success('Uploaded logo removed')
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove logo')
    } finally {
      setUploading(false)
    }
  }

  async function handleReset() {
    setSaving(true)
    setError(null)
    try {
      const updated = await api.admin.resetBranding()
      syncFromSettings(updated)
      setResetOpen(false)
      toast.success('Branding reset to defaults')
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset branding')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <form onSubmit={handleSave} className="space-y-6 lg:col-span-2">
        <Panel
          title="Identity"
          description="Leave any field blank to fall back to the environment variable or built-in default."
        >
          <div className="space-y-4 p-5">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <Label htmlFor="branding-app-name">App name</Label>
                {settings.overrides.appName && (
                  <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">
                    custom
                  </Badge>
                )}
              </div>
              <Input
                id="branding-app-name"
                value={appName}
                maxLength={80}
                onChange={(e) => setAppName(e.target.value)}
                placeholder={settings.defaults.appName}
              />
              <p className="text-xs text-muted-foreground">
                Shown in the sidebar, sign-in pages, share page, and browser tab title.
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <Label htmlFor="branding-tagline">Sign-in tagline</Label>
                {settings.overrides.tagline && (
                  <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">
                    custom
                  </Badge>
                )}
              </div>
              <Input
                id="branding-tagline"
                value={tagline}
                maxLength={160}
                onChange={(e) => setTagline(e.target.value)}
                placeholder={settings.defaults.tagline}
              />
              <p className="text-xs text-muted-foreground">
                Displayed beneath the app name on the sign-in and sign-up screens.
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <Label htmlFor="branding-assistant-name">Assistant name</Label>
                {settings.overrides.assistantName && (
                  <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">
                    custom
                  </Badge>
                )}
              </div>
              <Input
                id="branding-assistant-name"
                value={assistantName}
                maxLength={60}
                onChange={(e) => setAssistantName(e.target.value)}
                placeholder={settings.defaults.assistantName}
              />
              <p className="text-xs text-muted-foreground">
                Labels assistant replies in chats, shared transcripts, and Markdown exports.
              </p>
            </div>
          </div>
        </Panel>

        <Panel
          title="Logo"
          description="Upload a PNG, JPEG, or WebP (up to 256 KB), or provide a URL."
        >
          <div className="space-y-4 p-5">
            <div className="flex flex-wrap items-center gap-3">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={handleUpload}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload className="size-3.5" />
                {uploading ? 'Uploading…' : settings.overrides.hasUploadedLogo ? 'Replace logo' : 'Upload logo'}
              </Button>

              {settings.overrides.hasUploadedLogo && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={uploading}
                  onClick={handleRemoveUploadedLogo}
                  className="text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="size-3.5" />
                  Remove uploaded logo
                </Button>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <Label htmlFor="branding-logo-url">Logo URL</Label>
                {settings.overrides.logoUrl && (
                  <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">
                    custom
                  </Badge>
                )}
              </div>
              <Input
                id="branding-logo-url"
                value={logoUrl}
                onChange={(e) => setLogoUrl(e.target.value)}
                placeholder={settings.defaults.logoUrl ?? '/brand/logo.svg'}
                aria-invalid={!logoValid}
              />
              {!logoValid ? (
                <p className="text-xs text-destructive">
                  Use a root-relative path starting with <code>/</code> or an <code>http(s)://</code> URL.
                </p>
              ) : settings.overrides.hasUploadedLogo ? (
                <p className="text-xs text-muted-foreground">
                  The uploaded logo takes precedence over this URL until removed.
                </p>
              ) : isExternalUrl(logoUrl) ? (
                <p className="text-xs text-muted-foreground">
                  Note: external hosts must also match <code>APP_LOGO_URL</code> in <code>.env</code> for the Content-Security-Policy to allow loading them. Uploading an image avoids that requirement.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Accepts a root-relative path (such as <code>/brand/logo.svg</code>) or an <code>http(s)</code> URL.
                </p>
              )}
            </div>
          </div>
        </Panel>

        <Panel
          title="Accent colour"
          description="Only colours keeping WCAG AA contrast on both light and dark themes are accepted."
        >
          <div className="space-y-4 p-5">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Accessible accent presets">
              {ACCENT_PRESETS.map((preset) => {
                const active =
                  (accentCheck?.hex ?? settings.defaults.accentColor ?? '#2561ef') === preset.hex
                return (
                  <button
                    key={preset.hex}
                    type="button"
                    onClick={() => setAccentColor(preset.hex === '#2561ef' && !settings.defaults.accentColor ? '' : preset.hex)}
                    className={cn(
                      'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
                      active
                        ? 'border-primary bg-primary/10 text-foreground'
                        : 'border-border bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground',
                    )}
                    aria-pressed={active}
                  >
                    <span
                      className="flex size-3.5 items-center justify-center rounded-full"
                      style={{ backgroundColor: preset.hex }}
                      aria-hidden="true"
                    >
                      {active && <Check className="size-2.5 text-white" />}
                    </span>
                    {preset.label}
                  </button>
                )
              })}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <Label htmlFor="branding-accent">Custom hex colour</Label>
                {settings.overrides.accentColor && (
                  <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">
                    custom
                  </Badge>
                )}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label="Pick accent colour"
                  value={accentCheck?.hex ?? settings.defaults.accentColor ?? '#2561ef'}
                  onChange={(e) => setAccentColor(e.target.value)}
                  className="h-9 w-12 shrink-0 cursor-pointer rounded-md border border-input bg-background p-0.5"
                />
                <Input
                  id="branding-accent"
                  value={accentColor}
                  onChange={(e) => setAccentColor(e.target.value)}
                  placeholder={settings.defaults.accentColor ?? '#2561ef'}
                  className="max-w-[12rem] font-mono text-xs"
                  aria-invalid={!accentValid}
                />
                {accentColor && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setAccentColor('')}
                  >
                    Clear
                  </Button>
                )}
              </div>
              {accentCheck && !accentCheck.ok ? (
                <p role="alert" className="text-xs text-destructive">
                  Accent colour {accentCheck.reason}.
                </p>
              ) : accentCheck?.ok ? (
                <p className="text-xs text-muted-foreground">
                  Contrast: {accentCheck.lightContrast.toFixed(2)}:1 on light,{' '}
                  {accentCheck.darkContrast.toFixed(2)}:1 raw on dark (automatically lifted to ≥ 4.5:1 in dark mode).
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Leave blank to keep the default blue theme.
                </p>
              )}
            </div>
          </div>
        </Panel>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={saving || !isDirty || !logoValid || !accentValid}>
            {saving ? 'Saving…' : 'Save changes'}
          </Button>
          {hasAnyOverride && (
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => setResetOpen(true)}
            >
              <RotateCcw className="size-3.5" />
              Reset to defaults
            </Button>
          )}
        </div>
      </form>

      <div className="space-y-4">
        <Panel title="Preview" description="Updates live before you save.">
          <BrandingProvider value={previewBranding}>
            <div
              className="space-y-5 p-5"
              style={
                previewAccent
                  ? ({ '--primary': previewAccent.light.primary } as React.CSSProperties)
                  : undefined
              }
            >
              <div className="flex items-center gap-2.5 rounded-xl border bg-sidebar px-3 py-2.5">
                <BrandMark size="sm" />
                <span className="truncate text-sm font-semibold tracking-tight">
                  {previewBranding.appName}
                </span>
              </div>

              <div className="rounded-xl border bg-background p-4 text-center">
                <BrandMark size="md" className="mx-auto mb-2" />
                <p className="text-sm font-semibold tracking-tight">{previewBranding.appName}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{previewBranding.tagline}</p>
              </div>

              <div className="rounded-xl border bg-card p-3.5">
                <div className="flex items-start gap-2.5">
                  <BrandMark size="sm" className="mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold">{previewBranding.assistantName}</p>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      Here is a summary based on your workspace documents.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  tabIndex={-1}
                  className={cn(
                    'mt-3 w-full rounded-lg px-3 py-1.5 text-xs font-medium',
                    !previewAccent && 'bg-brand',
                  )}
                  style={
                    previewAccent
                      ? {
                          backgroundColor: previewAccent.light.primaryHex,
                          color: previewAccent.light.primaryForegroundHex,
                        }
                      : undefined
                  }
                >
                  New chat
                </button>
              </div>
            </div>
          </BrandingProvider>
        </Panel>
      </div>

      <AlertDialog open={resetOpen} onOpenChange={setResetOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset branding to defaults?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes all custom names, the uploaded logo, logo URL, and accent colour saved
              in the database. Environment variables and built-in defaults will apply again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleReset} disabled={saving}>
              {saving ? 'Resetting…' : 'Reset branding'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
