"use client";

import { saveToken, token } from "@/lib/api";
import { useApp } from "./Providers";

/** Clears the player kept in this browser. */
export default function ResetDemo() {
  const { clearSlip, me, notify, refreshMe } = useApp();
  if (!me) return null;
  return (
    <button
      className="link"
      onClick={async () => {
        const { reset } = await import("@/demo/player");
        const [before, restore] = [token(), reset()];
        saveToken(null);
        clearSlip();
        await refreshMe();
        notify("Demo reset", () => {
          restore();
          saveToken(before);
          refreshMe();
        });
      }}
    >
      Reset demo
    </button>
  );
}
