'use client'

import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CHUNKER_OPTIONS, type DocumentChunker } from '@/lib/validations/documents'

interface ChunkerSelectProps {
  id?: string
  value: DocumentChunker
  onChange: (value: DocumentChunker) => void
  disabled?: boolean
}

export function ChunkerSelect({ id = 'chunker-select', value, onChange, disabled }: ChunkerSelectProps) {
  const selected = CHUNKER_OPTIONS.find((opt) => opt.value === value) ?? CHUNKER_OPTIONS[0]

  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="space-y-0.5">
        <Label htmlFor={id} className="text-xs font-medium">
          Chunker
        </Label>
        <p className="text-xs text-muted-foreground">{selected.description}</p>
      </div>
      <Select
        value={value}
        onValueChange={(next) => onChange(next as DocumentChunker)}
        disabled={disabled}
      >
        <SelectTrigger id={id} className="h-8 w-full text-xs sm:w-60">
          <SelectValue placeholder="Choose chunker" />
        </SelectTrigger>
        <SelectContent align="end">
          {CHUNKER_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value} className="text-xs">
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
