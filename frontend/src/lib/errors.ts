// The API says what went wrong twice: in English, and as a code with the
// values in its sentence. These put the code into the reader's language, and
// fall back to the English text for anything without a translation (such as
// Ollama's own messages).

import { ApiError, type Failure, type Problem } from './api'
import { isTextKey, type Params, type Translate } from './i18n'

/** Only plain values go into a sentence. */
function plain(values: Record<string, unknown> | null | undefined): Record<string, string | number> {
  const result: Record<string, string | number> = {}
  for (const [name, value] of Object.entries(values ?? {})) {
    if (typeof value === 'string' || typeof value === 'number') result[name] = value
    else if (typeof value === 'boolean') result[name] = String(value)
  }
  return result
}

function translate(key: string, params: Params, t: Translate): string | null {
  return isTextKey(key) ? t(key, params) : null
}

/** Why a server couldn't be reached, from a probe failure code such as `refused`. */
export function failureText(code: string, params: Record<string, unknown> | null | undefined, t: Translate): string | null {
  return translate(`failure.${code}`, plain(params), t)
}

/** What to check about a probe failure, when there is something. */
export function failureHint(code: string, params: Record<string, unknown> | null | undefined, t: Translate): string | null {
  const values = plain(params)
  const hint = translate(`failure_hint.${code}`, values, t)
  if (code === 'refused' && params?.default_port === false && typeof values.port === 'number') {
    const port = t('failure_hint.refused_port', { port: values.port })
    return hint ? `${hint} ${port}` : port
  }
  return hint
}

/** A server status or a connection test, in the reader's language when the code is known. */
export function describeFailure(failure: Failure, t: Translate): { error: string | null; hint: string | null } {
  const code = failure.error_code
  const error = code ? failureText(code, failure.error_params, t) : null
  if (!code || error === null) return { error: failure.error, hint: failure.hint }
  return { error, hint: failureHint(code, failure.error_params, t) }
}

/** The text of an error the API (or the browser) gave, for people. */
export function errorText(error: unknown, t: Translate): string {
  if (error instanceof ApiError && error.code) {
    const params = plain(error.params)
    if (error.code === 'ollama_unreachable') {
      const reason = typeof error.params.reason === 'string' ? failureText(error.params.reason, error.params, t) : null
      if (reason) return t('error.ollama_unreachable', { server: String(params.server ?? ''), reason })
    } else {
      const text = translate(`error.${error.code}`, params, t)
      if (text !== null) return text
    }
  }
  return error instanceof Error ? error.message : String(error)
}

/** Values the translations of some field problems need, which the API doesn't send. */
const PROBLEM_VALUES: Record<string, Params> = {
  chat_url_no_host: { example: 'http://192.168.1.50:3000/?models={model}' },
}

/** A field problem: from a check in the browser, or from the API. */
export interface FieldProblem extends Problem {
  /** The API's English message, for a code there is no translation for. */
  message?: string
}

export function problemText(problem: FieldProblem, t: Translate): string {
  const text = translate(`problem.${problem.code}`, { ...PROBLEM_VALUES[problem.code], ...plain(problem.params) }, t)
  return text ?? problem.message ?? problem.code
}
