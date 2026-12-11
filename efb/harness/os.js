import { Efb } from '@microsoft/msfs-efb-api'
import { EventBus, FSComponent } from '@microsoft/msfs-sdk'

// SPIKE. A stand-in for the tablet, for trying the app in a normal browser: it does what the tablet does with an
// app (hand it the bus, load its script, render its view), and nothing else.
window.JOURNEYS_EFB_BASE = '.'
Efb.setBus(new EventBus())
Efb.loadJs('./JourneysApp.js').then(async () => {
  for (let i = 0; i < 100 && Efb.apps().length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 50))
  const app = Efb.apps().get(0)
  document.getElementById('title').textContent = `${app.name} (${app.internalName})`
  document.getElementById('icon').src = app.icon
  const view = app.render()
  const holder = document.getElementById('screen')
  holder.className = `efb-view ${app.internalName}`
  FSComponent.render(view, holder)
  view.instance.onOpen()
})
