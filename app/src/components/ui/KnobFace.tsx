// The drawing inside a knob's dial: the track, the value arc and pointer,
// and where automation has moved the value to.

const SIZE = 44;
const CENTER = SIZE / 2;
const RADIUS = 17;
const SWEEP_DEGREES = 270;
const START_ANGLE = -SWEEP_DEGREES / 2;

// Angles are measured in degrees clockwise from 12 o'clock.
function polar(angle: number, radius: number) {
  const radians = (angle * Math.PI) / 180;
  return {
    x: CENTER + radius * Math.sin(radians),
    y: CENTER - radius * Math.cos(radians),
  };
}

function arcPath(fromAngle: number, toAngle: number, radius: number) {
  const start = polar(fromAngle, radius);
  const end = polar(toAngle, radius);
  const largeArc = toAngle - fromAngle > 180 ? 1 : 0;
  return `M ${start.x} ${start.y} A ${radius} ${radius} 0 ${largeArc} 1 ${end.x} ${end.y}`;
}

// The angle of a position along the travel, from 0 to 1.
const angleOf = (position: number) => START_ANGLE + position * SWEEP_DEGREES;

// An arc between two angles in either order, or null when they meet.
function Arc({
  className,
  from,
  to,
}: {
  className: string;
  from: number;
  to: number;
}) {
  if (Math.abs(to - from) <= 0.01) {
    return null;
  }
  return (
    <path
      className={className}
      d={arcPath(Math.min(from, to), Math.max(from, to), RADIUS)}
    />
  );
}

function Pointer({ className, angle }: { className: string; angle: number }) {
  const inner = polar(angle, 5);
  const outer = polar(angle, RADIUS - 5);
  return (
    <line
      className={className}
      x1={inner.x}
      y1={inner.y}
      x2={outer.x}
      y2={outer.y}
    />
  );
}

export type KnobFaceProps = {
  /** The set value's position along the travel, from 0 to 1. */
  position: number;
  /** Where automation has moved the value to, if anything moves it. */
  livePosition?: number;
  /** Draw the value arc from the center of the range. */
  bipolar: boolean;
};

export function KnobFace({ position, livePosition, bipolar }: KnobFaceProps) {
  const valueAngle = angleOf(position);
  const originAngle = bipolar ? 0 : START_ANGLE;
  return (
    <svg
      className="knob__svg"
      width={SIZE}
      height={SIZE}
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      aria-hidden="true"
    >
      <path
        className="knob__track"
        d={arcPath(START_ANGLE, START_ANGLE + SWEEP_DEGREES, RADIUS)}
      />
      <Arc className="knob__value" from={originAngle} to={valueAngle} />
      <circle className="knob__body" cx={CENTER} cy={CENTER} r={11.5} />
      <Pointer className="knob__pointer" angle={valueAngle} />
      {/* Where automation has moved the knob: an arc from the set value
          and a second pointer. */}
      {livePosition === undefined ? null : (
        <>
          <Arc
            className="knob__live-arc"
            from={valueAngle}
            to={angleOf(livePosition)}
          />
          <Pointer
            className="knob__live-pointer"
            angle={angleOf(livePosition)}
          />
        </>
      )}
    </svg>
  );
}
