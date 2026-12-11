import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Look } from './Look'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Look />
  </StrictMode>
)
