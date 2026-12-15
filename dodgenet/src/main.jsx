import './i18n'
import './theme'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import Toaster from './components/Toaster.jsx'
import { BrowserRouter } from 'react-router-dom';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <App/>
      <Toaster/>
    </BrowserRouter>
  </StrictMode>,
)
