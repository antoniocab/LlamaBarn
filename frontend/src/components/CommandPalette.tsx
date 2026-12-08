import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react'
import { api, type Connection, type LocalModel, type NodeStatus } from '../lib/api'
import { shortHost } from '../lib/connections'
import { useExpertMode } from '../lib/expertMode'
import { useI18n } from '../lib/i18n'
import type { WakeState } from '../lib/useWake'
import { DownloadIcon, FadersIcon, GlobeIcon, GridIcon, PlusIcon, RefreshIcon, SearchIcon, ToggleIcon } from './icons'
import { Modal } from './Modal'
import { ColorDot, nodeHealth, StatusBadge } from './NodeIdentity'

/** What the palette can do. The dashboard runs it once the palette has closed. */
export type PaletteAction =
  | { kind: 'server'; id: string }
  | { kind: 'fleet' }
  | { kind: 'pull' }
  | { kind: 'add' }
  | { kind: 'refresh' }
  | { kind: 'expert'; on: boolean }
  | { kind: 'language'; locale: string }
  | { kind: 'model'; name: string }

/** The keys that open the palette: ⌘K on Apple devices, Ctrl+K elsewhere. */
export function paletteShortcut(): { label: string; keys: string; apple: boolean } {
  const data = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
  const apple = /mac|iphone|ipad|ipod/i.test(data?.platform || navigator.platform || '')
  return apple ? { label: '⌘K', keys: 'Meta+K', apple } : { label: 'Ctrl+K', keys: 'Control+K', apple }
}

/** Whether a key press is the palette's shortcut, and nothing else (no Alt, no Shift, not mid-composition). */
export function isPaletteShortcut(event: globalThis.KeyboardEvent, apple: boolean): boolean {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.shiftKey) return false
  // ⌘K on a Mac, where Ctrl+K deletes to the end of the line in text fields.
  if (apple ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return false
  const key = event.key.toLowerCase()
  // A layout without Latin letters gives another character: the K key, then.
  return key === 'k' || (!/^[a-z]$/.test(key) && event.code === 'KeyK')
}

interface CommandPaletteProps {
  open: boolean
  /** Changes on every opening: the palette starts empty, and reads the models again. */
  session: number
  connections: Connection[]
  /** The server chosen in the header; its models are listed. */
  active: Connection
  /** The overview of every server is showing. */
  fleet: boolean
  statuses: Readonly<Record<string, NodeStatus>>
  waking: Readonly<Record<string, WakeState>>
  onChoose: (action: PaletteAction) => void
  onClose: () => void
}

/** Ctrl+K / ⌘K: switch servers, run an action or configure a model, from the keyboard. */
export function CommandPalette({ open, session, onClose, ...props }: CommandPaletteProps) {
  const titleId = useId()
  return (
    <Modal open={open} onClose={onClose} labelledBy={titleId} className="modal palette">
      {session > 0 && <PaletteBody key={session} titleId={titleId} onClose={onClose} {...props} />}
    </Modal>
  )
}

type Group = 'servers' | 'actions' | 'models'

interface Command {
  key: string
  group: Group
  label: ReactNode
  /** What a search looks in: the label as text, and words to find it by. */
  text: string
  hint?: string
  icon: ReactNode
  extra?: ReactNode
  mono?: boolean
  current?: boolean
  action: PaletteAction
}

/** Lowercase, without accents: "configuración" is found by typing "configuracion". */
function simplify(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

interface PaletteBodyProps extends Omit<CommandPaletteProps, 'open' | 'session'> {
  titleId: string
}

function PaletteBody({
  titleId,
  connections,
  active,
  fleet,
  statuses,
  waking,
  onChoose,
  onClose,
}: PaletteBodyProps) {
  const { t, rich, locale, locales } = useI18n()
  const { expert } = useExpertMode()
  const listId = useId()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [models, setModels] = useState<LocalModel[] | null>(null)
  const activeOnline = statuses[active.id]?.online === true

  useEffect(() => {
    if (!activeOnline) return
    let current = true
    api.models(active.id).then(
      (data) => {
        if (current) setModels(data.models)
      },
      () => {
        if (current) setModels([])
      },
    )
    return () => {
      current = false
    }
  }, [active.id, activeOnline])

  const serverWord = t('palette.servers')
  const commands: Command[] = [
    {
      key: 'fleet',
      group: 'servers',
      label: t('switcher.fleet'),
      text: `${t('switcher.fleet')} ${t('switcher.fleet_hint')}`,
      hint: t('switcher.fleet_hint'),
      icon: <GridIcon size={15} />,
      current: fleet,
      action: { kind: 'fleet' },
    },
    ...connections.map(
      (connection): Command => ({
        key: `server ${connection.id}`,
        group: 'servers',
        label: connection.name,
        text: `${connection.name} ${shortHost(connection.url)} ${serverWord}`,
        hint: shortHost(connection.url),
        icon: <ColorDot color={connection.color} />,
        extra: <StatusBadge health={nodeHealth(statuses[connection.id], waking[connection.id])} />,
        current: !fleet && connection.id === active.id,
        action: { kind: 'server', id: connection.id },
      }),
    ),
    ...(activeOnline
      ? [
          {
            key: 'pull',
            group: 'actions',
            label: t('palette.pull', { server: active.name }),
            text: t('palette.pull', { server: active.name }),
            icon: <DownloadIcon size={15} />,
            action: { kind: 'pull' },
          } satisfies Command,
        ]
      : []),
    {
      key: 'add',
      group: 'actions',
      label: t('palette.add'),
      text: t('palette.add'),
      icon: <PlusIcon size={15} />,
      action: { kind: 'add' },
    },
    {
      key: 'refresh',
      group: 'actions',
      label: t('palette.refresh'),
      text: t('palette.refresh'),
      icon: <RefreshIcon size={15} />,
      action: { kind: 'refresh' },
    },
    {
      key: 'expert',
      group: 'actions',
      label: t(expert ? 'palette.expert_off' : 'palette.expert_on'),
      text: `${t(expert ? 'palette.expert_off' : 'palette.expert_on')} ${t('expert.label')}`,
      icon: <ToggleIcon size={15} />,
      action: { kind: 'expert', on: !expert },
    },
    ...locales
      .filter((option) => option.id !== locale)
      .map(
        (option): Command => ({
          key: `language ${option.id}`,
          group: 'actions',
          label: rich('palette.language', { language: <span lang={option.id}>{option.name}</span> }),
          text: `${t('palette.language', { language: option.name })} ${t('language.label')}`,
          icon: <GlobeIcon size={15} />,
          action: { kind: 'language', locale: option.id },
        }),
      ),
    ...(models ?? []).map(
      (model): Command => ({
        key: `model ${model.name}`,
        group: 'models',
        label: model.name,
        text: `${model.name} ${model.family ?? ''}`,
        hint: t('models.configure'),
        icon: <FadersIcon size={15} />,
        mono: true,
        action: { kind: 'model', name: model.name },
      }),
    ),
  ]

  const words = simplify(query).split(/\s+/).filter(Boolean)
  const shown = commands.filter((command) => {
    const text = simplify(command.text)
    return words.every((word) => text.includes(word))
  })
  const selected = shown.length === 0 ? -1 : Math.min(index, shown.length - 1)
  const optionId = (position: number) => `${listId}-${position}`

  useEffect(() => {
    if (selected < 0) return
    document.getElementById(optionId(selected))?.scrollIntoView?.({ block: 'nearest' })
  })

  const choose = (command: Command | undefined) => {
    if (command) onChoose(command.action)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const count = shown.length
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        if (count) setIndex((selected + 1) % count)
        break
      case 'ArrowUp':
        event.preventDefault()
        if (count) setIndex((selected - 1 + count) % count)
        break
      case 'Enter':
        event.preventDefault()
        // Enter also confirms the characters of an input method (Japanese, Chinese…).
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        choose(shown[selected])
        break
      case 'Escape':
        // The same in every browser: closing, without a search to clear first.
        event.preventDefault()
        onClose()
        break
    }
  }

  const groups: { id: Group; title: string }[] = [
    { id: 'servers', title: serverWord },
    { id: 'actions', title: t('palette.actions') },
    { id: 'models', title: t('palette.models', { server: active.name }) },
  ]

  return (
    <div className="flex max-h-[inherit] flex-col">
      <h1 id={titleId} className="sr-only">
        {t('palette.title')}
      </h1>
      <div className="flex items-center gap-3 border-b border-rail px-4">
        <SearchIcon size={18} className="shrink-0 text-hay" />
        <input
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={selected < 0 ? undefined : optionId(selected)}
          aria-label={t('palette.input')}
          placeholder={t('palette.placeholder')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setIndex(0)
          }}
          onKeyDown={onKeyDown}
          spellCheck={false}
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent py-4 text-base text-ink placeholder:text-hay-dim focus:outline-none"
          data-autofocus
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <div id={listId} role="listbox" aria-label={t('palette.title')}>
          {groups.map((group) => {
            const items = shown.filter((command) => command.group === group.id)
            if (items.length === 0) return null
            const headingId = `${listId}-${group.id}`
            return (
              <div key={group.id} role="group" aria-labelledby={headingId} className="pb-1">
                <div
                  id={headingId}
                  role="presentation"
                  className="px-2.5 pt-2 pb-1 text-[0.6875rem] font-medium tracking-wide text-hay-dim uppercase"
                >
                  {group.title}
                </div>
                {items.map((command) => {
                  const position = shown.indexOf(command)
                  const isSelected = position === selected
                  return (
                    // The search field handles the keys for every option (aria-activedescendant).
                    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events
                    <div
                      key={command.key}
                      id={optionId(position)}
                      role="option"
                      aria-selected={isSelected}
                      tabIndex={-1}
                      // The keyboard stays in the search field.
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseMove={() => {
                        if (!isSelected) setIndex(position)
                      }}
                      onClick={() => choose(command)}
                      className={`flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-sm ${
                        isSelected ? 'bg-stall-raised text-ink' : 'text-ink/90'
                      }`}
                    >
                      <span aria-hidden="true" className="grid size-5 shrink-0 place-items-center text-hay">
                        {command.icon}
                      </span>
                      <span
                        className={`min-w-0 flex-1 truncate ${command.mono ? 'font-mono text-[0.8125rem]' : ''}`}
                      >
                        {command.label}
                      </span>
                      {command.hint && (
                        <span className="hidden truncate text-xs text-hay sm:inline">{command.hint}</span>
                      )}
                      {command.extra}
                      {command.current && (
                        <span className="shrink-0 rounded-md bg-ember/12 px-1.5 py-0.5 text-[0.6875rem] font-medium text-ember">
                          {t('palette.current')}
                        </span>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
        {shown.length === 0 && <p className="px-2.5 py-6 text-center text-sm text-hay">{t('palette.none', { query })}</p>}
        {activeOnline && models === null && <p className="px-2.5 py-2 text-xs text-hay">{t('models.loading')}</p>}
      </div>

      {!expert && (
        <p className="border-t border-rail px-4 py-2 text-xs text-hay-dim" aria-hidden="true">
          {t('palette.help')}
        </p>
      )}
      <p role="status" className="sr-only">
        {query.trim() ? (shown.length ? t('palette.results', { count: shown.length }) : t('palette.none', { query })) : ''}
      </p>
    </div>
  )
}
