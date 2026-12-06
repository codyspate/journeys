import type { PayloadPort } from '../core/company/payload'
import { TUNING } from '../core/company/tuning'
import type { SimConnection } from './simconnect'

/** Payload station reads and writes through SimConnect, in the shape the company's loading code asks for. */
export function payloadPort(sim: SimConnection): PayloadPort {
  return {
    readStations: () => sim.readPayloadStations(TUNING.payload.maxStations),
    setStation: (index, weightLb) => sim.setPayloadStation(index, weightLb),
    readWeights: () => sim.readWeights(),
    drainErrors: () => sim.drainErrors()
  }
}
