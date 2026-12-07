import { useEffect, useRef } from 'react'

/**
 * Run `task` now and then every `intervalMs`, but only while the tab is
 * visible: polling stops when it is hidden and resumes, with an immediate
 * run, when it is shown again. A slow run is never overlapped by the next.
 */
export function usePolling(task: () => Promise<void>, intervalMs: number): void {
  const latest = useRef(task)
  useEffect(() => {
    latest.current = task
  })

  useEffect(() => {
    let timer: number | undefined
    let busy = false

    const run = async () => {
      if (busy) return
      busy = true
      try {
        await latest.current()
      } finally {
        busy = false
      }
    }
    const start = () => {
      if (timer !== undefined) return
      void run()
      timer = window.setInterval(() => void run(), intervalMs)
    }
    const stop = () => {
      window.clearInterval(timer)
      timer = undefined
    }
    const sync = () => (document.visibilityState === 'visible' ? start() : stop())

    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', sync)
    }
  }, [intervalMs])
}
