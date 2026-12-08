import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { ApiError, api, type SavedPreset, type TuneParameters } from '../lib/api'
import { errorText, problemText, type FieldProblem } from '../lib/errors'
import { useExpertMode } from '../lib/expertMode'
import { useI18n } from '../lib/i18n'
import { EDITED, matchesPreset, matchesValues, PRESETS, presetValues, type ParamValues } from '../lib/presets'
import { AlertIcon, PlusIcon, TrashIcon } from './icons'
import { buttonClass, inputClass } from './ui'

// As the API checks them (backend/app/presets.py).
const NAME_MAX = 40
const DESCRIPTION_MAX = 120

interface TunerPresetsProps {
  /** The tuner's settings now: what a new preset saves. */
  values: ParamValues
  /** The tuner's system prompt now; saved with the preset unless blank. */
  system: string
  /** Put a preset's settings in the tuner, and its system prompt unless it is null. */
  onApply: (values: ParamValues, system: string | null) => void
}

/** One line, the way the API stores names and descriptions. */
function oneLine(text: string): string {
  return text.trim().split(/\s+/).filter(Boolean).join(' ')
}

function cardClass(active: boolean): string {
  return `flex h-full w-full flex-col justify-start rounded-lg border px-3 py-2.5 text-left transition-colors ${
    active ? 'border-ember bg-ember/10' : 'border-rail-strong bg-stall-raised hover:border-hay-dim'
  }`
}

/**
 * The built-in presets and the ones people saved, which apply to any model on
 * any server. Saved ones can be removed; the built-in ones can't.
 */
export function TunerPresets({ values, system, onApply }: TunerPresetsProps) {
  const { t } = useI18n()
  const { expert } = useExpertMode()
  const formId = useId()
  const nameId = useId()
  const nameProblemId = useId()
  const descriptionId = useId()
  const descriptionProblemId = useId()
  const helpId = useId()
  const deleteIds = useId()

  const [saved, setSaved] = useState<SavedPreset[]>([])
  const [loadError, setLoadError] = useState<unknown>(null)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [problems, setProblems] = useState<Readonly<Record<string, FieldProblem>>>({})
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<unknown>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<unknown>(null)
  const [announcement, setAnnouncement] = useState('')

  const toggle = useRef<HTMLButtonElement>(null)
  const nameField = useRef<HTMLInputElement>(null)
  const descriptionField = useRef<HTMLInputElement>(null)
  const keepButton = useRef<HTMLButtonElement>(null)
  // Where focus goes once the next render has put it on the page.
  const focusNext = useRef<(() => HTMLElement | null) | null>(null)
  useEffect(() => {
    const target = focusNext.current?.()
    if (!target) return
    focusNext.current = null
    target.focus()
  })

  useEffect(() => {
    let current = true
    api.presets().then(
      (data) => {
        if (current) setSaved(data.presets)
      },
      (error: unknown) => {
        if (current) setLoadError(error)
      },
    )
    return () => {
      current = false
    }
  }, [])

  const builtIn = PRESETS.map((preset) => t(`preset.${preset.id}.label`))
  const hasSettings = EDITED.some((key) => values[key] !== undefined) || system.trim() !== ''

  const open = () => {
    setAdding(true)
    setProblems({})
    setSaveError(null)
    focusNext.current = () => nameField.current
  }

  const close = () => {
    setAdding(false)
    setName('')
    setDescription('')
    setProblems({})
    setSaveError(null)
    focusNext.current = () => toggle.current
  }

  /** The browser's own checks, before asking the API. */
  const check = (): Record<string, FieldProblem> => {
    const found: Record<string, FieldProblem> = {}
    const wanted = oneLine(name)
    if (!wanted) {
      found.name = { code: 'preset_name_required' }
    } else {
      const taken = [...builtIn, ...saved.map((preset) => preset.name)].find(
        (other) => other.toLocaleLowerCase() === wanted.toLocaleLowerCase(),
      )
      if (taken) found.name = { code: 'preset_name_duplicate', params: { name: taken } }
    }
    if (!hasSettings) found.parameters = { code: 'preset_empty' }
    return found
  }

  const save = async () => {
    if (saving) return
    const found = check()
    setProblems(found)
    setSaveError(null)
    if (found.name) {
      nameField.current?.focus()
      return
    }
    if (Object.keys(found).length > 0) return
    const parameters: TuneParameters = {}
    for (const key of EDITED) {
      const value = values[key]
      if (value !== undefined) parameters[key] = value
    }
    setSaving(true)
    try {
      const preset = await api.createPreset({
        name: oneLine(name),
        description: oneLine(description) || null,
        parameters,
        system: system.trim() ? system : null,
      })
      setSaved((all) => [...all, preset])
      setAnnouncement(t('tuner.preset_saved', { name: preset.name }))
      close()
    } catch (error) {
      const fields = error instanceof ApiError ? Object.entries(error.fieldCodes) : []
      if (fields.length > 0 && error instanceof ApiError) {
        setProblems(
          Object.fromEntries(fields.map(([field, problem]) => [field, { ...problem, message: error.fields[field] }])),
        )
        if (error.fieldCodes.name) nameField.current?.focus()
        else if (error.fieldCodes.description) descriptionField.current?.focus()
      } else {
        setSaveError(error)
      }
    } finally {
      setSaving(false)
    }
  }

  // Enter saves the preset, not the variant the tuner's own form would save.
  const enterSaves = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    // Enter also confirms the characters of an input method (Japanese, Chinese…).
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    void save()
  }

  const askDelete = (preset: SavedPreset) => {
    setConfirming(preset.id)
    setDeleteError(null)
    focusNext.current = () => keepButton.current
  }

  const keep = (preset: SavedPreset) => {
    setConfirming(null)
    setDeleteError(null)
    focusNext.current = () => document.getElementById(`${deleteIds}-${preset.id}`)
  }

  const remove = async (preset: SavedPreset) => {
    if (deleting) return
    setDeleting(true)
    setDeleteError(null)
    try {
      await api.deletePreset(preset.id)
    } catch (error) {
      // Removed elsewhere in the meantime: gone all the same.
      if (!(error instanceof ApiError && error.code === 'preset_not_found')) {
        setDeleteError(error)
        setDeleting(false)
        return
      }
    }
    setDeleting(false)
    setSaved((all) => all.filter((other) => other.id !== preset.id))
    setConfirming(null)
    setAnnouncement(t('tuner.preset_deleted', { name: preset.name }))
    focusNext.current = () => nameField.current ?? toggle.current
  }

  const summary = (preset: SavedPreset) => {
    const count = Object.keys(presetValues(preset.parameters)).length
    if (preset.system === null) return t('tuner.preset_settings', { count })
    return count > 0 ? t('tuner.preset_settings_system', { count }) : t('tuner.preset_system_only')
  }

  const nameProblem = problems.name ? problemText(problems.name, t) : null
  const descriptionProblem = problems.description ? problemText(problems.description, t) : null
  const formProblem = problems.parameters ? problemText(problems.parameters, t) : null

  return (
    <fieldset>
      <legend className="font-medium text-ink">{t('tuner.presets')}</legend>
      <div className="mt-2 grid grid-cols-3 gap-2">
        {PRESETS.map((preset) => {
          const active = matchesPreset(values, preset)
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={active}
              onClick={() => onApply(preset.values, null)}
              className={cardClass(active)}
            >
              <span className={`block font-medium ${active ? 'text-ember' : 'text-ink'}`}>
                {t(`preset.${preset.id}.label`)}
              </span>
              <span className="mt-0.5 block text-xs leading-snug text-hay">{t(`preset.${preset.id}.description`)}</span>
            </button>
          )
        })}
        {saved.map((preset) => {
          const settings = presetValues(preset.parameters)
          if (confirming === preset.id) {
            const questionId = `${deleteIds}-${preset.id}-question`
            return (
              <div
                key={preset.id}
                role="group"
                aria-labelledby={questionId}
                className="col-span-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-alarm/50 bg-alarm/10 px-3 py-2.5"
              >
                <p id={questionId} className="mr-auto min-w-0 text-sm text-ink [overflow-wrap:anywhere]">
                  {t('tuner.preset_delete_confirm', { name: preset.name })}
                </p>
                <div className="flex gap-1.5">
                  <button ref={keepButton} type="button" className={buttonClass.compact} onClick={() => keep(preset)}>
                    {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    className={`${buttonClass.danger} px-2.5 py-1.5 text-xs`}
                    onClick={() => void remove(preset)}
                    disabled={deleting}
                  >
                    {deleting ? t('delete.busy') : t('delete.confirm')}
                  </button>
                </div>
                {deleteError !== null && (
                  <p role="alert" className="flex w-full gap-1.5 text-xs text-[#ffc2c8]">
                    <AlertIcon size={13} className="mt-px shrink-0" />
                    {t('tuner.preset_delete_failed', { error: errorText(deleteError, t) })}
                  </p>
                )}
              </div>
            )
          }
          const active = matchesValues(values, settings) && (preset.system === null || preset.system === system)
          return (
            <div key={preset.id} className="relative">
              <button
                type="button"
                aria-pressed={active}
                onClick={() => onApply(settings, preset.system)}
                className={`${cardClass(active)} pr-8`}
              >
                <span className={`block font-medium [overflow-wrap:anywhere] ${active ? 'text-ember' : 'text-ink'}`}>
                  {preset.name}
                </span>
                <span className="mt-0.5 block text-xs leading-snug text-hay [overflow-wrap:anywhere]">
                  {preset.description ?? summary(preset)}
                </span>
              </button>
              <button
                id={`${deleteIds}-${preset.id}`}
                type="button"
                onClick={() => askDelete(preset)}
                aria-label={t('tuner.preset_delete_label', { name: preset.name })}
                title={t('tuner.preset_delete_label', { name: preset.name })}
                className="absolute top-1.5 right-1.5 grid size-6 place-items-center rounded-md text-hay hover:bg-stall hover:text-alarm"
              >
                <TrashIcon size={13} />
              </button>
            </div>
          )
        })}
      </div>

      {loadError !== null && (
        <p className="mt-2 flex gap-1.5 text-xs text-[#ffb07a]">
          <AlertIcon size={13} className="mt-px shrink-0" />
          {t('tuner.presets_error', { error: errorText(loadError, t) })}
        </p>
      )}

      {adding ? (
        <div
          role="group"
          aria-labelledby={formId}
          aria-describedby={expert ? undefined : helpId}
          className="mt-3 rounded-lg border border-rail-strong p-3"
        >
          <p id={formId} className="text-sm font-medium text-ink">
            {t('tuner.preset_form')}
          </p>
          {!expert && (
            <p id={helpId} className="mt-1 text-xs text-hay">
              {t('tuner.preset_help')}
            </p>
          )}
          <div className="mt-3 space-y-3">
            <div>
              <label htmlFor={nameId} className="text-sm text-ink">
                {t('field.name')}
              </label>
              <input
                ref={nameField}
                id={nameId}
                value={name}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={enterSaves}
                maxLength={NAME_MAX}
                autoComplete="off"
                aria-invalid={Boolean(nameProblem) || undefined}
                aria-describedby={nameProblem ? nameProblemId : undefined}
                className={`${inputClass} mt-1 w-full`}
              />
              {nameProblem && (
                <p id={nameProblemId} className="mt-1 text-xs text-alarm">
                  {nameProblem}
                </p>
              )}
            </div>
            <div>
              <label htmlFor={descriptionId} className="text-sm text-ink">
                {t('tuner.preset_description')} <span className="text-hay">{t('common.optional')}</span>
              </label>
              <input
                ref={descriptionField}
                id={descriptionId}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                onKeyDown={enterSaves}
                maxLength={DESCRIPTION_MAX}
                autoComplete="off"
                aria-invalid={Boolean(descriptionProblem) || undefined}
                aria-describedby={descriptionProblem ? descriptionProblemId : undefined}
                className={`${inputClass} mt-1 w-full`}
              />
              {descriptionProblem && (
                <p id={descriptionProblemId} className="mt-1 text-xs text-alarm">
                  {descriptionProblem}
                </p>
              )}
            </div>
          </div>
          {(formProblem || saveError !== null) && (
            <p role="alert" className="mt-3 flex gap-1.5 text-xs text-[#ffc2c8]">
              <AlertIcon size={13} className="mt-px shrink-0" />
              {formProblem ?? errorText(saveError, t)}
            </p>
          )}
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" className={buttonClass.secondary} onClick={close}>
              {t('common.cancel')}
            </button>
            <button type="button" className={buttonClass.primary} onClick={() => void save()} disabled={saving}>
              {saving ? t('common.saving') : t('tuner.preset_submit')}
            </button>
          </div>
        </div>
      ) : (
        <button ref={toggle} type="button" className={`${buttonClass.quiet} mt-2 -ml-2.5`} onClick={open}>
          <PlusIcon size={14} />
          {t('tuner.preset_save')}
        </button>
      )}

      <p role="status" className="sr-only">
        {announcement}
      </p>
    </fieldset>
  )
}
