"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ClientError, feedback } from "./client";
import { closingInFlight, leave } from "./pos/closing-guard";

export function useSwitchOperator(shift: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const request = new AbortController();
    const verify = async () => {
      try {
        const flow = await api(undefined, "", request.signal);
        // While closing, the closing panel alone decides when to leave.
        if (!closingInFlight() && (flow.till?.shift?.id !== shift || flow.till.blocked))
          leave("/");
      } catch (error) {
        if (!closingInFlight() && !request.signal.aborted && error instanceof ClientError && [401, 409].includes(error.status))
          leave("/");
      }
    };
    const visible = () => {
      if (document.visibilityState === "visible") void verify();
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) void verify();
    };
    const expiry = window.setInterval(visible, 30 * 60_000);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("pageshow", restore);
    return () => {
      request.abort();
      window.clearInterval(expiry);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("pageshow", restore);
    };
  }, [shift]);

  const logout = useCallback(async () => {
    setBusy(true);
    try {
      await api({ action: "logout" });
      leave("/");
    } catch (e) {
      setError(feedback(e));
      setBusy(false);
      throw e;
    }
  }, []);
  return { logout, busy, error };
}
