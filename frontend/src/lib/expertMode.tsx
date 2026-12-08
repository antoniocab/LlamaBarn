// Guided mode (the default) explains each setting, with "Learn more" sections
// for the details. Expert mode hides those explanations and the secondary
// hints. It never hides a warning or an error.

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'

export const EXPERT_KEY = 'llamabarn:expert_mode'

interface ExpertMode {
  expert: boolean
  setExpert: (expert: boolean) => void
}

const ExpertContext = createContext<ExpertMode>({ expert: false, setExpert: () => {} })

export function useExpertMode(): ExpertMode {
  return useContext(ExpertContext)
}

function stored(): boolean {
  try {
    return localStorage.getItem(EXPERT_KEY) === 'true'
  } catch {
    return false
  }
}

export function ExpertModeProvider({ children, expert: initial }: { children: ReactNode; expert?: boolean }) {
  const [expert, setCurrent] = useState(() => initial ?? stored())

  const setExpert = useCallback((next: boolean) => {
    setCurrent(next)
    try {
      localStorage.setItem(EXPERT_KEY, String(next))
    } catch {
      // Storage turned off: the choice lasts until the page is reloaded.
    }
  }, [])

  const value = useMemo(() => ({ expert, setExpert }), [expert, setExpert])
  return <ExpertContext value={value}>{children}</ExpertContext>
}
