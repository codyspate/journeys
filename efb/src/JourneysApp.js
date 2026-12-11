import { App, AppView, Efb } from '@microsoft/msfs-efb-api'
import { FSComponent } from '@microsoft/msfs-sdk'
import { sendRoute } from './sendRoute'

/**
 * SPIKE. Journeys as an app on the sim's tablet. This file is only the shell the tablet asks for: a name, an icon and
 * a view. The view is one empty element; the Journeys screens (React, built by `npm run build:tablet`) are mounted
 * into it. Nothing here talks to the sim: the screens ask the Journeys desktop app over localhost.
 *
 * Plain JavaScript without JSX, so it needs none of the sample's build plugins.
 */
// The screens can't reach the avionics themselves; this is how they hand a route over.
window.journeysSendRoute = sendRoute

const BASE = window.JOURNEYS_EFB_BASE || 'coui://html_ui/efb_ui/efb_apps/JourneysApp'

class JourneysView extends AppView {
  constructor(props) {
    super(props)
    this.holder = FSComponent.createRef()
    this.unmount = null
  }

  onAfterRender(node) {
    super.onAfterRender(node)
    const element = this.holder.instance
    try {
      if (typeof window.mountJourneys !== 'function') throw new Error('The Journeys screens did not load.')
      this.unmount = window.mountJourneys(element)
    } catch (error) {
      element.textContent = `Journeys could not start on the tablet: ${error && error.message ? error.message : error}`
    }
  }

  destroy() {
    if (this.unmount) this.unmount()
    this.unmount = null
    super.destroy()
  }

  render() {
    return FSComponent.buildComponent('div', { ref: this.holder, class: 'journeys-efb' })
  }
}

class JourneysApp extends App {
  get name() {
    return 'Journeys'
  }

  get icon() {
    return `${BASE}/Assets/app-icon.svg`
  }

  async install() {
    // A failure here must not stop the tablet from listing the app: the view says what went wrong instead.
    await Efb.loadCss(`${BASE}/journeys-tablet.css`).catch((error) => console.error('Journeys styles did not load', error))
    await Efb.loadJs(`${BASE}/journeys-tablet.js`).catch((error) => console.error('Journeys screens did not load', error))
  }

  render() {
    return FSComponent.buildComponent(JourneysView, { bus: this.bus })
  }
}

Efb.use(JourneysApp)
