import '@fontsource-variable/outfit'
import '@fontsource/dm-mono/400.css'
import '@fontsource/dm-mono/500.css'
import './index.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { ToastProvider } from './components/Toasts'
import { ExpertModeProvider } from './lib/expertMode'
import { I18nProvider } from './lib/i18n'

// The server menu and the notifications are popovers. Browsers from before
// the Popover API (Safari < 17, Firefox < 125) get the polyfill, and only they.
if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
  void import('@oddbird/popover-polyfill')
}

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root element')

createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <ExpertModeProvider>
        <ToastProvider>
          <App />
        </ToastProvider>
      </ExpertModeProvider>
    </I18nProvider>
  </StrictMode>,
)
