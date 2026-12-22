'use client'

import { Database } from 'lucide-react'
import * as React from 'react'

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useWorkspaces } from '@/hooks/use-documents'
import { useUiStore } from '@/stores/ui-store'

/**
 * Compact workspace selector for chat RAG scoping. Renders nothing when the
 * app is running without `core_api` (`backend !== 'core'`).
 */
export function WorkspacePicker({ disabled }: { disabled?: boolean }) {
  const { data } = useWorkspaces()
  const selectedWorkspaceId = useUiStore((state) => state.selectedWorkspaceId)
  const setSelectedWorkspaceId = useUiStore((state) => state.setSelectedWorkspaceId)

  const workspaces = React.useMemo(() => data?.workspaces ?? [], [data?.workspaces])
  const isCore = data?.backend === 'core' && workspaces.length > 0

  const activeId = React.useMemo(() => {
    if (!isCore) return null
    if (selectedWorkspaceId && workspaces.some((w) => w.id === selectedWorkspaceId)) {
      return selectedWorkspaceId
    }
    return data?.personalWorkspaceId ?? workspaces[0]?.id ?? null
  }, [data?.personalWorkspaceId, isCore, selectedWorkspaceId, workspaces])

  React.useEffect(() => {
    if (isCore && activeId && activeId !== selectedWorkspaceId) {
      setSelectedWorkspaceId(activeId)
    }
  }, [activeId, isCore, selectedWorkspaceId, setSelectedWorkspaceId])

  if (!isCore || !activeId) return null

  return (
    <Select
      value={activeId}
      onValueChange={setSelectedWorkspaceId}
      disabled={disabled}
    >
      <SelectTrigger
        className="hidden h-8 w-auto min-w-0 max-w-[10rem] gap-1.5 rounded-md border bg-background px-2.5 text-xs font-medium shadow-none transition-colors hover:bg-accent md:inline-flex"
        aria-label="Document workspace"
      >
        <Database className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
        <SelectValue placeholder="Workspace" />
      </SelectTrigger>
      <SelectContent align="end">
        {workspaces.map((ws) => (
          <SelectItem key={ws.id} value={ws.id} className="text-xs">
            {ws.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
