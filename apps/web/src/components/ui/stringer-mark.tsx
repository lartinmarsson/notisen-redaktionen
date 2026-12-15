export const STRINGER_MARK = "/icons/icon-192.png?v=2";

export function StringerMark({ size = 28 }: { size?: number }) {
  return (
    <img
      src={STRINGER_MARK}
      alt=""
      width={size}
      height={size}
      className="shrink-0"
      draggable={false}
    />
  );
}
