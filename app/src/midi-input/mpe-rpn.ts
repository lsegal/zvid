// The registered parameters an MPE device sets (see mpe.ts): a zone's pitch
// bend range, and the MPE Configuration Message that says what its zones are.
import {
  bendRangeOf,
  configureZones,
  LOWER_MANAGER,
  setBendRange,
  UPPER_MANAGER,
  type Zones,
  zoneOf,
} from "./mpe-zones.ts";

export const CC_DATA_MSB = 6;
export const CC_DATA_LSB = 38;
export const CC_RPN_LSB = 100;
export const CC_RPN_MSB = 101;
const RPN_BEND_RANGE = 0;
const RPN_MPE_CONFIGURATION = 6;

/** The registered parameter a channel has selected. */
export type RpnSelection = { msb?: number; lsb?: number };

/**
 * Applies data entry `controller` on `channel` to the parameter `rpn` selects.
 * True when it configured the zones, which starts every channel over.
 */
export function receiveRpnData(
  zones: Zones,
  rpn: RpnSelection,
  channel: number,
  data: { controller: number; value: number },
) {
  if (rpn.msb !== 0) {
    return false;
  }
  const { controller, value } = data;
  const target = zoneOf(zones, channel);
  if (rpn.lsb === RPN_MPE_CONFIGURATION) {
    const isManager = channel === LOWER_MANAGER || channel === UPPER_MANAGER;
    if (controller === CC_DATA_MSB && isManager) {
      configureZones(zones, channel, value);
      return true;
    }
  } else if (rpn.lsb === RPN_BEND_RANGE && target) {
    const range =
      controller === CC_DATA_MSB
        ? value
        : Math.floor(bendRangeOf(target, channel)) + value / 100;
    setBendRange(target, channel, range);
  }
  return false;
}
