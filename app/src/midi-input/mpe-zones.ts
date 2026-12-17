// The zones of an MPE device (see mpe.ts): which channels each zone's manager
// and members are, their pitch bend ranges and what the manager has said.
import type { ExpressionSample } from "../midi-clip.ts";

export const LOWER_MANAGER = 1;
export const UPPER_MANAGER = 16;
const LAST_CHANNEL = 16;
// The specification's default pitch bend ranges, in semitones.
const DEFAULT_MEMBER_BEND_RANGE = 48;
const DEFAULT_MANAGER_BEND_RANGE = 2;

// What a manager channel or member channel has said. `bend` is from -1 to 1.
// Pressure and timbre are unset until something sets them.
export type ChannelExpression = {
  bend: number;
  pressure?: number;
  timbre?: number;
};

export type Zone = {
  manager: number;
  // How many channels it has beyond its manager.
  members: number;
  memberBendRange: number;
  managerBendRange: number;
  managerExpression: ChannelExpression;
};

export type Zones = {
  lower?: Zone;
  upper?: Zone;
  // Whether the device has said what its zones are.
  configured: boolean;
};

function zone(manager: number, members: number): Zone {
  return {
    manager,
    members,
    memberBendRange: DEFAULT_MEMBER_BEND_RANGE,
    managerBendRange: DEFAULT_MANAGER_BEND_RANGE,
    managerExpression: { bend: 0 },
  };
}

/** The specification's default: one lower zone over every channel. */
export function defaultZones(): Zones {
  return { lower: zone(LOWER_MANAGER, LAST_CHANNEL - 1), configured: false };
}

/** The zone `channel` belongs to, or undefined outside every zone. */
export function zoneOf({ lower, upper }: Zones, channel: number) {
  if (lower && channel <= LOWER_MANAGER + lower.members) {
    return lower;
  }
  return upper && channel >= UPPER_MANAGER - upper.members ? upper : undefined;
}

/** Sets the zone `manager` heads to `requested` members, as configured. */
export function configureZones(
  zones: Zones,
  manager: number,
  requested: number,
) {
  if (!zones.configured) {
    // The device says what its zones are, so the assumed one goes.
    zones.lower = undefined;
    zones.configured = true;
  }
  const members = Math.min(LAST_CHANNEL - 1, requested);
  const isLower = manager === LOWER_MANAGER;
  const name = isLower ? "lower" : "upper";
  const other = isLower ? "upper" : "lower";
  zones[name] = members ? zone(manager, members) : undefined;
  const otherZone = zones[other];
  // The new zone takes the channels it overlaps from the other one.
  if (otherZone && members) {
    otherZone.members = Math.min(otherZone.members, LAST_CHANNEL - 2 - members);
    if (otherZone.members <= 0) {
      zones[other] = undefined;
    }
  }
}

/** The pitch bend range of `channel` in `target`, in semitones. */
export function bendRangeOf(target: Zone, channel: number) {
  return channel === target.manager
    ? target.managerBendRange
    : target.memberBendRange;
}

export function setBendRange(target: Zone, channel: number, range: number) {
  if (channel === target.manager) {
    target.managerBendRange = range;
  } else {
    target.memberBendRange = range;
  }
}

/**
 * The expression of a note in `target`, from its `member` channel's state, or
 * the manager's alone without one.
 */
export function zoneSample(
  target: Zone,
  member: ChannelExpression | undefined,
): ExpressionSample {
  const manager = target.managerExpression;
  const pressure = member?.pressure ?? manager.pressure;
  const timbre = member?.timbre ?? manager.timbre;
  return {
    bend:
      (member?.bend ?? 0) * target.memberBendRange +
      manager.bend * target.managerBendRange,
    ...(pressure === undefined ? {} : { pressure }),
    ...(timbre === undefined ? {} : { timbre }),
  };
}
