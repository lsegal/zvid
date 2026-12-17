import { type Dispatch, type SetStateAction, useCallback } from "react";
import { formatSessionMediaCheckStatus } from "../app/format.ts";
import type { SessionMediaCheck } from "../app/types.ts";

// Reports the media check that follows opening a session once every media
// item in it was restored or found offline.
export function useSessionMediaCheck(
  sessionMediaCheckRef: { current: SessionMediaCheck | null },
  setStatus: Dispatch<SetStateAction<string>>,
) {
  const reportSessionMediaCheck = useCallback(() => {
    const check = sessionMediaCheckRef.current;
    if (!check || check.pendingIds.size || check.analyzingFromDisk) {
      return;
    }

    sessionMediaCheckRef.current = null;
    setStatus(formatSessionMediaCheckStatus(check));
  }, [sessionMediaCheckRef, setStatus]);

  const settleSessionMediaCheck = useCallback(
    (mediaId: string, outcome: "restored" | "offline") => {
      const check = sessionMediaCheckRef.current;
      if (!check?.pendingIds.delete(mediaId)) {
        return;
      }

      if (outcome === "restored") {
        check.restored += 1;
      } else {
        check.offline += 1;
      }
      reportSessionMediaCheck();
    },
    [reportSessionMediaCheck, sessionMediaCheckRef],
  );

  return { reportSessionMediaCheck, settleSessionMediaCheck };
}
