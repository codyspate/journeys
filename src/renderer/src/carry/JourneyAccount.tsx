import { useEffect, useState } from 'react'
import type { FlightsAccount } from '../../../shared/carry'
import type { Journey } from '../../../shared/journey'
import { formatMoney } from '../../../shared/money'

/** On a Journey, only with carrying on and once one of its flights was recorded that way: what it earned, what it cost, and who came along. */
export function JourneyAccount({ journey }: { journey: Journey }) {
  const [account, setAccount] = useState<FlightsAccount | null>(null)
  const ids = journey.legs.flatMap((leg) => (leg.flightId ? [leg.flightId] : [])).join(',')

  useEffect(() => {
    const load = () => void window.journeys.flightsAccount(ids ? ids.split(',') : []).then(setAccount, () => setAccount(null))
    load()
    return window.journeys.onCarryChanged(load)
  }, [ids])

  if (!account || account.flights === 0) return null
  const net = account.earnedCents - account.costCents
  return (
    <div className="leg">
      <div>
        <strong>
          {net >= 0 ? `This Journey has paid its way by ${formatMoney(net)}` : `This Journey is ${formatMoney(-net)} short of paying its way`}
        </strong>
        <span className="muted">
          {formatMoney(account.earnedCents)} in fares, {formatMoney(account.costCents)} in fuel and landing fees, over {account.flights}{' '}
          {account.flights === 1 ? 'flight' : 'flights'}.
        </span>
        {account.carried.map((party, index) => (
          <span key={index} className="muted">
            {party.status === 'delivered' ? 'Carried' : party.status === 'let-off' ? 'Let off nearby:' : 'Left short:'} {party.summary}. {party.reason}
          </span>
        ))}
      </div>
    </div>
  )
}
